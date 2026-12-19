use langnext_native::ai_document::overlay::render_pdf_bytes_with_library;
use langnext_native::ai_document::{
    AiDocumentFormat, AiDocumentNative, AiExtractRequest, AiExtractStatus, AiInspectRequest,
    AiLineRange, AiOoxmlEditRequest, AiPdfAssembleEntry, AiPdfOverlayRequest, AiPdfPlacement,
    AiPdfRect, AiPdfRedaction, AiSourceOpenStatus, AiTextEdit, AiTextMeasureItem, AiTypstFile,
};

#[test]
fn txt_extract_returns_a_bounded_line_slice_with_a_stable_node_id() {
    let opened = AiDocumentNative::open_source("sun.txt".to_owned(), b"Sun\nMoon\n".to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    assert_eq!(opened.format, Some(AiDocumentFormat::Txt));
    let handle = opened.doc_handle.expect("docHandle");

    let request = AiExtractRequest {
        line_range: Some(AiLineRange { start: 1, end: 1 }),
        line_offset: None,
        part: None,
        block_range: None,
        sheet_range: None,
    };
    let first = AiDocumentNative::extract(handle, request.clone());
    assert_eq!(first.status, AiExtractStatus::Ok);
    assert_eq!(first.slices.len(), 1);
    let slice = &first.slices[0];
    assert_eq!(slice.text, "Sun");
    assert_eq!(slice.line_start, 1);
    assert_eq!(slice.line_end, 1);
    assert!(slice.has_more);
    assert_eq!(slice.next_line, Some(2));
    assert!(!slice.node_id.is_empty());

    let again = AiDocumentNative::extract(handle, request);
    assert_eq!(again.status, AiExtractStatus::Ok);
    assert_eq!(again.slices[0].node_id, slice.node_id);
    AiDocumentNative::release_source(handle);
}

#[test]
fn released_source_handle_is_rejected_without_text() {
    let opened = AiDocumentNative::open_source("sun.txt".to_owned(), b"Sun\nMoon\n".to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    let handle = opened.doc_handle.expect("docHandle");
    AiDocumentNative::release_source(handle);

    let result = AiDocumentNative::extract(
        handle,
        AiExtractRequest {
            line_range: Some(AiLineRange { start: 1, end: 1 }),
            line_offset: None,
            part: None,
            block_range: None,
            sheet_range: None,
        },
    );
    assert_eq!(result.status, AiExtractStatus::Stale);
    assert!(result.slices.is_empty());

    AiDocumentNative::release_source(handle);
}

#[test]
fn txt_extract_continues_long_lines_with_byte_offsets() {
    let prefix = "a".repeat(65535);
    let suffix = "界UNIQUE-SUFFIX-7f3c";
    let second_line = "SECOND-LINE-9b2d";
    let input = format!("{prefix}{suffix}\n{second_line}");
    let opened = AiDocumentNative::open_source("long.txt".to_owned(), input.as_bytes().to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    let handle = opened.doc_handle.expect("docHandle");
    let extract = |line_range: Option<AiLineRange>, line_offset: Option<u32>| {
        AiDocumentNative::extract(
            handle,
            AiExtractRequest {
                line_range,
                line_offset,
                part: None,
                block_range: None,
                sheet_range: None,
            },
        )
    };

    // The 3-byte character starts at byte 65535 and crosses the 64 KiB cap.
    let first = extract(None, None);
    assert_eq!(first.status, AiExtractStatus::Ok);
    assert_eq!(first.slices.len(), 1);
    let first_slice = &first.slices[0];
    assert_eq!(first_slice.text.len(), 65535);
    assert_eq!(first_slice.text, prefix);
    assert!(first_slice.text.len() <= 64 * 1024);
    assert_eq!(first_slice.line_start, 1);
    assert_eq!(first_slice.line_end, 1);
    assert!(first_slice.has_more);
    assert_eq!(first_slice.next_line, Some(1));
    assert_eq!(first_slice.next_line_offset, Some(65535));
    let first_id = first_slice.node_id.clone();
    assert_eq!(extract(None, None).slices[0].node_id, first_id);

    // Continue at the returned zero-based UTF-8 byte offset on the same line.
    let second = extract(Some(AiLineRange { start: 1, end: 1 }), Some(65535));
    assert_eq!(second.status, AiExtractStatus::Ok);
    let second_slice = &second.slices[0];
    assert_eq!(second_slice.text, suffix);
    assert_eq!(second_slice.line_start, 1);
    assert_eq!(second_slice.line_end, 1);
    assert!(second_slice.text.len() <= 64 * 1024);
    assert!(second_slice.has_more);
    assert_eq!(second_slice.next_line, Some(2));
    assert_eq!(second_slice.next_line_offset, Some(0));
    assert_ne!(second_slice.node_id, first_id);
    let second_id = second_slice.node_id.clone();
    assert_eq!(
        extract(Some(AiLineRange { start: 1, end: 1 }), Some(65535)).slices[0].node_id,
        second_id
    );

    let third = extract(Some(AiLineRange { start: 2, end: 2 }), None);
    assert_eq!(third.status, AiExtractStatus::Ok);
    let third_slice = &third.slices[0];
    assert_eq!(third_slice.text, second_line);
    assert_eq!(third_slice.line_start, 2);
    assert_eq!(third_slice.line_end, 2);
    assert!(!third_slice.has_more);
    assert_eq!(third_slice.next_line, None);
    assert_eq!(third_slice.next_line_offset, None);
    assert_ne!(third_slice.node_id, first_id);
    assert_ne!(third_slice.node_id, second_id);

    // Follow the continuations once each: the original text has no gap or duplicate.
    let reconstructed = format!(
        "{}{}\n{}",
        first_slice.text, second_slice.text, third_slice.text
    );
    assert_eq!(reconstructed, input);
    assert_eq!(reconstructed.matches(suffix).count(), 1);
    assert_eq!(reconstructed.matches(second_line).count(), 1);
    AiDocumentNative::release_source(handle);
}

#[test]
fn txt_extract_rejects_line_offsets_inside_multibyte_characters() {
    let input = format!(
        "{}界UNIQUE-SUFFIX-7f3c\nSECOND-LINE-9b2d",
        "a".repeat(65535)
    );
    let opened = AiDocumentNative::open_source("long.txt".to_owned(), input.as_bytes().to_vec());
    let handle = opened.doc_handle.expect("docHandle");
    let request = |line_offset: u32| AiExtractRequest {
        line_range: Some(AiLineRange { start: 1, end: 1 }),
        line_offset: Some(line_offset),
        part: None,
        block_range: None,
        sheet_range: None,
    };
    for invalid in [65536, 65537, 65556, 65557] {
        let result = AiDocumentNative::extract(handle, request(invalid));
        assert_eq!(
            result.status,
            AiExtractStatus::InvalidRange,
            "offset {invalid}"
        );
        assert!(result.slices.is_empty(), "offset {invalid}");
    }
    AiDocumentNative::release_source(handle);
}

const LETTER_DOCX: &[u8] = include_bytes!("fixtures/ai-document/letter.docx");
const BUDGET_XLSX: &[u8] = include_bytes!("fixtures/ai-document/Budget_2026.xlsx");
const BRIEF_PPTX: &[u8] = include_bytes!("fixtures/ai-document/brief.pptx");
const BLUE_PNG: &[u8] = include_bytes!("fixtures/ai-document/blue.png");

fn node_id(slices: &[langnext_native::ai_document::AiExtractSlice], text: &str) -> String {
    slices
        .iter()
        .find(|slice| slice.text == text)
        .unwrap_or_else(|| panic!("missing node with text {text}"))
        .node_id
        .clone()
}

fn request(part: Option<&str>, block: Option<(u32, u32)>, sheet: Option<&str>) -> AiExtractRequest {
    AiExtractRequest {
        line_range: None,
        line_offset: None,
        part: part.map(str::to_owned),
        block_range: block.map(|(start, end)| AiLineRange { start, end }),
        sheet_range: sheet.map(str::to_owned),
    }
}

#[test]
fn office_docx_inspects_all_parts_and_extracts_header_ranges() {
    let opened = AiDocumentNative::open_source("letter.docx".to_owned(), LETTER_DOCX.to_vec());
    assert_eq!(
        opened.status,
        langnext_native::ai_document::AiSourceOpenStatus::Ready
    );
    assert_eq!(
        opened.format,
        Some(langnext_native::ai_document::AiDocumentFormat::Docx)
    );
    let handle = opened.doc_handle.unwrap();
    let inspect = AiDocumentNative::inspect(
        handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    assert_eq!(
        inspect.status,
        langnext_native::ai_document::AiInspectStatus::Ok
    );
    assert_eq!(
        inspect.format,
        Some(langnext_native::ai_document::AiDocumentFormat::Docx)
    );
    let part_names: Vec<&str> = inspect
        .parts
        .iter()
        .map(|part| part.name.as_str())
        .collect();
    assert!(part_names.contains(&"word/document.xml"));
    assert!(part_names.contains(&"word/header1.xml"));
    assert!(part_names.contains(&"word/footer1.xml"));
    assert!(part_names.contains(&"word/comments.xml"));
    assert!(part_names.contains(&"word/footnotes.xml"));
    let body = inspect
        .parts
        .iter()
        .find(|part| part.name == "word/document.xml")
        .unwrap();
    assert!(body.paragraph_count >= 3);
    assert_eq!(body.table_count, 1);
    assert!(
        inspect
            .images
            .iter()
            .any(|image| image.image_id == "word/media/image1.png" && image.width == 240)
    );
    assert_eq!(inspect.media_count, 1);

    let header = AiDocumentNative::extract(
        handle,
        request(Some("word/header1.xml"), Some((1, 1)), None),
    );
    assert_eq!(header.slices.len(), 1);
    assert_eq!(header.slices[0].text, "Quarterly Report Header");
    let body_slices =
        AiDocumentNative::extract(handle, request(Some("word/document.xml"), None, None));
    let texts: Vec<&str> = body_slices
        .slices
        .iter()
        .map(|slice| slice.text.as_str())
        .collect();
    assert!(texts.contains(&"Research & Development"));
    let support = body_slices
        .slices
        .iter()
        .find(|slice| slice.text == "Support plan")
        .unwrap();
    assert_eq!(support.kind.as_deref(), Some("table-cell"));
    AiDocumentNative::release_source(handle);
}

#[test]
fn office_docx_edits_split_runs_and_preserves_xml_and_other_parts() {
    let opened = AiDocumentNative::open_source("letter.docx".to_owned(), LETTER_DOCX.to_vec());
    let handle = opened.doc_handle.unwrap();
    let body = AiDocumentNative::extract(handle, request(Some("word/document.xml"), None, None));
    let heading = node_id(&body.slices, "Research & Development");
    let edited = AiDocumentNative::apply_ooxml_edits(
        langnext_native::ai_document::AiDocumentFormat::Docx,
        LETTER_DOCX.to_vec(),
        AiOoxmlEditRequest {
            text_edits: Some(vec![AiTextEdit {
                node_id: heading,
                translated_text: "研发 & 支持".to_owned(),
                font_scale: None,
            }]),
            sheet_renames: None,
            col_widths: None,
            image_replacements: None,
        },
    );
    assert!(edited.ok, "{:?}", edited.error);
    assert_eq!(edited.applied_count, 1);
    let bytes = edited.bytes.unwrap();

    let reopened = AiDocumentNative::open_source("letter.docx".to_owned(), bytes.clone());
    assert_eq!(
        reopened.status,
        langnext_native::ai_document::AiSourceOpenStatus::Ready
    );
    let reopened_handle = reopened.doc_handle.unwrap();
    let body = AiDocumentNative::extract(
        reopened_handle,
        request(Some("word/document.xml"), None, None),
    );
    assert!(!node_id(&body.slices, "研发 & 支持").is_empty());
    let header = AiDocumentNative::extract(
        reopened_handle,
        request(Some("word/header1.xml"), Some((1, 1)), None),
    );
    assert_eq!(header.slices[0].text, "Quarterly Report Header");
    AiDocumentNative::release_source(reopened_handle);
    AiDocumentNative::release_source(handle);

    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes.as_slice())).unwrap();
    let document_xml = {
        use std::io::Read;
        let mut file = archive.by_name("word/document.xml").unwrap();
        let mut text = String::new();
        file.read_to_string(&mut text).unwrap();
        text
    };
    assert!(document_xml.contains("<w:b/>"));
    assert!(document_xml.contains("研发 &amp; 支持"));
    roxmltree::Document::parse(&document_xml).unwrap();

    let mut original_archive = zip::ZipArchive::new(std::io::Cursor::new(LETTER_DOCX)).unwrap();
    assert_eq!(original_archive.len(), archive.len());
    for index in 0..original_archive.len() {
        use std::io::Read;
        let mut original_file = original_archive.by_index(index).unwrap();
        let name = original_file.name().unwrap().into_owned();
        if name == "word/document.xml" {
            continue;
        }
        let mut expected = Vec::new();
        original_file.read_to_end(&mut expected).unwrap();
        let mut updated_file = archive.by_name(&name).unwrap();
        let mut actual = Vec::new();
        updated_file.read_to_end(&mut actual).unwrap();
        assert_eq!(actual, expected, "unrelated DOCX part changed: {name}");
    }
}

#[test]
fn office_xlsx_inspects_sheets_merges_and_extracts_cells() {
    let opened = AiDocumentNative::open_source("Budget_2026.xlsx".to_owned(), BUDGET_XLSX.to_vec());
    assert_eq!(
        opened.status,
        langnext_native::ai_document::AiSourceOpenStatus::Ready
    );
    assert_eq!(
        opened.format,
        Some(langnext_native::ai_document::AiDocumentFormat::Xlsx)
    );
    let handle = opened.doc_handle.unwrap();
    let inspect = AiDocumentNative::inspect(
        handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    assert_eq!(inspect.sheets.len(), 3);
    let plan = inspect
        .sheets
        .iter()
        .find(|sheet| sheet.name == "Plan")
        .unwrap();
    assert_eq!(plan.id, "1");
    assert_eq!(plan.dimension, "A1:C3");
    assert_eq!(plan.merged_cells, vec!["A3:B3".to_owned()]);
    assert_eq!(inspect.media_count, 1);

    let extracted = AiDocumentNative::extract(handle, request(None, None, Some("Plan!A1:C2")));
    assert_eq!(
        extracted.status,
        langnext_native::ai_document::AiExtractStatus::Ok
    );
    let coords: Vec<&str> = extracted
        .slices
        .iter()
        .map(|slice| slice.cell.as_deref().unwrap())
        .collect();
    assert_eq!(coords, vec!["A1", "B1", "C1", "A2", "B2", "C2"]);
    let a1 = &extracted.slices[0];
    assert_eq!(a1.text, "Cost");
    assert_eq!(a1.shared_string_index, Some(0));
    let c2 = extracted
        .slices
        .iter()
        .find(|slice| slice.cell.as_deref() == Some("C2"))
        .unwrap();
    assert_eq!(c2.text, "30");
    assert_eq!(c2.has_formula, Some(true));
    AiDocumentNative::release_source(handle);
}

#[test]
fn office_xlsx_protects_formulas_and_splits_shared_strings() {
    let opened = AiDocumentNative::open_source("Budget_2026.xlsx".to_owned(), BUDGET_XLSX.to_vec());
    let handle = opened.doc_handle.unwrap();
    let extracted = AiDocumentNative::extract(handle, request(None, None, Some("Plan!A1:C2")));
    let c2 = node_id(
        &extracted
            .slices
            .iter()
            .filter(|slice| slice.cell.as_deref() == Some("C2"))
            .cloned()
            .collect::<Vec<_>>(),
        "30",
    );
    let a1 = node_id(&extracted.slices, "Cost");
    let formula = AiDocumentNative::apply_ooxml_edits(
        langnext_native::ai_document::AiDocumentFormat::Xlsx,
        BUDGET_XLSX.to_vec(),
        AiOoxmlEditRequest {
            text_edits: Some(vec![AiTextEdit {
                node_id: c2,
                translated_text: "99".to_owned(),
                font_scale: None,
            }]),
            sheet_renames: None,
            col_widths: None,
            image_replacements: None,
        },
    );
    assert!(formula.ok);
    assert_eq!(formula.applied_count, 0);
    assert_eq!(formula.skipped_formula_count, 1);
    let formula_bytes = formula.bytes.unwrap();
    let reopened = AiDocumentNative::open_source("Budget_2026.xlsx".to_owned(), formula_bytes);
    let reopened_handle = reopened.doc_handle.unwrap();
    let after = AiDocumentNative::extract(reopened_handle, request(None, None, Some("Plan!C2:C2")));
    assert_eq!(after.slices[0].text, "30");
    assert_eq!(after.slices[0].has_formula, Some(true));
    AiDocumentNative::release_source(reopened_handle);

    let edited = AiDocumentNative::apply_ooxml_edits(
        langnext_native::ai_document::AiDocumentFormat::Xlsx,
        BUDGET_XLSX.to_vec(),
        AiOoxmlEditRequest {
            text_edits: Some(vec![AiTextEdit {
                node_id: a1,
                translated_text: "成本".to_owned(),
                font_scale: None,
            }]),
            sheet_renames: None,
            col_widths: None,
            image_replacements: None,
        },
    );
    assert!(edited.ok, "{:?}", edited.error);
    assert_eq!(edited.applied_count, 1);
    let bytes = edited.bytes.clone().unwrap();
    let reopened = AiDocumentNative::open_source("Budget_2026.xlsx".to_owned(), bytes.clone());
    let reopened_handle = reopened.doc_handle.unwrap();
    let plan = AiDocumentNative::extract(reopened_handle, request(None, None, Some("Plan!A1:A1")));
    assert_eq!(plan.slices[0].text, "成本");
    let archive =
        AiDocumentNative::extract(reopened_handle, request(None, None, Some("Archive!A1:A1")));
    assert_eq!(archive.slices[0].text, "Cost");
    let inspect = AiDocumentNative::inspect(
        reopened_handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    let plan_info = inspect
        .sheets
        .iter()
        .find(|sheet| sheet.name == "Plan")
        .unwrap();
    assert_eq!(plan_info.merged_cells, vec!["A3:B3".to_owned()]);
    AiDocumentNative::release_source(reopened_handle);
    AiDocumentNative::release_source(handle);
}

#[test]
fn office_xlsx_renames_unreferenced_sheet_and_sets_column_width() {
    let edited = AiDocumentNative::apply_ooxml_edits(
        langnext_native::ai_document::AiDocumentFormat::Xlsx,
        BUDGET_XLSX.to_vec(),
        AiOoxmlEditRequest {
            text_edits: None,
            sheet_renames: Some(vec![langnext_native::ai_document::AiSheetRename {
                sheet_id: "3".to_owned(),
                name: "说明".to_owned(),
            }]),
            col_widths: Some(vec![langnext_native::ai_document::AiColWidth {
                sheet_id: "3".to_owned(),
                column: "B".to_owned(),
                width: 24.0,
            }]),
            image_replacements: None,
        },
    );
    assert!(edited.ok, "{:?}", edited.error);
    assert_eq!(edited.applied_count, 2);
    let bytes = edited.bytes.clone().unwrap();
    let reopened = AiDocumentNative::open_source("Budget_2026.xlsx".to_owned(), bytes.clone());
    let handle = reopened.doc_handle.unwrap();
    let inspect = AiDocumentNative::inspect(
        handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    assert!(
        inspect
            .sheets
            .iter()
            .any(|sheet| sheet.name == "说明" && sheet.id == "3")
    );
    AiDocumentNative::release_source(handle);
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut sheet3 = String::new();
    {
        use std::io::Read;
        archive
            .by_name("xl/worksheets/sheet3.xml")
            .unwrap()
            .read_to_string(&mut sheet3)
            .unwrap();
    }
    assert!(sheet3.contains("<cols>"));
    assert!(sheet3.contains("min=\"2\" max=\"2\" width=\"24.00\" customWidth=\"1\""));
}

#[test]
fn office_measure_text_fits_labels_and_uses_cjk_fallback() {
    let measured = AiDocumentNative::measure_text_batch(vec![
        AiTextMeasureItem {
            id: "long".to_owned(),
            text: "Quarterly Financial Report 2026".to_owned(),
            font_family: None,
            font_size: 32.0,
            width: 40.0,
            height: Some(20.0),
            line_height: Some(38.0),
            min_size: Some(8.0),
        },
        AiTextMeasureItem {
            id: "cjk".to_owned(),
            text: "季度财务报告".to_owned(),
            font_family: None,
            font_size: 16.0,
            width: 50.0,
            height: Some(20.0),
            line_height: None,
            min_size: Some(8.0),
        },
    ]);
    let long = measured
        .items
        .iter()
        .find(|item| item.id == "long")
        .unwrap();
    assert!(!long.fit);
    assert!(long.width > 40.0);
    assert!(long.overflow_ratio > 1.0);
    assert!(long.suggested_size < 32.0 && long.suggested_size >= 8.0);
    assert!(long.line_count >= 1);
    let cjk = measured.items.iter().find(|item| item.id == "cjk").unwrap();
    assert!(cjk.width > 0.0);
    assert!(cjk.line_count >= 1);
}

#[test]
fn office_pptx_inspects_slides_edits_notes_and_scales_title_type() {
    let opened = AiDocumentNative::open_source("brief.pptx".to_owned(), BRIEF_PPTX.to_vec());
    assert_eq!(
        opened.status,
        langnext_native::ai_document::AiSourceOpenStatus::Ready
    );
    let handle = opened.doc_handle.unwrap();
    let inspect = AiDocumentNative::inspect(
        handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    assert_eq!(inspect.slides.len(), 1);
    assert_eq!(
        inspect.slides[0].notes_part.as_deref(),
        Some("ppt/notesSlides/notesSlide1.xml")
    );
    assert!(inspect.slides[0].shape_count >= 2);
    let extracted = AiDocumentNative::extract(handle, request(None, None, None));
    let title = extracted
        .slices
        .iter()
        .find(|slice| slice.text == "Quarterly Brief")
        .unwrap();
    assert_eq!(title.font_size, Some(32.0));
    assert_eq!(title.width, Some(360.0));
    assert_eq!(title.height, Some(72.0));
    let title_id = title.node_id.clone();
    let note_id = node_id(&extracted.slices, "Speaker note text");
    assert_eq!(
        extracted
            .slices
            .iter()
            .find(|slice| slice.text == "Metric")
            .unwrap()
            .kind
            .as_deref(),
        Some("table")
    );
    AiDocumentNative::release_source(handle);

    let edited = AiDocumentNative::apply_ooxml_edits(
        langnext_native::ai_document::AiDocumentFormat::Pptx,
        BRIEF_PPTX.to_vec(),
        AiOoxmlEditRequest {
            text_edits: Some(vec![
                AiTextEdit {
                    node_id: note_id,
                    translated_text: "演讲者备注".to_owned(),
                    font_scale: None,
                },
                AiTextEdit {
                    node_id: title_id,
                    translated_text: "季度简报".to_owned(),
                    font_scale: Some(0.5),
                },
            ]),
            sheet_renames: None,
            col_widths: None,
            image_replacements: None,
        },
    );
    assert!(edited.ok, "{:?}", edited.error);
    assert_eq!(edited.applied_count, 2);
    let bytes = edited.bytes.unwrap();
    let reopened = AiDocumentNative::open_source("brief.pptx".to_owned(), bytes.clone());
    let reopened_handle = reopened.doc_handle.unwrap();
    let after = AiDocumentNative::extract(reopened_handle, request(None, None, None));
    assert!(after.slices.iter().any(|slice| slice.text == "演讲者备注"));
    let title_after = after
        .slices
        .iter()
        .find(|slice| slice.text == "季度简报")
        .unwrap();
    assert_eq!(title_after.font_size, Some(16.0));
    let notes = AiDocumentNative::extract(
        reopened_handle,
        request(Some("ppt/notesSlides/notesSlide1.xml"), Some((1, 1)), None),
    );
    assert_eq!(notes.slices[0].text, "演讲者备注");
    AiDocumentNative::release_source(reopened_handle);

    let mut original = zip::ZipArchive::new(std::io::Cursor::new(BRIEF_PPTX)).unwrap();
    let mut updated = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut master_before = Vec::new();
    let mut master_after = Vec::new();
    {
        use std::io::Read;
        original
            .by_name("ppt/slideMasters/slideMaster1.xml")
            .unwrap()
            .read_to_end(&mut master_before)
            .unwrap();
        updated
            .by_name("ppt/slideMasters/slideMaster1.xml")
            .unwrap()
            .read_to_end(&mut master_after)
            .unwrap();
    }
    assert_eq!(master_before, master_after);
}

#[test]
fn office_rejects_foreign_formats_and_keeps_replacements_scoped() {
    let wrong = AiDocumentNative::validate_output(
        langnext_native::ai_document::AiDocumentFormat::Docx,
        BRIEF_PPTX.to_vec(),
    );
    assert!(!wrong.ok);
    let right_pptx = AiDocumentNative::validate_output(
        langnext_native::ai_document::AiDocumentFormat::Pptx,
        BRIEF_PPTX.to_vec(),
    );
    assert!(right_pptx.ok);
    let right_docx = AiDocumentNative::validate_output(
        langnext_native::ai_document::AiDocumentFormat::Docx,
        LETTER_DOCX.to_vec(),
    );
    assert!(right_docx.ok);
    let corrupt = AiDocumentNative::validate_output(
        langnext_native::ai_document::AiDocumentFormat::Docx,
        LETTER_DOCX[..LETTER_DOCX.len() / 2].to_vec(),
    );
    assert!(!corrupt.ok);

    let replaced = AiDocumentNative::apply_ooxml_edits(
        langnext_native::ai_document::AiDocumentFormat::Docx,
        LETTER_DOCX.to_vec(),
        AiOoxmlEditRequest {
            text_edits: None,
            sheet_renames: None,
            col_widths: None,
            image_replacements: Some(vec![langnext_native::ai_document::AiImageReplacement {
                image_id: "word/media/image1.png".to_owned(),
                bytes: BLUE_PNG.to_vec(),
            }]),
        },
    );
    assert!(replaced.ok, "{:?}", replaced.error);
    assert_eq!(replaced.applied_count, 1);
    let bytes = replaced.bytes.unwrap();
    let opened = AiDocumentNative::open_source("letter.docx".to_owned(), bytes);
    let handle = opened.doc_handle.unwrap();
    let image = AiDocumentNative::extract_image(handle, "word/media/image1.png".to_owned());
    assert!(image.ok);
    assert_eq!(image.width, 240);
    assert_eq!(image.mime_type.as_deref(), Some("image/png"));
    assert_eq!(image.bytes.as_deref(), Some(BLUE_PNG));
    AiDocumentNative::release_source(handle);
}

const Q3_PDF: &[u8] = include_bytes!("fixtures/ai-document/Q3_Report.pdf");
const MAPPED_TEXT_PDF: &[u8] = include_bytes!("fixtures/ai-document/mapped-text.pdf");

fn configure_pdfium_test_runtime() -> std::path::PathBuf {
    let library_dir = std::path::PathBuf::from(
        std::env::var("LANGNEXT_PDFIUM_TEST_LIBRARY_DIR")
            .expect("set LANGNEXT_PDFIUM_TEST_LIBRARY_DIR to the verified revision directory"),
    );
    assert!(
        library_dir.is_absolute(),
        "LANGNEXT_PDFIUM_TEST_LIBRARY_DIR must be absolute: {}",
        library_dir.display()
    );
    let data_root = library_dir
        .parent()
        .and_then(|path| path.parent())
        .and_then(|path| path.parent())
        .expect("library directory must be <data-root>/runtime/pdfium/<revision>");
    langnext_native::pdfium_runtime::set_test_data_root(data_root.to_string_lossy().into_owned());
    library_dir
}

#[test]
#[ignore = "requires a verified PDFium library directory via LANGNEXT_PDFIUM_TEST_LIBRARY_DIR"]
fn pdf_extracts_mapped_unicode_text_from_two_pages_through_pdfium() {
    let library_dir = configure_pdfium_test_runtime();
    assert!(
        library_dir.join("pdfium.dll").is_file(),
        "verified PDFium library is missing"
    );
    let opened =
        AiDocumentNative::open_source("mapped-text.pdf".to_owned(), MAPPED_TEXT_PDF.to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    let handle = opened.doc_handle.expect("docHandle");
    let inspect = AiDocumentNative::inspect(
        handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    assert_eq!(
        inspect.status,
        langnext_native::ai_document::AiInspectStatus::Ok
    );
    assert_eq!(inspect.pages.len(), 2);
    assert_eq!(inspect.pages[0].index, 1);
    assert_eq!(inspect.pages[1].index, 2);
    assert_eq!(inspect.pages[0].width, 400.0);
    assert_eq!(inspect.pages[0].height, 300.0);
    assert!(
        inspect.language_sample.contains("季度报告 Wide"),
        "inspection must use ToUnicode-mapped text, got {:?}",
        inspect.language_sample
    );
    assert!(
        inspect.language_sample.contains("附录数据 2026"),
        "inspection must include mapped text from page 2, got {:?}",
        inspect.language_sample
    );

    let page1 = AiDocumentNative::extract(handle, request(Some("page:1"), None, None));
    assert_eq!(page1.status, AiExtractStatus::Ok);
    let first = page1
        .slices
        .iter()
        .find(|slice| slice.text == "季度报告 Wide")
        .unwrap_or_else(|| panic!("mapped page 1 text missing: {page1:?}"));
    assert_eq!(first.page, Some(1));
    assert_eq!(first.kind.as_deref(), Some("pdf-text"));
    assert!(first.font_size.is_some_and(|size| size > 0.0));

    let page2 = AiDocumentNative::extract(handle, request(Some("page:2"), None, None));
    assert_eq!(page2.status, AiExtractStatus::Ok);
    let second = page2
        .slices
        .iter()
        .find(|slice| slice.text == "附录数据 2026")
        .unwrap_or_else(|| panic!("mapped page 2 text missing: {page2:?}"));
    assert_eq!(second.page, Some(2));

    let bounded = AiDocumentNative::extract(handle, request(None, Some((1, 1)), None));
    assert_eq!(bounded.status, AiExtractStatus::Ok);
    assert_eq!(bounded.slices.len(), 1);
    assert_eq!(bounded.slices[0].text, "季度报告 Wide");
    assert_eq!(bounded.slices[0].page, Some(1));
    assert!(bounded.slices[0].has_more);
    assert_eq!(bounded.slices[0].next_line, Some(2));
    let next = AiDocumentNative::extract(handle, request(None, Some((2, 2)), None));
    assert_eq!(next.status, AiExtractStatus::Ok);
    assert_eq!(next.slices.len(), 1);
    assert_eq!(next.slices[0].text, "附录数据 2026");
    assert_eq!(next.slices[0].page, Some(2));
    assert!(!next.slices[0].has_more);
    assert_eq!(next.slices[0].next_line, None);
    AiDocumentNative::release_source(handle);
}

#[test]
#[ignore = "requires a verified PDFium library directory via LANGNEXT_PDFIUM_TEST_LIBRARY_DIR"]
fn pdf_inspects_pages_and_extracts_text_and_image_nodes() {
    let _library_dir = configure_pdfium_test_runtime();
    let opened = AiDocumentNative::open_source("Q3_Report.pdf".to_owned(), Q3_PDF.to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    assert_eq!(opened.format, Some(AiDocumentFormat::Pdf));
    let handle = opened.doc_handle.unwrap();
    let inspect = AiDocumentNative::inspect(
        handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    assert_eq!(inspect.pages.len(), 2);
    assert_eq!(inspect.pages[0].index, 1);
    assert_eq!(inspect.pages[0].width, 612.0);
    assert_eq!(inspect.pages[0].height, 792.0);
    assert!(inspect.media_count >= 1);
    let extracted = AiDocumentNative::extract(handle, request(None, None, None));
    let first = extracted
        .slices
        .iter()
        .find(|slice| slice.text == "Q3 Report")
        .unwrap();
    assert_eq!(first.page, Some(1));
    assert_eq!(first.font_size, Some(24.0));
    let bbox = first.bbox.as_ref().unwrap();
    assert_eq!(bbox.len(), 4);
    assert!(bbox[0] > 60.0 && bbox[1] > 680.0);
    let second_page = AiDocumentNative::extract(handle, request(Some("page:2"), None, None));
    assert!(
        second_page
            .slices
            .iter()
            .any(|slice| slice.text == "Appendix")
    );
    let image = second_page
        .slices
        .iter()
        .find(|slice| slice.kind.as_deref() == Some("pdf-image"))
        .unwrap();
    assert_eq!(image.page, Some(2));
    assert_eq!(image.image_id.as_deref(), Some("page2:Im1"));
    let image_box = image.bbox.as_ref().unwrap();
    assert_eq!(image_box[2], 80.0);
    assert_eq!(image_box[3], 40.0);
    AiDocumentNative::release_source(handle);
}

fn color_pixel_bounds(
    image: &image::RgbImage,
    predicate: impl Fn(&image::Rgb<u8>) -> bool,
) -> (usize, Option<(u32, u32, u32, u32)>) {
    let mut count = 0_usize;
    let mut bounds: Option<(u32, u32, u32, u32)> = None;
    for (x, y, pixel) in image.enumerate_pixels() {
        if !predicate(pixel) {
            continue;
        }
        count += 1;
        bounds = Some(match bounds {
            Some((left, top, right, bottom)) => {
                (left.min(x), top.min(y), right.max(x), bottom.max(y))
            }
            None => (x, y, x, y),
        });
    }
    (count, bounds)
}

fn rectangles_overlap(first: (f64, f64, f64, f64), second: (f64, f64, f64, f64)) -> bool {
    first.0 < second.2 && second.0 < first.2 && first.1 < second.3 && second.1 < first.3
}

#[test]
#[ignore = "requires a verified PDFium library directory via LANGNEXT_PDFIUM_TEST_LIBRARY_DIR"]
fn pdf_glyph_boxes_use_public_page_coordinates_for_crops_and_overlays() {
    let library_dir = configure_pdfium_test_runtime();
    let opened =
        AiDocumentNative::open_source("mapped-text.pdf".to_owned(), MAPPED_TEXT_PDF.to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    let handle = opened.doc_handle.expect("docHandle");
    let extracted = AiDocumentNative::extract(handle, request(Some("page:1"), None, None));
    assert_eq!(extracted.status, AiExtractStatus::Ok);
    let text = extracted
        .slices
        .iter()
        .find(|slice| slice.text == "季度报告 Wide")
        .expect("mapped page 1 text");
    let bbox = text.bbox.as_ref().expect("PDF text geometry");
    assert_eq!(bbox.len(), 4);
    let (x, y, width, height) = (bbox[0], bbox[1], bbox[2], bbox[3]);
    assert!(
        x >= 0.0 && y >= 0.0 && x + width <= 400.01 && y + height <= 300.01,
        "bbox must be in public page coordinates: {bbox:?}"
    );

    // Independent vector marks from the fixture, in public page coordinates.
    // Page MediaBox is [-40 -25 360 275], so raw mark coordinates shift by (+40, +25).
    let red_mark = (352.0, 212.0, 355.0, 250.0);
    let blue_mark = (100.0, 208.0, 350.0, 211.0);
    let glyph_box = (x, y, x + width, y + height);
    assert!(
        !rectangles_overlap(glyph_box, red_mark),
        "glyph bbox {glyph_box:?} covers the red reference mark"
    );
    assert!(
        !rectangles_overlap(glyph_box, blue_mark),
        "glyph bbox {glyph_box:?} covers the blue reference mark"
    );

    let full = render_pdf_bytes_with_library(MAPPED_TEXT_PDF, 1, None, 144, &library_dir);
    assert!(full.ok, "{:?}", full.error);
    let full_image = image::load_from_memory(full.png.as_ref().unwrap())
        .unwrap()
        .to_rgb8();
    assert_eq!((full_image.width(), full_image.height()), (800, 600));
    let is_dark = |pixel: &image::Rgb<u8>| pixel[0] < 140 && pixel[1] < 140 && pixel[2] < 140;
    let is_red = |pixel: &image::Rgb<u8>| pixel[0] > 180 && pixel[1] < 140 && pixel[2] < 140;
    let is_blue = |pixel: &image::Rgb<u8>| pixel[2] > 180 && pixel[0] < 140 && pixel[1] < 140;
    let (dark_count, dark_bounds) = color_pixel_bounds(&full_image, is_dark);
    let (red_count, _) = color_pixel_bounds(&full_image, is_red);
    let (blue_count, _) = color_pixel_bounds(&full_image, is_blue);
    assert!(
        dark_count > 1_000,
        "rendered glyph ink missing: {dark_count}"
    );
    assert!(
        red_count > 100,
        "rendered red reference mark missing: {red_count}"
    );
    assert!(
        blue_count > 300,
        "rendered blue reference mark missing: {blue_count}"
    );
    let (min_x, min_y, max_x, max_y) = dark_bounds.expect("rendered glyph bounds");
    let scale = 2.0_f64;
    let ink_left = f64::from(min_x) / scale;
    let ink_right = f64::from(max_x + 1) / scale;
    let ink_bottom = 300.0 - f64::from(max_y + 1) / scale;
    let ink_top = 300.0 - f64::from(min_y) / scale;
    let tolerance = 0.8;
    assert!(
        x <= ink_left + tolerance
            && x + width >= ink_right - tolerance
            && y <= ink_bottom + tolerance
            && y + height >= ink_top - tolerance,
        "bbox {bbox:?} misses rendered glyphs ({ink_left:.2},{ink_bottom:.2})-({ink_right:.2},{ink_top:.2})"
    );
    assert!(
        x >= ink_left - tolerance
            && x + width <= ink_right + tolerance
            && y >= ink_bottom - tolerance
            && y + height <= ink_top + tolerance,
        "bbox {bbox:?} is wider than the rendered glyphs ({ink_left:.2},{ink_bottom:.2})-({ink_right:.2},{ink_top:.2})"
    );

    let crop = render_pdf_bytes_with_library(
        MAPPED_TEXT_PDF,
        1,
        Some(AiPdfRect {
            x,
            y,
            width,
            height,
        }),
        144,
        &library_dir,
    );
    assert!(crop.ok, "crop at returned bbox failed: {:?}", crop.error);
    let crop_image = image::load_from_memory(crop.png.as_ref().unwrap())
        .unwrap()
        .to_rgb8();
    assert_eq!(crop_image.width(), (width * scale).round() as u32);
    assert_eq!(crop_image.height(), (height * scale).round() as u32);
    let (crop_dark, _) = color_pixel_bounds(&crop_image, is_dark);
    let (crop_red, _) = color_pixel_bounds(&crop_image, is_red);
    let (crop_blue, _) = color_pixel_bounds(&crop_image, is_blue);
    assert!(
        crop_dark * 10 >= dark_count * 9,
        "crop at returned bbox lost glyph ink: {crop_dark}/{dark_count}"
    );
    assert_eq!(
        crop_red, 0,
        "crop at returned bbox includes red reference mark"
    );
    assert_eq!(
        crop_blue, 0,
        "crop at returned bbox includes blue reference mark"
    );

    let overlay = AiDocumentNative::pdf_overlay_page(
        MAPPED_TEXT_PDF.to_vec(),
        AiPdfOverlayRequest {
            page: 1,
            mode: "replace".to_owned(),
            redactions: Some(vec![AiPdfRedaction {
                x,
                y,
                width,
                height,
                color: Some("#ffffff".to_owned()),
            }]),
            placements: None,
            images: None,
            cover_color: None,
            font_family: None,
        },
    );
    assert!(overlay.ok, "{:?}", overlay.error);
    assert_eq!(overlay.applied_redactions, 1);
    let overlaid =
        render_pdf_bytes_with_library(overlay.bytes.as_ref().unwrap(), 1, None, 144, &library_dir);
    assert!(overlaid.ok, "{:?}", overlaid.error);
    let overlay_image = image::load_from_memory(overlaid.png.as_ref().unwrap())
        .unwrap()
        .to_rgb8();
    let (overlay_dark, _) = color_pixel_bounds(&overlay_image, is_dark);
    let (overlay_red, _) = color_pixel_bounds(&overlay_image, is_red);
    let (overlay_blue, _) = color_pixel_bounds(&overlay_image, is_blue);
    assert!(
        overlay_dark <= dark_count / 50,
        "redaction at returned bbox left glyph ink: {overlay_dark}/{dark_count}"
    );
    assert!(
        overlay_red * 10 >= red_count * 9,
        "redaction at returned bbox erased the red reference mark: {overlay_red}/{red_count}"
    );
    assert!(
        overlay_blue * 10 >= blue_count * 9,
        "redaction at returned bbox erased the blue reference mark: {overlay_blue}/{blue_count}"
    );
    AiDocumentNative::release_source(handle);
}
fn overlay_request(mode: &str) -> AiPdfOverlayRequest {
    AiPdfOverlayRequest {
        page: 1,
        mode: mode.to_owned(),
        redactions: Some(vec![AiPdfRedaction {
            x: 60.0,
            y: 680.0,
            width: 220.0,
            height: 44.0,
            color: Some("#ffffff".to_owned()),
        }]),
        placements: Some(vec![AiPdfPlacement {
            text: "季度报告".to_owned(),
            x: 60.0,
            y: 690.0,
            width: 200.0,
            height: 36.0,
            font_size: 24.0,
            color: Some("#000000".to_owned()),
            min_size: Some(8.0),
        }]),
        images: None,
        cover_color: None,
        font_family: None,
    }
}

#[test]
fn pdf_overlay_replaces_a_region_and_keeps_bilingual_source_visible() {
    let replaced = AiDocumentNative::pdf_overlay_page(Q3_PDF.to_vec(), overlay_request("replace"));
    assert!(replaced.ok, "{:?}", replaced.error);
    assert_eq!(replaced.applied_redactions, 1);
    assert_eq!(replaced.placed_texts, 1);
    assert_eq!(replaced.page_width, 612.0);
    assert_eq!(replaced.page_height, 792.0);
    let bytes = replaced.bytes.unwrap();
    let validated = AiDocumentNative::validate_output(AiDocumentFormat::Pdf, bytes.clone());
    assert!(validated.ok, "{:?}", validated.error);
    let reopened = AiDocumentNative::open_source("Q3_Report.pdf".to_owned(), bytes.clone());
    assert_eq!(reopened.status, AiSourceOpenStatus::Ready);
    let handle = reopened.doc_handle.unwrap();
    let inspect = AiDocumentNative::inspect(
        handle,
        AiInspectRequest {
            include_outline: None,
        },
    );
    assert_eq!(inspect.pages.len(), 1);
    assert_eq!(inspect.pages[0].width, 612.0);
    assert_eq!(inspect.pages[0].height, 792.0);
    AiDocumentNative::release_source(handle);

    let document = lopdf::Document::load_mem(&bytes).unwrap();
    let page_id = *document.get_pages().get(&1).unwrap();
    let fonts = document.get_page_fonts(page_id).unwrap();
    assert!(fonts.contains_key(b"LnxF0".as_slice()));
    let font_dict = fonts.get(b"LnxF0".as_slice()).unwrap();
    assert_eq!(
        font_dict.get(b"Subtype").unwrap().as_name().unwrap(),
        b"Type0"
    );
    assert!(font_dict.get(b"ToUnicode").is_ok());
    let content = document.get_page_content(page_id);
    let decoded = lopdf::content::Content::decode(&content).unwrap();
    let replaced_hex = decoded
        .operations
        .iter()
        .filter(|op| op.operator == "Tj")
        .count();
    assert_eq!(replaced_hex, 2);
    let cover_ops = decoded
        .operations
        .iter()
        .filter(|op| op.operator == "f")
        .count();
    assert_eq!(cover_ops, 2);

    let bilingual =
        AiDocumentNative::pdf_overlay_page(Q3_PDF.to_vec(), overlay_request("bilingual"));
    assert!(bilingual.ok, "{:?}", bilingual.error);
    assert_eq!(bilingual.applied_redactions, 0);
    assert_eq!(bilingual.placed_texts, 1);
    let bilingual_bytes = bilingual.bytes.unwrap();
    let bilingual_doc = lopdf::Document::load_mem(&bilingual_bytes).unwrap();
    let bilingual_page = *bilingual_doc.get_pages().get(&1).unwrap();
    let bilingual_content = bilingual_doc.get_page_content(bilingual_page);
    let bilingual_ops = lopdf::content::Content::decode(&bilingual_content).unwrap();
    assert_eq!(
        bilingual_ops
            .operations
            .iter()
            .filter(|op| op.operator == "f")
            .count(),
        1
    );
    // Original source text remains in the untouched base content.
    assert!(bilingual_ops.operations.iter().any(|op| op.operator == "Tj"
        && op.operands.iter().any(
            |operand| matches!(operand, lopdf::Object::String(bytes, _) if bytes == b"Q3 Report")
        )));
}

#[test]
fn pdf_overlay_rejects_broken_input_and_missing_font_references() {
    let truncated = Q3_PDF[..Q3_PDF.len() / 2].to_vec();
    assert!(!AiDocumentNative::validate_output(AiDocumentFormat::Pdf, truncated.clone()).ok);
    let missing_font = {
        let mut document = lopdf::Document::load_mem(Q3_PDF).unwrap();
        let page_id = *document.get_pages().get(&1).unwrap();
        let page = document
            .get_object_mut(page_id)
            .unwrap()
            .as_dict_mut()
            .unwrap();
        let mut resources = lopdf::Dictionary::new();
        let mut fonts = lopdf::Dictionary::new();
        fonts.set("F1", lopdf::Object::Reference((9999, 0)));
        resources.set("Font", lopdf::Object::Dictionary(fonts));
        page.set("Resources", resources);
        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        bytes
    };
    let result = AiDocumentNative::validate_output(AiDocumentFormat::Pdf, missing_font.clone());
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("font"));

    let overlay = AiDocumentNative::pdf_overlay_page(truncated.clone(), overlay_request("replace"));
    assert!(!overlay.ok);
    assert!(overlay.bytes.is_none());
    assert!(!AiDocumentNative::pdf_overlay_page(missing_font, overlay_request("replace")).ok);
}

#[test]
fn pdf_render_rejects_invalid_requests_without_a_bitmap() {
    // Without an installed runtime on the test host these calls fail closed.
    let opened = AiDocumentNative::open_source("Q3_Report.pdf".to_owned(), Q3_PDF.to_vec());
    let handle = opened.doc_handle.unwrap();
    let render = AiDocumentNative::render_source_page(handle, 0, None, 144);
    assert!(!render.ok);
    assert!(render.png.is_none());
    let crop = AiDocumentNative::render_source_page(
        handle,
        1,
        Some(AiPdfRect {
            x: -1.0,
            y: 0.0,
            width: 10.0,
            height: 10.0,
        }),
        144,
    );
    assert!(!crop.ok);
    assert!(crop.png.is_none());
    AiDocumentNative::release_source(handle);
}

#[test]
#[ignore = "requires a verified PDFium library directory via LANGNEXT_PDFIUM_TEST_LIBRARY_DIR"]
fn pdfium_real_render_crops_only_the_requested_region() {
    let library_dir =
        std::path::PathBuf::from(std::env::var("LANGNEXT_PDFIUM_TEST_LIBRARY_DIR").expect(
            "set LANGNEXT_PDFIUM_TEST_LIBRARY_DIR to an installed PDFium revision directory",
        ));
    let full = langnext_native::ai_document::overlay::render_pdf_bytes_with_library(
        Q3_PDF,
        2,
        None,
        72,
        &library_dir,
    );
    assert!(full.ok, "{:?}", full.error);
    assert_eq!(full.width, 612);
    assert_eq!(full.height, 792);
    assert!(
        full.png
            .as_ref()
            .is_some_and(|png| png.starts_with(b"\x89PNG"))
    );

    let crop = langnext_native::ai_document::overlay::render_pdf_bytes_with_library(
        Q3_PDF,
        1,
        Some(AiPdfRect {
            x: 390.0,
            y: 490.0,
            width: 120.0,
            height: 70.0,
        }),
        72,
        &library_dir,
    );
    assert!(crop.ok, "{:?}", crop.error);
    assert_eq!(crop.width, 120);
    assert_eq!(crop.height, 70);
    let image = image::load_from_memory(crop.png.as_ref().unwrap()).unwrap();
    assert_eq!((image.width(), image.height()), (120, 70));
    let center = image.to_rgba8().get_pixel(60, 35).0;
    assert!(
        center[2] > 200 && center[0] < 80 && center[1] < 80,
        "{center:?}"
    );

    let out_of_range = langnext_native::ai_document::overlay::render_pdf_bytes_with_library(
        Q3_PDF,
        3,
        None,
        72,
        &library_dir,
    );
    assert!(!out_of_range.ok);
    let bad_crop = langnext_native::ai_document::overlay::render_pdf_bytes_with_library(
        Q3_PDF,
        1,
        Some(AiPdfRect {
            x: 600.0,
            y: 780.0,
            width: 40.0,
            height: 40.0,
        }),
        72,
        &library_dir,
    );
    assert!(!bad_crop.ok);
}

fn typst_files() -> Vec<AiTypstFile> {
    vec![
        AiTypstFile {
            path: "main.typ".to_owned(),
            bytes: "#set page(width: 420pt, height: 280pt)\n#set text(font: \"Microsoft YaHei\", size: 16pt)\n= 季度报告\n\nTranslated summary.\n\n#image(\"assets/asset.png\", width: 3cm)\n".as_bytes().to_vec(),
        },
        AiTypstFile {
            path: "assets/asset.png".to_owned(),
            bytes: BLUE_PNG.to_vec(),
        },
    ]
}

#[test]
fn typst_world_compiles_task_sources_and_assets_in_memory() {
    let result = AiDocumentNative::compile_typst("main.typ".to_owned(), typst_files());
    assert!(result.ok, "{:?}", result.error);
    assert!(result.page_count >= 1);
    assert!(result.diagnostics.iter().all(|d| d.severity != "error"));
    let bytes = result.bytes.unwrap();
    let validated = AiDocumentNative::validate_output(AiDocumentFormat::Pdf, bytes.clone());
    assert!(validated.ok, "{:?}", validated.error);
    let reopened = AiDocumentNative::open_source("out.pdf".to_owned(), bytes);
    assert_eq!(reopened.status, AiSourceOpenStatus::Ready);
    AiDocumentNative::release_source(reopened.doc_handle.unwrap());
}

#[test]
fn typst_world_denies_host_reads_and_reports_source_locations() {
    let denied = AiDocumentNative::compile_typst(
        "main.typ".to_owned(),
        vec![AiTypstFile {
            path: "main.typ".to_owned(),
            bytes: b"#read(\"/etc/passwd\")\n#read(\"../outside.typ\")\n".to_vec(),
        }],
    );
    assert!(!denied.ok);
    assert!(denied.bytes.is_none());
    assert!(!denied.diagnostics.is_empty());
    for diagnostic in &denied.diagnostics {
        assert!(!diagnostic.message.contains("/etc/passwd"));
        assert!(!diagnostic.message.contains("outside.typ"));
        assert!(!format!("{diagnostic:?}").contains("C:\\"));
    }

    let syntax = AiDocumentNative::compile_typst(
        "main.typ".to_owned(),
        vec![AiTypstFile {
            path: "main.typ".to_owned(),
            bytes: b"#let a = 1\n#let b = 2\n#let c = )\n".to_vec(),
        }],
    );
    assert!(!syntax.ok);
    assert!(syntax.bytes.is_none());
    let located = syntax
        .diagnostics
        .iter()
        .find(|diagnostic| diagnostic.severity == "error")
        .expect("an error diagnostic");
    assert_eq!(located.path.as_deref(), Some("main.typ"));
    assert_eq!(located.line, 3);
    assert!(located.column >= 1);
    assert!(!located.message.is_empty());

    let traversal = AiDocumentNative::compile_typst(
        "main.typ".to_owned(),
        vec![AiTypstFile {
            path: "../main.typ".to_owned(),
            bytes: b"= Bad".to_vec(),
        }],
    );
    assert!(!traversal.ok);
    assert!(traversal.bytes.is_none());
}

#[test]
fn pdf_assembles_original_overlay_and_typst_pages_in_order() {
    let overlay = AiDocumentNative::pdf_overlay_page(Q3_PDF.to_vec(), overlay_request("replace"));
    assert!(overlay.ok);
    let overlay_bytes = overlay.bytes.unwrap();
    let typst = AiDocumentNative::compile_typst("main.typ".to_owned(), typst_files());
    assert!(typst.ok, "{:?}", typst.error);
    let typst_bytes = typst.bytes.unwrap();

    let assembled = AiDocumentNative::assemble_pdf(
        vec![
            AiPdfAssembleEntry {
                bytes: Q3_PDF.to_vec(),
                page: Some(2),
            },
            AiPdfAssembleEntry {
                bytes: overlay_bytes,
                page: Some(1),
            },
            AiPdfAssembleEntry {
                bytes: typst_bytes,
                page: Some(1),
            },
        ],
        Some(vec![
            "Original Appendix".to_owned(),
            "Overlay".to_owned(),
            "Typst".to_owned(),
        ]),
    );
    assert!(assembled.ok, "{:?}", assembled.error);
    assert_eq!(assembled.page_count, 3);
    let bytes = assembled.bytes.unwrap();
    assert!(AiDocumentNative::validate_output(AiDocumentFormat::Pdf, bytes.clone()).ok);
    let document = lopdf::Document::load_mem(&bytes).unwrap();
    let pages = document.get_pages();
    assert_eq!(pages.len(), 3);
    let first = pages.get(&1).unwrap();
    let second = pages.get(&2).unwrap();
    let third = pages.get(&3).unwrap();
    let first_content = document.get_page_content(*first);
    let second_content = document.get_page_content(*second);
    assert!(String::from_utf8_lossy(&first_content).contains("Appendix"));
    assert!(
        document
            .get_page_fonts(*second)
            .unwrap()
            .contains_key(b"LnxF0".as_slice())
    );
    assert!(
        !document
            .get_page_fonts(*first)
            .unwrap()
            .contains_key(b"LnxF0".as_slice())
    );
    let third_fonts = document.get_page_fonts(*third).unwrap();
    assert!(!third_fonts.is_empty());
    let decoded_second = lopdf::content::Content::decode(&second_content).unwrap();
    assert!(
        decoded_second
            .operations
            .iter()
            .any(|op| op.operator == "f")
    );
    let outline = document.catalog().unwrap().get(b"Outlines");
    assert!(outline.is_ok());
    let outline_ref = match outline.unwrap() {
        lopdf::Object::Reference(id) => *id,
        _ => panic!("outlines reference"),
    };
    let outline_root = document.get_object(outline_ref).unwrap().as_dict().unwrap();
    assert_eq!(outline_root.get(b"Count").unwrap().as_i64().unwrap(), 3);

    assert!(
        !AiDocumentNative::assemble_pdf(
            vec![AiPdfAssembleEntry {
                bytes: Q3_PDF.to_vec(),
                page: Some(9),
            }],
            None,
        )
        .ok
    );
}
