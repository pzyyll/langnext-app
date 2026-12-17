use std::ops::Range;

use pulldown_cmark::{Event, Options, Parser, Tag};

use super::{
    LocalDocumentLocation, LocalDocumentLocationKind, LocalDocumentPrepareStatus,
    LocalDocumentSegment, PrepareError, RenderError, segment_id,
};

const LF: u8 = 10;
const CR: u8 = 13;
const TAB: u8 = 9;
const SPACE: u8 = 32;
const BACKSLASH: u8 = 92;

#[derive(Debug)]
pub(crate) struct MarkdownDocument {
    source: String,
    utf8_bom: bool,
    replacements: Vec<Replacement>,
    pub segments: Vec<LocalDocumentSegment>,
}

#[derive(Debug)]
struct Replacement {
    range: Range<usize>,
    in_table: bool,
}

#[derive(Debug)]
struct SegmentBuilder {
    range: Range<usize>,
    text: String,
    in_table: bool,
}

pub(crate) fn prepare(bytes: &[u8]) -> Result<MarkdownDocument, PrepareError> {
    let utf8_bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
    let content = if utf8_bom { &bytes[3..] } else { bytes };
    let source = String::from_utf8(content.to_vec())
        .map_err(|_| PrepareError::new(LocalDocumentPrepareStatus::Invalid))?;
    let base_offset = bytes.len() - content.len();
    let mut replacements = Vec::new();
    let mut segments = Vec::new();
    let mut stack = Vec::new();
    let mut current = None;

    let options = Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS;
    for (event, range) in Parser::new_ext(&source, options).into_offset_iter() {
        match event {
            Event::Start(tag) => {
                if starts_boundary(&tag) {
                    flush_current(&mut current, &mut replacements, &mut segments, base_offset);
                }
                stack.push(tag);
            }
            Event::End(_) => {
                flush_current(&mut current, &mut replacements, &mut segments, base_offset);
                stack.pop();
            }
            Event::Text(text) => {
                if !is_translatable(&stack) || text.is_empty() {
                    continue;
                }
                let in_table = stack.iter().any(|tag| matches!(tag, Tag::TableCell));
                if let Some(builder) = current.as_mut() {
                    if builder.in_table == in_table {
                        builder.text.push_str(&text);
                        builder.range.end = range.end;
                        continue;
                    }
                    flush_current(&mut current, &mut replacements, &mut segments, base_offset);
                }
                current = Some(SegmentBuilder {
                    range: range.clone(),
                    text: text.to_string(),
                    in_table,
                });
            }
            Event::SoftBreak => {
                if let Some(builder) = current.as_mut() {
                    builder.text.push(' ');
                    builder.range.end = range.end;
                }
            }
            Event::HardBreak
            | Event::Code(_)
            | Event::InlineMath(_)
            | Event::DisplayMath(_)
            | Event::Html(_)
            | Event::InlineHtml(_)
            | Event::FootnoteReference(_)
            | Event::Rule
            | Event::TaskListMarker(_) => {
                flush_current(&mut current, &mut replacements, &mut segments, base_offset);
            }
        }
    }
    flush_current(&mut current, &mut replacements, &mut segments, base_offset);

    Ok(MarkdownDocument {
        source,
        utf8_bom,
        replacements,
        segments,
    })
}

impl MarkdownDocument {
    pub(crate) fn render(&self, translations: &[String]) -> Result<Vec<u8>, RenderError> {
        let mut output = String::with_capacity(self.source.len());
        let mut cursor = 0;
        for (replacement, translation) in self.replacements.iter().zip(translations) {
            output.push_str(&self.source[cursor..replacement.range.start]);
            output.push_str(&escape_markdown(translation, replacement.in_table));
            cursor = replacement.range.end;
        }
        output.push_str(&self.source[cursor..]);

        let mut bytes = Vec::with_capacity(output.len() + 3);
        if self.utf8_bom {
            bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
        }
        bytes.extend_from_slice(output.as_bytes());
        Ok(bytes)
    }
}

fn starts_boundary(tag: &Tag<'_>) -> bool {
    matches!(
        tag,
        Tag::Link { .. }
            | Tag::Image { .. }
            | Tag::Emphasis
            | Tag::Strong
            | Tag::Strikethrough
            | Tag::Superscript
            | Tag::Subscript
            | Tag::CodeBlock(_)
            | Tag::HtmlBlock
            | Tag::MetadataBlock(_)
            | Tag::FootnoteDefinition(_)
    )
}

fn is_translatable(stack: &[Tag<'_>]) -> bool {
    let has_prose = stack.iter().any(|tag| {
        matches!(
            tag,
            Tag::Paragraph | Tag::Heading { .. } | Tag::Item | Tag::TableCell
        )
    });
    let protected = stack.iter().any(|tag| {
        matches!(
            tag,
            Tag::CodeBlock(_)
                | Tag::HtmlBlock
                | Tag::MetadataBlock(_)
                | Tag::Image { .. }
                | Tag::FootnoteDefinition(_)
        )
    });
    has_prose && !protected
}

fn flush_current(
    current: &mut Option<SegmentBuilder>,
    replacements: &mut Vec<Replacement>,
    segments: &mut Vec<LocalDocumentSegment>,
    base_offset: usize,
) {
    let Some(builder) = current.take() else {
        return;
    };
    if builder.text.trim().is_empty() {
        return;
    }
    let index = segments.len() as u32;
    let id = segment_id(index as usize);
    let kind = if builder.in_table {
        LocalDocumentLocationKind::Cell
    } else {
        LocalDocumentLocationKind::Paragraph
    };
    segments.push(LocalDocumentSegment {
        id,
        text: builder.text,
        location: Some(LocalDocumentLocation {
            kind,
            index: Some(index),
        }),
    });
    replacements.push(Replacement {
        range: (builder.range.start + base_offset)..(builder.range.end + base_offset),
        in_table: builder.in_table,
    });
}

fn escape_markdown(text: &str, in_table: bool) -> String {
    let mut output = String::with_capacity(text.len());
    let mut leading = true;
    for ch in text.chars() {
        if leading && matches!(ch as u8, SPACE | TAB) {
            output.push_str("&#32;");
            continue;
        }
        leading = false;
        if matches!(ch as u8, LF | CR | TAB) {
            output.push(' ');
        } else if ch.is_ascii_punctuation() && (ch != '|' || in_table) {
            output.push(BACKSLASH as char);
            output.push(ch);
        } else {
            output.push(ch);
        }
    }
    output
}
