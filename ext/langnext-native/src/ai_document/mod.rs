//! Read-only document sources and workspaces for the AI document job.
//!
//! Handles stay behind the native boundary. Callers receive scoped node IDs,
//! ranges and virtual paths, never host paths.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use nsh_core::prelude::*;

mod fonts;
mod ooxml_patch;
pub mod overlay;
mod source;
mod typst_world;

use source::SourceDocument;

/// Largest source document accepted by the AI document boundary.
pub const AI_DOCUMENT_INPUT_LIMIT_BYTES: usize = 10_000_000;

/// Document formats the AI job can read and write.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AiDocumentFormat {
    Txt,
    Markdown,
    Docx,
    Xlsx,
    Pptx,
    Pdf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AiSourceOpenStatus {
    Ready,
    Unsupported,
    Empty,
    TooLarge,
    Invalid,
}

/// Result of opening one source behind an opaque handle.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiSourceOpenResult {
    pub status: AiSourceOpenStatus,
    pub doc_handle: Option<u64>,
    pub format: Option<AiDocumentFormat>,
}

/// Requested one-based inclusive line range.
#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct AiLineRange {
    pub start: u32,
    pub end: u32,
}

/// One extraction request. Missing fields fall back to a bounded start of the document.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiExtractRequest {
    pub line_range: Option<AiLineRange>,
    /// Zero-based UTF-8 byte offset within the first requested line.
    pub line_offset: Option<u32>,
    pub part: Option<String>,
    pub block_range: Option<AiLineRange>,
    pub sheet_range: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AiExtractStatus {
    Ok,
    Stale,
    InvalidRange,
    Failed,
}

/// One contiguous extract slice with a stable node ID and continuation.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiExtractSlice {
    pub node_id: String,
    pub text: String,
    pub line_start: u32,
    pub line_end: u32,
    pub has_more: bool,
    pub next_line: Option<u32>,
    /// Zero-based UTF-8 byte offset within next_line when it is returned.
    pub next_line_offset: Option<u32>,
    pub part: Option<String>,
    pub kind: Option<String>,
    pub cell: Option<String>,
    pub has_formula: Option<bool>,
    pub shared_string_index: Option<u32>,
    pub font_size: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub page: Option<u32>,
    pub bbox: Option<Vec<f64>>,
    pub color: Option<String>,
    pub image_id: Option<String>,
}

/// Extraction result, or a typed failure with no text.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiExtractResult {
    pub status: AiExtractStatus,
    pub slices: Vec<AiExtractSlice>,
}

/// Validation result for one candidate output file.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiValidateResult {
    pub ok: bool,
    pub byte_length: Option<u64>,
    pub error: Option<String>,
}

/// Request for source inspection.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiInspectRequest {
    pub include_outline: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AiInspectStatus {
    Ok,
    Stale,
}

/// One heading in a Markdown outline.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiOutlineItem {
    pub level: u32,
    pub text: String,
    pub line: u32,
}

/// One source span that must survive translation unchanged.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiProtectedSpan {
    pub kind: String,
    pub text: String,
    pub line: u32,
}

/// Bounded source inspection result.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiInspectResult {
    pub status: AiInspectStatus,
    pub format: Option<AiDocumentFormat>,
    pub line_count: u32,
    pub language_sample: String,
    pub summary: String,
    pub outline: Vec<AiOutlineItem>,
    pub protected_spans: Vec<AiProtectedSpan>,
    pub parts: Vec<AiDocumentPart>,
    pub sheets: Vec<AiSheetInfo>,
    pub slides: Vec<AiSlideInfo>,
    pub pages: Vec<AiPageInfo>,
    pub images: Vec<AiImageInfo>,
    pub media_count: u32,
}

/// One PDF page summary.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiPageInfo {
    pub index: u32,
    pub width: f64,
    pub height: f64,
}

/// One Office package part and its extracted structure counts.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiDocumentPart {
    pub name: String,
    pub kind: String,
    pub node_count: u32,
    pub paragraph_count: u32,
    pub table_count: u32,
}

/// One workbook sheet summary.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiSheetInfo {
    pub id: String,
    pub name: String,
    pub part: String,
    pub dimension: String,
    pub merged_cells: Vec<String>,
    pub column_widths: Vec<String>,
    pub node_count: u32,
}

/// One presentation slide summary.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiSlideInfo {
    pub id: String,
    pub part: String,
    pub notes_part: Option<String>,
    pub node_count: u32,
    pub shape_count: u32,
}

/// One embedded image in the source package.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiImageInfo {
    pub image_id: String,
    pub part: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
}

/// One translated text edit for an Office node.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiTextEdit {
    pub node_id: String,
    pub translated_text: String,
    pub font_scale: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiSheetRename {
    pub sheet_id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiColWidth {
    pub sheet_id: String,
    pub column: String,
    pub width: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiImageReplacement {
    pub image_id: String,
    pub bytes: Vec<u8>,
}

/// Batch edits applied to one immutable Office draft.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiOoxmlEditRequest {
    pub text_edits: Option<Vec<AiTextEdit>>,
    pub sheet_renames: Option<Vec<AiSheetRename>>,
    pub col_widths: Option<Vec<AiColWidth>>,
    pub image_replacements: Option<Vec<AiImageReplacement>>,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiOoxmlEditResult {
    pub ok: bool,
    pub bytes: Option<Vec<u8>>,
    pub applied_count: u32,
    pub skipped_formula_count: u32,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

/// One embedded image extracted from a source document.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiImageExtractResult {
    pub ok: bool,
    pub mime_type: Option<String>,
    pub width: u32,
    pub height: u32,
    pub bytes: Option<Vec<u8>>,
    pub error: Option<String>,
}

/// One PDF crop rectangle in points from the page's bottom-left corner.
#[derive(Debug, Clone, Copy, PartialEq, JsObject)]
pub struct AiPdfRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// One rendered PDF page or crop as PNG bytes.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiPdfRenderResult {
    pub ok: bool,
    pub width: u32,
    pub height: u32,
    pub png: Option<Vec<u8>>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiPdfRedaction {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiPdfPlacement {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub font_size: f64,
    pub color: Option<String>,
    pub min_size: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiPdfImagePlacement {
    pub bytes: Vec<u8>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiPdfOverlayRequest {
    pub page: u32,
    pub mode: String,
    pub redactions: Option<Vec<AiPdfRedaction>>,
    pub placements: Option<Vec<AiPdfPlacement>>,
    pub images: Option<Vec<AiPdfImagePlacement>>,
    pub cover_color: Option<String>,
    pub font_family: Option<String>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiPdfOverlayResult {
    pub ok: bool,
    pub bytes: Option<Vec<u8>>,
    pub page_width: f64,
    pub page_height: f64,
    pub applied_redactions: u32,
    pub placed_texts: u32,
    pub placed_images: u32,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

/// One virtual file supplied to the in-memory Typst compiler.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiTypstFile {
    pub path: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiTypstDiagnostic {
    pub path: Option<String>,
    pub line: u32,
    pub column: u32,
    pub message: String,
    pub severity: String,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiTypstCompileResult {
    pub ok: bool,
    pub bytes: Option<Vec<u8>>,
    pub page_count: u32,
    pub diagnostics: Vec<AiTypstDiagnostic>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

/// One ordered page source for PDF assembly.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiPdfAssembleEntry {
    pub bytes: Vec<u8>,
    pub page: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiPdfAssembleResult {
    pub ok: bool,
    pub bytes: Option<Vec<u8>>,
    pub page_count: u32,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

/// One text measurement request for fitting Office labels.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiTextMeasureItem {
    pub id: String,
    pub text: String,
    pub font_family: Option<String>,
    pub font_size: f64,
    pub width: f64,
    pub height: Option<f64>,
    pub line_height: Option<f64>,
    pub min_size: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiTextMeasureResult {
    pub id: String,
    pub fit: bool,
    pub width: f64,
    pub height: f64,
    pub line_count: u32,
    pub suggested_size: f64,
    pub overflow_ratio: f64,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AiTextMeasureBatchResult {
    pub items: Vec<AiTextMeasureResult>,
}

/// Exported output bytes in the input encoding, or a validation error.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiExportResult {
    pub ok: bool,
    pub bytes: Option<Vec<u8>>,
    pub byte_length: Option<u64>,
    pub error: Option<String>,
}

/// Native AI document source inspection, extraction, editing and output validation.
#[module]
pub struct AiDocumentNative;

static SOURCES: OnceLock<Mutex<HashMap<u64, SourceDocument>>> = OnceLock::new();
static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);

fn sources() -> &'static Mutex<HashMap<u64, SourceDocument>> {
    SOURCES.get_or_init(|| Mutex::new(HashMap::new()))
}

#[module]
impl AiDocumentNative {
    /// Opens one source document read-only behind a handle.
    pub fn open_source(name: String, bytes: Vec<u8>) -> AiSourceOpenResult {
        let document = match source::open(&name, &bytes) {
            Ok(document) => document,
            Err(status) => {
                return AiSourceOpenResult {
                    status,
                    doc_handle: None,
                    format: None,
                };
            }
        };
        let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        let format = document.format;
        sources()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(handle, document);
        AiSourceOpenResult {
            status: AiSourceOpenStatus::Ready,
            doc_handle: Some(handle),
            format: Some(format),
        }
    }

    /// Extracts one bounded slice for the requested range.
    pub fn extract(handle: u64, request: AiExtractRequest) -> AiExtractResult {
        let documents = sources()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(document) = documents.get(&handle) else {
            return AiExtractResult {
                status: AiExtractStatus::Stale,
                slices: Vec::new(),
            };
        };
        document.extract(&request)
    }

    /// Inspects one source: line count, a bounded language sample, summary and outline.
    pub fn inspect(handle: u64, request: AiInspectRequest) -> AiInspectResult {
        let documents = sources()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match documents.get(&handle) {
            Some(document) => document.inspect(&request),
            None => AiInspectResult {
                status: AiInspectStatus::Stale,
                format: None,
                line_count: 0,
                language_sample: String::new(),
                summary: String::new(),
                outline: Vec::new(),
                protected_spans: Vec::new(),
                parts: Vec::new(),
                sheets: Vec::new(),
                slides: Vec::new(),
                pages: Vec::new(),
                images: Vec::new(),
                media_count: 0,
            },
        }
    }

    /// Validates candidate workspace text and exports it in the source encoding and newline style.
    pub fn export_output(handle: u64, format: AiDocumentFormat, bytes: Vec<u8>) -> AiExportResult {
        let documents = sources()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(document) = documents.get(&handle) else {
            return AiExportResult {
                ok: false,
                bytes: None,
                byte_length: None,
                error: Some("The source is no longer available.".to_owned()),
            };
        };
        document.export_output(format, &bytes)
    }

    /// Releases a source handle. Unknown handles are ignored.
    pub fn release_source(handle: u64) {
        sources()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&handle);
    }

    /// Validates one candidate output against the requested format.
    pub fn validate_output(format: AiDocumentFormat, bytes: Vec<u8>) -> AiValidateResult {
        source::validate_output(format, &bytes)
    }

    /// Applies text, layout and image edits to one immutable Office base package.
    pub fn apply_ooxml_edits(
        format: AiDocumentFormat,
        base: Vec<u8>,
        request: AiOoxmlEditRequest,
    ) -> AiOoxmlEditResult {
        ooxml_patch::apply_ooxml_edits(format, &base, &request)
    }

    /// Extracts one embedded source image by its scoped image ID.
    pub fn extract_image(handle: u64, image_id: String) -> AiImageExtractResult {
        let documents = sources()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match documents.get(&handle) {
            Some(document) => document.extract_image(&image_id),
            None => AiImageExtractResult {
                ok: false,
                mime_type: None,
                width: 0,
                height: 0,
                bytes: None,
                error: Some("The source is no longer available.".to_owned()),
            },
        }
    }

    /// Measures text labels against font styles and boxes, suggesting a fitting size.
    pub fn measure_text_batch(items: Vec<AiTextMeasureItem>) -> AiTextMeasureBatchResult {
        fonts::measure_text_batch(&items)
    }

    /// Renders one page or crop of the source PDF with the installed PDFium runtime.
    pub fn render_source_page(
        handle: u64,
        page: u32,
        crop: Option<AiPdfRect>,
        dpi: u32,
    ) -> AiPdfRenderResult {
        let documents = sources()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match documents.get(&handle) {
            Some(document) => document.render_page(page, crop, dpi),
            None => overlay::render_error("The source is no longer available."),
        }
    }

    /// Renders one page or crop of PDF bytes with the installed PDFium runtime.
    pub fn render_pdf_bytes(
        bytes: Vec<u8>,
        page: u32,
        crop: Option<AiPdfRect>,
        dpi: u32,
    ) -> AiPdfRenderResult {
        overlay::render_pdf_bytes(&bytes, page, crop, dpi)
    }

    /// Applies covers, translated text placements and images to one PDF page draft.
    pub fn pdf_overlay_page(base: Vec<u8>, request: AiPdfOverlayRequest) -> AiPdfOverlayResult {
        overlay::overlay_pdf(&base, &request)
    }

    /// Compiles task-relative Typst sources and asset bytes into a PDF entirely in memory.
    pub fn compile_typst(entry_path: String, files: Vec<AiTypstFile>) -> AiTypstCompileResult {
        typst_world::compile_typst(&entry_path, &files)
    }

    /// Assembles ordered source pages and drafts into one PDF with optional outline entries.
    pub fn assemble_pdf(
        entries: Vec<AiPdfAssembleEntry>,
        outline: Option<Vec<String>>,
    ) -> AiPdfAssembleResult {
        overlay::assemble_pdf(&entries, outline.as_deref())
    }
}
