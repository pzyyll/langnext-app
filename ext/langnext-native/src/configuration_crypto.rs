//! Authenticated encryption envelopes for portable configuration and local Quick Translate history.
//!
//! The password profile is Argon2id (RFC 9106, second recommended option) with AES-256-GCM.
//! Envelopes are typed, bounded and purpose-bound. No plaintext, password, salt, nonce or key
//! is ever logged.

use std::sync::LazyLock;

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
        }
    }

    fn profile(self) -> &'static str {
        PASSWORD_PROFILE
    }

    fn plaintext_limit(self) -> usize {
        FILE_PLAINTEXT_LIMIT
    }

    fn encoded_limit(self) -> usize {
        FILE_ENCODED_LIMIT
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
    let nonce = decode_canonical(&envelope.nonce)?;
    let body = decode_canonical(&envelope.body)?;
    if salt.len() != SALT_LEN || nonce.len() != NONCE_LEN || body.len() < TAG_LEN {
        return Err("invalid_envelope".to_owned());
    }
    let key = derive_password_key(password, &salt)?;
    decrypt_body(purpose, &envelope, &nonce, &body, &key, context)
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
}
