//! Account-scoped encrypted sync ledger storage in its own SQLite file.
//!
//! Each row stores only a caller-sealed envelope. The plaintext state (clock, digest,
//! upload intent and pending receipts) lives inside that authenticated ciphertext.

use std::path::{Path, PathBuf};

use nsh_core::prelude::*;
use rusqlite::{OptionalExtension, TransactionBehavior, params};

use crate::database::open_file;

const SYNC_LEDGER_FILE: &str = "configuration-sync.sqlite3";
const MIGRATIONS: &[&str] =
    &["CREATE TABLE sync_ledger (account TEXT PRIMARY KEY, envelope TEXT NOT NULL);"];

fn directory() -> Result<PathBuf, String> {
    if let Some(found) = data_dir() {
        return Ok(found);
    }
    #[cfg(debug_assertions)]
    {
        let fallback = std::env::temp_dir().join("langnext-native-debug-journal");
        std::fs::create_dir_all(&fallback).map_err(|_| "ledger_unavailable".to_owned())?;
        return Ok(fallback);
    }
    #[allow(unreachable_code)]
    Err("ledger_unavailable".to_owned())
}

fn valid_account(account: &str) -> bool {
    !account.trim().is_empty() && account.len() <= 512
}

fn load_at(directory: &Path, account: &str) -> Result<Option<String>, String> {
    if !valid_account(account) {
        return Err("invalid_account".to_owned());
    }
    let db = open_file(directory, SYNC_LEDGER_FILE, MIGRATIONS)
        .map_err(|_| "ledger_unavailable".to_owned())?;
    let envelope: Option<String> = db
        .query_row(
            "SELECT envelope FROM sync_ledger WHERE account = ?1",
            params![account],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "ledger_unavailable".to_owned())?;
    match envelope {
        Some(envelope) if envelope.is_empty() => Err("ledger_invalid".to_owned()),
        other => Ok(other),
    }
}

fn save_at(directory: &Path, account: &str, envelope: &str) -> Result<(), String> {
    if !valid_account(account) {
        return Err("invalid_account".to_owned());
    }
    if envelope.trim().is_empty() {
        return Err("ledger_invalid".to_owned());
    }
    let mut db = open_file(directory, SYNC_LEDGER_FILE, MIGRATIONS)
        .map_err(|_| "ledger_unavailable".to_owned())?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "ledger_unavailable".to_owned())?;
    tx.execute(
        "INSERT INTO sync_ledger (account, envelope) VALUES (?1, ?2)
         ON CONFLICT(account) DO UPDATE SET envelope = excluded.envelope",
        params![account, envelope],
    )
    .map_err(|_| "ledger_unavailable".to_owned())?;
    tx.commit().map_err(|_| "ledger_unavailable".to_owned())?;
    Ok(())
}

fn remove_at(directory: &Path, account: &str) -> Result<bool, String> {
    if !valid_account(account) {
        return Err("invalid_account".to_owned());
    }
    let db = open_file(directory, SYNC_LEDGER_FILE, MIGRATIONS)
        .map_err(|_| "ledger_unavailable".to_owned())?;
    let changed = db
        .execute(
            "DELETE FROM sync_ledger WHERE account = ?1",
            params![account],
        )
        .map_err(|_| "ledger_unavailable".to_owned())?;
    Ok(changed > 0)
}

/// Native account-scoped storage for the caller-sealed configuration sync ledger.
#[module]
pub struct SyncLedgerNative;

#[module]
impl SyncLedgerNative {
    /// Reads the sealed ledger envelope for one verified account, or null when absent.
    pub async fn load_sync_ledger(account: String) -> Result<Option<String>, String> {
        let directory = directory()?;
        blocking(move || load_at(&directory, &account))
            .await
            .map_err(|_| "ledger_unavailable".to_owned())?
    }

    /// Persists the complete sealed ledger envelope for one verified account.
    pub async fn save_sync_ledger(account: String, envelope: String) -> Result<(), String> {
        let directory = directory()?;
        blocking(move || save_at(&directory, &account, &envelope))
            .await
            .map_err(|_| "ledger_unavailable".to_owned())?
    }

    /// Removes only this account's ledger envelope; returns whether one existed.
    pub async fn remove_sync_ledger(account: String) -> Result<bool, String> {
        let directory = directory()?;
        blocking(move || remove_at(&directory, &account))
            .await
            .map_err(|_| "ledger_unavailable".to_owned())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn saves_loads_and_removes_account_scoped_envelopes() {
        let dir = tempdir().unwrap();
        assert!(load_at(dir.path(), "account-a").unwrap().is_none());
        save_at(dir.path(), "account-a", "ciphertext-a").unwrap();
        save_at(dir.path(), "account-b", "ciphertext-b").unwrap();
        assert_eq!(
            load_at(dir.path(), "account-a").unwrap().as_deref(),
            Some("ciphertext-a")
        );
        assert_eq!(
            load_at(dir.path(), "account-b").unwrap().as_deref(),
            Some("ciphertext-b")
        );
        save_at(dir.path(), "account-a", "ciphertext-a2").unwrap();
        assert_eq!(
            load_at(dir.path(), "account-a").unwrap().as_deref(),
            Some("ciphertext-a2")
        );
        assert!(remove_at(dir.path(), "account-a").unwrap());
        assert!(!remove_at(dir.path(), "account-a").unwrap());
        assert!(load_at(dir.path(), "account-a").unwrap().is_none());
        assert_eq!(
            load_at(dir.path(), "account-b").unwrap().as_deref(),
            Some("ciphertext-b")
        );
    }

    #[test]
    fn rejects_empty_accounts_and_empty_envelopes() {
        let dir = tempdir().unwrap();
        assert_eq!(load_at(dir.path(), "  "), Err("invalid_account".to_owned()));
        assert_eq!(
            save_at(dir.path(), "account-a", "   "),
            Err("ledger_invalid".to_owned())
        );
        assert!(load_at(dir.path(), "account-a").unwrap().is_none());
    }
}
