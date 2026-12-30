use std::borrow::Cow;

use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag, TagEnd};

use super::{
    BlockKind, GroupSpan, Sentence, build_utf16_offsets, collect_block_sentences_in_range,
    is_sentence_candidate, sentence_segments,
};

#[derive(Debug, Clone, Copy)]
struct Piece {
    clean_start: usize,
    clean_end: usize,
    raw_start: usize,
    raw_end: usize,
}

#[derive(Debug, Clone, Copy)]
struct Wrapper {
    clean_start: usize,
    clean_end: usize,
    raw_start: usize,
    raw_end: usize,
}

struct BlockBuffer {
    kind: BlockKind,
    atomic: bool,
    tight_item: bool,
    prefix_raw_start: Option<usize>,
    clean: String,
    pieces: Vec<Piece>,
    wrappers: Vec<Wrapper>,
    in_image: usize,
    has_non_image_content: bool,
}

impl BlockBuffer {
    fn new(
        kind: BlockKind,
        atomic: bool,
        tight_item: bool,
        prefix_raw_start: Option<usize>,
    ) -> Self {
        Self {
            kind,
            atomic,
            tight_item,
            prefix_raw_start,
            clean: String::new(),
            pieces: Vec::new(),
            wrappers: Vec::new(),
            in_image: 0,
            has_non_image_content: false,
        }
    }

    fn push_piece(&mut self, text: &str, raw_start: usize, raw_end: usize) {
        if text.is_empty() {
            return;
        }
        if self.in_image == 0 && !text.trim().is_empty() {
            self.has_non_image_content = true;
        }
        let clean_start = self.clean.len();
        self.clean.push_str(text);
        let clean_end = self.clean.len();
        self.pieces.push(Piece {
            clean_start,
            clean_end,
            raw_start,
            raw_end,
        });
    }

    fn map_clean_start(&self, source: &str, clean_pos: usize) -> Option<usize> {
        let piece = self
            .pieces
            .iter()
            .find(|p| p.clean_start <= clean_pos && clean_pos < p.clean_end)?;
        let raw = if piece.clean_end - piece.clean_start == piece.raw_end - piece.raw_start {
            piece.raw_start + (clean_pos - piece.clean_start)
        } else {
            piece.raw_start
        };
        Some(clamp_char_boundary_left(source, raw.min(source.len())))
    }

    fn map_clean_end(&self, source: &str, clean_pos: usize) -> Option<usize> {
        let piece = self
            .pieces
            .iter()
            .rev()
            .find(|p| p.clean_start < clean_pos && clean_pos <= p.clean_end)?;
        let raw = if piece.clean_end - piece.clean_start == piece.raw_end - piece.raw_start {
            piece.raw_start + (clean_pos - piece.clean_start)
        } else {
            piece.raw_end
        };
        Some(clamp_char_boundary_right(source, raw.min(source.len())))
    }

    fn expand_wrappers(
        &self,
        clean_start: usize,
        clean_end: usize,
        mut raw_start: usize,
        mut raw_end: usize,
    ) -> (usize, usize) {
        loop {
            let prev = (raw_start, raw_end);
            for wrapper in &self.wrappers {
                if wrapper.clean_start >= clean_start && wrapper.clean_end <= clean_end {
                    if wrapper.clean_start == clean_start && wrapper.raw_start < raw_start {
                        raw_start = wrapper.raw_start;
                    }
                    if wrapper.clean_end == clean_end && wrapper.raw_end > raw_end {
                        raw_end = wrapper.raw_end;
                    }
                }
            }
            if (raw_start, raw_end) == prev {
                break;
            }
        }
        (raw_start, raw_end)
    }

    fn flush<'a>(
        self,
        source: &'a str,
        utf16_map: &[u32],
        sentences: &mut Vec<Sentence<'a>>,
        groups: &mut Vec<GroupSpan>,
    ) {
        if !self.has_non_image_content || self.clean.trim().is_empty() {
            return;
        }
        let group_id = groups.len();
        let start_sentence = sentences.len();

        let spans: Vec<(usize, usize)> = if self.atomic {
            let start_trimmed = self.clean.trim_start();
            let trimmed = start_trimmed.trim_end();
            if is_sentence_candidate(trimmed) {
                let cs = self.clean.len() - start_trimmed.len();
                let ce = cs + trimmed.len();
                vec![(cs, ce)]
            } else {
                Vec::new()
            }
        } else {
            sentence_segments(&self.clean)
                .filter_map(|(rel_start, segment)| {
                    let start_trimmed = segment.trim_start();
                    let trimmed = start_trimmed.trim_end();
                    if !is_sentence_candidate(trimmed) {
                        return None;
                    }
                    let cs = rel_start + segment.len() - start_trimmed.len();
                    let ce = cs + trimmed.len();
                    Some((cs, ce))
                })
                .collect()
        };

        for (idx, (clean_start, clean_end)) in spans.into_iter().enumerate() {
            let (Some(mut raw_start), Some(mut raw_end)) = (
                self.map_clean_start(source, clean_start),
                self.map_clean_end(source, clean_end),
            ) else {
                continue;
            };
            (raw_start, raw_end) = self.expand_wrappers(clean_start, clean_end, raw_start, raw_end);
            if idx == 0
                && let Some(prefix_start) = self.prefix_raw_start
                && prefix_start < raw_start
            {
                raw_start = clamp_char_boundary_left(source, prefix_start.min(source.len()));
            }
            while raw_end > raw_start
                && matches!(source.as_bytes()[raw_end - 1], b'\r' | b'\n' | b' ' | b'\t')
            {
                raw_end -= 1;
            }
            while raw_start < raw_end
                && matches!(source.as_bytes()[raw_start], b'\r' | b'\n' | b' ' | b'\t')
            {
                raw_start += 1;
            }
            if raw_end <= raw_start {
                continue;
            }
            let raw = &source[raw_start..raw_end];
            let clean_trimmed = &self.clean[clean_start..clean_end];
            let embed_text = if clean_trimmed == raw {
                Cow::Borrowed(raw)
            } else {
                Cow::Owned(clean_trimmed.to_owned())
            };
            sentences.push(Sentence {
                block_index: 0,
                group_id,
                kind: self.kind,
                utf16_start: utf16_map[raw_start],
                utf16_end: utf16_map[raw_end],
                text: raw,
                embed_text,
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

fn clamp_char_boundary_left(text: &str, mut pos: usize) -> usize {
    while pos > 0 && !text.is_char_boundary(pos) {
        pos -= 1;
    }
    pos
}

fn clamp_char_boundary_right(text: &str, mut pos: usize) -> usize {
    while pos < text.len() && !text.is_char_boundary(pos) {
        pos += 1;
    }
    pos
}

enum Container {
    FencedCode,
    IndentedCode(usize),
    Blockquote,
    List,
    Item {
        raw_start: usize,
        consumed_prefix: bool,
    },
    Table,
    TableHead,
    TableRow,
    TableCell,
    Heading,
    Paragraph,
    InlineWrapper {
        raw_start: usize,
        clean_start: usize,
    },
    Image,
}

fn in_fenced_code(stack: &[Container]) -> bool {
    stack.iter().any(|c| matches!(c, Container::FencedCode))
}

fn in_indented_code(stack: &[Container]) -> bool {
    stack
        .iter()
        .any(|c| matches!(c, Container::IndentedCode(_)))
}

fn consume_item_prefix(stack: &mut [Container]) -> Option<usize> {
    for container in stack.iter_mut().rev() {
        if let Container::Item {
            raw_start,
            consumed_prefix,
        } = container
        {
            if !*consumed_prefix {
                *consumed_prefix = true;
                return Some(*raw_start);
            }
            return None;
        }
        if matches!(
            container,
            Container::Blockquote | Container::List | Container::TableCell
        ) {
            return None;
        }
    }
    None
}

fn is_direct_item_scope(stack: &[Container]) -> bool {
    matches!(stack.last(), Some(Container::Item { .. }))
}

fn ensure_buffer<'b>(
    active: &'b mut Option<BlockBuffer>,
    stack: &mut [Container],
) -> Option<&'b mut BlockBuffer> {
    if active.is_none() && is_direct_item_scope(stack) {
        let prefix = consume_item_prefix(stack);
        *active = Some(BlockBuffer::new(BlockKind::ListItem, false, true, prefix));
    }
    active.as_mut()
}

pub(super) fn collect_source_sentences<'a>(
    source: &'a str,
    sentences: &mut Vec<Sentence<'a>>,
    groups: &mut Vec<GroupSpan>,
) {
    if source.trim().is_empty() {
        return;
    }
    let utf16_map = build_utf16_offsets(source);
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    let mut stack: Vec<Container> = Vec::new();
    let mut active: Option<BlockBuffer> = None;

    let flush = |active: &mut Option<BlockBuffer>,
                 sentences: &mut Vec<Sentence<'a>>,
                 groups: &mut Vec<GroupSpan>| {
        if let Some(buffer) = active.take() {
            buffer.flush(source, &utf16_map, sentences, groups);
        }
    };

    for (event, range) in Parser::new_ext(source, options).into_offset_iter() {
        match event {
            Event::Start(tag) => {
                if in_fenced_code(&stack) {
                    continue;
                }
                match tag {
                    Tag::CodeBlock(CodeBlockKind::Fenced(_)) => {
                        if active.as_ref().is_some_and(|b| b.tight_item) {
                            flush(&mut active, sentences, groups);
                        }
                        stack.push(Container::FencedCode);
                    }
                    Tag::CodeBlock(CodeBlockKind::Indented) => {
                        if active.as_ref().is_some_and(|b| b.tight_item) {
                            flush(&mut active, sentences, groups);
                        }
                        stack.push(Container::IndentedCode(range.start));
                    }
                    Tag::BlockQuote(_) => {
                        if active.as_ref().is_some_and(|b| b.tight_item) {
                            flush(&mut active, sentences, groups);
                        }
                        stack.push(Container::Blockquote);
                    }
                    Tag::List(_) => {
                        if active.as_ref().is_some_and(|b| b.tight_item) {
                            flush(&mut active, sentences, groups);
                        }
                        stack.push(Container::List);
                    }
                    Tag::Item => {
                        stack.push(Container::Item {
                            raw_start: range.start,
                            consumed_prefix: false,
                        });
                    }
                    Tag::Table(_) => {
                        if active.as_ref().is_some_and(|b| b.tight_item) {
                            flush(&mut active, sentences, groups);
                        }
                        stack.push(Container::Table);
                    }
                    Tag::TableHead => stack.push(Container::TableHead),
                    Tag::TableRow => stack.push(Container::TableRow),
                    Tag::TableCell => {
                        flush(&mut active, sentences, groups);
                        active = Some(BlockBuffer::new(BlockKind::TableCell, false, false, None));
                        stack.push(Container::TableCell);
                    }
                    Tag::Heading { .. } => {
                        flush(&mut active, sentences, groups);
                        active = Some(BlockBuffer::new(
                            BlockKind::Heading,
                            true,
                            false,
                            Some(range.start),
                        ));
                        stack.push(Container::Heading);
                    }
                    Tag::Paragraph => {
                        if active.as_ref().is_some_and(|b| b.tight_item) {
                            flush(&mut active, sentences, groups);
                        }
                        let prefix = consume_item_prefix(&mut stack);
                        let kind = if prefix.is_some() {
                            BlockKind::ListItem
                        } else {
                            BlockKind::Paragraph
                        };
                        active = Some(BlockBuffer::new(kind, false, false, prefix));
                        stack.push(Container::Paragraph);
                    }
                    Tag::Strong | Tag::Emphasis | Tag::Strikethrough | Tag::Link { .. } => {
                        let clean_start =
                            ensure_buffer(&mut active, &mut stack).map_or(0, |b| b.clean.len());
                        stack.push(Container::InlineWrapper {
                            raw_start: range.start,
                            clean_start,
                        });
                    }
                    Tag::Image { .. } => {
                        if let Some(buffer) = ensure_buffer(&mut active, &mut stack) {
                            buffer.in_image += 1;
                        }
                        stack.push(Container::Image);
                    }
                    _ => {}
                }
            }
            Event::End(tag_end) => match tag_end {
                TagEnd::CodeBlock => {
                    if let Some(Container::IndentedCode(start)) = stack.pop() {
                        let end = range.end.min(source.len());
                        if start < end {
                            collect_block_sentences_in_range(
                                source, &utf16_map, start, end, 0, sentences, groups,
                            );
                        }
                    }
                }
                TagEnd::Strong | TagEnd::Emphasis | TagEnd::Strikethrough | TagEnd::Link => {
                    if in_fenced_code(&stack) || in_indented_code(&stack) {
                        continue;
                    }
                    if let Some(Container::InlineWrapper {
                        raw_start,
                        clean_start,
                    }) = stack.pop()
                        && let Some(buffer) = active.as_mut()
                    {
                        buffer.wrappers.push(Wrapper {
                            clean_start,
                            clean_end: buffer.clean.len(),
                            raw_start,
                            raw_end: range.end.min(source.len()),
                        });
                    }
                }
                TagEnd::Image => {
                    if in_fenced_code(&stack) || in_indented_code(&stack) {
                        continue;
                    }
                    if matches!(stack.last(), Some(Container::Image)) {
                        stack.pop();
                        if let Some(buffer) = active.as_mut() {
                            buffer.in_image = buffer.in_image.saturating_sub(1);
                        }
                    }
                }
                TagEnd::Heading(_) | TagEnd::Paragraph | TagEnd::TableCell => {
                    if in_fenced_code(&stack) || in_indented_code(&stack) {
                        continue;
                    }
                    flush(&mut active, sentences, groups);
                    stack.pop();
                }
                TagEnd::Item => {
                    if in_fenced_code(&stack) || in_indented_code(&stack) {
                        continue;
                    }
                    flush(&mut active, sentences, groups);
                    stack.pop();
                }
                TagEnd::BlockQuote(_)
                | TagEnd::List(_)
                | TagEnd::Table
                | TagEnd::TableHead
                | TagEnd::TableRow => {
                    if in_fenced_code(&stack) || in_indented_code(&stack) {
                        continue;
                    }
                    stack.pop();
                }
                _ => {}
            },
            Event::Text(text)
            | Event::Code(text)
            | Event::InlineHtml(text)
            | Event::Html(text)
            | Event::InlineMath(text)
            | Event::DisplayMath(text) => {
                if in_fenced_code(&stack) || in_indented_code(&stack) {
                    continue;
                }
                if let Some(buffer) = ensure_buffer(&mut active, &mut stack) {
                    buffer.push_piece(&text, range.start, range.end.min(source.len()));
                }
            }
            Event::SoftBreak | Event::HardBreak => {
                if in_fenced_code(&stack) || in_indented_code(&stack) {
                    continue;
                }
                if let Some(buffer) = active.as_mut() {
                    buffer.push_piece(" ", range.start, range.end.min(source.len()));
                }
            }
            Event::FootnoteReference(label) => {
                if in_fenced_code(&stack) || in_indented_code(&stack) {
                    continue;
                }
                if let Some(buffer) = ensure_buffer(&mut active, &mut stack) {
                    let formatted = format!("[{label}]");
                    buffer.push_piece(&formatted, range.start, range.end.min(source.len()));
                }
            }
            Event::Rule | Event::TaskListMarker(_) => {}
        }
    }

    flush(&mut active, sentences, groups);
}
