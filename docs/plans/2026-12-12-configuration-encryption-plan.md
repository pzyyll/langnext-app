# Implementation Plan

**Goal:** Protect portable configurations, local recovery data and sync keys on Windows and macOS.

**Inputs:** The request for encrypted transfer and cloud sync, [persistence normalization](2026-12-12-persistence-normalization-plan.md), and the native extension at `d2c674ba`. All new interfaces below are proposals.

**Assumptions:**

- Plan 1 of 3. This work can start in parallel with normalization. [Local transfer](2026-12-12-configuration-transfer-plan.md) and [Drive sync](2026-12-12-google-drive-sync-plan.md) consume it.
- A file uses its own password. Sync uses a separate password per dataset, even when the user excludes API keys. Google authorization never substitutes for this password.
- Use native OS credentials for new long-lived secrets. Do not silently migrate existing provider keys out of NSH Storage. Encryption protects the package, not a compromised host or existing local records.

**Architecture:** Rust owns the key material, authenticated encryption and OS credential access. TypeScript supplies bounded UTF-8 payloads and receives opaque session handles or typed errors. The crypto layer never parses application configuration or makes network calls.

**Tech Stack:** NSH native modules, RustCrypto `argon2` and `aes-gcm`, OS randomness via `getrandom`, `zeroize`, `keyring` with native Windows and macOS backends, existing `base64` and `sha2`. Use current stable releases compatible with the pinned toolchain; verify backend features before locking versions.

---

## Protocol decisions

- Use [RFC 9106, section 4, second profile](https://www.rfc-editor.org/rfc/rfc9106.html#section-4): Argon2id v19, 65,536 KiB, three passes, four lanes, random 16-byte salt, 32-byte output. Use the exact UTF-8 password without trimming or normalization. Reject empty input; require confirmation on creation. Advise a strong unique passphrase. Run one derivation at a time off the UI thread.
- Use AES-256-GCM with an OS-generated 12-byte nonce per seal and a 16-byte tag. Never reuse an encoded package's nonce to encrypt new content. Retry a network write with the original ciphertext, not a new encryption. Fail closed if randomness fails.
- Wire format: one UTF-8 JSON object with exactly `{format:"langnext.sealed", version:1, purpose, profile, salt, nonce, body}`. Use standard padded Base64 for binary fields. Body is ciphertext followed by tag. Reject duplicate keys, unknown fields, noncanonical encoding and incorrect lengths. Parse using a typed Rust struct; do not accept algorithm or KDF costs from input.
- For `file` and `sync`, profile is `argon2id-64m-v1`. Generate a fresh salt per file or new sync dataset. All heads of the same dataset use its salt and root key. For `recovery`, use profile `os-random-v1`, a fresh random 32-byte key per journal transaction, and an empty salt. Never use this profile for exchange.
- Authenticate the header and binding with AES-GCM associated data: ASCII `langnext.sealed:1`, then purpose, profile, encoded salt, encoded nonce and context, each preceded by a four-byte unsigned big-endian byte length. Use UTF-8 and no delimiters inside these fields. Context is empty for files; for sync it is the verified Drive permission ID, a newline and the Drive file ID; for recovery it is the transaction UUID. Rebuild from validated values and caller-supplied context, never from a self-declared owner. Compare the expected purpose before decryption.
- Public files and sync heads: at most 3 MiB plaintext and 4.5 MiB encoded, including framing. Check size before buffering, decoding or deriving. For plaintext JSON the 3 MiB limit includes whitespace. Use a separate 16 MiB plaintext cap for local recovery, which can contain both old and new escaped records. Reject over-limit recovery before changing settings. Limit one outstanding unlock per session. These are product limits, not Storage capacity estimates.
- For byte comparisons use SHA-256 on the canonical UTF-8 data supplied by the caller. A digest is not an authentication tag. Never publish a password verifier or a digest of raw credentials.

## File map

All paths below are relative to the repository. Register native exports in `ext/langnext-native/src/lib.rs`. Modify `ext/langnext-native/Cargo.toml` and its `Cargo.lock`. Make `serde_json` available to the desktop modules without duplicate target declarations; add `serde` with derive support. Use the same unsupported-platform pattern as `ext/langnext-native/src/document_files.rs`.

| Task | Create | Tests |
| --- | --- | --- |
| 1 | `ext/langnext-native/src/configuration_crypto.rs` | Inline Rust tests in that module |
| 2 | `ext/langnext-native/src/secure_store.rs` | Inline tests and signed desktop smoke checks |
| 3 | `src/platform/configuration-crypto.ts` | `src/platform/configuration-crypto.test.ts`; extend both Rust modules |

## Seams

Confirm these proposed seams before writing tests. Native tests exercise real cryptography. Substitute only OS credential access in isolated tests, never the cipher or production backend.

- `sealFile / openFile`: verify interoperability and rejection, not file dialogs.
- `saveProtected / readProtected / removeProtected`: verify namespace isolation and typed OS failures, not authorization.
- `createSyncSession / unlockSyncSession / closeSession`, `sealSync / openSync`, `sealRecovery / openRecovery`: verify purpose, lifetime and context isolation, not cloud policy.

## Tasks

Run each command first with the failing behavior test, then after the minimum change. Repeat per case. A missing module is not a behavioral failure. Commit passing slices locally.

### 1. Seal and authenticate one portable file

**Files and seam:** Task 1 row, manifest, lock and native registry; `sealFile / openFile`.

- [ ] **Red:** Open a known encrypted UTF-8 fixture with the correct password, then flip a body byte. Expect exact original bytes only for the intact file.
- [ ] **Green:** Implement the fixed profile, bounded parser and file operations. Use the library’s authenticated decryption and a single authentication-failure result. Do not return plaintext until the tag verifies. Use a vetted worker mechanism consistent with the native extension.
- [ ] Add known-answer tests for the KDF and AEAD against published RFC 9106 and NIST vectors. Freeze one envelope fixture independently verified with a second implementation before release. Include non-ASCII passwords and whitespace. Verify two seals differ.
- [ ] Check wrong password, altered purpose, truncated tag, extra fields, invalid Base64 and large lengths. Reject bad structure before expensive work. No test-only nonce controls in the production API.

**Red → green:** `mise run test-native -- configuration_crypto` — the fixture or tamper assertion fails first, then all named tests pass. Check that Cargo ran the intended tests.

### 2. Store only scoped, long-lived secrets

**Files and seam:** Task 2 row, manifest and native registry; protected-store operations.

- [ ] **Red:** Write a test secret for account A. Account B and a different purpose must not retrieve it. A locked backend must not behave like an empty one.
- [ ] **Green:** Restrict the native API to typed slots: recovery key by transaction, Google refresh token by account, remembered sync key by account and dataset salt, and installation identity by account. Use service `com.langnext` plus a purpose and digest of the identifier. Do not accept arbitrary external service names or storage paths. Select non-roaming local entries.
- [ ] Distinguish absent, unavailable, denied and write failure. Verify replacement before discarding a previous usable binding. Removal is idempotent. Never fall back to Storage, settings files, logs or an in-memory production mock.
- [ ] With approval, test signed Windows and macOS builds with disposable entries: store, restart, retrieve, deny access, remove, verify absence. Do not touch real user secrets.

**Red → green:** `mise run test-native -- secure_store` — slot separation or denied access initially fails, then passes. Record actual platform results separately.

### 3. Bind sync and recovery to their owners

**Files and seam:** Task 3 row and both native modules; session and recovery operations.

- [ ] **Red:** A valid head for file A must fail under file B, a second account, or the file-import path. A recovery record must fail under another transaction.
- [ ] **Green:** Use opaque random native session handles. Derive once per unlock. For an existing dataset, authenticate a head before persisting any remembered key. Allow an explicit session-only choice. Use the OS slot only with consent. A file password is never remembered. Return the authenticated salt, not the key, as the dataset identifier. Reserve separate session and storage namespaces for test builds.
- [ ] Generate a new OS-stored key before sealing a recovery plan. Verify it can be reopened before reporting success. Expose transaction-specific cleanup; never remove a key while the transfer journal needs it. Implement bounded SHA-256 comparison support for the next two plans.
- [ ] Close handles on cancellation, account change, lock and shutdown. Zero native buffers on drop where possible. Clear password fields immediately after submission. Do not promise that JavaScript strings can be wiped. Map native errors to fixed codes without raw exceptions.

**Red → green:** `mise run test-native -- configuration_crypto`, then `mise run test-file -- src/platform/configuration-crypto.test.ts` — wrong-context reads and reuse after close must fail safely; valid reopen succeeds.

## Final validation

- [ ] Run `mise run verify` because this plan changes dependencies. Record the native test counts, signed OS checks and unlock latency on both desktop targets. Never silently lower the KDF cost to pass a performance check.
- [ ] Confirm no password, key, plaintext, callback value or raw backend error is logged. Inspect debug output with synthetic markers. The encrypted header must contain no user name, service URL, model or prompt.

## Failure behavior and privacy

Wrong password and modified ciphertext share one authentication error. Unsupported versions and oversized payloads have distinct errors. Never retry as plaintext. Loss of the password and every unlocked or remembered copy means the encrypted data cannot be recovered by Google or Langnext.

## Rollout and risks

Block protected persistence where the OS backend is unavailable. Password-only file encryption remains possible; applying an import still requires recoverable local storage. Keep key rotation, account recovery services and migration of existing API keys outside this plan. Before shipping, verify stable library features and review the frozen envelope with a second implementer.

**Open questions:** None for implementation. Treat the format as provisional until independent fixture and cross-platform checks pass.
