# Implementation Plan

**Goal:** Export and replace portable configuration with recovery, and export and merge Quick Translate history without sending it online.

**Inputs:** [Persistence normalization](2026-12-12-persistence-normalization-plan.md) and [configuration encryption](2026-12-12-configuration-encryption-plan.md). The baseline is `b4d45a55`. Complete stages A and B first. The user selected whole-configuration replacement, local history merge and configuration-only sync.

**Assumptions:**

- Stage C. Windows and macOS first. Replace the complete portable configuration, not selected subgraphs. Do not migrate old exchange formats or restore a whole directory.
- Plain JSON excludes credentials. Users can select encryption without secrets or explicitly include supported credentials in an encrypted file. Configuration never includes OS permissions, HTTP trust, document upload consent, Anki bindings, history, downloaded files, OAuth tokens or sync state.
- Apply a confirmed configuration change on the next full launch. Hiding a window in the tray is not a restart. Never terminate ongoing work or reload a subset of live stores.
- Use separate files and commands for configuration and history. History is sensitive, so require a file password. Merge it immediately in one SQLite transaction. No combined file, cross-store transaction, image or document records, attachments or cloud history.

**Architecture:** Local configuration and [Drive](2026-12-12-google-drive-sync-plan.md) share one payload validator, preview and recovery process. An encrypted journal protects multi-key NSH Storage changes. History uses the same bounded file and encryption primitives, but a separate schema and the existing native history database.

**Tech Stack:** Existing TS stores, NSH Storage and test runner, Rust native extension, existing desktop `rfd`, `rusqlite`, the stage B crypto bridge and typed JSON parsing.

---

## Contracts

| Operation | Reads | Effect on approval |
| --- | --- | --- |
| Configuration export | Stage A snapshot and, only when selected, supported credentials | One new file. No local changes. |
| Configuration import | Validated configuration and affected local records | Stage one replacement. Apply, verify or roll back on full launch. |
| Quick Translate export | Selected committed actions only | One new encrypted history file. No credential, configuration or network access. |
| Quick Translate import | Authenticated history and the current retained actions | Merge once, verify and commit immediately. No restart, configuration undo or sync receipt. |

### Configuration format and ownership

- `.json`: UTF-8 `{ format: "langnext.config", version: 1, configuration: ConfigurationV1 }` only. A `credentials` property, even an empty one, is invalid here. Use two-space indentation and a final newline. Never include raw local records or storage keys.
- `.langnext`: stage B `file` envelope. Its authenticated plaintext is the same object with an optional `credentials` array. Reject a file whose extension, purpose or structure disagrees. Never retry a failed encrypted read as JSON. Share the inner payload with sync; keep filename, timestamps, vectors and account data outside it.
- Enforce stage B byte bounds for both file types before reading, then again on decoded payloads. Reject invalid UTF-8, trailing data, duplicate JSON names at any depth, unexpected fields, non-finite or unsafe numbers, invalid IDs and prototype keys. Limit nesting to 32 levels, above all v1 records. Use a recursive duplicate-detecting serde visitor before converting to a JS object. Reconstruct typed values, not object spreads from untrusted data.
- Use stage A's field validators, registration checks, language rules, stable order and reference graph. Inbound data is stricter than local capture: reject even stale optional references rather than silently rewriting submitted data. Reject unknown providers, incompatible protocols, unsafe URL components, duplicate IDs and invalid model overrides. Never probe an endpoint, execute a template, or fetch a catalog during preview or restore.
- Assume approved text fields may contain private data. Warn before plaintext export. Do not claim detection of user-entered secrets in prompts, names or path segments.

### Local history format and merge

- `.langnext-history`: stage B `history` envelope only. Its UTF-8 plaintext is exactly `{format:"langnext.quickHistory", version:1, actions:[...]}`. Apply the same strict JSON checks. Count the entire inner object against 3 MiB and the complete sealed file against 4.5 MiB. No plaintext history path. Choose the expected kind in the command, not from the file. Reject a mixed payload even after successful authentication.
- Use the stage A `HistorySnapshot` fields: `{id, sourceText, results}`. Each saved result is `{position, presetName, sourceLanguage, targetLanguage, text}`. Require nonempty selections, unique action UUIDs as produced by `beginHistoryAction`, strings for text and preset names, valid concrete language IDs, and at least one result per action. Positions are unique unsigned 32-bit integers in increasing order, with gaps allowed. Preserve text, whitespace, Unicode and historical preset names exactly. Never resolve a name against current presets.
- Use `isLanguageId` from `src/framework/languages.ts` for result languages. The source supplies newest-first order. Do not infer a timestamp from IDs or compare local SQLite sequence numbers across devices. Use the native retention limit (currently 30) for the maximum actions in one package. Reject an invalid row, duplicate action ID, duplicate card position or oversized selection as a unit. Offer a smaller selection on export. Never truncate text or silently drop cards.
- Match by action ID only. Skip an exact match without moving it. Same ID with any different field or additional card is a conflict: keep the local action, list it separately and require acknowledgment to skip it or cancel. Do not combine result sets. Different IDs with the same text are different actions.
- Place new actions as one newest-first group before the unchanged local order. Preview added, identical, conflicting and displaced actions, including which oldest local actions would leave the retained list. Require separate approval for displacement; otherwise reduce the selection or cancel. Bind approval to the selected bytes, ordered local content and consequences. Recompute on any change. Never apply a stale preview.
- Example: local `[A, B]`, incoming `[C, A]` with identical A → `[C, A, B]`. Reimport adds nothing. At 30 local actions, two new IDs require approval to displace exactly the two oldest local actions. Configuration undo does not reverse this merge.

### Credential rules

A credential entry is a discriminated record with an owner and typed value. Owner identity is provider ID, preset ID plus engine kind, or capability plus channel ID. Bind entries to the validated target in the same package. Use `{ kind: "provider", id, key }`, `{ kind: "preset", id, engine, value }` or `{ kind: "channel", capability, id, fields }`. Sort the array by kind, capability (empty when absent), ID and engine, and field names by code unit. Reject duplicate, dangling, unsupported or wrongly typed entries.

| Owner | Allowed value | Local binding rule |
| --- | --- | --- |
| AI provider | One API key | Provider ID, `presetId`, `defaultApi`, effective model routing and exact normalized effective endpoint, including path, must match. |
| DeepL, Google Cloud, DeepLX preset | API key or DeepLX token | Match preset ID and engine. Include normalized endpoint for DeepLX. |
| Credential-bearing capability | `apiKey` for Google Cloud detection, OCR and TTS, or Azure TTS; both `apiKey` and `secretKey` for Baidu OCR | Match capability, channel ID and destination settings, including Azure region. Reject partial pairs and undeclared fields. |

- Explicit inclusion collects only credentials of portable owners, using their stores. A declared binding that cannot be read fails the operation. Missing optional credentials are not errors. No physical vault reference, secret prefix, access token, keyring slot or local consent is a valid owner.
- An absent `credentials` property means **not transferred**. A present array is authoritative for incoming owners, including when it is empty. Retire bindings of removed owners only as an explicit previewed consequence of replacement. Preserve an existing binding only after exact owner and destination match. A changed target never inherits an old key. For an explicit encrypted set, preview every replacement and removal and require separate consent. Generate new local references; never trust incoming storage addresses. Prevent stale provider keys at reused IDs from becoming readable.
- Existing service credentials still use the application's current local stores. Explain this before restoring keys. Never market this as OS protection of all stored API keys.

## File map and seams

Brace lists expand to individual paths. New functions are proposals. Confirm public test boundaries before coding. Stage A supplies the owner codecs, snapshot, access guard and `readQuickHistory`. Stage B supplies the crypto bridge.

| Step and public seam | Create | Modify or reuse | Tests |
| --- | --- | --- | --- |
| 1. `decodePayload / encodePayload` | `src/features/configuration/payload.ts`, `ext/langnext-native/src/configuration_json.rs` | Modify `ext/langnext-native/src/lib.rs`; reuse normalization's `snapshot.ts`, `references.ts` and owner codecs | `tests/features/configuration/payload.test.ts`, inline native tests |
| 2. `collectCredentials / planBindings` | `src/features/configuration/credentials.ts` | Modify `src/features/{models,presets}/store.ts`; reuse `src/framework/integrations/{contracts,credential-vault,channel-collection}.ts` | `tests/features/configuration/credentials.test.ts` |
| 3. `exportConfiguration / inspectFile` (configuration) | `src/platform/configuration-files.ts`, `src/features/configuration/files.ts`, `ext/langnext-native/src/configuration_files.rs` | Modify native `lib.rs`; reuse `ext/langnext-native/src/document_files.rs` and `src/platform/configuration-crypto.ts` | `tests/features/configuration/files.test.ts`, inline native tests |
| 4. `previewReplacement` | `src/features/configuration/replacement.ts` | Modify the owner codecs and stores in the normalization file map; see binding files below | `tests/features/configuration/replacement.test.ts` |
| 5. `stageReplacement / recoverReplacement` | `src/features/configuration/recovery.ts`, `ext/langnext-native/src/configuration_journal.rs` | Modify native `lib.rs`, `src/app/startup.tsx`, `src/framework/configuration-access.ts`; reuse `ext/langnext-native/src/database/mod.rs` | `tests/features/configuration/recovery.test.ts`, inline native tests, `tests/App.test.tsx` |
| 6. `exportQuickHistory / inspectQuickHistory` | `src/features/quick-translate/history-transfer.ts` | Reuse stage A's `src/features/quick-translate/history.ts`, the strict JSON reader and the two platform bridges. Extend `src/platform/configuration-files.ts` and `ext/langnext-native/src/configuration_files.rs` for the history extension. | `tests/features/quick-translate/history-transfer.test.ts`, inline file tests |
| 7. `previewHistoryMerge / mergeQuickHistory` | None | Extend `src/features/quick-translate/{history,history-transfer}.ts` and `ext/langnext-native/src/translation_history.rs`; reuse `ext/langnext-native/src/database/mod.rs` | Inline history tests, extend `tests/features/quick-translate/history-transfer.test.ts` and `tests/app/quick-translate.test.tsx` |
| 8. Settings → Configuration and data | `src/features/settings/configuration-section.tsx` | Modify `src/features/settings/page.tsx`, `src/app/startup-error.tsx`, `locales/{en,zh-CN}.yml`, `docs/development.md` | `tests/features/settings/configuration-section.test.tsx`, extend `tests/features/settings/settings.test.tsx` |

The payload seam tests structure, not OS access. The binding seam tests destination isolation, not availability. File tests cover picker outcomes and bytes. Preview tests cover the real stored graph. Recovery tests cover interruption, not cloud consistency. History tests cover the file boundary, stable IDs, retention and rollback, not active translations. Settings tests cover consent and user-visible outcomes.

## Tasks

Follow `/tdd`. Run each stated command before and after implementing its failing behavior. Confirm a behavior failure, not a missing import. Repeat one case at a time. Use injected storage and picker ports for faults, real codecs and encryption for round trips. Commit passing slices locally.

### 1. Define one strict configuration payload

**Files and seam:** Row 1.

- [x] **Red:** Round-trip a valid snapshot with two ordered fallback models, distinct `thinkingLevelsByModelId` selections and a Unicode prompt. Change only its card template to an unknown ID. Expect rejection, not the local reader's fallback.
- [x] **Green:** Implement the plaintext and encrypted configuration modes. Extract shared checks from normalization instead of casting input to `ConfigurationV1`. Verify nested duplicate names before any ordinary JSON parse can discard them. Validate encoded output too. Reuse this native JSON reader for history and the complete sync head, before extracting any nested payload.
- [x] Round-trip `defaultApi`, `apiOverride`, `keepWhenUnused`, capability flags, nullable limits, a disabled custom thinking map with explicit nulls and sparse per-model choices in both presets and channels. Use `src/modules/ai/runtime/{pi-model,thinking-levels}.ts` for the model-specific rules. Reject an orphan selection, invalid mapping or an item that stage A would filter out. Do not silently sanitize incoming choices. Validate IDs by owner before building any local address. Never accept a credential reference or a physical key from the payload.
- [x] Reject a history field, unsupported version, undeclared secret inside a channel, broken provider edge or duplicate ID. Return fixed section and error codes, not raw values or native diagnostics.

**Red → green:** `mise run test-native -- configuration_json` and `mise run test -- tests/features/configuration/payload.test.ts` — ambiguous or broken input first passes incorrectly, then fails without side effects.

### 2. Make credential transfer explicit

**Files and seam:** Row 2. Extend `src/framework/configuration-access.ts` so owner saves and secret reads share the normalization generation check.

- [x] **Red:** Reuse a provider ID with a different URL path. Expect no local key binding. Changing a DeepLX endpoint or Azure region must have the same result.
- [x] **Green:** Use `getSavedChannelCredential`, the preset store's typed readers and channel collection `readCredential` with validated local references. Use strict owner reads if an existing reader masks failures. Gather the snapshot and optional credentials under one generation check, including secret-only edits. A credentials-off export must never call a credential reader. A missing provider record must not fall through to an orphaned `models.v2.credentials.*` slot. Do not enumerate keys.
- [x] Round-trip the Baidu field pair, one provider key and a preset token. Reject an injected OAuth entry, mismatched owner, extra field and unreadable declared binding. Never expose credential text in a preview or issue.

**Red → green:** `mise run test -- tests/features/configuration/credentials.test.ts` — a mismatched destination first reuses a binding, then cannot.

### 3. Deliver local export and inspection

**Files and seam:** Row 3.

- [x] **Red:** Cancel save or choose an existing file. Expect no overwrite, no truncated file and no success notification.
- [x] **Green:** Use system dialogs restricted to the two configuration formats. Reuse `read_limited_bytes` and the no-overwrite publication pattern from `document_files.rs`, not the document extension list. Keep paths inside the native picker operation. Apply the 3 MiB limit to JSON and the 4.5 MiB limit to encrypted files. Never write a plaintext temporary copy for encrypted export. Remove incomplete temporary output.
- [x] Default to JSON without credentials. Including credentials forces encryption. Seal after validation; inspect only after bounded read and authentication. A wrong password, tampering or mismatched format leaves storage unchanged. Drop transient secrets on cancel or close.

**Red → green:** `mise run test-native -- configuration_files` and `mise run test -- tests/features/configuration/files.test.ts` — cancellation and collision assertions pass, as do JSON, encrypted-only and encrypted-with-keys round trips.

### 4. Reconstruct local records without activating unsafe routes

**Files and seam:** Row 4. Modify `src/modules/translation/types.ts`, `src/features/presets/{persistence,validation,draft,store}.ts`, `src/features/document-translation/session.ts`, `src/features/models/store.ts` and `src/framework/integrations/channel-collection.ts`. Reuse `src/features/presets/translate.ts` and `src/modules/translation/execute.ts` for actual execution checks, not for preview.

- [x] **Red:** Import a credential-free DeepL preset on an empty device. It must remain visible and editable, survive reloading, and be unable to start a request. Today a missing required reference fails stored validation.
- [x] **Green:** Allow a nullable local reference for restored DeepL and Google Cloud presets. Update the normalization reader to recognize this new local state; a non-null malformed reference still fails. Narrow it before lookup, removal, editor saved-key indicators and `supportsNativeDocumentTranslation`. Never create a document job snapshot with a null reference. Keep normal editor validation for new keys. Persist requested enablement in `enabled`. Check local credential readiness before execution rather than writing a disabled flag back into the portable snapshot. For restored channels with settings but missing keys, keep settings and block execution until credentials are supplied. Use existing credential requirements; do not demand keys from genuinely keyless integrations.
- [ ] Reconstruct provider order, revisions and timestamps locally. Keep IDs and stage A's saved model fields. Resolve routing through `resolveEffectiveApi` in `src/features/models/model-helpers.ts`. Do not overwrite selected limits, capabilities or custom maps with discovery defaults. Rebuild built-in facts from compatible local data or existing offline defaults only. Use `active` with `lastSeenAt: null` for new definitions, not a fabricated discovery date. Keep local discovery metadata only for the same target and model key. Retain unused inventory only when stage A would omit it and no ID or key collides.
- [ ] Verify a fresh snapshot after reconstruction matches the approved configuration. Test the shared translator's typed credential failure without transport, a keyless route, and existing cancellation behavior. Do not replay old jobs, history actions or monthly usage.
- [ ] Preserve excluded fields: double copy, matching card collapse states, local OCR choice, OS preferences and local-only channels. Insert retained local channels at their old indexes in order, clamped to the new length. Never overwrite unrelated keys. Reset trust for changed endpoints and document uploads. Flag new custom endpoints, loopback routes, automatic sending, enabled services and credential changes in preview. Require local consent before routing data; no network tests on apply.
- [ ] Return counts by section for additions, changes, removals, pending credentials and local exclusions. Show affected destinations and consequences without secrets. Keep write entries private. Bind the approval to the parsed proposal and the current affected records, including local credential bindings. Reject a changed baseline, duplicate IDs, a failed read or another pending restore.

**Red → green:** `mise run test -- tests/features/configuration/replacement.test.ts` — a missing credential first loses the preset or makes it runnable, then preserves it safely. Run `mise run test -- tests/features/presets` and `mise run test -- tests/modules/translation/execute.test.ts tests/features/document-translation/session.test.ts tests/framework/integrations/channel-collection.test.ts` for normal edit and upload behavior.

### 5. Apply at startup with a recoverable journal

**Files and seam:** Row 5.

- [x] **Red:** Fail the second Storage write, simulate termination, reopen twice and verify the original keys, including absent values and secrets. No feature may observe a half-restored graph.
- [ ] **Green:** Store a single active transaction in a separate `configuration-recovery.sqlite3` under the app data directory. Use `database::open_file` with its own ordered migrations, not the history schema. A history merge uses neither this journal nor the credential store. Persist only UUID, state and authenticated ciphertext. Include original values or explicit absence, proposed changes, expected portable result and origin inside the envelope. Allow only owner-generated addresses. Never accept a key list from a file.
- [ ] On approval, recapture affected values under the write guard. Persist and verify a sealed `prepared` entry before acknowledging staging. Do not write live configuration. In `startWork` in `src/app/startup.tsx`, recover after `initializeIntegrations(options.registerIntegrations)` and before the parallel store loads or shell startup. If the journal is absent, do not require an OS secret or start sync. Map recovery failures to fixed errors before startup logging.
- [ ] Compare all expected values, including credential bindings and local mixed fields, before applying. If stale, cancel the proposal with a review-required result. Do not overwrite intervening edits. Require the single writer verified in stage A. If the installation supports more than one writer, block restore until all of them share an exclusive profile lock.
- [x] Persist `applying` before the first mutation. Apply only the approved changes. Read back the exact written values and normalized projection. Commit a durable `committed` marker only after verification. On failure or restart in `applying`, remove only affected new values to free quota, then restore the originals, including absent keys, and verify. Repeat safely if rollback itself stops.
- [ ] A committed transaction never replays its writes. Retain one encrypted previous state for local undo. Undo uses the same checked preview and journal, refuses stale state and is a new local edit. Release superseded keys only after their journal record is durably retired. A lost key, damaged active journal or failed rollback blocks affected startup with retry; never clear Storage or ignore a pending recovery.
- [ ] Expose a durable, idempotent completion receipt with transaction ID and origin (`file`, `undo` or `sync`) for stage D. Do not discard an unconsumed sync receipt. A staged import is not a completed sync. Keep proposals cancellable until application starts. Never rely on Storage providing a multi-key transaction.

**Red → green:** `mise run test-native -- configuration_journal`, `mise run test -- tests/features/configuration/recovery.test.ts`, `mise run test -- tests/App.test.tsx` — first expose partially applied settings after the failed write. Then check every state transition, full quota, changed baseline, missing key, undo and successful restart. Confirm no rollback after commit.

### 6. Export and inspect a local history file

**Files and seam:** Row 6. Use the history schema above. Do not pass history through `encodePayload` or `decodePayload`.

- [x] **Red:** Export two actions with the same source but different IDs, one with nonconsecutive card positions. Open on a profile without the old presets. Expect both full actions in source order, no configuration reads and no history writes.
- [x] **Green:** Select actions using recent summaries. Read them with `readQuickHistory`, validate and encode the history envelope, seal with purpose `history` and publish only encrypted bytes with the history extension. Inspect by bounded read, expected-purpose authentication, strict JSON and history validation, in that order. Keep the validated selection private until confirmation. Clear it on dismissal.
- [x] Exercise an expired selection, oversize Unicode, invalid language, duplicate nested field, missing result, path injection, cancelled picker and occupied output. Swap the two encrypted extensions and try the right password. Neither operation may fall back to the other decoder, touch the live stores or log text.

**Red → green:** `mise run test -- tests/features/quick-translate/history-transfer.test.ts` and `mise run test-native -- configuration_files` — first expose a lost action or accepted wrong kind, then pass exact round trips and rejection checks.

### 7. Merge history without replacing configuration

**Files and seam:** Row 7. Follow the merge rules and example above. The native owner performs both preview and apply with the same comparison rules.

- [x] **Red:** Preview a full destination, then append a successful card to a local action before confirmation. Expect a stale result and zero changes. Repeat with a fresh approval and interrupt the merge after inserting a parent. Reopening must show only the original complete actions.
- [x] **Green:** Serialize with the existing history write queue. Compare each full action, including all result fields. Bind preview to the ordered baseline and the exact validated selection using private digests. Compute the local comparison incrementally, without imposing the file limit on unrelated local rows. Re-read and check the baseline and proposed effects inside a SQLite immediate transaction. Reject stale, missing or mismatched consent before the first change.
- [x] Insert only new actions, oldest incoming first, using local sequences and the existing preview generator. Insert their cards with original positions, remove only confirmed displaced IDs and verify the final ordered actions before commit. Use foreign keys for dependent rows. Do not call per-card `record` in a loop: it commits and prunes independently. Roll back the entire merge on error. An all-duplicate selection makes no writes.
- [x] Test identical reimport, same-ID conflict, capacity refusal and consent, a late card, rollback, and unchanged document history in the same database. Reopen the Quick Translate menu and restore a migrated action without running a translation. Verify no settings, recovery receipt or sync notification changed.

**Red → green:** `mise run test-native -- translation_history` and `mise run test -- tests/features/quick-translate/history-transfer.test.ts tests/app/quick-translate.test.tsx` — stale or interrupted imports first change history incorrectly, then leave it intact. A successful merge survives reopen with the approved order.

### 8. Expose both operations in Settings

**Files and seam:** Row 8. Reuse `src/components/ui/{credential-input,dialog,button,card}.tsx`. Keep the existing Integrations page and its navigation guards. This is a Settings section, not a provider or capability.

- [ ] **Red:** From Settings, inspect an encrypted file, cancel preview, then confirm on a second attempt. Only confirmation may stage a replacement.
- [ ] **Green:** Extend `SettingsSection`, `SETTINGS_SECTIONS` and the page's section rendering. Separate configuration transfer and undo from Quick Translate history export and merge. Mask passwords, confirm only on creation, default credentials off and disable duplicate submissions. Show local credential storage limits, restart requirement, pending state and cancellation. Offer retry for blocked startup recovery. Never expose raw exceptions in the startup error window. Never quit or restart automatically.
- [ ] For history, show selection, counts, same-ID conflicts and any exact displacements before writing. Require the relevant acknowledgments, allow cancellation and show success only after commit. Make it clear that history stays local, applies immediately and is outside configuration undo. Verify the configuration flow cannot import a history file and vice versa.
- [ ] Use `t()` for both locales, including errors and accessibility labels. Check keyboard navigation, focus return, light and dark themes and reduced motion. Document format boundaries, activation and recovery, not passwords or sample credentials.

**Red → green:** `mise run test -- tests/features/settings/configuration-section.test.tsx tests/features/settings/settings.test.tsx` — preview initially stages too soon or is unavailable, then cancellation and confirmation behave differently for both operations.

## Final validation

- [ ] Run `mise run verify-fast`, then `mise run test`. If dependencies or packaging change, use `mise run verify` instead. Run `node .mise/scripts/generate-dictionary-validator.mjs --check` if validator inputs change.
- [ ] On disposable Windows and macOS profiles, perform both transfer directions with synthetic data. Migrate history independently with no signed-in account, no OS key access and no matching presets. Confirm idempotent reimport and unchanged configuration. Replace and undo configuration with populated history and confirm history is unchanged. Check picker cancellation, existing output, Unicode paths, restart, undo, missing credentials, undeclared fields, quota failure and recovery. Verify no external requests originate from transfer. Check logs and temporary files for markers. Do not use real user data.

## Failure behavior, privacy and rollout

Allow one pending configuration replacement, including undo. History uses its own SQLite transaction and never participates in a pending replacement. Keep the active profile intact on every preflight failure. Errors identify only the operation, section and recovery action. Never log files, secrets, URLs, text or journal bytes. Ship file transfer independently of Drive. Do not silently discard an unreadable existing configuration to make a restore proceed. Manual recovery of a corrupt installation is outside v1.

**Open questions:** None for the agreed scope. The proposed v1 uses independent files, encrypted-only history and a previewed merge under the current retention limit. A larger archive, history sync and per-field configuration merge are outside this plan.
