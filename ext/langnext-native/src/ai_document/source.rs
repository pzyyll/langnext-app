//! Source parsing, inspection, validation and bounded extraction.

use std::ops::Range;

use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};

use super::ooxml_patch::OfficeDocument;
use super::overlay::PdfDocument;
use super::{
    AiDocumentFormat, AiExportResult, AiExtractRequest, AiExtractResult, AiExtractSlice,
    AiExtractStatus, AiImageExtractResult, AiInspectRequest, AiInspectResult, AiInspectStatus,
    AiLineRange, AiOutlineItem, AiPdfRect, AiPdfRenderResult, AiProtectedSpan, AiSourceOpenStatus,
    AiValidateResult,
};
use crate::local_document::txt::{
    Encoding, Newline, decode, detect_newline, encode, normalize_newlines,
};

/// Largest number of lines one text extraction slice returns.
pub(crate) const MAX_EXTRACT_LINES: u32 = 200;

/// Largest extraction range accepted from a caller.
pub(crate) const MAX_EXTRACT_RANGE_LINES: u32 = 2_000;

/// Largest UTF-8 payload one extraction slice returns.
pub(crate) const MAX_EXTRACT_BYTES: usize = 64 * 1024;

/// Largest character count of the language detection sample.
pub(crate) const LANGUAGE_SAMPLE_MAX_CHARS: usize = 1_000;

#[derive(Debug)]
pub(crate) struct SourceDocument {
    pub(crate) format: AiDocumentFormat,
    body: SourceBody,
}

#[derive(Debug)]
enum SourceBody {
    Text(TextSource),
    Office(OfficeDocument),
    Pdf(PdfDocument),
}

#[derive(Debug)]
struct TextSource {
    format: AiDocumentFormat,
    text: String,
    lines: Vec<TextLine>,
    encoding: Encoding,
    utf8_bom: bool,
    newline: Newline,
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
            SourceBody::Office(office) => office.extract(request),
            SourceBody::Pdf(pdf) => pdf.extract(request),
        }
    }

    pub(crate) fn inspect(&self, request: &AiInspectRequest) -> AiInspectResult {
        match &self.body {
            SourceBody::Text(source) => source.inspect(self.format, request),
            SourceBody::Office(office) => office.inspect(),
            SourceBody::Pdf(pdf) => pdf.inspect(),
        }
    }

    pub(crate) fn export_output(
        &self,
        format: AiDocumentFormat,
        workspace_bytes: &[u8],
    ) -> AiExportResult {
        if format != self.format {
            return export_error("The output format does not match the source.");
        }
        match &self.body {
            SourceBody::Text(source) => source.export_output(format, workspace_bytes),
            SourceBody::Office(office) => office.export_output(format, workspace_bytes),
            SourceBody::Pdf(pdf) => pdf.export_output(format, workspace_bytes),
        }
    }

    pub(crate) fn extract_image(&self, image_id: &str) -> AiImageExtractResult {
        match &self.body {
            SourceBody::Text(_) => AiImageExtractResult {
                ok: false,
                mime_type: None,
                width: 0,
                height: 0,
                bytes: None,
                error: Some("The source has no embedded image with that ID.".to_owned()),
            },
            SourceBody::Office(office) => office.extract_image(image_id),
            SourceBody::Pdf(_) => AiImageExtractResult {
                ok: false,
                mime_type: None,
                width: 0,
                height: 0,
                bytes: None,
                error: Some("The source has no embedded image with that ID.".to_owned()),
            },
        }
    }

    pub(crate) fn render_page(
        &self,
        page: u32,
        crop: Option<AiPdfRect>,
        dpi: u32,
    ) -> AiPdfRenderResult {
        match &self.body {
            SourceBody::Pdf(pdf) => pdf.render_page(page, crop, dpi),
            _ => AiPdfRenderResult {
                ok: false,
                width: 0,
                height: 0,
                png: None,
                error: Some("Only PDF sources can be rendered.".to_owned()),
            },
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
        let first = &self.lines[(requested.start - 1) as usize];
        let line_length = first.end - first.start;
        let line_offset = request.line_offset.unwrap_or(0) as usize;
        if line_offset > line_length
            || (line_offset == line_length && line_length > 0)
            || !self.text.is_char_boundary(first.start + line_offset)
        {
            return AiExtractResult {
                status: AiExtractStatus::InvalidRange,
                slices: Vec::new(),
            };
        }
        let slice_start = first.start + line_offset;
        let mut end = requested_end.min(requested.start.saturating_add(MAX_EXTRACT_LINES - 1));
        while end > requested.start
            && self.slice_byte_len(requested.start, end, line_offset) > MAX_EXTRACT_BYTES
        {
            end -= 1;
        }
        let last = &self.lines[(end - 1) as usize];
        let full_len = last.end - slice_start;
        let (text, has_more, next_line, next_line_offset) = if full_len > MAX_EXTRACT_BYTES {
            debug_assert_eq!(end, requested.start);
            let mut cut = slice_start + MAX_EXTRACT_BYTES;
            while cut > slice_start && !self.text.is_char_boundary(cut) {
                cut -= 1;
            }
            (
                self.text[slice_start..cut].to_owned(),
                true,
                Some(requested.start),
                Some((cut - first.start) as u32),
            )
        } else if end < line_count {
            (
                self.text[slice_start..last.end].to_owned(),
                true,
                Some(end + 1),
                Some(0),
            )
        } else {
            (
                self.text[slice_start..last.end].to_owned(),
                false,
                None,
                None,
            )
        };
        let node_prefix = if self.format == AiDocumentFormat::Markdown {
            "md"
        } else {
            "txt"
        };
        let node_id = if line_offset == 0 {
            format!("{}:line:{}-{}", node_prefix, requested.start, end)
        } else {
            format!(
                "{}:line:{}-{}@{}",
                node_prefix, requested.start, end, line_offset
            )
        };
        let slices = vec![AiExtractSlice {
            node_id,
            text,
            line_start: requested.start,
            line_end: end,
            has_more,
            next_line,
            next_line_offset,
            part: None,
            kind: None,
            cell: None,
            has_formula: None,
            shared_string_index: None,
            font_size: None,
            width: None,
            height: None,
            page: None,
            bbox: None,
            color: None,
            image_id: None,
        }];
        AiExtractResult {
            status: AiExtractStatus::Ok,
            slices,
        }
    }

    fn slice_byte_len(&self, start: u32, end: u32, line_offset: usize) -> usize {
        let first = &self.lines[(start - 1) as usize];
        let last = &self.lines[(end - 1) as usize];
        last.end - (first.start + line_offset)
    }

    fn inspect(&self, format: AiDocumentFormat, request: &AiInspectRequest) -> AiInspectResult {
        let line_count = self.lines.len() as u32;
        let language_sample: String = self.text.chars().take(LANGUAGE_SAMPLE_MAX_CHARS).collect();
        let analysis = if format == AiDocumentFormat::Markdown {
            analyze_markdown(&self.text)
        } else {
            MarkdownAnalysis::default()
        };
        let outline = if request.include_outline.unwrap_or(false) {
            analysis.outline
        } else {
            Vec::new()
        };
        let summary = match format {
            AiDocumentFormat::Markdown => format!(
                "Markdown document with {} lines and {} headings.",
                line_count, analysis.heading_count
            ),
            _ => format!("Text document with {} lines.", line_count),
        };
        AiInspectResult {
            status: AiInspectStatus::Ok,
            format: Some(format),
            line_count,
            language_sample,
            summary,
            outline,
            protected_spans: analysis.protected_spans,
            parts: Vec::new(),
            sheets: Vec::new(),
            slides: Vec::new(),
            pages: Vec::new(),
            images: Vec::new(),
            media_count: 0,
        }
    }

    fn export_output(&self, format: AiDocumentFormat, workspace_bytes: &[u8]) -> AiExportResult {
        let bytes = workspace_bytes
            .strip_prefix(&[0xEF, 0xBB, 0xBF])
            .unwrap_or(workspace_bytes);
        let Ok(output) = std::str::from_utf8(bytes) else {
            return export_error("The output is not valid UTF-8 text.");
        };
        if output.trim().is_empty() {
            return export_error("The output is empty.");
        }
        if format == AiDocumentFormat::Markdown
            && let Err(reason) = validate_markdown_structure(&self.text, output)
        {
            return export_error(&reason);
        }
        let normalized = normalize_newlines(output, self.newline);
        let encoded = encode(&normalized, self.encoding, self.utf8_bom);
        AiExportResult {
            ok: true,
            byte_length: Some(encoded.len() as u64),
            bytes: Some(encoded),
            error: None,
        }
    }
}

fn export_error(message: &str) -> AiExportResult {
    AiExportResult {
        ok: false,
        bytes: None,
        byte_length: None,
        error: Some(message.to_owned()),
    }
}

/// Validates one candidate output file against the format it will be saved as.
pub(crate) fn validate_output(format: AiDocumentFormat, bytes: &[u8]) -> AiValidateResult {
    match format {
        AiDocumentFormat::Txt | AiDocumentFormat::Markdown => validate_text(bytes),
        AiDocumentFormat::Docx | AiDocumentFormat::Xlsx | AiDocumentFormat::Pptx => {
            match super::ooxml_patch::validate_office_package(format, bytes) {
                Ok(()) => AiValidateResult {
                    ok: true,
                    byte_length: Some(bytes.len() as u64),
                    error: None,
                },
                Err(message) => invalid_output(&message),
            }
        }
        AiDocumentFormat::Pdf => match super::overlay::validate_pdf(bytes) {
            Ok(()) => AiValidateResult {
                ok: true,
                byte_length: Some(bytes.len() as u64),
                error: None,
            },
            Err(message) => invalid_output(&message),
        },
    }
}

fn invalid_output(error: &str) -> AiValidateResult {
    AiValidateResult {
        ok: false,
        byte_length: None,
        error: Some(error.to_owned()),
    }
}

fn validate_text(bytes: &[u8]) -> AiValidateResult {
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
    let format = if lower.ends_with(".txt") {
        AiDocumentFormat::Txt
    } else if lower.ends_with(".md") {
        AiDocumentFormat::Markdown
    } else if lower.ends_with(".docx") {
        AiDocumentFormat::Docx
    } else if lower.ends_with(".xlsx") {
        AiDocumentFormat::Xlsx
    } else if lower.ends_with(".pptx") {
        AiDocumentFormat::Pptx
    } else if lower.ends_with(".pdf") {
        AiDocumentFormat::Pdf
    } else {
        return Err(AiSourceOpenStatus::Unsupported);
    };
    if format == AiDocumentFormat::Pdf {
        let pdf = PdfDocument::open(bytes)?;
        return Ok(SourceDocument {
            format,
            body: SourceBody::Pdf(pdf),
        });
    }
    if matches!(
        format,
        AiDocumentFormat::Docx | AiDocumentFormat::Xlsx | AiDocumentFormat::Pptx
    ) {
        let office = OfficeDocument::open(format, bytes)?;
        return Ok(SourceDocument {
            format,
            body: SourceBody::Office(office),
        });
    }
    let (text, encoding, utf8_bom) = decode(bytes).map_err(|_| AiSourceOpenStatus::Invalid)?;
    if text.trim().is_empty() {
        return Err(AiSourceOpenStatus::Empty);
    }
    if text.len() > super::AI_DOCUMENT_INPUT_LIMIT_BYTES {
        return Err(AiSourceOpenStatus::TooLarge);
    }
    let newline = detect_newline(&text);
    let lines = split_lines(&text);
    if lines.is_empty() {
        return Err(AiSourceOpenStatus::Empty);
    }
    Ok(SourceDocument {
        format,
        body: SourceBody::Text(TextSource {
            format,
            text,
            lines,
            encoding,
            utf8_bom,
            newline,
        }),
    })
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

#[derive(Debug, Default)]
struct MarkdownAnalysis {
    outline: Vec<AiOutlineItem>,
    protected_spans: Vec<AiProtectedSpan>,
    heading_count: usize,
}

const MARKDOWN_OPTIONS: Options = Options::ENABLE_TABLES
    .union(Options::ENABLE_STRIKETHROUGH)
    .union(Options::ENABLE_TASKLISTS)
    .union(Options::ENABLE_YAML_STYLE_METADATA_BLOCKS)
    .union(Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS);

fn heading_level(level: HeadingLevel) -> u32 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn line_of_offset(source: &str, offset: usize) -> u32 {
    let end = offset.min(source.len());
    source[..end].bytes().filter(|byte| *byte == b'\n').count() as u32 + 1
}

fn analyze_markdown(source: &str) -> MarkdownAnalysis {
    let mut analysis = MarkdownAnalysis::default();
    let mut heading: Option<(u32, String, usize)> = None;
    for (event, range) in Parser::new_ext(source, MARKDOWN_OPTIONS).into_offset_iter() {
        match event {
            Event::Start(Tag::Heading { level, .. }) => {
                heading = Some((heading_level(level), String::new(), range.start));
            }
            Event::End(TagEnd::Heading(_)) => {
                if let Some((level, text, offset)) = heading.take() {
                    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
                    if !text.is_empty() {
                        analysis.heading_count += 1;
                        analysis.outline.push(AiOutlineItem {
                            level,
                            text,
                            line: line_of_offset(source, offset),
                        });
                    }
                }
            }
            Event::Text(text) | Event::Code(text) => {
                if let Some((_, accumulated, _)) = heading.as_mut() {
                    accumulated.push_str(&text);
                }
            }
            Event::Start(Tag::Link { dest_url, .. })
            | Event::Start(Tag::Image { dest_url, .. })
                if !dest_url.is_empty() =>
            {
                analysis.protected_spans.push(AiProtectedSpan {
                    kind: "link".to_owned(),
                    text: dest_url.to_string(),
                    line: line_of_offset(source, range.start),
                });
            }
            _ => {}
        }
    }

    let raw_lines = raw_lines(source);
    let frontmatter_end = frontmatter_end_line(&raw_lines);
    if let Some(end_line) = frontmatter_end {
        for (index, raw) in raw_lines.iter().enumerate().take(end_line).skip(1) {
            if let Some(colon) = raw.find(':') {
                let key = raw[..colon].trim();
                if !key.is_empty() && !key.starts_with('#') {
                    analysis.protected_spans.push(AiProtectedSpan {
                        kind: "frontmatter".to_owned(),
                        text: format!("{key}:"),
                        line: (index + 1) as u32,
                    });
                }
            }
        }
    }

    let code_ranges = collect_code_blocks(source, &mut analysis.protected_spans);
    for span in collect_placeholders(source, &code_ranges) {
        analysis.protected_spans.push(span);
    }
    for (index, line) in raw_lines.iter().enumerate() {
        let line_no = (index + 1) as u32;
        if line.trim().is_empty() || is_in_ranges(line.start, &code_ranges) {
            continue;
        }
        let leading: String = line
            .chars()
            .take_while(|ch| *ch == ' ' || *ch == '\t')
            .collect();
        if !leading.is_empty() {
            analysis.protected_spans.push(AiProtectedSpan {
                kind: "indent".to_owned(),
                text: leading,
                line: line_no,
            });
        }
    }
    analysis.protected_spans.sort_by_key(|span| span.line);
    analysis
}

#[derive(Debug)]
struct OffsetLine {
    start: usize,
    end: usize,
    text: String,
}

impl std::ops::Deref for OffsetLine {
    type Target = str;

    fn deref(&self) -> &Self::Target {
        &self.text
    }
}

fn raw_lines(source: &str) -> Vec<OffsetLine> {
    let mut lines = Vec::new();
    let bytes = source.as_bytes();
    let mut start = 0usize;
    let mut index = 0usize;
    while index <= bytes.len() {
        if index == bytes.len() || bytes[index] == b'\n' || bytes[index] == b'\r' {
            lines.push(OffsetLine {
                start,
                end: index,
                text: source[start..index].to_owned(),
            });
            if index == bytes.len() {
                break;
            }
            if bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
                index += 2;
            } else {
                index += 1;
            }
            start = index;
        } else {
            index += 1;
        }
    }
    if lines
        .last()
        .is_some_and(|line| line.text.is_empty() && line.start == bytes.len())
    {
        lines.pop();
    }
    lines
}

fn frontmatter_end_line(lines: &[OffsetLine]) -> Option<usize> {
    if lines.first()?.trim() != "---" {
        return None;
    }
    for (index, line) in lines.iter().enumerate().skip(1) {
        if line.trim() == "---" {
            return Some(index);
        }
    }
    None
}

fn frontmatter_keys(source: &str) -> Vec<String> {
    let lines = raw_lines(source);
    let Some(end) = frontmatter_end_line(&lines) else {
        return Vec::new();
    };
    lines
        .iter()
        .take(end)
        .skip(1)
        .filter_map(|line| {
            let colon = line.find(':')?;
            let key = line[..colon].trim();
            if key.is_empty() || key.starts_with('#') {
                None
            } else {
                Some(key.to_owned())
            }
        })
        .collect()
}

fn collect_code_blocks(source: &str, spans: &mut Vec<AiProtectedSpan>) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    let lines = raw_lines(source);
    let mut index = 0usize;
    while index < lines.len() {
        let trimmed = lines[index].trim_start();
        let is_fence = trimmed.starts_with("```") || trimmed.starts_with("~~~");
        if !is_fence {
            index += 1;
            continue;
        }
        let marker = &trimmed[..3];
        let start_line = index;
        index += 1;
        while index < lines.len() && !lines[index].trim_start().starts_with(marker) {
            index += 1;
        }
        let end_line = index.min(lines.len().saturating_sub(1));
        let start = lines[start_line].start;
        let end = lines[end_line].end;
        let mut block = String::new();
        for (position, line) in lines.iter().enumerate().take(end_line + 1).skip(start_line) {
            if position > start_line {
                block.push('\n');
            }
            block.push_str(&line.text);
        }
        spans.push(AiProtectedSpan {
            kind: "code".to_owned(),
            text: block,
            line: (start_line + 1) as u32,
        });
        ranges.push(start..end);
        index = end_line + 1;
    }
    ranges
}

fn is_in_ranges(offset: usize, ranges: &[Range<usize>]) -> bool {
    ranges.iter().any(|range| range.contains(&offset))
}

fn collect_placeholders(source: &str, code_ranges: &[Range<usize>]) -> Vec<AiProtectedSpan> {
    let mut spans = Vec::new();
    let bytes = source.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if let Some(range) = code_ranges.iter().find(|range| range.contains(&index)) {
            index = range.end;
            continue;
        }
        if bytes[index] != b'{' {
            index += 1;
            continue;
        }
        if bytes.get(index + 1) == Some(&b'{') {
            if let Some(close) = source[index + 2..].find("}}") {
                let end = index + 2 + close + 2;
                let inner = &source[index + 2..index + 2 + close];
                if !inner.is_empty() && !inner.contains('\n') && !inner.contains('\r') {
                    spans.push(AiProtectedSpan {
                        kind: "placeholder".to_owned(),
                        text: source[index..end].to_owned(),
                        line: line_of_offset(source, index),
                    });
                }
                index = end;
                continue;
            }
        } else if let Some(close) = source[index + 1..].find('}') {
            let end = index + 1 + close + 1;
            let inner = &source[index + 1..index + 1 + close];
            let valid = !inner.is_empty()
                && inner
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.');
            if valid {
                spans.push(AiProtectedSpan {
                    kind: "placeholder".to_owned(),
                    text: source[index..end].to_owned(),
                    line: line_of_offset(source, index),
                });
                index = end;
                continue;
            }
        }
        index += 1;
    }
    spans
}

fn protected_texts(source: &str, kind: &str) -> Vec<String> {
    analyze_markdown(source)
        .protected_spans
        .into_iter()
        .filter(|span| span.kind == kind)
        .map(|span| span.text)
        .collect()
}

fn indentation_sequence(source: &str) -> Vec<String> {
    raw_lines(source)
        .iter()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            line.chars()
                .take_while(|ch| *ch == ' ' || *ch == '\t')
                .collect()
        })
        .collect()
}

fn validate_markdown_structure(source: &str, output: &str) -> Result<(), String> {
    if frontmatter_keys(source) != frontmatter_keys(output) {
        return Err("Markdown frontmatter keys changed.".to_owned());
    }
    if protected_texts(source, "link") != protected_texts(output, "link") {
        return Err("A Markdown link destination changed.".to_owned());
    }
    if protected_texts(source, "code") != protected_texts(output, "code") {
        return Err("A fenced code block changed.".to_owned());
    }
    if protected_texts(source, "placeholder") != protected_texts(output, "placeholder") {
        return Err("A variable placeholder changed.".to_owned());
    }
    if indentation_sequence(source) != indentation_sequence(output) {
        return Err("Markdown indentation changed.".to_owned());
    }
    Ok(())
}
