# Implementation Plan

**Goal:** Add a derived SQLite headword index for enabled local MDict dictionaries so lookups use a B-tree and read definitions directly by record offset, without loading a full MDX key index into memory.

**Inputs:** Mr. Julian's direction on 2026-11-30: do not import full dictionary content; build only an archive index. Findings from the 2026-11-30 diagnosis: a 97.8 MB MDX with 3,402,564 entries has a 27.4 MB compressed key section, the current reader keeps the full key list resident (roughly 140 MB for that dictionary), and lookup is a linear scan. SQLite (`rusqlite` bundled) is already used for translation history.

**Assumptions:**

- The index is a derived cache in a separate `dictionaries.sqlite3` database. It is not backed up or merged. It contains headwords, source versions, and record spans, not dictionary content.
- The first local lookup or the settings page starts a background build for saved, enabled sources. Until the index is ready, keep the current MDX fallback. Do not wait for the build to answer a query.
- The Windows reference dictionary is the 3.4M-entry ECDICT from the diagnosis. Start with the existing bounded full reader for import, without a second full key list for the same source version. The prototype gate decides if that is sufficient.
- The target index size for this dictionary is 100–200 MB. A retained index over 300 MB requires a design review before UI integration. Record peak disk use separately.
- The existing WebView isolation and JavaScript gates are unchanged. Verify full-entry HTML and MDD behavior through native calls.

**Architecture:** The native index worker builds a B-tree keyed by source and exact decoded headword bytes. It shares the full MDX reader with the fallback during import and retires that reader after publishing a ready index. A ready lookup validates the source version and finds a record span in one SQLite snapshot. A record-only reader uses a checked block table to read the span. Companion MDD access does not open the full MDX. TSX requests builds and shows their status; the native worker owns deduplication, publication, and recovery. Start with a short-lived SQLite connection per lookup and measure the cost.

**Tech Stack:** Rust, `rusqlite` with the bundled SQLite feature, NSH native modules, TSX, existing `mdict-analysis` reader, SQLite WAL.

---

## Current Baseline

- The 3.4M-entry dictionary opens with a full key list. `Mdx::lookup` scans the list linearly and reads one record block. Measured: scan 2.2 s, scan plus one lookup 2.8 s.
- `Mdx::index_bytes()` counts `key.len() + 16` per entry; the actual `Vec<(u64, Vec<u8>)>` costs at least 32 bytes per entry, so the resident estimate is low.
- The native cache keeps at most four dictionaries and evicts above a 128 MiB estimated key-index budget.
- `ext/langnext-native/src/database/mod.rs` opens one `rusqlite` connection per operation. Reuse its migration runner, not its database file.
- The reader's record lookup currently rebuilds and walks the record-block table on every call. A B-tree alone does not remove this work.
- The existing Windows cache stamp compares file ID as well as size and modification time. The persistent index must not use a weaker identity.

## Out of Scope

- Storing record bytes, HTML, summaries, or MDD resources in SQLite.
- Changing lookup normalization, case handling, redirect semantics, or summary extraction.
- FTS, fuzzy matching, suggestions, or a search UI.
- Changing `scanLocal` to use the index. The settings preview keeps its current scan path.
- Automatic pruning of removed sources. A build can have an old configuration snapshot; it must never delete other sources. Removed sources do not take part in lookups.
- Progress percentages or retry on every lookup.
- Enabling the production WebView.

## File Map

- Create `ext/langnext-native/src/dictionary/index.rs` and `ext/langnext-native/src/dictionary/migrations/0001_dictionary_index.sql` for the cache schema, import, status, and indexed queries. Add store tests to `index.rs`.
- Modify `ext/langnext-native/src/database/mod.rs` to share database opening and migrations without changing the translation history database.
- Modify `ext/mdict-analysis/src/readmdict.rs` and `ext/mdict-analysis/NOTICE` for checked key spans and a record-only reader. Extend `ext/langnext-native/src/dictionary/tests.rs` for reader parity, cache handoff, and the opt-in large-dictionary measurement.
- Modify `ext/langnext-native/src/dictionary/mod.rs` for file versions, native jobs, cache handoff, and index-backed lookup, rendering, and resource access.
- Modify `src/platform/dictionary-native.ts`, `src/integrations/dictionary/channels/local.tsx`, and `src/integrations/dictionary/channels/local.test.ts` for the bridge types and background trigger.
- Modify `src/features/settings/__tests__/local-dictionary-app.tsx`, `src/features/settings/local-dictionary.test.tsx`, `locales/en.yml`, and `locales/zh-CN.yml` for the status line and its tests.
- Create `src/features/settings/__tests__/dictionary-index-app.tsx` and `.mise/tests/dictionary-index.test.ts` for the Windows native-module gate.

## Seams

- `Mdx::key_spans`, `try_new_for_records_with_limits`, `record_at`, and `has_key_index`: exact spans and bounded record access without keys.
- `dictionary::index::DictionaryIndex`: versioned publication and a single-snapshot ready hit, ready miss, or fallback decision.
- `DictionaryNative.lookupLocal`, `lookupInDictionary`, `renderEntry`, and `readResource`: equivalent results with no full MDX key reader on the ready path.
- `DictionaryNative.indexLocal` and `indexStatus`: one active build per source version and recovery after failure or restart.
- Local channel execution and settings: schedule background work without changing results, and stop status polling at a terminal state.

## Tasks

### Task 1: Add checked key spans and record-only access

**Seam:** `Mdx::key_spans`, `try_new_for_records_with_limits`, `record_at`, and `has_key_index`.

- [ ] **Red:** In `dictionary/tests.rs`, add `index_reader_` cases for both the v2 and v3 fixtures. Compare record bytes with full-reader lookup for ordinary keys and the last entry. For the duplicate v2 key, verify both distinct spans in file order, then compare the first span with normal lookup. Assert that opening for records does not load keys.
- [ ] **Green:** Split header and record-block discovery from key decoding in `ext/mdict-analysis/src/readmdict.rs`. Discover the v1/v2 record section by checked length and seek, and the v3 record section by checked section offsets. At record-only open, prepare one bounded block table with cumulative decoded offsets. Find the block by binary search and decode only the required block. Keep the current range checks and full-reader behavior.
- [ ] Export key spans as `(key_bytes, start, end: Option<u64>)`. Use the same decoded key bytes as the existing exact lookup. Offsets refer to the decoded record stream, not physical MDX bytes. An absent end means the last record and must use the existing reader's end rule. Update `ext/mdict-analysis/NOTICE`.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_reader` — red: missing entry points or failed parity; green: both reader formats pass.

### Task 2: Add a versioned SQLite index store

**Seam:** `dictionary::index::DictionaryIndex`.

```sql
CREATE TABLE dictionary_sources (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  source_stamp BLOB NOT NULL,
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
  record_end INTEGER,
  position INTEGER NOT NULL,
  PRIMARY KEY (source_id, key, position)
) WITHOUT ROWID;
```

`source_stamp` stores a versioned encoding of the length, modification time, and file identity. Preserve the Windows `FileStamp` file ID. Use device and inode from file metadata on Unix. If a reliable stamp is unavailable, do not publish or use a persistent index for that source. Check all conversions between offsets and SQLite integers. `NULL` end represents the last record. The first occurrence wins for duplicate keys.

- [ ] **Red:** Test exact BLOB lookup and duplicate order, replacement from stamp A to stamp B, and rollback of a failed import. Test that a query made while the source is not ready returns a fallback decision, not a ready miss.
- [ ] **Green:** Add `database::open_file(directory, file, migrations)` and retain `database::open_at` for translation history. Initialize the index database with WAL and enable foreign keys on each connection. Configure the write timeout separately from the foreground lookup: a busy or inaccessible database must return control to the MDX fallback without waiting for an import.
- [ ] Implement one lookup that reads the source stamp, readiness, and optional span in the same SQLite snapshot. Distinguish a ready miss from a missing or invalid index. Commit `importing` before the entry write. Replace only this source's rows and publish `ready` in one transaction. On failure, roll back entries and update the error only for that import's source version.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::index::tests::index_store` — red: missing store operations or result assertions fail; green: store tests pass.

### Task 3: Import one verified MDX version

**Seam:** `DictionaryIndex::import_mdx`.

- [ ] **Red:** Test fixture import, corrupt input, and replacement with the same length and modification time on Windows. Replace the file during import and assert that the rows from the old file cannot become a ready index for the replacement.
- [ ] **Green:** Resolve the canonical path and capture the file stamp before opening the reader. Use the existing full MDX reader for the span iterator and reuse the same reader as the lookup fallback for that version. Write spans with a prepared statement. Recheck the source before publication. If it changed, abort publication; the status query reports stale for the replacement stamp. Store only source metadata and spans.
- [ ] Run one import at a time. Have fallback and import obtain the same full-reader handle for a source version instead of opening separate large key lists. After commit, stop admitting the ready version to the full-reader cache, evict its previous entry, and drop the import handle. In-flight calls can finish and release their handles. A late fallback open must not put a ready version back into the full cache.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::index::tests::index_import` — red: same-stamp replacement or publication checks fail; green: import and replacement cases pass.

### Task 4: Use the index for summary lookup and measure the hot path

**Seam:** `DictionaryNative.lookupLocal`.

- [ ] **Red:** Verify indexed hits, misses, and redirects against the full reader in configured source order. Prove that ready hits and misses do not use the full key reader. With no index, verify the fallback and `indexPending`. After a ready index is built, replace the MDX before its record is read and verify that the old span cannot be read from the new file.
- [ ] **Green:** Resolve sources in the current order. Use the snapshot query for each ready source and follow redirects inside the same source version. Use the record-only reader with a file handle that matches that version; recheck identity at read and discard the result if the source changes. Never pair cached blocks with an unchecked new file at the same path. On a stale or unavailable index, fall back. Set `indexPending` when any configured source can start a build, including a later source when the lookup returns an earlier hit. A failed source is pending only when it is eligible for the session retry in Task 6.
- [ ] Keep a bounded record-only cache keyed by canonical path and full stamp. Cache the block table, not the full key list. A database error on the ready route can use a temporary full reader, but must not restore a persistent full-reader cache entry for a ready version.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_lookup` — red: indexed-path, no-full-reader, or replacement assertions fail; green: all summary lookup cases pass.

### Gate A: Measure a real large dictionary before UI integration

- [ ] Add an ignored native measurement `dictionary::tests::index_benchmark_ecdict` to `dictionary/tests.rs`. Accept `LANGNEXT_MDICT_BENCH_FILE` and `LANGNEXT_MDICT_BENCH_KEY` for the existing licensed file and a known exact key. Use `LANGNEXT_MDICT_BENCH_MODE=baseline` for the existing full-reader lookup and `LANGNEXT_MDICT_BENCH_MODE=indexed` for the import and ready lookup. Write the derived database to a temporary directory. Do not print the key or dictionary path in results.
- [ ] Run `cargo test --release --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_benchmark_ecdict -- --ignored --nocapture` in each mode. Use the same fixture, build profile, and machine. Record build time, peak and post-ready process working set, retained DB size after checkpoint, peak combined SQLite DB and sidecar size, and median of 20 warm exact lookups. Confirm that warm queries do not open the full key list.
- [ ] Continue to Task 5 only if the build completes in under 90 s, the warm median is under 50 ms, and post-ready memory is lower than the full-reader baseline. Expect a retained DB around 100–200 MB; stop if it exceeds 300 MB. Record the measured import peak and check for duplicate full key lists. If the peak remains too high, consider streaming spans by key block. If the DB size or latency fails, revisit the design and repeat the gate before TSX work.

### Task 5: Use the ready index for full entries, links, and audio

**Seam:** `DictionaryNative.renderEntry`, `lookupInDictionary`, and `readResource`.

- [ ] **Red:** Compare rendered HTML, size flags, resource counts, and linked results with the fallback for the v2 and v3 fixtures. Cover rendering with and without assets, a failed MDD, and audio bytes. Assert that none of these ready paths opens the full MDX key list.
- [ ] **Green:** Reuse the versioned span and record reader from Task 4 for full entries and links. Separate companion MDD access from `open_mdx_arc` in both rendering and `read_resource_sync`. Validate the dictionary reference and stamp without loading keys. Preserve MDD limits, asset-free degradation when the MDD fails, and the existing error for a missing audio resource.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_render`, `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_lookup_in_dictionary`, and `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_resource` — red: missing indexed path or full reader opens; green: parity and no-full-reader cases pass.

### Task 6: Schedule builds and recover interrupted imports

**Seam:** `DictionaryNative.indexLocal`, `indexStatus`, and local channel execution.

- [ ] **Red:** Verify that a lookup and a settings request with overlapping source lists share one native build per source version. Cover an active import, a persisted `importing` row with no active job after restart, and a failed import retried once on settings open or the first local lookup after restart. A repeated lookup in the same session must not retry that failure. A config change during import must not delete or supersede another source's ready index.
- [ ] **Green:** Add `indexLocal(files, directories, trigger)`, with trigger `lookup` or `settings`, and `indexStatus(files, directories)`. The native worker owns its active jobs by canonical path and stamp and reports a queued or running job as `importing`. A persisted `importing` row with no active job is `stale` and rebuildable. An explicit settings open can retry a failed stamp; the first lookup in a new app session can retry it once. TSX requests builds only from enabled lookups and saved, enabled settings. Do not prune from either entry point.
- [ ] Add the native bridge types and calls in `src/platform/dictionary-native.ts`. After a lookup reports `indexPending`, request the build without awaiting it, then return the current lookup result. Coalesce overlapping TSX requests for one configuration if useful, but require native deduplication regardless of request order. Update the settings test runtime with explicit index operations.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib dictionary::tests::index_api` and `nsh test src/integrations/dictionary/channels/local.test.ts` — red: duplicate build, missed recovery, or blocking trigger; green: native and TSX tests pass.

### Task 7: Show status without blocking settings

**Seam:** Local dictionary settings status line.

- [ ] **Red:** After the source preview settles, open settings for a saved, enabled channel. Test status before the native job starts, during import, and after success or failure. Check that a failed index leaves Save available, that a changed draft does not start another retry, and that closing settings stops polling.
- [ ] **Green:** Start one settings-triggered request per page open and saved configuration. Poll while the request is outstanding or the native status reports queued or importing; do not stop on an initial `missing` result before the build starts. Stop at a terminal state or on cleanup. Ignore late results from old saved configurations. Keep the status separate from the preview's busy state, and keep the runtime on JSX props. Add the indexing and failed strings to both locale files.

**Validation:** `nsh test src/features/settings/local-dictionary.test.tsx` — red: missing status, duplicate retry, or premature polling stop; green: settings tests pass.

### Task 8: Verify the native bridge on Windows

**Seam:** Native index APIs in the Windows host.

- [ ] **Red:** Create `src/features/settings/__tests__/dictionary-index-app.tsx` and `.mise/tests/dictionary-index.test.ts`. Use the repository fixture and an isolated app data directory. Build an index, observe ready status, perform an exact lookup, and render the native HTML fragment.
- [ ] **Green:** Verify that the native methods work through the real host and that the HTML matches the fixture. Use the Rust tests from Tasks 4–5 to verify that the ready route cannot use the full reader. Do not mount or enable the production WebView for this check.

**Validation:** `nsh test .mise/tests/dictionary-index.test.ts --target windows` — red: absent native exports or wrong state/result; green: the real Windows host test passes.

## Final Validation

- Run `mise run format-check`, `mise run lint`, and `mise run check`.
- Run `cargo test --manifest-path ext/langnext-native/Cargo.toml`, `nsh test src/integrations/dictionary/channels/local.test.ts`, and `nsh test src/features/settings/local-dictionary.test.tsx`.
- Run the Windows native index gate and record the Gate A measurements. Repeat the measurement if the reader, lookup, or schema changes after Gate A.
- Run `mise run verify`. Report the known window-size test failure separately if it still reproduces at base `3d8758f`. Do not change that test for this work.
- Check the large dictionary's summary, native HTML fragment, and MDD resource bytes against the fallback. The production full-entry UI remains outside this validation.

## Failure and Recovery

- Missing or stale index, busy database, unsupported schema, or unverifiable source version: use the MDX fallback and do not serve unchecked offsets. Do not enqueue repeated builds for an unavailable database or delete an unsupported database automatically.
- Interrupted import: discard partial rows, and treat an `importing` row with no active native job as stale. Restore it on a permitted build trigger.
- Failed source: report the failure and keep other sources usable. Retry only on settings open or once after app restart, not on every query. A changed file version can start a new build.
- Removed or disabled source: do not query it or start new work for it. A job that already started may finish, but it must not delete or overwrite another source or a newer source version.
- The DB, WAL, and related sidecars form one derived cache. If manual recovery is necessary, remove them with the app stopped; do not touch `langnext.sqlite3`. No user configuration migration is needed.

## Privacy and Security

- Store headwords, source metadata, and offsets only. Use bound SQL parameters. Do not store definitions, translations, media, credentials, or API keys.
- Do not log dictionary paths, terms, or record content. Log stable codes and counts. Indexing does not make network requests.
- Keep existing MDX/MDD limits and version checks on the record-only route. Do not change the production WebView's permissions.

## Open Question

Gate A must confirm the build time, memory reduction, disk use, and lookup latency on the reference dictionary. If it fails, revise the native design before implementing settings status or background integration.

## Record (2026-12-01)

- **Reader:** `ext/mdict-analysis` now provides `key_spans()`, `record_at()`, `has_key_index()`, and a record-only constructor that skips key decoding. The full-reader path remains the oracle.
- **Index store:** `dictionaries.sqlite3` uses schema version 1, WAL, a 5 s busy timeout, and two tables. Imports replace entries in one transaction; interrupted imports are reset and retried under a single import lock.
- **Lookup and render:** index hits read only the matching record block; misses in a ready index do not open the full MDX key list. Missing, stale, importing, or failed sources fall back to the current reader and report `index_pending` where a build can help. Full entry and linked entries use the same spans; MDD assets stay on demand. The full-reader cache entry is dropped after its index becomes ready.
- **TSX:** index-pending lookups start one background build per configuration; settings starts a build for a saved enabled configuration after the preview settles, shows indexing/failure copy, and polls until ready.
- **Measured with the 3.4M-entry ECDICT enhanced dictionary:** both dictionaries imported in 7.6-8.6 s through the Windows app probe (18.2 s in the isolated Rust test); 20 warm exact lookups averaged 23.9 ms; the index file was 135,467,008 bytes (about 129 MiB) for 3,402,564 entries. The current file is indexed and reports `ready`, and `hello` resolves with `indexPending=false`.
- **Validation:** `cargo test` passes 86 library tests, 12 integration tests, and 5 additional integration tests. Local dictionary tests pass 6/6; settings tests 7/7; full-entry 4/4; dictionary drawer 2/2; the Windows native index gate passes 1/1. `mise run test` reports 1092 passed, 2 failed, 12 skipped: the known window-fit failure and one OCR capability timing failure that passes when rerun alone. `format-check`, `lint`, `check`, and `build` pass.
- **Not captured:** the test host's data directory is ephemeral, so the index size above came from an isolated temporary database; no packaged app data was measured.
- **Open follow-up:** the settings preview still opens the full MDX to scan a source; index-aware scanning is not part of this change.
- **Follow-up display fix:** styled records now substitute their MDX stylesheet and strip residual backtick markers; the summary extracts bracketed IPA and a part-of-speech prefix, and keeps frequency notes and Collins markers such as `(中高 2238/2319)` and `-K3` in a separate muted metadata line. The display caps are now 24 definition lines, 1,000 characters per line, and four phonetics; raw extraction scans 64 lines so metadata after visible glosses still survives. The real ECDICT `hello` entry now renders as `[hә'lәu]`, `interj.`, `喂, 嘿`, with `-K3 · (中高 2238/2319)` below.
- **Chinese dictionary structure:** pinyin classes now become phonetic lines, Chinese part-of-speech tags are split from definitions, and paired `_zh`/`_en` example spans become the structured example and translation. The real 汉英词典（第三版） `验证` entry renders as `拼音 yànzhèng`, `动`, `verify; prove:`, with example `验证理论` / `verify a theory`.
- **HTML-first local entries:** production now passes `preferHtmlEntry`; a local MDX hit opens the dictionary's sanitized HTML/CSS in a read-only WebView with JavaScript disabled, so no per-dictionary summary rules are needed for display. The body is 360px and scrolls; the structured summary remains the fallback for unavailable WebView, oversize documents, or render failures. Interactive links and MDD audio remain behind the JavaScript approval gate. Windows gates verify both the read-only entry and the drawer integration.
