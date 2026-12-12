# Implementation Plan

**Goal:** Normalize Langnext's persisted configuration so future export, import, and sync use one validated description of user intent.

**Inputs:** The persistence normalization request, the preceding configuration transfer and Google Drive research, and the stores and tests at `7323a3ea`. This plan does not implement transfer or sync.

**Assumptions:**

- Keep NSH Storage and the existing domain stores. Normalize their read and write contracts, not every physical key. The Demo needs no format migration.
- Treat language and appearance as portable. Keep device bindings and all credentials local. A future encrypted transfer can define a separate credential contract.
- A snapshot describes saved choices, not the ability of this device to execute them. Capture runs in the application runtime after integration registration, on demand only.

**Architecture:** Each owner validates its stored data and constructs a typed, portable record from approved fields. A read-only coordinator reads those records from storage, checks references, and returns one deterministic in-memory snapshot or a typed failure. It never stores a second copy, enumerates Storage, or applies a snapshot.

**Tech Stack:** TypeScript, NSH 0.9.0 Storage and headless tests, existing integration schemas, mise. No new dependencies.

---

## Boundaries and invariants

`src/app/startup.tsx` loads each store separately. Several stores recover from bad input with defaults or skip invalid records. The models editor can also commit a provider before its models. A future sync must not interpret a fallback, skipped record, or in-flight save as a deletion.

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
| User content and files | `imageTranslation.history.v1` and its artifacts, `langnext.sqlite3`, `dictionaries.sqlite3`, source files, downloads, audio and logs | Leave untouched. No database, file, or cache migration. |

The patterns above describe ownership. They are **not** runtime prefix matches. Read only the exact keys of the portable owners. New keys, fields, and channel types do not become portable by default.

### Storage and snapshot contracts

- Each owner supplies its existing key, a decoder from untrusted storage, an encoder for local writes, and a field-by-field projection. Reuse one validator per field for load, save, and projection. Do not build a generic repository or change storage engines. Keep scalar settings as strings, model collections as arrays, and existing versioned records in their current envelopes.
- A missing key means the owner's documented default. A present but invalid value is not a default. Keep UI fallback and skipped-count behavior separate from strict capture. Do not repair storage on read. Keep extensions that a store must retain locally out of the projection.
- Introduce `ConfigurationV1` with exactly `{ version: 1, general, models, presets, channels, translation }`. The version covers logical fields, not app releases or per-store versions. No file header, device ID, clock, revision, or hash. The snapshot is not a runtime store, a trusted import payload, or proof that a credential exists.
- Use explicit object constructors in a fixed field order. Sort dynamic map keys by code unit, never by locale. Preserve user-controlled list order. Normalize absent optional choices to the specified default or `null`. Do not trim prompt text, regenerate IDs, or expose mutable references to store state.
- `readConfiguration(reader, registry)` returns `{ ok: true, value: ConfigurationV1 }` or `{ ok: false, issue: { section, code } }`. Use fixed section names and codes: `read_failed`, `malformed`, `unsupported_version`, `unsupported_kind`, `unsafe_endpoint`, `broken_reference`, `busy`. No partial value, raw exception, or user data on failure. Use the root field name for a section, or `snapshot` for `busy`. Report the first failure in Task 6 read order unless a concurrent write invalidates the read.
- Stable JSON from this implementation is for comparison and tests, not a cryptographic canonicalization standard. Two equivalent saved configurations produce identical `JSON.stringify(value)` output. A changed portable priority, prompt, override, or enabled flag must change it.

## File map

Paths in braces expand to individual files. Names marked **new** are proposed interfaces, not existing exports.

| Area | Create | Modify or reuse | Test |
| --- | --- | --- | --- |
| Settings | `src/features/configuration/{general,result}.ts` | Modify `src/features/settings/{language,appearance}.ts` and `src/features/language-detection/preferences.ts` | **New** `src/features/configuration/general.test.ts` |
| Models | `src/features/models/persistence.ts` | Modify `src/features/models/store.ts`; reuse `src/features/models/connection.ts`, `src/modules/ai/contracts/{channel,model}.ts` | **New** `src/features/models/persistence.test.ts`; existing `src/features/models/storage.test.ts` |
| Presets | `src/features/presets/persistence.ts` | Modify `src/features/presets/store.ts`; reuse `src/features/presets/{types,validation}.ts` and `src/modules/deeplx/endpoint.ts` | **New** `src/features/presets/persistence.test.ts`; existing `src/features/presets/store.test.ts` |
| Channels | `src/features/configuration/channels.ts` | Modify `src/framework/integrations/channel-collection.ts` and `src/features/tts/store.ts`; reuse `src/features/{dictionary,language-detection,ocr}/store.ts`, `src/framework/integrations/model-chain.ts` and registered definitions | **New** `src/features/configuration/channels.test.ts`; existing `src/framework/integrations/channel-collection.test.ts` |
| Translation | `src/features/configuration/translation.ts` | Modify `src/features/{quick-translate,image-translation,document-translation}/preferences.ts` | **New** `src/features/configuration/translation.test.ts`; existing sibling `preferences.test.ts` files |
| Assembly | `src/features/configuration/{snapshot,references}.ts` | Reuse the five owners above | **New** `src/features/configuration/snapshot.test.ts` |
| Concurrent reads | `src/framework/configuration-access.ts` | Modify the portable writers above and `src/features/configuration/snapshot.ts` | Extend `src/features/configuration/snapshot.test.ts` |
| Handoff | None | Update `docs/development.md` | Extend `src/features/configuration/snapshot.test.ts` |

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

Use a reader with only `getItem(key): Promise<string | null>`. Pass NSH Storage and the initialized integration registry in production. In tests, use the existing injected storage pattern. Do not add a production test mode. The section readers use the same success or issue shape as the aggregate, with their own value type.

## Tasks

Work in order. For each task, run the named command after the first failing test and again after the minimum fix. A missing import or build error is not the intended failure: start a new seam with a typed failure result if necessary. Repeat the red-green cycle for each additional behavior. Commit each passing slice locally.

### 1. Separate saved settings from runtime defaults

**Seam:** `readGeneralSettings(reader)`. **Files:** Settings row; create `src/features/configuration/result.ts` for the reader and issue types shared by later tasks.

- [ ] **Red:** Store `zh-CN`, `system` appearance and distinct detection languages. Expect the saved choices, not the host locale or a runtime signal.
- [ ] **Green:** Expose the existing scalar keys and validators from their owners. Share detection parsing and serialization with its store. Return `{ language, appearance, nativeLanguage, preferredTranslationLanguage }`. Use `system`, `system`, `null`, `null` for empty storage.
- [ ] Reject an unknown language, identical non-null detection languages and an unsupported record version. A thrown read is not an absent key. Keep locale and theme setters out of the reader.

**Red → green:** `mise run test-file -- src/features/configuration/general.test.ts` — the saved-choice assertion fails, then all cases pass with no writes.

### 2. Normalize provider and model records

**Seam:** `readModelConfiguration(reader, referencedIds)`. **Files:** Models row.

- [ ] **Red:** Save a custom provider with a manual model and an overridden remote model. Change sync timestamps, error text and discovered facts. Expect the same user configuration in both reads.
- [ ] **Green:** Replace unchecked array casts and ad hoc serialization in `store.ts` with owner codecs. Validate object shapes, enum values, finite numbers, IDs and nullable overrides against the local contracts. Preserve runtime metadata in local writes. Keep existing revision checks and partial-draft retry behavior.
- [ ] Emit `providers` in ascending `sortOrder` with ID as tie-breaker. Keep `id, presetId, displayName, adapterId, baseUrl, enabled`. Position represents order. Exclude authorization flags, revision, credential state and sync metadata.
- [ ] Emit `items` ordered by provider position and model ID. Keep manual models, enabled models, models with user overrides, and models referenced by AI presets or channels. Pass referenced IDs from Tasks 3–4 at assembly time; test with an explicit ID set here. Keep `id, providerId, modelKey, origin, enabled, displayNameOverride, apiTypeOverride, capabilitiesOverride`. Rebuild nested overrides from declared capability names. Do not copy discovered catalog fields or an unselected remote inventory.
- [ ] Reject duplicate IDs, duplicate model keys within a provider, orphaned models and malformed arrays before filtering. Check URLs with `inspectBaseUrl` plus a portable-only guard: reject user information, queries and fragments. Do not infer permission to use HTTP or to send a local credential. Leave the saved URL untouched on failure.

**Red → green:** `mise run test-file -- src/features/models/persistence.test.ts` — discovery changes initially affect the result or lose the override, then produce identical values. Run `mise run test-file -- src/features/models/storage.test.ts`; partial-save and retry cases must still pass.

### 3. Separate preset intent from credential bindings

**Seam:** `readPresetConfiguration(reader)`. **Files:** Presets row.

- [ ] **Red:** Read a DeepL record with a valid local reference and no key at that reference. Expect its ID and engine choice, no credential field and no secret lookup.
- [ ] **Green:** Share the versioned envelope and stored-record checks with the store. Local validation still requires valid references where the existing type requires them. Build a distinct portable engine union. Never cast a portable preset to `TranslationPreset` or feed it into an execution path.
- [ ] Keep preset order, `id, name, enabled` and engine kind. Keep AI model order, temperature, output limit, reasoning option, ordered template IDs, names, both prompt texts and default template ID. Keep the normalized DeepLX endpoint. Google Web and Google Cloud need only their tag. Treat DeepL document upload opt-in as local consent, not portable authority.
- [ ] Require unique preset IDs, nonempty AI model IDs, unique templates within each preset and a valid default template. An unknown engine or item the UI would skip fails capture; it never silently shrinks the list. Leave local skipped-record handling intact.

**Red → green:** `mise run test-file -- src/features/presets/persistence.test.ts` — the missing-key record first disappears or leaks its reference, then survives without it. Run `mise run test-file -- src/features/presets/store.test.ts`; saved credentials and deletion behavior must still pass.

### 4. Normalize capability channels by type

**Seam:** `readChannelConfiguration(reader, registry)`. **Files:** Channels row.

- [ ] **Red:** Read ordered OCR channels with a local Paddle installation between two online channels. Expect only the two online choices in the original relative order, without credential references or installed revisions.
- [ ] **Green:** Share the collection envelope validator and serializer. Export the TTS storage key instead of duplicating its literal. Require a one-to-one match between order entries and records. Look up definitions by capability and channel ID, not ID alone.
- [ ] Return ordered lists under `detect, ocr, tts, dictionary`. Each entry has `id, enabled, config`. Use the definition's `config.parse` and explicitly construct these payloads: AI → ordered `modelIds`; Baidu OCR → `operation`; Azure TTS → `region`; Google TTS → `preferences` with voice tier, gender, language-sorted overrides, speaking rate and pitch; Google detection, Google Cloud detection and Google Cloud OCR → empty object.
- [ ] Keep unconfigured choices as disabled placeholders with `config: null`. Never treat local `configured` as proof of readiness. Exclude `dictionary/local` and `ocr/paddle` before touching device payloads. Reject unclassified IDs, unregistered portable definitions, invalid configured payloads and duplicate order entries. Do not run probes or read the vault.

**Red → green:** `mise run test-file -- src/features/configuration/channels.test.ts` — the ordered projection first fails, then passes for all four capabilities. Run `mise run test-file -- src/framework/integrations/channel-collection.test.ts`; local skip, enable and write protections must pass.

### 5. Split translation preferences at field level

**Seam:** `readTranslationPreferences(reader)`. **Files:** Translation row.

- [ ] **Red:** Change double copy, a card's collapsed state and the local OCR selection without changing the user's language pair or preset. Expect the same portable preferences.
- [ ] **Green:** Reuse the Quick Translate parser and share explicit local encoders. Separate strict image and document field checks from their UI fallback behavior. Preserve each store's default language semantics, including Quick Translate's nullable choices versus `AUTO_LANGUAGE` for images and documents.
- [ ] Keep source and target in each section. Under `quick`, keep `autoTranslate, markdownEnabled` and ordered cards with `id, presetId, templateId`. Under `image`, keep `presetId`; leave `ocrId` local. Under `document`, keep `presetId, route`. Do not start workers, probe services or change upload authorization.
- [ ] Test repeated card IDs, invalid route and present but unknown language. Fail strict reads instead of turning invalid stored values into default selections. Verify local saves still round-trip the excluded fields.

**Red → green:** `mise run test-file -- src/features/configuration/translation.test.ts` — device changes first alter the result or remove choices, then leave it unchanged.

### 6. Assemble one valid configuration graph

**Seam:** `readConfiguration(reader, registry)`. **Files:** Assembly row and the model reader from Task 2.

- [ ] **Red:** Use a disabled remote model referenced only by a fallback AI channel. Expect the model and its provider to be present. Remove the model and expect `broken_reference`, never an incomplete success.
- [ ] **Green:** Read general, presets, channels, models and translation in that order. Collect referenced model IDs from every AI engine and configured AI channel before filtering remote inventory. Construct the root in the declared field order. Retain disabled but existing targets. Do not resolve choices against a live signal, current network, or credential availability.
- [ ] Check model → provider, preset and channel → model, and template → owning preset. A missing required target blocks capture. For stale last-used choices, drop only cards whose preset no longer exists, set a missing card template to `null`, and clear stale image or document preset IDs to `null`. Do not change local records. Keep invalid default template IDs fatal.
- [ ] Verify that permuting map insertion order or changing local metadata preserves identical JSON. Reversing a fallback chain or editing a prompt must change it. An empty installation must produce complete defaults without writing them.

**Red → green:** `mise run test-file -- src/features/configuration/snapshot.test.ts` — the referenced model first disappears or a dangling edge succeeds, then both cases pass.

### 7. Detect reads that overlap configuration writes

**Seam:** `readConfiguration(reader, registry)` during a real store save. **Files:** Concurrent reads row and `src/features/models/storage.test.ts`.

- [ ] **Red:** Pause a model draft between its provider and model writes. A concurrent read must return `busy`, not a provider with an incomplete model list. Release the save and expect a complete read.
- [ ] **Green:** Track an active writer count and a generation number in the shared runtime. Increment both on entry to a logical portable save, before its first storage write. Decrement only the writer count in `finally` after all writes settle. The generation detects overlap, not success. Do not hold the guard during discovery, network requests or OS prompts. Keep each owner's existing queue.
- [ ] Wrap the models write-lock body, preset mutations, collection persistence, settings and translation writes. For parallel model writes, wait for every started operation even on rejection before releasing the guard. Preserve the existing error and retry result. Never count a failed save as a successful commit.
- [ ] Reject capture if a mutation is active at entry, or if the generation changes before returning. Test a complete intervening write, a delayed sibling after a rejection and a later successful read. After a settled partial save, read only committed storage and apply Task 6 checks. Do not promise rollback or cross-runtime atomicity.

**Red → green:** `mise run test-file -- src/features/configuration/snapshot.test.ts` — the paused save first yields a mixed result, then yields `busy` and recovers. Run `mise run test-file -- src/features/models/storage.test.ts` to check retry behavior.

### 8. Verify isolation and document the extension rule

**Seam:** `readConfiguration(reader, registry)` using records written by the real stores. **Files:** Handoff row and the owner responsible for any failed assertion.

- [ ] **Red:** Save connected provider, model, preset, channel and card records. Add distinct markers for a raw credential, a nested unknown field, a credential reference, a local path, history and a sync error. Reject any read outside the exact portable keys. Exercise valid and corrupt inputs. Add an unclassified field to an otherwise valid nested record to expose accidental object copying.
- [ ] **Green:** Correct the responsible owner if needed. Assert that no marker appears in the value or issue and no local record changes. A policy test that already passes is regression evidence; do not weaken the implementation to force a failure.
- [ ] Add a short section to `docs/development.md`: owner, physical shape, portable fields, reference rules, local exclusions and required tests for a new field or channel. State that the snapshot contains private content and cannot be published as-is.

**Red → green:** `mise run test-file -- src/features/configuration` — any leaked marker, forbidden read, or write fails the suite. All owner and integration assertions must pass.

## Final validation

- [ ] Run `mise run verify-fast`, then `mise run test`. Expect successful formatting, lint, type checks, and the complete test suite. Confirm the new configuration tests ran, not just Cargo tests.
- [ ] Check existing model partial-save, preset skipped-record, channel protection, preference reload and startup coverage. No local save should depend on a snapshot, a file picker, or a network connection.
- [ ] Review the diff for new storage keys, credential reads, bulk storage enumeration and accidental startup work. None is required. If dictionary validator inputs change, also run `node .mise/scripts/generate-dictionary-validator.mjs --check`.

## Failure behavior and privacy

- Abort the entire read on invalid required data. Never clear, rewrite, silently repair, or upload anything. A later caller can retry `busy`; all other failures require a fresh read after correction.
- Do not log payloads, IDs, endpoint URLs, paths, prompts or raw storage errors. Use only fixed codes and section names if diagnostics are necessary. Do not read secrets to search for secrets.
- User-authored text and URL paths can contain private values even after structural filtering. This work does not guarantee a share-safe file, secure storage at rest, or consent to send data. A future import must validate again and must not reuse a secret for a changed endpoint.

## Rollout and risks

- Land the owner changes first. The snapshot remains an internal, on-demand API. Do not add a second database, a staging copy in the 5 MB Storage budget, a startup migration, or a second source of truth.
- The guard covers cooperating writers in one runtime only. NSH Storage change events omit this runtime's own writes. Before adding background or multi-runtime sync, verify the writer topology and establish a single writer or transactional boundary.
- Do not ship file I/O, restore, cross-key rollback, credential migration, encryption, OAuth, cloud providers, conflict resolution or UI in this change. Those features need separate decisions about trust, consent, recovery and transfer format.

**Open questions:** None for normalization. Confirm the proposed test seams before implementation. Revisit credential inclusion and import policy when designing transfer.
