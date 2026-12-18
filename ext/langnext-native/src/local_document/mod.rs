//! In-memory local document preparation, translation placement, and release.
//!
//! Handles own source bytes and mappings only for the lifetime of one document
//! operation. Nothing is extracted to disk or written by this module.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use nsh_core::prelude::*;

mod docx;
mod markdown;
pub(crate) mod txt;

pub use docx::{LOCAL_DOCUMENT_MAX_DOCX_ENTRIES, LOCAL_DOCUMENT_MAX_DOCX_UNCOMPRESSED_BYTES};

/// Largest local document accepted by the prepare boundary.
pub const LOCAL_DOCUMENT_INPUT_LIMIT_BYTES: usize = 10_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LocalDocumentPrepareStatus {
    Ready,
    Empty,
    Unsupported,
    #[prop(rename = "too-large")]
    TooLarge,
    Invalid,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LocalDocumentRenderStatus {
    Ready,
    Stale,
    Invalid,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LocalDocumentLocationKind {
    Paragraph,
    Cell,
    Page,
    Entry,
}

/// A local source location. Byte offsets stay behind the handle.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalDocumentLocation {
    pub kind: LocalDocumentLocationKind,
    pub index: Option<u32>,
}

/// One ordered prose segment sent through the text translation path.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalDocumentSegment {
    pub id: String,
    pub text: String,
    pub location: Option<LocalDocumentLocation>,
}

/// One final translation value. IDs must match the prepared segments exactly.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalDocumentTranslation {
    pub id: String,
    pub text: String,
}

impl LocalDocumentTranslation {
    /// Creates one translation value for a prepared segment ID.
    pub fn new(id: String, text: String) -> Self {
        Self { id, text }
    }
}

/// Prepared segments and an in-memory handle, or a typed failure.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalDocumentPrepareResult {
    pub status: LocalDocumentPrepareStatus,
    pub handle: Option<u64>,
    pub segments: Option<Vec<LocalDocumentSegment>>,
    pub location: Option<LocalDocumentLocation>,
}

/// Rendered document bytes, or a typed failure with no partial output.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalDocumentRenderResult {
    pub status: LocalDocumentRenderStatus,
    pub bytes: Option<Vec<u8>>,
    pub location: Option<LocalDocumentLocation>,
}

/// Native local document preparation, rendering, and handle release.
#[module]
pub struct LocalDocumentNative;

#[derive(Debug)]
pub(crate) struct PrepareError {
    pub status: LocalDocumentPrepareStatus,
    pub location: Option<LocalDocumentLocation>,
}

impl PrepareError {
    pub(crate) fn new(status: LocalDocumentPrepareStatus) -> Self {
        Self {
            status,
            location: None,
        }
    }

    pub(crate) fn at(status: LocalDocumentPrepareStatus, location: LocalDocumentLocation) -> Self {
        Self {
            status,
            location: Some(location),
        }
    }
}

#[derive(Debug)]
pub(crate) struct RenderError {
    pub status: LocalDocumentRenderStatus,
    pub location: Option<LocalDocumentLocation>,
}

impl RenderError {
    pub(crate) fn new(status: LocalDocumentRenderStatus) -> Self {
        Self {
            status,
            location: None,
        }
    }

    pub(crate) fn at(status: LocalDocumentRenderStatus, location: LocalDocumentLocation) -> Self {
        Self {
            status,
            location: Some(location),
        }
    }
}

enum PreparedDocument {
    Txt(txt::TxtDocument),
    Markdown(markdown::MarkdownDocument),
    Docx(docx::DocxDocument),
}

impl PreparedDocument {
    fn segments(&self) -> &[LocalDocumentSegment] {
        match self {
            Self::Txt(document) => &document.segments,
            Self::Markdown(document) => &document.segments,
            Self::Docx(document) => &document.segments,
        }
    }

    fn render(&self, translations: &[String]) -> Result<Vec<u8>, RenderError> {
        match self {
            Self::Txt(document) => document.render(translations),
            Self::Markdown(document) => document.render(translations),
            Self::Docx(document) => document.render(translations),
        }
    }
}

static HANDLES: OnceLock<Mutex<HashMap<u64, PreparedDocument>>> = OnceLock::new();
static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);

fn handles() -> &'static Mutex<HashMap<u64, PreparedDocument>> {
    HANDLES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn next_handle() -> u64 {
    NEXT_HANDLE.fetch_add(1, Ordering::Relaxed)
}

fn prepare_result(
    status: LocalDocumentPrepareStatus,
    handle: Option<u64>,
    segments: Option<Vec<LocalDocumentSegment>>,
    location: Option<LocalDocumentLocation>,
) -> LocalDocumentPrepareResult {
    LocalDocumentPrepareResult {
        status,
        handle,
        segments,
        location,
    }
}

fn render_result(
    status: LocalDocumentRenderStatus,
    bytes: Option<Vec<u8>>,
    location: Option<LocalDocumentLocation>,
) -> LocalDocumentRenderResult {
    LocalDocumentRenderResult {
        status,
        bytes,
        location,
    }
}

pub(crate) fn segment_id(index: usize) -> String {
    format!("s{}", index + 1)
}

fn validate_translations(
    segments: &[LocalDocumentSegment],
    translations: &[LocalDocumentTranslation],
) -> Result<Vec<String>, RenderError> {
    if translations.len() != segments.len() {
        return Err(RenderError::new(LocalDocumentRenderStatus::Invalid));
    }

    let mut values = HashMap::with_capacity(translations.len());
    for translation in translations {
        if values
            .insert(translation.id.as_str(), translation.text.as_str())
            .is_some()
        {
            return Err(RenderError::new(LocalDocumentRenderStatus::Invalid));
        }
    }

    let mut ordered = Vec::with_capacity(segments.len());
    for segment in segments {
        let Some(value) = values.get(segment.id.as_str()) else {
            return Err(RenderError::at(
                LocalDocumentRenderStatus::Invalid,
                segment.location.clone().unwrap_or(LocalDocumentLocation {
                    kind: LocalDocumentLocationKind::Paragraph,
                    index: None,
                }),
            ));
        };
        ordered.push((*value).to_owned());
    }
    if values.len() != segments.len() {
        return Err(RenderError::new(LocalDocumentRenderStatus::Invalid));
    }
    Ok(ordered)
}

#[module]
impl LocalDocumentNative {
    /// Prepares ordered prose segments and retains the source behind a handle.
    pub fn prepare(name: String, bytes: Vec<u8>) -> LocalDocumentPrepareResult {
        if bytes.len() > LOCAL_DOCUMENT_INPUT_LIMIT_BYTES {
            return prepare_result(LocalDocumentPrepareStatus::TooLarge, None, None, None);
        }
        if bytes.is_empty() {
            return prepare_result(LocalDocumentPrepareStatus::Empty, None, None, None);
        }

        let lower = name.to_ascii_lowercase();
        let prepared = if lower.ends_with(".txt") {
            txt::prepare(&bytes).map(PreparedDocument::Txt)
        } else if lower.ends_with(".md") {
            markdown::prepare(&bytes).map(PreparedDocument::Markdown)
        } else if lower.ends_with(".docx") {
            docx::prepare(&bytes).map(PreparedDocument::Docx)
        } else {
            return prepare_result(LocalDocumentPrepareStatus::Unsupported, None, None, None);
        };

        let document = match prepared {
            Ok(document) => document,
            Err(error) => {
                return prepare_result(error.status, None, None, error.location);
            }
        };
        if document.segments().is_empty() {
            return prepare_result(LocalDocumentPrepareStatus::Empty, None, None, None);
        }

        let handle = next_handle();
        let segments = document.segments().to_vec();
        handles()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(handle, document);
        prepare_result(
            LocalDocumentPrepareStatus::Ready,
            Some(handle),
            Some(segments),
            None,
        )
    }

    /// Places one final translation per segment and returns complete document bytes.
    pub fn render(
        handle: u64,
        translations: Vec<LocalDocumentTranslation>,
    ) -> LocalDocumentRenderResult {
        let documents = handles()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(document) = documents.get(&handle) else {
            return render_result(LocalDocumentRenderStatus::Stale, None, None);
        };
        let ordered = match validate_translations(document.segments(), &translations) {
            Ok(ordered) => ordered,
            Err(error) => {
                return render_result(error.status, None, error.location);
            }
        };
        match document.render(&ordered) {
            Ok(bytes) => render_result(LocalDocumentRenderStatus::Ready, Some(bytes), None),
            Err(error) => render_result(error.status, None, error.location),
        }
    }

    /// Frees a prepared source and its mappings. Unknown handles are ignored.
    pub fn release(handle: u64) {
        handles()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&handle);
    }
}
