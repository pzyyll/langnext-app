//! Conservative local sentence alignment for Quick Translate results.

use std::{borrow::Cow, collections::HashMap};

use nsh_core::prelude::*;
use unicode_segmentation::UnicodeSegmentation;

mod matching;
mod source_blocks;

#[cfg(any(windows, target_os = "macos"))]
mod semantic;

/// Matched UTF-16 ranges between the source text and one visible target prose block.
#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct SentenceAlignmentPair {
    /// Inclusive UTF-16 offset where the source sentence begins.
    pub source_start: u32,
    /// Exclusive UTF-16 offset where the source sentence ends.
    pub source_end: u32,
    /// Zero-based index into the caller's `target_blocks` array.
    pub target_block_index: u32,
    /// Inclusive UTF-16 offset where the target sentence begins inside `target_blocks[target_block_index]`.
    pub target_start: u32,
    /// Exclusive UTF-16 offset where the target sentence ends inside `target_blocks[target_block_index]`.
    pub target_end: u32,
}

/// One file in the pinned offline semantic model.
#[derive(Debug, JsObject)]
pub struct SemanticModelAsset {
    /// File index used by the native installer.
    pub id: u32,
    /// Exact number of bytes in the file.
    pub bytes: u32,
    /// Public download URL. It receives no input or result text.
    pub url: String,
}

#[cfg(any(windows, target_os = "macos"))]
async fn semantic_worker<T: Send + 'static>(
    operation: impl FnOnce(&std::path::Path) -> T + Send + 'static,
) -> Result<T, String> {
    let directory = nsh_core::data_dir().ok_or("The app data directory is unavailable.")?;
    blocking(move || operation(&semantic::directory(&directory)))
        .await
        .map_err(|_| "The semantic alignment worker failed.".into())
}

/// Local sentence boundary splitting and conservative alignment.
#[module]
pub struct SentenceAlignmentNative;

#[module]
impl SentenceAlignmentNative {
    /// Aligns matching sentences between `source_text` and visible target prose `target_blocks`.
    pub fn align(
        source_text: String,
        target_blocks: Vec<Option<String>>,
    ) -> Vec<SentenceAlignmentPair> {
        align_blocks(&source_text, &target_blocks)
    }

    /// Ordered raw spans and candidate clauses to embed with a provider.
    pub fn embedding_inputs(
        source_text: String,
        target_blocks: Vec<Option<String>>,
    ) -> Vec<String> {
        matching::Plan::new(&source_text, &target_blocks)
            .map(|plan| plan.inputs)
            .unwrap_or_default()
    }

    /// Ordered gap merge and clause-split texts to embed for a second refinement pass.
    pub async fn refinement_inputs(
        source_text: String,
        target_blocks: Vec<Option<String>>,
        base_embeddings: Vec<Vec<f32>>,
        e5: bool,
    ) -> Result<Vec<String>, String> {
        blocking(move || {
            matching::external_refinement_inputs(&source_text, &target_blocks, base_embeddings, e5)
        })
        .await
        .map_err(|_| "The semantic alignment worker failed.")?
    }

    /// Aligns provider base vectors combined with refinement vectors from refinementInputs.
    pub async fn align_refined_embeddings(
        source_text: String,
        target_blocks: Vec<Option<String>>,
        base_embeddings: Vec<Vec<f32>>,
        refinement_embeddings: Vec<Vec<f32>>,
        e5: bool,
    ) -> Result<Vec<SentenceAlignmentPair>, String> {
        blocking(move || {
            matching::external_refined(
                &source_text,
                &target_blocks,
                base_embeddings,
                refinement_embeddings,
                e5,
            )
        })
        .await
        .map_err(|_| "The semantic alignment worker failed.")?
    }

    /// Aligns provider vectors in the order returned by embeddingInputs.
    pub async fn align_embeddings(
        source_text: String,
        target_blocks: Vec<Option<String>>,
        embeddings: Vec<Vec<f32>>,
        e5: bool,
    ) -> Result<Vec<SentenceAlignmentPair>, String> {
        blocking(move || matching::external(&source_text, &target_blocks, embeddings, e5))
            .await
            .map_err(|_| "The semantic alignment worker failed.")?
    }

    /// Releases the offline runtime and removes its model files.
    pub async fn remove_semantic_model() -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        return semantic_worker(semantic::remove).await?;
        #[cfg(not(any(windows, target_os = "macos")))]
        Ok(())
    }

    /// Whether the host can load ONNX Runtime, so the local model can run at all.
    pub fn runtime_available() -> bool {
        crate::onnx_runtime::load()
    }

    /// Opens the folder holding the offline semantic model in the system file manager.
    pub fn open_semantic_model_folder() -> bool {
        #[cfg(any(windows, target_os = "macos"))]
        {
            // Sync module calls can run before the reactive runtime is entered;
            // only the engine-level data directory is available there.
            let Some(root) = nsh_core::data_dir() else {
                log::warn!("There is no data folder for the semantic model.");
                return false;
            };
            crate::app_paths::open_existing_folder_path(&semantic::directory(&root))
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        false
    }

    /// Lists the Windows offline model files without issuing any requests.
    pub fn model_assets() -> Vec<SemanticModelAsset> {
        #[cfg(any(windows, target_os = "macos"))]
        return semantic::assets();
        #[cfg(not(any(windows, target_os = "macos")))]
        Vec::new()
    }

    /// Whether the pinned model files are present with their expected sizes, without hashing them.
    pub async fn model_ready() -> bool {
        #[cfg(any(windows, target_os = "macos"))]
        return semantic_worker(semantic::ready).await.unwrap_or(false);
        #[cfg(not(any(windows, target_os = "macos")))]
        false
    }

    /// Writes a bounded chunk to the temporary file for a model asset.
    pub async fn append_model_chunk(id: u32, offset: u32, chunk: Vec<u8>) -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        return semantic_worker(move |directory| semantic::append(directory, id, offset, &chunk))
            .await?;
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = (id, offset, chunk);
            Err("Semantic alignment is not available on this platform.".into())
        }
    }

    /// Checks the downloaded file against the pinned digest before publishing it.
    pub async fn finish_model_asset(id: u32) -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        return semantic_worker(move |directory| semantic::finish(directory, id)).await?;
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = id;
            Err("Semantic alignment is not available on this platform.".into())
        }
    }

    /// Removes interrupted temporary downloads without removing installed files.
    pub async fn clean_model_download() {
        #[cfg(any(windows, target_os = "macos"))]
        let _ = semantic_worker(semantic::cleanup).await;
    }

    /// Prepares the verified local semantic model runtime without network access.
    pub async fn prepare_semantic_model() -> bool {
        #[cfg(any(windows, target_os = "macos"))]
        return semantic_worker(semantic::prepare).await.unwrap_or(false);
        #[cfg(not(any(windows, target_os = "macos")))]
        false
    }

    /// Frees the prepared semantic model runtime; the next alignment prepares it again.
    pub async fn release_semantic_model() {
        #[cfg(any(windows, target_os = "macos"))]
        let _ = blocking(semantic::release).await;
    }

    /// Cooperatively stops any in-flight local semantic alignment before its next batch.
    pub fn cancel_semantic() {
        #[cfg(any(windows, target_os = "macos"))]
        semantic::cancel();
    }

    /// Aligns completed text on a blocking worker, without network access.
    pub async fn align_semantic(
        source_text: String,
        target_blocks: Vec<Option<String>>,
    ) -> Result<Option<Vec<SentenceAlignmentPair>>, String> {
        #[cfg(any(windows, target_os = "macos"))]
        return semantic_worker(move |directory| {
            semantic::align(directory, &source_text, &target_blocks)
        })
        .await?;
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = (source_text, target_blocks);
            Ok(None)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum BlockKind {
    Paragraph,
    Heading,
    TableCell,
    ListItem,
}

#[derive(Debug, Clone)]
pub(super) struct Sentence<'a> {
    pub(super) block_index: u32,
    pub(super) group_id: usize,
    pub(super) kind: BlockKind,
    pub(super) utf16_start: u32,
    pub(super) utf16_end: u32,
    pub(super) text: &'a str,
    pub(super) embed_text: Cow<'a, str>,
}

#[derive(Debug, Clone, Copy)]
struct GroupSpan {
    start_sentence: usize,
    end_sentence: usize,
}

fn build_utf16_offsets(text: &str) -> Vec<u32> {
    let mut offsets = vec![0u32; text.len() + 1];
    let mut utf16 = 0u32;
    for (byte_idx, ch) in text.char_indices() {
        offsets[byte_idx] = utf16;
        utf16 += ch.len_utf16() as u32;
    }
    offsets[text.len()] = utf16;
    offsets
}

fn is_markdown_heading_marker(word: &str) -> bool {
    (1..=6).contains(&word.len()) && word.bytes().all(|byte| byte == b'#')
}

fn is_markdown_list_marker(word: &str) -> bool {
    matches!(word, "-" | "+" | "*")
        || word.strip_suffix(['.', ')']).is_some_and(|number| {
            !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
        })
}

fn prose_group_byte_ranges(text: &str) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut groups = Vec::new();
    let mut active: Option<(usize, usize)> = None;
    let mut i = 0usize;

    while i < bytes.len() {
        let line_start = i;
        while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
            i += 1;
        }
        let line_end = i;
        if i < bytes.len() {
            if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                i += 2;
            } else {
                i += 1;
            }
        }
        let first_word = text[line_start..line_end].split_whitespace().next();
        let heading = first_word.is_some_and(is_markdown_heading_marker);
        if (first_word.is_none() || heading || first_word.is_some_and(is_markdown_list_marker))
            && let Some(group) = active.take()
        {
            groups.push(group);
        }
        if heading {
            groups.push((line_start, line_end));
        } else if first_word.is_some() {
            let start = active.map_or(line_start, |(start, _)| start);
            active = Some((start, line_end));
        }
    }

    if let Some(group) = active {
        groups.push(group);
    }
    groups
}

fn is_sentence_candidate(trimmed: &str) -> bool {
    trimmed.chars().any(char::is_alphanumeric)
}

fn count_inline_marker(text: &str, marker: &str) -> usize {
    match marker {
        "*" | "_" => {
            let needle = marker.as_bytes()[0];
            let bytes = text.as_bytes();
            let mut count = 0usize;
            let mut i = 0usize;
            while i < bytes.len() {
                if bytes[i] == needle {
                    let run_start = i;
                    while i < bytes.len() && bytes[i] == needle {
                        i += 1;
                    }
                    if i - run_start == 1 {
                        count += 1;
                    }
                } else {
                    i += 1;
                }
            }
            count
        }
        _ => text.matches(marker).count(),
    }
}

fn closing_inline_marker_len(current: &str, after: &str) -> usize {
    for marker in ["**", "__", "~~", "`", "*", "_"] {
        if let Some(rest) = after.strip_prefix(marker)
            && (rest.is_empty() || rest.starts_with(char::is_whitespace))
            && !count_inline_marker(current, marker).is_multiple_of(2)
        {
            return marker.len();
        }
    }
    0
}

fn is_standalone_ordinal_prefix(trimmed: &str) -> bool {
    let mut s = trimmed;
    if let Some(first_space) = s.find(char::is_whitespace)
        && is_markdown_heading_marker(&s[..first_space])
    {
        s = s[first_space..].trim_start();
    }
    for prefix in ["**", "__", "*", "_"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest;
            break;
        }
    }
    let Some(body) = s.strip_suffix('.') else {
        return false;
    };
    if body.is_empty() || body.len() > 8 {
        return false;
    }
    if body.len() == 1 && body.as_bytes()[0].is_ascii_alphabetic() {
        return true;
    }
    let mut parts = body.split('.').peekable();
    while let Some(part) = parts.next() {
        if part.is_empty() {
            return false;
        }
        if parts.peek().is_none() {
            let bytes = part.as_bytes();
            let digit_prefix = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
            let tail = &bytes[digit_prefix..];
            return digit_prefix > 0
                && (tail.is_empty() || (tail.len() == 1 && tail[0].is_ascii_alphabetic()));
        }
        if !part.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    false
}

fn sentence_segments(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let boundaries: Vec<(usize, &str)> = text.split_sentence_bound_indices().collect();
    let mut raw: Vec<(usize, usize)> = Vec::with_capacity(boundaries.len());
    let mut next_start: Option<usize> = None;
    let mut straight_quote_open = false;

    for (idx, &(offset, segment)) in boundaries.iter().enumerate() {
        let trimmed_segment = segment.trim_end();
        let start = next_start.take().unwrap_or(offset);
        let mut end = offset + trimmed_segment.len();
        if end <= start {
            continue;
        }
        let current = &text[start..end];
        straight_quote_open ^= !current
            .bytes()
            .filter(|&ch| ch == b'"')
            .count()
            .is_multiple_of(2);

        let close_len = closing_inline_marker_len(current, &text[end..]);
        if close_len > 0 {
            end += close_len;
            next_start = Some(end);
        } else if let Some(&(_, next)) = boundaries.get(idx + 1) {
            // Unicode sentence boundaries can keep the next sentence's opening quote with the terminator.
            let opening_quote = match current.chars().next_back() {
                Some('“') if next.contains('”') => Some('“'),
                Some('"') if straight_quote_open && next.contains('"') => Some('"'),
                _ => None,
            };
            if let Some(quote) = opening_quote {
                end -= quote.len_utf8();
                next_start = Some(end);
            }
        }
        if end > start {
            raw.push((start, end));
        }
    }

    let mut merged = Vec::with_capacity(raw.len());
    let mut iter = raw.into_iter().peekable();
    while let Some((seg_start, mut seg_end)) = iter.next() {
        while is_standalone_ordinal_prefix(text[seg_start..seg_end].trim())
            && let Some(&(_, next_end)) = iter.peek()
        {
            seg_end = next_end;
            iter.next();
        }
        merged.push((seg_start, &text[seg_start..seg_end]));
    }
    merged.into_iter()
}

fn collect_block_sentences_in_range<'a>(
    text: &'a str,
    utf16_map: &[u32],
    range_start: usize,
    range_end: usize,
    block_index: u32,
    sentences: &mut Vec<Sentence<'a>>,
    groups: &mut Vec<GroupSpan>,
) {
    for (rel_group_start, rel_group_end) in prose_group_byte_ranges(&text[range_start..range_end]) {
        let group_start = range_start + rel_group_start;
        let group_end = range_start + rel_group_end;
        let group_id = groups.len();
        let start_sentence = sentences.len();
        let slice = &text[group_start..group_end];
        // Replace each break byte with a space so the sentence offsets still index the original text.
        let prose = if slice.contains(['\r', '\n']) {
            Cow::Owned(slice.replace(['\r', '\n'], " "))
        } else {
            Cow::Borrowed(slice)
        };
        for (rel_start, segment) in sentence_segments(&prose) {
            let start_trimmed = segment.trim_start();
            let trimmed = start_trimmed.trim_end();
            if !is_sentence_candidate(trimmed) {
                continue;
            }
            let abs_start = group_start + rel_start + segment.len() - start_trimmed.len();
            let abs_end = abs_start + trimmed.len();
            let raw = &text[abs_start..abs_end];
            sentences.push(Sentence {
                block_index,
                group_id,
                kind: BlockKind::Paragraph,
                utf16_start: utf16_map[abs_start],
                utf16_end: utf16_map[abs_end],
                text: raw,
                embed_text: Cow::Borrowed(raw),
            });
        }
        let end_sentence = sentences.len();
        if end_sentence > start_sentence {
            groups.push(GroupSpan {
                start_sentence,
                end_sentence,
            });
        }
    }
}

fn collect_block_sentences<'a>(
    text: &'a str,
    block_index: u32,
    sentences: &mut Vec<Sentence<'a>>,
    groups: &mut Vec<GroupSpan>,
) {
    let utf16_map = build_utf16_offsets(text);
    collect_block_sentences_in_range(
        text,
        &utf16_map,
        0,
        text.len(),
        block_index,
        sentences,
        groups,
    );
}

fn is_literal_anchor_token(token: &str) -> bool {
    let bytes = token.as_bytes();
    bytes.iter().any(u8::is_ascii_digit)
        || (bytes.len() >= 2 && bytes.iter().all(u8::is_ascii_uppercase))
}

fn is_name_anchor_token(token: &str) -> bool {
    const MIN_NAME_ANCHOR_LEN: usize = 4;
    let bytes = token.as_bytes();
    bytes.len() >= MIN_NAME_ANCHOR_LEN
        && bytes[0].is_ascii_uppercase()
        && bytes[1..].iter().all(u8::is_ascii_lowercase)
}

fn for_each_anchor_token<'a>(
    text: &'a str,
    is_candidate: impl Fn(&str) -> bool,
    mut visit: impl FnMut(&'a str),
) {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            let token = &text[start..i];
            if is_candidate(token) {
                visit(token);
            }
        } else {
            i += 1;
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
enum UniqueSentence {
    #[default]
    None,
    One(usize),
    Multiple,
}

impl UniqueSentence {
    fn record(&mut self, sentence_idx: usize) {
        *self = match *self {
            Self::None => Self::One(sentence_idx),
            Self::One(prev) if prev == sentence_idx => Self::One(prev),
            Self::One(_) | Self::Multiple => Self::Multiple,
        };
    }

    fn index(self) -> Option<usize> {
        match self {
            Self::One(idx) => Some(idx),
            Self::None | Self::Multiple => None,
        }
    }
}

fn filter_non_conflicting_monotonic(candidates: &mut Vec<(usize, usize)>) {
    candidates.sort_unstable();
    candidates.dedup();
    let snapshot = candidates.clone();
    candidates.retain(|&(s_a, t_a)| {
        !snapshot.iter().any(|&(s_b, t_b)| {
            if s_a == s_b && t_a == t_b {
                return false;
            }
            s_a == s_b || t_a == t_b || (s_a < s_b && t_a > t_b) || (s_a > s_b && t_a < t_b)
        })
    });
}

fn collect_token_anchors(
    source_sentences: &[Sentence<'_>],
    target_sentences: &[Sentence<'_>],
    is_candidate: impl Fn(&str) -> bool,
) -> Vec<(usize, usize)> {
    let mut occurrences: HashMap<&str, (UniqueSentence, UniqueSentence)> = HashMap::new();
    for (idx, sentence) in source_sentences.iter().enumerate() {
        for_each_anchor_token(sentence.text, &is_candidate, |token| {
            occurrences.entry(token).or_default().0.record(idx);
        });
    }
    for (idx, sentence) in target_sentences.iter().enumerate() {
        for_each_anchor_token(sentence.text, &is_candidate, |token| {
            occurrences.entry(token).or_default().1.record(idx);
        });
    }

    occurrences
        .into_values()
        .filter_map(|(src, tgt)| Some((src.index()?, tgt.index()?)))
        .collect()
}

fn count_paired_double_quotes(text: &str) -> usize {
    let mut straight_quotes = 0usize;
    let mut curly_open = 0usize;
    let mut curly_pairs = 0usize;

    for ch in text.chars() {
        match ch {
            '"' => straight_quotes += 1,
            '\u{201C}' => curly_open += 1,
            '\u{201D}' => {
                if curly_open == 0 {
                    return 0;
                }
                curly_open -= 1;
                curly_pairs += 1;
            }
            _ => {}
        }
    }

    if curly_open != 0 || !straight_quotes.is_multiple_of(2) {
        return 0;
    }
    (straight_quotes / 2) + curly_pairs
}

fn collect_quote_anchors(
    source_sentences: &[Sentence<'_>],
    target_sentences: &[Sentence<'_>],
    accepted_literals: &[(usize, usize)],
) -> Vec<(usize, usize)> {
    if accepted_literals.is_empty() {
        return Vec::new();
    }

    let mut by_count: HashMap<usize, (UniqueSentence, UniqueSentence)> = HashMap::new();
    for (idx, sentence) in source_sentences.iter().enumerate() {
        let count = count_paired_double_quotes(sentence.text);
        if count >= 2 {
            by_count.entry(count).or_default().0.record(idx);
        }
    }
    for (idx, sentence) in target_sentences.iter().enumerate() {
        let count = count_paired_double_quotes(sentence.text);
        if count >= 2 {
            by_count.entry(count).or_default().1.record(idx);
        }
    }

    let mut candidates: Vec<(usize, usize)> = by_count
        .into_values()
        .filter_map(|(src, tgt)| Some((src.index()?, tgt.index()?)))
        .filter(|&(sq, tq)| {
            let has_other_literal = accepted_literals
                .iter()
                .any(|&(sl, tl)| (sl, tl) != (sq, tq));
            let order_ok = accepted_literals.iter().all(|&(sl, tl)| {
                (sq == sl && tq == tl) || (sq < sl && tq < tl) || (sq > sl && tq > tl)
            });
            has_other_literal && order_ok
        })
        .collect();
    filter_non_conflicting_monotonic(&mut candidates);
    candidates
}

fn has_excluded_block_between(
    target_blocks: &[Option<String>],
    before: &Sentence<'_>,
    after: &Sentence<'_>,
) -> bool {
    target_blocks[before.block_index as usize..=after.block_index as usize]
        .iter()
        .any(Option::is_none)
}

fn collect_bounded_name_anchors(
    source_sentences: &[Sentence<'_>],
    target_sentences: &[Sentence<'_>],
    target_blocks: &[Option<String>],
    accepted: &[(usize, usize)],
) -> Vec<(usize, usize)> {
    if accepted.len() < 2 {
        return Vec::new();
    }

    collect_token_anchors(source_sentences, target_sentences, is_name_anchor_token)
        .into_iter()
        .filter(|&(source, target)| {
            let next = accepted.partition_point(|&(index, _)| index < source);
            if next == 0 || next == accepted.len() {
                return false;
            }
            let (left_source, left_target) = accepted[next - 1];
            let (right_source, right_target) = accepted[next];
            source < right_source
                && left_target < target
                && target < right_target
                && source - left_source == target - left_target
                && right_source - source == right_target - target
                && !has_excluded_block_between(
                    target_blocks,
                    &target_sentences[left_target],
                    &target_sentences[right_target],
                )
        })
        .collect()
}

fn fill_single_sentence_gaps(
    accepted: &[(usize, usize)],
    source_sentences: &[Sentence<'_>],
    source_groups: &[GroupSpan],
    target_sentences: &[Sentence<'_>],
    target_groups: &[GroupSpan],
    target_blocks: &[Option<String>],
) -> Vec<(usize, usize)> {
    let mut pairs = accepted.to_vec();

    for (idx, &(s_idx, t_idx)) in accepted.iter().enumerate() {
        let sg = source_sentences[s_idx].group_id;
        let tg = target_sentences[t_idx].group_id;
        let is_first_in_pair = idx == 0
            || (source_sentences[accepted[idx - 1].0].group_id != sg
                && target_sentences[accepted[idx - 1].1].group_id != tg);
        if is_first_in_pair {
            let s_start = source_groups[sg].start_sentence;
            let t_start = target_groups[tg].start_sentence;
            if s_idx - s_start == 1 && t_idx - t_start == 1 {
                pairs.push((s_start, t_start));
            }
        }

        let is_last_in_pair = idx + 1 == accepted.len()
            || (source_sentences[accepted[idx + 1].0].group_id != sg
                && target_sentences[accepted[idx + 1].1].group_id != tg);
        if is_last_in_pair {
            let s_end = source_groups[sg].end_sentence;
            let t_end = target_groups[tg].end_sentence;
            if s_end - (s_idx + 1) == 1 && t_end - (t_idx + 1) == 1 {
                pairs.push((s_idx + 1, t_idx + 1));
            }
        }
    }

    for window in accepted.windows(2) {
        let (s_a, t_a) = window[0];
        let (s_b, t_b) = window[1];
        if s_b - s_a == 2
            && t_b - t_a == 2
            && !has_excluded_block_between(
                target_blocks,
                &target_sentences[t_a],
                &target_sentences[t_b],
            )
        {
            pairs.push((s_a + 1, t_a + 1));
        }
    }

    pairs.sort_unstable();
    pairs.dedup();
    pairs
}

pub fn align_blocks(
    source_text: &str,
    target_blocks: &[Option<String>],
) -> Vec<SentenceAlignmentPair> {
    let mut source_sentences = Vec::new();
    let mut source_groups = Vec::new();
    source_blocks::collect_source_sentences(source_text, &mut source_sentences, &mut source_groups);

    let mut target_sentences = Vec::new();
    let mut target_groups = Vec::new();
    let mut has_excluded_block = false;
    for (index, block) in target_blocks.iter().enumerate() {
        match block.as_deref() {
            Some(text) => collect_block_sentences(
                text,
                index as u32,
                &mut target_sentences,
                &mut target_groups,
            ),
            None => has_excluded_block = true,
        }
    }

    if !has_excluded_block && source_sentences.len() == 1 && target_sentences.len() == 1 {
        let s = &source_sentences[0];
        let t = &target_sentences[0];
        return vec![SentenceAlignmentPair {
            source_start: s.utf16_start,
            source_end: s.utf16_end,
            target_block_index: t.block_index,
            target_start: t.utf16_start,
            target_end: t.utf16_end,
        }];
    }

    let mut accepted = collect_token_anchors(
        &source_sentences,
        &target_sentences,
        is_literal_anchor_token,
    );
    filter_non_conflicting_monotonic(&mut accepted);
    let quote_anchors = collect_quote_anchors(&source_sentences, &target_sentences, &accepted);
    accepted.extend(quote_anchors);
    accepted.sort_unstable();
    accepted.dedup();

    let name_anchors = collect_bounded_name_anchors(
        &source_sentences,
        &target_sentences,
        target_blocks,
        &accepted,
    );
    accepted.extend(name_anchors);
    accepted.sort_unstable();
    accepted.dedup();

    let paired = fill_single_sentence_gaps(
        &accepted,
        &source_sentences,
        &source_groups,
        &target_sentences,
        &target_groups,
        target_blocks,
    );

    paired
        .into_iter()
        .map(|(s_idx, t_idx)| {
            let s = &source_sentences[s_idx];
            let t = &target_sentences[t_idx];
            SentenceAlignmentPair {
                source_start: s.utf16_start,
                source_end: s.utf16_end,
                target_block_index: t.block_index,
                target_start: t.utf16_start,
                target_end: t.utf16_end,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slice_utf16(text: &str, start: u32, end: u32) -> String {
        let units: Vec<u16> = text.encode_utf16().collect();
        String::from_utf16(&units[start as usize..end as usize])
            .expect("aligned UTF-16 offsets should sit on valid character boundaries")
    }

    fn aligned_texts(source: &str, targets: &[Option<String>]) -> Vec<(String, String)> {
        align_blocks(source, targets)
            .into_iter()
            .map(|pair| {
                (
                    slice_utf16(source, pair.source_start, pair.source_end),
                    slice_utf16(
                        targets[pair.target_block_index as usize]
                            .as_deref()
                            .unwrap(),
                        pair.target_start,
                        pair.target_end,
                    ),
                )
            })
            .collect()
    }

    #[test]
    fn extracts_structured_source_blocks_with_clean_embeddings_and_exact_utf16_offsets() {
        fn collect(text: &str) -> Vec<Sentence<'_>> {
            let mut sentences = Vec::new();
            let mut groups = Vec::new();
            source_blocks::collect_source_sentences(text, &mut sentences, &mut groups);
            sentences
        }

        // GFM table splits into 12 cell groups, drops the separator row, and strips pipe noise.
        let table = [
            "| Principal | Permitted operations |",
            "| --- | --- |",
            "| Person | Existing board permissions. Assignment does not grant global administration. |",
            "| Ordinary session | All Kanban tools on by default. The user may disable individual tools in Agent tools → Kanban. No role registration required. |",
            "| Configured Orchestrator / Suggest | Read visible board data and add comments only. Disabled tools stay off. |",
            "| Configured Orchestrator / Full | Same capabilities as an ordinary session. No extra project binding or confirmation specific to AI. |",
            "| Bound Worker | The same native switches. A dispatch ID only authorizes feedback on that session’s active assignment. |",
        ]
        .join("\n");
        let table_sentences = collect(&table);
        let distinct_groups: std::collections::HashSet<_> =
            table_sentences.iter().map(|s| s.group_id).collect();
        assert_eq!(distinct_groups.len(), 12);
        assert!(
            table_sentences
                .iter()
                .all(|s| s.kind == BlockKind::TableCell)
        );
        assert!(table_sentences.iter().all(|s| !s.embed_text.contains('|')));
        assert_eq!(table_sentences[0].embed_text, "Principal");
        assert_eq!(table_sentences[1].embed_text, "Permitted operations");
        assert_eq!(table_sentences[2].embed_text, "Person");
        assert_eq!(
            slice_utf16(
                &table,
                table_sentences[2].utf16_start,
                table_sentences[2].utf16_end
            ),
            "Person"
        );
        assert_eq!(table_sentences[3].embed_text, "Existing board permissions.");
        assert_eq!(
            table_sentences[4].embed_text,
            "Assignment does not grant global administration."
        );

        // Fenced code blocks are skipped, while 4-space indented plain-text paragraphs stay prose.
        let fenced_and_indented = "Intro sentence.\n\n```ts\nconst x = 1;\n```\n\n    First indented sentence. Second sentence.";
        let fi = collect(fenced_and_indented);
        let fi_texts: Vec<_> = fi.iter().map(|s| s.embed_text.as_ref()).collect();
        assert_eq!(
            fi_texts,
            vec![
                "Intro sentence.",
                "First indented sentence.",
                "Second sentence.",
            ]
        );

        // Plain text containing '|' without a table separator stays normal prose.
        let pipes = collect("Choose A | B. Next sentence.");
        let pipe_texts: Vec<_> = pipes.iter().map(|s| s.embed_text.as_ref()).collect();
        assert_eq!(pipe_texts, vec!["Choose A | B.", "Next sentence."]);

        // Plain text angle brackets are preserved verbatim (never dropped as HTML).
        let angles = collect("Use Vec<String> here. Next sentence.");
        let angle_texts: Vec<_> = angles.iter().map(|s| s.embed_text.as_ref()).collect();
        assert_eq!(angle_texts, vec!["Use Vec<String> here.", "Next sentence."]);
        assert_eq!(
            slice_utf16(
                "Use Vec<String> here. Next sentence.",
                angles[0].utf16_start,
                angles[0].utf16_end
            ),
            "Use Vec<String> here."
        );

        // Headings stay atomic, syntax noise is stripped from embed_text, and raw UTF-16 ranges keep markers.
        let md = "## 2. Expose the same operations as tools\n\n**Parity is the release gate.** In `contract.ts`, read [docs](https://example.com).\n\n- **Card order**: Drag a card.";
        let md_s = collect(md);
        assert_eq!(md_s.len(), 4);
        assert_eq!(md_s[0].kind, BlockKind::Heading);
        assert_eq!(md_s[0].embed_text, "2. Expose the same operations as tools");
        assert_eq!(
            slice_utf16(md, md_s[0].utf16_start, md_s[0].utf16_end),
            "## 2. Expose the same operations as tools"
        );
        assert_eq!(md_s[1].embed_text, "Parity is the release gate.");
        assert_eq!(
            slice_utf16(md, md_s[1].utf16_start, md_s[1].utf16_end),
            "**Parity is the release gate.**"
        );
        assert_eq!(md_s[2].embed_text, "In contract.ts, read docs.");
        assert_eq!(
            slice_utf16(md, md_s[2].utf16_start, md_s[2].utf16_end),
            "In `contract.ts`, read [docs](https://example.com)."
        );
        assert_eq!(md_s[3].kind, BlockKind::ListItem);
        assert_eq!(md_s[3].embed_text, "Card order: Drag a card.");
        assert_eq!(
            slice_utf16(md, md_s[3].utf16_start, md_s[3].utf16_end),
            "- **Card order**: Drag a card."
        );
    }

    #[test]
    fn keeps_ordinal_prefixes_and_closing_inline_markers_attached() {
        fn collect(text: &str) -> Vec<&str> {
            let mut sentences = Vec::new();
            let mut groups = Vec::new();
            collect_block_sentences(text, 0, &mut sentences, &mut groups);
            sentences.into_iter().map(|s| s.text).collect()
        }

        for heading in [
            "2. Expose the same operations as tools",
            "2A. Share commands — Board",
            "2A. 共享命令 — 看板",
            "1.2. Overview section",
            "## 2. Expose the same operations as tools",
            "### 2B. Register tools by session — Session",
        ] {
            assert_eq!(collect(heading), vec![heading], "heading: {heading}");
        }

        assert_eq!(
            collect("See section 2. Next sentence starts here."),
            vec!["See section 2.", "Next sentence starts here."]
        );

        assert_eq!(
            collect("**Parity is the release gate.** Inventory every human Kanban operation."),
            vec![
                "**Parity is the release gate.**",
                "Inventory every human Kanban operation.",
            ]
        );
        assert_eq!(
            collect("__First.__ Next sentence."),
            vec!["__First.__", "Next sentence."]
        );
        assert_eq!(
            collect("~~First.~~ Next sentence."),
            vec!["~~First.~~", "Next sentence."]
        );
        assert_eq!(
            collect("`First.` Next sentence."),
            vec!["`First.`", "Next sentence."]
        );
        assert_eq!(
            collect("*First.* Next sentence."),
            vec!["*First.*", "Next sentence."]
        );
    }

    #[test]
    fn aligns_sentences_starting_with_double_quotes_after_a_period() {
        let source = "NSH is running.\n\nThe interface is ready. Choose \"Light\" or \"Dark\".";
        for (intro, options) in [
            ("界面已就绪。", "“浅色”或“深色”均可选择。"),
            ("界面已就绪。", "\"浅色\"或\"深色\"均可选择。"),
            ("界面提示“已就绪。”", "“浅色”或“深色”均可选择。"),
            ("界面提示\"已就绪。\"", "\"浅色\"或\"深色\"均可选择。"),
        ] {
            let target = format!("NSH 已启动。\n\n{intro}{options}");
            assert_eq!(
                aligned_texts(source, &[Some(target)]),
                [
                    ("NSH is running.".into(), "NSH 已启动。".into()),
                    ("The interface is ready.".into(), intro.into()),
                    ("Choose \"Light\" or \"Dark\".".into(), options.into()),
                ],
                "opening quotes belong to the next sentence: {intro}{options}",
            );
        }
    }

    #[test]
    fn aligns_translations_even_when_the_provider_changes_paragraphs() {
        let source_sentences = [
            "This is an AI-powered translation tool for desktop, built on the NSH Mixed framework, with its interface and state managed via TSX.",
            "For features requiring native code implementation, Rust serves as an extension point.",
            "The initial interface includes a slim sidebar, a custom title bar, and appearance settings.",
            "Options such as \"Light,\" \"Dark,\" and \"Follow system settings\" are persisted even after the application is restarted.",
        ];
        let [first, second, third, fourth] = source_sentences;
        let source = format!("{first}\n{second}\n\n{third} {fourth}");

        let cases = [
            (
                "Google Cloud",
                ["\n\n", "\n\n"],
                [
                    "这是一个基于 NSH Mixed 框架构建的桌面 AI 翻译工具，其界面和状态由 TSX 管理。",
                    "对于需要原生代码实现的功能，Rust 可作为扩展点。",
                    "初始界面包含一个简洁的侧边栏、一个自定义标题栏和外观设置。",
                    "“浅色”、“深色”和“跟随系统设置”等选项即使在应用程序重启后也会保留。",
                ],
            ),
            (
                "DeepL",
                ["\n", "\n\n"],
                [
                    "这是一个基于NSH Mixed框架开发的、面向桌面的AI驱动翻译工具，其界面和状态通过TSX进行管理。",
                    "对于需要原生代码实现的功能，Rust 作为扩展点。",
                    "初始界面包含一个简洁的侧边栏、自定义标题栏以及外观设置。",
                    "诸如“浅色”、“深色”和“遵循系统设置”等选项，即使在应用程序重启后也会被保留。",
                ],
            ),
            (
                "LLM",
                ["\n", "\n"],
                [
                    "这是一个基于NSH Mixed框架构建的桌面AI翻译工具，其界面和状态通过TSX管理。",
                    "对于需要原生代码实现的功能，Rust作为扩展点。",
                    "初始界面包括一个窄侧边栏、一个自定义标题栏和外观设置。",
                    "“浅色”、“深色”和“跟随系统设置”等选项即使在应用程序重启后也会保留。",
                ],
            ),
        ];

        for (engine, [after_first, after_second], target_sentences) in cases {
            let [first, second, third, fourth] = target_sentences;
            let plain = format!("{first}{after_first}{second}{after_second}{third}{fourth}");
            let markdown_blocks: Vec<_> = plain
                .split("\n\n")
                .map(|block| Some(block.replace('\n', " ")))
                .collect();
            let expected: Vec<_> = source_sentences
                .into_iter()
                .zip(target_sentences)
                .map(|(src, tgt)| (src.to_owned(), tgt.to_owned()))
                .collect();
            assert_eq!(
                aligned_texts(&source, &[Some(plain)]),
                expected,
                "{engine} plain text"
            );
            assert_eq!(
                aligned_texts(&source, &markdown_blocks),
                expected,
                "{engine} Markdown blocks"
            );
        }
    }

    #[test]
    fn leaves_bounded_gaps_unpaired_when_clues_are_ambiguous_or_cross_excluded_blocks() {
        let source = "NSH starts. Rust runs first. Rust runs next. TSX finishes.";
        let target = "NSH 起步。Rust 首先运行。Rust 随后运行。TSX 结束。";
        assert_eq!(
            aligned_texts(source, &[Some(target.into())]),
            [
                ("NSH starts.".into(), "NSH 起步。".into()),
                ("TSX finishes.".into(), "TSX 结束。".into()),
            ]
        );

        let source = "NSH starts. Rust runs here. TSX finishes.";
        let target = [
            Some("NSH 起步。Rust 在此运行。".into()),
            None,
            Some("TSX 结束。".into()),
        ];
        assert_eq!(
            aligned_texts(source, &target),
            [
                ("NSH starts.".into(), "NSH 起步。".into()),
                ("TSX finishes.".into(), "TSX 结束。".into()),
            ]
        );
    }

    #[test]
    fn aligns_single_english_and_chinese_sentences_with_leading_spaces_and_emoji() {
        let source = "   😀 Hello world!   ";
        let target = "  😀 你好世界！ ";
        let pairs = align_blocks(source, &[Some(target.to_owned())]);

        assert_eq!(pairs.len(), 1);
        let pair = pairs[0];
        assert_eq!(
            slice_utf16(source, pair.source_start, pair.source_end),
            "😀 Hello world!"
        );
        assert_eq!(pair.target_block_index, 0);
        assert_eq!(
            slice_utf16(target, pair.target_start, pair.target_end),
            "😀 你好世界！"
        );
    }

    #[test]
    fn rejects_blank_punctuation_only_and_excluded_single_sentence_cases() {
        assert!(align_blocks("", &[Some(String::new())]).is_empty());
        assert!(align_blocks("   \r\n  \t ", &[Some("\n\n  ".to_owned())]).is_empty());
        assert!(align_blocks(".", &[Some("。".to_owned())]).is_empty());
        assert!(align_blocks("!", &[Some("！".to_owned())]).is_empty());
        assert!(align_blocks("\"!\"", &[Some("“。”".to_owned())]).is_empty());
        assert!(align_blocks("「？」", &[Some("\"?\"".to_owned())]).is_empty());
        assert!(align_blocks("One sentence.", &[Some("唯一一句。".to_owned()), None]).is_empty());
    }

    #[test]
    fn aligns_wrapped_list_items_without_crossing_structural_boundaries() {
        let source =
            "# QUICK Translate\r\n- NSH edits\r\n  😀 the source\r\n2) TSX renders the result";
        let target = "# QUICK 翻译\n- NSH 编辑\n  😀 原文\n2) TSX 显示译文";
        assert_eq!(
            aligned_texts(source, &[Some(target.into())]),
            [
                ("# QUICK Translate".into(), "# QUICK 翻译".into()),
                (
                    "- NSH edits\r\n  😀 the source".into(),
                    "- NSH 编辑\n  😀 原文".into(),
                ),
                ("2) TSX renders the result".into(), "2) TSX 显示译文".into()),
            ]
        );
    }

    #[test]
    fn handles_crlf_blank_lines_and_repeated_sentences() {
        let source_single = "\r\n  😀 First.\r\n\r\n";
        let target_single = "\r\n 😀 第一句。\r\n\r\n";
        let pairs = align_blocks(source_single, &[Some(target_single.to_owned())]);
        assert_eq!(pairs.len(), 1);
        assert_eq!(
            slice_utf16(source_single, pairs[0].source_start, pairs[0].source_end),
            "😀 First."
        );
        assert_eq!(
            slice_utf16(target_single, pairs[0].target_start, pairs[0].target_end),
            "😀 第一句。"
        );

        assert!(
            align_blocks(
                "Repeat me.\r\n\r\nRepeat me.",
                &[Some("重复一次。\r\n\r\n重复一次。".to_owned())],
            )
            .is_empty()
        );
        assert!(
            align_blocks(
                "Same twice. Same twice.",
                &[Some("重复两次。重复两次。".to_owned())],
            )
            .is_empty()
        );
    }

    #[test]
    fn aligns_unique_literal_and_quote_anchors_when_non_conflicting() {
        let source = "Windows supports V2 right now. Langnext uses NSH and TSX safely. Try \"System\", \"Light\", or \"Dark\" modes.";
        let target = "Windows 目前支持 V2。Langnext 安全地使用 NSH 和 TSX。试试“跟随系统”、“浅色”或“深色”模式。";
        let pairs = align_blocks(source, &[Some(target.to_owned())]);

        let selected: Vec<(String, String)> = pairs
            .iter()
            .map(|p| {
                (
                    slice_utf16(source, p.source_start, p.source_end),
                    slice_utf16(target, p.target_start, p.target_end),
                )
            })
            .collect();
        assert_eq!(
            selected,
            vec![
                (
                    "Windows supports V2 right now.".to_owned(),
                    "Windows 目前支持 V2。".to_owned(),
                ),
                (
                    "Langnext uses NSH and TSX safely.".to_owned(),
                    "Langnext 安全地使用 NSH 和 TSX。".to_owned(),
                ),
                (
                    "Try \"System\", \"Light\", or \"Dark\" modes.".to_owned(),
                    "试试“跟随系统”、“浅色”或“深色”模式。".to_owned(),
                ),
            ]
        );
    }

    #[test]
    fn rejects_quote_anchor_without_literal_anchor_and_rejects_inverted_candidates() {
        // Without an accepted literal anchor elsewhere, a quote anchor alone does not align.
        let no_literal_src = "Intro sentence. Try \"System\" or \"Light\" mode.";
        let no_literal_tgt = "介绍句。尝试“系统”或“浅色”模式。";
        assert!(align_blocks(no_literal_src, &[Some(no_literal_tgt.to_owned())]).is_empty());

        // Non-anchor capitalized / lowercase / duplicate tokens never align.
        let weak_tokens_src = "Windows runs app. NSH helps one. NSH helps two.";
        let weak_tokens_tgt = "Windows 运行应用。NSH 帮助一。NSH 帮助二。";
        assert!(align_blocks(weak_tokens_src, &[Some(weak_tokens_tgt.to_owned())]).is_empty());

        // Inverted literal candidates do not align or fill gaps.
        let inverted_src = "NSH renders UI. Mid gap. TSX owns state.";
        let inverted_tgt = "TSX 管理状态。中间空档。NSH 渲染界面。";
        assert!(align_blocks(inverted_src, &[Some(inverted_tgt.to_owned())]).is_empty());

        // Conflicting literal candidates on the same sentence do not align or fill gaps.
        let conflict_src = "Use NSH and TSX. Gap tail.";
        let conflict_tgt = "使用 NSH。使用 TSX。尾部空档。";
        assert!(align_blocks(conflict_src, &[Some(conflict_tgt.to_owned())]).is_empty());

        // Quote candidate inverting an accepted literal anchor is ignored and does not fill gaps.
        let quote_invert_src = "Pick \"A\" or \"B\" here. Gap text. Use NSH cleanly.";
        let quote_invert_tgt = "干净地使用 NSH。空档文本。在此选择“A”或“B”。";
        let pairs = align_blocks(quote_invert_src, &[Some(quote_invert_tgt.to_owned())]);
        let selected: Vec<(String, String)> = pairs
            .iter()
            .map(|p| {
                (
                    slice_utf16(quote_invert_src, p.source_start, p.source_end),
                    slice_utf16(quote_invert_tgt, p.target_start, p.target_end),
                )
            })
            .collect();
        assert_eq!(
            selected,
            vec![("Use NSH cleanly.".to_owned(), "干净地使用 NSH。".to_owned(),)]
        );
    }

    #[test]
    fn fills_single_sentence_same_group_gaps_and_screenshot_paragraphs() {
        let between_src = "NSH starts. Middle gap fills here. TSX finishes.";
        let between_tgt = "NSH 起步。中间空档对齐。TSX 结束。";
        let between_pairs = align_blocks(between_src, &[Some(between_tgt.to_owned())]);
        let between_selected: Vec<(String, String)> = between_pairs
            .iter()
            .map(|p| {
                (
                    slice_utf16(between_src, p.source_start, p.source_end),
                    slice_utf16(between_tgt, p.target_start, p.target_end),
                )
            })
            .collect();
        assert_eq!(
            between_selected,
            vec![
                ("NSH starts.".to_owned(), "NSH 起步。".to_owned()),
                (
                    "Middle gap fills here.".to_owned(),
                    "中间空档对齐。".to_owned()
                ),
                ("TSX finishes.".to_owned(), "TSX 结束。".to_owned()),
            ]
        );

        let zh = "Langnext 是基于 NSH 构建的桌面应用。TSX 负责构建整个界面。\n\n初始界面包含语言、模型和外观设置。你可以在设置中选择“跟随系统”、“浅色”或“深色”。";
        let en = "Langnext is a desktop app built with NSH. TSX owns the entire interface.\n\nThe initial interface includes language, model, and appearance settings. You can pick \"System\", \"Light\", or \"Dark\" in settings.";
        let pairs = align_blocks(zh, &[Some(en.to_owned())]);
        let mapped: Vec<(String, String)> = pairs
            .iter()
            .map(|p| {
                (
                    slice_utf16(zh, p.source_start, p.source_end),
                    slice_utf16(en, p.target_start, p.target_end),
                )
            })
            .collect();
        assert_eq!(
            mapped,
            vec![
                (
                    "Langnext 是基于 NSH 构建的桌面应用。".to_owned(),
                    "Langnext is a desktop app built with NSH.".to_owned(),
                ),
                (
                    "TSX 负责构建整个界面。".to_owned(),
                    "TSX owns the entire interface.".to_owned(),
                ),
                (
                    "初始界面包含语言、模型和外观设置。".to_owned(),
                    "The initial interface includes language, model, and appearance settings."
                        .to_owned(),
                ),
                (
                    "你可以在设置中选择“跟随系统”、“浅色”或“深色”。".to_owned(),
                    "You can pick \"System\", \"Light\", or \"Dark\" in settings.".to_owned(),
                ),
            ]
        );
    }

    #[test]
    fn keeps_unanchored_equal_counts_unequal_gaps_and_unbounded_cross_group_gaps_unpaired() {
        // Unanchored equal-count text stays unpaired rather than matching by ordinal.
        assert!(
            align_blocks(
                "First unanchored. Second unanchored.",
                &[Some("第一句无锚点。第二句无锚点。".to_owned())],
            )
            .is_empty()
        );

        // Unequal gap between anchors or at group edges stays unpaired.
        let unequal_src = "NSH starts. Gap one. Gap two. TSX finishes.";
        let unequal_tgt = "NSH 起步。单一空档。TSX 结束。";
        let unequal_pairs = align_blocks(unequal_src, &[Some(unequal_tgt.to_owned())]);
        assert_eq!(unequal_pairs.len(), 2);

        // One anchor does not fill a gap across blank lines or excluded blocks.
        let cross_blank_src = "Before paragraph.\n\nNSH anchors here.";
        let cross_blank_tgt = "前一段。\n\n这里由 NSH 锚定。";
        let cross_blank = align_blocks(cross_blank_src, &[Some(cross_blank_tgt.to_owned())]);
        assert_eq!(cross_blank.len(), 1);
        assert_eq!(
            slice_utf16(
                cross_blank_src,
                cross_blank[0].source_start,
                cross_blank[0].source_end
            ),
            "NSH anchors here."
        );

        let cross_block_src = "Before sentence. NSH anchors here.";
        let cross_block = align_blocks(
            cross_block_src,
            &[
                Some("前一句。".to_owned()),
                None,
                Some("这里由 NSH 锚定。".to_owned()),
            ],
        );
        assert_eq!(cross_block.len(), 1);
        assert_eq!(cross_block[0].target_block_index, 2);

        let trailing_src = "NSH starts. Trailing gap fills.";
        let trailing_tgt = "NSH 起步。尾部空档对齐。";
        let trailing_pairs = align_blocks(trailing_src, &[Some(trailing_tgt.to_owned())]);
        assert_eq!(trailing_pairs.len(), 2);
        assert_eq!(
            slice_utf16(
                trailing_src,
                trailing_pairs[1].source_start,
                trailing_pairs[1].source_end
            ),
            "Trailing gap fills."
        );
        assert_eq!(
            slice_utf16(
                trailing_tgt,
                trailing_pairs[1].target_start,
                trailing_pairs[1].target_end
            ),
            "尾部空档对齐。"
        );
    }
}

#[cfg(test)]
mod embedding_tests {
    use super::*;

    #[test]
    fn external_vectors_match_split_clauses_without_e5_prefix() {
        let source = "Hello, goodbye.";
        let blocks = [None, Some("你好。再见。".into())];
        let inputs = SentenceAlignmentNative::embedding_inputs(source.into(), blocks.to_vec());
        assert_eq!(inputs, [source, "你好。", "再见。"]);
        let plan = matching::Plan::new(source, &blocks).unwrap();
        let base = vec![vec![0.6, 0., 0.8], vec![1., 0., 0.], vec![0., 1., 0.]];
        let mut seen = Vec::new();
        let pairs = plan.pairs(&base, 0.5, |texts| {
            seen = texts.to_vec();
            Some(vec![vec![0., 0., 1.], vec![1., 0., 0.], vec![0., 1., 0.]])
        });
        assert_eq!(seen, ["你好。 再见。", "Hello", "goodbye."]);
        assert_eq!(
            pairs,
            [SentenceAlignmentPair {
                source_start: 0,
                source_end: 15,
                target_block_index: 1,
                target_start: 0,
                target_end: 6
            }]
        );
        assert!(
            plan.pairs(&base, matching::E5_MIN_COSINE, |_| {
                Some(vec![vec![0., 0., 1.], vec![1., 0., 0.], vec![0., 1., 0.]])
            })
            .is_empty()
        );
    }

    #[test]
    fn two_phase_external_ffis_support_fast_path_refinement_and_legacy_length_mismatch() {
        // Clean 1:1 returns empty refinement inputs.
        let src_ok = "First sentence. Second sentence.";
        let tgt_ok = [Some("第一句。第二句。".into())];
        let base_ok = vec![vec![1., 0.], vec![0., 1.], vec![1., 0.], vec![0., 1.]];
        assert!(
            matching::external_refinement_inputs(src_ok, &tgt_ok, base_ok.clone(), false)
                .unwrap()
                .is_empty()
        );
        // Mismatched legacy mock length returns empty (not an error).
        assert!(
            matching::external_refinement_inputs(src_ok, &tgt_ok, vec![vec![1., 0.]], false)
                .unwrap()
                .is_empty()
        );

        // Gap case returns only the needed merge/clause strings and refines cleanly.
        let source = "Hello, goodbye.";
        let blocks = [None, Some("你好。再见。".into())];
        let base = vec![vec![3., 0., 4.], vec![10., 0., 0.], vec![0., 1., 0.]];
        let extra =
            matching::external_refinement_inputs(source, &blocks, base.clone(), false).unwrap();
        assert_eq!(extra, ["你好。 再见。", "Hello", "goodbye."]);
        let ref_vecs = vec![vec![0., 0., 1.], vec![1., 0., 0.], vec![0., 2., 0.]];
        assert_eq!(
            matching::external_refined(source, &blocks, base.clone(), ref_vecs.clone(), false)
                .unwrap(),
            [SentenceAlignmentPair {
                source_start: 0,
                source_end: 15,
                target_block_index: 1,
                target_start: 0,
                target_end: 6,
            }]
        );
        assert!(
            matching::external_refined(source, &blocks, base, ref_vecs, true)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn rejects_invalid_external_vectors() {
        for vectors in [
            vec![],
            vec![vec![1.], vec![0.]],
            vec![vec![1.], vec![1., 2.]],
            vec![vec![1.], vec![f32::NAN]],
        ] {
            assert!(matching::external("Hi.", &[Some("你好。".into())], vectors, false).is_err());
        }
    }
}
