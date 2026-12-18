//! Source parsing, inspection and bounded extraction.

use super::{
    AiDocumentFormat, AiExtractRequest, AiExtractResult, AiExtractSlice, AiExtractStatus,
    AiLineRange, AiSourceOpenStatus, AiValidateResult,
};

/// Largest number of lines one text extraction slice returns.
pub(crate) const MAX_EXTRACT_LINES: u32 = 200;

/// Largest extraction range accepted from a caller.
pub(crate) const MAX_EXTRACT_RANGE_LINES: u32 = 2_000;

#[derive(Debug)]
pub(crate) struct SourceDocument {
    pub(crate) format: AiDocumentFormat,
    body: SourceBody,
}

#[derive(Debug)]
enum SourceBody {
    Text(TextSource),
}

#[derive(Debug)]
struct TextSource {
    text: String,
    lines: Vec<TextLine>,
}

#[derive(Debug, Clone, Copy)]
struct TextLine {
    start: usize,
    end: usize,
}

impl SourceDocument {
    pub(crate) fn extract(&self, request: &AiExtractRequest) -> AiExtractResult {
        match &self.body {
            SourceBody::Text(source) => source.extract(request),
        }
    }
}

impl TextSource {
    fn extract(&self, request: &AiExtractRequest) -> AiExtractResult {
        let line_count = self.lines.len() as u32;
        let default_end = line_count.min(MAX_EXTRACT_LINES);
        let requested = request.line_range.unwrap_or(AiLineRange {
            start: 1,
            end: default_end,
        });
        if requested.start == 0 || requested.end < requested.start || requested.start > line_count {
            return AiExtractResult {
                status: AiExtractStatus::InvalidRange,
                slices: Vec::new(),
            };
        }
        let requested_end = requested.end.min(line_count);
        if requested_end - requested.start + 1 > MAX_EXTRACT_RANGE_LINES {
            return AiExtractResult {
                status: AiExtractStatus::InvalidRange,
                slices: Vec::new(),
            };
        }
        let end = requested_end.min(requested.start.saturating_add(MAX_EXTRACT_LINES - 1));
        let first = &self.lines[(requested.start - 1) as usize];
        let last = &self.lines[(end - 1) as usize];
        let text = self.text[first.start..last.end].to_owned();
        let has_more = end < line_count;
        let slices = vec![AiExtractSlice {
            node_id: format!("txt:line:{}-{}", requested.start, end),
            text,
            line_start: requested.start,
            line_end: end,
            has_more,
            next_line: has_more.then_some(end + 1),
        }];
        AiExtractResult {
            status: AiExtractStatus::Ok,
            slices,
        }
    }
}

/// Validates one candidate output file against the format it will be saved as.
pub(crate) fn validate_output(format: AiDocumentFormat, bytes: &[u8]) -> AiValidateResult {
    match format {
        AiDocumentFormat::Txt => validate_txt(bytes),
        _ => invalid_output("This output format is not supported yet."),
    }
}

fn invalid_output(error: &str) -> AiValidateResult {
    AiValidateResult {
        ok: false,
        byte_length: None,
        error: Some(error.to_owned()),
    }
}

fn validate_txt(bytes: &[u8]) -> AiValidateResult {
    if bytes.is_empty() {
        return invalid_output("The output file is empty.");
    }
    let text = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let Ok(value) = std::str::from_utf8(text) else {
        return invalid_output("The output is not valid UTF-8 text.");
    };
    if value.trim().is_empty() {
        return invalid_output("The output is empty.");
    }
    AiValidateResult {
        ok: true,
        byte_length: Some(bytes.len() as u64),
        error: None,
    }
}

/// Opens one source by its base name and bytes.
pub(crate) fn open(name: &str, bytes: &[u8]) -> Result<SourceDocument, AiSourceOpenStatus> {
    if bytes.len() > super::AI_DOCUMENT_INPUT_LIMIT_BYTES {
        return Err(AiSourceOpenStatus::TooLarge);
    }
    if bytes.is_empty() {
        return Err(AiSourceOpenStatus::Empty);
    }
    let lower = name.to_ascii_lowercase();
    if !lower.ends_with(".txt") {
        return Err(AiSourceOpenStatus::Unsupported);
    }
    open_txt(bytes).map(|body| SourceDocument {
        format: AiDocumentFormat::Txt,
        body,
    })
}

fn open_txt(bytes: &[u8]) -> Result<SourceBody, AiSourceOpenStatus> {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| AiSourceOpenStatus::Invalid)?;
    if text.trim().is_empty() {
        return Err(AiSourceOpenStatus::Empty);
    }
    if text.len() > super::AI_DOCUMENT_INPUT_LIMIT_BYTES {
        return Err(AiSourceOpenStatus::TooLarge);
    }
    let lines = split_lines(text);
    if lines.is_empty() {
        return Err(AiSourceOpenStatus::Empty);
    }
    Ok(SourceBody::Text(TextSource {
        text: text.to_owned(),
        lines,
    }))
}

fn split_lines(text: &str) -> Vec<TextLine> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let mut start = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        match bytes[index] {
            b'\r' => {
                lines.push(TextLine { start, end: index });
                index += if bytes.get(index + 1) == Some(&b'\n') {
                    2
                } else {
                    1
                };
                start = index;
            }
            b'\n' => {
                lines.push(TextLine { start, end: index });
                index += 1;
                start = index;
            }
            _ => index += 1,
        }
    }
    if start < bytes.len() {
        lines.push(TextLine {
            start,
            end: bytes.len(),
        });
    }
    lines
}
