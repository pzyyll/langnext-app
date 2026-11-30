# Implementation Plan

**Goal:** Add a derived SQLite headword index for enabled local MDict dictionaries so lookups use a B-tree and read definitions directly by record offset, without loading a full MDX key index into memory.

**Inputs:** Mr. Julian's direction on 2026-11-30: do not import full dictionary content; build only an archive index. Findings from the 2026-11-30 diagnosis: a 97.8 MB MDX with 3,402,564 entries has a 27.4 MB compressed key section, the current reader keeps the full key list resident (roughly 140 MB for that dictionary), and lookup is a linear scan. SQLite (`rusqlite` bundled) is already used for translation history.

**Assumptions:**

- The index is a derived cache. It is safe to delete and rebuild, and it is not backed up or merged.
- The index uses a separate `dictionaries.sqlite3` database, not the user-data `langnext.sqlite3`.
- Indexing is lazy. An enabled channel starts an index build on its first lookup or when its settings page opens; until the build is ready, lookups use the current MDX path.
- Only exact-key lookup is in scope. Case folding, punctuation stripping, prefix search, FTS, full-content storage, and MDD media storage are out of scope.
- Definitions, full-entry HTML, images, and audio stay in the MDX/MDD files. SQLite stores headwords and record spans only.
- A 100-200 MB derived index for a 3.4M-entry dictionary is acceptable; Final Validation measures it.
- The index build may take tens of seconds. It runs on a blocking worker and never blocks the UI.

**Architecture:** A new `dictionary::index` module owns a WAL-mode SQLite database with two tables: `dictionary_sources` (path, stamp, title, entries, status) and `dictionary_entries` (source id, key bytes, record start/end, position). An index build opens the MDX once, copies `key_spans()` into the database, and drops the key list. A lookup resolves configured sources in priority order, queries `dictionary_entries` by exact key bytes, and reads only the matching record block through a new record-only MDX reader. The existing full-reader path remains as the fallback and as the test oracle. TSX starts background builds and shows indexing status; MDD resources remain on demand. Phase 1 opens a short-lived SQLite read connection per lookup, matching the existing database module; WAL keeps this cheap, and a cached read connection is added only if measurement misses the latency target.

**Tech Stack:** Rust, `rusqlite` with the bundled SQLite feature, NSH native modules, TSX, existing `mdict-analysis` reader, SQLite WAL.

---

## Current Baseline

- The 3.4M-entry dictionary opens with a full key list. `Mdx::lookup` scans the list linearly and reads one record block. Measured: scan 2.2 s, scan plus one lookup 2.8 s.
- `Mdx::index_bytes()` counts `key.len() + 16` per entry; the actual `Vec<(u64, Vec<u8>)>` costs at least 32 bytes per entry, so the resident estimate is low.
- The native cache keeps at most four dictionaries and evicts above a 128 MiB estimated key-index budget.
- SQLite is already available through [database/mod.rs](F:/workspace/labs/langnext/.agents/worktrees/dsh-b1c2e680-5694/ext/langnext-native/src/database/mod.rs). It opens one database per operation; the index reuses that pattern for phase 1 and measures whether a cached read connection is needed.

## Out of Scope

- Storing record bytes, full-entry HTML, summaries, or MDD resources in SQLite.
- Changing lookup normalization, case handling, redirect semantics, or summary extraction.
- FTS, fuzzy matching, suggestions, or a search UI.
- Reusing the index inside `scanLocal`; the settings preview keeps its current scan path in this plan.
- Background progress percentages; a binary importing/ready/failed status is enough.
- Automatic retry of failed imports on every lookup. A failed import is retried when the settings page opens or the app restarts.

## File Map

- Create: `ext/langnext-native/src/dictionary/index.rs` - index schema access, source status, import, pruning, exact lookup.
- Create: `ext/langnext-native/src/dictionary/migrations/0001_dictionary_index.sql` - schema version 1.
- Test: inline `#[cfg(test)]` tests in `ext/langnext-native/src/dictionary/index.rs` - index store tests with in-memory and temp-file databases.
- Modify: `ext/langnext-native/src/database/mod.rs` - expose a generic `open_file(directory, file, migrations)` and migration helper for the second database.
- Modify: `ext/langnext-native/src/dictionary/mod.rs` - declare the module, add `index_pending`, index-first lookup/render, index APIs, test-only `_at` helpers.
- Modify: `ext/langnext-native/src/dictionary/tests.rs` - reader, lookup, render, and API integration tests.
- Modify: `ext/langnext-native/vendor/mdict-analysis/src/readmdict.rs` - key spans, record-only constructor, record-at API, key-index presence flag.
- Modify: `ext/langnext-native/vendor/mdict-analysis/NOTICE` - document the added bounded APIs.
- Modify: `src/platform/dictionary-native.ts` - runtime types and native bridge methods for indexing and status.
- Modify: `src/integrations/dictionary/channels/local.tsx` - background index trigger, in-flight dedupe, settings status/polling.
- Modify: `src/integrations/dictionary/channels/local.test.ts` - trigger, dedupe, and fallback tests.
- Modify: `src/features/settings/__tests__/local-dictionary-app.tsx` - stub index methods and controllable status.
- Modify: `src/features/settings/local-dictionary.test.tsx` - status line and sequencing tests.
- Modify: `locales/en.yml`, `locales/zh-CN.yml` - indexing and failure messages.
- Create: `src/features/settings/__tests__/dictionary-index-app.tsx` - Windows native-module gate app.
- Create: `.mise/tests/dictionary-index.test.ts` - Windows end-to-end index gate.

## Seams

- **Seam:** `mdict_analysis::Mdx::key_spans`, `Mdx::try_new_for_records_with_limits`, `Mdx::record_at`, `Mdx::has_key_index` - exact key spans, record bytes by offset, and a record-only reader that does not load keys.
- **Seam:** `dictionary::index::DictionaryIndex` - import rows, report source state, look up an exact key, and prune unconfigured sources.
- **Seam:** `DictionaryNative.lookup_local` - an index hit produces the same summary as the MDX path; a missing or stale index falls back and reports `indexPending`.
- **Seam:** `DictionaryNative.render_entry` and `lookup_in_dictionary` - full entry and linked entries read records by index span; assets still use MDD.
- **Seam:** `DictionaryNative.index_local` and `index_status` - import configured sources and report ready/importing/stale/failed states.
- **Seam:** `LocalDictionaryRuntime.indexLocal` / `indexStatus` and `LocalDictionaryChannel.execute` - one background build per configuration, triggered by an index-pending lookup.
- **Seam:** Local dictionary settings status line - indexing/failed states are visible, polled, and stop when ready.

## Tasks

### Task 1: Reader key spans and record-only access

**Seam:** `Mdx::key_spans`, `Mdx::try_new_for_records_with_limits`, `Mdx::record_at`, `Mdx::has_key_index`

**Outcome:** The reader can enumerate each key with its record span, open the header and record blocks without loading the key list, and read one record by absolute offset. The full-reader path is unchanged.

**Files:**

- Modify: `ext/langnext-native/vendor/mdict-analysis/src/readmdict.rs`
- Modify: `ext/langnext-native/vendor/mdict-analysis/NOTICE`
- Test: `ext/langnext-native/src/dictionary/tests.rs`

**Steps:**

- [ ] **Red:** Add `index_reader_key_spans_match_records` to `dictionary/tests.rs`. Open `langnext-v2.mdx`; assert `key_spans()` yields `mdx.len()` items; for `css` and the duplicated `dup` key, assert `record_at(start, end)` equals the bytes from `lookup`; assert the two `dup` spans appear in source order.
- [ ] **Red:** Add `index_reader_record_only_skips_key_index`. Open the fixture with `try_new_for_records_with_limits`; assert `has_key_index()` is false and `index_bytes()` is 0; read a known span with `record_at` and compare it with the full reader.
- [ ] **Green:** Factor MDict initialization so the header and record blocks can be initialized without `read_keys()`. Add `key_spans()` returning `(key: &[u8], start: u64, end: Option<u64>)`, where `end` is the next key offset or `None` for the last entry. Add `record_at(start, end)` that delegates to the checked `record_range`. Add `has_key_index()`.
- [ ] Update `NOTICE` with the added checked APIs.

**Validation:**

- Run: `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_reader`
- Expected red: compile failure because the methods do not exist, or a span/record assertion failure after a stub.
- Expected green: both `index_reader_` tests pass.

### Task 2: SQLite index store and schema

**Seam:** `dictionary::index::DictionaryIndex`

**Outcome:** A separate `dictionaries.sqlite3` database can import one source's spans, replace stale rows atomically, report source state, look up an exact key by bytes, and prune unconfigured sources.

**Files:**

- Create: `ext/langnext-native/src/dictionary/index.rs`
- Create: `ext/langnext-native/src/dictionary/migrations/0001_dictionary_index.sql`
- Modify: `ext/langnext-native/src/database/mod.rs`
- Modify: `ext/langnext-native/src/dictionary/mod.rs` (`mod index;`)
- Test: inline `#[cfg(test)]` in `index.rs`

**Schema:**

```sql
CREATE TABLE dictionary_sources (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  modified_ns INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  title TEXT NOT NULL,
  entries INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('importing','ready','failed')),
  error_code TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE dictionary_entries (
  source_id INTEGER NOT NULL REFERENCES dictionary_sources(id) ON DELETE CASCADE,
  key BLOB NOT NULL,
  record_start INTEGER NOT NULL,
  record_end INTEGER NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (source_id, key, position)
) WITHOUT ROWID;
```

`record_end = -1` means end-of-file. `position` is the zero-based occurrence order and preserves duplicate keys. Keys stay raw bytes; SQLite BLOB comparisons are exact.

**Steps:**

- [ ] **Red:** Add `index_store_imports_duplicate_keys_in_order`: import two spans for the same key plus one other key; assert `lookup` returns the first position, and the next position is still stored.
- [ ] **Red:** Add `index_store_reports_stale_and_replaces`: import with stamp A; query with stamp B and assert `Stale`; import with B and assert the old key is gone and `Ready`.
- [ ] **Red:** Add `index_store_prunes_unconfigured_sources`: import two paths; prune to one; assert the other source and its entries are gone.
- [ ] **Green:** Add `database::open_file(directory, file, migrations)` using the existing migration runner, and keep `database::open_at` as a wrapper. In `index.rs`, open `dictionaries.sqlite3`, set `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`, and `foreign_keys=ON`. Implement `DictionaryIndex` with `open_at`, `state(path, stamp)`, `begin_import`, `write_import`, `fail_import`, `lookup`, and `prune`.
- [ ] Begin an import by committing an `importing` source row so status polling can see it. Write entries and mark `ready` in one transaction; delete partial rows on failure and mark `failed` in a best-effort follow-up transaction.

**Validation:**

- Run: `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::index::tests`
- Expected red: missing module/types or failing assertions.
- Expected green: all `index_store_` tests pass.

### Task 3: Import an MDX into the index

**Seam:** `DictionaryIndex::import_mdx` (or `dictionary::index::import_mdx`)

**Outcome:** Opening a real MDX and copying its spans produces a ready source with the header title and entry count; a changed file stamp invalidates it; a corrupt file leaves no ready rows.

**Files:**

- Modify: `ext/langnext-native/src/dictionary/index.rs`
- Modify: `ext/langnext-native/src/dictionary/mod.rs` (reuse `FileStamp`, `canonical_or_original`, title helper)
- Test: inline tests in `index.rs`

**Steps:**

- [ ] **Red:** Add `index_imports_mdx_spans_and_metadata`: copy `langnext-v2.mdx` to a temp dir; open it with `Mdx::try_new_with_limits`; import; assert state `Ready` with `entries == mdx.len()` and the fixture title; assert `lookup` returns a span whose `record_at` bytes equal the full-reader lookup.
- [ ] **Red:** Add `index_reimports_when_stamp_changes`: copy a different fixture over the path or modify its length; assert `Stale`; import again and assert rows were replaced and the old key is absent.
- [ ] **Red:** Add `index_failed_import_is_not_ready`: truncate or corrupt the copy; import returns an error; state is `Failed` or absent and no ready lookup is possible.
- [ ] **Green:** Implement `import_mdx` using `key_spans()` and a batched prepared insert. Use `canonical_or_original` for the source path; use the MDX header title with the file-stem fallback; store the file stamp as `modified_ns` (0 when unavailable) plus `size_bytes`. Never store record bytes.

**Validation:**

- Run: `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::index::tests::index_import`
- Expected red: tests fail because the import API is missing.
- Expected green: all `index_import` tests pass.

### Task 4: Index-first local lookup with fallback

**Seam:** `DictionaryNative.lookup_local`

**Outcome:** Local lookup queries a ready index in configured source order, reads only the matching record block, and returns the same summary as the MDX path. Missing or stale indexes fall back to the current reader and set `indexPending` so TSX can build the index.

**Files:**

- Modify: `ext/langnext-native/src/dictionary/mod.rs`
- Modify: `ext/langnext-native/src/dictionary/tests.rs`
- Modify: `src/platform/dictionary-native.ts` (type only)
- Modify: `src/integrations/dictionary/channels/local.tsx` (type only; trigger is Task 6)

**Steps:**

- [ ] **Red:** Add `index_lookup_matches_mdx_and_reports_no_pending`: build an index for the fixture in a temp data dir; call a new `lookup_local_at(data_dir, term, files, dirs)` helper; assert the summary matches the existing MDX lookup and `index_pending` is false.
- [ ] **Red:** Add `index_lookup_falls_back_and_reports_pending`: with no index, lookup returns the fallback hit and `index_pending` is true.
- [ ] **Red:** Add `index_lookup_resolves_redirect_through_index`: look up the fixture redirect term; assert the resolved entry comes from the target key through the index path.
- [ ] **Green:** Add `LocalLookup.index_pending: bool`. In `lookup_local_sync`, resolve configured sources in the current order; for each ready source, query the index; on a hit, resolve `@@@LINK=` hops by querying the same source, open a record-only reader, read the span, and summarize. For non-ready sources, use `with_open_mdx`. Set `index_pending` when any configured source is missing/stale/importing; do not set it for a `failed` source. Update existing Rust test constructors for the new field.
- [ ] Add a small record-only reader cache keyed by path and stamp (at most four entries). The cache holds no key list.

**Validation:**

- Run: `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_lookup`
- Expected red: `index_pending` field missing or index path not used.
- Expected green: all `index_lookup` tests pass.

### Task 5: Index records for full entry and linked entries

**Seam:** `DictionaryNative.render_entry`, `DictionaryNative.lookup_in_dictionary`

**Outcome:** Rendering a full entry and following an entry link use the index span and record-only reader, with identical sanitized HTML to the MDX path. MDD assets are still read on demand.

**Files:**

- Modify: `ext/langnext-native/src/dictionary/mod.rs`
- Modify: `ext/langnext-native/src/dictionary/tests.rs`

**Steps:**

- [ ] **Red:** Add `index_render_matches_mdx`: build an index; render `css` with assets off and on through a new `render_entry_at` helper; compare HTML, `oversize`, and `skipped_assets` with the existing MDX render.
- [ ] **Red:** Add `index_lookup_in_dictionary_uses_index`: build an index; call `lookup_in_dictionary_at`; assert the hit matches the MDX path.
- [ ] **Green:** Resolve the term to a span through the index for ready sources. Open the record-only reader and read the record; pass the bytes to `render::render`. For assets, open the companion MDD as today; if the MDD is missing or invalid, keep the existing asset-free degradation.
- [ ] Keep the existing `with_open_mdx`/`with_open_assets` paths as fallback.

**Validation:**

- Run: `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_render`
- Expected red: helper missing or HTML mismatch.
- Expected green: both `index_render`/`index_lookup_in_dictionary` tests pass.

### Task 6: Index APIs and background trigger

**Seam:** `DictionaryNative.index_local`, `DictionaryNative.index_status`, `LocalDictionaryRuntime.indexLocal`, `LocalDictionaryChannel.execute`

**Outcome:** Native code imports all configured sources and reports status. TSX starts one background build when an enabled lookup reports `indexPending`, deduplicates concurrent builds, and keeps the current result as the fallback.

**Files:**

- Modify: `ext/langnext-native/src/dictionary/mod.rs`
- Modify: `ext/langnext-native/src/dictionary/tests.rs`
- Modify: `src/platform/dictionary-native.ts`
- Modify: `src/integrations/dictionary/channels/local.tsx`
- Modify: `src/integrations/dictionary/channels/local.test.ts`
- Modify: `src/features/settings/__tests__/local-dictionary-app.tsx` (runtime stub)

**Steps:**

- [ ] **Red (Rust):** Add `index_api_imports_and_reports_ready`: call `index_local_at` for the fixture; assert `indexed == 1`, `skipped == 0`, and status is `ready`; call again and assert `skipped == 1`.
- [ ] **Red (Rust):** Add `index_api_status_reports_missing_and_failed`: an empty directory reports `missing`; a corrupt file reports `failed`.
- [ ] **Red (TSX):** Add `local dictionary: an index-pending lookup starts one background build`: stub `lookupLocal` with a hit and `indexPending: true`; stub `indexLocal` with a deferred promise; run `execute` twice; assert one call; resolve and run again with `indexPending: false`; assert no new call.
- [ ] **Green (Rust):** Add async module methods `index_local(files, directories)` and `index_status(files, directories)` plus testable `_at` helpers. `index_local` resolves sources, skips ready stamps, imports missing/stale sources, prunes unconfigured paths, and returns `{ indexed, skipped, failed }`. `index_status` returns `{ path, state, entries }` for each source.
- [ ] **Green (TSX):** Add the runtime methods and types. Add a module-level `Map<string, Promise<void>>` keyed by the sorted source list. After `lookupLocal`, if `lookup.indexPending` is true, start the build without awaiting it; log failures with `createLogger('dictionary/local')` and remove the map entry when settled.
- [ ] Update every runtime stub with `indexLocal` and `indexStatus` defaults.

**Validation:**

- Run: `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_api`
- Expected red: module methods and `_at` helpers missing.
- Expected green: both `index_api` tests pass.
- Run: `nsh test src/integrations/dictionary/channels/local.test.ts`
- Expected red: the trigger test observes zero or two `indexLocal` calls.
- Expected green: the test file passes.

### Task 7: Settings indexing status and sequencing

**Seam:** Local dictionary settings status line

**Outcome:** The settings page starts indexing for a saved enabled configuration only after the source preview has settled, shows a localized indexing/failed line, and stops polling on ready. The status line never blocks editing or saving.

**Files:**

- Modify: `src/integrations/dictionary/channels/local.tsx`
- Modify: `src/features/settings/__tests__/local-dictionary-app.tsx`
- Modify: `src/features/settings/local-dictionary.test.tsx`
- Modify: `locales/en.yml`, `locales/zh-CN.yml`

**Steps:**

- [ ] **Red:** Add `local dictionary settings: shows and clears indexing status`: stub `indexStatus` returns `importing`, then `ready` after a storage change; open the local channel settings; assert the indexing copy appears, then disappears once ready.
- [ ] **Red:** Add `local dictionary settings: a failed index explains the fallback`: stub `failed`; assert the failed copy appears and Save remains available.
- [ ] **Red:** Add `local dictionary settings: indexing waits for the source preview`: stub `scanLocal` with a deferred promise; assert `indexLocal` is not called until the scan resolves.
- [ ] **Green:** Add a settings effect that watches `props.savedBinding`, starts `startIndex(runtime, saved.config)` only when saved-enabled and `preview` is not loading, and polls `indexStatus` every 1000 ms while the state is importing/stale. Use a monotonic generation counter and clear the timer on cleanup. Show `settings.dictionary.local.indexing` while any source is importing/stale and `settings.dictionary.local.indexFailed` when any is failed; hide otherwise.
- [ ] Add the English and zh-CN strings with bare labels.

**Validation:**

- Run: `nsh test src/features/settings/local-dictionary.test.tsx`
- Expected red: the status copy or sequencing is absent.
- Expected green: all local dictionary settings tests pass.

### Task 8: Windows native index gate

**Seam:** Native index APIs through the real Windows host

**Outcome:** A Windows test app builds an index for the repository fixture, observes `ready`, and performs an index-backed lookup and render. This validates the bridge and the data-dir wiring without a dialog.

**Files:**

- Create: `src/features/settings/__tests__/dictionary-index-app.tsx`
- Create: `.mise/tests/dictionary-index.test.ts`

**Steps:**

- [ ] **Red:** Add an app that calls `DictionaryNative.indexLocal([fixtureMdx], [])`, displays status, then calls `lookupLocal('css', [fixtureMdx], [])` and `renderEntry(token, 'css', false)`. Add a test that opens it with `--target windows`, waits for the ready and hit states, and asserts the HTML contains the fixture entry.
- [ ] **Green:** The test passes once Tasks 4-6 are implemented.

**Validation:**

- Run: `nsh test .mise/tests/dictionary-index.test.ts --target windows`
- Expected red: missing export or no ready status before the implementation.
- Expected green: one test passes.

## Final Validation

- Run: `mise run format-check` - expected: clean.
- Run: `mise run lint` - expected: clean.
- Run: `mise run check` - expected: clean.
- Run: `cargo test --manifest-path ext/langnext-native/Cargo.toml` - expected: all tests pass.
- Run: `nsh test src/features/settings/local-dictionary.test.tsx` - expected: all tests pass.
- Run: `nsh test src/integrations/dictionary/channels/local.test.ts` - expected: all tests pass.
- Run: `nsh test .mise/tests/dictionary-index.test.ts --target windows` - expected: passes.
- Run: `mise run verify` - expected: everything except the known pre-existing `quick window fits cards and translation content within the display work area` failure, which fails at base `3d8758f`.
- Manual measurement with the 3.4M-entry ECDICT enhanced dictionary:
  - Build the index through the app or a probe; record wall time and `dictionaries.sqlite3` size. Expected: under 90 s and roughly 100-200 MB; if the file exceeds 300 MB, stop and revisit the sparse-block design.
  - Run 20 warm exact lookups; record the median. Expected: under 50 ms per lookup, without opening the full key index.
  - Open the summary and full entry; verify the same text and assets as before.
  - Record the results in this plan under a `Record` section.

## Failure Behavior

- Index database missing, locked, or unavailable - use the existing MDX lookup; do not fail the query. Log one warning per configuration; do not retry from every lookup.
- Source file missing or stamp changed - report `stale`/`missing`, fall back to the MDX path, and set `indexPending` so a build can start.
- Import fails on a corrupt file - leave the source `failed`, roll back the entry transaction, and continue serving other sources through their indexes or the fallback.
- Process exits mid-import - the source stays `importing` or `failed`; the next settings open or app restart rebuilds it. The fallback keeps working.
- Duplicate keys - `position` preserves occurrence order; a lookup returns the first row for that key.
- End of file - `record_end = -1`; converting back to `u64` must be checked.
- Index schema newer than supported - treat the database as unavailable, fall back, and log; do not delete it automatically.

## Privacy and Security

- The index stores headwords and record offsets only, in the app data directory. It never stores translated text, definitions, API keys, or credentials.
- Dictionary paths and terms are user data. Log only stable codes and counts; do not log keys or record content.
- SQL uses parameter binding; keys are BLOBs and are never interpolated into SQL.
- MDX/MDD input remains untrusted and bounded by the existing reader `Limits`. The record-only reader reuses the same checked ranges and limits.
- The index build does not touch the network.

## Rollout Notes

- The new database is derived and safe to delete. If it is missing, the app falls back to the current reader and rebuilds on demand.
- No user configuration migration is needed. Existing local channels keep their paths and continue to work before the first index is ready.
- The first lookup after enabling may be slower because it uses the MDX fallback while the index builds; the settings status line explains the state.
- Index schema version 1 is tracked with SQLite `user_version`; a future schema change can drop and rebuild the cache without touching user data.
- The index DB should be excluded from user-data backups if the app has a backup feature; it can be regenerated.

## Risks and Mitigations

- Index database is larger than the source MDX - measure the 3.4M dictionary; if the file exceeds 300 MB, move to a sparse key-block index or store only hashes plus offsets.
- Import peak still loads the full key list once per source - import one source at a time, keep a global import mutex, and run it after the settings preview settles; measure peak working set.
- Record-only reader diverges from the full reader - test every fixture entry through both paths and compare bytes/HTML.
- SQLite write lock blocks reads - use WAL, a separate import connection, `busy_timeout`, and one import at a time.
- Stale rows serve an old definition - compare the file stamp on every state check; never treat `ready` as sufficient without a stamp match.
- Failed imports retry forever - mark `failed`, do not set `indexPending` for failed sources, and retry only on settings open or app restart.
- Settings polling races a closed page - use a generation counter and clear the timer; ignore late responses.
- First enabled lookup falls back and is slow - return the fallback result immediately and show indexing status; do not block on the build.

## Open Questions

- Is a 100-200 MB derived index acceptable for the largest supported dictionaries? This plan assumes yes and adds a 300 MB stop threshold before changing the design.
- Should indexing also start eagerly when a channel is enabled, instead of on the first lookup or settings open? The current plan keeps both lazy triggers to avoid blocking enable/save.
- Should the first lookup wait for the index build? This plan assumes no: it always returns the MDX fallback result and builds in the background.