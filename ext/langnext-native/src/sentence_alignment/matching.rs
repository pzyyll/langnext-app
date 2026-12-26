use super::{Sentence, SentenceAlignmentPair, collect_block_sentences, is_sentence_candidate};

const MAX_SENTENCES_PER_SIDE: usize = 64;
const MERGE_PENALTY: f32 = 0.035;
// Provider scores are cosine similarities, not E5's compressed high-score range.
const PROVIDER_MIN_COSINE: f32 = 0.5;
pub(super) const E5_MIN_COSINE: f32 = 0.82;
const INVALID: &str = "Invalid sentence embeddings.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Match {
    source: usize,
    target: usize,
    source_len: usize,
    target_len: usize,
}

fn align_scores(
    source_len: usize,
    target_len: usize,
    minimum: f32,
    score: impl Fn(Match) -> Option<f32>,
) -> Vec<Match> {
    let width = target_len + 1;
    let mut dp = vec![(0.0, (0, 0), None); (source_len + 1) * width];
    for source in (0..=source_len).rev() {
        for target in (0..=target_len).rev() {
            let index = source * width + target;
            if source < source_len {
                dp[index] = (dp[index + width].0, (source + 1, target), None);
            }
            if target < target_len && (source == source_len || dp[index + 1].0 > dp[index].0) {
                dp[index] = (dp[index + 1].0, (source, target + 1), None);
            }
            for (s, t) in [(1, 1), (1, 2), (2, 1)] {
                if source + s > source_len || target + t > target_len {
                    continue;
                }
                let step = Match {
                    source,
                    target,
                    source_len: s,
                    target_len: t,
                };
                let Some(similarity) = score(step) else {
                    continue;
                };
                let gain = similarity - minimum - MERGE_PENALTY * (s + t - 2) as f32;
                if gain <= 0.0 {
                    continue;
                }
                let value = gain + dp[(source + s) * width + target + t].0;
                if value > dp[index].0 {
                    dp[index] = (value, (source + s, target + t), Some(step));
                }
            }
        }
    }
    let mut pairs = Vec::new();
    let (mut s, mut t) = (0, 0);
    while s < source_len || t < target_len {
        let (_, next, step) = dp[s * width + t];
        pairs.extend(step);
        (s, t) = next;
    }
    pairs
}

fn add_spans(sentences: &[Sentence<'_>], inputs: &mut Vec<String>) -> Vec<[Option<usize>; 2]> {
    sentences
        .iter()
        .enumerate()
        .map(|(i, sentence)| {
            let single = inputs.len();
            inputs.push(sentence.text.to_owned());
            let double = sentences
                .get(i + 1)
                .filter(|next| next.group_id == sentence.group_id)
                .map(|next| {
                    let index = inputs.len();
                    inputs.push(format!("{} {}", sentence.text, next.text));
                    index
                });
            [Some(single), double]
        })
        .collect()
}

fn similarity(a: &[f32], b: &[f32]) -> Option<f32> {
    let score = a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>();
    score.is_finite().then_some(score)
}

fn clauses(source: &str) -> Option<[&str; 2]> {
    let (head, tail) = source.rsplit_once([',', ';', '，', '；'])?;
    let clauses = [head.trim_end(), tail.trim_start()];
    clauses
        .into_iter()
        .all(is_sentence_candidate)
        .then_some(clauses)
}

pub(super) struct Plan<'a> {
    sources: Vec<Sentence<'a>>,
    targets: Vec<Sentence<'a>>,
    source_spans: Vec<[Option<usize>; 2]>,
    target_spans: Vec<[Option<usize>; 2]>,
    pub inputs: Vec<String>,
    pub span_count: usize,
    clause_offsets: Vec<Option<usize>>,
}
impl<'a> Plan<'a> {
    pub fn new(source: &'a str, blocks: &'a [Option<String>]) -> Option<Self> {
        let mut sources = Vec::new();
        let mut targets = Vec::new();
        collect_block_sentences(source, 0, &mut sources, &mut Vec::new());
        let mut target_groups = Vec::new();
        for (index, block) in blocks.iter().enumerate() {
            if let Some(text) = block {
                collect_block_sentences(text, index as u32, &mut targets, &mut target_groups);
            }
        }
        if sources.len() > MAX_SENTENCES_PER_SIDE || targets.len() > MAX_SENTENCES_PER_SIDE {
            return None;
        }
        if sources.is_empty() || targets.is_empty() {
            sources.clear();
            targets.clear();
        }
        let mut inputs = Vec::new();
        let source_spans = add_spans(&sources, &mut inputs);
        let target_spans = add_spans(&targets, &mut inputs);
        let span_count = inputs.len();
        // A remote provider can embed both passes in one request. Only group-final
        // sources can absorb a second target, and only within one target group.
        let has_tail = target_spans.iter().any(|span| span[1].is_some());
        let clause_offsets = sources
            .iter()
            .enumerate()
            .map(|(index, source)| {
                if !has_tail || source_spans[index][1].is_some() {
                    return None;
                }
                let parts = clauses(source.text)?;
                let offset = inputs.len();
                inputs.extend(parts.map(str::to_owned));
                Some(offset)
            })
            .collect();
        Some(Self {
            sources,
            targets,
            source_spans,
            target_spans,
            inputs,
            span_count,
            clause_offsets,
        })
    }

    pub fn pairs(
        &self,
        embeddings: &[Vec<f32>],
        minimum: f32,
        embed_clauses: impl FnOnce(&[usize]) -> Option<Vec<Vec<f32>>>,
    ) -> Vec<SentenceAlignmentPair> {
        let Self {
            sources,
            targets,
            source_spans,
            target_spans,
            ..
        } = self;
        let score = |step: Match| {
            let a = source_spans[step.source][step.source_len - 1]?;
            let b = target_spans[step.target][step.target_len - 1]?;
            similarity(embeddings.get(a)?, embeddings.get(b)?)
        };
        let mut steps = align_scores(sources.len(), targets.len(), minimum, score);
        let mut indices = Vec::new();
        let mut candidates = Vec::new();
        for (index, step) in steps.iter().enumerate() {
            let Some(offset) = self.clause_offsets[step.source] else {
                continue;
            };
            let tail = step.target + 1;
            if step.source_len == 1
                && step.target_len == 1
                && target_spans[step.target][1].is_some()
                && target_spans[tail][1].is_none()
                && steps.get(index + 1).is_none_or(|next| next.target != tail)
            {
                candidates.push(index);
                indices.extend([offset, offset + 1]);
            }
        }
        if !indices.is_empty()
            && let Some(clause_embeddings) = embed_clauses(&indices)
        {
            let clause_gain = |clause: &[f32], target: usize| {
                let score = similarity(clause, embeddings.get(target_spans[target][0]?)?)?;
                (score > minimum).then_some(score - minimum)
            };
            let (clause_pairs, _) = clause_embeddings.as_chunks::<2>();
            for (index, [head, tail]) in candidates.into_iter().zip(clause_pairs) {
                let step = &mut steps[index];
                if let Some(head_gain) = clause_gain(head, step.target)
                    && let Some(tail_gain) = clause_gain(tail, step.target + 1)
                    && score(*step).is_some_and(|base| head_gain + tail_gain > base - minimum)
                {
                    step.target_len = 2;
                }
            }
        }
        steps
            .into_iter()
            .map(|step| {
                let source = sources[step.source];
                let target = targets[step.target];
                SentenceAlignmentPair {
                    source_start: source.utf16_start,
                    source_end: sources[step.source + step.source_len - 1].utf16_end,
                    target_block_index: target.block_index,
                    target_start: target.utf16_start,
                    target_end: targets[step.target + step.target_len - 1].utf16_end,
                }
            })
            .collect()
    }
}

pub(super) fn external(
    source: &str,
    blocks: &[Option<String>],
    mut vectors: Vec<Vec<f32>>,
    e5: bool,
) -> Result<Vec<SentenceAlignmentPair>, String> {
    let plan = Plan::new(source, blocks).ok_or(INVALID)?;
    if vectors.len() != plan.inputs.len() {
        return Err(INVALID.into());
    }
    let dimensions = vectors.first().map_or(0, Vec::len);
    for vector in &mut vectors {
        let norm = vector
            .iter()
            .map(|&x| f64::from(x).powi(2))
            .sum::<f64>()
            .sqrt();
        if vector.len() != dimensions || !norm.is_finite() || norm == 0. {
            return Err(INVALID.into());
        }
        for value in vector {
            *value = (f64::from(*value) / norm) as f32;
        }
    }
    let (spans, clauses) = vectors.split_at_mut(plan.span_count);
    let minimum = if e5 {
        E5_MIN_COSINE
    } else {
        PROVIDER_MIN_COSINE
    };
    Ok(plan.pairs(spans, minimum, |indices| {
        Some(
            indices
                .iter()
                .map(|&i| std::mem::take(&mut clauses[i - plan.span_count]))
                .collect(),
        )
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn aligns_sentences_in_order_and_skips_unrelated_text() {
        let first = Match {
            source: 0,
            target: 0,
            source_len: 1,
            target_len: 1,
        };
        let split = Match {
            source: 1,
            target: 2,
            source_len: 1,
            target_len: 2,
        };
        let scores = |candidate| {
            if candidate == first || candidate == split {
                Some(0.94)
            } else {
                Some(0.74)
            }
        };
        assert_eq!(align_scores(2, 4, E5_MIN_COSINE, scores), [first, split]);
    }
}
