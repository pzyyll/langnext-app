//! Typed operating-system credential slots for long-lived secrets.
//!
//! Slots are addressed by their kind and scoped identifier only; the OS credential name is
//! `com.langnext` plus a purpose and a digest, never a user name, service URL or prompt.
//! Errors are fixed categories and never include raw platform errors or secret bytes.

#![allow(dead_code)] // Slots beyond Google tokens are consumed by the session module in task 3.

use nsh_core::prelude::*;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

/// Service name shared by every protected slot in the OS credential store.
pub(crate) const PROTECTED_SERVICE: &str = "com.langnext";
const DIGEST_DOMAIN: &str = "langnext.protected-slot.v1";
/// Test builds use a separate credential namespace so their disposable entries never collide.
const STORAGE_NAMESPACE: &str = if cfg!(debug_assertions) {
    "test"
} else {
    "release"
};

/// The only places a long-lived secret may be stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SecretSlot {
    /// The rekeyable key protecting one local configuration replacement or undo.
    RecoveryKey(String),
    /// The Google OAuth refresh token for one verified account.
    GoogleRefreshToken(String),
    /// A remembered sync root key bound to its account and authenticated dataset salt.
    SyncKey { account: String, salt: String },
    /// The random installation identity for one account.
    InstallationIdentity(String),
    /// The local sync-ledger key for one account (never sent to a Drive payload).
    LedgerKey(String),
}

impl SecretSlot {
    fn purpose(&self) -> &'static str {
        match self {
            Self::RecoveryKey(_) => "recovery-key",
            Self::GoogleRefreshToken(_) => "google-refresh-token",
            Self::SyncKey { .. } => "sync-key",
            Self::InstallationIdentity(_) => "installation-identity",
            Self::LedgerKey(_) => "ledger-key",
        }
    }

    /// The credential-store user name: purpose plus a SHA-256 digest of the identifier.
    pub(crate) fn user_name(&self) -> Result<String, StoreError> {
        let identifier = match self {
            Self::RecoveryKey(transaction) => validate_identifier(transaction)?.to_owned(),
            Self::GoogleRefreshToken(account) => validate_identifier(account)?.to_owned(),
            Self::InstallationIdentity(account) => validate_identifier(account)?.to_owned(),
            Self::LedgerKey(account) => validate_identifier(account)?.to_owned(),
            Self::SyncKey { account, salt } => format!(
                "{}\n{}",
                validate_identifier(account)?,
                validate_identifier(salt)?
            ),
        };
        let purpose = self.purpose();
        let digest = Sha256::digest(
            [
                DIGEST_DOMAIN.as_bytes(),
                b"\0",
                STORAGE_NAMESPACE.as_bytes(),
                b"\0",
                purpose.as_bytes(),
                b"\0",
                identifier.as_bytes(),
            ]
            .concat(),
        );
        Ok(format!("{purpose}:{}", hex_digest(&digest)))
    }
}

fn validate_identifier(value: &str) -> Result<&str, StoreError> {
    if value.is_empty() || value.len() > 1024 || value.chars().any(char::is_control) {
        return Err(StoreError::InvalidSlot);
    }
    Ok(value)
}

fn hex_digest(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Fixed failures from a protected-store operation. Absence is `Ok(None)`, never an error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StoreError {
    Unavailable,
    Denied,
    WriteFailed,
    InvalidSlot,
}

impl StoreError {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "protected_store_unavailable",
            Self::Denied => "protected_store_denied",
            Self::WriteFailed => "protected_store_write_failed",
            Self::InvalidSlot => "protected_store_invalid_slot",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BackendError {
    Denied,
    Unavailable,
}

/// The OS credential access seam. Tests substitute only this trait, never the cipher.
pub(crate) trait SecretBackend: Send + Sync {
    fn read(&self, user: &str) -> Result<Option<Vec<u8>>, BackendError>;
    fn write(&self, user: &str, secret: &[u8]) -> Result<(), BackendError>;
    fn delete(&self, user: &str) -> Result<(), BackendError>;
}

fn backend_error(error: BackendError) -> StoreError {
    match error {
        BackendError::Denied => StoreError::Denied,
        BackendError::Unavailable => StoreError::Unavailable,
    }
}

/// Reads one typed slot. `Ok(None)` is an absent binding; an inaccessible store is an error.
pub(crate) fn read_protected(
    backend: &dyn SecretBackend,
    slot: &SecretSlot,
) -> Result<Option<Zeroizing<Vec<u8>>>, StoreError> {
    let user = slot.user_name()?;
    match backend.read(&user) {
        Ok(Some(secret)) => Ok(Some(Zeroizing::new(secret))),
        Ok(None) => Ok(None),
        Err(error) => Err(backend_error(error)),
    }
}

/// Replaces one typed slot and verifies the new value before accepting the replacement.
///
/// A failed or unverifiable write restores the previous usable binding. A previous
/// inaccessible binding is never overwritten because it first fails closed.
pub(crate) fn save_protected(
    backend: &dyn SecretBackend,
    slot: &SecretSlot,
    secret: &[u8],
) -> Result<(), StoreError> {
    let user = slot.user_name()?;
    let previous = backend.read(&user).map_err(backend_error)?;
    backend
        .write(&user, secret)
        .map_err(|_| StoreError::WriteFailed)?;
    let verified = backend.read(&user).map_err(|_| StoreError::WriteFailed)?;
    if verified.as_deref() == Some(secret) {
        return Ok(());
    }
    if let Some(previous) = previous {
        let _ = backend.write(&user, &previous);
    } else {
        let _ = backend.delete(&user);
    }
    Err(StoreError::WriteFailed)
}

/// Removes one typed slot. Absence is success, so removal is idempotent.
pub(crate) fn remove_protected(
    backend: &dyn SecretBackend,
    slot: &SecretSlot,
) -> Result<(), StoreError> {
    let user = slot.user_name()?;
    backend.delete(&user).map_err(backend_error)
}

/// The production Windows and macOS credential-store backend (keyring v4).
pub(crate) struct KeyringBackend;

fn classify_keyring_error(error: keyring::v1::Error) -> BackendError {
    match error {
        keyring::v1::Error::NoStorageAccess(_) => BackendError::Denied,
        _ => BackendError::Unavailable,
    }
}

fn keyring_entry(user: &str) -> Result<keyring_core::Entry, BackendError> {
    if keyring::v1::Entry::store_status().is_err() {
        return Err(BackendError::Unavailable);
    }
    #[cfg(target_os = "windows")]
    {
        // Windows defaults to Enterprise persistence (roaming). Store only non-roaming
        // local entries for secrets.
        let modifiers: std::collections::HashMap<&str, &str> =
            std::iter::once(("persistence", "Local")).collect();
        keyring_core::Entry::new_with_modifiers(PROTECTED_SERVICE, user, &modifiers)
            .map_err(classify_keyring_error)
    }
    #[cfg(not(target_os = "windows"))]
    {
        keyring_core::Entry::new(PROTECTED_SERVICE, user).map_err(classify_keyring_error)
    }
}

impl SecretBackend for KeyringBackend {
    fn read(&self, user: &str) -> Result<Option<Vec<u8>>, BackendError> {
        let entry = keyring_entry(user)?;
        match entry.get_secret() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::v1::Error::NoEntry) => Ok(None),
            Err(error) => Err(classify_keyring_error(error)),
        }
    }

    fn write(&self, user: &str, secret: &[u8]) -> Result<(), BackendError> {
        let entry = keyring_entry(user)?;
        entry.set_secret(secret).map_err(classify_keyring_error)
    }

    fn delete(&self, user: &str) -> Result<(), BackendError> {
        let entry = keyring_entry(user)?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::v1::Error::NoEntry) => Ok(()),
            Err(error) => Err(classify_keyring_error(error)),
        }
    }
}

/// Typed OS-backed storage; no generic secret reader is exported to TypeScript.
#[module]
pub struct SecureStoreNative;

#[module]
impl SecureStoreNative {
    /// Whether this platform's protected credential store initialized. Reads no secret.
    pub fn protected_store_available() -> bool {
        keyring::v1::Entry::store_status().is_ok()
    }

    /// Reads the Google OAuth refresh token for one verified account.
    pub fn google_refresh_token(account: String) -> Result<Option<String>, String> {
        let value = read_protected(&KeyringBackend, &SecretSlot::GoogleRefreshToken(account))
            .map_err(|error| error.code().to_owned())?;
        match value {
            None => Ok(None),
            Some(bytes) => String::from_utf8(bytes.to_vec())
                .map(Some)
                .map_err(|_| "protected_store_invalid_secret".to_owned()),
        }
    }

    /// Stores the Google OAuth refresh token for one verified account.
    pub fn save_google_refresh_token(account: String, token: String) -> Result<(), String> {
        if token.is_empty() {
            return Err("protected_store_invalid_secret".to_owned());
        }
        save_protected(
            &KeyringBackend,
            &SecretSlot::GoogleRefreshToken(account),
            token.as_bytes(),
        )
        .map_err(|error| error.code().to_owned())
    }

    /// Removes the Google OAuth refresh token for one verified account. Idempotent.
    pub fn remove_google_refresh_token(account: String) -> Result<(), String> {
        remove_protected(&KeyringBackend, &SecretSlot::GoogleRefreshToken(account))
            .map_err(|error| error.code().to_owned())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default, Clone, Copy)]
    struct Behavior {
        locked: bool,
        denied: bool,
        fail_writes: bool,
        corrupt_writes: bool,
    }

    #[derive(Default)]
    struct FakeBackend {
        entries: Mutex<HashMap<String, Vec<u8>>>,
        behavior: Mutex<Behavior>,
    }

    impl FakeBackend {
        fn behavior(&self) -> std::sync::MutexGuard<'_, Behavior> {
            self.behavior.lock().unwrap()
        }
    }

    impl SecretBackend for FakeBackend {
        fn read(&self, user: &str) -> Result<Option<Vec<u8>>, BackendError> {
            let behavior = self.behavior();
            if behavior.denied {
                return Err(BackendError::Denied);
            }
            if behavior.locked {
                return Err(BackendError::Unavailable);
            }
            drop(behavior);
            Ok(self.entries.lock().unwrap().get(user).cloned())
        }

        fn write(&self, user: &str, secret: &[u8]) -> Result<(), BackendError> {
            let mut behavior = self.behavior();
            if behavior.denied {
                return Err(BackendError::Denied);
            }
            if behavior.locked || behavior.fail_writes {
                return Err(BackendError::Unavailable);
            }
            if behavior.corrupt_writes {
                // Corrupt exactly one write so the restore attempt can succeed.
                behavior.corrupt_writes = false;
                drop(behavior);
                self.entries
                    .lock()
                    .unwrap()
                    .insert(user.to_owned(), secret[..secret.len() / 2].to_vec());
                return Ok(());
            }
            drop(behavior);
            self.entries
                .lock()
                .unwrap()
                .insert(user.to_owned(), secret.to_vec());
            Ok(())
        }

        fn delete(&self, user: &str) -> Result<(), BackendError> {
            let behavior = self.behavior();
            if behavior.denied {
                return Err(BackendError::Denied);
            }
            if behavior.locked {
                return Err(BackendError::Unavailable);
            }
            drop(behavior);
            self.entries.lock().unwrap().remove(user);
            Ok(())
        }
    }

    fn secret(backend: &FakeBackend, slot: &SecretSlot) -> Option<Vec<u8>> {
        read_protected(backend, slot)
            .unwrap()
            .map(|value| value.to_vec())
    }

    #[test]
    fn slots_are_scoped_by_purpose_account_and_dataset_salt() {
        let backend = FakeBackend::default();
        let slots = [
            (
                SecretSlot::RecoveryKey("tx-1".into()),
                b"recovery tx-1".as_slice(),
            ),
            (
                SecretSlot::RecoveryKey("tx-2".into()),
                b"recovery tx-2".as_slice(),
            ),
            (
                SecretSlot::GoogleRefreshToken("account-a".into()),
                b"google a".as_slice(),
            ),
            (
                SecretSlot::GoogleRefreshToken("account-b".into()),
                b"google b".as_slice(),
            ),
            (
                SecretSlot::SyncKey {
                    account: "account-a".into(),
                    salt: "salt-1".into(),
                },
                b"sync a salt 1".as_slice(),
            ),
            (
                SecretSlot::SyncKey {
                    account: "account-a".into(),
                    salt: "salt-2".into(),
                },
                b"sync a salt 2".as_slice(),
            ),
            (
                SecretSlot::InstallationIdentity("account-a".into()),
                b"install a".as_slice(),
            ),
            (
                SecretSlot::LedgerKey("account-a".into()),
                b"ledger a".as_slice(),
            ),
            (
                SecretSlot::LedgerKey("account-b".into()),
                b"ledger b".as_slice(),
            ),
            (
                SecretSlot::RecoveryKey("account-a".into()),
                b"recovery named account-a".as_slice(),
            ),
        ];
        for (slot, value) in &slots {
            save_protected(&backend, slot, value).unwrap();
        }
        for (slot, value) in &slots {
            assert_eq!(secret(&backend, slot).as_deref(), Some(*value));
        }

        let mut names: Vec<String> = slots
            .iter()
            .map(|(slot, _)| slot.user_name().unwrap())
            .collect();
        for slot in [
            SecretSlot::GoogleRefreshToken("unknown".into()),
            SecretSlot::SyncKey {
                account: "account-a".into(),
                salt: "salt-3".into(),
            },
        ] {
            assert_eq!(secret(&backend, &slot), None);
            names.push(slot.user_name().unwrap());
        }
        names.sort();
        names.dedup();
        assert_eq!(names.len(), slots.len() + 2);
        for (slot, _) in &slots {
            if matches!(slot, SecretSlot::RecoveryKey(id) if id == "account-a") {
                assert!(!slot.user_name().unwrap().contains("account-a"));
            }
        }
        assert!(
            !SecretSlot::GoogleRefreshToken("account-a".into())
                .user_name()
                .unwrap()
                .contains("account-a")
        );
    }

    #[test]
    fn locked_or_denied_backend_never_reads_as_an_empty_slot() {
        let backend = FakeBackend::default();
        let slot = SecretSlot::GoogleRefreshToken("account-a".into());
        save_protected(&backend, &slot, b"the token").unwrap();

        backend.behavior().locked = true;
        assert_eq!(
            read_protected(&backend, &slot).unwrap_err(),
            StoreError::Unavailable
        );
        assert_eq!(
            save_protected(&backend, &slot, b"new").unwrap_err(),
            StoreError::Unavailable
        );
        assert_eq!(
            remove_protected(&backend, &slot).unwrap_err(),
            StoreError::Unavailable
        );

        backend.behavior().locked = false;
        backend.behavior().denied = true;
        assert_eq!(
            read_protected(&backend, &slot).unwrap_err(),
            StoreError::Denied
        );
        assert_eq!(
            save_protected(&backend, &slot, b"new").unwrap_err(),
            StoreError::Denied
        );
        assert_eq!(
            remove_protected(&backend, &slot).unwrap_err(),
            StoreError::Denied
        );

        backend.behavior().denied = false;
        assert_eq!(
            secret(&backend, &slot).as_deref(),
            Some(b"the token".as_slice())
        );

        let absent = SecretSlot::GoogleRefreshToken("account-b".into());
        assert_eq!(read_protected(&backend, &absent).unwrap().map(|_| ()), None);
    }

    #[test]
    fn verified_replacement_keeps_the_previous_binding_on_failure() {
        let backend = FakeBackend::default();
        let slot = SecretSlot::LedgerKey("account-a".into());
        save_protected(&backend, &slot, b"original").unwrap();

        backend.behavior().corrupt_writes = true;
        assert_eq!(
            save_protected(&backend, &slot, b"replacement").unwrap_err(),
            StoreError::WriteFailed
        );
        backend.behavior().corrupt_writes = false;
        assert_eq!(
            secret(&backend, &slot).as_deref(),
            Some(b"original".as_slice())
        );

        backend.behavior().fail_writes = true;
        assert_eq!(
            save_protected(&backend, &slot, b"replacement").unwrap_err(),
            StoreError::WriteFailed
        );
        backend.behavior().fail_writes = false;
        assert_eq!(
            secret(&backend, &slot).as_deref(),
            Some(b"original".as_slice())
        );

        save_protected(&backend, &slot, b"replacement").unwrap();
        assert_eq!(
            secret(&backend, &slot).as_deref(),
            Some(b"replacement".as_slice())
        );

        let fresh = FakeBackend::default();
        let fresh_slot = SecretSlot::RecoveryKey("tx-new".into());
        fresh.behavior().corrupt_writes = true;
        assert_eq!(
            save_protected(&fresh, &fresh_slot, b"first").unwrap_err(),
            StoreError::WriteFailed
        );
        fresh.behavior().corrupt_writes = false;
        assert_eq!(secret(&fresh, &fresh_slot), None);
    }

    #[test]
    fn removal_is_idempotent_and_rejects_invalid_slots() {
        let backend = FakeBackend::default();
        let slot = SecretSlot::GoogleRefreshToken("account-a".into());
        remove_protected(&backend, &slot).unwrap();
        save_protected(&backend, &slot, b"token").unwrap();
        remove_protected(&backend, &slot).unwrap();
        assert_eq!(read_protected(&backend, &slot).unwrap().map(|_| ()), None);
        remove_protected(&backend, &slot).unwrap();

        assert_eq!(
            SecretSlot::GoogleRefreshToken(String::new())
                .user_name()
                .unwrap_err(),
            StoreError::InvalidSlot
        );
        assert_eq!(
            SecretSlot::RecoveryKey("line\nbreak".into())
                .user_name()
                .unwrap_err(),
            StoreError::InvalidSlot
        );
        assert_eq!(
            SecretSlot::SyncKey {
                account: "account-a".into(),
                salt: String::new(),
            }
            .user_name()
            .unwrap_err(),
            StoreError::InvalidSlot
        );

        assert_eq!(
            StoreError::Unavailable.code(),
            "protected_store_unavailable"
        );
        assert_eq!(StoreError::Denied.code(), "protected_store_denied");
        assert_eq!(
            StoreError::WriteFailed.code(),
            "protected_store_write_failed"
        );
        assert_eq!(
            StoreError::InvalidSlot.code(),
            "protected_store_invalid_slot"
        );
    }
}
