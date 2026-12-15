//! Local history of completed Quick Translate actions.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

use nsh_core::prelude::*;
use rusqlite::{Connection, TransactionBehavior, params, params_from_iter};
use sha2::{Digest, Sha256};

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

/// A read-only comparison against the current ordered local history. `digest` privately binds
/// this exact ordered baseline, the exact incoming selection and its consequences.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HistoryMergePreview {
    pub digest: String,
    pub added_ids: Vec<String>,
    pub identical_ids: Vec<String>,
    pub conflict_ids: Vec<String>,
    pub displaced: Vec<HistorySummary>,
    pub local_count: u32,
    pub retention: u32,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HistoryMergeResult {
    pub digest: String,
    pub added_count: u32,
    pub identical_count: u32,
    pub conflict_count: u32,
    pub displaced_count: u32,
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

    /// Compares the validated incoming selection with the ordered local history in one read
    /// transaction. It never writes and returns the digest required for approval.
    pub async fn preview_history_merge(
        actions: Vec<HistorySnapshot>,
    ) -> Result<HistoryMergePreview, String> {
        if !valid_merge_input(&actions) {
            return Err("invalid_selection".to_owned());
        }
        database::run(move |db| {
            let local = read_all_snapshots(db)?;
            Ok(plan_history_merge(&local, &actions).preview)
        })
        .await
    }

    /// Re-reads the ordered baseline inside an immediate transaction, rejects a stale or
    /// unconsented preview before any write, then inserts the new actions as one newest-first
    /// group and verifies the final ordered snapshots before committing.
    pub async fn apply_history_merge(
        actions: Vec<HistorySnapshot>,
        digest: String,
        accept_conflicts: bool,
        accept_displacement: bool,
    ) -> Result<HistoryMergeResult, String> {
        if !valid_merge_input(&actions) {
            return Err("invalid_selection".to_owned());
        }
        match database::run(move |db| {
            apply_history_merge_in(db, &actions, &digest, accept_conflicts, accept_displacement)
        })
        .await?
        {
            MergeApplyInternal::Applied(result) => Ok(result),
            MergeApplyInternal::Stale => Err("stale_preview".to_owned()),
            MergeApplyInternal::ConflictConsentRequired => {
                Err("conflict_consent_required".to_owned())
            }
            MergeApplyInternal::DisplacementConsentRequired => {
                Err("displacement_consent_required".to_owned())
            }
            MergeApplyInternal::VerificationFailed => Err("merge_verification_failed".to_owned()),
        }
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

#[derive(Debug)]
struct HistoryMergePlan {
    preview: HistoryMergePreview,
    added: Vec<HistorySnapshot>,
}

#[derive(Debug)]
enum MergeApplyInternal {
    Applied(HistoryMergeResult),
    Stale,
    ConflictConsentRequired,
    DisplacementConsentRequired,
    VerificationFailed,
}

fn valid_merge_input(actions: &[HistorySnapshot]) -> bool {
    if actions.is_empty() || actions.len() > RETENTION_COUNT as usize {
        return false;
    }
    let mut ids = HashSet::new();
    for action in actions {
        if action.id.trim().is_empty()
            || !ids.insert(action.id.as_str())
            || action.results.is_empty()
        {
            return false;
        }
        let mut previous_position: Option<u32> = None;
        for result in &action.results {
            if result.source_language.trim().is_empty() || result.target_language.trim().is_empty()
            {
                return false;
            }
            if let Some(previous) = previous_position
                && result.position <= previous
            {
                return false;
            }
            previous_position = Some(result.position);
        }
    }
    true
}

fn hash_part(hasher: &mut Sha256, text: &str) {
    hasher.update((text.len() as u64).to_be_bytes());
    hasher.update(text.as_bytes());
}

fn hash_snapshot(hasher: &mut Sha256, snapshot: &HistorySnapshot) {
    hash_part(hasher, &snapshot.id);
    hash_part(hasher, &snapshot.source_text);
    hasher.update((snapshot.results.len() as u64).to_be_bytes());
    for result in &snapshot.results {
        hasher.update(result.position.to_be_bytes());
        hash_part(hasher, &result.preset_name);
        hash_part(hasher, &result.source_language);
        hash_part(hasher, &result.target_language);
        hash_part(hasher, &result.text);
    }
}

/// Private binding over the ordered baseline and exact incoming selection. Equality of the
/// digest therefore implies equality of every field and of the ordered consequences.
fn merge_digest(local: &[HistorySnapshot], incoming: &[HistorySnapshot]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"langnext.quickHistory.merge:1");
    hasher.update((local.len() as u64).to_be_bytes());
    for snapshot in local {
        hash_snapshot(&mut hasher, snapshot);
    }
    hasher.update((incoming.len() as u64).to_be_bytes());
    for snapshot in incoming {
        hash_snapshot(&mut hasher, snapshot);
    }
    let mut digest = String::with_capacity(64);
    for byte in hasher.finalize() {
        let _ = write!(&mut digest, "{byte:02x}");
    }
    digest
}

fn read_all_snapshots(db: &Connection) -> rusqlite::Result<Vec<HistorySnapshot>> {
    let mut query = db.prepare("SELECT id FROM translation_history ORDER BY sequence DESC")?;
    let ids: Vec<String> = query
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    drop(query);
    let mut snapshots = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(snapshot) = read(db, &id)? {
            snapshots.push(snapshot);
        }
    }
    Ok(snapshots)
}

fn plan_history_merge(local: &[HistorySnapshot], incoming: &[HistorySnapshot]) -> HistoryMergePlan {
    let local_by_id: HashMap<&str, &HistorySnapshot> = local
        .iter()
        .map(|snapshot| (snapshot.id.as_str(), snapshot))
        .collect();
    let mut added = Vec::new();
    let mut identical_ids = Vec::new();
    let mut conflict_ids = Vec::new();
    for action in incoming {
        match local_by_id.get(action.id.as_str()) {
            None => added.push(action.clone()),
            Some(existing) if *existing == action => identical_ids.push(action.id.clone()),
            Some(_) => conflict_ids.push(action.id.clone()),
        }
    }
    let overflow = (local.len() + added.len()).saturating_sub(RETENTION_COUNT as usize);
    let displaced: Vec<HistorySummary> = local
        .iter()
        .rev()
        .take(overflow)
        .map(|snapshot| HistorySummary {
            id: snapshot.id.clone(),
            preview: preview(&snapshot.source_text),
        })
        .collect();
    let preview = HistoryMergePreview {
        digest: merge_digest(local, incoming),
        added_ids: added.iter().map(|snapshot| snapshot.id.clone()).collect(),
        identical_ids,
        conflict_ids,
        displaced,
        local_count: local.len() as u32,
        retention: RETENTION_COUNT,
    };
    HistoryMergePlan { preview, added }
}

fn apply_history_merge_in(
    db: &mut Connection,
    incoming: &[HistorySnapshot],
    expected_digest: &str,
    accept_conflicts: bool,
    accept_displacement: bool,
) -> rusqlite::Result<MergeApplyInternal> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let local = read_all_snapshots(&tx)?;
    let plan = plan_history_merge(&local, incoming);
    if plan.preview.digest != expected_digest {
        return Ok(MergeApplyInternal::Stale);
    }
    if !plan.preview.conflict_ids.is_empty() && !accept_conflicts {
        return Ok(MergeApplyInternal::ConflictConsentRequired);
    }
    if !plan.preview.displaced.is_empty() && !accept_displacement {
        return Ok(MergeApplyInternal::DisplacementConsentRequired);
    }

    let displaced_ids: HashSet<&str> = plan
        .preview
        .displaced
        .iter()
        .map(|summary| summary.id.as_str())
        .collect();
    let mut expected: Vec<HistorySnapshot> = plan.added.clone();
    expected.extend(
        local
            .iter()
            .filter(|snapshot| !displaced_ids.contains(snapshot.id.as_str()))
            .cloned(),
    );

    // Remove only the confirmed oldest entries; cascading foreign keys remove their cards.
    for summary in &plan.preview.displaced {
        tx.execute(
            "DELETE FROM translation_history WHERE id = ?1",
            params![summary.id],
        )?;
    }
    // Insert oldest incoming first so the highest local sequence is the first incoming action.
    for action in plan.added.iter().rev() {
        tx.execute(
            "INSERT INTO translation_history (id, source_text, preview) VALUES (?1, ?2, ?3)",
            params![action.id, action.source_text, preview(&action.source_text)],
        )?;
        let sequence = tx.last_insert_rowid();
        for result in &action.results {
            tx.execute(
                "INSERT INTO translation_history_result
                     (history_sequence, position, preset_name, source_language, target_language, translated_text)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    sequence,
                    result.position,
                    result.preset_name,
                    result.source_language,
                    result.target_language,
                    result.text
                ],
            )?;
        }
    }
    let after = read_all_snapshots(&tx)?;
    if after != expected {
        return Ok(MergeApplyInternal::VerificationFailed);
    }
    tx.commit()?;
    Ok(MergeApplyInternal::Applied(HistoryMergeResult {
        digest: plan.preview.digest,
        added_count: plan.added.len() as u32,
        identical_count: plan.preview.identical_ids.len() as u32,
        conflict_count: plan.preview.conflict_ids.len() as u32,
        displaced_count: plan.preview.displaced.len() as u32,
    }))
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

    fn merge_snapshot(id: &str, text: &str) -> HistorySnapshot {
        HistorySnapshot {
            id: id.into(),
            source_text: format!("source {text}"),
            results: vec![result(0, text)],
        }
    }

    fn ids_of(snapshots: &[HistorySnapshot]) -> Vec<&str> {
        snapshots
            .iter()
            .map(|snapshot| snapshot.id.as_str())
            .collect()
    }

    #[test]
    fn merge_preview_is_stale_after_late_card_and_fresh_approval_inserts_new_group_first() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        record(&mut db, "older", Some("Older"), &result(0, "old")).unwrap();
        record(&mut db, "newer", Some("Newer"), &result(0, "new")).unwrap();
        let local = read_all_snapshots(&db).unwrap();
        assert_eq!(ids_of(&local), vec!["newer", "older"]);
        let incoming = vec![
            merge_snapshot("added-newest", "newest"),
            merge_snapshot("added-older", "older"),
            local[0].clone(),
        ];
        let preview = plan_history_merge(&local, &incoming).preview;
        assert_eq!(preview.added_ids, vec!["added-newest", "added-older"]);
        assert_eq!(preview.identical_ids, vec!["newer"]);
        assert!(preview.conflict_ids.is_empty());
        assert_eq!(preview.local_count, 2);
        assert_eq!(preview.retention, RETENTION_COUNT);
        assert!(preview.displaced.is_empty());
        assert_eq!(preview.digest.len(), 64);

        let before_late = table_counts(&db);
        record(&mut db, "newer", None, &result(1, "late card")).unwrap();
        let after_late = table_counts(&db);
        assert!(matches!(
            apply_history_merge_in(&mut db, &incoming, &preview.digest, false, false).unwrap(),
            MergeApplyInternal::Stale
        ));
        assert_eq!(table_counts(&db), after_late);
        assert!(read(&db, "added-newest").unwrap().is_none());
        assert!(before_late != after_late);

        let fresh = plan_history_merge(&read_all_snapshots(&db).unwrap(), &incoming).preview;
        assert_ne!(fresh.digest, preview.digest);
        assert_eq!(fresh.conflict_ids, vec!["newer"]);
        let applied =
            apply_history_merge_in(&mut db, &incoming, &fresh.digest, true, false).unwrap();
        match applied {
            MergeApplyInternal::Applied(result) => {
                assert_eq!(result.added_count, 2);
                assert_eq!(result.identical_count, 0);
                assert_eq!(result.conflict_count, 1);
            }
            other => panic!("expected applied, got {other:?}"),
        }
        let after = read_all_snapshots(&db).unwrap();
        assert_eq!(
            ids_of(&after),
            vec!["added-newest", "added-older", "newer", "older"]
        );
        assert_eq!(after[2].results.len(), 2);
        assert_eq!(after[2].results[1].text, "late card");

        // All-identical selection: every action is recognised, nothing is written.
        let duplicate = plan_history_merge(&after, &after).preview;
        assert!(duplicate.added_ids.is_empty());
        assert_eq!(duplicate.identical_ids.len(), 4);
        let before_duplicate = table_counts(&db);
        match apply_history_merge_in(&mut db, &after, &duplicate.digest, false, false).unwrap() {
            MergeApplyInternal::Applied(result) => assert_eq!(result.added_count, 0),
            other => panic!("expected applied, got {other:?}"),
        }
        assert_eq!(table_counts(&db), before_duplicate);
    }

    #[test]
    fn full_history_requires_conflict_and_displacement_consent_and_keeps_conflicts() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        for n in 0..RETENTION_COUNT {
            record(
                &mut db,
                &format!("a{n}"),
                Some("source"),
                &result(0, &format!("text {n}")),
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO document_translation_history
             (id, file_name, saved_path, source_language, target_language, billed_characters, file_bytes, translated_at)
             VALUES ('doc-unchanged', 'a.txt', 'C:/x/a.txt', 'en', 'zh', NULL, 10, '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
        let local = read_all_snapshots(&db).unwrap();
        assert_eq!(local.len(), RETENTION_COUNT as usize);
        assert_eq!(local[0].id, "a29");
        assert_eq!(local[29].id, "a0");
        let mut conflicting = local[0].clone();
        conflicting.results[0].text = "incoming changed text".into();
        let new_action = merge_snapshot("n-new", "new text");
        let incoming = vec![new_action.clone(), conflicting];
        let preview = plan_history_merge(&local, &incoming).preview;
        assert_eq!(preview.added_ids, vec!["n-new"]);
        assert_eq!(preview.conflict_ids, vec!["a29"]);
        assert_eq!(preview.displaced.len(), 1);
        assert_eq!(preview.displaced[0].id, "a0");
        assert_eq!(preview.local_count, RETENTION_COUNT);
        let before = table_counts(&db);
        assert!(matches!(
            apply_history_merge_in(&mut db, &incoming, &preview.digest, false, false).unwrap(),
            MergeApplyInternal::ConflictConsentRequired
        ));
        assert_eq!(table_counts(&db), before);
        assert!(matches!(
            apply_history_merge_in(&mut db, &incoming, &preview.digest, true, false).unwrap(),
            MergeApplyInternal::DisplacementConsentRequired
        ));
        assert_eq!(table_counts(&db), before);
        match apply_history_merge_in(&mut db, &incoming, &preview.digest, true, true).unwrap() {
            MergeApplyInternal::Applied(result) => {
                assert_eq!(result.added_count, 1);
                assert_eq!(result.conflict_count, 1);
                assert_eq!(result.displaced_count, 1);
                assert_eq!(result.digest, preview.digest);
            }
            other => panic!("expected applied, got {other:?}"),
        }
        let after = read_all_snapshots(&db).unwrap();
        let after_ids = ids_of(&after);
        assert_eq!(after_ids.len(), RETENTION_COUNT as usize);
        assert_eq!(after_ids[0], "n-new");
        assert_eq!(after_ids[1], "a29");
        assert_eq!(after_ids.last().copied(), Some("a1"));
        assert_eq!(after[1], local[0]);
        assert_eq!(after[0], new_action);
        let documents: i64 = db
            .query_row(
                "SELECT count(*) FROM document_translation_history WHERE id = 'doc-unchanged'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(documents, 1);
    }

    #[test]
    fn merge_failure_after_inserting_a_parent_rolls_back_the_whole_merge() {
        let dir = TestDir::new();
        let mut db = database::open_at(&dir.0).unwrap();
        record(&mut db, "a", Some("A"), &result(0, "a text")).unwrap();
        record(&mut db, "b", Some("B"), &result(0, "b text")).unwrap();
        let before = read_all_snapshots(&db).unwrap();
        let incoming = vec![merge_snapshot("new-one", "new card")];
        let preview = plan_history_merge(&before, &incoming).preview;
        db.execute_batch(
            "CREATE TRIGGER refuse_merge_result BEFORE INSERT ON translation_history_result
             BEGIN SELECT RAISE(ABORT, 'injected merge failure'); END;",
        )
        .unwrap();
        let counts_before = table_counts(&db);
        let failed = apply_history_merge_in(&mut db, &incoming, &preview.digest, false, false);
        assert!(failed.is_err());
        assert_eq!(table_counts(&db), counts_before);
        assert_eq!(read_all_snapshots(&db).unwrap(), before);
        assert!(read(&db, "new-one").unwrap().is_none());
        db.execute_batch("DROP TRIGGER refuse_merge_result;")
            .unwrap();

        // The rolled-back transaction left the same baseline and digest valid for a retry.
        match apply_history_merge_in(&mut db, &incoming, &preview.digest, false, false).unwrap() {
            MergeApplyInternal::Applied(result) => assert_eq!(result.added_count, 1),
            other => panic!("expected applied, got {other:?}"),
        }
        assert_eq!(
            ids_of(&read_all_snapshots(&db).unwrap()),
            vec!["new-one", "b", "a"]
        );
    }
}
