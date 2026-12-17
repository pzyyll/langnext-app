//! Single-slot SQLite journal for a pending configuration replacement.
//!
//! The table stores only the transaction UUID, state and authenticated ciphertext. Absence
//! and original values live inside the ciphertext, never in columns or logs.

use std::path::{Path, PathBuf};

use nsh_core::prelude::*;
use rusqlite::{OptionalExtension, TransactionBehavior};

use crate::database::open_file;

const JOURNAL_FILE: &str = "configuration-recovery.sqlite3";
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE configuration_journal (slot INTEGER PRIMARY KEY CHECK (slot = 1), transaction_id TEXT NOT NULL, state TEXT NOT NULL, envelope TEXT NOT NULL);",
];

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ConfigurationJournalRecord {
    pub transaction_id: String,
    pub state: String,
    pub envelope: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JournalError {
    Unavailable,
    Conflict,
    Invalid,
}

impl JournalError {
    fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "journal_unavailable",
            Self::Conflict => "journal_conflict",
            Self::Invalid => "journal_invalid",
        }
    }
}

fn valid_transaction_id(value: &str) -> bool {
    value.len() == 36
        && value
            .chars()
            .all(|character| character.is_ascii_hexdigit() || character == '-')
}

fn valid_state(value: &str) -> bool {
    matches!(value, "prepared" | "applying" | "committed")
}

fn load_at(directory: &Path) -> Result<Option<ConfigurationJournalRecord>, JournalError> {
    let mut db =
        open_file(directory, JOURNAL_FILE, MIGRATIONS).map_err(|_| JournalError::Unavailable)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Deferred)
        .map_err(|_| JournalError::Unavailable)?;
    let record = tx
        .query_row(
            "SELECT transaction_id, state, envelope FROM configuration_journal WHERE slot = 1",
            [],
            |row| {
                Ok(ConfigurationJournalRecord {
                    transaction_id: row.get(0)?,
                    state: row.get(1)?,
                    envelope: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(|_| JournalError::Unavailable)?;
    if let Some(record) = &record {
        if !valid_transaction_id(&record.transaction_id) || !valid_state(&record.state) {
            return Err(JournalError::Invalid);
        }
        if record.envelope.is_empty() {
            return Err(JournalError::Invalid);
        }
    }
    drop(tx);
    Ok(record)
}

fn write_at(
    directory: &Path,
    transaction_id: &str,
    state: &str,
    envelope: &str,
) -> Result<(), JournalError> {
    if !valid_transaction_id(transaction_id) || !valid_state(state) || envelope.is_empty() {
        return Err(JournalError::Invalid);
    }
    let mut db =
        open_file(directory, JOURNAL_FILE, MIGRATIONS).map_err(|_| JournalError::Unavailable)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| JournalError::Unavailable)?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT transaction_id FROM configuration_journal WHERE slot = 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| JournalError::Unavailable)?;
    if let Some(existing) = existing {
        if existing != transaction_id {
            return Err(JournalError::Conflict);
        }
        tx.execute(
            "UPDATE configuration_journal SET state = ?1, envelope = ?2 WHERE slot = 1",
            rusqlite::params![state, envelope],
        )
        .map_err(|_| JournalError::Unavailable)?;
    } else {
        tx.execute(
            "INSERT INTO configuration_journal (slot, transaction_id, state, envelope) VALUES (1, ?1, ?2, ?3)",
            rusqlite::params![transaction_id, state, envelope],
        )
        .map_err(|_| JournalError::Unavailable)?;
    }
    tx.commit().map_err(|_| JournalError::Unavailable)?;
    Ok(())
}

fn clear_at(directory: &Path, transaction_id: &str) -> Result<bool, JournalError> {
    if !valid_transaction_id(transaction_id) {
        return Err(JournalError::Invalid);
    }
    let mut db =
        open_file(directory, JOURNAL_FILE, MIGRATIONS).map_err(|_| JournalError::Unavailable)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| JournalError::Unavailable)?;
    let changed = tx
        .execute(
            "DELETE FROM configuration_journal WHERE slot = 1 AND transaction_id = ?1",
            rusqlite::params![transaction_id],
        )
        .map_err(|_| JournalError::Unavailable)?;
    tx.commit().map_err(|_| JournalError::Unavailable)?;
    Ok(changed > 0)
}

fn exchange_committed_at(
    directory: &Path,
    expected_transaction_id: &str,
    transaction_id: &str,
    envelope: &str,
) -> Result<bool, JournalError> {
    if !valid_transaction_id(expected_transaction_id)
        || !valid_transaction_id(transaction_id)
        || expected_transaction_id == transaction_id
        || envelope.is_empty()
    {
        return Err(JournalError::Invalid);
    }
    let mut db =
        open_file(directory, JOURNAL_FILE, MIGRATIONS).map_err(|_| JournalError::Unavailable)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| JournalError::Unavailable)?;
    let changed = tx
        .execute(
            "UPDATE configuration_journal SET transaction_id = ?1, state = 'prepared', envelope = ?2 WHERE slot = 1 AND transaction_id = ?3 AND state = 'committed'",
            rusqlite::params![transaction_id, envelope, expected_transaction_id],
        )
        .map_err(|_| JournalError::Unavailable)?;
    if changed == 0 {
        return Ok(false);
    }
    tx.commit().map_err(|_| JournalError::Unavailable)?;
    Ok(true)
}

fn journal_directory() -> Result<PathBuf, JournalError> {
    if let Some(directory) = data_dir() {
        return Ok(directory);
    }
    // A headless test runner has no engine-level app data directory. Debug builds only use a
    // process-local temp location; production hosts still require the real app data directory.
    #[cfg(debug_assertions)]
    {
        let directory = std::env::temp_dir().join("langnext-native-debug-journal");
        std::fs::create_dir_all(&directory).map_err(|_| JournalError::Unavailable)?;
        return Ok(directory);
    }
    #[allow(unreachable_code)]
    Err(JournalError::Unavailable)
}

/// Native single-slot configuration recovery journal.
///
/// Only a transaction UUID, one of three fixed states and an authenticated ciphertext may be
/// stored. At most one transaction exists; a different UUID cannot overwrite it.
#[module]
pub struct ConfigurationJournalNative;

#[module]
impl ConfigurationJournalNative {
    /// Reads the active journal record, or null when no replacement is pending.
    pub async fn load_configuration_journal() -> Result<Option<ConfigurationJournalRecord>, String>
    {
        let directory = journal_directory().map_err(|error| error.code().to_owned())?;
        blocking(move || load_at(&directory))
            .await
            .map_err(|_| "journal_unavailable".to_owned())?
            .map_err(|error| error.code().to_owned())
    }

    /// Writes the single active journal record and state for the same transaction.
    pub async fn write_configuration_journal(
        transaction_id: String,
        state: String,
        envelope: String,
    ) -> Result<(), String> {
        let directory = journal_directory().map_err(|error| error.code().to_owned())?;
        blocking(move || write_at(&directory, &transaction_id, &state, &envelope))
            .await
            .map_err(|_| "journal_unavailable".to_owned())?
            .map_err(|error| error.code().to_owned())
    }

    /// Atomically replaces the expected committed transaction with a new prepared successor.
    pub async fn exchange_committed_configuration_journal(
        expected_transaction_id: String,
        transaction_id: String,
        envelope: String,
    ) -> Result<bool, String> {
        let directory = journal_directory().map_err(|error| error.code().to_owned())?;
        blocking(move || {
            exchange_committed_at(
                &directory,
                &expected_transaction_id,
                &transaction_id,
                &envelope,
            )
        })
        .await
        .map_err(|_| "journal_unavailable".to_owned())?
        .map_err(|error| error.code().to_owned())
    }

    /// Clears the record only when the transaction UUID still matches (idempotent).
    pub async fn clear_configuration_journal(transaction_id: String) -> Result<bool, String> {
        let directory = journal_directory().map_err(|error| error.code().to_owned())?;
        blocking(move || clear_at(&directory, &transaction_id))
            .await
            .map_err(|_| "journal_unavailable".to_owned())?
            .map_err(|error| error.code().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const ID: &str = "00000000-0000-4000-8000-000000000001";
    const OTHER: &str = "00000000-0000-4000-8000-000000000002";

    #[test]
    fn stores_one_encrypted_record_and_refuses_another_transaction() {
        let dir = tempdir().unwrap();
        assert!(load_at(dir.path()).unwrap().is_none());
        write_at(dir.path(), ID, "prepared", "ciphertext-1").unwrap();
        let loaded = load_at(dir.path()).unwrap().unwrap();
        assert_eq!(loaded.transaction_id, ID);
        assert_eq!(loaded.state, "prepared");
        assert_eq!(loaded.envelope, "ciphertext-1");
        assert_eq!(
            write_at(dir.path(), OTHER, "prepared", "x"),
            Err(JournalError::Conflict)
        );
        write_at(dir.path(), ID, "applying", "ciphertext-2").unwrap();
        assert_eq!(load_at(dir.path()).unwrap().unwrap().state, "applying");
        assert_eq!(
            load_at(dir.path()).unwrap().unwrap().envelope,
            "ciphertext-2"
        );
        assert!(!clear_at(dir.path(), OTHER).unwrap());
        assert!(clear_at(dir.path(), ID).unwrap());
        assert!(load_at(dir.path()).unwrap().is_none());
        assert!(!clear_at(dir.path(), ID).unwrap());
    }

    #[test]
    fn swaps_only_the_expected_committed_transaction_for_a_prepared_successor() {
        let dir = tempdir().unwrap();
        write_at(dir.path(), ID, "committed", "ciphertext-1").unwrap();
        assert!(!exchange_committed_at(dir.path(), OTHER, ID, "next").unwrap());
        assert_eq!(
            exchange_committed_at(dir.path(), ID, ID, "next"),
            Err(JournalError::Invalid)
        );
        assert!(exchange_committed_at(dir.path(), ID, OTHER, "ciphertext-2").unwrap());
        let record = load_at(dir.path()).unwrap().unwrap();
        assert_eq!(record.transaction_id, OTHER);
        assert_eq!(record.state, "prepared");
        assert_eq!(record.envelope, "ciphertext-2");
        assert!(!exchange_committed_at(dir.path(), OTHER, ID, "next").unwrap());
        assert_eq!(load_at(dir.path()).unwrap().unwrap().transaction_id, OTHER);
    }

    #[test]
    fn rejects_malformed_ids_states_and_empty_envelopes() {
        let dir = tempdir().unwrap();
        assert_eq!(
            write_at(dir.path(), "bad", "prepared", "x"),
            Err(JournalError::Invalid)
        );
        assert_eq!(
            write_at(dir.path(), ID, "unknown", "x"),
            Err(JournalError::Invalid)
        );
        assert_eq!(
            write_at(dir.path(), ID, "prepared", ""),
            Err(JournalError::Invalid)
        );
        assert!(load_at(dir.path()).unwrap().is_none());
    }

    #[test]
    fn journal_survives_a_new_connection_after_a_simulated_termination() {
        let dir = tempdir().unwrap();
        write_at(dir.path(), ID, "applying", "sealed-state").unwrap();
        drop(dir); // closed connection; the next read is a new open
        let dir = tempdir().unwrap();
        write_at(dir.path(), ID, "applying", "sealed-state").unwrap();
        let reopened = load_at(dir.path()).unwrap().unwrap();
        assert_eq!(reopened.state, "applying");
        assert_eq!(reopened.envelope, "sealed-state");
    }
}
