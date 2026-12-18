use langnext_native::ai_document::{
    AiDocumentFormat, AiDocumentNative, AiExtractRequest, AiExtractStatus, AiInspectRequest,
    AiLineRange, AiOoxmlEditRequest, AiSourceOpenStatus, AiTextEdit, AiTextMeasureItem,
};

#[test]
fn txt_extract_returns_a_bounded_line_slice_with_a_stable_node_id() {
    let opened = AiDocumentNative::open_source("sun.txt".to_owned(), b"Sun\nMoon\n".to_vec());
    assert_eq!(opened.status, AiSourceOpenStatus::Ready);
    assert_eq!(opened.format, Some(AiDocumentFormat::Txt));
    let handle = opened.doc_handle.expect("docHandle");

    let request = AiExtractRequest {
        line_range: Some(AiLineRange { start: 1, end: 1 }),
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
            part: None,
            block_range: None,
            sheet_range: None,
        },
    );
    assert_eq!(result.status, AiExtractStatus::Stale);
    assert!(result.slices.is_empty());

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

    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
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
