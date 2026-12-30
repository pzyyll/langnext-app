use std::collections::HashMap;

use super::{
    BlockKind, Sentence, SentenceAlignmentPair, collect_block_sentences, is_sentence_candidate,
    source_blocks,
};

const MAX_SENTENCES_PER_SIDE: usize = 1024;
const COARSE_WINDOW_SENTENCES: usize = 16;
const FULL_DP_THRESHOLD: usize = 128;
const MIN_BAND_HALF_WIDTH: usize = 32;
const MAX_GAP_FOR_FULL_MERGE: usize = 12;
const COARSE_MIN_COSINE: f32 = 0.25;
const KIND_TIE_BREAKER: f32 = 0.005;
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

#[cfg(test)]
fn align_scores(
    source_len: usize,
    target_len: usize,
    minimum: f32,
    score: impl Fn(Match) -> Option<f32>,
) -> Vec<Match> {
    let bands = vec![(0, target_len); source_len + 1];
    align_scores_banded(source_len, target_len, &bands, true, minimum, score)
}

fn align_scores_banded(
    source_len: usize,
    target_len: usize,
    bands: &[(usize, usize)],
    allow_merges: bool,
    minimum: f32,
    score: impl Fn(Match) -> Option<f32>,
) -> Vec<Match> {
    let mut row_offsets = Vec::with_capacity(source_len + 2);
    let mut total_cells = 0usize;
    for &(t_min, t_max) in bands {
        row_offsets.push(total_cells);
        total_cells += t_max.saturating_sub(t_min) + 1;
    }
    row_offsets.push(total_cells);

    let cell_idx = |s: usize, t: usize| -> Option<usize> {
        let &(t_min, t_max) = bands.get(s)?;
        (t >= t_min && t <= t_max).then(|| row_offsets[s] + (t - t_min))
    };

    let mut dp = vec![(0.0f32, (source_len, target_len), None::<Match>); total_cells];
    let steps: &[(usize, usize)] = if allow_merges {
        &[(1, 1), (1, 2), (2, 1)]
    } else {
        &[(1, 1)]
    };

    for s in (0..=source_len).rev() {
        let (t_min, t_max) = bands[s];
        for t in (t_min..=t_max).rev() {
            let Some(index) = cell_idx(s, t) else {
                continue;
            };
            let mut best = (0.0f32, (source_len, target_len), None::<Match>);
            let mut has_move = false;
            if s < source_len
                && let Some(next_idx) = cell_idx(s + 1, t)
            {
                best = (dp[next_idx].0, (s + 1, t), None);
                has_move = true;
            }
            if t < target_len
                && let Some(next_idx) = cell_idx(s, t + 1)
                && (!has_move || dp[next_idx].0 > best.0)
            {
                best = (dp[next_idx].0, (s, t + 1), None);
            }
            for &(ds, dt) in steps {
                if s + ds > source_len || t + dt > target_len {
                    continue;
                }
                let Some(next_idx) = cell_idx(s + ds, t + dt) else {
                    continue;
                };
                let step = Match {
                    source: s,
                    target: t,
                    source_len: ds,
                    target_len: dt,
                };
                let Some(similarity) = score(step) else {
                    continue;
                };
                let gain = similarity - minimum - MERGE_PENALTY * (ds + dt - 2) as f32;
                if gain <= 0.0 {
                    continue;
                }
                let value = gain + dp[next_idx].0;
                if value > best.0 {
                    best = (value, (s + ds, t + dt), Some(step));
                }
            }
            dp[index] = best;
        }
    }

    let mut pairs = Vec::new();
    let (mut s, mut t) = (0usize, 0usize);
    while s < source_len || t < target_len {
        let Some(index) = cell_idx(s, t) else {
            break;
        };
        let (_, next, step) = dp[index];
        pairs.extend(step);
        if next == (s, t) {
            break;
        }
        (s, t) = next;
    }
    pairs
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

fn partition_coarse_chunks(sentences: &[Sentence<'_>]) -> Vec<(usize, usize)> {
    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < sentences.len() {
        let group_id = sentences[start].group_id;
        let mut end = start + 1;
        while end < sentences.len()
            && sentences[end].group_id == group_id
            && end - start < COARSE_WINDOW_SENTENCES
        {
            end += 1;
        }
        chunks.push((start, end));
        start = end;
    }
    chunks
}

fn mean_unit_vector(vectors: &[Vec<f32>]) -> Option<Vec<f32>> {
    let first = vectors.first()?;
    if first.is_empty() {
        return None;
    }
    let dim = first.len();
    let mut sum = vec![0.0f64; dim];
    for vec in vectors {
        if vec.len() != dim {
            return None;
        }
        for (acc, &v) in sum.iter_mut().zip(vec) {
            *acc += f64::from(v);
        }
    }
    let norm = sum.iter().map(|v| v * v).sum::<f64>().sqrt();
    if !norm.is_finite() || norm == 0.0 {
        return None;
    }
    Some(sum.into_iter().map(|v| (v / norm) as f32).collect())
}

fn group_lengths(sentences: &[Sentence<'_>]) -> HashMap<usize, usize> {
    let mut lengths = HashMap::new();
    for sentence in sentences {
        *lengths.entry(sentence.group_id).or_insert(0) += 1;
    }
    lengths
}

fn kind_bonus(source: &Sentence<'_>, target: &Sentence<'_>, target_group_len: usize) -> f32 {
    let target_looks_heading = target_group_len == 1
        && !target
            .embed_text
            .trim_end()
            .ends_with(['.', '。', '!', '！', '?', '？', ';', '；']);
    if (source.kind == BlockKind::Heading && target_looks_heading)
        || (source.kind == BlockKind::TableCell && target_group_len == 1)
    {
        KIND_TIE_BREAKER
    } else {
        0.0
    }
}

pub(super) struct RefinementPlan {
    pub texts: Vec<String>,
    source_double: HashMap<usize, usize>,
    target_double: HashMap<usize, usize>,
    clauses: HashMap<usize, (usize, usize)>,
}

impl RefinementPlan {
    fn new() -> Self {
        Self {
            texts: Vec::new(),
            source_double: HashMap::new(),
            target_double: HashMap::new(),
            clauses: HashMap::new(),
        }
    }
}

pub(super) struct Plan<'a> {
    sources: Vec<Sentence<'a>>,
    targets: Vec<Sentence<'a>>,
    target_group_lens: HashMap<usize, usize>,
    pub inputs: Vec<String>,
}

impl<'a> Plan<'a> {
    pub fn new(source: &'a str, blocks: &'a [Option<String>]) -> Option<Self> {
        let mut sources = Vec::new();
        let mut targets = Vec::new();
        source_blocks::collect_source_sentences(source, &mut sources, &mut Vec::new());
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
        let target_group_lens = group_lengths(&targets);
        let mut inputs = Vec::with_capacity(sources.len() + targets.len());
        inputs.extend(sources.iter().map(|s| s.embed_text.to_string()));
        inputs.extend(targets.iter().map(|t| t.embed_text.to_string()));
        Some(Self {
            sources,
            targets,
            target_group_lens,
            inputs,
        })
    }

    fn is_source_group_final(&self, index: usize) -> bool {
        self.sources
            .get(index + 1)
            .is_none_or(|next| next.group_id != self.sources[index].group_id)
    }

    fn is_target_group_final(&self, index: usize) -> bool {
        self.targets
            .get(index + 1)
            .is_none_or(|next| next.group_id != self.targets[index].group_id)
    }

    fn same_source_group(&self, index: usize) -> bool {
        index + 1 < self.sources.len()
            && self.sources[index].group_id == self.sources[index + 1].group_id
    }

    fn same_target_group(&self, index: usize) -> bool {
        index + 1 < self.targets.len()
            && self.targets[index].group_id == self.targets[index + 1].group_id
    }

    fn compute_corridor(&self, base: &[Vec<f32>]) -> Vec<(usize, usize)> {
        let s_len = self.sources.len();
        let t_len = self.targets.len();
        if s_len <= FULL_DP_THRESHOLD && t_len <= FULL_DP_THRESHOLD {
            return vec![(0, t_len); s_len + 1];
        }
        let source_chunks = partition_coarse_chunks(&self.sources);
        let target_chunks = partition_coarse_chunks(&self.targets);
        let source_vecs: Vec<Option<Vec<f32>>> = source_chunks
            .iter()
            .map(|&(start, end)| mean_unit_vector(&base[start..end]))
            .collect();
        let target_vecs: Vec<Option<Vec<f32>>> = target_chunks
            .iter()
            .map(|&(start, end)| mean_unit_vector(&base[s_len + start..s_len + end]))
            .collect();
        let chunk_matches = align_scores_banded(
            source_chunks.len(),
            target_chunks.len(),
            &vec![(0, target_chunks.len()); source_chunks.len() + 1],
            false,
            COARSE_MIN_COSINE,
            |step| {
                let a = source_vecs.get(step.source)?.as_deref()?;
                let b = target_vecs.get(step.target)?.as_deref()?;
                similarity(a, b)
            },
        );

        let mut anchors = Vec::with_capacity(chunk_matches.len() + 2);
        anchors.push((0.0f64, 0.0f64));
        for step in chunk_matches {
            let (s0, s1) = source_chunks[step.source];
            let (t0, t1) = target_chunks[step.target];
            anchors.push(((s0 + s1) as f64 / 2.0, (t0 + t1) as f64 / 2.0));
        }
        anchors.push((s_len as f64, t_len as f64));

        let half_width = MIN_BAND_HALF_WIDTH
            .max(s_len.abs_diff(t_len) + 24)
            .min(t_len);
        let mut bands = Vec::with_capacity(s_len + 1);
        let mut seg = 0usize;
        for s in 0..=s_len {
            let sf = s as f64;
            while seg + 2 < anchors.len() && anchors[seg + 1].0 < sf {
                seg += 1;
            }
            let (x0, y0) = anchors[seg];
            let (x1, y1) = anchors[seg + 1];
            let expected = if (x1 - x0).abs() < f64::EPSILON {
                y0
            } else {
                let ratio = ((sf - x0) / (x1 - x0)).clamp(0.0, 1.0);
                y0 + ratio * (y1 - y0)
            };
            let center = expected.round().clamp(0.0, t_len as f64) as usize;
            let lo = if s == 0 {
                0
            } else {
                center.saturating_sub(half_width)
            };
            let hi = if s == s_len {
                t_len
            } else {
                (center + half_width).min(t_len)
            };
            bands.push((lo, hi));
        }
        bands
    }

    fn base_steps(&self, base: &[Vec<f32>], bands: &[(usize, usize)], minimum: f32) -> Vec<Match> {
        let s_len = self.sources.len();
        align_scores_banded(s_len, self.targets.len(), bands, false, minimum, |step| {
            let a = base.get(step.source)?;
            let b = base.get(s_len + step.target)?;
            let sim = similarity(a, b)?;
            if sim <= minimum {
                return Some(sim);
            }
            let source = &self.sources[step.source];
            let target = &self.targets[step.target];
            let group_len = self
                .target_group_lens
                .get(&target.group_id)
                .copied()
                .unwrap_or(1);
            Some(sim + kind_bonus(source, target, group_len))
        })
    }

    fn collect_refinements(&self, base_steps: &[Match]) -> RefinementPlan {
        let mut plan = RefinementPlan::new();
        let mut interned: HashMap<String, usize> = HashMap::new();
        fn intern(
            texts: &mut Vec<String>,
            interned: &mut HashMap<String, usize>,
            text: String,
        ) -> usize {
            if let Some(&idx) = interned.get(&text) {
                return idx;
            }
            let idx = texts.len();
            interned.insert(text.clone(), idx);
            texts.push(text);
            idx
        }

        let mut source_matched = vec![false; self.sources.len()];
        let mut target_matched = vec![false; self.targets.len()];
        for step in base_steps {
            source_matched[step.source..step.source + step.source_len].fill(true);
            target_matched[step.target..step.target + step.target_len].fill(true);
        }

        let add_source_double =
            |plan: &mut RefinementPlan, interned: &mut HashMap<String, usize>, s: usize| {
                if !self.same_source_group(s) || plan.source_double.contains_key(&s) {
                    return;
                }
                let joined = format!(
                    "{} {}",
                    self.sources[s].embed_text,
                    self.sources[s + 1].embed_text
                );
                let idx = intern(&mut plan.texts, interned, joined);
                plan.source_double.insert(s, idx);
            };
        let add_target_double =
            |plan: &mut RefinementPlan, interned: &mut HashMap<String, usize>, t: usize| {
                if !self.same_target_group(t) || plan.target_double.contains_key(&t) {
                    return;
                }
                let joined = format!(
                    "{} {}",
                    self.targets[t].embed_text,
                    self.targets[t + 1].embed_text
                );
                let idx = intern(&mut plan.texts, interned, joined);
                plan.target_double.insert(t, idx);
            };
        let add_clauses =
            |plan: &mut RefinementPlan, interned: &mut HashMap<String, usize>, s: usize| {
                if !self.is_source_group_final(s) || plan.clauses.contains_key(&s) {
                    return;
                }
                let Some([head, tail]) = clauses(&self.sources[s].embed_text) else {
                    return;
                };
                let head_idx = intern(&mut plan.texts, interned, head.to_owned());
                let tail_idx = intern(&mut plan.texts, interned, tail.to_owned());
                plan.clauses.insert(s, (head_idx, tail_idx));
            };

        // Check unmatched neighbors adjacent to matched base pairs.
        for step in base_steps {
            if step.target + 1 < self.targets.len() && !target_matched[step.target + 1] {
                add_target_double(&mut plan, &mut interned, step.target);
                if self.same_target_group(step.target)
                    && self.is_target_group_final(step.target + 1)
                {
                    add_clauses(&mut plan, &mut interned, step.source);
                }
            }
            if step.target > 0 && !target_matched[step.target - 1] {
                add_target_double(&mut plan, &mut interned, step.target - 1);
            }
            if step.source + 1 < self.sources.len() && !source_matched[step.source + 1] {
                add_source_double(&mut plan, &mut interned, step.source);
            }
            if step.source > 0 && !source_matched[step.source - 1] {
                add_source_double(&mut plan, &mut interned, step.source - 1);
            }
        }

        // Check unmatched gaps between consecutive matched base pairs.
        let mut prev_s = 0usize;
        let mut prev_t = 0usize;
        for step in base_steps.iter().copied().chain(std::iter::once(Match {
            source: self.sources.len(),
            target: self.targets.len(),
            source_len: 0,
            target_len: 0,
        })) {
            let s_lo = prev_s;
            let s_hi = step.source;
            let t_lo = prev_t;
            let t_hi = step.target;
            if s_lo < s_hi
                && t_lo < t_hi
                && s_hi - s_lo <= MAX_GAP_FOR_FULL_MERGE
                && t_hi - t_lo <= MAX_GAP_FOR_FULL_MERGE
            {
                for s in s_lo..s_hi.saturating_sub(1) {
                    add_source_double(&mut plan, &mut interned, s);
                }
                for t in t_lo..t_hi.saturating_sub(1) {
                    add_target_double(&mut plan, &mut interned, t);
                }
                if t_hi - t_lo >= 2 {
                    for s in s_lo..s_hi {
                        add_clauses(&mut plan, &mut interned, s);
                    }
                }
            }
            prev_s = step.source + step.source_len;
            prev_t = step.target + step.target_len;
        }

        plan
    }

    fn steps_to_pairs(&self, steps: Vec<Match>) -> Vec<SentenceAlignmentPair> {
        steps
            .into_iter()
            .map(|step| {
                let source = &self.sources[step.source];
                let target = &self.targets[step.target];
                SentenceAlignmentPair {
                    source_start: source.utf16_start,
                    source_end: self.sources[step.source + step.source_len - 1].utf16_end,
                    target_block_index: target.block_index,
                    target_start: target.utf16_start,
                    target_end: self.targets[step.target + step.target_len - 1].utf16_end,
                }
            })
            .collect()
    }

    pub fn pairs(
        &self,
        base: &[Vec<f32>],
        minimum: f32,
        embed_refinement: impl FnOnce(&[String]) -> Option<Vec<Vec<f32>>>,
    ) -> Vec<SentenceAlignmentPair> {
        if self.sources.is_empty() || self.targets.is_empty() {
            return Vec::new();
        }
        let s_len = self.sources.len();
        let bands = self.compute_corridor(base);
        let mut steps = self.base_steps(base, &bands, minimum);
        let refinement = self.collect_refinements(&steps);

        if !refinement.texts.is_empty()
            && let Some(ref_vecs) = embed_refinement(&refinement.texts)
            && ref_vecs.len() == refinement.texts.len()
        {
            let score = |step: Match| -> Option<f32> {
                let a = match step.source_len {
                    1 => base.get(step.source)?,
                    2 => ref_vecs.get(*refinement.source_double.get(&step.source)?)?,
                    _ => return None,
                };
                let b = match step.target_len {
                    1 => base.get(s_len + step.target)?,
                    2 => ref_vecs.get(*refinement.target_double.get(&step.target)?)?,
                    _ => return None,
                };
                let sim = similarity(a, b)?;
                if step.source_len == 1 && step.target_len == 1 && sim > minimum {
                    let group_len = self
                        .target_group_lens
                        .get(&self.targets[step.target].group_id)
                        .copied()
                        .unwrap_or(1);
                    Some(
                        sim + kind_bonus(
                            &self.sources[step.source],
                            &self.targets[step.target],
                            group_len,
                        ),
                    )
                } else {
                    Some(sim)
                }
            };
            steps = align_scores_banded(s_len, self.targets.len(), &bands, true, minimum, score);

            let clause_gain = |clause: &[f32], target: usize| {
                let sim = similarity(clause, base.get(s_len + target)?)?;
                (sim > minimum).then_some(sim - minimum)
            };
            let steps_len = steps.len();
            for index in 0..steps_len {
                let tail = steps[index].target + 1;
                let Some(&(head_idx, tail_idx)) = refinement.clauses.get(&steps[index].source)
                else {
                    continue;
                };
                if steps[index].source_len == 1
                    && steps[index].target_len == 1
                    && self.same_target_group(steps[index].target)
                    && self.is_target_group_final(tail)
                    && steps.get(index + 1).is_none_or(|next| next.target != tail)
                    && let Some(head_gain) = clause_gain(&ref_vecs[head_idx], steps[index].target)
                    && let Some(tail_gain) = clause_gain(&ref_vecs[tail_idx], tail)
                    && similarity(
                        &base[steps[index].source],
                        &base[s_len + steps[index].target],
                    )
                    .is_some_and(|base_sim| head_gain + tail_gain > base_sim - minimum)
                {
                    steps[index].target_len = 2;
                }
            }
        }

        self.steps_to_pairs(steps)
    }
}

fn normalize_vectors(vectors: &mut [Vec<f32>]) -> Result<(), String> {
    let dimensions = vectors.first().map_or(0, Vec::len);
    for vector in vectors {
        let norm = vector
            .iter()
            .map(|&x| f64::from(x).powi(2))
            .sum::<f64>()
            .sqrt();
        if vector.len() != dimensions || !norm.is_finite() || norm == 0.0 {
            return Err(INVALID.into());
        }
        for value in vector {
            *value = (f64::from(*value) / norm) as f32;
        }
    }
    Ok(())
}

pub(super) fn external_refinement_inputs(
    source: &str,
    blocks: &[Option<String>],
    mut base_vectors: Vec<Vec<f32>>,
    e5: bool,
) -> Result<Vec<String>, String> {
    let Some(plan) = Plan::new(source, blocks) else {
        return Ok(Vec::new());
    };
    if plan.inputs.is_empty() || base_vectors.len() != plan.inputs.len() {
        return Ok(Vec::new());
    }
    normalize_vectors(&mut base_vectors)?;
    let minimum = if e5 {
        E5_MIN_COSINE
    } else {
        PROVIDER_MIN_COSINE
    };
    let bands = plan.compute_corridor(&base_vectors);
    let steps = plan.base_steps(&base_vectors, &bands, minimum);
    Ok(plan.collect_refinements(&steps).texts)
}

pub(super) fn external_refined(
    source: &str,
    blocks: &[Option<String>],
    mut base_vectors: Vec<Vec<f32>>,
    mut refinement_vectors: Vec<Vec<f32>>,
    e5: bool,
) -> Result<Vec<SentenceAlignmentPair>, String> {
    let plan = Plan::new(source, blocks).ok_or(INVALID)?;
    if base_vectors.len() != plan.inputs.len() {
        return Err(INVALID.into());
    }
    normalize_vectors(&mut base_vectors)?;
    if !refinement_vectors.is_empty() {
        normalize_vectors(&mut refinement_vectors)?;
        if let (Some(base_first), Some(ref_first)) =
            (base_vectors.first(), refinement_vectors.first())
            && base_first.len() != ref_first.len()
        {
            return Err(INVALID.into());
        }
    }
    let minimum = if e5 {
        E5_MIN_COSINE
    } else {
        PROVIDER_MIN_COSINE
    };
    Ok(plan.pairs(&base_vectors, minimum, |texts| {
        (refinement_vectors.len() == texts.len()).then_some(refinement_vectors)
    }))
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
    normalize_vectors(&mut vectors)?;
    let minimum = if e5 {
        E5_MIN_COSINE
    } else {
        PROVIDER_MIN_COSINE
    };
    Ok(plan.pairs(&vectors, minimum, |_| None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit_vec(dim: usize, idx: usize) -> Vec<f32> {
        let mut v = vec![0.0; dim];
        v[idx] = 1.0;
        v
    }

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

    #[test]
    fn plans_and_aligns_200_sentence_multi_paragraph_plain_text_with_gap() {
        let mut source_parts = Vec::new();
        let mut target_parts = Vec::new();
        for p in 0..40 {
            let s_para: Vec<String> = (0..5)
                .map(|i| format!("Source paragraph {p} sentence {i}."))
                .collect();
            source_parts.push(s_para.join(" "));
            if !(18..22).contains(&p) {
                let t_para: Vec<String> = (0..5)
                    .map(|i| format!("译文第 {p} 段第 {i} 句。"))
                    .collect();
                target_parts.push(t_para.join(""));
            }
        }
        let source = source_parts.join("\n\n");
        let blocks: Vec<Option<String>> = target_parts.into_iter().map(Some).collect();
        let plan = Plan::new(&source, &blocks).expect("200-sentence document should fit");
        assert_eq!(plan.inputs.len(), 200 + 180);

        let mut base = Vec::with_capacity(plan.inputs.len());
        for s in 0..200 {
            base.push(unit_vec(200, s));
        }
        for p in 0..40 {
            if !(18..22).contains(&p) {
                for i in 0..5 {
                    base.push(unit_vec(200, p * 5 + i));
                }
            }
        }
        let mut refinement_calls = 0usize;
        let pairs = plan.pairs(&base, PROVIDER_MIN_COSINE, |_| {
            refinement_calls += 1;
            None
        });
        assert_eq!(pairs.len(), 180);
        assert_eq!(refinement_calls, 0);
    }

    #[test]
    fn plans_and_aligns_150_sentence_single_paragraph_plain_text() {
        let source = (0..150)
            .map(|i| format!("Plain source item {i}."))
            .collect::<Vec<_>>()
            .join(" ");
        let target = (0..150)
            .map(|i| format!("纯文本译文第 {i} 项。"))
            .collect::<Vec<_>>()
            .join("");
        let blocks = vec![Some(target)];
        let plan = Plan::new(&source, &blocks).expect("150-sentence paragraph should fit");
        assert_eq!(plan.inputs.len(), 300);

        let mut base = Vec::with_capacity(300);
        for i in 0..150 {
            base.push(unit_vec(150, i));
        }
        for i in 0..150 {
            base.push(unit_vec(150, i));
        }
        let mut refinement_calls = 0usize;
        let pairs = plan.pairs(&base, PROVIDER_MIN_COSINE, |_| {
            refinement_calls += 1;
            None
        });
        assert_eq!(pairs.len(), 150);
        assert_eq!(refinement_calls, 0);
    }

    #[test]
    fn plans_bug_1_scale_markdown_without_eager_doubles() {
        let source = [
            "## 2. Expose the same operations as tools",
            "",
            "### 2A. Share commands — Board",
            "",
            "**Parity is the release gate.** Inventory every human Kanban operation. Maintain a table in `README.md`. Include card creation, labels, comment management, and archive. Include actions not explicitly listed here. A missing equivalent is a gap, not a policy decision. For a host-only operation, report the exact host constraint.",
            "",
            "Use one Dispatch implementation. The UI, public API and Full tools can select any accessible Worker. With New Worker, create a session only on Dispatch. Use the card title, persist the target and queue once. Never use a legacy project default. Never substitute a different target after revocation. Test stale versions, pause, conflicts, retry and concurrent clicks. Preserve compatibility for old callers.",
            "",
            "Authenticate the calling session. All ordinary sessions and Full get the same tool catalog. Use supported host authority at the operation boundary. Do not impersonate a person. Enforce the same resource access and business rules. Log the actual actor. Do not invent per-tool grants for Full.",
            "",
            "`k integration`. In `contract.ts`, `server.ts`, `tools.ts` and `store.server.ts`, reuse the existing transition functions. Move duplicated authorization into shared command handlers. Derive actor and session from the caller. Keep optimistic versions, redaction, audit and Inbox checks. Test equivalent UI/API and bridge operations. Never accept a model-supplied actor.",
            "",
            "### 2B. Register tools by session — Session",
            "",
            "`k worker-tools` then `k integration`. Extend `worker.ts`, `contract.ts`, `server.ts` and `policy.server.ts`. Reuse existing names. Add missing get, create, update, assign and move operations. Reuse list, add-comment, dispatch, return, accept, approval and archive operations. Use explicit field allowlists. Expose deletion and governance on the same terms as the UI. Keep independent host identity checks intact. Document the actual tool names in `README.md`.",
            "",
            "| Principal | Permitted operations |",
            "| --- | --- |",
            "| Person | Existing board permissions. Assignment does not grant global administration. |",
            "| Ordinary session | All Kanban tools on by default. The user may disable individual tools in Agent tools → Kanban. No role registration required. |",
            "| Configured Orchestrator / Suggest | Read visible board data and add comments only. Disabled tools stay off. |",
            "| Configured Orchestrator / Full | Same capabilities as an ordinary session. No extra project binding or confirmation specific to AI. |",
            "| Bound Worker | The same native switches. A dispatch ID only authorizes feedback on that session’s active assignment. |",
            "",
            "### 2C. Native tool switches — Session",
            "",
            "`k worker-tools` and `k integration`: first show that ordinary sessions currently lack the board tools. Register `toolSwitches`, `serveToolSwitches`, `switchedTools`, `switchesTools` and `switchesPage`. Test defaults, inherited Global settings, a session override, runtime disable and re-enable, and no duplicate always-on registration. Check the actual visible catalog. Keep board settings separate. No Receiver role, grants, intake-specific commands, receipts, special isolation or webhook parser. Retain normal version checks and Dispatch idempotency.",
            "",
            "**Gate:** A user-created session can create, query, edit and comment without being made the Orchestrator. Disabling a tool removes that capability from the effective agent tools. The designated Suggest session remains restricted. The same session may also use tools from other plugins.",
        ]
        .join("\n");
        let blocks = vec![
            Some("2. 将相同操作以工具形式呈现".into()),
            Some("2A. 共享命令 — 看板".into()),
            Some("功能对等是发布的门槛。梳理当前用户界面和看板协议中所有人工执行的看板操作。在 README.md 中维护一张表格。内容应涵盖卡片创建、标签、评论管理及归档。请将此处未明确列出的操作也一并纳入。缺少对应项属于功能缺口，而非政策决策。对于仅限主机的操作，应报告确切的主机限制条件。".into()),
            Some("请使用一种分发实现。用户界面、公共 API 和完整工具应能选择任何可访问的工作者。使用新建工作者时，仅在分发中创建会话。使用卡片标题，将目标和队列信息持久化一次。切勿使用旧版项目的默认设置。撤销授权后，切勿替换为其他目标。通过所有入口点测试过期版本、暂停、冲突、重试和并发点击。保持对旧版调用者的兼容性。".into()),
            Some("对调用会话进行身份验证。默认情况下，所有普通会话和完整会话均获取相同的工具目录。在操作边界处使用受支持的主机授权。切勿冒充他人。应强制执行与等效人类调用者相同的资源访问和业务规则。记录实际操作者。对于 Full 会话，不得为其虚构工具级授权。".into()),
            Some("k integration。在 contract.ts、server.ts、tools.ts 和 store.server.ts 中，复用现有的转换函数。将重复的授权移入共享的命令处理程序中。从调用者处推导出行为者和会话。保留乐观版本检查、信息遮蔽、审计和收件箱检查。测试等效的 UI/API 和桥接操作。绝不接受模型提供的行为者。".into()),
            Some("2B. 按会话注册工具 — 会话".into()),
            Some("先执行 k worker-tools，然后执行 k integration。扩展 worker.ts、contract.ts、server.ts 和 policy.server.ts。复用现有名称。添加缺失的获取、创建、更新、分配和移动操作。复用列表、添加评论、分发、返回、接受、审批和归档操作。使用显式的字段白名单。以与 UI 相同的条款公开删除和治理功能。保持独立的主机身份验证机制不变。在 README.md 中记录实际的工具名称。".into()),
            Some("主体".into()),
            Some("允许的操作".into()),
            Some("主体".into()),
            Some("现有看板权限。指派不会授予全局管理权限。".into()),
            Some("普通会话".into()),
            Some("默认启用所有看板工具。用户可在“代理工具 → 看板”中禁用单个工具。无需角色注册。".into()),
            Some("已配置的协调器 / 建议".into()),
            Some("仅可读取可见看板数据并添加评论。已禁用的工具保持禁用状态。".into()),
            Some("已配置的协调器 / 完整".into()),
            Some("与普通会话具有相同的能力。无针对 AI 的额外项目绑定或确认要求。".into()),
            Some("绑定工作器".into()),
            Some("具有相同的原生开关。调度 ID 仅授权对该会话中活跃任务的反馈。".into()),
            Some("2C. 原生工具开关 — 会话".into()),
            Some("k worker-tools 和 k integration：首先展示普通会话当前缺少看板工具。注册 toolSwitches、serveToolSwitches、switchedTools、switchesTools 和 switchesPage。测试默认值、继承的全局设置、会话覆盖、运行时禁用与重新启用，并确保不存在重复的始终启用注册。检查实际可见的目录。将看板设置单独处理。不包含接收者角色、授权、摄入特定命令、收据、特殊隔离或 webhook 解析器。保留正常的版本检查和分发幂等性。".into()),
            Some("门控：用户创建的会话无需被设为编排者即可执行创建、查询、编辑和评论操作。禁用某项工具将从有效代理工具中移除该功能。指定的建议会话仍受限制。同一会话也可使用其他插件的工具。".into()),
        ];

        let plan = Plan::new(&source, &blocks).expect("bug_1-scale markdown should fit");
        assert!(plan.sources.len() > 64);
        assert!(plan.targets.len() > 64);
        assert_eq!(plan.sources.len(), plan.targets.len());
        assert_eq!(plan.inputs.len(), plan.sources.len() + plan.targets.len());

        let n = plan.sources.len();
        let mut base = Vec::with_capacity(plan.inputs.len());
        // Simulate duplicate "主体" table cell embeddings sharing one vector.
        let header_cell = plan
            .targets
            .iter()
            .position(|s| s.text == "主体")
            .expect("header cell");
        let first_row_cell = plan
            .targets
            .iter()
            .rposition(|s| s.text == "主体")
            .expect("first body row cell");
        for i in 0..n {
            let slot = if i == first_row_cell { header_cell } else { i };
            base.push(unit_vec(n, slot));
        }
        for i in 0..n {
            let slot = if i == first_row_cell { header_cell } else { i };
            base.push(unit_vec(n, slot));
        }
        let pairs = plan.pairs(&base, PROVIDER_MIN_COSINE, |_| None);
        assert_eq!(pairs.len(), n);
        assert_eq!(
            pairs[header_cell].target_block_index,
            plan.targets[header_cell].block_index
        );
        assert_eq!(
            pairs[first_row_cell].target_block_index,
            plan.targets[first_row_cell].block_index
        );
    }

    #[test]
    fn lazy_refinement_handles_one_to_two_two_to_one_and_clause_splits() {
        // 1:2 target split inside same group.
        let src = "One long sentence.";
        let tgt = [Some("前半句。后半句。".into())];
        let plan = Plan::new(src, &tgt).unwrap();
        assert_eq!(plan.inputs.len(), 3);
        let base = vec![vec![1.0, 0.0], vec![0.0, 1.0], vec![0.0, 1.0]];
        let mut seen = Vec::new();
        let pairs = plan.pairs(&base, PROVIDER_MIN_COSINE, |texts| {
            seen = texts.to_vec();
            Some(vec![vec![1.0, 0.0]])
        });
        assert_eq!(seen, vec!["前半句。 后半句。"]);
        assert_eq!(
            pairs,
            vec![SentenceAlignmentPair {
                source_start: 0,
                source_end: src.len() as u32,
                target_block_index: 0,
                target_start: 0,
                target_end: "前半句。后半句。".encode_utf16().count() as u32,
            }]
        );

        // 2:1 source merge inside same group.
        let src = "First part. Second part.";
        let tgt = [Some("合并后的句子。".into())];
        let plan = Plan::new(src, &tgt).unwrap();
        assert_eq!(plan.inputs.len(), 3);
        let base = vec![vec![0.0, 1.0], vec![0.0, 1.0], vec![1.0, 0.0]];
        let mut seen = Vec::new();
        let pairs = plan.pairs(&base, PROVIDER_MIN_COSINE, |texts| {
            seen = texts.to_vec();
            Some(vec![vec![1.0, 0.0]])
        });
        assert_eq!(seen, vec!["First part. Second part."]);
        assert_eq!(
            pairs,
            vec![SentenceAlignmentPair {
                source_start: 0,
                source_end: src.len() as u32,
                target_block_index: 0,
                target_start: 0,
                target_end: "合并后的句子。".encode_utf16().count() as u32,
            }]
        );
    }

    #[test]
    fn rejects_inputs_above_1024_sentences_per_side() {
        let source = (0..1025)
            .map(|i| format!("Sentence {i}."))
            .collect::<Vec<_>>()
            .join(" ");
        assert!(Plan::new(&source, &[Some("一句。".into())]).is_none());
    }
}
