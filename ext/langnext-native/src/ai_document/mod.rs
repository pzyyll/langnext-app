//! Read-only document sources and workspaces for the AI document job.
//!
//! Handles stay behind the native boundary. Callers receive scoped node IDs,
//! ranges and virtual paths, never host paths.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use nsh_core::prelude::*;

mod source;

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
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AiExtractStatus {
    Ok,
    Stale,
    InvalidRange,
    Failed,
}

/// One contiguous extract slice with a stable node ID and continuation.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiExtractSlice {
    pub node_id: String,
    pub text: String,
    pub line_start: u32,
    pub line_end: u32,
    pub has_more: bool,
    pub next_line: Option<u32>,
}

/// Extraction result, or a typed failure with no text.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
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
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct AiInspectResult {
    pub status: AiInspectStatus,
    pub format: Option<AiDocumentFormat>,
    pub line_count: u32,
    pub language_sample: String,
    pub summary: String,
    pub outline: Vec<AiOutlineItem>,
    pub protected_spans: Vec<AiProtectedSpan>,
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
}
