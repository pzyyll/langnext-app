use std::io::{Cursor, Read, Write};

use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use roxmltree::Document as XmlDocument;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use langnext_native::local_document::{
    LOCAL_DOCUMENT_MAX_DOCX_ENTRIES, LOCAL_DOCUMENT_MAX_DOCX_UNCOMPRESSED_BYTES,
    LocalDocumentLocationKind, LocalDocumentNative, LocalDocumentPrepareStatus,
    LocalDocumentRenderStatus, LocalDocumentTranslation,
};

fn translation(id: String, text: &str) -> LocalDocumentTranslation {
    LocalDocumentTranslation::new(id, text.to_owned())
}

fn utf16_le(bytes: &[u8]) -> String {
    assert_eq!(&bytes[..2], &[0xFF, 0xFE]);
    let units: Vec<u16> = bytes[2..]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    String::from_utf16(&units).unwrap()
}

fn utf16_le_xml(source: &str) -> Vec<u8> {
    let source = source.replace("encoding=\"UTF-8\"", "encoding=\"UTF-16\"");
    let mut bytes = vec![0xFF, 0xFE];
    for unit in source.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

#[test]
fn txt_round_trips_utf16_paragraphs_in_source_order() {
    let source = "First paragraph.\r\n\r\nSecond paragraph.\r\n";
    let mut bytes = vec![0xFF, 0xFE];
    for unit in source.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }

    let prepared = LocalDocumentNative::prepare("notes.txt".to_owned(), bytes);
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.expect("ready handle");
    let segments = prepared.segments.expect("ordered segments");
    assert_eq!(
        segments
            .iter()
            .map(|segment| segment.text.as_str())
            .collect::<Vec<_>>(),
        ["First paragraph.", "Second paragraph."]
    );

    let rendered = LocalDocumentNative::render(
        handle,
        vec![
            translation(segments[1].id.clone(), "第二段。"),
            translation(segments[0].id.clone(), "第一段。"),
        ],
    );
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Ready);
    assert_eq!(
        utf16_le(&rendered.bytes.expect("rendered bytes")),
        "第一段。\r\n\r\n第二段。\r\n"
    );
    LocalDocumentNative::release(handle);
}

#[test]
fn txt_preserves_utf8_bom_soft_breaks_and_final_newline() {
    let source = "\u{feff}Hello\nworld\n\nLast line";
    let prepared = LocalDocumentNative::prepare("notes.txt".to_owned(), source.as_bytes().to_vec());
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.unwrap();
    let segments = prepared.segments.unwrap();
    assert_eq!(segments[0].text, "Hello world");

    let rendered = LocalDocumentNative::render(
        handle,
        vec![
            translation(segments[0].id.clone(), "Bonjour monde"),
            translation(segments[1].id.clone(), "Dernière ligne"),
        ],
    );
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Ready);
    assert_eq!(
        rendered.bytes.unwrap(),
        "\u{feff}Bonjour monde\n\nDernière ligne".as_bytes()
    );
    LocalDocumentNative::release(handle);
}

fn utf16_be(bytes: &[u8]) -> String {
    assert_eq!(&bytes[..2], &[0xFE, 0xFF]);
    let units: Vec<u16> = bytes[2..]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
        .collect();
    String::from_utf16(&units).unwrap()
}

#[test]
fn txt_round_trips_utf16_be() {
    let source = "One\r\n\r\nTwo\r\n";
    let mut bytes = vec![0xFE, 0xFF];
    for unit in source.encode_utf16() {
        bytes.extend_from_slice(&unit.to_be_bytes());
    }
    let prepared = LocalDocumentNative::prepare("notes.TXT".to_owned(), bytes);
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.unwrap();
    let segments = prepared.segments.unwrap();
    let rendered = LocalDocumentNative::render(
        handle,
        vec![
            translation(segments[1].id.clone(), "二"),
            translation(segments[0].id.clone(), "一"),
        ],
    );
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Ready);
    assert_eq!(utf16_be(&rendered.bytes.unwrap()), "一\r\n\r\n二\r\n");
    LocalDocumentNative::release(handle);
}

#[test]
fn txt_rejects_invalid_inputs_without_handles() {
    for bytes in [
        vec![0xC3, 0x28],
        vec![0xFF, 0xFE, 0x00],
        vec![0xFF, 0xFE, 0x00, 0xD8],
    ] {
        let prepared = LocalDocumentNative::prepare("bad.txt".to_owned(), bytes);
        assert_eq!(prepared.status, LocalDocumentPrepareStatus::Invalid);
        assert!(prepared.handle.is_none());
        assert!(prepared.segments.is_none());
    }
    for bytes in [Vec::new(), b" \r\n\t".to_vec()] {
        let prepared = LocalDocumentNative::prepare("empty.txt".to_owned(), bytes);
        assert_eq!(prepared.status, LocalDocumentPrepareStatus::Empty);
        assert!(prepared.handle.is_none());
    }
    assert_eq!(
        LocalDocumentNative::prepare("bad.pdf".to_owned(), b"%PDF".to_vec()).status,
        LocalDocumentPrepareStatus::Unsupported
    );
    assert_eq!(
        LocalDocumentNative::prepare("large.txt".to_owned(), vec![b'a'; 10_000_001],).status,
        LocalDocumentPrepareStatus::TooLarge
    );
}

#[test]
fn txt_rejects_bad_translation_sets_and_stale_handles() {
    let prepared = LocalDocumentNative::prepare("notes.txt".to_owned(), b"A\n\nB".to_vec());
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.unwrap();
    let segments = prepared.segments.unwrap();

    for translations in [
        vec![translation(segments[0].id.clone(), "one")],
        vec![
            translation(segments[0].id.clone(), "one"),
            translation(segments[0].id.clone(), "two"),
        ],
        vec![
            translation(segments[0].id.clone(), "one"),
            translation("unknown".to_owned(), "two"),
        ],
    ] {
        let rendered = LocalDocumentNative::render(handle, translations);
        assert_eq!(rendered.status, LocalDocumentRenderStatus::Invalid);
        assert!(rendered.bytes.is_none());
    }

    LocalDocumentNative::release(handle);
    let rendered = LocalDocumentNative::render(handle, Vec::new());
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Stale);
    assert!(rendered.bytes.is_none());
    LocalDocumentNative::release(handle);
}

fn markdown_events(source: &str) -> Vec<Event<'static>> {
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS;
    Parser::new_ext(source, options)
        .into_offset_iter()
        .map(|(event, _)| event.into_static())
        .collect()
}

fn markdown_link_targets(source: &str) -> Vec<String> {
    markdown_events(source)
        .into_iter()
        .filter_map(|event| match event {
            Event::Start(Tag::Link { dest_url, .. }) => Some(dest_url.to_string()),
            _ => None,
        })
        .collect()
}

fn markdown_code(source: &str) -> Vec<String> {
    let mut code = Vec::new();
    let mut in_block = false;
    for event in markdown_events(source) {
        match event {
            Event::Start(Tag::CodeBlock(_)) => in_block = true,
            Event::End(TagEnd::CodeBlock) => in_block = false,
            Event::Code(text) => code.push(text.to_string()),
            Event::Text(text) if in_block => code.push(text.to_string()),
            _ => {}
        }
    }
    code
}

fn markdown_table_shape(source: &str) -> (usize, usize, usize) {
    let mut tables = 0;
    let mut rows = 0;
    let mut cells = 0;
    for event in markdown_events(source) {
        match event {
            Event::Start(Tag::Table(_)) => tables += 1,
            Event::Start(Tag::TableRow) => rows += 1,
            Event::Start(Tag::TableCell) => cells += 1,
            _ => {}
        }
    }
    (tables, rows, cells)
}

#[test]
fn markdown_translates_prose_and_preserves_protected_syntax() {
    let source = include_str!("fixtures/local-document/sample.md");
    let prepared = LocalDocumentNative::prepare("sample.md".to_owned(), source.as_bytes().to_vec());
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.unwrap();
    let segments = prepared.segments.unwrap();
    assert_eq!(
        segments
            .iter()
            .map(|segment| segment.text.as_str())
            .collect::<Vec<_>>(),
        [
            "Title",
            "A ",
            "link",
            " and ",
            ".",
            "Soft line.",
            "Item ",
            "bold",
            "Head",
            "Other",
            "Cell",
            "Pipe|Cell",
        ]
    );

    let translations = [
        "标题 [x] `y` |",
        "A译",
        "链接 [x] `y`",
        "和",
        "句点",
        "软换行",
        "项目",
        "粗体",
        "头",
        "其他",
        "单元",
        "甲|乙 `丙` [丁]",
    ];
    let rendered = LocalDocumentNative::render(
        handle,
        segments
            .iter()
            .enumerate()
            .rev()
            .map(|(index, segment)| translation(segment.id.clone(), translations[index]))
            .collect(),
    );
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Ready);
    let output = String::from_utf8(rendered.bytes.unwrap()).unwrap();

    assert!(output.contains("---\ntitle: Protected\n---\n"));
    assert!(output.contains("```txt\nprotected | code\n```"));
    assert!(output.contains("<div>raw & html</div>"));
    assert!(output.contains("https://example.com/a\\(b\\)"));
    assert_eq!(
        markdown_link_targets(&output),
        markdown_link_targets(source)
    );
    assert_eq!(markdown_code(&output), markdown_code(source));
    assert_eq!(markdown_table_shape(&output), markdown_table_shape(source));

    let backslash = 92 as char;
    assert!(output.contains(&format!("甲{}|乙", backslash)));
    assert!(output.contains(&format!("{}`丙{}`", backslash, backslash)));
    assert!(output.contains(&format!("{}[丁{}]", backslash, backslash)));
    LocalDocumentNative::release(handle);
}

#[test]
fn markdown_rejects_invalid_utf8_and_empty_prose() {
    let invalid = LocalDocumentNative::prepare("bad.md".to_owned(), vec![0xC3, 0x28]);
    assert_eq!(invalid.status, LocalDocumentPrepareStatus::Invalid);
    assert!(invalid.handle.is_none());

    let empty =
        LocalDocumentNative::prepare("empty.md".to_owned(), b"```txt\ncode only\n```\n".to_vec());
    assert_eq!(empty.status, LocalDocumentPrepareStatus::Empty);
    assert!(empty.handle.is_none());
}

const DOCX_CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>
</Types>"#;

const DOCX_ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

const DOCX_DOCUMENT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

const DOCX_HEADER: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>Header unchanged</w:t></w:r></w:p>
</w:hdr>"#;

const DOCX_STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Calibri"/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
</w:styles>"#;

const DOCX_COMMENTS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="0"><w:p><w:r><w:t>Comment unchanged</w:t></w:r></w:p></w:comment>
</w:comments>"#;

const DOCX_DOCUMENT: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:t>Hel</w:t></w:r><w:r><w:t>lo</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> bold</w:t></w:r><w:r><w:t> world</w:t></w:r></w:p>
    <w:p><w:hyperlink r:id="rId3"><w:r><w:t>Link label</w:t></w:r></w:hyperlink></w:p>
    <w:p><w:r><w:t>Before </w:t></w:r><w:r><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r><w:r><w:t> after</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell </w:t></w:r><w:r><w:t>one</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Field result</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
    <w:p><w:ins><w:r><w:t>Inserted</w:t></w:r></w:ins><w:r><w:t> stable</w:t></w:r></w:p>
    <w:p><w:r><w:t xml:space="preserve">  spaced  </w:t></w:r></w:p>
    <w:p><w:r><w:t>A &amp; B</w:t></w:r></w:p>
    <w:sectPr/>
  </w:body>
</w:document>"#;

fn sample_docx_entries() -> Vec<(String, Vec<u8>)> {
    vec![
        (
            "[Content_Types].xml".to_owned(),
            DOCX_CONTENT_TYPES.as_bytes().to_vec(),
        ),
        ("_rels/.rels".to_owned(), DOCX_ROOT_RELS.as_bytes().to_vec()),
        (
            "word/document.xml".to_owned(),
            DOCX_DOCUMENT.as_bytes().to_vec(),
        ),
        (
            "word/_rels/document.xml.rels".to_owned(),
            DOCX_DOCUMENT_RELS.as_bytes().to_vec(),
        ),
        (
            "word/header1.xml".to_owned(),
            DOCX_HEADER.as_bytes().to_vec(),
        ),
        (
            "word/styles.xml".to_owned(),
            DOCX_STYLES.as_bytes().to_vec(),
        ),
        (
            "word/comments.xml".to_owned(),
            DOCX_COMMENTS.as_bytes().to_vec(),
        ),
        (
            "word/media/image1.png".to_owned(),
            vec![
                0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
                0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
                0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78,
                0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
                0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
            ],
        ),
    ]
}

fn zip_package(entries: Vec<(String, Vec<u8>)>) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer
            .start_file(
                name,
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .unwrap();
        writer.write_all(&bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn sample_docx() -> Vec<u8> {
    zip_package(sample_docx_entries())
}

fn zip_entry(bytes: &[u8], name: &str) -> Vec<u8> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut entry = archive.by_name(name).unwrap();
    let mut output = Vec::new();
    entry.read_to_end(&mut output).unwrap();
    output
}

#[test]
fn docx_round_trips_body_and_preserves_package_parts() {
    let source = sample_docx();
    let prepared = LocalDocumentNative::prepare("sample.docx".to_owned(), source.clone());
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.unwrap();
    let segments = prepared.segments.unwrap();
    assert_eq!(
        segments
            .iter()
            .map(|segment| segment.text.as_str())
            .collect::<Vec<_>>(),
        [
            "Hello",
            " bold",
            " world",
            "Link label",
            "Before ",
            " after",
            "Cell one",
            " stable",
            "  spaced  ",
            "A & B",
        ]
    );
    assert_eq!(
        segments[6].location.as_ref().unwrap().kind,
        LocalDocumentLocationKind::Cell
    );

    let translations = [
        "你好",
        " 粗体",
        " 世界",
        "链接",
        "之前 ",
        " 之后",
        "单元格",
        " 稳定",
        "  译文  ",
        " <甲 & 乙> ",
    ];
    let rendered = LocalDocumentNative::render(
        handle,
        segments
            .iter()
            .enumerate()
            .rev()
            .map(|(index, segment)| translation(segment.id.clone(), translations[index]))
            .collect(),
    );
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Ready);
    let output = rendered.bytes.unwrap();

    for name in [
        "[Content_Types].xml",
        "_rels/.rels",
        "word/_rels/document.xml.rels",
        "word/header1.xml",
        "word/styles.xml",
        "word/comments.xml",
        "word/media/image1.png",
    ] {
        assert_eq!(zip_entry(&output, name), zip_entry(&source, name), "{name}");
    }

    let document_xml = String::from_utf8(zip_entry(&output, "word/document.xml")).unwrap();
    XmlDocument::parse(&document_xml).unwrap();
    assert!(document_xml.contains(r#"<w:pPr><w:spacing w:after="120"/></w:pPr>"#));
    assert!(document_xml.contains(r#"<w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> 粗体</w:t>"#));
    assert!(document_xml.contains(r#"<w:drawing><a:blip r:embed="rId2"/></w:drawing>"#));
    assert!(document_xml.contains(r#"<w:t>Field result</w:t>"#));
    assert!(document_xml.contains(r#"<w:t>Inserted</w:t>"#));
    assert!(document_xml.contains(r#"<w:t xml:space="preserve">  译文  </w:t>"#));
    let document = XmlDocument::parse(&document_xml).unwrap();
    let spaced = document
        .descendants()
        .find(|node| node.is_text() && node.text() == Some(" <甲 & 乙> "))
        .expect("translated text with significant spaces");
    assert_eq!(
        spaced
            .parent_element()
            .unwrap()
            .attribute(("http://www.w3.org/XML/1998/namespace", "space")),
        Some("preserve")
    );
    LocalDocumentNative::release(handle);
}

#[test]
fn docx_rejects_invalid_encrypted_signed_and_truncated_packages() {
    let mut signed = sample_docx_entries();
    signed.push((
        "_xmlsignatures/signature1.xml".to_owned(),
        b"<Signature/>".to_vec(),
    ));
    let mut malformed = sample_docx_entries();
    if let Some((_, bytes)) = malformed
        .iter_mut()
        .find(|(name, _)| name == "word/document.xml")
    {
        *bytes = b"<bad>".to_vec();
    }
    let source = sample_docx();
    let mut truncated = source.clone();
    truncated.truncate(truncated.len() / 2);

    for bytes in [
        b"not a zip".to_vec(),
        vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1],
        truncated,
        zip_package(signed),
        zip_package(malformed),
    ] {
        let prepared = LocalDocumentNative::prepare("bad.docx".to_owned(), bytes);
        assert_eq!(prepared.status, LocalDocumentPrepareStatus::Invalid);
        assert!(prepared.handle.is_none());
    }
}

#[test]
fn docx_enforces_entry_and_uncompressed_byte_bounds() {
    let base = sample_docx_entries();
    let mut exact_entries = base.clone();
    for index in 0..LOCAL_DOCUMENT_MAX_DOCX_ENTRIES - exact_entries.len() {
        exact_entries.push((format!("word/pad{index}.bin"), Vec::new()));
    }
    let prepared =
        LocalDocumentNative::prepare("entries.docx".to_owned(), zip_package(exact_entries));
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    LocalDocumentNative::release(prepared.handle.unwrap());

    let mut over_entries = base.clone();
    for index in 0..=LOCAL_DOCUMENT_MAX_DOCX_ENTRIES - over_entries.len() {
        over_entries.push((format!("word/pad{index}.bin"), Vec::new()));
    }
    let prepared =
        LocalDocumentNative::prepare("entries.docx".to_owned(), zip_package(over_entries));
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::TooLarge);
    assert!(prepared.handle.is_none());

    let base_bytes: u64 = base.iter().map(|(_, bytes)| bytes.len() as u64).sum();
    let padding = LOCAL_DOCUMENT_MAX_DOCX_UNCOMPRESSED_BYTES - base_bytes;
    let mut exact_bytes = base.clone();
    exact_bytes.push(("word/padding.bin".to_owned(), vec![0_u8; padding as usize]));
    let prepared = LocalDocumentNative::prepare("bytes.docx".to_owned(), zip_package(exact_bytes));
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    LocalDocumentNative::release(prepared.handle.unwrap());

    let mut over_bytes = base;
    over_bytes.push((
        "word/padding.bin".to_owned(),
        vec![0_u8; padding as usize + 1],
    ));
    let prepared = LocalDocumentNative::prepare("bytes.docx".to_owned(), zip_package(over_bytes));
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::TooLarge);
    assert!(prepared.handle.is_none());
}

#[test]
fn docx_rejects_translation_characters_that_cannot_be_xml() {
    let prepared = LocalDocumentNative::prepare("sample.docx".to_owned(), sample_docx());
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.unwrap();
    let segments = prepared.segments.unwrap();
    let mut translations: Vec<_> = segments
        .iter()
        .map(|segment| translation(segment.id.clone(), &segment.text))
        .collect();
    translations[0].text.push(1 as char);
    let rendered = LocalDocumentNative::render(handle, translations);
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Invalid);
    assert!(rendered.bytes.is_none());
    LocalDocumentNative::release(handle);
}

#[test]
fn docx_preserves_utf16_document_xml_encoding() {
    let mut entries = sample_docx_entries();
    if let Some((_, bytes)) = entries
        .iter_mut()
        .find(|(name, _)| name == "word/document.xml")
    {
        *bytes = utf16_le_xml(DOCX_DOCUMENT);
    }
    let prepared = LocalDocumentNative::prepare("utf16.docx".to_owned(), zip_package(entries));
    assert_eq!(prepared.status, LocalDocumentPrepareStatus::Ready);
    let handle = prepared.handle.unwrap();
    let segments = prepared.segments.unwrap();
    let mut translations: Vec<_> = segments
        .iter()
        .map(|segment| translation(segment.id.clone(), &segment.text))
        .collect();
    translations[0].text = "你好".to_owned();
    let rendered = LocalDocumentNative::render(handle, translations);
    assert_eq!(rendered.status, LocalDocumentRenderStatus::Ready);
    let output = rendered.bytes.unwrap();
    let document_xml = utf16_le(&zip_entry(&output, "word/document.xml"));
    assert!(document_xml.contains("encoding=\"UTF-16\""));
    assert!(document_xml.contains("你好"));
    LocalDocumentNative::release(handle);
}
