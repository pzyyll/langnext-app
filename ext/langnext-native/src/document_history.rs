//! SQLite history of saved local document translations.

use nsh_core::prelude::*;
use rusqlite::{Connection, params};

use crate::database;

const RETENTION_COUNT: u32 = 20;

/// One saved local document translation.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DocumentHistoryEntry {
    /// Stable identifier of the saved translation.
    pub id: String,
    /// File name shown in the recent list.
    pub file_name: String,
    /// Absolute path the translated file was saved to.
    pub saved_path: String,
    /// Effective source language ID, or `auto` when it was not resolved.
    pub source_language: String,
    /// Effective target language ID.
    pub target_language: String,
    /// Characters billed by the provider, or null when unknown.
    pub billed_characters: Option<i64>,
    /// Size of the translated file in bytes.
    pub file_bytes: i64,
    /// ISO-8601 timestamp of the successful save.
    pub translated_at: String,
}

/// Native operations for the recent local document translation list.
#[module]
pub struct DocumentHistoryNative;

#[module]
impl DocumentHistoryNative {
    /// Returns the most recent saves in newest-first order.
    pub async fn list_recent() -> Result<Vec<DocumentHistoryEntry>, String> {
        database::run(list_recent_rows).await
    }

    /// Saves one successful translation, replacing an entry with the same id.
    pub async fn record(entry: DocumentHistoryEntry) -> Result<(), String> {
        database::run(move |db| record(db, &entry)).await
    }

    /// Removes one history entry.
    pub async fn remove(id: String) -> Result<(), String> {
        database::run(move |db| remove(db, &id)).await
    }

    /// Clears the whole history list.
    pub async fn clear() -> Result<(), String> {
        database::run(clear).await
    }
}

fn list_recent_rows(db: &mut Connection) -> rusqlite::Result<Vec<DocumentHistoryEntry>> {
    let mut query = db.prepare(
        "SELECT id, file_name, saved_path, source_language, target_language,
                billed_characters, file_bytes, translated_at
         FROM document_translation_history ORDER BY sequence DESC LIMIT ?1",
    )?;
    query
        .query_map([RETENTION_COUNT], |row| {
            Ok(DocumentHistoryEntry {
                id: row.get(0)?,
                file_name: row.get(1)?,
                saved_path: row.get(2)?,
                source_language: row.get(3)?,
                target_language: row.get(4)?,
                billed_characters: row.get(5)?,
                file_bytes: row.get(6)?,
                translated_at: row.get(7)?,
            })
        })?
        .collect()
}

fn record(db: &mut Connection, entry: &DocumentHistoryEntry) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO document_translation_history
             (id, file_name, saved_path, source_language, target_language,
              billed_characters, file_bytes, translated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            entry.id,
            entry.file_name,
            entry.saved_path,
            entry.source_language,
            entry.target_language,
            entry.billed_characters,
            entry.file_bytes,
            entry.translated_at,
        ],
    )?;
    tx.execute(
        "DELETE FROM document_translation_history WHERE sequence <= (
             SELECT sequence FROM document_translation_history
             ORDER BY sequence DESC LIMIT 1 OFFSET ?1
         )",
        [RETENTION_COUNT],
    )?;
    tx.commit()
}

fn remove(db: &mut Connection, id: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM document_translation_history WHERE id = ?1",
        [id],
    )?;
    Ok(())
}

fn clear(db: &mut Connection) -> rusqlite::Result<()> {
    db.execute("DELETE FROM document_translation_history", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let ordinal = NEXT.fetch_add(1, Ordering::Relaxed);
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
            Self(std::env::temp_dir().join(format!(
                "langnext-document-history-{}-{}-{ordinal}",
                std::process::id(),
                stamp.as_nanos()
            )))
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn entry(id: &str, billed: Option<i64>) -> DocumentHistoryEntry {
        DocumentHistoryEntry {
            id: id.to_owned(),
            file_name: format!("{id}.md"),
            saved_path: format!("C:\\Out\\{id}.zh.md"),
            source_language: "en".into(),
            target_language: "zh".into(),
            billed_characters: billed,
            file_bytes: 42,
            translated_at: "2026-12-10T10:00:00.000Z".into(),
        }
    }

    #[test]
    fn keeps_newest_entries_and_replaces_a_repeated_id() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        for index in 0..RETENTION_COUNT + 2 {
            record(&mut db, &entry(&index.to_string(), None)).unwrap();
        }
        let rows = list_recent_rows(&mut db).unwrap();
        assert_eq!(rows.len(), RETENTION_COUNT as usize);
        assert_eq!(rows.first().unwrap().id, (RETENTION_COUNT + 1).to_string());
        assert_eq!(rows.last().unwrap().id, "2");

        let mut repeated = entry("2", Some(12));
        repeated.file_name = "renamed.md".into();
        record(&mut db, &repeated).unwrap();
        let rows = list_recent_rows(&mut db).unwrap();
        assert_eq!(rows.first().unwrap().id, "2");
        assert_eq!(rows.first().unwrap().file_name, "renamed.md");
        assert_eq!(rows.first().unwrap().billed_characters, Some(12));
    }

    #[test]
    fn removes_and_clears_entries() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        record(&mut db, &entry("one", None)).unwrap();
        record(&mut db, &entry("two", Some(5))).unwrap();
        remove(&mut db, "one").unwrap();
        let rows = list_recent_rows(&mut db).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "two");
        clear(&mut db).unwrap();
        assert!(list_recent_rows(&mut db).unwrap().is_empty());
    }
}
