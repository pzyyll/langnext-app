# Implementation Plan

**Goal:** Protect configuration files, local Quick Translate history files, configuration recovery and sync keys on Windows and macOS.

**Inputs:** The agreed local transfer and configuration-only sync scope, [storage contracts](2026-12-12-persistence-normalization-plan.md) and the native extension at `b4d45a55`. These interfaces are proposed, not implemented.

**Assumptions:**

- Stage B. This work can start in parallel with normalization. [Local transfer](2026-12-12-configuration-transfer-plan.md) and [Drive sync](2026-12-12-google-drive-sync-plan.md) consume it.
- Each encrypted file uses its own password. Configuration may use plaintext only without credentials. History always uses an encrypted local file. Sync uses a separate password per dataset, even without API keys. Google authorization never replaces this password.
- Use native OS credentials for new long-lived secrets. Do not move existing provider keys, encrypt the live history database or change the local credential stores. File encryption does not protect a compromised host or the data after import.

**Architecture:** Rust owns key material, authenticated encryption and OS credentials. TypeScript supplies a bounded UTF-8 payload and the expected operation. Rust returns authenticated bytes, opaque session handles or fixed error codes. It does not parse application records, read history or make network calls.

**Tech Stack:** NSH native modules, RustCrypto `argon2` and `aes-gcm`, OS randomness via `getrandom`, `zeroize`, `keyring` with native Windows and macOS backends, existing `base64` and `sha2`. Use current stable releases compatible with the pinned toolchain; verify backend features before locking versions.

---

## Protocol decisions

Select the expected purpose from the operation **before** parsing untrusted bytes. The header never chooses a decoder, OS slot or network destination.

| Purpose | Caller and permitted content | Authenticated context |
| --- | --- | --- |
| `file` | Configuration import/export, `.langnext` | Empty |
| `history` | Local Quick Translate history import/export, `.langnext-history` | Empty |
| `sync` | One configuration head, never a file import | Verified account permission ID, LF, reserved Drive file ID |
| `recovery` | One local configuration replacement or undo | Transaction UUID |
| `sync-ledger` | Local sync state, not a Drive payload | Verified account permission ID |

The file extension is a picker constraint, not authentication. A history file renamed to `.langnext` must fail even with the correct password. The inner schemas belong to [local transfer](2026-12-12-configuration-transfer-plan.md).

- Use [RFC 9106, section 4, second profile](https://www.rfc-editor.org/rfc/rfc9106.html#section-4): Argon2id v19, 65,536 KiB, three passes, four lanes, random 16-byte salt, 32-byte output. Use the exact UTF-8 password without trimming or normalization. Reject empty input; require confirmation on creation. Advise a strong unique passphrase. Run one derivation at a time off the UI thread.
- Use AES-256-GCM with an OS-generated 12-byte nonce per seal and a 16-byte tag. Never reuse an encoded package's nonce to encrypt new content. Retry a network write with the original ciphertext, not a new encryption. Fail closed if randomness fails.
- Wire format: one UTF-8 JSON object with exactly `{format:"langnext.sealed", version:1, purpose, profile, salt, nonce, body}`. Use standard padded Base64 for binary fields. Body is ciphertext followed by tag. Reject duplicate keys, unknown fields, noncanonical encoding and incorrect lengths. Parse using a typed Rust struct; do not accept algorithm or KDF costs from input.
- For `file`, `history` and `sync`, use `argon2id-64m-v1`. Generate a fresh salt per file or new sync dataset. All heads of the same dataset use its salt and root key. For `recovery` and `sync-ledger`, use `os-random-v1` with empty salt. Generate independent random 32-byte keys per recovery transaction and per ledger account. Never use an OS profile for exchange.
- Authenticate the header and binding with AES-GCM associated data: ASCII `langnext.sealed:1`, then purpose, profile, encoded salt, encoded nonce and context, each preceded by a four-byte unsigned big-endian byte length. Use UTF-8 and no delimiters inside these fields. Use the context in the table. Rebuild from validated values and caller-supplied context, never from a self-declared owner. Compare the expected purpose before decryption.
- Each configuration file, history file or sync head: at most 3 MiB plaintext and 4.5 MiB encoded, including framing. Check size before buffering, decoding or deriving. For plaintext JSON the 3 MiB limit includes whitespace. Use a separate 16 MiB plaintext cap for each local recovery record or ledger. Account for JSON escaping, both sides of a replacement and pending ciphertext. Reject over-limit recovery before changing settings. Limit one outstanding unlock per session. These are product limits, not Storage capacity estimates.
- For byte comparisons use SHA-256 on the canonical UTF-8 data supplied by the caller. A digest is not an authentication tag. Never publish a password verifier or a digest of raw credentials.

## File map

Register desktop modules in `ext/langnext-native/src/lib.rs` under `langnext-native`. Modify `ext/langnext-native/Cargo.toml` and `ext/langnext-native/Cargo.lock`. Replace the three target-specific `serde_json` declarations with one shared declaration. Add `serde` with derive support. Reuse `base64` and `sha2`. Follow `ext/langnext-native/src/document_files.rs` for unsupported targets and `ext/langnext-native/src/database/mod.rs` for NSH blocking work. Do not edit generated declarations.

| Task | Create | Tests |
| --- | --- | --- |
| 1 | `ext/langnext-native/src/configuration_crypto.rs` | Inline Rust tests in that module |
| 2 | `ext/langnext-native/src/secure_store.rs` | Inline tests and signed desktop smoke checks |
| 3 | `src/platform/configuration-crypto.ts` | `tests/platform/configuration-crypto.test.ts`; extend both Rust modules |

## Seams

Confirm these proposed seams before writing tests. Native tests exercise real cryptography. Substitute only OS credential access in isolated tests, never the cipher or production backend.

- `sealFile / openFile`: require a caller-supplied file kind (`file` or `history`). Verify interoperability, bounds and authentication, not dialogs or application schemas.
- `saveProtected / readProtected / removeProtected`: native-only slot operations. Verify namespace isolation and typed OS failures, not authorization. Do not expose a generic secret reader to TypeScript.
- `createSyncSession / unlockSyncSession / closeSession`, `sealSync / openSync`, `sealRecovery / openRecovery` and `sealLedger / openLedger`: verify purpose, lifetime and context isolation, not sync policy.

## Tasks

Follow `/tdd`. Run each command first with the failing behavior test, then after the minimum change. Repeat per case. A missing module is not a behavioral failure. Commit passing slices locally.

### 1. Authenticate configuration and history files separately

**Files and seam:** Task 1 row, manifest, lock and native registry; `sealFile / openFile`.

- [x] **Red:** Open a known encrypted UTF-8 fixture with the correct password, then flip a body byte. Expect exact original bytes only for the intact file.
- [x] **Green:** Implement the fixed profile, bounded parser and file operations. Use the library’s authenticated decryption and a single authentication-failure result. Do not return plaintext until the tag verifies. Use `blocking` for derivation. Limit concurrency before scheduling, not on the UI thread.
- [x] Add known-answer tests for the KDF and AEAD against published RFC 9106 and NIST vectors. Freeze one envelope fixture independently verified with a second implementation before release. Include non-ASCII passwords and whitespace. Verify two seals differ.
- [x] Seal the same bytes as `file` and `history`. Reject both cross-opens, purpose edits and substitution of an OS or sync record. Confirm that a valid history file opens with a password and no OS credential access.
- [x] Check wrong password, truncated tag, extra fields, invalid Base64 and exact byte limits, including multibyte input. Reject bad structure before expensive work. No test-only nonce controls in the production API.

**Red → green:** `mise run test-native -- configuration_crypto` — the fixture or tamper assertion fails first, then all named tests pass. Check that Cargo ran the intended tests.

### 2. Store only scoped, long-lived secrets

**Files and seam:** Task 2 row, manifest and native registry; protected-store operations.

- [ ] **Red:** Write a test secret for account A. Account B and a different purpose must not retrieve it. A locked backend must not behave like an empty one.
- [ ] **Green:** Restrict the native API to typed slots: recovery key by transaction, Google refresh token by account, remembered sync key by account and dataset salt, installation identity by account, and a separate ledger key by account. Use service `com.langnext` plus a purpose and digest of the identifier. Do not accept arbitrary external service names or storage paths. Select non-roaming local entries. Only native code may read root, ledger or recovery key bytes. The OAuth adapter may request its account's refresh token for the shared HTTP transport.
- [ ] Distinguish absent, unavailable, denied and write failure. Verify replacement before discarding a previous usable binding. Removal is idempotent. Never fall back to Storage, settings files, logs or an in-memory production mock.
- [ ] With approval, test signed Windows and macOS builds with disposable entries: store, restart, retrieve, deny access, remove, verify absence. Do not touch real user secrets.

**Red → green:** `mise run test-native -- secure_store` — slot separation or denied access initially fails, then passes. Record actual platform results separately.

### 3. Bind sync, ledger and recovery records to their owners

**Files and seam:** Task 3 row and both native modules; session and recovery operations.

- [ ] **Red:** A valid head for file A must fail under file B, a second account, or the file-import path. A recovery record must fail under another transaction. An encrypted ledger must fail under another account and the recovery path.
- [ ] **Green:** Use opaque random native session handles. Derive once per unlock. For an existing dataset, authenticate a head before persisting any remembered key. Allow an explicit session-only choice. Use the OS slot only with consent. A file password is never remembered. Return the authenticated salt, not the key, as the dataset identifier. Reserve separate session and storage namespaces for test builds.
- [ ] Generate a new OS-stored key before sealing a recovery plan. Verify it can be reopened before reporting success. Expose transaction-specific cleanup; never remove a key while the transfer journal needs it. Seal and reopen a ledger without a recovery transaction or a sync password. A missing key for an existing ledger is not a new account. Implement bounded SHA-256 comparison support for transfer and sync.
- [ ] Close handles on cancellation, account change, lock and shutdown. Zero native buffers on drop where possible. Have the transfer and sync callers clear password fields immediately after submission. Do not promise that JavaScript strings can be wiped. Map native errors to fixed codes without raw exceptions.

**Red → green:** `mise run test-native -- configuration_crypto`, then `mise run test -- tests/platform/configuration-crypto.test.ts` — wrong-context reads and reuse after close must fail safely; valid reopen succeeds.

## Final validation

- [ ] Run `mise run verify` because this plan changes dependencies. Record the native test counts, signed OS checks and unlock latency on both desktop targets. Never silently lower the KDF cost to pass a performance check.
- [ ] Confirm no password, key, plaintext, translation marker, callback value or raw backend error is logged. Inspect debug output with synthetic markers. The encrypted header must contain no user name, service URL, model or prompt.

## Failure behavior and privacy

Wrong password and modified ciphertext share one authentication error. Unsupported versions and oversized payloads have distinct errors. Never retry as plaintext. Loss of the password and every unlocked or remembered copy means the encrypted data cannot be recovered by Google or Langnext.

## Rollout and risks

Block protected persistence where the OS backend is unavailable. Password-only file encryption and local SQLite history merge remain possible. Applying a configuration replacement requires recoverable local storage. Keep key rotation, account recovery services and migration of existing API keys outside this plan. Before shipping, verify stable library features and review the frozen envelope with a second implementer.

**Open questions:** None for implementation. Treat the format as provisional until independent fixture and cross-platform checks pass.
