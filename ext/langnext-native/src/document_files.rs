//! Bounded local read and save for PDF, DOCX, PPTX, TXT, and Markdown documents.
//!
//! Errors stay as status codes. Paths and document bytes never enter a log line.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use nsh_core::prelude::*;

/// Largest document the native reader will return.
pub const DOCUMENT_INPUT_LIMIT_BYTES: u64 = 10_000_000;

const READ_CHUNK: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum DocumentReadStatus {
    Read,
    Empty,
    TooLarge,
    Unsupported,
    Directory,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct DocumentReadResult {
    pub status: DocumentReadStatus,
    pub bytes: Option<Vec<u8>>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum DocumentWriteStatus {
    Saved,
    Exists,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct DocumentWriteResult {
    pub status: DocumentWriteStatus,
}

/// Native local document reading, save dialog selection, and document writing.
#[module]
pub struct DocumentFilesNative;

#[module]
impl DocumentFilesNative {
    /// Reads one local document up to `limit` bytes, or a status when it cannot.
    pub fn read_document(path: String, limit: u64) -> DocumentReadResult {
        read_document_file(Path::new(&path), limit)
    }

    /// Shows the platform save dialog. `None` means the user cancelled.
    pub async fn choose_save_path(suggested_name: String) -> Option<String> {
        choose_save_path_dialog(&suggested_name)
            .await
            .map(|path| path.to_string_lossy().into_owned())
    }

    /// Writes the path returned by the save dialog. The dialog has already confirmed replacing an existing file.
    pub fn write_document(path: String, bytes: Vec<u8>) -> DocumentWriteResult {
        DocumentWriteResult {
            status: write_replacing_document(Path::new(&path), &bytes),
        }
    }

    /// Extracts a bounded text sample for client-side language detection, or `None` if unreadable.
    pub fn extract_sample(name: String, bytes: Vec<u8>) -> Option<String> {
        crate::document_sample::extract_document_sample(&name, &bytes)
    }
}

fn failed_read() -> DocumentReadResult {
    DocumentReadResult {
        status: DocumentReadStatus::Failed,
        bytes: None,
        name: None,
    }
}

fn named(status: DocumentReadStatus, name: String) -> DocumentReadResult {
    DocumentReadResult {
        status,
        bytes: None,
        name: Some(name),
    }
}

fn document_extension(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".pdf")
        || lower.ends_with(".docx")
        || lower.ends_with(".xlsx")
        || lower.ends_with(".pptx")
        || lower.ends_with(".txt")
        || lower.ends_with(".md")
}

/// Reads at most `limit` bytes. A longer stream is refused and its bytes are dropped.
pub fn read_limited_bytes(
    reader: &mut impl Read,
    limit: u64,
) -> Result<Vec<u8>, DocumentReadStatus> {
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; READ_CHUNK];
    loop {
        let read = match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => count,
            Err(_) => {
                log::warn!("Could not read the document.");
                return Err(DocumentReadStatus::Failed);
            }
        };
        if buffer.len() as u64 + read as u64 > limit {
            return Err(DocumentReadStatus::TooLarge);
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    if buffer.is_empty() {
        Err(DocumentReadStatus::Empty)
    } else {
        Ok(buffer)
    }
}

/// Reads one PDF, DOCX, PPTX, TXT, or Markdown file. The result names the file, never its folder.
pub fn read_document_file(path: &Path, limit: u64) -> DocumentReadResult {
    if path.as_os_str().is_empty() {
        return failed_read();
    }
    let Some(name) = path
        .file_name()
        .and_then(|value| value.to_str())
        .map(str::to_owned)
    else {
        return failed_read();
    };
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(_) => {
            log::warn!("Could not read the document.");
            return failed_read();
        }
    };
    if meta.is_dir() {
        return named(DocumentReadStatus::Directory, name);
    }
    if !document_extension(&name) || !meta.is_file() {
        return named(DocumentReadStatus::Unsupported, name);
    }
    if meta.len() == 0 {
        return named(DocumentReadStatus::Empty, name);
    }
    if meta.len() > limit {
        return named(DocumentReadStatus::TooLarge, name);
    }
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(_) => {
            log::warn!("Could not read the document.");
            return failed_read();
        }
    };
    match read_limited_bytes(&mut file, limit) {
        Ok(bytes) => DocumentReadResult {
            status: DocumentReadStatus::Read,
            bytes: Some(bytes),
            name: Some(name),
        },
        Err(status) => named(status, name),
    }
}

struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn publish_complete(temp: &Path, destination: &Path) -> Result<(), DocumentWriteStatus> {
    if destination.exists() {
        return Err(DocumentWriteStatus::Exists);
    }
    #[cfg(windows)]
    {
        fs::rename(temp, destination).map_err(|_| {
            if destination.exists() {
                DocumentWriteStatus::Exists
            } else {
                log::warn!("Could not save the document.");
                DocumentWriteStatus::Failed
            }
        })
    }
    #[cfg(not(windows))]
    {
        fs::hard_link(temp, destination).map_err(|_| {
            if destination.exists() {
                DocumentWriteStatus::Exists
            } else {
                log::warn!("Could not save the document.");
                DocumentWriteStatus::Failed
            }
        })?;
        Ok(())
    }
}

/// Writes `bytes` only when `path` does not exist. A failure leaves that path absent or unchanged.
pub fn write_new_document(path: &Path, bytes: &[u8]) -> DocumentWriteStatus {
    if path.as_os_str().is_empty() || path.exists() {
        return if path.as_os_str().is_empty() {
            DocumentWriteStatus::Failed
        } else {
            DocumentWriteStatus::Exists
        };
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.is_dir() {
        log::warn!("Could not save the document.");
        return DocumentWriteStatus::Failed;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = TempFile(parent.join(format!(".{}.{nanos}.partial", std::process::id())));
    let written = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp.0)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if written.is_err() {
        log::warn!("Could not save the document.");
        return DocumentWriteStatus::Failed;
    }
    match publish_complete(&temp.0, path) {
        Ok(()) => DocumentWriteStatus::Saved,
        Err(status) => status,
    }
}

/// Atomically writes bytes to a dialog-selected destination, replacing an existing regular file.
/// A partial or failed write leaves the previous destination unchanged.
pub fn write_replacing_document(path: &Path, bytes: &[u8]) -> DocumentWriteStatus {
    if path.as_os_str().is_empty() || path.is_dir() {
        log::warn!("Could not save the document.");
        return DocumentWriteStatus::Failed;
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.is_dir() {
        log::warn!("Could not save the document.");
        return DocumentWriteStatus::Failed;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = TempFile(parent.join(format!(".{}.{nanos}.partial", std::process::id())));
    let written = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp.0)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if written.is_err() {
        log::warn!("Could not save the document.");
        return DocumentWriteStatus::Failed;
    }
    if fs::rename(&temp.0, path).is_err() {
        log::warn!("Could not save the document.");
        return DocumentWriteStatus::Failed;
    }
    DocumentWriteStatus::Saved
}

#[cfg(any(windows, target_os = "macos"))]
fn save_dialog_filter(suggested_name: &str) -> (&'static str, &'static [&'static str]) {
    let lower = suggested_name.to_ascii_lowercase();
    if lower.ends_with(".docx") {
        ("DOCX", &["docx"])
    } else if lower.ends_with(".xlsx") {
        ("XLSX", &["xlsx"])
    } else if lower.ends_with(".pptx") {
        ("PPTX", &["pptx"])
    } else if lower.ends_with(".txt") {
        ("TXT", &["txt"])
    } else if lower.ends_with(".md") {
        ("Markdown", &["md"])
    } else if lower.ends_with(".png") {
        ("PNG", &["png"])
    } else if lower.ends_with(".webp") {
        ("WebP", &["webp"])
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        ("JPEG", &["jpg", "jpeg"])
    } else {
        ("PDF", &["pdf"])
    }
}

#[cfg(any(windows, target_os = "macos"))]
async fn choose_save_path_dialog(suggested_name: &str) -> Option<PathBuf> {
    let dialog = rfd::AsyncFileDialog::new().set_file_name(suggested_name);
    let (name, extensions) = save_dialog_filter(suggested_name);
    dialog
        .add_filter(name, extensions)
        .save_file()
        .await
        .map(|handle| handle.path().to_path_buf())
}

#[cfg(not(any(windows, target_os = "macos")))]
async fn choose_save_path_dialog(_suggested_name: &str) -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_write_replaces_the_confirmed_existing_file_and_leaves_no_partial() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("invoice.zh.pdf");
        fs::write(&path, b"previous").expect("previous destination");
        let result = DocumentFilesNative::write_document(
            path.to_string_lossy().into_owned(),
            b"fresh translation".to_vec(),
        );
        assert_eq!(result.status, DocumentWriteStatus::Saved);
        assert_eq!(
            fs::read(&path).expect("replaced file"),
            b"fresh translation"
        );
        assert_eq!(
            fs::read_dir(directory.path())
                .expect("clean directory")
                .count(),
            1
        );
        assert_eq!(
            write_new_document(&path, b"must not replace"),
            DocumentWriteStatus::Exists
        );
        assert_eq!(
            fs::read(&path).expect("preserved file"),
            b"fresh translation"
        );

        let fresh = directory.path().join("new.zh.pdf");
        assert_eq!(
            DocumentFilesNative::write_document(
                fresh.to_string_lossy().into_owned(),
                b"new translation".to_vec(),
            )
            .status,
            DocumentWriteStatus::Saved
        );
        assert_eq!(fs::read(&fresh).expect("new file"), b"new translation");
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn save_dialog_filter_offers_xlsx_workbooks() {
        assert_eq!(
            save_dialog_filter("Budget_2026.zh.xlsx"),
            ("XLSX", &["xlsx"][..])
        );
        assert_eq!(
            save_dialog_filter("BUDGET.zh.XLSX"),
            ("XLSX", &["xlsx"][..])
        );
        assert_eq!(
            save_dialog_filter("letter.zh.docx"),
            ("DOCX", &["docx"][..])
        );
        assert_eq!(save_dialog_filter("report.zh.pdf"), ("PDF", &["pdf"][..]));
    }
}
