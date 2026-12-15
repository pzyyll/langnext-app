//! Local history of completed Quick Translate actions.

use std::collections::HashSet;

use nsh_core::prelude::*;
use rusqlite::{Connection, TransactionBehavior, params, params_from_iter};

use crate::database;

const RETENTION_COUNT: u32 = 30;
const PREVIEW_LENGTH: usize = 160;
const MAX_SELECTION_BYTES: i64 = 3 * 1024 * 1024;

/// One row in the recent translation menu.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HistorySummary {
    /// Stable identifier of the translation action.
    pub id: String,
    /// A short, single-line preview of the original text.
    pub preview: String,
}

/// One completed result card from a translation action.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HistoryResult {
    /// Position of the result card when translation started.
    pub position: u32,
    /// Name of the preset used for this result.
    pub preset_name: String,
    /// Effective source language ID.
    pub source_language: String,
    /// Effective target language ID.
    pub target_language: String,
    /// Complete translated text.
    pub text: String,
}

/// A saved translation to restore in the quick window.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HistorySnapshot {
    /// Stable identifier of the translation action.
    pub id: String,
    /// Full original text, including spaces and line breaks.
    pub source_text: String,
    /// Completed result cards, in their original order.
    pub results: Vec<HistoryResult>,
}

/// Native operations for saved Quick Translate results.
#[module]
pub struct TranslationHistoryNative;

#[module]
impl TranslationHistoryNative {
    /// Returns the most recent completed actions in newest-first order.
    pub async fn list_recent() -> Result<Vec<HistorySummary>, String> {
        database::run(|db| list_recent(db)).await
    }

    /// Reads an action and its completed results, or null if it is no longer retained.
    pub async fn read(id: String) -> Result<Option<HistorySnapshot>, String> {
        database::run(move |db| read(db, &id)).await
    }

    /// Reads the selected actions in newest-first order within one read transaction.
    pub async fn read_many(ids: Vec<String>) -> Result<Vec<HistorySnapshot>, String> {
        match database::run(move |db| read_many(db, &ids)).await? {
            ReadManyOutcome::Snapshots(snapshots) => Ok(snapshots),
            ReadManyOutcome::Invalid => Err("invalid_selection".to_owned()),
            ReadManyOutcome::Missing => Err("missing_selection".to_owned()),
            ReadManyOutcome::Oversized => Err("oversized_selection".to_owned()),
            ReadManyOutcome::Malformed => Err("malformed_selection".to_owned()),
        }
    }

    /// Saves a successful result. A non-null source starts the action's history entry.
    pub async fn record(
        id: String,
        source_text: Option<String>,
        result: HistoryResult,
    ) -> Result<(), String> {
        database::run(move |db| record(db, &id, source_text.as_deref(), &result)).await
    }
}

fn preview(text: &str) -> String {
    let mut chars = text
        .split_whitespace()
        .enumerate()
        .flat_map(|(index, word)| (index > 0).then_some(' ').into_iter().chain(word.chars()));
    let mut preview: String = chars.by_ref().take(PREVIEW_LENGTH).collect();
    if chars.next().is_some() {
        preview.push('…');
    }
    preview
}

fn record(
    db: &mut Connection,
    id: &str,
    source_text: Option<&str>,
    result: &HistoryResult,
) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    if let Some(text) = source_text {
        tx.execute(
            "INSERT OR IGNORE INTO translation_history (id, source_text, preview) VALUES (?1, ?2, ?3)",
            params![id, text, preview(text)],
        )?;
    }
    tx.execute(
        "INSERT OR IGNORE INTO translation_history_result
             (history_sequence, position, preset_name, source_language, target_language, translated_text)
         SELECT sequence, ?2, ?3, ?4, ?5, ?6 FROM translation_history WHERE id = ?1",
        params![
            id,
            result.position,
            result.preset_name,
            result.source_language,
            result.target_language,
            result.text
        ],
    )?;
    if source_text.is_some() {
        tx.execute(
            "DELETE FROM translation_history WHERE sequence <= (
                 SELECT sequence FROM translation_history ORDER BY sequence DESC LIMIT 1 OFFSET ?1
             )",
            [RETENTION_COUNT],
        )?;
    }
    tx.commit()
}

fn list_recent(db: &Connection) -> rusqlite::Result<Vec<HistorySummary>> {
    let mut query =
        db.prepare("SELECT id, preview FROM translation_history ORDER BY sequence DESC LIMIT ?1")?;
    query
        .query_map([RETENTION_COUNT], |row| {
            Ok(HistorySummary {
                id: row.get(0)?,
                preview: row.get(1)?,
            })
        })?
        .collect()
}

fn read(db: &Connection, id: &str) -> rusqlite::Result<Option<HistorySnapshot>> {
    let mut query = db.prepare(
        "SELECT h.source_text, r.position, r.preset_name, r.source_language,
                r.target_language, r.translated_text
         FROM translation_history AS h JOIN translation_history_result AS r
              ON r.history_sequence = h.sequence
         WHERE h.id = ?1 ORDER BY r.position",
    )?;
    let mut rows = query.query([id])?;
    let Some(first) = rows.next()? else {
        return Ok(None);
    };
    let source_text = first.get(0)?;
    let mut results = vec![read_result(first)?];
    while let Some(row) = rows.next()? {
        results.push(read_result(row)?);
    }
    Ok(Some(HistorySnapshot {
        id: id.to_owned(),
        source_text,
        results,
    }))
}

fn read_result(row: &rusqlite::Row<'_>) -> rusqlite::Result<HistoryResult> {
    Ok(HistoryResult {
        position: row.get(1)?,
        preset_name: row.get(2)?,
        source_language: row.get(3)?,
        target_language: row.get(4)?,
        text: row.get(5)?,
    })
}

#[derive(Debug, PartialEq)]
enum ReadManyOutcome {
    Snapshots(Vec<HistorySnapshot>),
    Invalid,
    Missing,
    Oversized,
    Malformed,
}

fn is_selection_valid(ids: &[String]) -> bool {
    if ids.is_empty() || ids.len() > RETENTION_COUNT as usize {
        return false;
    }
    let mut seen = HashSet::new();
    ids.iter()
        .all(|id| !id.trim().is_empty() && seen.insert(id.as_str()))
}

/// One read transaction: validate the request, check count and byte bounds before selecting
/// any text, then read the selected actions by descending local sequence with results in
/// ascending position order.
fn read_many(db: &mut Connection, ids: &[String]) -> rusqlite::Result<ReadManyOutcome> {
    if !is_selection_valid(ids) {
        return Ok(ReadManyOutcome::Invalid);
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Deferred)?;
    let placeholders = vec!["?"; ids.len()].join(",");

    let found: i64 = tx.query_row(
        &format!("SELECT count(*) FROM translation_history WHERE id IN ({placeholders})"),
        params_from_iter(ids.iter()),
        |row| row.get(0),
    )?;
    if found != ids.len() as i64 {
        return Ok(ReadManyOutcome::Missing);
    }

    let bytes_sql = format!(
        "SELECT
            COALESCE((SELECT SUM(length(CAST(id AS BLOB)) + length(CAST(source_text AS BLOB))
                              + length(CAST(preview AS BLOB)))
                      FROM translation_history WHERE id IN ({placeholders})), 0)
          + COALESCE((SELECT SUM(length(CAST(r.preset_name AS BLOB))
                              + length(CAST(r.source_language AS BLOB))
                              + length(CAST(r.target_language AS BLOB))
                              + length(CAST(r.translated_text AS BLOB)))
                      FROM translation_history_result r
                      JOIN translation_history h ON r.history_sequence = h.sequence
                      WHERE h.id IN ({placeholders})), 0)"
    );
    let byte_params: Vec<&String> = ids.iter().chain(ids.iter()).collect();
    let bytes: i64 = tx.query_row(&bytes_sql, params_from_iter(byte_params.iter()), |row| {
        row.get(0)
    })?;
    if bytes > MAX_SELECTION_BYTES {
        return Ok(ReadManyOutcome::Oversized);
    }

    let mut query = tx.prepare(&format!(
        "SELECT h.sequence, h.id, h.source_text, r.position, r.preset_name,
                r.source_language, r.target_language, r.translated_text
         FROM translation_history AS h
         LEFT JOIN translation_history_result AS r ON r.history_sequence = h.sequence
         WHERE h.id IN ({placeholders})
         ORDER BY h.sequence DESC, r.position ASC"
    ))?;
    let mut rows = query.query(params_from_iter(ids.iter()))?;
    let mut snapshots: Vec<HistorySnapshot> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(1)?;
        let source_text: String = row.get(2)?;
        let position: Option<i64> = row.get(3)?;
        let preset_name: Option<String> = row.get(4)?;
        let source_language: Option<String> = row.get(5)?;
        let target_language: Option<String> = row.get(6)?;
        let translated_text: Option<String> = row.get(7)?;
        let (
            Some(position),
            Some(preset_name),
            Some(source_language),
            Some(target_language),
            Some(translated_text),
        ) = (
            position,
            preset_name,
            source_language,
            target_language,
            translated_text,
        )
        else {
            return Ok(ReadManyOutcome::Malformed);
        };
        let Ok(position) = u32::try_from(position) else {
            return Ok(ReadManyOutcome::Malformed);
        };
        let result = HistoryResult {
            position,
            preset_name,
            source_language,
            target_language,
            text: translated_text,
        };
        if let Some(last) = snapshots.last_mut()
            && last.id == id
        {
            if let Some(previous) = last.results.last()
                && position <= previous.position
            {
                return Ok(ReadManyOutcome::Malformed);
            }
            last.results.push(result);
            continue;
        }
        if !seen.insert(id.clone()) {
            return Ok(ReadManyOutcome::Malformed);
        }
        snapshots.push(HistorySnapshot {
            id,
            source_text,
            results: vec![result],
        });
    }
    drop(rows);
    drop(query);
    if snapshots.len() != ids.len() {
        return Ok(ReadManyOutcome::Missing);
    }
    tx.commit()?;
    Ok(ReadManyOutcome::Snapshots(snapshots))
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
                "langnext-history-{}-{}-{ordinal}",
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

    fn result(position: u32, text: &str) -> HistoryResult {
        HistoryResult {
            position,
            preset_name: "Test preset".into(),
            source_language: "en".into(),
            target_language: "zh".into(),
            text: text.into(),
        }
    }

    #[test]
    fn reopens_complete_snapshots_in_original_card_order() {
        let dir = TestDir::new();
        let input = "  Original\n原文  ";
        let first = result(0, "第一条\n译文");
        let second = result(1, "第二条");
        {
            let mut db = database::open_at(&dir.0).unwrap();
            record(&mut db, "older", Some(input), &second).unwrap();
            record(&mut db, "newer", Some("Newer"), &first).unwrap();
            record(&mut db, "older", None, &first).unwrap();
        }
        let db = database::open_at(&dir.0).unwrap();
        let entries = list_recent(&db).unwrap();
        assert_eq!(entries[0].id, "newer");
        assert_eq!(entries[1].preview, "Original 原文");
        let restored = read(&db, "older").unwrap().unwrap();
        assert_eq!(restored.source_text, input);
        assert_eq!(restored.results, vec![first, second]);
    }

    #[test]
    fn prunes_entire_actions_and_does_not_revive_them_on_late_result() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        for n in 0..=RETENTION_COUNT {
            record(&mut db, &n.to_string(), Some("Input"), &result(0, "Output")).unwrap();
        }
        record(&mut db, "0", None, &result(1, "Late")).unwrap();
        let entries = list_recent(&db).unwrap();
        assert_eq!(entries.len(), RETENTION_COUNT as usize);
        assert_eq!(entries.first().unwrap().id, RETENTION_COUNT.to_string());
        assert_eq!(entries.last().unwrap().id, "1");
        assert!(read(&db, "0").unwrap().is_none());
        let count: u32 = db
            .query_row(
                "SELECT count(*) FROM translation_history_result",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, RETENTION_COUNT);
    }

    #[test]
    fn bounds_only_the_preview_at_a_unicode_boundary() {
        let text = "译".repeat(PREVIEW_LENGTH + 10);
        assert_eq!(preview(&text), format!("{}…", "译".repeat(PREVIEW_LENGTH)));
    }

    fn read_many_ids(db: &mut Connection, ids: &[&str]) -> ReadManyOutcome {
        let ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
        read_many(db, &ids).unwrap()
    }

    fn table_counts(db: &Connection) -> (i64, i64, i64) {
        let history = db
            .query_row("SELECT count(*) FROM translation_history", [], |row| {
                row.get(0)
            })
            .unwrap();
        let results = db
            .query_row(
                "SELECT count(*) FROM translation_history_result",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let documents = db
            .query_row(
                "SELECT count(*) FROM document_translation_history",
                [],
                |row| row.get(0),
            )
            .unwrap();
        (history, results, documents)
    }

    #[test]
    fn read_many_returns_selected_actions_newest_first_with_ascending_results() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        record(
            &mut db,
            "older",
            Some("  original\ntext  "),
            &result(3, "third"),
        )
        .unwrap();
        record(&mut db, "older", None, &result(0, "first")).unwrap();
        record(&mut db, "newer", Some("same source"), &result(0, "only")).unwrap();
        record(
            &mut db,
            "unselected",
            Some("same source"),
            &result(0, "other"),
        )
        .unwrap();

        let outcome = read_many_ids(&mut db, &["older", "newer"]);
        let ReadManyOutcome::Snapshots(snapshots) = outcome else {
            panic!("expected snapshots");
        };
        assert_eq!(
            snapshots
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            vec!["newer", "older"]
        );
        assert_eq!(snapshots[1].source_text, "  original\ntext  ");
        assert_eq!(
            snapshots[1]
                .results
                .iter()
                .map(|item| item.position)
                .collect::<Vec<_>>(),
            vec![0, 3]
        );
        assert_eq!(snapshots[1].results[0].text, "first");
        assert_eq!(snapshots[1].results[1].text, "third");
    }

    #[test]
    fn read_many_rejects_invalid_selections_missing_rows_and_malformed_history() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        record(&mut db, "existing", Some("source"), &result(0, "text")).unwrap();

        assert_eq!(read_many_ids(&mut db, &[]), ReadManyOutcome::Invalid);
        assert_eq!(
            read_many_ids(&mut db, &["existing", "existing"]),
            ReadManyOutcome::Invalid
        );
        assert_eq!(
            read_many_ids(&mut db, &[" ", "missing"]),
            ReadManyOutcome::Invalid
        );
        let too_many: Vec<String> = (0..=RETENTION_COUNT).map(|n| format!("id-{n}")).collect();
        assert_eq!(
            read_many(&mut db, &too_many).unwrap(),
            ReadManyOutcome::Invalid
        );
        assert_eq!(
            read_many_ids(&mut db, &["existing", "missing"]),
            ReadManyOutcome::Missing
        );
        assert_eq!(
            read_many_ids(&mut db, &["missing"]),
            ReadManyOutcome::Missing
        );

        db.execute(
            "INSERT INTO translation_history (id, source_text, preview) VALUES ('empty', 'source', 'source')",
            [],
        )
        .unwrap();
        assert_eq!(
            read_many_ids(&mut db, &["empty"]),
            ReadManyOutcome::Malformed
        );
        db.execute("DELETE FROM translation_history WHERE id = 'empty'", [])
            .unwrap();

        record(&mut db, "negative", Some("source"), &result(0, "text")).unwrap();
        db.execute(
            "UPDATE translation_history_result SET position = -1
             WHERE history_sequence = (SELECT sequence FROM translation_history WHERE id = 'negative')",
            [],
        )
        .unwrap();
        assert_eq!(
            read_many_ids(&mut db, &["negative"]),
            ReadManyOutcome::Malformed
        );
    }

    #[test]
    fn failed_reads_leave_all_history_tables_unchanged_and_a_late_card_cannot_revive_a_pruned_action()
     {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        record(&mut db, "kept", Some("source"), &result(0, "kept text")).unwrap();
        db.execute(
            "INSERT INTO document_translation_history
             (id, file_name, saved_path, source_language, target_language, billed_characters, file_bytes, translated_at)
             VALUES ('doc-1', 'a.txt', 'C:/x/a.txt', 'en', 'zh', NULL, 10, '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
        let before = table_counts(&db);
        assert_eq!(
            read_many_ids(&mut db, &["kept", "missing"]),
            ReadManyOutcome::Missing
        );
        assert_eq!(
            read_many_ids(&mut db, &["kept", "kept"]),
            ReadManyOutcome::Invalid
        );
        let too_many: Vec<String> = (0..=RETENTION_COUNT)
            .map(|n| format!("missing-{n}"))
            .collect();
        assert_eq!(
            read_many(&mut db, &too_many).unwrap(),
            ReadManyOutcome::Invalid
        );
        assert_eq!(table_counts(&db), before);

        let huge = "x".repeat(MAX_SELECTION_BYTES as usize + 1);
        record(&mut db, "huge", Some(&huge), &result(0, "small")).unwrap();
        let after_huge = table_counts(&db);
        assert_eq!(
            read_many_ids(&mut db, &["huge"]),
            ReadManyOutcome::Oversized
        );
        assert_eq!(table_counts(&db), after_huge);

        for n in 0..RETENTION_COUNT {
            record(
                &mut db,
                &format!("prune-{n}"),
                Some("source"),
                &result(0, "out"),
            )
            .unwrap();
        }
        let retained = table_counts(&db);
        assert_eq!(read_many_ids(&mut db, &["kept"]), ReadManyOutcome::Missing);
        record(&mut db, "kept", None, &result(1, "late")).unwrap();
        assert_eq!(read_many_ids(&mut db, &["kept"]), ReadManyOutcome::Missing);
        assert_eq!(table_counts(&db), retained);
    }
}
