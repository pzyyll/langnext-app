# Implementation Plan

**Goal:** Normalize saved settings and provide separate, consistent reads for portable configuration and local Quick Translate history.

**Inputs:** The revised scope and the application at `b4d45a55` (0.4.0). The plans specify new behavior. They do not report completed work.

**Assumptions:**

- Keep NSH Storage for settings and the existing SQLite history tables for content. Optimize the record shapes and write boundaries. Do not duplicate either source or move all stores into a database.
- Treat language and appearance as portable. Keep device bindings and all credentials local. A future encrypted transfer can define a separate credential contract.
- Capture configuration after integration registration. Read history only for a local history operation. A saved choice does not imply that this device can execute it.

**Architecture:** Each owner shares its validators and local encoder with a strict, field-by-field projection. A coordinator checks references and overlapping writes. The native history owner reads ordered actions in one database transaction, independent of configuration.

**Tech Stack:** TypeScript, NSH 0.9.0 Storage and headless tests, existing integration schemas, mise. No new dependencies.

---

## Delivery order and handoff

| Stage | Work | Exit condition |
| --- | --- | --- |
| A. Storage (this plan) | Tasks 1–8: configuration. Task 9: Quick Translate history. | Capture reflects saved choices. History reads use a different interface. Neither reads secrets. |
| B. [Encryption](2026-12-12-configuration-encryption-plan.md) | Can run in parallel with A. | File types are not interchangeable. Recovery and sync keys have separate owners. |
| C. [Local transfer](2026-12-12-configuration-transfer-plan.md) | After A and B. Replace the portable configuration on restart. Merge selected history in SQLite. | Each operation works without the other and without Google. |
| D. [Online sync](2026-12-12-google-drive-sync-plan.md) | Reuse C's configuration validation, approval and recovery. Google Drive is the first provider. | Verify manual sync on two devices before enabling optional scheduling. No history access. |

Start at Task 1. All four plans are pending. Keep test files under `tests/` (move: `c874905c`). Update the task boxes and record verification as implementation proceeds. External checks for signed builds and Google access remain open.

## Boundaries and invariants

`nsh.json` sets `singleInstance: true`. In `src/app/startup.tsx`, `startWork` registers integrations and then loads stores in parallel. Several stores recover from bad input with defaults or skip invalid records. The models editor can also commit a provider before its models. A future sync must not interpret a fallback, skipped record, or in-flight save as a deletion.

### Data ownership

| Class | Current owner or key family | Policy |
| --- | --- | --- |
| Portable settings | `settings.language`, `settings.appearance`, `settings.languageDetection.preferences.v1` | Keep the selected values, including `system`, not resolved OS values. |
| Models and presets | `models.v2.providers`, `models.v2.items`, `presets.v1.items` | Keep stable identities, user choices, order, and references. Separate discovery facts and local bindings. |
| Channels | `integrations.{detect,ocr,tts,dictionary}.v1` | Project known channel types by capability and ID. Exclude device-only channels. |
| Translation | `{quickTranslate,imageTranslation,documentTranslation}.preferences.v1` | Keep languages, card order, and selected routes. Separate device triggers and presentation state. |
| Device | Other `settings.*`, including shortcuts, font, transparency, logging, startup, selection, alignment and Anki; double copy; local dictionary and Paddle OCR | Keep current owners and side effects. Do not read device-only keys or open paths. |
| Credentials | `models.v2.credentials.*`, preset key and token prefixes, `secret.*`, Anki credentials | Never read, enumerate, serialize, or dereference them for a snapshot. Keep local references in local records only. |
| Runtime and UI | `split.*`, `models.enabledFilter`, `presets.skippedNoticeDismissed`, usage counters, catalog, timestamps, errors and consent flags | Exclude from portable data and comparison. |
| Quick Translate data | `translation_history` and `translation_history_result` in `langnext.sqlite3` | Read only through Task 9. Transfer separately by local file. Never include in configuration or sync. |
| Excluded data | `document_translation_history` in the same database, `imageTranslation.history.v1` and its artifacts, the document agent database, `dictionaries.sqlite3`, Anki content, files, downloads, audio and logs | No attachment, path, job, index, cache or database transfer. |

The patterns above describe ownership. They are **not** runtime prefix matches. Read only the exact keys of the portable owners. New keys, fields, and channel types do not become portable by default.

### Storage and snapshot contracts

- Each owner supplies its existing key, a decoder from untrusted storage, an encoder for local writes, and a field-by-field projection. Reuse one validator per field for load, save, and projection. Do not build a generic repository or change storage engines. Keep scalar settings as strings, model collections as arrays, and existing versioned records in their current envelopes.
- A missing key means the owner's documented default. A present but invalid value is not a default. Keep UI fallback and skipped-count behavior separate from strict capture. Do not repair storage on read. Keep extensions that a store must retain locally out of the projection.
- Introduce `ConfigurationV1` with exactly `{ version: 1, general, models, presets, channels, translation }`. The version covers logical fields, not app releases or per-store versions. No file header, device ID, clock, revision, or hash. The snapshot is not a runtime store, a trusted import payload, or proof that a credential exists.
- Use explicit object constructors in a fixed field order. Sort dynamic map keys by code unit, never by locale. Preserve user-controlled list order. Normalize absent optional choices to the specified default or `null`. Do not trim prompt text, regenerate IDs, or expose mutable references to store state.
- `readConfiguration(reader, registry)` returns `{ ok: true, value: ConfigurationV1 }` or `{ ok: false, issue: { section, code } }`. Use fixed section names and codes: `read_failed`, `malformed`, `unsupported_version`, `unsupported_kind`, `unsafe_endpoint`, `broken_reference`, `busy`. No partial value, raw exception, or user data on failure. Use the root field name for a section, or `snapshot` for `busy`. Report the first failure in Task 6 read order unless a concurrent write invalidates the read.
- Stable JSON from this implementation is for comparison and tests, not a cryptographic canonicalization standard. Equivalent records must give identical `JSON.stringify(value)` output. A changed priority, prompt, override, thinking selection or enabled flag must change it.
- Model settings and discovery metadata currently share one record. `src/features/models/model-collection.ts` initializes capabilities, limits and sometimes the API from discovery. The editor can change those same fields. Never infer an edit from a timestamp, non-null API or comparison with today's catalog. Use the retention rule in Task 2.
- The current preset type lives in `src/modules/translation/types.ts`. The configuration is independent of `src/modules/translation/execute.ts`, its typed outcomes, streaming, fallback errors and usage recording. Do not invoke the translator to check a snapshot.

## File map

Paths in braces expand to individual files. Names marked **new** are proposed interfaces, not existing exports.

| Area | Create | Modify or reuse | Test |
| --- | --- | --- | --- |
| Settings | `src/features/configuration/{general,result}.ts` | Modify `src/features/settings/{language,appearance}.ts` and `src/features/language-detection/preferences.ts` | **New** `tests/features/configuration/general.test.ts` |
| Models | `src/features/models/persistence.ts` | Modify `src/features/models/{store,model-collection}.ts` and `src/modules/ai/contracts/model.ts`; reuse `src/features/models/{connection,channel-draft}.ts`, `src/modules/ai/contracts/channel.ts` and `src/modules/ai/runtime/{registry,pi-model,thinking-levels}.ts` | **New** `tests/features/models/persistence.test.ts`; existing `tests/features/models/{storage,logic}.test.ts` |
| Presets | `src/features/presets/persistence.ts` | Modify `src/features/presets/{store,validation}.ts` and `src/framework/integrations/model-chain.ts`; reuse `src/modules/translation/types.ts`, `src/features/presets/types.ts` and `src/modules/deeplx/endpoint.ts` | **New** `tests/features/presets/persistence.test.ts`; existing `tests/features/presets/store.test.ts` |
| Channels | `src/features/configuration/channels.ts` | Modify `src/framework/integrations/channel-collection.ts` and `src/features/tts/store.ts`; reuse `src/features/{dictionary,language-detection,ocr}/store.ts`, `src/framework/integrations/model-chain.ts` and registered definitions | **New** `tests/features/configuration/channels.test.ts`; existing `tests/framework/integrations/channel-collection.test.ts` |
| Translation | `src/features/configuration/translation.ts` | Modify `src/features/{quick-translate,image-translation,document-translation}/preferences.ts` | **New** `tests/features/configuration/translation.test.ts`; existing `tests/features/{quick-translate,image-translation,document-translation}/preferences.test.ts` |
| Assembly | `src/features/configuration/{snapshot,references}.ts` | Reuse the five owners above | **New** `tests/features/configuration/snapshot.test.ts` |
| Concurrent reads | `src/framework/configuration-access.ts` | Modify the portable writers above and `src/features/configuration/snapshot.ts` | Extend `tests/features/configuration/snapshot.test.ts` |
| Handoff | None | Update `docs/development.md` | Extend `tests/features/configuration/snapshot.test.ts` |
| History | None | Extend `src/features/quick-translate/history.ts` and `ext/langnext-native/src/translation_history.rs`; reuse `ext/langnext-native/src/database/{mod.rs,migrations/0001_translation_history.sql}` | Inline native tests, **new** `tests/features/quick-translate/history.test.ts` and existing `tests/app/quick-translate.test.tsx` |

## Seams

Confirm these boundaries before writing tests. Test the returned data and observable storage effects, not private functions.

| Public boundary | What it proves | What it does not prove |
| --- | --- | --- |
| **New** `readGeneralSettings(reader)` | Saved choices differ from runtime defaults and corrupt values | OS appearance or locale changes |
| **New** `readModelConfiguration(reader, referencedIds)` | Provider ownership, identity, safe endpoints and user overrides | Remote availability |
| **New** `readPresetConfiguration(reader)` | Engine-specific choices survive without reading keys | Translation readiness |
| **New** `readChannelConfiguration(reader, registry)` | Known schemas, order, and local exclusions | Channel execution |
| **New** `readTranslationPreferences(reader)` | Portable intent from mixed records | Popup behavior |
| **New** `readConfiguration(reader, registry)` | Whole-graph validity, deterministic comparison, privacy and overlap detection | Cross-process transactions, import or sync |
| **New** `readQuickHistory(ids)` | One bounded selection of saved actions, ordered result cards, queue and database consistency | Unfinished cards, configuration or import |

For configuration, use a reader with only `getItem(key): Promise<string | null>`. Pass NSH Storage and the initialized integration registry in production. In tests, use the existing injected storage pattern. Do not add a production test mode. The section readers use the same success or issue shape as the aggregate, with their own value type.

## Tasks

Follow the `/tdd` loop in task order. Task 9 is independent of Tasks 1–8. For each task, run the named command after the first failing test and again after the minimum fix. A missing import or build error is not the intended failure: start a new seam with a typed failure result if necessary. Repeat the red-green cycle for each additional behavior. Commit each passing slice locally.

### 1. Separate saved settings from runtime defaults

**Seam:** `readGeneralSettings(reader)`. **Files:** Settings row; create `src/features/configuration/result.ts` for the reader and issue types shared by later tasks.

- [x] **Red:** Store `zh-CN`, `system` appearance and distinct detection languages. Expect the saved choices, not the host locale or a runtime signal.
- [x] **Green:** Expose the existing scalar keys and validators from their owners. Share detection parsing and serialization with its store. Return `{ language, appearance, nativeLanguage, preferredTranslationLanguage }`. Use `system`, `system`, `null`, `null` for empty storage.
- [x] Reject an unknown language, identical non-null detection languages and an unsupported record version. A thrown read is not an absent key. Keep locale and theme setters out of the reader.

**Red → green:** `mise run test -- tests/features/configuration/general.test.ts` — the saved-choice assertion fails, then all cases pass with no writes.

### 2. Normalize provider and model records

**Seam:** `readModelConfiguration(reader, referencedIds)`. **Files:** Models row.

- [x] **Red:** Save a disabled remote model with an edited token limit and a custom thinking map. Refresh its display name and sync timestamps. Expect the same portable item. A new, untouched, disabled catalog entry must not appear.
- [x] **Green:** Replace unchecked array casts and ad hoc serialization in `store.ts` with owner codecs. Validate object shapes, enum values, finite numbers, IDs and nullable overrides against the local contracts. Preserve runtime metadata in local writes. Keep existing revision checks and partial-draft retry behavior.
- [x] Emit `providers` in ascending `sortOrder`, then ID. Keep `id, presetId, displayName, defaultApi, baseUrl, enabled`. Position represents order. Exclude authorization flags, revision, credential state, timestamps and sync metadata. Check `defaultApi` and non-null `apiOverride` against the registered provider.
- [x] Add `keepWhenUnused` (optional in the local record, required boolean in the projection). Set it to true on manual creation and explicit model configuration edits, false on initial discovery. Preserve it on refresh and simple enable toggles. Both drafts and direct edits use the collection helpers. Treat a missing flag in existing records as true, without writing on read. This can include extra old inventory but avoids losing edits of unknown origin. Report oversize instead of trimming records.
- [x] Emit `items` in provider order, then by model ID. Keep a model if manual, marked `keepWhenUnused`, enabled or referenced by a preset or configured channel. Keep `id, providerId, modelKey, origin, keepWhenUnused, enabled, displayNameOverride, apiOverride, capabilities, contextLimit, maxTokens, thinkingLevelsCustomized, customThinkingLevelMap`. Require the four capability booleans `text, image, pdf, video`. Limits are null or positive safe integers. Exclude remote display names, sync status, dates, and built-in `reasoning, thinkingLevels, thinkingLevelMap`.
- [x] Preserve a saved custom map even when customization is off. Distinguish a null table, absent keys and explicit null entries. Validate keys and mappings against the effective API and model with the existing Pi rule helpers. Reject invalid entries before any forgiving normalization. Never fetch facts. Test a model-specific value, an explicit disabled level and a disabled custom table that the editor can reopen.
- [x] Reject duplicate IDs, duplicate model keys within a provider, orphaned models and malformed arrays before filtering. Check URLs with `inspectBaseUrl` plus a portable-only guard: reject user information, queries and fragments. Do not infer permission to use HTTP or to send a local credential. Leave the saved URL untouched on failure.

**Red → green:** `mise run test -- tests/features/models/persistence.test.ts` — discovery changes initially affect the result or lose the override, then produce identical values. Run `mise run test -- tests/features/models/storage.test.ts tests/features/models/logic.test.ts tests/modules/ai/runtime/thinking-levels.test.ts`; partial-save and retry cases must still pass.

### 3. Separate preset intent from credential bindings

**Seam:** `readPresetConfiguration(reader)`. **Files:** Presets row.

- [x] **Red:** Read a DeepL record with a valid local reference and no key at that reference. Expect its ID and engine choice, no credential field and no secret lookup.
- [x] **Green:** Share the versioned envelope and stored-record checks with the store. Local validation still requires valid references where the existing type requires them. Build a distinct portable engine union. Never cast a portable preset to `TranslationPreset` or feed it into an execution path.
- [x] Keep preset order, `id, name, enabled` and engine kind. For AI, keep ordered `modelIds`, optional `thinkingLevelsByModelId`, ordered `templates` with `id, name, systemTemplate, userTemplate`, and `defaultTemplateId`. Do not synthesize generation parameters. Keep the normalized DeepLX `endpointUrl`. DeepL, Google Web and Google Cloud need only their kind. Keep DeepL document upload consent local.
- [x] Share strict chain validation with Task 4 in `src/framework/integrations/model-chain.ts`. Require unique nonblank model IDs. Use `isModelThinkingLevel` for each sparse value. Keys must refer to this chain. Omit an empty map, sort keys, and keep the original fallback order. Reject orphan entries before the channel parser can drop them. Do not replace saved choices with runtime defaults. Test two different choices for the same model in a preset and a channel.
- [x] Require unique preset IDs, nonempty AI model IDs, unique templates within each preset and a valid default template. An unknown engine or item the UI would skip fails capture; it never silently shrinks the list. Leave local skipped-record handling intact.

**Red → green:** `mise run test -- tests/features/presets/persistence.test.ts` — the missing-key record first disappears or leaks its reference, then survives without it. Run `mise run test -- tests/features/presets/store.test.ts`; saved credentials and deletion behavior must still pass.

### 4. Normalize capability channels by type

**Seam:** `readChannelConfiguration(reader, registry)`. **Files:** Channels row.

- [x] **Red:** Read ordered OCR channels with a local Paddle installation between two online channels. Expect only the two online choices in the original relative order, without credential references or installed revisions.
- [x] **Green:** Share the collection envelope validator and serializer. Validate the raw order before any skip or default behavior. Export the TTS storage key instead of duplicating its literal. Require a one-to-one match between order entries and records. Look up definitions by capability and channel ID, not ID alone.
- [x] Return ordered lists under `detect, ocr, tts, dictionary`. Each entry has `id, enabled, config`. For configured channels validate the raw shape, then use the definition's `config.parse`. Project only these fields: AI detection, OCR and dictionary → Task 3 chain; Baidu OCR → `operation`; Azure TTS → `region`; Google Cloud TTS → `preferences` with `voiceTier, voiceGender, voiceOverrides, speakingRate, pitch` (sort overrides by language); Google detection, Google Cloud detection and Google Cloud OCR → empty object.
- [x] Keep unconfigured choices as disabled placeholders with `config: null`. Never treat local `configured` as proof of readiness. Exclude `dictionary/local` and `ocr/paddle` before touching device payloads. Reject unclassified IDs, unregistered portable definitions, invalid configured payloads and duplicate order entries. Do not run probes or read the vault.

**Red → green:** `mise run test -- tests/features/configuration/channels.test.ts` — the ordered projection first fails, then passes for all four capabilities. Run `mise run test -- tests/framework/integrations/channel-collection.test.ts`; local skip, enable and write protections must pass.

### 5. Split translation preferences at field level

**Seam:** `readTranslationPreferences(reader)`. **Files:** Translation row.

- [x] **Red:** Change double copy, a card's collapsed state and the local OCR selection without changing the user's language pair or preset. Expect the same portable preferences.
- [x] **Green:** Reuse the Quick Translate parser and share explicit local encoders. Separate strict image and document field checks from their UI fallback behavior. Preserve each store's default language semantics, including Quick Translate's nullable choices versus `AUTO_LANGUAGE` for images and documents.
- [x] Keep `sourceLanguage, targetLanguage` in each section. Under `quick`, keep `autoTranslate, markdownEnabled` and ordered cards with `id, presetId, templateId`. Under `image`, keep `presetId`; leave `ocrId` local. Under `document`, keep `presetId, route` (`local`, `deepl` or null). Do not start workers, probe services or change upload authorization.
- [x] Test repeated card IDs, invalid route and present but unknown language. Fail strict reads instead of turning invalid stored values into default selections. Verify local saves still round-trip the excluded fields.

**Red → green:** `mise run test -- tests/features/configuration/translation.test.ts` — device changes first alter the result or remove choices, then leave it unchanged.

### 6. Assemble one valid configuration graph

**Seam:** `readConfiguration(reader, registry)`. **Files:** Assembly row and the model reader from Task 2.

- [x] **Red:** Use a disabled remote model referenced only by a fallback AI channel. Expect the model and its provider to be present. Remove the model and expect `broken_reference`, never an incomplete success.
- [x] **Green:** Read general, presets, channels, models and translation in that order. Collect referenced model IDs from every AI engine and configured AI channel before filtering remote inventory. Construct the root in the declared field order. Retain disabled but existing targets. Do not resolve choices against a live signal, current network, or credential availability.
- [x] Check model → provider, preset and channel → model, and template → owning preset. A missing required target blocks capture. For stale last-used choices, drop only cards whose preset no longer exists, set a missing card template to `null`, and clear stale image or document preset IDs to `null`. Do not change local records. Keep invalid default template IDs fatal.
- [x] Verify that permuting map insertion order or changing local metadata preserves identical JSON. Reversing a fallback chain or changing a fallback's thinking level or editing a prompt must change it. An empty installation must produce complete defaults without writing them.

**Red → green:** `mise run test -- tests/features/configuration/snapshot.test.ts` — the referenced model first disappears or a dangling edge succeeds, then both cases pass.

### 7. Detect reads that overlap configuration writes

**Seam:** `readConfiguration(reader, registry)` during a real store save. **Files:** Concurrent reads row and `tests/features/models/storage.test.ts`.

- [x] **Red:** Pause a model draft between its provider and model writes. A concurrent read must return `busy`, not a provider with an incomplete model list. Release the save and expect a complete read.
- [x] **Green:** Track an active writer count and a generation number in the shared runtime. Increment both on entry to a logical portable save, before its first storage write. Decrement only the writer count in `finally` after all writes settle. The generation detects overlap, not success. Do not hold the guard during discovery, network requests or OS prompts. Keep each owner's existing queue.
- [x] Wrap the models write-lock body, preset mutations, channel collection writes (including vault changes), the three portable settings owners and translation preference saves. Wait for every started sibling on deletion and catalog refresh, even on rejection. Preserve partial-save and retry behavior. Expose `onConfigurationCommitted` in `src/framework/configuration-access.ts` for stage D. Emit one event per successful logical save after all writes settle. Distinguish a credential-only change from other configuration changes. Never include values or IDs. Do not notify for loads, failed writes, history or UI-only keys.
- [x] Reject capture if a mutation is active at entry, or if the generation changes before returning. Test a complete intervening write, a delayed sibling after a rejection and a later successful read. A failed multi-key save can leave committed fragments. Flag the affected owner for review, suppress automatic publication and require a clean retry or reviewed capture. Do not infer rollback or cross-runtime atomicity.

**Red → green:** `mise run test -- tests/features/configuration/snapshot.test.ts` — the paused save first yields a mixed result, then yields `busy` and recovers. Run `mise run test -- tests/features/models/storage.test.ts` to check retry behavior.

### 8. Verify isolation and document the extension rule

**Seam:** `readConfiguration(reader, registry)` using records written by the real stores. **Files:** Handoff row and the owner responsible for any failed assertion.

- [x] **Red:** Save connected provider, model, preset, channel and card records. Add distinct markers for a raw credential, a nested unknown field, a credential reference, a local path, history and a sync error. Reject any read outside the exact portable keys. Exercise valid and corrupt inputs. Add an unclassified field to an otherwise valid nested record to expose accidental object copying.
- [x] **Green:** Correct the responsible owner if needed. Assert that no marker appears in the value or issue and no local record changes. A policy test that already passes is regression evidence; do not weaken the implementation to force a failure.
- [x] Add a short section to `docs/development.md`: owner, physical shape, portable fields, reference rules, exclusions and required tests for each new field or channel. State that the snapshot contains private content. Explain why the separate history reader below is never a configuration owner.

**Red → green:** `mise run test -- tests/features/configuration` — any leaked marker, forbidden read, or write fails the suite. All owner and integration assertions must pass.

### 9. Read complete saved Quick Translate actions separately

**Seam:** `readQuickHistory(ids)`. **Files:** History row. No schema change.

- [x] **Red:** Record results at positions 3 and 0 in that order. Start a second action with the same source text. Select both while a write is queued. Expect two IDs, exact source whitespace and the first action's cards at 0 and 3, not one flattened entry, previews or synthetic blank cards.
- [x] **Green:** Use the existing recent menu summaries to select IDs. Queue the export read after the writes already submitted by `beginHistoryAction`. Add a bounded batch read on `TranslationHistoryNative` using `database::run` and a single read transaction. Read selected actions by descending local sequence, results by ascending position. Check count and byte bounds before materializing large text. Do not loop over separate native reads.
- [x] Return `HistorySnapshot[]` with only `id, sourceText, results`. Each result keeps `position, presetName, sourceLanguage, targetLanguage, text`. The database has no action timestamp. Do not export sequence, preview, a path or a live preset link. Validate the requested IDs, retained rows and card positions; reject missing or malformed selections instead of exporting a partial set. Limit the encoded local payload to 3 MiB (see transfer); let the user choose fewer actions.
- [x] Reuse the native retention rule (30 actions). Capture committed successes only, never a draft or an in-flight translation. A later card may change that ID; transfer must detect this as a conflict. Prove a failed read leaves both history tables and document history unchanged, and a late card cannot revive a pruned action.

**Red → green:** `mise run test-native -- translation_history` and `mise run test -- tests/features/quick-translate/history.test.ts tests/app/quick-translate.test.tsx` — first expose a missing queued card or wrong order, then pass selection, retention and menu restore.

## Final validation

- [x] Run `mise run verify-fast`, then `mise run test`. Expect successful formatting, lint, type checks, and the complete test suite. Confirm the new configuration and history tests ran, not just Cargo tests.
- [x] Check existing model partial-save, preset skipped-record, channel protection, preference reload and startup coverage. No local save should depend on a snapshot, a file picker, or a network connection.
- [x] Review the diff for new storage keys, credential reads, bulk storage enumeration and accidental startup work. None is required. If dictionary validator inputs change, also run `node .mise/scripts/generate-dictionary-validator.mjs --check`.

## Failure behavior and privacy

- Abort the entire read on invalid required data. Never clear, rewrite, silently repair, or upload anything. A later caller can retry `busy`; all other failures require a fresh read after correction.
- Do not log payloads, IDs, endpoint URLs, paths, prompts or raw storage errors. Use only fixed codes and section names if diagnostics are necessary. Do not read secrets to search for secrets.
- User-authored text and URL paths can contain private values even after structural filtering. This work does not guarantee a share-safe file, secure storage at rest, or consent to send data. A future import must validate again and must not reuse a secret for a changed endpoint.

## Rollout and risks

- Land the owner changes first. The snapshot remains an internal, on-demand API. Do not add a second database, a staging copy in Storage, a startup migration, or a second source of truth.
- The guard covers cooperating writers in one runtime only. Single-instance launch is not a database lock. Before enabling automatic sync, check that the main and Quick Translate windows use that runtime and that no other process writes this profile. Do not infer local commits from Storage events.
- Do not ship file I/O, restore, cross-key rollback, credential migration, encryption, OAuth, cloud providers, conflict resolution or UI in this change. Those features need separate decisions about trust, consent, recovery and transfer format.

**Open questions:** None for the selected scope. Confirm the test seams before implementation. Verify the actual writer topology before enabling automatic sync.
