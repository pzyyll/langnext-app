use std::fs;
use std::io::Cursor;

use langnext_native::document_files::{
    DocumentReadStatus, DocumentWriteStatus, read_document_file, read_limited_bytes,
    write_new_document,
};

#[test]
fn reads_a_document_and_stops_when_the_stream_grows_past_the_limit() {
    let dir = tempfile::tempdir().unwrap();
    let pdf = dir.path().join("季度 报告.pdf");
    fs::write(&pdf, b"%PDF-1").unwrap();
    let read = read_document_file(&pdf, 10);
    assert_eq!(read.status, DocumentReadStatus::Read);
    assert_eq!(read.bytes.as_deref(), Some(&b"%PDF-1"[..]));
    assert_eq!(read.name.as_deref(), Some("季度 报告.pdf"));
    assert!(!format!("{read:?}").contains("deepl-secret"));

    let big = dir.path().join("big.pdf");
    fs::write(&big, vec![1, 2, 3, 4, 5]).unwrap();
    let limited = read_document_file(&big, 4);
    assert_eq!(limited.status, DocumentReadStatus::TooLarge);
    assert!(limited.bytes.is_none());

    let mut growing = Cursor::new(vec![9, 9, 9, 9, 9]);
    assert_eq!(
        read_limited_bytes(&mut growing, 4).unwrap_err(),
        DocumentReadStatus::TooLarge
    );

    let empty = dir.path().join("empty.docx");
    fs::write(&empty, b"").unwrap();
    assert_eq!(
        read_document_file(&empty, 10).status,
        DocumentReadStatus::Empty
    );

    let pptx = dir.path().join("slides.pptx");
    fs::write(&pptx, b"PK\x03\x04").unwrap();
    let read_pptx = read_document_file(&pptx, 10);
    assert_eq!(read_pptx.status, DocumentReadStatus::Read);
    assert_eq!(read_pptx.name.as_deref(), Some("slides.pptx"));

    let txt = dir.path().join("notes.txt");
    fs::write(&txt, b"hello").unwrap();
    let read_txt = read_document_file(&txt, 10);
    assert_eq!(read_txt.status, DocumentReadStatus::Read);
    assert_eq!(read_txt.name.as_deref(), Some("notes.txt"));

    let markdown = dir.path().join("notes.md");
    fs::write(&markdown, b"# Title").unwrap();
    let read_markdown = read_document_file(&markdown, 10);
    assert_eq!(read_markdown.status, DocumentReadStatus::Read);
    assert_eq!(read_markdown.bytes.as_deref(), Some(&b"# Title"[..]));
    assert_eq!(read_markdown.name.as_deref(), Some("notes.md"));

    let notes = dir.path().join("secret.doc");
    fs::write(&notes, b"deepl-secret-key").unwrap();
    let rejected = read_document_file(&notes, 100);
    assert_eq!(rejected.status, DocumentReadStatus::Unsupported);
    assert!(rejected.bytes.is_none());
    assert!(!format!("{rejected:?}").contains("deepl-secret-key"));
    assert!(!format!("{rejected:?}").contains(&dir.path().display().to_string()));

    assert_eq!(
        read_document_file(dir.path(), 10).status,
        DocumentReadStatus::Directory
    );
}

#[test]
fn save_writes_exact_bytes_and_leaves_existing_files_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("notes.pdf");
    fs::write(&source, b"original").unwrap();
    let existing = dir.path().join("taken.pdf");
    fs::write(&existing, b"keep").unwrap();

    assert_eq!(
        write_new_document(&existing, b"new"),
        DocumentWriteStatus::Exists
    );
    assert_eq!(fs::read(&existing).unwrap(), b"keep");
    assert_eq!(fs::read(&source).unwrap(), b"original");

    let missing = dir.path().join("missing").join("out.pdf");
    assert_eq!(
        write_new_document(&missing, b"%PDF"),
        DocumentWriteStatus::Failed
    );
    assert!(!missing.exists());
    assert_eq!(fs::read(&source).unwrap(), b"original");
    assert!(!format!("{:?}", DocumentWriteStatus::Failed).contains("original"));

    let saved = dir.path().join("notes.zh.pdf");
    assert_eq!(
        write_new_document(&saved, b"%PDF-new"),
        DocumentWriteStatus::Saved
    );
    assert_eq!(fs::read(&saved).unwrap(), b"%PDF-new");
    assert_eq!(fs::read(&source).unwrap(), b"original");
    assert_eq!(fs::read(&existing).unwrap(), b"keep");
}

#[test]
fn reads_an_xlsx_workbook_from_disk() {
    let dir = tempfile::tempdir().unwrap();
    let workbook = dir.path().join("Budget_2026.xlsx");
    fs::write(&workbook, b"PK\x03\x04workbook").unwrap();
    let read = read_document_file(&workbook, 100);
    assert_eq!(read.status, DocumentReadStatus::Read);
    assert_eq!(read.bytes.as_deref(), Some(&b"PK\x03\x04workbook"[..]));
    assert_eq!(read.name.as_deref(), Some("Budget_2026.xlsx"));

    let upper = dir.path().join("BUDGET_2026.XLSX");
    fs::write(&upper, b"PK\x03\x04upper").unwrap();
    let read_upper = read_document_file(&upper, 100);
    assert_eq!(read_upper.status, DocumentReadStatus::Read);
    assert_eq!(read_upper.name.as_deref(), Some("BUDGET_2026.XLSX"));
}
