//! Office Open XML inspection, validation and immutable draft patching.

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Write};
use std::ops::Range;

use calamine::{Reader, open_workbook_auto_from_rs};
use roxmltree::{Document as XmlDocument, Node};
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::{
    AiColWidth, AiDocumentFormat, AiDocumentPart, AiExportResult, AiExtractRequest,
    AiExtractResult, AiExtractSlice, AiExtractStatus, AiImageExtractResult, AiImageInfo,
    AiImageReplacement, AiInspectResult, AiInspectStatus, AiLineRange, AiOoxmlEditRequest,
    AiOoxmlEditResult, AiSheetInfo, AiSheetRename, AiSlideInfo, AiSourceOpenStatus, AiTextEdit,
};

const MAX_ENTRIES: usize = 512;
const MAX_UNCOMPRESSED: u64 = 50_000_000;
const MAX_OFFICE_SLICES: usize = 200;
const MAX_OFFICE_RANGE: usize = 2_000;
const EMU_PER_POINT: f64 = 12_700.0;

type EditOutcome = (HashMap<String, Vec<u8>>, u32, u32, Vec<String>);
type XlsxRange = (u32, u32, u32, u32);

const WORD_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT_WORD_NS: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";

#[derive(Debug, Clone)]
struct Entry {
    name: String,
    bytes: Vec<u8>,
    compression: CompressionMethod,
    modified: Option<DateTime>,
    external_attributes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum XmlEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct OfficeNodeInfo {
    pub node_id: String,
    pub part: String,
    pub kind: String,
    pub text: String,
    pub cell: Option<String>,
    pub has_formula: Option<bool>,
    pub shared_string_index: Option<u32>,
    pub font_size: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
}

#[derive(Debug, Clone)]
struct TextRunPatch {
    range: Range<usize>,
    tag_end: usize,
    space_value_range: Option<Range<usize>>,
    space_is_preserve: bool,
    size_value_range: Option<Range<usize>>,
    size_value: Option<f64>,
}

#[derive(Debug)]
struct PatchedNode {
    info: OfficeNodeInfo,
    runs: Vec<TextRunPatch>,
}

#[derive(Debug, Default)]
struct OfficeInspection {
    parts: Vec<AiDocumentPart>,
    sheets: Vec<AiSheetInfo>,
    slides: Vec<AiSlideInfo>,
    pages: Vec<super::AiPageInfo>,
    images: Vec<AiImageInfo>,
    media_count: u32,
    line_count: u32,
    language_sample: String,
    summary: String,
}

#[derive(Debug)]
pub(crate) struct OfficeDocument {
    format: AiDocumentFormat,
    entries: Vec<Entry>,
}

impl OfficeDocument {
    pub(crate) fn open(format: AiDocumentFormat, bytes: &[u8]) -> Result<Self, AiSourceOpenStatus> {
        validate_office_package(format, bytes).map_err(|_| AiSourceOpenStatus::Invalid)?;
        let entries = read_entries(bytes).map_err(|_| AiSourceOpenStatus::Invalid)?;
        Ok(Self { format, entries })
    }

    pub(crate) fn inspect(&self) -> AiInspectResult {
        let info = match self.format {
            AiDocumentFormat::Docx => self
                .docx_model()
                .map(|model| docx_inspection(&model))
                .unwrap_or_default(),
            AiDocumentFormat::Pptx => self
                .pptx_model()
                .map(|model| pptx_inspection(&model))
                .unwrap_or_default(),
            AiDocumentFormat::Xlsx => self
                .xlsx_model()
                .map(|model| xlsx_inspection(&model))
                .unwrap_or_default(),
            _ => OfficeInspection::default(),
        };
        AiInspectResult {
            status: AiInspectStatus::Ok,
            format: Some(self.format),
            line_count: info.line_count,
            language_sample: info.language_sample,
            summary: info.summary,
            outline: Vec::new(),
            protected_spans: Vec::new(),
            parts: info.parts,
            sheets: info.sheets,
            slides: info.slides,
            pages: info.pages,
            images: info.images,
            media_count: info.media_count,
        }
    }

    pub(crate) fn extract(&self, request: &AiExtractRequest) -> AiExtractResult {
        match self.format {
            AiDocumentFormat::Docx => match self.docx_model() {
                Ok(model) => extract_nodes(
                    &model
                        .nodes
                        .iter()
                        .map(|node| &node.info)
                        .collect::<Vec<_>>(),
                    request,
                ),
                Err(_) => stale_extract(),
            },
            AiDocumentFormat::Pptx => match self.pptx_model() {
                Ok(model) => extract_nodes(
                    &model
                        .nodes
                        .iter()
                        .map(|node| &node.info)
                        .collect::<Vec<_>>(),
                    request,
                ),
                Err(_) => stale_extract(),
            },
            AiDocumentFormat::Xlsx => match self.xlsx_model() {
                Ok(model) => extract_xlsx(&model, request),
                Err(_) => stale_extract(),
            },
            _ => stale_extract(),
        }
    }

    pub(crate) fn export_output(&self, format: AiDocumentFormat, bytes: &[u8]) -> AiExportResult {
        if format != self.format {
            return AiExportResult {
                ok: false,
                bytes: None,
                byte_length: None,
                error: Some("The output format does not match the source.".to_owned()),
            };
        }
        match validate_office_package(format, bytes) {
            Ok(()) => AiExportResult {
                ok: true,
                byte_length: Some(bytes.len() as u64),
                bytes: Some(bytes.to_vec()),
                error: None,
            },
            Err(error) => AiExportResult {
                ok: false,
                bytes: None,
                byte_length: None,
                error: Some(error),
            },
        }
    }

    pub(crate) fn extract_image(&self, image_id: &str) -> AiImageExtractResult {
        let Some(entry) = self.entries.iter().find(|entry| entry.name == image_id) else {
            return image_error("The source has no embedded image with that ID.");
        };
        let Some(mime) = image_mime(&entry.name) else {
            return image_error("The source has no embedded image with that ID.");
        };
        let Ok(image) = image::load_from_memory(&entry.bytes) else {
            return image_error("The embedded image could not be decoded.");
        };
        let _ = mime;
        AiImageExtractResult {
            ok: true,
            mime_type: Some(mime.to_owned()),
            width: image.width(),
            height: image.height(),
            bytes: Some(entry.bytes.clone()),
            error: None,
        }
    }

    fn docx_model(&self) -> Result<DocxModel, String> {
        parse_docx_model(&self.entries)
    }

    fn pptx_model(&self) -> Result<PptxModel, String> {
        parse_pptx_model(&self.entries)
    }

    fn xlsx_model(&self) -> Result<XlsxModel, String> {
        parse_xlsx_model(&self.entries)
    }
}

fn image_error(message: &str) -> AiImageExtractResult {
    AiImageExtractResult {
        ok: false,
        mime_type: None,
        width: 0,
        height: 0,
        bytes: None,
        error: Some(message.to_owned()),
    }
}

fn stale_extract() -> AiExtractResult {
    AiExtractResult {
        status: AiExtractStatus::Failed,
        slices: Vec::new(),
    }
}

fn image_mime(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".png") {
        Some("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".gif") {
        Some("image/gif")
    } else if lower.ends_with(".webp") {
        Some("image/webp")
    } else {
        None
    }
}

fn scan_images(entries: &[Entry]) -> Vec<AiImageInfo> {
    let mut images = Vec::new();
    let mut names: Vec<&Entry> = entries
        .iter()
        .filter(|entry| entry.name.contains("/media/") || entry.name.starts_with("media/"))
        .collect();
    names.sort_by(|left, right| left.name.cmp(&right.name));
    for entry in names {
        let Some(mime) = image_mime(&entry.name) else {
            continue;
        };
        let Ok(image) = image::load_from_memory(&entry.bytes) else {
            continue;
        };
        images.push(AiImageInfo {
            image_id: entry.name.clone(),
            part: entry.name.clone(),
            mime_type: mime.to_owned(),
            width: image.width(),
            height: image.height(),
        });
    }
    images
}

fn read_entries(bytes: &[u8]) -> Result<Vec<Entry>, String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "The package is not a valid Office archive.".to_owned())?;
    if archive.len() > MAX_ENTRIES {
        return Err("The Office package has too many entries.".to_owned());
    }
    let mut names = HashSet::with_capacity(archive.len());
    let mut total = 0_u64;
    let mut entries = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        let file = archive
            .by_index(index)
            .map_err(|_| "The Office package cannot be read.".to_owned())?;
        if file.encrypted() || file.is_symlink() {
            return Err("The Office package contains an unsafe entry.".to_owned());
        }
        let name = file
            .name()
            .map_err(|_| "The Office package contains an unsafe entry.".to_owned())?
            .into_owned();
        if unsafe_name(&name) || is_signed_name(&name) || !names.insert(name.clone()) {
            return Err("The Office package contains an unsafe entry.".to_owned());
        }
        let compression = file.compression();
        let modified = file.last_modified();
        let external_attributes = file.external_attributes();
        let remaining = MAX_UNCOMPRESSED - total;
        let mut data = Vec::new();
        file.take(remaining + 1)
            .read_to_end(&mut data)
            .map_err(|_| "The Office package cannot be read.".to_owned())?;
        if data.len() as u64 > remaining {
            return Err("The Office package is too large.".to_owned());
        }
        total += data.len() as u64;
        entries.push(Entry {
            name,
            bytes: data,
            compression,
            modified,
            external_attributes,
        });
    }
    Ok(entries)
}

fn write_package(entries: &[Entry], changed: &HashMap<String, Vec<u8>>) -> Result<Vec<u8>, String> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for entry in entries {
        let mut options = SimpleFileOptions::default()
            .compression_method(entry.compression)
            .external_attributes(entry.external_attributes);
        if let Some(modified) = entry.modified {
            options = options.last_modified_time(modified);
        }
        writer
            .start_file(entry.name.as_str(), options)
            .map_err(|_| "The Office package could not be written.".to_owned())?;
        let bytes = changed
            .get(&entry.name)
            .map(Vec::as_slice)
            .unwrap_or(entry.bytes.as_slice());
        writer
            .write_all(bytes)
            .map_err(|_| "The Office package could not be written.".to_owned())?;
    }
    writer
        .finish()
        .map(|cursor| cursor.into_inner())
        .map_err(|_| "The Office package could not be written.".to_owned())
}

fn unsafe_name(name: &str) -> bool {
    name.starts_with('/')
        || name.contains('\\')
        || name.contains('\0')
        || name.split('/').any(|part| part == "..")
}

fn is_signed_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.split('/').any(|part| part == "_xmlsignatures")
        || lower == "encryptioninfo"
        || lower == "encryptedpackage"
}

fn expected_main(format: AiDocumentFormat) -> Option<(&'static str, &'static str, &'static str)> {
    match format {
        AiDocumentFormat::Docx => Some((
            "word/document.xml",
            "wordprocessingml.document.main",
            "document",
        )),
        AiDocumentFormat::Xlsx => Some(("xl/workbook.xml", "spreadsheetml.sheet.main", "workbook")),
        AiDocumentFormat::Pptx => Some((
            "ppt/presentation.xml",
            "presentationml.presentation.main",
            "presentation",
        )),
        _ => None,
    }
}

pub(crate) fn validate_office_package(
    format: AiDocumentFormat,
    bytes: &[u8],
) -> Result<(), String> {
    let entries = read_entries(bytes)?;
    let Some((main_part, content_type_marker, root_name)) = expected_main(format) else {
        return Err("This output format is not supported.".to_owned());
    };
    let content_types = entries
        .iter()
        .find(|entry| entry.name == "[Content_Types].xml")
        .ok_or_else(|| "The Office package has no content types part.".to_owned())?;
    let content_types = decode_xml(&content_types.bytes)
        .ok_or_else(|| "The Office package has an unreadable content types part.".to_owned())?;
    let document = XmlDocument::parse(&content_types)
        .map_err(|_| "The Office package has invalid content types XML.".to_owned())?;
    let mut has_main_type = false;
    for node in document
        .descendants()
        .filter(|node| is_tag(*node, "Override"))
    {
        let Some(part_name) = attr_local(node, "PartName") else {
            continue;
        };
        let Some(content_type) = attr_local(node, "ContentType") else {
            continue;
        };
        if part_name.trim_start_matches('/') == main_part {
            if content_type.contains(content_type_marker) {
                has_main_type = true;
            } else {
                return Err("The Office package content type does not match its format.".to_owned());
            }
        }
    }
    if !has_main_type {
        return Err("The Office package content type does not match its format.".to_owned());
    }
    let main = entries
        .iter()
        .find(|entry| entry.name == main_part)
        .ok_or_else(|| "The Office package is missing its main part.".to_owned())?;
    let main_xml = decode_xml(&main.bytes)
        .ok_or_else(|| "The Office package main part cannot be decoded.".to_owned())?;
    let main_doc = XmlDocument::parse(&main_xml)
        .map_err(|_| "The Office package main part is not valid XML.".to_owned())?;
    if main_doc.root_element().tag_name().name() != root_name {
        return Err("The Office package main part does not match its format.".to_owned());
    }
    for entry in &entries {
        if (entry.name.ends_with(".xml") || entry.name.ends_with(".rels"))
            && entry.name != "[Content_Types].xml"
        {
            let Some(xml) = decode_xml(&entry.bytes) else {
                return Err("The Office package contains XML that cannot be decoded.".to_owned());
            };
            if XmlDocument::parse(&xml).is_err() {
                return Err("The Office package contains invalid XML.".to_owned());
            }
        }
    }
    Ok(())
}

fn detect_xml_encoding(bytes: &[u8]) -> Option<XmlEncoding> {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        Some(XmlEncoding::Utf8Bom)
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        Some(XmlEncoding::Utf16Le)
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        Some(XmlEncoding::Utf16Be)
    } else if std::str::from_utf8(bytes).is_ok() {
        Some(XmlEncoding::Utf8)
    } else {
        None
    }
}

fn decode_xml(bytes: &[u8]) -> Option<String> {
    match detect_xml_encoding(bytes)? {
        XmlEncoding::Utf8 => String::from_utf8(bytes.to_vec()).ok(),
        XmlEncoding::Utf8Bom => String::from_utf8(bytes[3..].to_vec()).ok(),
        XmlEncoding::Utf16Le => decode_utf16(&bytes[2..], true),
        XmlEncoding::Utf16Be => decode_utf16(&bytes[2..], false),
    }
}

fn encode_xml(source: &str, encoding: XmlEncoding) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(source.len() + 3);
    match encoding {
        XmlEncoding::Utf8 => bytes.extend_from_slice(source.as_bytes()),
        XmlEncoding::Utf8Bom => {
            bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            bytes.extend_from_slice(source.as_bytes());
        }
        XmlEncoding::Utf16Le => {
            bytes.extend_from_slice(&[0xFF, 0xFE]);
            for unit in source.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
        }
        XmlEncoding::Utf16Be => {
            bytes.extend_from_slice(&[0xFE, 0xFF]);
            for unit in source.encode_utf16() {
                bytes.extend_from_slice(&unit.to_be_bytes());
            }
        }
    }
    bytes
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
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
    String::from_utf16(&units).ok()
}

fn escape_xml(text: &str) -> Option<String> {
    let mut output = String::with_capacity(text.len());
    for ch in text.chars() {
        let code = ch as u32;
        let valid = matches!(code, 9 | 10 | 13)
            || (0x20..=0xD7FF).contains(&code)
            || (0xE000..=0xFFFD).contains(&code)
            || (0x10000..=0x10FFFF).contains(&code);
        if !valid {
            return None;
        }
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            '\'' => output.push_str("&apos;"),
            _ => output.push(ch),
        }
    }
    Some(output)
}

fn escape_attribute(text: &str) -> String {
    escape_xml(text).unwrap_or_default()
}

fn tag_end(xml: &str, start: usize) -> Option<usize> {
    let bytes = xml.as_bytes();
    let mut quote = None;
    for (offset, byte) in bytes.get(start..)?.iter().enumerate() {
        match *byte {
            34 | 39 => {
                if quote == Some(*byte) {
                    quote = None;
                } else if quote.is_none() {
                    quote = Some(*byte);
                }
            }
            62 if quote.is_none() => return Some(start + offset),
            _ => {}
        }
    }
    None
}

fn is_tag(node: Node<'_, '_>, name: &str) -> bool {
    node.is_element() && node.tag_name().name() == name
}

fn child<'a, 'input>(node: Node<'a, 'input>, name: &str) -> Option<Node<'a, 'input>> {
    node.children().find(|child| is_tag(*child, name))
}

fn attr_local<'a>(node: Node<'a, '_>, name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| attribute.name() == name)
        .map(|attribute| attribute.value())
}

fn has_ancestor_tag(node: Node<'_, '_>, name: &str) -> bool {
    node.ancestors().any(|ancestor| is_tag(ancestor, name))
}

fn own_range_patch(node: Node<'_, '_>, xml: &str) -> TextRunPatch {
    let element = node.parent_element();
    let range = node.range();
    let tag_end = element
        .and_then(|element| tag_end(xml, element.range().start))
        .unwrap_or(range.start);
    let space = element.and_then(|element| {
        element
            .attributes()
            .find(|attribute| attribute.name() == "space")
            .map(|attribute| (attribute.range_value(), attribute.value() == "preserve"))
    });
    TextRunPatch {
        range,
        tag_end,
        space_value_range: space.as_ref().map(|(range, _)| range.clone()),
        space_is_preserve: space.map(|(_, preserve)| preserve).unwrap_or(false),
        size_value_range: None,
        size_value: None,
    }
}

fn needs_space_preserve(text: &str) -> bool {
    text.starts_with([' ', '\t']) || text.ends_with([' ', '\t'])
}

#[derive(Debug, Clone)]
struct TextPatch {
    range: Range<usize>,
    replacement: String,
}

fn apply_text_patches(xml: &str, mut patches: Vec<TextPatch>) -> Result<String, String> {
    patches.sort_by_key(|patch| (patch.range.start, patch.range.end));
    let mut output = String::with_capacity(xml.len());
    let mut cursor = 0_usize;
    for patch in patches {
        if patch.range.start < cursor || patch.range.end > xml.len() {
            return Err("An edit overlaps another edit in the same part.".to_owned());
        }
        output.push_str(&xml[cursor..patch.range.start]);
        output.push_str(&patch.replacement);
        cursor = patch.range.end;
    }
    output.push_str(&xml[cursor..]);
    Ok(output)
}

fn push_text_patches(
    patches: &mut Vec<TextPatch>,
    runs: &[TextRunPatch],
    translated: &str,
) -> Result<(), String> {
    let escaped = escape_xml(translated)
        .ok_or_else(|| "The translated text contains characters XML cannot store.".to_owned())?;
    for (index, run) in runs.iter().enumerate() {
        let text = if index == 0 { escaped.as_str() } else { "" };
        patches.push(TextPatch {
            range: run.range.clone(),
            replacement: text.to_owned(),
        });
        if index == 0 && needs_space_preserve(translated) && !run.space_is_preserve {
            if let Some(range) = &run.space_value_range {
                patches.push(TextPatch {
                    range: range.clone(),
                    replacement: "preserve".to_owned(),
                });
            } else {
                patches.push(TextPatch {
                    range: run.tag_end..run.tag_end,
                    replacement: " xml:space=\"preserve\"".to_owned(),
                });
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// DOCX

#[derive(Debug, Default)]
struct DocxStyles {
    by_id: HashMap<String, (Option<String>, String)>,
    default_paragraph: Option<String>,
}

impl DocxStyles {
    fn parse(xml: &str) -> Self {
        let mut styles = Self::default();
        let Ok(document) = XmlDocument::parse(xml) else {
            return styles;
        };
        for node in document.descendants().filter(|node| is_tag(*node, "style")) {
            let Some(id) = attr_local(node, "styleId") else {
                continue;
            };
            let based_on = child(node, "basedOn")
                .and_then(|node| attr_local(node, "val"))
                .map(str::to_owned);
            let r_pr = child(node, "rPr")
                .map(|node| xml[node.range()].to_owned())
                .unwrap_or_default();
            if attr_local(node, "type") == Some("paragraph")
                && attr_local(node, "default") == Some("1")
            {
                styles.default_paragraph = Some(id.to_owned());
            }
            styles.by_id.insert(id.to_owned(), (based_on, r_pr));
        }
        styles
    }

    fn chain(&self, id: Option<&str>) -> String {
        let mut output = String::new();
        let mut seen = HashSet::new();
        let mut current = id.map(str::to_owned);
        while let Some(style_id) = current.as_deref() {
            if !seen.insert(style_id.to_owned()) {
                break;
            }
            let Some((based_on, r_pr)) = self.by_id.get(style_id) else {
                break;
            };
            output.push_str(r_pr);
            output.push(';');
            current = based_on.clone();
        }
        output
    }

    fn paragraph_style(&self, paragraph: Node<'_, '_>) -> String {
        let id = child(paragraph, "pPr")
            .and_then(|properties| child(properties, "pStyle"))
            .and_then(|style| attr_local(style, "val"))
            .map(str::to_owned)
            .or_else(|| self.default_paragraph.clone());
        self.chain(id.as_deref())
    }
}

fn is_word_node(node: Node<'_, '_>) -> bool {
    node.is_element()
        && matches!(
            node.tag_name().namespace(),
            Some(WORD_NS) | Some(STRICT_WORD_NS)
        )
}

fn word_signature(
    node: Node<'_, '_>,
    styles: &DocxStyles,
    paragraph_style: &str,
    xml: &str,
) -> String {
    let run = node
        .ancestors()
        .find(|ancestor| is_word_node(*ancestor) && ancestor.tag_name().name() == "r");
    let direct = run
        .and_then(|run| {
            run.children()
                .find(|child| is_word_node(*child) && child.tag_name().name() == "rPr")
        })
        .map(|properties| xml[properties.range()].to_owned())
        .unwrap_or_default();
    let run_style = run
        .and_then(|run| {
            run.children()
                .find(|child| is_word_node(*child) && child.tag_name().name() == "rPr")
        })
        .and_then(|properties| {
            properties
                .children()
                .find(|child| is_word_node(*child) && child.tag_name().name() == "rStyle")
        })
        .and_then(|style| attr_local(style, "val"))
        .map(str::to_owned);
    format!(
        "{}|{}|{}",
        paragraph_style,
        styles.chain(run_style.as_deref()),
        direct
    )
}

fn container_boundary(node: Node<'_, '_>, paragraph: Node<'_, '_>) -> usize {
    for ancestor in node.ancestors() {
        if ancestor.range().start == paragraph.range().start {
            return paragraph.range().start;
        }
        if matches!(
            ancestor.tag_name().name(),
            "hyperlink" | "smartTag" | "sdt" | "customXml"
        ) {
            return ancestor.range().start;
        }
    }
    paragraph.range().start
}

struct DocxModel {
    nodes: Vec<PatchedNode>,
    parts: Vec<AiDocumentPart>,
    images: Vec<AiImageInfo>,
    media_count: u32,
    xml: HashMap<String, (String, XmlEncoding)>,
}

fn parse_docx_model(entries: &[Entry]) -> Result<DocxModel, String> {
    let mut part_names = vec!["word/document.xml".to_owned()];
    let mut extra: Vec<String> = entries
        .iter()
        .filter(|entry| {
            let name = entry.name.as_str();
            name != "word/document.xml"
                && name.ends_with(".xml")
                && (name.starts_with("word/header")
                    || name.starts_with("word/footer")
                    || name == "word/comments.xml"
                    || name == "word/footnotes.xml"
                    || name == "word/endnotes.xml")
        })
        .map(|entry| entry.name.clone())
        .collect();
    extra.sort();
    part_names.extend(extra);

    let styles = entries
        .iter()
        .find(|entry| entry.name == "word/styles.xml")
        .and_then(|entry| decode_xml(&entry.bytes))
        .map(|xml| DocxStyles::parse(&xml))
        .unwrap_or_default();

    let mut xml_map = HashMap::new();
    let mut nodes = Vec::new();
    let mut parts = Vec::new();
    for part in &part_names {
        let Some(entry) = entries.iter().find(|entry| &entry.name == part) else {
            continue;
        };
        let Some(encoding) = detect_xml_encoding(&entry.bytes) else {
            continue;
        };
        let Some(xml) = decode_xml(&entry.bytes) else {
            continue;
        };
        let Ok(document) = XmlDocument::parse(&xml) else {
            continue;
        };
        let mut paragraph_count = 0_u32;
        let mut table_count = 0_u32;
        let part_nodes_before = nodes.len();
        for (paragraph_offset, paragraph) in document
            .descendants()
            .filter(|node| is_word_node(*node) && node.tag_name().name() == "p")
            .enumerate()
        {
            let paragraph_index = paragraph_offset as u32 + 1;
            paragraph_count += 1;
            let paragraph_style = styles.paragraph_style(paragraph);
            let paragraph_kind = if has_ancestor_tag(paragraph, "tc") {
                "table-cell"
            } else {
                "paragraph"
            };
            let mut group_index = 0_u32;
            let mut current: Option<(String, usize, String, Vec<TextRunPatch>)> = None;
            let flush = |current: &mut Option<(String, usize, String, Vec<TextRunPatch>)>,
                         nodes: &mut Vec<PatchedNode>,
                         group_index: &mut u32| {
                if let Some((_sig, _container, text, runs)) = current.take()
                    && !text.trim().is_empty()
                {
                    *group_index += 1;
                    nodes.push(PatchedNode {
                        info: OfficeNodeInfo {
                            node_id: format!("docx:{}:{}:{}", part, paragraph_index, *group_index),
                            part: part.clone(),
                            kind: paragraph_kind.to_owned(),
                            text,
                            cell: None,
                            has_formula: None,
                            shared_string_index: None,
                            font_size: None,
                            width: None,
                            height: None,
                        },
                        runs,
                    });
                }
            };
            for node in paragraph.descendants() {
                if !node.is_text() {
                    continue;
                }
                let Some(parent) = node.parent_element() else {
                    continue;
                };
                if !is_word_node(parent) || parent.tag_name().name() != "t" {
                    continue;
                }
                let Some(text) = node.text() else {
                    continue;
                };
                let signature = word_signature(node, &styles, &paragraph_style, &xml);
                let boundary = container_boundary(node, paragraph);
                let can_merge = current.as_ref().is_some_and(|(sig, container, _, _)| {
                    *sig == signature && *container == boundary
                });
                if !can_merge {
                    flush(&mut current, &mut nodes, &mut group_index);
                }
                let run_patch = own_range_patch(node, &xml);
                let entry =
                    current.get_or_insert_with(|| (signature, boundary, String::new(), Vec::new()));
                entry.2.push_str(text);
                entry.3.push(run_patch);
            }
            flush(&mut current, &mut nodes, &mut group_index);
        }
        for table in document
            .descendants()
            .filter(|node| is_word_node(*node) && node.tag_name().name() == "tbl")
        {
            let _ = table;
            table_count += 1;
        }
        let part_kind = if part == "word/document.xml" {
            "body"
        } else if part.starts_with("word/header") {
            "header"
        } else if part.starts_with("word/footer") {
            "footer"
        } else if part == "word/comments.xml" {
            "comments"
        } else if part == "word/footnotes.xml" {
            "footnotes"
        } else {
            "endnotes"
        };
        let node_count = (nodes.len() - part_nodes_before) as u32;
        parts.push(AiDocumentPart {
            name: part.clone(),
            kind: part_kind.to_owned(),
            node_count,
            paragraph_count,
            table_count,
        });
        xml_map.insert(part.clone(), (xml, encoding));
    }
    let images = scan_images(entries);
    let media_count = images.len() as u32;
    Ok(DocxModel {
        nodes,
        parts,
        images,
        media_count,
        xml: xml_map,
    })
}

fn sample_from_texts<'a>(texts: impl Iterator<Item = &'a str>) -> String {
    let mut sample = String::new();
    for text in texts {
        if !sample.is_empty() {
            sample.push(' ');
        }
        for ch in text.chars() {
            if sample.chars().count() >= 1_000 {
                return sample;
            }
            sample.push(ch);
        }
    }
    sample
}

fn docx_inspection(model: &DocxModel) -> OfficeInspection {
    OfficeInspection {
        language_sample: sample_from_texts(model.nodes.iter().map(|node| node.info.text.as_str())),
        parts: model.parts.clone(),
        images: model.images.clone(),
        media_count: model.media_count,
        line_count: model.nodes.len() as u32,
        summary: format!(
            "Word document with {} text nodes in {} parts.",
            model.nodes.len(),
            model.parts.len()
        ),
        ..OfficeInspection::default()
    }
}

// ---------------------------------------------------------------------------
// PPTX

struct PptxModel {
    nodes: Vec<PatchedNode>,
    parts: Vec<AiDocumentPart>,
    slides: Vec<AiSlideInfo>,
    images: Vec<AiImageInfo>,
    media_count: u32,
    xml: HashMap<String, (String, XmlEncoding)>,
}

fn part_number(name: &str) -> u32 {
    name.chars()
        .rev()
        .take_while(|ch| ch.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>()
        .parse()
        .unwrap_or(0)
}

fn normalize_part(base: &str, target: &str) -> String {
    if let Some(rest) = target.strip_prefix('/') {
        return rest.to_owned();
    }
    let mut parts: Vec<&str> = base.split('/').collect();
    if !parts.is_empty() {
        parts.pop();
    }
    for segment in target.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            value => parts.push(value),
        }
    }
    parts.join("/")
}

fn pptx_notes_part(entries: &[Entry], slide_part: &str) -> Option<String> {
    let (dir, file) = slide_part.rsplit_once('/')?;
    let rels_name = format!("{}/_rels/{}.rels", dir, file);
    let entry = entries.iter().find(|entry| entry.name == rels_name)?;
    let xml = decode_xml(&entry.bytes)?;
    let document = XmlDocument::parse(&xml).ok()?;
    for rel in document
        .descendants()
        .filter(|node| is_tag(*node, "Relationship"))
    {
        let kind = attr_local(rel, "Type").unwrap_or("");
        if kind.ends_with("/notesSlide") {
            let target = attr_local(rel, "Target")?;
            return Some(normalize_part(slide_part, target));
        }
    }
    None
}

fn parse_pptx_model(entries: &[Entry]) -> Result<PptxModel, String> {
    let mut slide_parts: Vec<String> = entries
        .iter()
        .filter(|entry| {
            entry.name.starts_with("ppt/slides/slide")
                && entry.name.ends_with(".xml")
                && !entry.name.contains("/_rels/")
        })
        .map(|entry| entry.name.clone())
        .collect();
    slide_parts.sort_by_key(|name| part_number(name));
    let mut note_parts: Vec<String> = entries
        .iter()
        .filter(|entry| {
            entry.name.starts_with("ppt/notesSlides/notesSlide") && entry.name.ends_with(".xml")
        })
        .map(|entry| entry.name.clone())
        .collect();
    note_parts.sort_by_key(|name| part_number(name));
    let mut chart_parts: Vec<String> = entries
        .iter()
        .filter(|entry| entry.name.starts_with("ppt/charts/chart") && entry.name.ends_with(".xml"))
        .map(|entry| entry.name.clone())
        .collect();
    chart_parts.sort();

    let mut parts_to_parse: Vec<(String, &'static str)> = slide_parts
        .iter()
        .map(|name| (name.clone(), "slide"))
        .collect();
    parts_to_parse.extend(note_parts.iter().map(|name| (name.clone(), "notes")));
    parts_to_parse.extend(chart_parts.iter().map(|name| (name.clone(), "chart")));

    let mut xml_map = HashMap::new();
    let mut nodes = Vec::new();
    let mut parts = Vec::new();
    let mut slide_info_map: HashMap<String, AiSlideInfo> = HashMap::new();
    for (index, slide_part) in slide_parts.iter().enumerate() {
        slide_info_map.insert(
            slide_part.clone(),
            AiSlideInfo {
                id: format!("slide{}", index + 1),
                part: slide_part.clone(),
                notes_part: pptx_notes_part(entries, slide_part),
                node_count: 0,
                shape_count: 0,
            },
        );
    }

    for (part, part_kind) in &parts_to_parse {
        let Some(entry) = entries.iter().find(|entry| &entry.name == part) else {
            continue;
        };
        let Some(encoding) = detect_xml_encoding(&entry.bytes) else {
            continue;
        };
        let Some(xml) = decode_xml(&entry.bytes) else {
            continue;
        };
        let Ok(document) = XmlDocument::parse(&xml) else {
            continue;
        };
        let part_nodes_before = nodes.len();
        let mut paragraph_count = 0_u32;
        let mut paragraph_index = 0_u32;
        let mut shape_count = 0_u32;
        for shape in document
            .descendants()
            .filter(|node| is_tag(*node, "sp") || is_tag(*node, "graphicFrame"))
        {
            shape_count += 1;
            let _ = shape;
        }
        for paragraph in document.descendants().filter(|node| is_tag(*node, "p")) {
            // Ignore non-DrawingML paragraphs such as p:presentation children in other parts.
            let Some(parent) = paragraph.parent_element() else {
                continue;
            };
            if !matches!(
                parent.tag_name().name(),
                "txBody" | "lstStyle" | "title" | "body"
            ) {
                continue;
            }
            paragraph_index += 1;
            paragraph_count += 1;
            let mut group_index = 0_u32;
            let mut current: Option<(String, String, Vec<TextRunPatch>)> = None;
            let geometry = paragraph_geometry(paragraph);
            let flush = |current: &mut Option<(String, String, Vec<TextRunPatch>)>,
                         nodes: &mut Vec<PatchedNode>,
                         group_index: &mut u32| {
                if let Some((_sig, text, runs)) = current.take()
                    && !text.trim().is_empty()
                {
                    *group_index += 1;
                    let kind = if *part_kind == "notes" {
                        "note"
                    } else if *part_kind == "chart" {
                        "chart-title"
                    } else if has_ancestor_tag(paragraph, "tbl") {
                        "table"
                    } else {
                        "slide-text"
                    };
                    let font_size = runs
                        .iter()
                        .find_map(|run| run.size_value.map(|value| value / 100.0));
                    nodes.push(PatchedNode {
                        info: OfficeNodeInfo {
                            node_id: format!("pptx:{}:{}:{}", part, paragraph_index, *group_index),
                            part: part.clone(),
                            kind: kind.to_owned(),
                            text,
                            cell: None,
                            has_formula: None,
                            shared_string_index: None,
                            font_size,
                            width: geometry.map(|value| value.0),
                            height: geometry.map(|value| value.1),
                        },
                        runs,
                    });
                }
            };
            for node in paragraph.descendants() {
                if !node.is_text() {
                    continue;
                }
                let Some(parent) = node.parent_element() else {
                    continue;
                };
                if parent.tag_name().name() != "t" {
                    continue;
                }
                let Some(text) = node.text() else {
                    continue;
                };
                let run = node.ancestors().find(|ancestor| is_tag(*ancestor, "r"));
                let signature = run
                    .and_then(|run| child(run, "rPr"))
                    .map(|properties| xml[properties.range()].to_owned())
                    .unwrap_or_default();
                let can_merge = current
                    .as_ref()
                    .is_some_and(|(sig, _, _)| *sig == signature);
                if !can_merge {
                    flush(&mut current, &mut nodes, &mut group_index);
                }
                let mut run_patch = own_range_patch(node, &xml);
                if let Some(run) = run
                    && let Some(properties) = child(run, "rPr")
                    && let Some(attribute) = properties
                        .attributes()
                        .find(|attribute| attribute.name() == "sz")
                {
                    run_patch.size_value_range = Some(attribute.range_value());
                    run_patch.size_value = attribute.value().parse::<f64>().ok();
                }
                let entry = current.get_or_insert_with(|| (signature, String::new(), Vec::new()));
                entry.1.push_str(text);
                entry.2.push(run_patch);
            }
            flush(&mut current, &mut nodes, &mut group_index);
        }
        let node_count = (nodes.len() - part_nodes_before) as u32;
        parts.push(AiDocumentPart {
            name: part.clone(),
            kind: (*part_kind).to_owned(),
            node_count,
            paragraph_count,
            table_count: document
                .descendants()
                .filter(|node| is_tag(*node, "tbl"))
                .count() as u32,
        });
        if let Some(slide) = slide_info_map.get_mut(part) {
            slide.node_count = node_count;
            slide.shape_count = shape_count;
        }
        xml_map.insert(part.clone(), (xml, encoding));
    }
    let slides = slide_parts
        .iter()
        .filter_map(|part| slide_info_map.remove(part))
        .collect();
    let images = scan_images(entries);
    let media_count = images.len() as u32;
    Ok(PptxModel {
        nodes,
        parts,
        slides,
        images,
        media_count,
        xml: xml_map,
    })
}

fn paragraph_geometry(paragraph: Node<'_, '_>) -> Option<(f64, f64)> {
    let shape = paragraph
        .ancestors()
        .find(|ancestor| is_tag(*ancestor, "sp") || is_tag(*ancestor, "graphicFrame"))?;
    let ext = shape.descendants().find(|node| is_tag(*node, "ext"))?;
    let cx = attr_local(ext, "cx")?.parse::<f64>().ok()?;
    let cy = attr_local(ext, "cy")?.parse::<f64>().ok()?;
    Some((cx / EMU_PER_POINT, cy / EMU_PER_POINT))
}

fn pptx_inspection(model: &PptxModel) -> OfficeInspection {
    OfficeInspection {
        language_sample: sample_from_texts(model.nodes.iter().map(|node| node.info.text.as_str())),
        parts: model.parts.clone(),
        slides: model.slides.clone(),
        images: model.images.clone(),
        media_count: model.media_count,
        line_count: model.nodes.len() as u32,
        summary: format!(
            "Presentation with {} slides and {} text nodes.",
            model.slides.len(),
            model.nodes.len()
        ),
        ..OfficeInspection::default()
    }
}

// ---------------------------------------------------------------------------
// XLSX

struct XlsxSheet {
    id: String,
    name: String,
    part: String,
    dimension: String,
    merged_cells: Vec<String>,
    column_widths: Vec<String>,
}

struct XlsxNode {
    info: OfficeNodeInfo,
    part: String,
    sheet_id: String,
    row: u32,
    column: u32,
    cell_range: Range<usize>,
    attributes: Vec<(String, String)>,
    has_formula: bool,
}

struct XlsxModel {
    sheets: Vec<XlsxSheet>,
    nodes: Vec<XlsxNode>,
    images: Vec<AiImageInfo>,
    media_count: u32,
    xml: HashMap<String, (String, XmlEncoding)>,
    workbook: (String, XmlEncoding),
}

fn parse_shared_strings(entries: &[Entry]) -> Vec<String> {
    let Some(entry) = entries
        .iter()
        .find(|entry| entry.name == "xl/sharedStrings.xml")
    else {
        return Vec::new();
    };
    let Some(xml) = decode_xml(&entry.bytes) else {
        return Vec::new();
    };
    let Ok(document) = XmlDocument::parse(&xml) else {
        return Vec::new();
    };
    document
        .descendants()
        .filter(|node| is_tag(*node, "si"))
        .map(|si| {
            si.descendants()
                .filter(|node| {
                    node.is_text()
                        && node
                            .parent_element()
                            .is_some_and(|parent| is_tag(parent, "t"))
                })
                .filter_map(|node| node.text())
                .collect::<String>()
        })
        .collect()
}

fn parse_cell_ref(reference: &str) -> Option<(u32, u32)> {
    let mut letters = String::new();
    let mut digits = String::new();
    for ch in reference.chars() {
        if ch.is_ascii_alphabetic() {
            if !digits.is_empty() {
                return None;
            }
            letters.push(ch.to_ascii_uppercase());
        } else if ch.is_ascii_digit() {
            digits.push(ch);
        } else {
            return None;
        }
    }
    if letters.is_empty() || digits.is_empty() {
        return None;
    }
    let mut column = 0_u32;
    for ch in letters.chars() {
        column = column
            .checked_mul(26)?
            .checked_add((ch as u8 - b'A' + 1) as u32)?;
    }
    let row = digits.parse::<u32>().ok()?;
    Some((column, row))
}

fn parse_xlsx_model(entries: &[Entry]) -> Result<XlsxModel, String> {
    // Calamine validates workbook data; XML parts supply stable edit locations.
    let workbook_entry = entries
        .iter()
        .find(|entry| entry.name == "xl/workbook.xml")
        .ok_or_else(|| "The workbook has no workbook part.".to_owned())?;
    let workbook_encoding = detect_xml_encoding(&workbook_entry.bytes)
        .ok_or_else(|| "The workbook XML cannot be decoded.".to_owned())?;
    let workbook_xml = decode_xml(&workbook_entry.bytes)
        .ok_or_else(|| "The workbook XML cannot be decoded.".to_owned())?;
    let workbook_doc =
        XmlDocument::parse(&workbook_xml).map_err(|_| "The workbook XML is invalid.".to_owned())?;

    let rels = entries
        .iter()
        .find(|entry| entry.name == "xl/_rels/workbook.xml.rels")
        .and_then(|entry| decode_xml(&entry.bytes))
        .map(|xml| {
            let mut map = HashMap::new();
            if let Ok(doc) = XmlDocument::parse(&xml) {
                for rel in doc
                    .descendants()
                    .filter(|node| is_tag(*node, "Relationship"))
                {
                    if let (Some(id), Some(target)) =
                        (attr_local(rel, "Id"), attr_local(rel, "Target"))
                    {
                        map.insert(id.to_owned(), normalize_part("xl/workbook.xml", target));
                    }
                }
            }
            map
        })
        .unwrap_or_default();

    let shared_strings = parse_shared_strings(entries);
    let mut xml_map = HashMap::new();
    let mut sheets = Vec::new();
    let mut nodes = Vec::new();
    let workbook_bytes_for_calamine = entries_to_bytes(entries)?;
    if let Ok(mut calamine) = open_workbook_auto_from_rs(Cursor::new(workbook_bytes_for_calamine)) {
        for name in calamine.sheet_names() {
            let _ = calamine.worksheet_range(&name);
        }
    }

    for sheet_node in workbook_doc
        .descendants()
        .filter(|node| is_tag(*node, "sheet"))
    {
        let Some(name) = attr_local(sheet_node, "name") else {
            continue;
        };
        let Some(sheet_id) = attr_local(sheet_node, "sheetId") else {
            continue;
        };
        let rel_id = sheet_node
            .attributes()
            .find(|attribute| attribute.name() == "id")
            .map(|attribute| attribute.value())
            .unwrap_or("");
        let Some(part) = rels.get(rel_id).cloned() else {
            continue;
        };
        let Some(entry) = entries.iter().find(|entry| entry.name == part) else {
            continue;
        };
        let Some(encoding) = detect_xml_encoding(&entry.bytes) else {
            continue;
        };
        let Some(xml) = decode_xml(&entry.bytes) else {
            continue;
        };
        let Ok(document) = XmlDocument::parse(&xml) else {
            continue;
        };
        let dimension = document
            .descendants()
            .find(|node| is_tag(*node, "dimension"))
            .and_then(|node| attr_local(node, "ref"))
            .unwrap_or("A1")
            .to_owned();
        let merged_cells: Vec<String> = document
            .descendants()
            .filter(|node| is_tag(*node, "mergeCell"))
            .filter_map(|node| attr_local(node, "ref").map(str::to_owned))
            .collect();
        let mut column_widths = Vec::new();
        for col in document.descendants().filter(|node| is_tag(*node, "col")) {
            let Some(width) = attr_local(col, "width") else {
                continue;
            };
            let Ok(width_value) = width.parse::<f64>() else {
                continue;
            };
            let min = attr_local(col, "min")
                .and_then(|value| value.parse::<u32>().ok())
                .unwrap_or(1);
            let max = attr_local(col, "max")
                .and_then(|value| value.parse::<u32>().ok())
                .unwrap_or(min)
                .min(min.saturating_add(100));
            for index in min..=max {
                if let Some(letter) = column_letter(index) {
                    column_widths.push(format!("{}={:.2}", letter, width_value));
                }
            }
        }
        for cell in document.descendants().filter(|node| is_tag(*node, "c")) {
            let Some(reference) = attr_local(cell, "r") else {
                continue;
            };
            let Some((column, row)) = parse_cell_ref(reference) else {
                continue;
            };
            let has_formula = cell.children().any(|child| is_tag(child, "f"));
            let cell_type = attr_local(cell, "t").unwrap_or("");
            let value_node = cell.children().find(|child| is_tag(*child, "v"));
            let value_text = value_node.and_then(|node| node.text()).unwrap_or("");
            let mut shared_index = None;
            let mut text = String::new();
            match cell_type {
                "s" => {
                    if let Ok(index) = value_text.trim().parse::<usize>() {
                        shared_index = u32::try_from(index).ok();
                        text = shared_strings.get(index).cloned().unwrap_or_default();
                    }
                }
                "inlineStr" => {
                    if let Some(inline) = cell.children().find(|child| is_tag(*child, "is")) {
                        text = inline
                            .descendants()
                            .filter(|node| {
                                node.is_text()
                                    && node
                                        .parent_element()
                                        .is_some_and(|parent| is_tag(parent, "t"))
                            })
                            .filter_map(|node| node.text())
                            .collect();
                    }
                }
                _ => text = value_text.to_owned(),
            }
            if text.is_empty() && !has_formula {
                continue;
            }
            let attributes: Vec<(String, String)> = cell
                .attributes()
                .map(|attribute| (attribute.name().to_owned(), attribute.value().to_owned()))
                .collect();
            nodes.push(XlsxNode {
                info: OfficeNodeInfo {
                    node_id: format!("xlsx:{}:{}", sheet_id, reference),
                    part: part.clone(),
                    kind: "cell".to_owned(),
                    text,
                    cell: Some(reference.to_owned()),
                    has_formula: Some(has_formula),
                    shared_string_index: shared_index,
                    font_size: None,
                    width: None,
                    height: None,
                },
                part: part.clone(),
                sheet_id: sheet_id.to_owned(),
                row,
                column,
                cell_range: cell.range(),
                attributes,
                has_formula,
            });
        }
        xml_map.insert(part.clone(), (xml, encoding));
        sheets.push(XlsxSheet {
            id: sheet_id.to_owned(),
            name: name.to_owned(),
            part,
            dimension,
            merged_cells,
            column_widths,
        });
    }
    let images = scan_images(entries);
    let media_count = images.len() as u32;
    Ok(XlsxModel {
        sheets,
        nodes,
        images,
        media_count,
        xml: xml_map,
        workbook: (workbook_xml, workbook_encoding),
    })
}

fn entries_to_bytes(entries: &[Entry]) -> Result<Vec<u8>, String> {
    write_package(entries, &HashMap::new())
}

fn xlsx_inspection(model: &XlsxModel) -> OfficeInspection {
    let sheets = model
        .sheets
        .iter()
        .map(|sheet| AiSheetInfo {
            id: sheet.id.clone(),
            name: sheet.name.clone(),
            part: sheet.part.clone(),
            dimension: sheet.dimension.clone(),
            merged_cells: sheet.merged_cells.clone(),
            column_widths: sheet.column_widths.clone(),
            node_count: model
                .nodes
                .iter()
                .filter(|node| node.sheet_id == sheet.id)
                .count() as u32,
        })
        .collect();
    let parts = model
        .sheets
        .iter()
        .map(|sheet| AiDocumentPart {
            name: sheet.part.clone(),
            kind: "sheet".to_owned(),
            node_count: model
                .nodes
                .iter()
                .filter(|node| node.part == sheet.part)
                .count() as u32,
            paragraph_count: 0,
            table_count: 0,
        })
        .collect();
    OfficeInspection {
        language_sample: sample_from_texts(model.nodes.iter().map(|node| node.info.text.as_str())),
        parts,
        sheets,
        images: model.images.clone(),
        media_count: model.media_count,
        line_count: model.nodes.len() as u32,
        summary: format!(
            "Workbook with {} sheets and {} cells.",
            model.sheets.len(),
            model.nodes.len()
        ),
        ..OfficeInspection::default()
    }
}

fn parse_xlsx_range(value: &str) -> Option<(&str, XlsxRange)> {
    let (sheet, range) = value.rsplit_once('!')?;
    let sheet = sheet.trim_matches('\'');
    let (start, end) = range.split_once(':').unwrap_or((range, range));
    let (start_column, start_row) = parse_cell_ref(start.trim())?;
    let (end_column, end_row) = parse_cell_ref(end.trim())?;
    Some((
        sheet,
        (
            start_column.min(end_column),
            start_row.min(end_row),
            end_column.max(start_column),
            end_row.max(start_row),
        ),
    ))
}

fn slice_from_info(info: &OfficeNodeInfo, block_index: u32, has_more: bool) -> AiExtractSlice {
    AiExtractSlice {
        node_id: info.node_id.clone(),
        text: info.text.clone(),
        line_start: block_index,
        line_end: block_index,
        has_more,
        next_line: has_more.then_some(block_index + 1),
        next_line_offset: None,
        part: Some(info.part.clone()),
        kind: Some(info.kind.clone()),
        cell: info.cell.clone(),
        has_formula: info.has_formula,
        shared_string_index: info.shared_string_index,
        font_size: info.font_size,
        width: info.width,
        height: info.height,
        page: None,
        bbox: None,
        color: None,
        image_id: None,
    }
}

fn extract_xlsx(model: &XlsxModel, request: &AiExtractRequest) -> AiExtractResult {
    if let Some(sheet_range) = request.sheet_range.as_deref() {
        let Some((sheet_name, (start_column, start_row, end_column, end_row))) =
            parse_xlsx_range(sheet_range)
        else {
            return AiExtractResult {
                status: AiExtractStatus::InvalidRange,
                slices: Vec::new(),
            };
        };
        let Some(sheet) = model.sheets.iter().find(|sheet| sheet.name == sheet_name) else {
            return AiExtractResult {
                status: AiExtractStatus::InvalidRange,
                slices: Vec::new(),
            };
        };
        let mut selected: Vec<&XlsxNode> = model
            .nodes
            .iter()
            .filter(|node| {
                node.sheet_id == sheet.id
                    && node.column >= start_column
                    && node.column <= end_column
                    && node.row >= start_row
                    && node.row <= end_row
            })
            .collect();
        selected.sort_by_key(|node| (node.row, node.column));
        let total = selected.len();
        let take = total.min(MAX_OFFICE_SLICES);
        let slices = selected
            .iter()
            .take(take)
            .enumerate()
            .map(|(index, node)| {
                let mut slice = slice_from_info(&node.info, node.row, index + 1 < total);
                slice.line_start = node.row;
                slice.line_end = node.row;
                slice.next_line = (index + 1 < total).then_some(node.row + 1);
                slice
            })
            .collect();
        return AiExtractResult {
            status: AiExtractStatus::Ok,
            slices,
        };
    }
    let infos: Vec<OfficeNodeInfo> = model.nodes.iter().map(|node| node.info.clone()).collect();
    let refs: Vec<&OfficeNodeInfo> = infos.iter().collect();
    extract_nodes(&refs, request)
}

fn extract_nodes(nodes: &[&OfficeNodeInfo], request: &AiExtractRequest) -> AiExtractResult {
    let filtered: Vec<&OfficeNodeInfo> = match request.part.as_deref() {
        Some(part) => nodes
            .iter()
            .copied()
            .filter(|node| node.part == part)
            .collect(),
        None => nodes.to_vec(),
    };
    let total = filtered.len();
    if total == 0 {
        return AiExtractResult {
            status: AiExtractStatus::InvalidRange,
            slices: Vec::new(),
        };
    }
    let requested = request.block_range.unwrap_or(AiLineRange {
        start: 1,
        end: total.min(MAX_OFFICE_SLICES) as u32,
    });
    if requested.start == 0 || requested.end < requested.start || requested.start as usize > total {
        return AiExtractResult {
            status: AiExtractStatus::InvalidRange,
            slices: Vec::new(),
        };
    }
    let requested_end = (requested.end as usize).min(total);
    if requested_end - requested.start as usize + 1 > MAX_OFFICE_RANGE {
        return AiExtractResult {
            status: AiExtractStatus::InvalidRange,
            slices: Vec::new(),
        };
    }
    let end = requested_end.min(requested.start as usize + MAX_OFFICE_SLICES - 1);
    let mut slices = Vec::new();
    for index in (requested.start as usize)..=end {
        let node = filtered[index - 1];
        slices.push(slice_from_info(node, index as u32, end < total));
    }
    AiExtractResult {
        status: AiExtractStatus::Ok,
        slices,
    }
}

// ---------------------------------------------------------------------------
// Patching

fn apply_docx_edits(
    entries: &[Entry],
    request: &AiOoxmlEditRequest,
) -> Result<EditOutcome, String> {
    let model = parse_docx_model(entries)?;
    let mut changed = HashMap::new();
    let mut warnings = Vec::new();
    let mut applied = 0_u32;
    let skipped_formulas = 0_u32;
    let mut node_map: HashMap<&str, &PatchedNode> = HashMap::new();
    for node in &model.nodes {
        node_map.insert(node.info.node_id.as_str(), node);
    }
    let mut per_part: HashMap<String, Vec<TextPatch>> = HashMap::new();
    let mut seen = HashSet::new();
    for edit in request.text_edits.as_deref().unwrap_or(&[]) {
        let Some(node) = node_map.get(edit.node_id.as_str()) else {
            warnings.push("One text edit target was not found.".to_owned());
            continue;
        };
        if !seen.insert(edit.node_id.as_str()) {
            warnings.push("A duplicate text edit target was skipped.".to_owned());
            continue;
        }
        let patches = per_part.entry(node.info.part.clone()).or_default();
        push_text_patches(patches, &node.runs, &edit.translated_text)?;
        applied += 1;
    }
    for (part, patches) in per_part {
        let Some((xml, encoding)) = model.xml.get(&part) else {
            continue;
        };
        let updated = apply_text_patches(xml, patches)?;
        XmlDocument::parse(&updated).map_err(|_| "The edited part is not valid XML.".to_owned())?;
        changed.insert(part, encode_xml(&updated, *encoding));
    }
    replace_entries_media(entries, request, &mut changed, &mut applied, &mut warnings);
    Ok((changed, applied, skipped_formulas, warnings))
}

fn apply_pptx_edits(
    entries: &[Entry],
    request: &AiOoxmlEditRequest,
) -> Result<EditOutcome, String> {
    let model = parse_pptx_model(entries)?;
    let mut changed = HashMap::new();
    let mut warnings = Vec::new();
    let mut applied = 0_u32;
    let mut node_map: HashMap<&str, &PatchedNode> = HashMap::new();
    for node in &model.nodes {
        node_map.insert(node.info.node_id.as_str(), node);
    }
    let mut per_part: HashMap<String, Vec<TextPatch>> = HashMap::new();
    let mut seen = HashSet::new();
    for edit in request.text_edits.as_deref().unwrap_or(&[]) {
        let Some(node) = node_map.get(edit.node_id.as_str()) else {
            warnings.push("One text edit target was not found.".to_owned());
            continue;
        };
        if !seen.insert(edit.node_id.as_str()) {
            warnings.push("A duplicate text edit target was skipped.".to_owned());
            continue;
        }
        let patches = per_part.entry(node.info.part.clone()).or_default();
        push_text_patches(patches, &node.runs, &edit.translated_text)?;
        if let Some(scale) = edit.font_scale {
            if !scale.is_finite() || scale <= 0.0 {
                return Err("The font scale must be a positive number.".to_owned());
            }
            let mut scaled = false;
            for run in &node.runs {
                if let (Some(range), Some(original)) = (&run.size_value_range, run.size_value) {
                    let new_size = (original * scale).round().clamp(100.0, 400_000.0);
                    patches.push(TextPatch {
                        range: range.clone(),
                        replacement: format!("{:.0}", new_size),
                    });
                    scaled = true;
                }
            }
            if !scaled {
                warnings
                    .push("Font scale was not applied to a run without a type size.".to_owned());
            }
        }
        applied += 1;
    }
    for (part, patches) in per_part {
        let Some((xml, encoding)) = model.xml.get(&part) else {
            continue;
        };
        let updated = apply_text_patches(xml, patches)?;
        XmlDocument::parse(&updated).map_err(|_| "The edited part is not valid XML.".to_owned())?;
        changed.insert(part, encode_xml(&updated, *encoding));
    }
    replace_entries_media(entries, request, &mut changed, &mut applied, &mut warnings);
    Ok((changed, applied, 0, warnings))
}

fn replace_entries_media(
    entries: &[Entry],
    request: &AiOoxmlEditRequest,
    changed: &mut HashMap<String, Vec<u8>>,
    applied: &mut u32,
    warnings: &mut Vec<String>,
) {
    for replacement in request.image_replacements.as_deref().unwrap_or(&[]) {
        if !entries
            .iter()
            .any(|entry| entry.name == replacement.image_id)
        {
            warnings.push("One image replacement target was not found.".to_owned());
            continue;
        }
        if replacement.bytes.is_empty() {
            warnings.push("One image replacement had no bytes.".to_owned());
            continue;
        }
        changed.insert(replacement.image_id.clone(), replacement.bytes.clone());
        *applied += 1;
    }
}

fn find_sheet<'a>(model: &'a XlsxModel, sheet_id: &str) -> Option<&'a XlsxSheet> {
    model.sheets.iter().find(|sheet| sheet.id == sheet_id)
}

fn formula_references(entries: &[Entry], old_name: &str) -> bool {
    let plain = format!("{old_name}!");
    let quoted = format!("'{old_name}'!");
    for entry in entries {
        if !(entry.name.starts_with("xl/worksheets/") && entry.name.ends_with(".xml")) {
            continue;
        }
        let Some(xml) = decode_xml(&entry.bytes) else {
            continue;
        };
        let Ok(document) = XmlDocument::parse(&xml) else {
            continue;
        };
        for formula in document.descendants().filter(|node| is_tag(*node, "f")) {
            let text = formula.text().unwrap_or("");
            if text.contains(&plain) || text.contains(&quoted) {
                return true;
            }
        }
    }
    false
}

fn column_index(column: &str) -> Option<u32> {
    let trimmed = column.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut index = 0_u32;
    for ch in trimmed.chars() {
        if !ch.is_ascii_alphabetic() {
            return None;
        }
        index = index
            .checked_mul(26)?
            .checked_add((ch.to_ascii_uppercase() as u8 - b'A' + 1) as u32)?;
    }
    Some(index)
}

fn column_letter(mut index: u32) -> Option<String> {
    if index == 0 {
        return None;
    }
    let mut output = String::new();
    while index > 0 {
        let remainder = (index - 1) % 26;
        output.insert(0, (b'A' + remainder as u8) as char);
        index = (index - 1) / 26;
    }
    Some(output)
}

fn apply_xlsx_edits(
    entries: &[Entry],
    request: &AiOoxmlEditRequest,
) -> Result<EditOutcome, String> {
    let model = parse_xlsx_model(entries)?;
    let mut changed = HashMap::new();
    let mut warnings = Vec::new();
    let mut applied = 0_u32;
    let mut skipped_formulas = 0_u32;
    let mut per_part: HashMap<String, Vec<TextPatch>> = HashMap::new();
    let mut node_map: HashMap<&str, &XlsxNode> = HashMap::new();
    for node in &model.nodes {
        node_map.insert(node.info.node_id.as_str(), node);
    }
    for edit in request.text_edits.as_deref().unwrap_or(&[]) {
        let Some(node) = node_map.get(edit.node_id.as_str()) else {
            warnings.push("One text edit target was not found.".to_owned());
            continue;
        };
        if node.has_formula {
            skipped_formulas += 1;
            warnings.push("A formula cell was skipped.".to_owned());
            continue;
        }
        let escaped = escape_xml(&edit.translated_text).ok_or_else(|| {
            "The translated text contains characters XML cannot store.".to_owned()
        })?;
        let mut tag = String::from("<c");
        for (name, value) in &node.attributes {
            if name == "t" {
                continue;
            }
            tag.push_str(&format!(" {}=\"{}\"", name, escape_attribute(value)));
        }
        tag.push_str(" t=\"inlineStr\">");
        let preserve = if needs_space_preserve(&edit.translated_text) {
            " xml:space=\"preserve\""
        } else {
            ""
        };
        let replacement = format!("{}<is><t{}>{}</t></is></c>", tag, preserve, escaped);
        per_part
            .entry(node.part.clone())
            .or_default()
            .push(TextPatch {
                range: node.cell_range.clone(),
                replacement,
            });
        applied += 1;
    }

    // Sheet renames and column widths alter workbook/sheet XML parts.
    let mut workbook_patches: Vec<TextPatch> = Vec::new();
    let workbook_xml = &model.workbook.0;
    let workbook_doc =
        XmlDocument::parse(workbook_xml).map_err(|_| "The workbook XML is invalid.".to_owned())?;
    for rename in request.sheet_renames.as_deref().unwrap_or(&[]) {
        let Some(sheet) = find_sheet(&model, &rename.sheet_id) else {
            warnings.push("One sheet rename target was not found.".to_owned());
            continue;
        };
        if rename.name.trim().is_empty() {
            return Err("A sheet name must not be empty.".to_owned());
        }
        if formula_references(entries, &sheet.name) {
            return Err("The sheet rename would invalidate a formula reference.".to_owned());
        }
        let mut patched = false;
        for node in workbook_doc
            .descendants()
            .filter(|node| is_tag(*node, "sheet"))
        {
            if attr_local(node, "sheetId") == Some(sheet.id.as_str())
                && let Some(attribute) = node
                    .attributes()
                    .find(|attribute| attribute.name() == "name")
            {
                workbook_patches.push(TextPatch {
                    range: attribute.range_value(),
                    replacement: escape_attribute(&rename.name),
                });
                patched = true;
                applied += 1;
            }
        }
        if !patched {
            warnings.push("One sheet rename target was not found in the workbook.".to_owned());
        }
    }
    if !workbook_patches.is_empty() {
        let updated = apply_text_patches(workbook_xml, workbook_patches)?;
        XmlDocument::parse(&updated)
            .map_err(|_| "The edited workbook XML is invalid.".to_owned())?;
        changed.insert(
            "xl/workbook.xml".to_owned(),
            encode_xml(&updated, model.workbook.1),
        );
    }

    for width_edit in request.col_widths.as_deref().unwrap_or(&[]) {
        let Some(sheet) = find_sheet(&model, &width_edit.sheet_id) else {
            warnings.push("One column width target was not found.".to_owned());
            continue;
        };
        let Some(column) = column_index(&width_edit.column) else {
            return Err("A column width needs a column such as A or BC.".to_owned());
        };
        if !width_edit.width.is_finite() || width_edit.width <= 0.0 {
            return Err("A column width must be positive.".to_owned());
        }
        let Some((xml, _encoding)) = model.xml.get(&sheet.part) else {
            continue;
        };
        let doc =
            XmlDocument::parse(xml).map_err(|_| "The worksheet XML is invalid.".to_owned())?;
        let mut patches = Vec::new();
        let col_width = format!("{:.2}", width_edit.width);
        if let Some(cols) = doc.descendants().find(|node| is_tag(*node, "cols")) {
            let matching = cols
                .children()
                .find(|node| is_tag(*node, "col"))
                .filter(|col| {
                    let min = attr_local(*col, "min")
                        .and_then(|value| value.parse::<u32>().ok())
                        .unwrap_or(0);
                    let max = attr_local(*col, "max")
                        .and_then(|value| value.parse::<u32>().ok())
                        .unwrap_or(0);
                    min <= column && column <= max
                });
            if let Some(col) = matching {
                let min = attr_local(col, "min").unwrap_or("1");
                let max = attr_local(col, "max").unwrap_or("1");
                patches.push(TextPatch {
                    range: col.range(),
                    replacement: format!(
                        "<col min=\"{}\" max=\"{}\" width=\"{}\" customWidth=\"1\"/>",
                        min, max, col_width
                    ),
                });
            } else {
                let open_end = tag_end(xml, cols.range().start)
                    .ok_or_else(|| "The worksheet column metadata cannot be read.".to_owned())?
                    + 1;
                patches.push(TextPatch {
                    range: open_end..open_end,
                    replacement: format!(
                        "<col min=\"{}\" max=\"{}\" width=\"{}\" customWidth=\"1\"/>",
                        column, column, col_width
                    ),
                });
            }
        } else {
            let insert_at = xml
                .find("<sheetData")
                .ok_or_else(|| "The worksheet has no sheet data element.".to_owned())?;
            patches.push(TextPatch {
                range: insert_at..insert_at,
                replacement: format!(
                    "<cols><col min=\"{}\" max=\"{}\" width=\"{}\" customWidth=\"1\"/></cols>",
                    column, column, col_width
                ),
            });
        }
        per_part
            .entry(sheet.part.clone())
            .or_default()
            .extend(patches);
        applied += 1;
    }

    for (part, patches) in per_part {
        let Some((xml, encoding)) = model.xml.get(&part) else {
            continue;
        };
        let updated = apply_text_patches(xml, patches)?;
        XmlDocument::parse(&updated)
            .map_err(|_| "The edited worksheet XML is invalid.".to_owned())?;
        changed.insert(part, encode_xml(&updated, *encoding));
    }
    replace_entries_media(entries, request, &mut changed, &mut applied, &mut warnings);
    Ok((changed, applied, skipped_formulas, warnings))
}

pub(crate) fn apply_ooxml_edits(
    format: AiDocumentFormat,
    base: &[u8],
    request: &AiOoxmlEditRequest,
) -> AiOoxmlEditResult {
    let result = (|| -> Result<(Vec<u8>, u32, u32, Vec<String>), String> {
        validate_office_package(format, base)?;
        let entries = read_entries(base)?;
        let (changed, applied, skipped, warnings) = match format {
            AiDocumentFormat::Docx => apply_docx_edits(&entries, request)?,
            AiDocumentFormat::Xlsx => apply_xlsx_edits(&entries, request)?,
            AiDocumentFormat::Pptx => apply_pptx_edits(&entries, request)?,
            _ => return Err("Office edits are not available for this format.".to_owned()),
        };
        let bytes = write_package(&entries, &changed)?;
        validate_office_package(format, &bytes)?;
        Ok((bytes, applied, skipped, warnings))
    })();
    match result {
        Ok((bytes, applied_count, skipped_formula_count, warnings)) => AiOoxmlEditResult {
            ok: true,
            bytes: Some(bytes),
            applied_count,
            skipped_formula_count,
            warnings,
            error: None,
        },
        Err(error) => AiOoxmlEditResult {
            ok: false,
            bytes: None,
            applied_count: 0,
            skipped_formula_count: 0,
            warnings: Vec::new(),
            error: Some(error),
        },
    }
}

// Suppress unused-import warnings for fields retained for the public edit contract.
#[allow(dead_code)]
fn _keep_types(_: &AiSheetRename, _: &AiColWidth, _: &AiTextEdit, _: &AiImageReplacement) {}
