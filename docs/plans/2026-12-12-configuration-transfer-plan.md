# Implementation Plan

**Goal:** Export a readable or password-protected configuration and replace portable settings with preview, consent and crash recovery.

**Inputs:** [Persistence normalization](2026-12-12-persistence-normalization-plan.md) and [configuration encryption](2026-12-12-configuration-encryption-plan.md). Both are planned, not implemented at `d2c674ba`. Finish both before this plan.

**Assumptions:**

- Plan 2 of 3. Windows and macOS first. V1 replaces the full portable configuration, not selected subgraphs. No per-item merge, old-format migration or whole-directory restore.
- Plain JSON excludes credentials. Users can select encryption without secrets or explicitly include supported credentials in an encrypted file. No OS permissions, trusted HTTP decisions, document upload consent, Anki bindings, history, downloaded files, OAuth tokens or sync state travel.
- Apply a confirmed change on the next full launch. A tray hide is not a restart. Never terminate ongoing work or reload a subset of live stores.

**Architecture:** File and [Drive](2026-12-12-google-drive-sync-plan.md) callers share one payload validator, preview and recovery process. Domain owners construct local records from validated portable values plus retained device data. A separate encrypted journal protects changes to NSH Storage; SQLite does not make those writes transactional.

**Tech Stack:** Existing TS stores, NSH Storage and test runner, Rust native extension, existing desktop `rfd`, `rusqlite`, the Plan 1 crypto bridge and typed JSON parsing.

---

## Contracts

### Format and ownership

- `.json`: UTF-8 `{ format: "langnext.config", version: 1, configuration: ConfigurationV1 }` only. A `credentials` property, even an empty one, is invalid here. Use two-space indentation and a final newline. Never include raw local records or storage keys.
- `.langnext`: Plan 1 `file` envelope. Its authenticated plaintext is the same object with an optional `credentials` array. Reject a file whose extension, purpose or structure disagrees. Never retry a failed encrypted read as JSON. Share the inner payload with sync; keep filename, timestamps, vectors and account data outside it.
- Enforce Plan 1 byte bounds before reading, then again on decoded payloads. Reject invalid UTF-8, trailing data, duplicate JSON names at any depth, unexpected fields, non-finite or unsafe numbers, invalid IDs and prototype keys. Limit nesting to 32 levels, above all v1 records. Use a recursive duplicate-detecting serde visitor before converting to a JS object. Reconstruct typed values, not object spreads from untrusted data.
- Use the preceding plan's field validators, registration checks, language rules, stable order and reference graph. Inbound data is stricter than local capture: reject even stale optional references rather than silently rewriting submitted data. Reject unknown providers, incompatible protocols, unsafe URL components, duplicate IDs and invalid model overrides. Never probe an endpoint, execute a template, or fetch a catalog during preview or restore.
- Assume approved text fields may contain private data. Warn before plaintext export. Do not claim detection of user-entered secrets in prompts, names or path segments.

### Credential rules

A credential entry is a discriminated record with an owner and typed value. Owner identity is provider ID, preset ID plus engine kind, or capability plus channel ID. Bind entries to the validated target in the same package. Use `{ kind: "provider", id, key }`, `{ kind: "preset", id, engine, value }` or `{ kind: "channel", capability, id, fields }`. Sort the array by kind, capability (empty when absent), ID and engine, and field names by code unit. Reject duplicate, dangling, unsupported or wrongly typed entries.

| Owner | Allowed value | Local binding rule |
| --- | --- | --- |
| AI provider | One API key | Provider ID, provider type, protocol and exact normalized effective endpoint, including path, must match. |
| DeepL, Google Cloud, DeepLX preset | API key or DeepLX token | Match preset ID and engine. Include normalized endpoint for DeepLX. |
| Credential-bearing capability | Only declared credential fields | Match capability, channel ID and destination settings, including Azure region. No arbitrary field bag. |

- Explicit inclusion collects only credentials of portable owners, using their stores. A declared binding that cannot be read fails the operation. Missing optional credentials are not errors. No physical vault reference, secret prefix, access token, keyring slot or local consent is a valid owner.
- An absent `credentials` property means **not transferred**. A present array is authoritative for incoming owners, including when it is empty. Retire bindings of removed owners only as an explicit previewed consequence of replacement. Preserve an existing binding only after exact owner and destination match. A changed target never inherits an old key. For an explicit encrypted set, preview every replacement and removal and require separate consent. Generate new local references; never trust incoming storage addresses. Prevent stale provider keys at reused IDs from becoming readable.
- Existing service credentials still use the application's current local stores. Explain this before restoring keys. Never market this as OS protection of all stored API keys.

## File map and seams

Brace lists expand to individual paths. New functions are proposals. Confirm public test boundaries before coding. Paths under `src/features/configuration/` from normalization are prerequisites.

| Step and public seam | Create | Modify or reuse | Tests |
| --- | --- | --- | --- |
| 1. `decodePayload / encodePayload` | `src/features/configuration/payload.ts`, `ext/langnext-native/src/configuration_json.rs` | Modify `ext/langnext-native/src/lib.rs`; reuse normalization's `snapshot.ts`, `references.ts` and owner codecs | `src/features/configuration/payload.test.ts`, inline native tests |
| 2. `collectCredentials / planBindings` | `src/features/configuration/credentials.ts` | Modify `src/features/{models,presets}/store.ts`; reuse `src/framework/integrations/{contracts,credential-vault,channel-collection}.ts` | `src/features/configuration/credentials.test.ts` |
| 3. `exportConfiguration / inspectFile` | `src/platform/configuration-files.ts`, `src/features/configuration/files.ts`, `ext/langnext-native/src/configuration_files.rs` | Modify native `lib.rs`; reuse `ext/langnext-native/src/document_files.rs` and `src/platform/configuration-crypto.ts` | `src/features/configuration/files.test.ts`, inline native tests |
| 4. `previewReplacement` | `src/features/configuration/replacement.ts` | Modify the owner codecs and stores in the normalization file map; see binding files below | `src/features/configuration/replacement.test.ts` |
| 5. `stageReplacement / recoverReplacement` | `src/features/configuration/recovery.ts`, `ext/langnext-native/src/configuration_journal.rs` | Modify native `lib.rs`, `src/app/startup.tsx`, `src/framework/configuration-access.ts`; reuse `ext/langnext-native/src/database/mod.rs` | `src/features/configuration/recovery.test.ts`, inline native tests, `App.test.tsx` |
| 6. Settings → Configuration | `src/features/settings/configuration-section.tsx` | Modify `src/features/settings/page.tsx`, `src/app/startup-error.tsx`, `locales/{en,zh-CN}.yml`, `docs/development.md` | `src/features/settings/configuration-section.test.tsx` |

The payload seam tests structure, not OS access. The binding seam tests destination isolation, not availability. File tests cover picker outcomes and bytes. Preview tests cover the real stored graph. Recovery tests cover interruption, not cloud consistency. Settings tests cover consent and user-visible outcomes.

## Tasks

Run each stated command before and after implementing its failing behavior. Confirm a behavior failure, not a missing import. Repeat one case at a time. Use injected storage and picker ports for faults, real codecs and encryption for round trips. Commit passing slices locally.

### 1. Define one strict inbound payload

**Files and seam:** Row 1.

- [ ] **Red:** Round-trip a valid snapshot with two ordered fallback models and a Unicode prompt. Change only its card template to an unknown ID. Expect rejection, not the local reader's fallback.
- [ ] **Green:** Implement the two structural modes above. Extract shared checks from normalization instead of casting input to `ConfigurationV1`. Verify nested duplicate names before any ordinary JSON parse can discard them. Strictly validate encoded output too.
- [ ] Reject an unsupported version, an undeclared secret field inside a channel, a broken provider edge and a duplicate ID. Return fixed section and error codes, not raw values or native diagnostics.

**Red → green:** `mise run test-native -- configuration_json` and `mise run test-file -- src/features/configuration/payload.test.ts` — ambiguous or broken input first passes incorrectly, then fails without side effects.

### 2. Make credential transfer explicit

**Files and seam:** Row 2. Extend `src/framework/configuration-access.ts` so owner saves and secret reads share the normalization generation check.

- [ ] **Red:** Reuse a provider ID with a different URL path. Expect no local key binding. Changing a DeepLX endpoint or Azure region must have the same result.
- [ ] **Green:** Implement the owner table. Add narrow owner reads where they are private. Gather the snapshot and optional credentials under one generation check, including secret-only edits. Disable generic key enumeration. A credentials-off export must never call a credential reader.
- [ ] Round-trip the Baidu field pair, one provider key and a preset token. Reject an injected OAuth entry, mismatched owner, extra field and unreadable declared binding. Never expose credential text in a preview or issue.

**Red → green:** `mise run test-file -- src/features/configuration/credentials.test.ts` — a mismatched destination first reuses a binding, then cannot.

### 3. Deliver local export and inspection

**Files and seam:** Row 3.

- [ ] **Red:** Cancel save or choose an existing file. Expect no overwrite, no truncated file and no success notification.
- [ ] **Green:** Use system dialogs restricted to the two formats. Reuse the bounded read and complete-file publication pattern, not the document extension list. Keep paths inside the native picker operation. Apply the 3 MiB limit to JSON and the 4.5 MiB limit to encrypted files. Never write a plaintext temporary copy for encrypted export. Remove incomplete temporary output.
- [ ] Default to JSON without credentials. Including credentials forces encryption. Seal after validation; inspect only after bounded read and authentication. A wrong password, tampering or mismatched format leaves storage unchanged. Drop transient secrets on cancel or close.

**Red → green:** `mise run test-native -- configuration_files` and `mise run test-file -- src/features/configuration/files.test.ts` — cancellation and collision assertions pass, as do JSON, encrypted-only and encrypted-with-keys round trips.

### 4. Reconstruct local records without activating unsafe routes

**Files and seam:** Row 4. Also modify `src/features/presets/{types,validation,draft,store}.ts`, `src/features/document-translation/session.ts`, `src/features/quick-translate/translate.ts`, `src/features/models/store.ts` and `src/framework/integrations/channel-collection.ts` where readiness is checked.

- [ ] **Red:** Import a credential-free DeepL preset on an empty device. It must remain visible and editable, survive reloading, and be unable to start a request. Today a missing required reference fails stored validation.
- [ ] **Green:** Allow a nullable local reference for restored DeepL and Google Cloud presets. Update the normalization reader to recognize this new local state; a non-null malformed reference still fails. Narrow it before lookup, removal and document eligibility. Keep normal editor validation for new keys. Persist requested enablement in `enabled`. Check local credential readiness before execution rather than writing a disabled flag back into the portable snapshot. For restored channels with settings but missing keys, keep settings and block execution until credentials are supplied. Use existing credential requirements; do not demand keys from genuinely keyless integrations.
- [ ] Reconstruct provider order, revisions and timestamps locally. Preserve IDs. Use provider protocol or explicit override for model routing, existing model defaults and locally available facts for metadata. Use the existing `active` state for newly restored model definitions with `lastSeenAt: null`, not a fabricated discovery timestamp. Preserve compatible local facts only for the same provider target and model key. Preserve disabled, unreferenced discovery inventory only for unchanged providers without ID or key collisions.
- [ ] Preserve excluded fields: double copy, matching card collapse states, local OCR choice, OS preferences and local-only channels. Insert retained local channels at their old indexes in order, clamped to the new length. Never overwrite unrelated keys. Reset trust for changed endpoints and document uploads. Flag new custom endpoints, loopback routes, automatic sending, enabled services and credential changes in preview. Require local consent before routing data; no network tests on apply.
- [ ] Return counts by section for additions, changes, removals, pending credentials and local exclusions. Show affected destinations and consequences without secrets. Keep write entries private. Bind the approval to the parsed proposal and the current affected records, including local credential bindings. Reject a changed baseline, duplicate IDs, a failed read or another pending restore.

**Red → green:** `mise run test-file -- src/features/configuration/replacement.test.ts` — a missing credential first loses the preset or makes it runnable, then preserves it safely. Run `mise run test-file -- src/features/presets` and `mise run test-file -- src/features/document-translation/session.test.ts` for normal edit and upload behavior.

### 5. Apply at startup with a recoverable journal

**Files and seam:** Row 5.

- [ ] **Red:** Fail the second Storage write, simulate termination, reopen twice and verify the original keys, including absent values and secrets. No feature may observe a half-restored graph.
- [ ] **Green:** Store a single active transaction in a separate `configuration-recovery.sqlite3` under the app data directory. Use the existing database opening pattern, not the history schema. Persist only UUID, state and authenticated ciphertext. Include original values or explicit absence, proposed changes, expected portable result and origin inside the envelope. Allow only owner-generated addresses. Never accept a key list from a file.
- [ ] On approval, recapture affected values under the write guard. Persist and verify a sealed `prepared` entry before acknowledging staging. No live configuration writes. On next launch, register integrations and run recovery before any affected store, window, worker or sync starts. Compare all expected values; if stale, cancel the proposal with a review-required result. Do not overwrite intervening edits.
- [ ] Persist `applying` before the first mutation. Apply only the approved changes. Read back the exact written values and normalized projection. Commit a durable `committed` marker only after verification. On failure or restart in `applying`, remove only affected new values to free quota, then restore the originals, including absent keys, and verify. Repeat safely if rollback itself stops.
- [ ] A committed transaction never replays its writes. Retain one encrypted previous state for local undo. Undo uses the same checked preview and journal, refuses stale state and is a new local edit. Release superseded keys only after their journal record is durably retired. A lost key, damaged active journal or failed rollback blocks affected startup with retry; never clear Storage or ignore a pending recovery.
- [ ] Expose a durable, idempotent completion receipt with transaction ID and origin for Plan 3. A staged import is not a completed sync. Keep pending proposals cancellable before application. Never rely on Storage providing a multi-key transaction.

**Red → green:** `mise run test-native -- configuration_journal`, `mise run test-file -- src/features/configuration/recovery.test.ts`, `mise run test-file -- App.test.tsx` — test interruption at every state transition, full quota, changed baseline, missing key, undo and successful restart. Confirm no rollback after commit.

### 6. Expose transfer and recovery in Settings

**Files and seam:** Row 6. Reuse `src/components/ui/{input,dialog,button,card}.tsx` and existing navigation guards.

- [ ] **Red:** From Settings, inspect an encrypted file, cancel preview, then confirm on a second attempt. Only confirmation may stage a replacement.
- [ ] **Green:** Add a Configuration section with export, import and available recovery actions. Show password confirmation only on creation, mask inputs, default credentials off and disable duplicate submissions. Show irreversible effects, credential storage limits, restart requirement, pending state and cancellation. Offer exit only after existing work and unsaved-change guards permit it.
- [ ] Use `t()` for both locales, including errors and accessibility labels. Check keyboard navigation, focus return, light and dark themes and reduced motion. Document format boundaries, activation and recovery, not passwords or sample credentials.

**Red → green:** `mise run test-file -- src/features/settings/configuration-section.test.tsx` — preview initially stages too soon or is unavailable, then cancellation and confirmation behave differently.

## Final validation

- [ ] Run `mise run verify-fast`, then `mise run test`. If dependencies or packaging change, use `mise run verify` instead. Run `node .mise/scripts/generate-dictionary-validator.mjs --check` if validator inputs change.
- [ ] On disposable Windows and macOS profiles, perform both transfer directions with synthetic data. Check picker cancellation, existing output, Unicode paths, restart, undo, missing credentials, undeclared fields, quota failure and recovery. Verify no external requests originate from transfer. Check logs and temporary files for markers. Do not use real user data.

## Failure behavior, privacy and rollout

Allow only one pending operation, including undo. Keep the active profile intact on every preflight failure. Errors identify only the operation, section and recovery action. Never log files, secrets, URLs, text or journal bytes. Ship file transfer independently of Drive. Do not silently discard an unreadable existing configuration to make a restore proceed. Manual recovery of a corrupt installation is outside v1.

**Open questions:** None for the proposed scope. Full replacement and next-launch activation are explicit v1 constraints, not live merge or background hot reload.
