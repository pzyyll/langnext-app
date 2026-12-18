use std::ops::Range;

use super::{
    LocalDocumentLocation, LocalDocumentLocationKind, LocalDocumentPrepareStatus,
    LocalDocumentSegment, PrepareError, RenderError, segment_id,
};

const LF: u8 = 10;
const CR: u8 = 13;
const TAB: u8 = 9;
const SPACE: u8 = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Encoding {
    Utf8,
    Utf16Le,
    Utf16Be,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Newline {
    Lf,
    CrLf,
    Cr,
}

impl Newline {
    fn push(self, output: &mut String) {
        match self {
            Self::Lf => output.push(LF as char),
            Self::CrLf => {
                output.push(CR as char);
                output.push(LF as char);
            }
            Self::Cr => output.push(CR as char),
        }
    }
}

#[derive(Debug)]
pub(crate) struct TxtDocument {
    source: String,
    encoding: Encoding,
    utf8_bom: bool,
    newline: Newline,
    replacements: Vec<Replacement>,
    pub segments: Vec<LocalDocumentSegment>,
}

#[derive(Debug)]
struct Replacement {
    range: Range<usize>,
}

pub(crate) fn prepare(bytes: &[u8]) -> Result<TxtDocument, PrepareError> {
    let (source, encoding, utf8_bom) = decode(bytes)?;
    let newline = detect_newline(&source);
    let mut replacements = Vec::new();
    let mut segments = Vec::new();

    for (index, range) in paragraph_ranges(&source).into_iter().enumerate() {
        let text = join_soft_lines(&source[range.clone()]);
        if text.trim().is_empty() {
            continue;
        }
        let id = segment_id(segments.len());
        segments.push(LocalDocumentSegment {
            id,
            text,
            location: Some(LocalDocumentLocation {
                kind: LocalDocumentLocationKind::Paragraph,
                index: Some(index as u32),
            }),
        });
        replacements.push(Replacement { range });
    }

    Ok(TxtDocument {
        source,
        encoding,
        utf8_bom,
        newline,
        replacements,
        segments,
    })
}

impl TxtDocument {
    pub(crate) fn render(&self, translations: &[String]) -> Result<Vec<u8>, RenderError> {
        let mut output = String::with_capacity(self.source.len());
        let mut cursor = 0;
        for (replacement, translation) in self.replacements.iter().zip(translations) {
            output.push_str(&self.source[cursor..replacement.range.start]);
            output.push_str(&normalize_newlines(translation, self.newline));
            cursor = replacement.range.end;
        }
        output.push_str(&self.source[cursor..]);
        Ok(encode(&output, self.encoding, self.utf8_bom))
    }
}

pub(crate) fn decode(bytes: &[u8]) -> Result<(String, Encoding, bool), PrepareError> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        let source = String::from_utf8(rest.to_vec())
            .map_err(|_| PrepareError::new(LocalDocumentPrepareStatus::Invalid))?;
        return Ok((source, Encoding::Utf8, true));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return decode_utf16(rest, true).map(|source| (source, Encoding::Utf16Le, false));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return decode_utf16(rest, false).map(|source| (source, Encoding::Utf16Be, false));
    }
    let source = String::from_utf8(bytes.to_vec())
        .map_err(|_| PrepareError::new(LocalDocumentPrepareStatus::Invalid))?;
    Ok((source, Encoding::Utf8, false))
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> Result<String, PrepareError> {
    if !bytes.len().is_multiple_of(2) {
        return Err(PrepareError::new(LocalDocumentPrepareStatus::Invalid));
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    String::from_utf16(&units).map_err(|_| PrepareError::new(LocalDocumentPrepareStatus::Invalid))
}

pub(crate) fn encode(source: &str, encoding: Encoding, utf8_bom: bool) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(source.len() + 3);
    match encoding {
        Encoding::Utf8 => {
            if utf8_bom {
                bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            bytes.extend_from_slice(source.as_bytes());
        }
        Encoding::Utf16Le => {
            bytes.extend_from_slice(&[0xFF, 0xFE]);
            for unit in source.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
        }
        Encoding::Utf16Be => {
            bytes.extend_from_slice(&[0xFE, 0xFF]);
            for unit in source.encode_utf16() {
                bytes.extend_from_slice(&unit.to_be_bytes());
            }
        }
    }
    bytes
}

pub(crate) fn detect_newline(source: &str) -> Newline {
    let bytes = source.as_bytes();
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == CR {
            let newline = if bytes.get(index + 1) == Some(&LF) {
                Newline::CrLf
            } else {
                Newline::Cr
            };
            return newline;
        }
        if *byte == LF {
            return Newline::Lf;
        }
    }
    Newline::Lf
}

fn paragraph_ranges(source: &str) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    let mut block_start = None;
    let mut block_end = 0;
    let bytes = source.as_bytes();
    let mut cursor = 0;

    while cursor < bytes.len() {
        let start = cursor;
        while cursor < bytes.len() && bytes[cursor] != LF && bytes[cursor] != CR {
            cursor += 1;
        }
        let content_end = cursor;
        if cursor < bytes.len() {
            if bytes[cursor] == CR {
                cursor += 1;
                if bytes.get(cursor) == Some(&LF) {
                    cursor += 1;
                }
            } else {
                cursor += 1;
            }
        }

        let blank = source[start..content_end]
            .bytes()
            .all(|byte| matches!(byte, SPACE | TAB));
        if blank {
            if let Some(start) = block_start.take() {
                push_trimmed_range(source, start, block_end, &mut ranges);
            }
        } else {
            if block_start.is_none() {
                block_start = Some(start);
            }
            block_end = content_end;
        }
    }
    if let Some(start) = block_start.take() {
        push_trimmed_range(source, start, block_end, &mut ranges);
    }
    ranges
}

fn push_trimmed_range(source: &str, start: usize, end: usize, ranges: &mut Vec<Range<usize>>) {
    let mut trimmed_start = start;
    let mut trimmed_end = end;
    while trimmed_start < trimmed_end && matches!(source.as_bytes()[trimmed_start], SPACE | TAB) {
        trimmed_start += 1;
    }
    while trimmed_end > trimmed_start && matches!(source.as_bytes()[trimmed_end - 1], SPACE | TAB) {
        trimmed_end -= 1;
    }
    if trimmed_start < trimmed_end {
        ranges.push(trimmed_start..trimmed_end);
    }
}

fn join_soft_lines(raw: &str) -> String {
    let mut output = String::with_capacity(raw.len());
    for (index, line) in raw
        .as_bytes()
        .split(|byte| matches!(*byte, LF | CR))
        .enumerate()
    {
        if index > 0 {
            output.push(' ');
        }
        let line = std::str::from_utf8(line).unwrap_or_default();
        output.push_str(line.trim_matches(|ch| matches!(ch as u8, SPACE | TAB)));
    }
    output
}

pub(crate) fn normalize_newlines(text: &str, newline: Newline) -> String {
    let mut output = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == CR as char {
            if chars.peek() == Some(&(LF as char)) {
                chars.next();
            }
            newline.push(&mut output);
        } else if ch == LF as char {
            newline.push(&mut output);
        } else {
            output.push(ch);
        }
    }
    output
}
