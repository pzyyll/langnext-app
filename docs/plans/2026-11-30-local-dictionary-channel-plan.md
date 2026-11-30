# Implementation Plan

**Goal:** Add a local MDict (.mdx/.mdd) dictionary channel to Langnext, backed by a Rust native module, with a settings page that stores source folders, scans them automatically, and imports individual dictionary files.

**Inputs:** Mr. Julian's 2026-11-30 request (local dictionary channel; a configurable directory that is scanned automatically; manual import through a local file picker); the existing Dictionary capability (`src/features/dictionary/`, `src/integrations/dictionary/`); the shared capability settings host (`src/features/settings/capability-section.tsx`); the NSH Mixed app (`nsh.json`, `ext/langnext-native/`); and `mdict-analysis-rs` at rev 3bf852296b9e9500ef97c353c027f092501db144 (types `MDict`, `MDX`; methods `lookup`, `try_new`).

**Assumptions:**

- Phase 1 maps MDX HTML to a plain-text `DictionaryEntry`; images, audio, CSS, and original HTML layout are dropped.
- MDD files are detected and reported, but Phase 1 does not read them.
- A directory scan reads the top level only; it is not recursive.
- Manual imports register absolute file paths; the app does not copy dictionary files into its storage.
- A local miss falls through to the next enabled dictionary channel. When every channel misses, the not-found result of the highest-priority channel wins.
- Folder and file dialogs come from `rfd` in the native crate on Windows. On other platforms the settings page accepts a typed path; native dialogs there are a follow-up.
- The app is demo-stage: no compatibility shims for previously saved local-channel configuration.
- No `nsh.json` capability change is needed. Native code reads the paths directly, as the existing Win32 modules do; the `fs` capability only governs the TSX `fs/promises` module.

**Architecture:** Dictionary is already an integration capability with channels. Phase 1 adds a second channel, `local`, next to the existing AI channel. The channel definition stays thin: it validates a saved config of folder and file paths, asks the native module whether any source is readable, and delegates lookup to `DictionaryNative.lookupLocal`. A native library cache opens each MDX once (LRU, invalidation by modification time and size) and converts the first exact-key hit from HTML to a structured entry. The settings component is created by a channel factory that takes a runtime interface, so every branch is testable with a fake runtime while production uses the native module.

**Tech Stack:** NSH 0.7.0 Mixed (TSX plus `ext/langnext-native`), `nsh/test`, `mdict-analysis-rs` (git dependency), `scraper` for HTML parsing, `rfd` for native dialogs on Windows, `cargo test`, `nsh test`, and mise.

---

## Current Architecture Findings

| Fact | Evidence |
| --- | --- |
| Dictionary is a capability with channels | `CapabilityId = "tts" | "ocr" | "detect" | "dictionary"` in `src/framework/integrations/contracts.ts`; one dictionary channel (`ai`) in `src/integrations/dictionary/index.ts` |
| Channel config persists through the shared collection | `integrations.dictionary.v1` in `src/features/dictionary/store.ts` |
| Lookups run enabled channels in priority order and stop at the first `done` result | `src/framework/integrations/chain.ts`; `runDictionaryAttempt` and `executeLookupChain` in `src/features/dictionary/lookup.ts` |
| `not_found` currently stops the chain | `executeLookupChain` wraps every `execute` result as `done` |
| The drawer renders structured entries only | `src/features/quick-translate/dictionary-entry.tsx` uses `entry.phonetics`, `entry.senses`, `entry.forms` |
| NSH has no directory picker and `Picker.pickFiles` returns bytes, not paths | `.nsh/types/nsh/index.d.ts`: `PickedFile` has `file`, `name`, `type`, `size`, `status` only |
| Native modules are not gated by TSX capabilities | `ext/langnext-native/src/screen_capture.rs` uses Win32 screen APIs while `nsh.json` declares no screen capability |

## Data Flow

1. The user adds `local` in Settings, then adds one or more folders and/or imports .mdx files.
2. `LocalDictionaryConfig` is saved inside the dictionary channel collection.
3. Before a lookup, the channel asks `DictionaryNative.sourcesAvailable`; when no source is readable it reports `unconfigured` so the chain falls through.
4. `DictionaryNative.lookupLocal` resolves `files` first, then the .mdx files of each `directories` entry in order, opens or reuses a cached `MDX`, and calls `lookup` for the exact term.
5. The first hit is converted from HTML to `LocalDictionaryHit`; the channel maps it to `DictionaryEntry` and returns `{ kind: "entry" }`. A miss returns `{ kind: "not_found", term }`.

## File Map

- Create: `ext/langnext-native/src/dictionary/mod.rs` — DTOs, source resolution, MDX cache, scan/lookup/availability methods, native dialogs.
- Create: `ext/langnext-native/src/dictionary/html.rs` — HTML to `LocalDictionaryHit` extraction and its unit tests.
- Create: `ext/langnext-native/tests/fixtures/mdict/demov2.mdx` and `.../demov2.mdd` — MIT-licensed demo dictionary copied from `mdict-analysis-rs` rev 3bf8522 (7 entries, 6 resources).
- Modify: `ext/langnext-native/Cargo.toml` — add `mdict_analysis`, `scraper`, and Windows-only `rfd`.
- Modify: `ext/langnext-native/src/lib.rs` — declare the module and register `DictionaryNative`.
- Create: `src/integrations/dictionary/channels/local.tsx` — config schema, runtime interface, channel definition, native adapter, and Settings component.
- Create: `src/integrations/dictionary/channels/local.test.ts` — channel behavior with a fake runtime.
- Modify: `src/integrations/dictionary/index.ts` — export and register the local channel.
- Modify: `src/framework/integrations/chain.ts` — optional `continueOnValue` policy.
- Modify: `src/framework/integrations/chain.test.ts` — policy coverage.
- Modify: `src/features/dictionary/lookup.ts` — pass `continueOnValue` for dictionary results.
- Modify: `src/features/dictionary/dictionary.test.ts` — local miss falls through to AI; all-miss returns the first miss.
- Create: `src/features/settings/__tests__/local-dictionary-app.tsx` — test entry mounting the local Settings component with a fake runtime.
- Create: `src/features/settings/local-dictionary.test.tsx` — settings behavior tests.
- Modify: `src/features/settings/settings.test.tsx` — adjust dictionary add-dialog assertions that assume exactly one channel.
- Modify: `locales/en.yml` and `locales/zh-CN.yml` — new `settings.dictionary.local.*` keys.

## Seams

- **Seam:** `DictionaryNative.scanLocal(directory)` — returns one `LocalDictionaryInfo` per readable .mdx, with title, entry count, byte size, companion-MDD flag, or an error entry.
- **Seam:** `DictionaryNative.lookupLocal(term, files, directories)` — returns the first exact-key hit as `LocalDictionaryHit` or `null`; unreadable files are skipped.
- **Seam:** `DictionaryNative.sourcesAvailable(files, directories)` — true when at least one configured .mdx exists.
- **Seam:** `createLocalDictionaryChannel(runtime)` — returns a `CapabilityChannelDefinition` whose `config`, `describe`, `readiness`, `validate`, `saveAvailable`, and `execute` are driven by the runtime.
- **Seam:** `runChain(entries, run, policy)` with `policy.continueOnValue` — a `done` value can be remembered while later entries still run.
- **Seam:** `LocalDictionarySettings` — renders saved sources, scan results, and picker actions through the same runtime.

## Tasks

### Task 1: Native module scans a folder for MDict dictionaries

**Seam:** `DictionaryNative.scanLocal`

**Outcome:** `cargo test` proves that scanning a folder lists its .mdx files with metadata and reports an unreadable file without failing the scan.

**Files:**

- Create: `ext/langnext-native/src/dictionary/mod.rs`
- Create: `ext/langnext-native/tests/fixtures/mdict/demov2.mdx` and `demov2.mdd`
- Modify: `ext/langnext-native/Cargo.toml`, `ext/langnext-native/src/lib.rs`

**Steps:**

- [ ] **Red:** Copy the fixture files from `mdict-analysis-rs` and add `dictionary::tests::scan_lists_the_fixture_dictionary`: create a temp folder, place `demov2.mdx` and `demov2.mdd` in it, call the native function, and expect one entry whose `title` is non-empty, `entries` is 7, `bytes` is greater than 1000, and `hasResources` is true.
- [ ] **Green:** Add dependencies and the module skeleton:

  `mdict_analysis = { git = "https://github.com/pzyyll/mdict-analysis-rs", rev = "3bf852296b9e9500ef97c353c027f092501db144", default-features = false }`
  `scraper = "0.29"`
  Windows only: `rfd = { version = "0.18", default-features = false }`

  Define `LocalDictionaryInfo { path, title, entries, bytes, has_resources, error }` with `#[derive(JsObject)]`, register the module in `lib.rs`, and implement `scan_local` with `std::fs::read_dir` (extension `mdx`, case-insensitive), `MDX::try_new(path, None, false, None)`, `header().get("Title")`, and `len()`. Cache metadata by `(path, modified, len)`.
- [ ] Record the fixture provenance in a comment: `mdict-analysis-rs`, MIT, commit 3bf8522.

**Validation:**

- Run (red): `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::scan_lists_the_fixture_dictionary`
- Expected: test fails to compile because `scan_local` does not exist.
- Run (green): same command.
- Expected: 1 passed.

### Task 2: Native lookup returns a structured entry from MDX HTML

**Seam:** `DictionaryNative.lookupLocal`

**Outcome:** A lookup for `css` in the fixture returns two glosses taken from the two `<p>` blocks; a missing term returns `null`; an unreadable dictionary is skipped.

**Files:**

- Create: `ext/langnext-native/src/dictionary/html.rs`
- Modify: `ext/langnext-native/src/dictionary/mod.rs`

**Steps:**

- [ ] **Red:** Add extractor tests with inline HTML:
  - `<p>n. a fruit</p><p>v. to pick</p>` yields two senses with `partOfSpeech` `n.` and `v.`.
  - `<span class="phon">/ˈæpəl/</span><p>a round fruit</p>` yields one phonetic and one gloss.
  - `<script>bad()</script><br>first<br>second` yields no script text and two glosses.
  - Empty or tag-only HTML yields `None`.
- [ ] **Red:** Add `dictionary::tests::lookup_returns_paragraph_glosses` against the fixture: `lookup_local("css", ...)` returns a hit with two glosses containing `green` and `red`; `lookup_local("missing-term", ...)` returns `None`.
- [ ] **Green:** Implement `extract_entry(html, term)` in `html.rs`: parse with `scraper::Html::parse_document`; walk the body, emit a line at `br` and at block boundaries; collapse whitespace; drop blank, duplicate, and over-long lines (limit 8 lines, 400 characters each); strip a leading part-of-speech token matched case-insensitively from `n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|aux|abbr`; collect up to 3 `/.../` or `[...]` phonetics that contain IPA letters; return `None` when no gloss remains.
- [ ] **Green:** Implement the MDX cache in `mod.rs`: `Mutex<Library>` with a 4-entry LRU keyed by path, invalidated by modification time and size; resolve `files` first, then `directories` entries sorted by file name; skip files whose `try_new` or `lookup` fails, logging at warn with the path.

**Validation:**

- Run (red): `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::lookup`
- Expected: fails to compile or fails assertions.
- Run (green): same command.
- Expected: all dictionary tests pass.

### Task 3: Availability check and native folder/file dialogs

**Seam:** `DictionaryNative.sourcesAvailable`, `DictionaryNative.pickLocalDirectory`, `DictionaryNative.pickLocalFiles`

**Outcome:** The channel can tell whether a saved config still points at a readable dictionary; Windows users can pick a folder or .mdx files.

**Files:**

- Modify: `ext/langnext-native/src/dictionary/mod.rs`
- Modify: `ext/langnext-native/Cargo.toml`

**Steps:**

- [ ] **Red:** Add `dictionary::tests::sources_available_requires_an_mdx`: an empty config and a config with a missing path are false; the fixture path is true.
- [ ] **Green:** Implement `sources_available` with `Path::is_file` over `files` plus one `read_dir` per directory.
- [ ] **Green:** Implement dialogs behind `#[cfg(windows)]` with `rfd::AsyncFileDialog::new().add_filter("MDict", &["mdx"]).pick_folder().await` and `pick_files().await`, returning `FileHandle::path()` as a UTF-8 path. Do not use the blocking `FileDialog`: it would stall the async executor. Off Windows return `Err("unsupported")`.
- [ ] Manually open the dialog from a temporary debug call in `mise run dev` and confirm it appears above the app window and does not block the UI thread.

**Validation:**

- Run (red): `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::sources_available`
- Expected: fails to compile because the method does not exist.
- Run (green): same command.
- Expected: 1 passed.
- Manual: dialog smoke test; record the result in the task note.

### Task 4: Dictionary chain continues past a not-found result

**Seam:** `runChain` with `policy.continueOnValue`

**Outcome:** With local first and AI second, a local miss still produces the AI entry; when both miss, the first miss is returned.

**Files:**

- Modify: `src/framework/integrations/chain.ts`
- Modify: `src/framework/integrations/chain.test.ts`
- Modify: `src/features/dictionary/lookup.ts`
- Modify: `src/features/dictionary/dictionary.test.ts`

**Steps:**

- [ ] **Red:** Add a chain test: three entries returning `done` values 1, 2, 3 with `continueOnValue: () => true` returns 1; with `continueOnValue` false returns the first value immediately.
- [ ] **Green:** Extend `ChainPolicy` with `continueOnValue?(value: unknown): boolean`. In `runChain`, remember the first value it continues past and return it as `done` when no later entry succeeds.
- [ ] **Red:** Add a dictionary test with two channels: `local` returns `{ kind: "not_found" }` and `ai` returns an entry; expect the AI entry and `channelId "ai"`. A second case where both return not-found expects the local result and `channelId "local"`.
- [ ] **Green:** Pass `{ continueOn, continueOnValue }` from `executeLookupChain` in `src/features/dictionary/lookup.ts`; the value predicate reads `value.result.kind === "not_found"`.

**Validation:**

- Run (red): `nsh test src/framework/integrations/chain.test.ts`
- Expected: the new test fails because `continueOnValue` has no effect.
- Run (green): `nsh test src/framework/integrations/chain.test.ts` and `nsh test src/features/dictionary/dictionary.test.ts`
- Expected: both files pass.

### Task 5: Local dictionary channel definition

**Seam:** `createLocalDictionaryChannel(runtime)`

**Outcome:** A channel definition validates and saves `directories` and `files`, describes its source count, reports readiness from `sourcesAvailable`, and returns a mapped `DictionaryEntry` on a hit.

**Files:**

- Create: `src/integrations/dictionary/channels/local.tsx`
- Create: `src/integrations/dictionary/channels/local.test.ts`

**Steps:**

- [ ] **Red:** With a fake runtime, assert:
  - `config.defaults()` is `{ directories: [], files: [] }`; parse rejects non-string entries and accepts and trims valid arrays.
  - `describe` reports the source count, or `Not configured` when empty.
  - `readiness` is `unconfigured` without sources and when `sourcesAvailable` is false; `ready` when true.
  - `execute` maps `LocalDictionaryHit` to `DictionaryEntry` (`found: true`, phonetics, senses) and returns `{ kind: "not_found", term }` for `null`.
  - `execute` throws `DictionaryChannelError("cancelled")` when the signal is already aborted, and `DictionaryChannelError("unknown")` when the runtime rejects.
  - `validate` rejects an empty config and a config with more than 32 sources; `saveAvailable` mirrors it.
- [ ] **Green:** Implement the runtime interface, the native adapter (`scanLocal`, `lookupLocal`, `sourcesAvailable`, `pickLocalDirectory`, `pickLocalFiles`), the config schema, and the definition. Export `localDictionaryChannel = createLocalDictionaryChannel(nativeLocalDictionaryRuntime)`.
- [ ] **Green:** Keep the definition free of JSX for now; the Settings component arrives in Task 6.

**Validation:**

- Run (red): `nsh test src/integrations/dictionary/channels/local.test.ts`
- Expected: fails because the module does not exist.
- Run (green): same command.
- Expected: all tests pass.

### Task 6: Settings UI, registration, and localization

**Seam:** `LocalDictionarySettings` plus `dictionaryChannelDefinitions`

**Outcome:** The dictionary settings page offers the `local` channel, lists folders and imported files, shows scan results with title and entry count, adds and removes sources through the runtime, and saves only a valid config.

**Files:**

- Create: `src/features/settings/__tests__/local-dictionary-app.tsx`
- Create: `src/features/settings/local-dictionary.test.tsx`
- Modify: `src/integrations/dictionary/channels/local.tsx`
- Modify: `src/integrations/dictionary/index.ts`
- Modify: `locales/en.yml`, `locales/zh-CN.yml`
- Modify: `src/features/settings/settings.test.tsx` (only if an existing assertion counts dictionary channels)

**Steps:**

- [ ] **Red:** Add a test app that mounts `CapabilitySection` with a registry containing `createLocalDictionaryChannel(fakeRuntime)` and a seeded collection containing `local`. Tests:
  - The detail card shows `settings-dictionary-local-sources` and the empty hint when there are no sources.
  - `settings-dictionary-local-add-folder` calls `runtime.pickDirectory` and `onChange` records the returned path.
  - A seeded folder with two `scan` results renders both titles and the entry counts.
  - Removing a folder updates the draft config; `Save` is disabled while no source remains.
- [ ] **Green:** Implement the Settings component: a controlled path `Input` with an `Add` button (works without a dialog), `Browse…` buttons that call the runtime and commit the result, a list of folders and files with remove controls, a scan results list refreshed by an `effect` with a request counter for stale results, and inline error text.
- [ ] **Green:** Append `localDictionaryChannel` to `dictionaryChannelDefinitions` and export its config type.
- [ ] **Green:** Add keys under `settings.dictionary.local` in both locale files: `title`, `sources`, `folders`, `files`, `addFolder`, `importFiles`, `rescan`, `scanning`, `empty`, `entryCount`, `missing`, `invalid`, `remove`, `error.sourcesRequired`, `error.tooManySources`, `error.pickUnavailable`. Use `t()` everywhere; no literal user-visible strings.

**Validation:**

- Run (red): `nsh test src/features/settings/local-dictionary.test.tsx`
- Expected: fails because the channel and test app do not exist.
- Run (green): same command, then `nsh test src/integrations/integrations.test.ts`.
- Expected: both pass.

### Task 7: Verify the full flow on the desktop

**Outcome:** A real dictionary folder is added in Settings, the channel is saved and enabled, a Quick Translate lookup shows the entry, and the existing AI dictionary behavior is unchanged.

**Steps:**

- [ ] Run `mise run check`, `mise run lint`, and `mise run test`.
- [ ] Run `mise run dev`. Add the `local` channel, add a folder that holds a licensed .mdx, save, and enable it. Put `local` above `ai`.
- [ ] Look up a known headword in Quick Translate and in the selection drawer; confirm phonetics, senses, and the Anki save still work.
- [ ] Put `ai` above `local` and confirm an AI entry still fills the same UI.
- [ ] Confirm the log names unreadable dictionaries at warn and does not log definitions above debug.

**Validation:**

- Run: `mise run verify`
- Expected: formatting, lint, type checks, Rust tests, headless UI tests, and the build all pass.

## Final Validation

- Run: `mise run check` — expected: no TypeScript or Rust type errors; `.nsh/types` regenerated.
- Run: `mise run lint` — expected: oxlint and clippy with `-D warnings` pass.
- Run: `mise run test` — expected: `cargo test` for the native crate and every `*.test.ts(x)` passes, including the new local channel and settings tests.
- Run: `mise run verify` before delivery if the plan is executed in one branch.

## Failure Behavior

- Missing folder or file at lookup time: the native layer skips it; the channel reports `unconfigured` only when nothing readable remains.
- Corrupt .mdx: the scan returns an entry with `error`; the Settings list marks it invalid; lookup skips it.
- Empty extraction: the dictionary counts as a miss for that term, and the next dictionary or channel runs.
- Native rejection: the channel logs the term, not the definition, and throws `DictionaryChannelError("unknown")`.
- Cancellation: an aborted signal throws `cancelled` before and after the native call.
- Duplicate term across sources: the first source wins; manual files come before scanned folders.

## Privacy and Security

- The channel reads only paths the user configured. It never writes, uploads, or opens a network connection.
- Dictionary content stays on the device. Logs record paths and terms, never definitions above debug level.
- Native dialogs are the operating system's own. The app asks for no new `nsh.json` capability because the native module is trusted app code, not a TSX module.
- A path from a saved config is treated as untrusted input: the native layer canonicalizes it, requires a regular file with the `mdx` extension, and never follows paths into the app's own storage.

## Rollout Notes

- The new channel id is `local`; existing dictionary collections without it stay valid.
- The git dependency is pinned by commit and `Cargo.lock` is committed.
- `nsh check` regenerates `.nsh/types/langnext-native.d.ts`; do not commit `.nsh`.
- Windows is the verified dialog platform. macOS and Linux keep the typed-path path until a native dialog is added there.

## Risks and Mitigations

- Heuristic HTML extraction can flatten rich entries — Phase 1 accepts plain text; keep the extractor in one module with fixtures, and add HTML rendering later if users need it.
- `rfd` dialog threading may conflict with the NSH engine — validate manually in Task 3; fall back to the typed-path input if it misbehaves.
- Scanning many large dictionaries is slow because `try_new` parses the key list — cache metadata and the open handle LRU; add a header-only constructor to `mdict-analysis-rs` only if measurement shows a problem.
- Memory grows with the LRU — cap at 4 open dictionaries; dropping an entry frees its key list.
- Case-sensitive headwords miss case variations — Phase 1 matches exact keys; add a case-insensitive index in a later task.
- Adding a second dictionary channel can break tests that assume one available channel — Task 6 updates those assertions.

## Out of Scope

- Original HTML rendering, MDD images, audio playback, and dictionary CSS.
- Prefix, fuzzy, and inflected-form lookup.
- Per-dictionary enable, priority, and rename inside the local channel.
- Copying dictionary files into app storage.
- ECDICT, StarDict, and other formats.

## Open Questions

- Is plain-text extraction acceptable for the first release, or must the drawer keep the dictionary's original HTML layout?
- Should a local miss always fall through to AI, or only when the user places AI lower in the priority list? The plan assumes always.
- Is the `rfd` native dialog dependency acceptable, given that NSH has no directory picker?
- Should folder scans recurse into subfolders? The plan assumes top-level only.
