//! Authenticated encryption envelopes for portable configuration and local Quick Translate history.
//!
//! The password profile is Argon2id (RFC 9106, second recommended option) with AES-256-GCM.
//! Envelopes are typed, bounded and purpose-bound. No plaintext, password, salt, nonce or key
//! is ever logged.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};

use crate::secure_store::{
    KeyringBackend, SecretBackend, SecretSlot, read_protected, remove_protected, save_protected,
};
use sha2::{Digest, Sha256};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

const ENVELOPE_FORMAT: &str = "langnext.sealed";
const ENVELOPE_VERSION: u32 = 1;
const AAD_PREFIX: &[u8] = b"langnext.sealed:1";
const PASSWORD_PROFILE: &str = "argon2id-64m-v1";
const OS_PROFILE: &str = "os-random-v1";
const MAX_DIGEST_INPUT_BYTES: usize = 16 * 1024 * 1024;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;
const KEY_LEN: usize = 32;
const ARGON2_MEMORY_KIB: u32 = 65_536;
const ARGON2_PASSES: u32 = 3;
const ARGON2_LANES: u32 = 4;

/// Largest plaintext a configuration file, history file or sync head may carry.
pub const FILE_PLAINTEXT_LIMIT: usize = 3 * 1024 * 1024;
/// Largest encoded envelope for a configuration file, history file or sync head.
pub const FILE_ENCODED_LIMIT: usize = 4_718_592; // 4.5 MiB
/// Separate plaintext cap for one local recovery record or ledger.
pub const LOCAL_PLAINTEXT_LIMIT: usize = 16 * 1024 * 1024;
/// Encoded cap for local recovery records and ledgers.
pub const LOCAL_ENCODED_LIMIT: usize = 24 * 1024 * 1024;

/// Only one Argon2id derivation runs at a time, acquired before blocking work is scheduled.
static DERIVATION_SLOTS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(1));

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Purpose {
    File,
    History,
    Sync,
    Recovery,
    SyncLedger,
}

impl Purpose {
    fn from_file_kind(kind: &str) -> Result<Self, String> {
        match kind {
            "file" => Ok(Self::File),
            "history" => Ok(Self::History),
            _ => Err("invalid_purpose".to_owned()),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::History => "history",
            Self::Sync => "sync",
            Self::Recovery => "recovery",
            Self::SyncLedger => "sync-ledger",
        }
    }

    fn is_password_profile(self) -> bool {
        matches!(self, Self::File | Self::History | Self::Sync)
    }

    fn profile(self) -> &'static str {
        if self.is_password_profile() {
            PASSWORD_PROFILE
        } else {
            OS_PROFILE
        }
    }

    fn plaintext_limit(self) -> usize {
        if self.is_password_profile() {
            FILE_PLAINTEXT_LIMIT
        } else {
            LOCAL_PLAINTEXT_LIMIT
        }
    }

    fn encoded_limit(self) -> usize {
        if self.is_password_profile() {
            FILE_ENCODED_LIMIT
        } else {
            LOCAL_ENCODED_LIMIT
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SealedEnvelope {
    format: String,
    version: u32,
    purpose: String,
    profile: String,
    salt: String,
    nonce: String,
    body: String,
}

/// Reads only the version and format first, so a newer envelope is reported distinctly.
#[derive(Deserialize)]
struct EnvelopeProbe {
    format: Option<String>,
    version: Option<u32>,
}

/// Opaque session projection returned to TypeScript: a random handle and the authenticated salt.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct SyncSessionInfo {
    pub handle: String,
    pub salt: String,
}

/// Optional inputs for unlocking an existing sync dataset.
#[derive(Debug, Clone, Default, JsObject)]
pub struct SyncUnlockInput {
    pub salt: String,
    pub password: Option<String>,
    pub account: Option<String>,
    pub file_id: Option<String>,
    pub head: Option<String>,
    pub remember: bool,
}

struct SyncSession {
    salt: [u8; SALT_LEN],
    root_key: Zeroizing<[u8; KEY_LEN]>,
}

static SYNC_SESSIONS: LazyLock<Mutex<HashMap<String, SyncSession>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Native authenticated file envelopes for configuration and Quick Translate history.
#[module]
pub struct ConfigurationCryptoNative;

#[module]
impl ConfigurationCryptoNative {
    /// Seals UTF-8 configuration or history bytes with a password (`kind` is `file` or `history`).
    pub async fn seal_file(
        kind: String,
        password: String,
        plaintext: Vec<u8>,
    ) -> Result<String, String> {
        let purpose = Purpose::from_file_kind(&kind)?;
        if password.is_empty() {
            return Err("invalid_password".to_owned());
        }
        if plaintext.len() > purpose.plaintext_limit() {
            return Err("oversized".to_owned());
        }
        let password = Zeroizing::new(password.into_bytes());
        in_derivation_slot(move || seal_with_password(purpose, &password, "", &plaintext)).await
    }

    /// Opens an envelope for the caller-selected kind; the header never chooses the purpose.
    pub async fn open_file(
        kind: String,
        password: String,
        envelope: String,
    ) -> Result<Vec<u8>, String> {
        let purpose = Purpose::from_file_kind(&kind)?;
        if password.is_empty() {
            return Err("invalid_password".to_owned());
        }
        if envelope.len() > purpose.encoded_limit() {
            return Err("oversized".to_owned());
        }
        let password = Zeroizing::new(password.into_bytes());
        in_derivation_slot(move || open_with_password(purpose, &password, "", &envelope)).await
    }

    /// Creates a new sync dataset and returns only an opaque session handle and its salt.
    pub async fn create_sync_session(
        password: String,
        account: Option<String>,
        remember: bool,
    ) -> Result<SyncSessionInfo, String> {
        if password.is_empty() {
            return Err("invalid_password".to_owned());
        }
        let password = Zeroizing::new(password.into_bytes());
        in_derivation_slot(move || {
            create_sync_session_in(&KeyringBackend, &password, account.as_deref(), remember)
        })
        .await
    }

    /// Unlocks an existing sync dataset. Only a successful head check can remember its key.
    pub async fn unlock_sync_session(input: SyncUnlockInput) -> Result<SyncSessionInfo, String> {
        let SyncUnlockInput {
            salt: salt_text,
            password,
            account,
            file_id,
            head,
            remember,
        } = input;
        let salt_bytes = decode_canonical(&salt_text).map_err(|_| "invalid_salt".to_owned())?;
        let salt: [u8; SALT_LEN] = salt_bytes
            .try_into()
            .map_err(|_| "invalid_salt".to_owned())?;
        if let Some(password) = password {
            if password.is_empty() {
                return Err("invalid_password".to_owned());
            }
            let password = Zeroizing::new(password.into_bytes());
            in_derivation_slot(move || {
                unlock_sync_with_password(
                    &KeyringBackend,
                    salt,
                    &salt_text,
                    &password,
                    account.as_deref(),
                    file_id.as_deref(),
                    head.as_deref(),
                    remember,
                )
            })
            .await
        } else {
            blocking(move || {
                unlock_sync_from_store(
                    &KeyringBackend,
                    salt,
                    &salt_text,
                    account.as_deref(),
                    file_id.as_deref(),
                    head.as_deref(),
                )
            })
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
        }
    }

    /// Closes one session handle. Reusing it afterwards fails as `session_closed`.
    pub fn close_session(handle: String) -> bool {
        session_map().remove(&handle).is_some()
    }

    /// Closes every session, for account changes, lock or shutdown.
    pub fn close_all_sessions() -> u32 {
        let mut sessions = session_map();
        let count = sessions.len() as u32;
        sessions.clear();
        count
    }

    /// Seals one sync head bound to the account and reserved Drive file ID.
    pub async fn seal_sync(
        handle: String,
        account: String,
        file_id: String,
        plaintext: Vec<u8>,
    ) -> Result<String, String> {
        if plaintext.len() > FILE_PLAINTEXT_LIMIT {
            return Err("oversized".to_owned());
        }
        let context = sync_context(Some(&account), Some(&file_id))?;
        let (salt, key) = session_snapshot(&handle)?;
        blocking(move || seal_with_key(Purpose::Sync, &salt, &key, &context, &plaintext))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Opens one sync head only with the same session, account and reserved Drive file ID.
    pub async fn open_sync(
        handle: String,
        account: String,
        file_id: String,
        envelope: String,
    ) -> Result<Vec<u8>, String> {
        let context = sync_context(Some(&account), Some(&file_id))?;
        if envelope.len() > FILE_ENCODED_LIMIT {
            return Err("oversized".to_owned());
        }
        let (salt, key) = session_snapshot(&handle)?;
        blocking(move || open_with_key(Purpose::Sync, &salt, &key, &context, &envelope))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Generates and stores a fresh OS key for one transaction, then seals its recovery record.
    pub async fn seal_recovery(transaction: String, plaintext: Vec<u8>) -> Result<String, String> {
        if plaintext.len() > LOCAL_PLAINTEXT_LIMIT {
            return Err("oversized".to_owned());
        }
        blocking(move || seal_recovery_in(&KeyringBackend, &transaction, &plaintext))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Opens a recovery record only with the transaction key in the OS store.
    pub async fn open_recovery(transaction: String, envelope: String) -> Result<Vec<u8>, String> {
        if envelope.len() > LOCAL_ENCODED_LIMIT {
            return Err("oversized".to_owned());
        }
        blocking(move || open_recovery_in(&KeyringBackend, &transaction, &envelope))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Transaction-specific cleanup after the transfer journal no longer needs the key.
    pub async fn remove_recovery(transaction: String) -> Result<(), String> {
        blocking(move || remove_recovery_in(&KeyringBackend, &transaction))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Seals the local sync ledger with the account's independent OS key.
    pub async fn seal_ledger(account: String, plaintext: Vec<u8>) -> Result<String, String> {
        if plaintext.len() > LOCAL_PLAINTEXT_LIMIT {
            return Err("oversized".to_owned());
        }
        blocking(move || seal_ledger_in(&KeyringBackend, &account, &plaintext))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Opens a local sync ledger only for the same account; a missing key stays missing.
    pub async fn open_ledger(account: String, envelope: String) -> Result<Vec<u8>, String> {
        if envelope.len() > LOCAL_ENCODED_LIMIT {
            return Err("oversized".to_owned());
        }
        blocking(move || open_ledger_in(&KeyringBackend, &account, &envelope))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Removes one account's ledger key explicitly (idempotent).
    pub async fn remove_ledger_key(account: String) -> Result<(), String> {
        blocking(move || remove_ledger_key_in(&KeyringBackend, &account))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Removes a remembered sync key for an account and dataset salt (idempotent).
    pub async fn remove_sync_key(account: String, salt: String) -> Result<(), String> {
        blocking(move || remove_sync_key_in(&KeyringBackend, &account, &salt))
            .await
            .map_err(|_| "crypto_unavailable".to_owned())?
    }

    /// Bounded SHA-256 hex of canonical UTF-8 data supplied by the caller (not an auth tag).
    pub fn sha256_hex(canonical: String) -> Result<String, String> {
        if canonical.len() > MAX_DIGEST_INPUT_BYTES {
            return Err("oversized".to_owned());
        }
        Ok(hex_bytes(&Sha256::digest(canonical.as_bytes())))
    }

    /// Constant-time comparison of a bounded canonical UTF-8 input with an expected SHA-256 hex.
    pub fn sha256_matches(canonical: String, expected_hex: String) -> Result<bool, String> {
        if canonical.len() > MAX_DIGEST_INPUT_BYTES {
            return Err("oversized".to_owned());
        }
        let expected = decode_hex_digest(&expected_hex)?;
        let actual = Sha256::digest(canonical.as_bytes());
        let mut difference = 0_u8;
        for (left, right) in actual.iter().zip(expected.iter()) {
            difference |= left ^ right;
        }
        Ok(difference == 0)
    }
}

async fn in_derivation_slot<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let permit = DERIVATION_SLOTS
        .acquire()
        .await
        .map_err(|_| "crypto_unavailable".to_owned())?;
    let outcome = blocking(work)
        .await
        .map_err(|_| "crypto_unavailable".to_owned())?;
    drop(permit);
    outcome
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0_u8; N];
    getrandom::fill(&mut bytes).map_err(|_| "crypto_unavailable".to_owned())?;
    Ok(bytes)
}

/// RFC 9106 Argon2id v19 with caller-selected test costs (production costs stay fixed).
fn derive_argon2id(
    password: &[u8],
    salt: &[u8],
    memory_kib: u32,
    passes: u32,
    lanes: u32,
    output: &mut [u8],
) -> Result<(), String> {
    let params = Params::new(memory_kib, passes, lanes, Some(output.len()))
        .map_err(|_| "crypto_unavailable".to_owned())?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    argon
        .hash_password_into(password, salt, output)
        .map_err(|_| "crypto_unavailable".to_owned())?;
    Ok(())
}

fn derive_password_key(password: &[u8], salt: &[u8]) -> Result<Zeroizing<[u8; KEY_LEN]>, String> {
    if salt.len() != SALT_LEN {
        return Err("invalid_envelope".to_owned());
    }
    let mut key = [0_u8; KEY_LEN];
    derive_argon2id(
        password,
        salt,
        ARGON2_MEMORY_KIB,
        ARGON2_PASSES,
        ARGON2_LANES,
        &mut key,
    )?;
    Ok(Zeroizing::new(key))
}

/// AES-GCM associated data: the literal tag, then five UTF-8 fields each with a big-endian
/// four-byte length. No delimiters are inside the fields.
fn associated_data(
    purpose: &str,
    profile: &str,
    salt: &str,
    nonce: &str,
    context: &str,
) -> Vec<u8> {
    let fields = [purpose, profile, salt, nonce, context];
    let mut aad = Vec::with_capacity(
        AAD_PREFIX.len() + fields.iter().map(|field| 4 + field.len()).sum::<usize>(),
    );
    aad.extend_from_slice(AAD_PREFIX);
    for field in fields {
        aad.extend_from_slice(&(field.len() as u32).to_be_bytes());
        aad.extend_from_slice(field.as_bytes());
    }
    aad
}

fn decode_canonical(field: &str) -> Result<Vec<u8>, String> {
    let bytes = STANDARD
        .decode(field)
        .map_err(|_| "invalid_envelope".to_owned())?;
    if STANDARD.encode(&bytes) != field {
        return Err("invalid_envelope".to_owned());
    }
    Ok(bytes)
}

fn parse_envelope(expected: Purpose, text: &str) -> Result<SealedEnvelope, String> {
    if text.len() > expected.encoded_limit() {
        return Err("oversized".to_owned());
    }
    let probe: EnvelopeProbe =
        serde_json::from_str(text).map_err(|_| "invalid_envelope".to_owned())?;
    if probe.format.as_deref() != Some(ENVELOPE_FORMAT) {
        return Err("invalid_envelope".to_owned());
    }
    match probe.version {
        Some(version) if version == ENVELOPE_VERSION => {}
        Some(_) => return Err("unsupported_version".to_owned()),
        None => return Err("invalid_envelope".to_owned()),
    }
    let envelope: SealedEnvelope =
        serde_json::from_str(text).map_err(|_| "invalid_envelope".to_owned())?;
    if envelope.purpose != expected.as_str() {
        return Err("wrong_purpose".to_owned());
    }
    if envelope.profile != expected.profile() {
        return Err("wrong_profile".to_owned());
    }
    Ok(envelope)
}

fn seal_with_password(
    purpose: Purpose,
    password: &[u8],
    context: &str,
    plaintext: &[u8],
) -> Result<String, String> {
    if password.is_empty() {
        return Err("invalid_password".to_owned());
    }
    if plaintext.len() > purpose.plaintext_limit() {
        return Err("oversized".to_owned());
    }
    let salt = random_bytes::<SALT_LEN>()?;
    let key = derive_password_key(password, &salt)?;
    seal_with_key(purpose, &salt, &key, context, plaintext)
}

fn seal_with_key(
    purpose: Purpose,
    salt: &[u8],
    key: &[u8; KEY_LEN],
    context: &str,
    plaintext: &[u8],
) -> Result<String, String> {
    let nonce = random_bytes::<NONCE_LEN>()?;
    let salt_b64 = STANDARD.encode(salt);
    let nonce_b64 = STANDARD.encode(nonce);
    let purpose_text = purpose.as_str();
    let profile = purpose.profile();
    let aad = associated_data(purpose_text, profile, &salt_b64, &nonce_b64, context);
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "crypto_unavailable".to_owned())?;
    let body = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| "crypto_unavailable".to_owned())?;
    let envelope = SealedEnvelope {
        format: ENVELOPE_FORMAT.to_owned(),
        version: ENVELOPE_VERSION,
        purpose: purpose_text.to_owned(),
        profile: profile.to_owned(),
        salt: salt_b64,
        nonce: nonce_b64,
        body: STANDARD.encode(body),
    };
    let text = serde_json::to_string(&envelope).map_err(|_| "crypto_unavailable".to_owned())?;
    if text.len() > purpose.encoded_limit() {
        return Err("oversized".to_owned());
    }
    Ok(text)
}

fn open_with_password(
    purpose: Purpose,
    password: &[u8],
    context: &str,
    text: &str,
) -> Result<Vec<u8>, String> {
    if password.is_empty() {
        return Err("invalid_password".to_owned());
    }
    if text.len() > purpose.encoded_limit() {
        return Err("oversized".to_owned());
    }
    let envelope = parse_envelope(purpose, text)?;
    let salt = decode_canonical(&envelope.salt)?;
    if salt.len() != SALT_LEN {
        return Err("invalid_envelope".to_owned());
    }
    let key = derive_password_key(password, &salt)?;
    open_with_key(purpose, &salt, &key, context, text)
}

fn open_with_key(
    purpose: Purpose,
    expected_salt: &[u8],
    key: &[u8; KEY_LEN],
    context: &str,
    text: &str,
) -> Result<Vec<u8>, String> {
    if text.len() > purpose.encoded_limit() {
        return Err("oversized".to_owned());
    }
    let envelope = parse_envelope(purpose, text)?;
    let salt = decode_canonical(&envelope.salt)?;
    if salt != expected_salt {
        return Err("wrong_dataset".to_owned());
    }
    let nonce = decode_canonical(&envelope.nonce)?;
    let body = decode_canonical(&envelope.body)?;
    if nonce.len() != NONCE_LEN || body.len() < TAG_LEN {
        return Err("invalid_envelope".to_owned());
    }
    decrypt_body(purpose, &envelope, &nonce, &body, key, context)
}

fn decrypt_body(
    purpose: Purpose,
    envelope: &SealedEnvelope,
    nonce: &[u8],
    body: &[u8],
    key: &[u8; KEY_LEN],
    context: &str,
) -> Result<Vec<u8>, String> {
    let aad = associated_data(
        &envelope.purpose,
        &envelope.profile,
        &envelope.salt,
        &envelope.nonce,
        context,
    );
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "crypto_unavailable".to_owned())?;
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: body,
                aad: &aad,
            },
        )
        .map_err(|_| "authentication_failed".to_owned())?;
    if plaintext.len() > purpose.plaintext_limit() {
        return Err("oversized".to_owned());
    }
    Ok(plaintext)
}

fn hex_bytes(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn store_error(error: crate::secure_store::StoreError) -> String {
    error.code().to_owned()
}

fn session_map() -> MutexGuard<'static, HashMap<String, SyncSession>> {
    SYNC_SESSIONS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn session_namespace() -> &'static str {
    if cfg!(debug_assertions) {
        "test"
    } else {
        "release"
    }
}

fn add_session(salt: [u8; SALT_LEN], key: &[u8; KEY_LEN]) -> Result<String, String> {
    for _ in 0..8 {
        let handle = format!(
            "{}:{}",
            session_namespace(),
            hex_bytes(&random_bytes::<24>()?)
        );
        let mut sessions = session_map();
        if !sessions.contains_key(&handle) {
            sessions.insert(
                handle.clone(),
                SyncSession {
                    salt,
                    root_key: Zeroizing::new(*key),
                },
            );
            return Ok(handle);
        }
    }
    Err("crypto_unavailable".to_owned())
}

fn session_snapshot(handle: &str) -> Result<([u8; SALT_LEN], Zeroizing<[u8; KEY_LEN]>), String> {
    let sessions = session_map();
    let Some(session) = sessions.get(handle) else {
        return Err("session_closed".to_owned());
    };
    Ok((session.salt, Zeroizing::new(*session.root_key)))
}

fn key_from_slot(bytes: &[u8]) -> Result<Zeroizing<[u8; KEY_LEN]>, String> {
    let key: [u8; KEY_LEN] = bytes
        .try_into()
        .map_err(|_| "protected_store_invalid_secret".to_owned())?;
    Ok(Zeroizing::new(key))
}

fn sync_context(account: Option<&str>, file_id: Option<&str>) -> Result<String, String> {
    let account = account
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "context_required".to_owned())?;
    let file_id = file_id
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "context_required".to_owned())?;
    if account.contains('\n') || file_id.contains('\n') {
        return Err("invalid_context".to_owned());
    }
    Ok(format!("{account}\n{file_id}"))
}

fn create_sync_session_in(
    backend: &dyn SecretBackend,
    password: &[u8],
    account: Option<&str>,
    remember: bool,
) -> Result<SyncSessionInfo, String> {
    if password.is_empty() {
        return Err("invalid_password".to_owned());
    }
    if remember && account.is_none() {
        return Err("account_required".to_owned());
    }
    let salt = random_bytes::<SALT_LEN>()?;
    let key = derive_password_key(password, &salt)?;
    let salt_text = STANDARD.encode(salt);
    if remember {
        let account = account.ok_or_else(|| "account_required".to_owned())?;
        save_protected(
            backend,
            &SecretSlot::SyncKey {
                account: account.to_owned(),
                salt: salt_text.clone(),
            },
            key.as_slice(),
        )
        .map_err(store_error)?;
    }
    let handle = add_session(salt, &key)?;
    Ok(SyncSessionInfo {
        handle,
        salt: salt_text,
    })
}

#[allow(clippy::too_many_arguments)]
fn unlock_sync_with_password(
    backend: &dyn SecretBackend,
    salt: [u8; SALT_LEN],
    salt_text: &str,
    password: &[u8],
    account: Option<&str>,
    file_id: Option<&str>,
    head: Option<&str>,
    remember: bool,
) -> Result<SyncSessionInfo, String> {
    if password.is_empty() {
        return Err("invalid_password".to_owned());
    }
    let key = derive_password_key(password, &salt)?;
    match head {
        Some(head_text) => {
            let context = sync_context(account, file_id)?;
            open_with_key(Purpose::Sync, &salt, &key, &context, head_text)?;
        }
        None if remember => return Err("head_required".to_owned()),
        None => {}
    }
    if remember {
        let account = account.ok_or_else(|| "account_required".to_owned())?;
        save_protected(
            backend,
            &SecretSlot::SyncKey {
                account: account.to_owned(),
                salt: salt_text.to_owned(),
            },
            key.as_slice(),
        )
        .map_err(store_error)?;
    }
    let handle = add_session(salt, &key)?;
    Ok(SyncSessionInfo {
        handle,
        salt: salt_text.to_owned(),
    })
}

fn unlock_sync_from_store(
    backend: &dyn SecretBackend,
    salt: [u8; SALT_LEN],
    salt_text: &str,
    account: Option<&str>,
    file_id: Option<&str>,
    head: Option<&str>,
) -> Result<SyncSessionInfo, String> {
    let account = account.ok_or_else(|| "account_required".to_owned())?;
    let stored = read_protected(
        backend,
        &SecretSlot::SyncKey {
            account: account.to_owned(),
            salt: salt_text.to_owned(),
        },
    )
    .map_err(store_error)?;
    let Some(stored) = stored else {
        return Err("missing_key".to_owned());
    };
    let key = key_from_slot(&stored)?;
    if let Some(head_text) = head {
        let context = sync_context(Some(account), file_id)?;
        open_with_key(Purpose::Sync, &salt, &key, &context, head_text)?;
    }
    let handle = add_session(salt, &key)?;
    Ok(SyncSessionInfo {
        handle,
        salt: salt_text.to_owned(),
    })
}

fn seal_recovery_in(
    backend: &dyn SecretBackend,
    transaction: &str,
    plaintext: &[u8],
) -> Result<String, String> {
    if plaintext.len() > LOCAL_PLAINTEXT_LIMIT {
        return Err("oversized".to_owned());
    }
    let slot = SecretSlot::RecoveryKey(transaction.to_owned());
    slot.user_name().map_err(store_error)?;
    let previous = read_protected(backend, &slot).map_err(store_error)?;
    let key = random_bytes::<KEY_LEN>()?;
    save_protected(backend, &slot, &key).map_err(store_error)?;
    let outcome = match seal_with_key(Purpose::Recovery, &[], &key, transaction, plaintext) {
        Ok(text) => match open_with_key(Purpose::Recovery, &[], &key, transaction, &text) {
            Ok(opened) if opened == plaintext => Ok(text),
            _ => Err("recovery_verification_failed".to_owned()),
        },
        Err(error) => Err(error),
    };
    if outcome.is_err() {
        match &previous {
            Some(old) => {
                let _ = save_protected(backend, &slot, old);
            }
            None => {
                let _ = remove_protected(backend, &slot);
            }
        }
    }
    outcome
}

fn open_recovery_in(
    backend: &dyn SecretBackend,
    transaction: &str,
    envelope: &str,
) -> Result<Vec<u8>, String> {
    if envelope.len() > LOCAL_ENCODED_LIMIT {
        return Err("oversized".to_owned());
    }
    let slot = SecretSlot::RecoveryKey(transaction.to_owned());
    let stored = read_protected(backend, &slot).map_err(store_error)?;
    let Some(stored) = stored else {
        return Err("missing_key".to_owned());
    };
    let key = key_from_slot(&stored)?;
    open_with_key(Purpose::Recovery, &[], &key, transaction, envelope)
}

fn remove_recovery_in(backend: &dyn SecretBackend, transaction: &str) -> Result<(), String> {
    remove_protected(backend, &SecretSlot::RecoveryKey(transaction.to_owned())).map_err(store_error)
}

fn seal_ledger_in(
    backend: &dyn SecretBackend,
    account: &str,
    plaintext: &[u8],
) -> Result<String, String> {
    if plaintext.len() > LOCAL_PLAINTEXT_LIMIT {
        return Err("oversized".to_owned());
    }
    let slot = SecretSlot::LedgerKey(account.to_owned());
    slot.user_name().map_err(store_error)?;
    let stored = read_protected(backend, &slot).map_err(store_error)?;
    let key = match stored {
        Some(bytes) => key_from_slot(&bytes)?,
        None => {
            let new_key = random_bytes::<KEY_LEN>()?;
            save_protected(backend, &slot, &new_key).map_err(store_error)?;
            Zeroizing::new(new_key)
        }
    };
    seal_with_key(Purpose::SyncLedger, &[], &key, account, plaintext)
}

fn open_ledger_in(
    backend: &dyn SecretBackend,
    account: &str,
    envelope: &str,
) -> Result<Vec<u8>, String> {
    if envelope.len() > LOCAL_ENCODED_LIMIT {
        return Err("oversized".to_owned());
    }
    let slot = SecretSlot::LedgerKey(account.to_owned());
    let stored = read_protected(backend, &slot).map_err(store_error)?;
    let Some(stored) = stored else {
        return Err("missing_key".to_owned());
    };
    let key = key_from_slot(&stored)?;
    open_with_key(Purpose::SyncLedger, &[], &key, account, envelope)
}

fn remove_ledger_key_in(backend: &dyn SecretBackend, account: &str) -> Result<(), String> {
    remove_protected(backend, &SecretSlot::LedgerKey(account.to_owned())).map_err(store_error)
}

fn remove_sync_key_in(
    backend: &dyn SecretBackend,
    account: &str,
    salt: &str,
) -> Result<(), String> {
    remove_protected(
        backend,
        &SecretSlot::SyncKey {
            account: account.to_owned(),
            salt: salt.to_owned(),
        },
    )
    .map_err(store_error)
}

fn decode_hex_digest(text: &str) -> Result<[u8; 32], String> {
    if text.len() != 64 {
        return Err("invalid_digest".to_owned());
    }
    let mut digest = [0_u8; 32];
    for (index, pair) in text.as_bytes().as_chunks::<2>().0.iter().enumerate() {
        digest[index] = (hex_nibble(pair[0])? << 4) | hex_nibble(pair[1])?;
    }
    Ok(digest)
}

fn hex_nibble(byte: u8) -> Result<u8, String> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err("invalid_digest".to_owned()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    const PASSWORD: &str = "  correct horse 电池 \t";

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn argon2id_v19_known_answer_matches_rfc9106() {
        use argon2::{AssociatedData, ParamsBuilder};

        let params = ParamsBuilder::new()
            .m_cost(32)
            .t_cost(3)
            .p_cost(4)
            .data(AssociatedData::new(&[0x04; 12]).unwrap())
            .build()
            .unwrap();
        let ctx = Argon2::new_with_secret(&[0x03; 8], Algorithm::Argon2id, Version::V0x13, params)
            .unwrap();
        let mut out = [0_u8; 32];
        ctx.hash_password_into(&[0x01; 32], &[0x02; 16], &mut out)
            .unwrap();
        assert_eq!(
            hex(&out),
            "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659"
        );
    }

    #[test]
    fn argon2id_small_cost_matches_independent_reference() {
        // Cross-checked with Python argon2-cffi 25.1.0 (Type.ID, version 19).
        let mut key = [0_u8; 16];
        derive_argon2id(b"password", b"somesalt", 64, 1, 1, &mut key).unwrap();
        assert_eq!(hex(&key), "a4c9703acfe09fecddbe807f00689134");
    }

    #[test]
    fn aes256gcm_known_answer_matches_nist_vectors() {
        let cipher = Aes256Gcm::new_from_slice(&[0_u8; 32]).unwrap();
        let nonce = [0_u8; 12];
        let empty = cipher
            .encrypt(Nonce::from_slice(&nonce), Payload { msg: &[], aad: &[] })
            .unwrap();
        assert_eq!(hex(&empty), "530f8afbc74536b9a963b4f1c4cb738b");
        let block = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &[0_u8; 16],
                    aad: &[],
                },
            )
            .unwrap();
        assert_eq!(
            hex(&block),
            "cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919"
        );
    }

    #[test]
    fn associated_data_frames_five_utf8_fields_after_the_literal_tag() {
        let aad = associated_data("file", "argon2id-64m-v1", "c2FsdA==", "bm9uY2U=", "");
        let mut expected = b"langnext.sealed:1".to_vec();
        let fields = ["file", "argon2id-64m-v1", "c2FsdA==", "bm9uY2U=", ""];
        for field in fields {
            expected.extend_from_slice(&(field.len() as u32).to_be_bytes());
            expected.extend_from_slice(field.as_bytes());
        }
        assert_eq!(aad, expected);
    }

    #[test]
    fn file_and_history_roundtrip_with_exact_bytes_and_distinct_seals() {
        let plaintext = "  Grüße — 世界\n".as_bytes();
        let file = seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", plaintext).unwrap();
        let history =
            seal_with_password(Purpose::History, PASSWORD.as_bytes(), "", plaintext).unwrap();
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &file).unwrap(),
            plaintext
        );
        assert_eq!(
            open_with_password(Purpose::History, PASSWORD.as_bytes(), "", &history).unwrap(),
            plaintext
        );

        let again = seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", plaintext).unwrap();
        assert_ne!(file, again);
        assert!(!file.contains("Grüße"));

        let value: serde_json::Value = serde_json::from_str(&file).unwrap();
        let object = value.as_object().unwrap();
        assert_eq!(object.len(), 7);
        assert_eq!(value["format"], ENVELOPE_FORMAT);
        assert_eq!(value["version"], 1);
        assert_eq!(value["purpose"], "file");
        assert_eq!(value["profile"], PASSWORD_PROFILE);
        assert_eq!(
            STANDARD
                .decode(value["salt"].as_str().unwrap())
                .unwrap()
                .len(),
            SALT_LEN
        );
        assert_eq!(
            STANDARD
                .decode(value["nonce"].as_str().unwrap())
                .unwrap()
                .len(),
            NONCE_LEN
        );
    }

    #[test]
    fn cross_purpose_edits_and_profile_substitution_fail() {
        let file =
            seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", b"same bytes").unwrap();
        let history =
            seal_with_password(Purpose::History, PASSWORD.as_bytes(), "", b"same bytes").unwrap();
        assert_eq!(
            open_with_password(Purpose::History, PASSWORD.as_bytes(), "", &file).unwrap_err(),
            "wrong_purpose"
        );
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &history).unwrap_err(),
            "wrong_purpose"
        );

        let edited = file.replacen("\"purpose\":\"file\"", "\"purpose\":\"history\"", 1);
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &edited).unwrap_err(),
            "wrong_purpose"
        );
        assert_eq!(
            open_with_password(Purpose::History, PASSWORD.as_bytes(), "", &edited).unwrap_err(),
            "authentication_failed"
        );

        let profile_edited = file.replacen(PASSWORD_PROFILE, "os-random-v1", 1);
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &profile_edited)
                .unwrap_err(),
            "wrong_profile"
        );
    }

    #[test]
    fn wrong_password_tampering_and_truncated_tag_share_authentication_failed() {
        let sealed = seal_with_password(
            Purpose::File,
            PASSWORD.as_bytes(),
            "",
            b"configuration payload",
        )
        .unwrap();
        assert_eq!(
            open_with_password(Purpose::File, b"wrong password", "", &sealed).unwrap_err(),
            "authentication_failed"
        );

        let mut envelope: SealedEnvelope = serde_json::from_str(&sealed).unwrap();
        let mut body = STANDARD.decode(&envelope.body).unwrap();
        body[0] ^= 1;
        envelope.body = STANDARD.encode(body);
        let tampered = serde_json::to_string(&envelope).unwrap();
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &tampered).unwrap_err(),
            "authentication_failed"
        );

        let mut short = STANDARD
            .decode(
                &serde_json::from_str::<SealedEnvelope>(&sealed)
                    .unwrap()
                    .body,
            )
            .unwrap();
        short.truncate(short.len() - 8);
        envelope.body = STANDARD.encode(short);
        let truncated = serde_json::to_string(&envelope).unwrap();
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &truncated).unwrap_err(),
            "authentication_failed"
        );
    }

    #[test]
    fn malformed_structure_is_rejected_before_authentication() {
        let sealed =
            seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", b"payload").unwrap();
        let password = PASSWORD.as_bytes();

        let mut extra: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        extra["extra"] = serde_json::Value::Bool(true);
        assert_eq!(
            open_with_password(Purpose::File, password, "", &extra.to_string()).unwrap_err(),
            "invalid_envelope"
        );

        let mut future: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        future["version"] = serde_json::Value::from(2);
        assert_eq!(
            open_with_password(Purpose::File, password, "", &future.to_string()).unwrap_err(),
            "unsupported_version"
        );

        let duplicated = format!(
            "{},\"format\":\"langnext.sealed\"}}",
            &sealed[..sealed.len() - 1]
        );
        assert_eq!(
            open_with_password(Purpose::File, password, "", &duplicated).unwrap_err(),
            "invalid_envelope"
        );

        let mut bad_base64: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        bad_base64["body"] = serde_json::Value::from("***");
        assert_eq!(
            open_with_password(Purpose::File, password, "", &bad_base64.to_string()).unwrap_err(),
            "invalid_envelope"
        );

        let mut short_salt: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        short_salt["salt"] = serde_json::Value::from(STANDARD.encode([1_u8; 15]));
        assert_eq!(
            open_with_password(Purpose::File, password, "", &short_salt.to_string()).unwrap_err(),
            "invalid_envelope"
        );

        let mut noncanonical: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        let salt = STANDARD
            .decode(noncanonical["salt"].as_str().unwrap())
            .unwrap();
        let canonical = STANDARD.encode(&salt);
        let mut altered = canonical.clone();
        altered.replace_range(altered.len() - 1.., "B");
        noncanonical["salt"] = serde_json::Value::from(altered);
        assert_eq!(
            open_with_password(Purpose::File, password, "", &noncanonical.to_string()).unwrap_err(),
            "invalid_envelope"
        );

        let mut missing: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        missing.as_object_mut().unwrap().remove("nonce");
        assert_eq!(
            open_with_password(Purpose::File, password, "", &missing.to_string()).unwrap_err(),
            "invalid_envelope"
        );
    }

    #[test]
    fn exact_byte_limits_include_multibyte_text_and_reject_oversize() {
        let exact = vec![b'a'; FILE_PLAINTEXT_LIMIT];
        let sealed = seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", &exact).unwrap();
        assert!(sealed.len() <= FILE_ENCODED_LIMIT);
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &sealed).unwrap(),
            exact
        );

        let mut over = exact.clone();
        over.push(b'a');
        assert_eq!(
            seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", &over).unwrap_err(),
            "oversized"
        );

        let mut multibyte = "é".repeat(FILE_PLAINTEXT_LIMIT / 2).into_bytes();
        assert_eq!(multibyte.len(), FILE_PLAINTEXT_LIMIT);
        let sealed =
            seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", &multibyte).unwrap();
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &sealed).unwrap(),
            multibyte
        );
        multibyte.push(b'x');
        assert_eq!(
            seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", &multibyte).unwrap_err(),
            "oversized"
        );

        let huge = "x".repeat(FILE_ENCODED_LIMIT + 1);
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &huge).unwrap_err(),
            "oversized"
        );
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.as_bytes(), "", "").unwrap_err(),
            "invalid_envelope"
        );
    }

    #[test]
    fn passwords_are_exact_utf8_without_trimming_or_normalization() {
        let sealed = seal_with_password(Purpose::File, PASSWORD.as_bytes(), "", b"x").unwrap();
        assert!(open_with_password(Purpose::File, PASSWORD.as_bytes(), "", &sealed).is_ok());
        assert_eq!(
            open_with_password(Purpose::File, PASSWORD.trim().as_bytes(), "", &sealed).unwrap_err(),
            "authentication_failed"
        );

        let composed = "é";
        let decomposed = "e\u{301}";
        let sealed_nfc = seal_with_password(Purpose::File, composed.as_bytes(), "", b"x").unwrap();
        assert_eq!(
            open_with_password(Purpose::File, decomposed.as_bytes(), "", &sealed_nfc).unwrap_err(),
            "authentication_failed"
        );
        assert_eq!(
            seal_with_password(Purpose::File, b"", "", b"x").unwrap_err(),
            "invalid_password"
        );
        assert_eq!(
            open_with_password(Purpose::File, b"", "", &sealed).unwrap_err(),
            "invalid_password"
        );
    }

    #[test]
    fn frozen_envelope_fixture_opens_and_rejects_a_body_flip() {
        // Generated independently with Python argon2-cffi 25.1.0 (Argon2id v19, 64 MiB, 3
        // passes, 4 lanes) and cryptography 51.0.1 (AES-256-GCM), using the same AAD
        // framing; do not regenerate this literal from this module.
        let fixture = r#"{"format":"langnext.sealed","version":1,"purpose":"file","profile":"argon2id-64m-v1","salt":"AAECAwQFBgcICQoLDA0ODw==","nonce":"ZGVmZ2hpamtsbW5v","body":"OwRGD+akUOe9E71mCSDOSEyueAzh63b56yoNrDe3maZzWJPIedpCORy8x9YOHao="}"#;
        let password = "Frozen fixture password 世界\n";
        let plaintext = "  Snapshot fixture — 测试 \n".as_bytes();
        assert_eq!(
            open_with_password(Purpose::File, password.as_bytes(), "", fixture).unwrap(),
            plaintext
        );
        assert_eq!(
            open_with_password(Purpose::History, password.as_bytes(), "", fixture).unwrap_err(),
            "wrong_purpose"
        );

        let flipped = fixture.replacen("OwRGD+ak", "OxRGD+ak", 1);
        assert_ne!(flipped, fixture);
        assert_eq!(
            open_with_password(Purpose::File, password.as_bytes(), "", &flipped).unwrap_err(),
            "authentication_failed"
        );
    }

    use crate::secure_store::BackendError;

    static SESSION_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn session_test_guard() -> MutexGuard<'static, ()> {
        SESSION_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[derive(Default)]
    struct MemoryBackend {
        entries: Mutex<HashMap<String, Vec<u8>>>,
    }

    impl SecretBackend for MemoryBackend {
        fn read(&self, user: &str) -> Result<Option<Vec<u8>>, BackendError> {
            Ok(self.entries.lock().unwrap().get(user).cloned())
        }
        fn write(&self, user: &str, secret: &[u8]) -> Result<(), BackendError> {
            self.entries
                .lock()
                .unwrap()
                .insert(user.to_owned(), secret.to_vec());
            Ok(())
        }
        fn delete(&self, user: &str) -> Result<(), BackendError> {
            self.entries.lock().unwrap().remove(user);
            Ok(())
        }
    }

    fn salt_bytes(text: &str) -> [u8; SALT_LEN] {
        STANDARD.decode(text).unwrap().try_into().unwrap()
    }

    fn seal_sync_at(
        handle: &str,
        account: &str,
        file_id: &str,
        plaintext: &[u8],
    ) -> Result<String, String> {
        let context = sync_context(Some(account), Some(file_id))?;
        let (salt, key) = session_snapshot(handle)?;
        seal_with_key(Purpose::Sync, &salt, &key, &context, plaintext)
    }

    fn open_sync_at(
        handle: &str,
        account: &str,
        file_id: &str,
        envelope: &str,
    ) -> Result<Vec<u8>, String> {
        let context = sync_context(Some(account), Some(file_id))?;
        let (salt, key) = session_snapshot(handle)?;
        open_with_key(Purpose::Sync, &salt, &key, &context, envelope)
    }

    #[test]
    fn sync_heads_are_bound_to_the_dataset_account_and_file_id() {
        let _guard = session_test_guard();
        let backend = MemoryBackend::default();
        let password = b"sync password \xe4\xb8\x96\xe7\x95\x8c";
        let first = create_sync_session_in(&backend, password, None, false).unwrap();
        assert!(
            first
                .handle
                .starts_with(&format!("{}:", session_namespace()))
        );
        assert_eq!(salt_bytes(&first.salt).len(), SALT_LEN);

        let head = seal_sync_at(&first.handle, "account-a", "file-a", b"sync head").unwrap();
        assert!(!head.contains("account-a"));
        assert!(!head.contains("file-a"));
        assert!(!head.contains("sync head"));
        assert_eq!(
            open_sync_at(&first.handle, "account-a", "file-a", &head).unwrap(),
            b"sync head"
        );
        assert_eq!(
            open_sync_at(&first.handle, "account-a", "file-b", &head).unwrap_err(),
            "authentication_failed"
        );
        assert_eq!(
            open_sync_at(&first.handle, "account-b", "file-a", &head).unwrap_err(),
            "authentication_failed"
        );
        assert_eq!(
            open_with_password(Purpose::File, password, "", &head).unwrap_err(),
            "wrong_purpose"
        );

        let second = create_sync_session_in(&backend, password, None, false).unwrap();
        assert_ne!(first.salt, second.salt);
        assert_eq!(
            open_sync_at(&second.handle, "account-a", "file-a", &head).unwrap_err(),
            "wrong_dataset"
        );

        let reopened = unlock_sync_with_password(
            &backend,
            salt_bytes(&first.salt),
            &first.salt,
            password,
            Some("account-a"),
            Some("file-a"),
            Some(&head),
            false,
        )
        .unwrap();
        assert_ne!(reopened.handle, first.handle);
        assert_eq!(
            open_sync_at(&reopened.handle, "account-a", "file-a", &head).unwrap(),
            b"sync head"
        );
        assert_eq!(
            unlock_sync_with_password(
                &backend,
                salt_bytes(&first.salt),
                &first.salt,
                b"wrong password",
                Some("account-a"),
                Some("file-a"),
                Some(&head),
                false,
            )
            .unwrap_err(),
            "authentication_failed"
        );
        ConfigurationCryptoNative::close_all_sessions();
    }

    #[test]
    fn remembering_a_sync_key_requires_consent_and_an_authenticated_head() {
        let _guard = session_test_guard();
        let backend = MemoryBackend::default();
        assert_eq!(
            create_sync_session_in(&backend, b"password", None, true).unwrap_err(),
            "account_required"
        );

        let fresh = create_sync_session_in(&backend, b"pw-2", Some("account-b"), false).unwrap();
        let slot = SecretSlot::SyncKey {
            account: "account-b".into(),
            salt: fresh.salt.clone(),
        };
        assert!(read_protected(&backend, &slot).unwrap().is_none());
        let head = seal_sync_at(&fresh.handle, "account-b", "file-b", b"head b").unwrap();
        let salt = salt_bytes(&fresh.salt);

        assert_eq!(
            unlock_sync_with_password(
                &backend,
                salt,
                &fresh.salt,
                b"pw-2",
                Some("account-b"),
                Some("file-b"),
                None,
                true,
            )
            .unwrap_err(),
            "head_required"
        );
        assert!(read_protected(&backend, &slot).unwrap().is_none());

        let mut tampered: serde_json::Value = serde_json::from_str(&head).unwrap();
        let body = tampered["body"].as_str().unwrap().to_owned();
        let mut replaced = body.clone();
        replaced.replace_range(0..1, if body.starts_with('A') { "B" } else { "A" });
        tampered["body"] = serde_json::Value::from(replaced);
        let tampered = tampered.to_string();
        assert_eq!(
            unlock_sync_with_password(
                &backend,
                salt,
                &fresh.salt,
                b"pw-2",
                Some("account-b"),
                Some("file-b"),
                Some(&tampered),
                true,
            )
            .unwrap_err(),
            "authentication_failed"
        );
        assert!(read_protected(&backend, &slot).unwrap().is_none());

        let session_only = unlock_sync_with_password(
            &backend,
            salt,
            &fresh.salt,
            b"pw-2",
            Some("account-b"),
            Some("file-b"),
            Some(&head),
            false,
        )
        .unwrap();
        assert!(read_protected(&backend, &slot).unwrap().is_none());
        assert_eq!(
            open_sync_at(&session_only.handle, "account-b", "file-b", &head).unwrap(),
            b"head b"
        );

        let remembered = unlock_sync_with_password(
            &backend,
            salt,
            &fresh.salt,
            b"pw-2",
            Some("account-b"),
            Some("file-b"),
            Some(&head),
            true,
        )
        .unwrap();
        assert!(read_protected(&backend, &slot).unwrap().is_some());
        let from_store =
            unlock_sync_from_store(&backend, salt, &fresh.salt, Some("account-b"), None, None)
                .unwrap();
        assert_eq!(
            open_sync_at(&from_store.handle, "account-b", "file-b", &head).unwrap(),
            b"head b"
        );
        assert_eq!(
            unlock_sync_from_store(&backend, salt, &fresh.salt, Some("account-b"), None, None)
                .unwrap()
                .salt,
            fresh.salt
        );

        remove_sync_key_in(&backend, "account-b", &fresh.salt).unwrap();
        assert_eq!(
            unlock_sync_from_store(&backend, salt, &fresh.salt, Some("account-b"), None, None)
                .unwrap_err(),
            "missing_key"
        );
        assert!(remembered.handle.starts_with("test:"));
        ConfigurationCryptoNative::close_all_sessions();
    }

    #[test]
    fn closed_sync_handles_fail_safely_and_a_valid_reopen_succeeds() {
        let _guard = session_test_guard();
        let backend = MemoryBackend::default();
        let created = create_sync_session_in(&backend, b"pw", None, false).unwrap();
        let head = seal_sync_at(&created.handle, "account-a", "file-a", b"head").unwrap();

        assert!(ConfigurationCryptoNative::close_session(
            created.handle.clone()
        ));
        assert!(!ConfigurationCryptoNative::close_session(
            created.handle.clone()
        ));
        assert_eq!(
            seal_sync_at(&created.handle, "account-a", "file-a", b"more").unwrap_err(),
            "session_closed"
        );
        assert_eq!(
            open_sync_at(&created.handle, "account-a", "file-a", &head).unwrap_err(),
            "session_closed"
        );

        let reopened = unlock_sync_with_password(
            &backend,
            salt_bytes(&created.salt),
            &created.salt,
            b"pw",
            Some("account-a"),
            Some("file-a"),
            Some(&head),
            false,
        )
        .unwrap();
        assert_eq!(
            open_sync_at(&reopened.handle, "account-a", "file-a", &head).unwrap(),
            b"head"
        );

        let extra = create_sync_session_in(&backend, b"pw", None, false).unwrap();
        ConfigurationCryptoNative::close_all_sessions();
        assert_eq!(
            seal_sync_at(&extra.handle, "account-a", "file-a", b"more").unwrap_err(),
            "session_closed"
        );
    }

    #[test]
    fn recovery_records_are_bound_to_one_transaction_and_cleanup_is_idempotent() {
        let backend = MemoryBackend::default();
        let envelope = seal_recovery_in(&backend, "tx-1", b"recovery body").unwrap();
        assert!(!envelope.contains("tx-1"));
        assert!(!envelope.contains("recovery body"));
        assert_eq!(
            open_recovery_in(&backend, "tx-1", &envelope).unwrap(),
            b"recovery body"
        );
        assert_eq!(
            open_recovery_in(&backend, "tx-2", &envelope).unwrap_err(),
            "missing_key"
        );
        let _other = seal_recovery_in(&backend, "tx-2", b"other").unwrap();
        assert_eq!(
            open_recovery_in(&backend, "tx-2", &envelope).unwrap_err(),
            "authentication_failed"
        );

        let value: serde_json::Value = serde_json::from_str(&envelope).unwrap();
        assert_eq!(value["purpose"], "recovery");
        assert_eq!(value["profile"], OS_PROFILE);
        assert_eq!(value["salt"], "");
        assert!(
            read_protected(&backend, &SecretSlot::RecoveryKey("tx-1".into()))
                .unwrap()
                .is_some()
        );

        remove_recovery_in(&backend, "tx-1").unwrap();
        assert_eq!(
            open_recovery_in(&backend, "tx-1", &envelope).unwrap_err(),
            "missing_key"
        );
        remove_recovery_in(&backend, "tx-1").unwrap();
        assert!(
            read_protected(&backend, &SecretSlot::RecoveryKey("tx-1".into()))
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn ledger_keys_are_account_scoped_and_a_missing_key_is_not_a_new_account() {
        let backend = MemoryBackend::default();
        let envelope = seal_ledger_in(&backend, "account-a", b"ledger").unwrap();
        assert!(!envelope.contains("account-a"));
        assert!(!envelope.contains("\"ledger\""));
        assert_eq!(
            open_ledger_in(&backend, "account-a", &envelope).unwrap(),
            b"ledger"
        );
        let _other = seal_ledger_in(&backend, "account-b", b"ledger b").unwrap();
        assert_eq!(
            open_ledger_in(&backend, "account-b", &envelope).unwrap_err(),
            "authentication_failed"
        );
        assert_eq!(
            open_recovery_in(&backend, "account-a", &envelope).unwrap_err(),
            "missing_key"
        );
        let _recovery = seal_recovery_in(&backend, "account-a", b"recover").unwrap();
        assert_eq!(
            open_recovery_in(&backend, "account-a", &envelope).unwrap_err(),
            "wrong_purpose"
        );

        let value: serde_json::Value = serde_json::from_str(&envelope).unwrap();
        assert_eq!(value["purpose"], "sync-ledger");
        assert_eq!(value["profile"], OS_PROFILE);
        assert_eq!(value["salt"], "");

        remove_ledger_key_in(&backend, "account-a").unwrap();
        assert_eq!(
            open_ledger_in(&backend, "account-a", &envelope).unwrap_err(),
            "missing_key"
        );
        assert!(
            read_protected(&backend, &SecretSlot::LedgerKey("account-a".into()))
                .unwrap()
                .is_none()
        );
        let again = seal_ledger_in(&backend, "account-a", b"new ledger").unwrap();
        assert_eq!(
            open_ledger_in(&backend, "account-a", &again).unwrap(),
            b"new ledger"
        );
    }

    #[test]
    fn sha256_comparison_is_bounded_and_matches_known_values() {
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let via_module = ConfigurationCryptoNative::sha256_hex("abc".to_owned()).unwrap();
        assert_eq!(via_module, abc);
        assert!(
            ConfigurationCryptoNative::sha256_matches("abc".to_owned(), abc.to_owned()).unwrap()
        );
        assert!(
            ConfigurationCryptoNative::sha256_matches("abc".to_owned(), abc.to_ascii_uppercase())
                .unwrap()
        );
        assert!(
            !ConfigurationCryptoNative::sha256_matches("abd".to_owned(), abc.to_owned()).unwrap()
        );
        assert_eq!(
            ConfigurationCryptoNative::sha256_matches("abc".to_owned(), "zz".to_owned())
                .unwrap_err(),
            "invalid_digest"
        );
        let oversized = "x".repeat(MAX_DIGEST_INPUT_BYTES + 1);
        assert_eq!(
            ConfigurationCryptoNative::sha256_hex(oversized.clone()).unwrap_err(),
            "oversized"
        );
        assert_eq!(
            ConfigurationCryptoNative::sha256_matches(oversized, abc.to_owned()).unwrap_err(),
            "oversized"
        );
    }
}
