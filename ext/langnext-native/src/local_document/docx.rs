use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Write};
use std::ops::Range;

use roxmltree::{Document as XmlDocument, Node};
use zip::{CompressionMethod, DateTime, ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::{
    LocalDocumentLocation, LocalDocumentLocationKind, LocalDocumentPrepareStatus,
    LocalDocumentRenderStatus, LocalDocumentSegment, PrepareError, RenderError, segment_id,
};

/// Maximum number of ZIP entries accepted in one DOCX package.
pub const LOCAL_DOCUMENT_MAX_DOCX_ENTRIES: usize = 512;
/// Maximum cumulative uncompressed DOCX entry size.
pub const LOCAL_DOCUMENT_MAX_DOCX_UNCOMPRESSED_BYTES: u64 = 50_000_000;

const WORD_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT_WORD_NS: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const XML_NS: &str = "http://www.w3.org/XML/1998/namespace";
const OLE_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const TAB: char = 9 as char;
const LF: char = 10 as char;
const CR: char = 13 as char;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum XmlEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
}

#[derive(Debug)]
pub(crate) struct DocxDocument {
    entries: Vec<DocxEntry>,
    groups: Vec<DocxGroup>,
    document_encoding: XmlEncoding,
    pub segments: Vec<LocalDocumentSegment>,
}

#[derive(Debug)]
struct DocxEntry {
    name: String,
    bytes: Vec<u8>,
    compression: CompressionMethod,
    modified: Option<DateTime>,
    external_attributes: u32,
}

#[derive(Debug)]
struct DocxGroup {
    nodes: Vec<TextNode>,
    location: LocalDocumentLocation,
}

#[derive(Debug)]
struct TextNode {
    range: Range<usize>,
    tag_end: usize,
    space_value_range: Option<Range<usize>>,
    space_is_preserve: bool,
}

#[derive(Debug)]
struct GroupBuilder {
    nodes: Vec<TextNode>,
    text: String,
    signature: String,
    container_start: usize,
    field_serial: u64,
    location: LocalDocumentLocation,
}

#[derive(Debug, Default)]
struct Styles {
    by_id: HashMap<String, StyleInfo>,
    default_paragraph: Option<String>,
}

#[derive(Debug)]
struct StyleInfo {
    based_on: Option<String>,
    r_pr: String,
}

#[derive(Debug)]
enum Patch {
    Text(Range<usize>, String),
    Insert(usize, String),
    Value(Range<usize>, String),
}

impl Patch {
    fn range(&self) -> Range<usize> {
        match self {
            Self::Text(range, _) | Self::Value(range, _) => range.clone(),
            Self::Insert(position, _) => *position..*position,
        }
    }

    fn text(&self) -> &str {
        match self {
            Self::Text(_, text) | Self::Insert(_, text) | Self::Value(_, text) => text,
        }
    }

    fn sort_key(&self) -> (usize, u8) {
        match self {
            Self::Insert(position, _) => (*position, 0),
            Self::Text(range, _) | Self::Value(range, _) => (range.start, 1),
        }
    }
}

pub(crate) fn prepare(bytes: &[u8]) -> Result<DocxDocument, PrepareError> {
    if bytes.starts_with(&OLE_MAGIC) {
        return Err(PrepareError::new(LocalDocumentPrepareStatus::Invalid));
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| PrepareError::new(LocalDocumentPrepareStatus::Invalid))?;
    if archive.len() > LOCAL_DOCUMENT_MAX_DOCX_ENTRIES {
        return Err(too_large_entry(LOCAL_DOCUMENT_MAX_DOCX_ENTRIES));
    }

    let mut entries = Vec::with_capacity(archive.len());
    let mut names = HashSet::with_capacity(archive.len());
    let mut total_bytes = 0_u64;
    for index in 0..archive.len() {
        let file = archive.by_index(index).map_err(|_| invalid_entry(index))?;
        if file.encrypted() || file.is_symlink() {
            return Err(invalid_entry(index));
        }
        let name = file.name().map_err(|_| invalid_entry(index))?.into_owned();
        if unsafe_name(&name) || is_signed_name(&name) || !names.insert(name.clone()) {
            return Err(invalid_entry(index));
        }

        let remaining = LOCAL_DOCUMENT_MAX_DOCX_UNCOMPRESSED_BYTES - total_bytes;
        let declared_size = file.size();
        if declared_size > remaining {
            return Err(too_large_entry(index));
        }
        let compression = file.compression();
        let modified = file.last_modified();
        let external_attributes = file.external_attributes();
        let mut data = Vec::with_capacity(declared_size as usize);
        file.take(remaining + 1)
            .read_to_end(&mut data)
            .map_err(|_| invalid_entry(index))?;
        if data.len() as u64 > remaining {
            return Err(too_large_entry(index));
        }
        total_bytes += data.len() as u64;
        entries.push(DocxEntry {
            name,
            bytes: data,
            compression,
            modified,
            external_attributes,
        });
    }

    for (index, entry) in entries.iter().enumerate() {
        if !entry.name.ends_with(".xml") && !entry.name.ends_with(".rels") {
            continue;
        }
        let text = decode_xml(&entry.bytes).ok_or_else(|| invalid_entry(index))?;
        let document = XmlDocument::parse(&text).map_err(|_| invalid_entry(index))?;
        if entry.name.ends_with(".rels")
            && document.descendants().any(|node| {
                node.attribute("Type")
                    .is_some_and(|value| value.contains("digital-signature"))
            })
        {
            return Err(invalid_entry(index));
        }
    }

    let document_index = entries
        .iter()
        .position(|entry| entry.name == "word/document.xml")
        .ok_or_else(|| PrepareError::new(LocalDocumentPrepareStatus::Invalid))?;
    if !entries
        .iter()
        .any(|entry| entry.name == "[Content_Types].xml")
    {
        return Err(PrepareError::new(LocalDocumentPrepareStatus::Invalid));
    }

    let document_encoding = detect_xml_encoding(&entries[document_index].bytes)
        .ok_or_else(|| invalid_entry(document_index))?;
    let document_xml =
        decode_xml(&entries[document_index].bytes).ok_or_else(|| invalid_entry(document_index))?;
    let document = XmlDocument::parse(&document_xml).map_err(|_| invalid_entry(document_index))?;
    let root = document.root_element();
    if !is_word(root, "document") {
        return Err(invalid_entry(document_index));
    }
    let body = root
        .children()
        .find(|node| is_word(*node, "body"))
        .ok_or_else(|| invalid_entry(document_index))?;

    let styles_xml = entries
        .iter()
        .find(|entry| entry.name == "word/styles.xml")
        .and_then(|entry| decode_xml(&entry.bytes));
    let styles = styles_xml.as_deref().map(Styles::parse).unwrap_or_default();
    let text_fields = field_state(body);
    let mut groups = Vec::new();
    let mut segments = Vec::new();
    let mut paragraph_index = 0_u32;

    for paragraph in body.descendants().filter(|node| is_word(*node, "p")) {
        if has_protected_ancestor(paragraph) {
            continue;
        }
        let location = LocalDocumentLocation {
            kind: if has_ancestor(paragraph, "tc") {
                LocalDocumentLocationKind::Cell
            } else {
                LocalDocumentLocationKind::Paragraph
            },
            index: Some(paragraph_index),
        };
        paragraph_index += 1;
        let paragraph_groups =
            collect_groups(paragraph, &document_xml, &styles, &text_fields, location);
        for group in paragraph_groups {
            let id = segment_id(segments.len());
            segments.push(LocalDocumentSegment {
                id,
                text: group.text,
                location: Some(group.location.clone()),
            });
            groups.push(DocxGroup {
                nodes: group.nodes,
                location: group.location,
            });
        }
    }

    Ok(DocxDocument {
        entries,
        groups,
        document_encoding,
        segments,
    })
}

impl DocxDocument {
    pub(crate) fn render(&self, translations: &[String]) -> Result<Vec<u8>, RenderError> {
        let document_entry = self
            .entries
            .iter()
            .find(|entry| entry.name == "word/document.xml")
            .ok_or_else(|| RenderError::new(LocalDocumentRenderStatus::Failed))?;
        let xml = decode_xml(&document_entry.bytes)
            .ok_or_else(|| RenderError::new(LocalDocumentRenderStatus::Failed))?;
        let mut patches = Vec::new();

        for (group, translation) in self.groups.iter().zip(translations) {
            let translated = word_text(translation).ok_or_else(|| {
                RenderError::at(LocalDocumentRenderStatus::Invalid, group.location.clone())
            })?;
            let escaped = escape_xml(&translated);
            for (index, node) in group.nodes.iter().enumerate() {
                let text = if index == 0 { escaped.as_str() } else { "" };
                patches.push(Patch::Text(node.range.clone(), text.to_owned()));
                if index == 0 && needs_space_preserve(translation) && !node.space_is_preserve {
                    if let Some(range) = &node.space_value_range {
                        patches.push(Patch::Value(range.clone(), "preserve".to_owned()));
                    } else {
                        patches.push(Patch::Insert(
                            node.tag_end,
                            " xml:space=\"preserve\"".to_owned(),
                        ));
                    }
                }
            }
        }

        patches.sort_by_key(Patch::sort_key);
        let mut output = String::with_capacity(xml.len());
        let mut cursor = 0;
        for patch in patches {
            let range = patch.range();
            if range.start < cursor || range.end > xml.len() {
                return Err(RenderError::new(LocalDocumentRenderStatus::Failed));
            }
            output.push_str(&xml[cursor..range.start]);
            output.push_str(patch.text());
            cursor = range.end;
        }
        output.push_str(&xml[cursor..]);
        XmlDocument::parse(&output)
            .map_err(|_| RenderError::new(LocalDocumentRenderStatus::Failed))?;
        let document_bytes = encode_xml(&output, self.document_encoding);

        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for entry in &self.entries {
            let bytes = if entry.name == "word/document.xml" {
                document_bytes.as_slice()
            } else {
                entry.bytes.as_slice()
            };
            let mut options = SimpleFileOptions::default()
                .compression_method(entry.compression)
                .external_attributes(entry.external_attributes);
            if let Some(modified) = entry.modified {
                options = options.last_modified_time(modified);
            }
            writer
                .start_file(entry.name.as_str(), options)
                .map_err(|_| RenderError::new(LocalDocumentRenderStatus::Failed))?;
            writer
                .write_all(bytes)
                .map_err(|_| RenderError::new(LocalDocumentRenderStatus::Failed))?;
        }
        let bytes = writer
            .finish()
            .map_err(|_| RenderError::new(LocalDocumentRenderStatus::Failed))?
            .into_inner();
        ZipArchive::new(Cursor::new(bytes.as_slice()))
            .map_err(|_| RenderError::new(LocalDocumentRenderStatus::Failed))?;
        Ok(bytes)
    }
}

fn collect_groups(
    paragraph: Node<'_, '_>,
    xml: &str,
    styles: &Styles,
    text_fields: &HashMap<usize, (u32, u64)>,
    location: LocalDocumentLocation,
) -> Vec<GroupBuilder> {
    let mut groups = Vec::new();
    let mut current = None;
    let paragraph_style = styles.paragraph_chain(paragraph);

    for node in paragraph.descendants() {
        if node.is_element() && (is_protected(node) || is_word(node, "fldChar")) {
            flush_group(&mut current, &mut groups);
            continue;
        }
        if node.is_element()
            && matches!(
                node.tag_name().name(),
                "tab" | "br" | "cr" | "ptab" | "noBreakHyphen" | "softHyphen" | "sym"
            )
        {
            flush_group(&mut current, &mut groups);
            continue;
        }
        if !node.is_text() {
            continue;
        }
        let Some(element) = node.parent_element() else {
            continue;
        };
        if !is_word(element, "t") || has_protected_ancestor(node) {
            continue;
        }
        let Some((field_depth, field_serial)) = text_fields.get(&node.range().start) else {
            continue;
        };
        if *field_depth != 0 {
            flush_group(&mut current, &mut groups);
            continue;
        }
        let Some(text) = node.text() else {
            continue;
        };
        let signature = formatting_signature(node, styles, &paragraph_style, xml);
        let container_start = container_boundary(node, paragraph);
        let text_node = TextNode {
            range: node.range(),
            tag_end: tag_end(xml, element.range().start).unwrap_or(element.range().start),
            space_value_range: element
                .attribute_node((XML_NS, "space"))
                .map(|attribute| attribute.range_value()),
            space_is_preserve: element.attribute((XML_NS, "space")) == Some("preserve"),
        };

        let can_merge = current.as_ref().is_some_and(|builder: &GroupBuilder| {
            builder.signature == signature
                && builder.container_start == container_start
                && builder.field_serial == *field_serial
        });
        if !can_merge {
            flush_group(&mut current, &mut groups);
        }
        let builder = current.get_or_insert_with(|| GroupBuilder {
            nodes: Vec::new(),
            text: String::new(),
            signature,
            container_start,
            field_serial: *field_serial,
            location: location.clone(),
        });
        builder.nodes.push(text_node);
        builder.text.push_str(text);
    }
    flush_group(&mut current, &mut groups);
    groups
}

fn flush_group(current: &mut Option<GroupBuilder>, groups: &mut Vec<GroupBuilder>) {
    if let Some(group) = current.take()
        && !group.text.trim().is_empty()
    {
        groups.push(group);
    }
}

fn formatting_signature(
    node: Node<'_, '_>,
    styles: &Styles,
    paragraph_style: &str,
    xml: &str,
) -> String {
    let run = node.ancestors().find(|ancestor| is_word(*ancestor, "r"));
    let direct = run
        .and_then(|run| word_child(run, "rPr"))
        .map(|properties| xml[properties.range()].to_owned())
        .unwrap_or_default();
    let run_style = run
        .and_then(|run| word_child(run, "rPr"))
        .and_then(|properties| word_child(properties, "rStyle"))
        .and_then(|style| word_attr(style, "val"));
    format!("{}|{}|{}", paragraph_style, styles.chain(run_style), direct)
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

fn field_state(body: Node<'_, '_>) -> HashMap<usize, (u32, u64)> {
    let mut state = HashMap::new();
    let mut depth = 0_u32;
    let mut serial = 0_u64;
    for node in body.descendants() {
        if node.is_element() && is_word(node, "fldChar") {
            serial += 1;
            match word_attr(node, "fldCharType") {
                Some("begin") => depth += 1,
                Some("end") => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        if node.is_text()
            && node
                .parent_element()
                .is_some_and(|parent| is_word(parent, "t"))
        {
            state.insert(node.range().start, (depth, serial));
        }
    }
    state
}

impl Styles {
    fn parse(xml: &str) -> Self {
        let mut styles = Self::default();
        let Ok(document) = XmlDocument::parse(xml) else {
            return styles;
        };
        for node in document
            .descendants()
            .filter(|node| is_word(*node, "style"))
        {
            let Some(id) = word_attr(node, "styleId") else {
                continue;
            };
            let based_on = word_child(node, "basedOn")
                .and_then(|node| word_attr(node, "val"))
                .map(str::to_owned);
            let r_pr = word_child(node, "rPr")
                .map(|properties| xml[properties.range()].to_owned())
                .unwrap_or_default();
            let is_default_paragraph = word_attr(node, "type") == Some("paragraph")
                && node.attribute((WORD_NS, "default")) == Some("1");
            if is_default_paragraph {
                styles.default_paragraph = Some(id.to_owned());
            }
            styles
                .by_id
                .insert(id.to_owned(), StyleInfo { based_on, r_pr });
        }
        styles
    }

    fn paragraph_chain(&self, paragraph: Node<'_, '_>) -> String {
        let style = word_child(paragraph, "pPr")
            .and_then(|properties| word_child(properties, "pStyle"))
            .and_then(|style| word_attr(style, "val"))
            .map(str::to_owned)
            .or_else(|| self.default_paragraph.clone());
        self.chain(style.as_deref())
    }

    fn chain(&self, id: Option<&str>) -> String {
        let mut output = String::new();
        let mut seen = HashSet::new();
        let mut current = id.map(str::to_owned);
        while let Some(style_id) = current.as_deref() {
            if !seen.insert(style_id.to_owned()) {
                break;
            }
            let Some(style) = self.by_id.get(style_id) else {
                break;
            };
            output.push_str(&style.r_pr);
            output.push(';');
            current = style.based_on.clone();
        }
        output
    }
}

fn word_child<'a, 'input>(node: Node<'a, 'input>, name: &str) -> Option<Node<'a, 'input>> {
    node.children().find(|child| is_word(*child, name))
}

fn word_attr<'a>(node: Node<'a, '_>, name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| {
            attribute.name() == name
                && matches!(attribute.namespace(), Some(WORD_NS) | Some(STRICT_WORD_NS))
        })
        .map(|attribute| attribute.value())
}

fn is_word(node: Node<'_, '_>, name: &str) -> bool {
    node.is_element()
        && node.tag_name().name() == name
        && matches!(
            node.tag_name().namespace(),
            Some(WORD_NS) | Some(STRICT_WORD_NS)
        )
}

fn has_ancestor(node: Node<'_, '_>, name: &str) -> bool {
    node.ancestors().any(|ancestor| is_word(ancestor, name))
}

fn has_protected_ancestor(node: Node<'_, '_>) -> bool {
    node.ancestors().any(is_protected)
}

fn is_protected(node: Node<'_, '_>) -> bool {
    node.is_element()
        && matches!(
            node.tag_name().name(),
            "drawing"
                | "pict"
                | "object"
                | "txbxContent"
                | "altChunk"
                | "subDoc"
                | "ins"
                | "del"
                | "moveFrom"
                | "moveTo"
                | "fldSimple",
        )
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

fn word_text(text: &str) -> Option<String> {
    let mut output = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch == CR || ch == LF {
            output.push(' ');
            continue;
        }
        if !valid_xml_char(ch) {
            return None;
        }
        output.push(ch);
    }
    Some(output)
}

fn valid_xml_char(ch: char) -> bool {
    let code = ch as u32;
    matches!(code, 9 | 10 | 13)
        || (0x20..=0xD7FF).contains(&code)
        || (0xE000..=0xFFFD).contains(&code)
        || (0x10000..=0x10FFFF).contains(&code)
}

fn needs_space_preserve(text: &str) -> bool {
    text.chars().next().is_some_and(|ch| ch == ' ' || ch == TAB)
        || text
            .chars()
            .next_back()
            .is_some_and(|ch| ch == ' ' || ch == TAB)
}

fn escape_xml(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            '\'' => output.push_str("&apos;"),
            _ => output.push(ch),
        }
    }
    output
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

fn unsafe_name(name: &str) -> bool {
    name.starts_with('/')
        || name.contains(92 as char)
        || name.contains('\0')
        || name.split('/').any(|part| part == "..")
}

fn is_signed_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.split('/').any(|part| part == "_xmlsignatures")
        || lower == "encryptioninfo"
        || lower == "encryptedpackage"
}

fn invalid_entry(index: usize) -> PrepareError {
    PrepareError::at(
        LocalDocumentPrepareStatus::Invalid,
        LocalDocumentLocation {
            kind: LocalDocumentLocationKind::Entry,
            index: Some(index as u32),
        },
    )
}

fn too_large_entry(index: usize) -> PrepareError {
    PrepareError::at(
        LocalDocumentPrepareStatus::TooLarge,
        LocalDocumentLocation {
            kind: LocalDocumentLocationKind::Entry,
            index: Some(index as u32),
        },
    )
}
