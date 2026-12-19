# AI PDF translation acceptance record

Date: 2026-12-19. Scope: plan `docs/plans/2026-12-18-ai-pdf-translation-plan.md`, tasks T01–T76.

## Host and PDF test prerequisites

- OS and architecture: Windows 11 Pro (Microsoft Windows NT 10.0.26300.0), x64.
- PDFium runtime: pinned `bblanchon/pdfium-binaries` revision `chromium/8206`, `win-x64`.
- Verified library: `pdfium.dll`, 8,073,216 bytes, SHA-256 `6cf559f7cfc9b780802a2416494b3b3043f67be8e09b08037a3b35e6a7002f8b`.
- Isolated test data directory: `target/agent-test-data/pdfium-job-data/runtime/pdfium/chromium-8206/pdfium.dll`.
- Known system CJK font: Microsoft YaHei (`C:\Windows\Fonts\msyh.ttc`) is installed. The Typst and overlay tests use this system font.
- Release builds do not include the debug test-root hook in `pdfium_runtime.rs`. Normal runtime lookup stays under the application data directory.

Reproducible staging step for this prerequisite (run explicitly outside the normal offline suite from the repository root on Windows x64; adjust the archive path if it is already in the verified cache):

```powershell
$archive = Join-Path $env:TEMP "pdfium-win-x64.tgz"
Invoke-WebRequest -Uri "https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8206/pdfium-win-x64.tgz" -OutFile $archive
if ((Get-Item $archive).Length -ne 4136978) { throw "archive size mismatch" }
$archiveHash = (Get-FileHash $archive -Algorithm SHA256).Hash
if ($archiveHash.ToLower() -ne "6b24b1d1247e2471ef90042546ec8500bffc3d6948b03c367bc148e87dd45489") { throw "archive digest mismatch" }
tar -xzf $archive -C $env:TEMP bin/pdfium.dll
$destination = "target/agent-test-data/pdfium-job-data/runtime/pdfium/chromium-8206"
New-Item -ItemType Directory -Force $destination | Out-Null
$library = Join-Path $destination "pdfium.dll"
Copy-Item (Join-Path $env:TEMP "bin/pdfium.dll") $library -Force
if ((Get-Item $library).Length -ne 8073216) { throw "library size mismatch" }
$libraryHash = (Get-FileHash $library -Algorithm SHA256).Hash
if ($libraryHash.ToLower() -ne "6cf559f7cfc9b780802a2416494b3b3043f67be8e09b08037a3b35e6a7002f8b") { throw "library digest mismatch" }
```

If this prerequisite is absent (including a clean checkout or a non-Windows host), the two PDF job tests are registered with `test.skip` and report skipped/blocked; the rest of the suite stays offline and does not fail. When the prerequisite is present on this host, both tests run against the real library and are not skipped.

The PDF job tests use the real `AiDocumentNative`, real `PdfiumRuntimeNative` verification, the real PDFium worker and real SQLite storage. They inject only provider HTTP responses through `fetchImpl`.

## T54 and T55 PDF image boundary evidence

Command: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`.

- T54 test `ai document job: pdf_render returns image content to the provider and pdf_crop stores an asset`:
  - Calls `pdf_render` with `source: "input"`, page 1, a 120×70 crop and 72 DPI.
  - Parses the next provider request body. The request contains an `image_url` data URL and a PNG with dimensions 120×70.
  - Calls `doc_extract_image` with `source: "pdf_crop"` and checks the stored asset result (ID, 120×70).
  - Calls `pdf_render` for full page 2 and checks the accumulated PNG images are 120×70 and 612×792.
  - The configured test model declares `image: true`; the request contains real image content, not a text placeholder.
- T55 test `ai document job: previews PDFs with scoped tools and finalizes the corrected overlay draft` now calls `pdf_render` with `source: "draft"` on the corrected overlay draft. The provider request body contains a 612×792 PNG from the real `render_pdf_bytes` branch. The test finalizes the corrected draft.
- Native command `mise run test-native -- --test ai_document`: 17 passed, 1 ignored. The ignored real-render test also passed earlier with `LANGNEXT_PDFIUM_TEST_LIBRARY_DIR=target/pdfium-verify/chromium-8206`.
- Native command `mise run test-native -- --test pdfium_runtime`: 4 passed.

## Same-format acceptance matrix

The plan matrix requires the real file picker and system document viewer with an approved live vision model. The host has no approved live model request and no interactive desktop session in this execution. Therefore every full desktop/viewer row below is **blocked**, not green. Automated boundary evidence is recorded separately in each row.

| Input → suggested output | What must survive | Automated evidence | Desktop / live-model acceptance |
| --- | --- | --- | --- |
| `sun.txt` → `sun.zh.txt` | Translated text, line boundaries, source encoding and BOM | Green: job tests `translates one line into same-format TXT bytes`, `preserves UTF-16LE BOM and CRLF on text export`, `keeps UTF-8 BOM state and LF newlines on export`; session tests for suffix, save-once/history and cancelled/colliding save retry | **Blocked**: no approved live model request and no interactive desktop picker/viewer run |
| `guide.md` → `guide.zh.md` | Translated prose, frontmatter keys, code, URLs, placeholders and indentation | Green: job tests `doc_inspect returns outline...`, `revises a Markdown draft with exact edits and protects its structure`, `lists and deletes a glossary...`; native protection checks in `ai_document` | **Blocked**: no approved live model request and no interactive desktop picker/viewer run |
| `letter.docx` → `letter.zh.docx` | Header, footer, styled runs, table, comments, footnotes and image relationships | Green: job tests `delivers a DOCX in two batches and reopens both edits`, `replaces one embedded screenshot with a composed asset`, `rejects a foreign draft...`; native `office_docx_inspects_all_parts_and_extracts_header_ranges`, `office_docx_edits_split_runs_and_preserves_xml_and_other_parts` (checks unrelated footer/comments/footnotes/media parts are byte-identical), `office_rejects_foreign_formats_and_keeps_replacements_scoped` | **Blocked**: no approved live model request and no interactive system viewer comparison of the reopened document |
| `Budget_2026.xlsx` → `Budget_2026.zh.xlsx` | Multiple sheets, selective shared-string edits, formulas and caches, merges, borders and requested widths | Green: job `updates workbook layout with renames and column widths`; native `office_xlsx_inspects_sheets_merges_and_extracts_cells`, `office_xlsx_protects_formulas_and_splits_shared_strings`, `office_xlsx_renames_unreferenced_sheet_and_sets_column_width`; picker/drop XLSX tests in `platform/document-files.test.ts`; native save-filter and openable-extension tests | **Blocked**: T75/T76 native Save As dialog and system spreadsheet viewer reopen need an interactive desktop session; no approved live model request |
| `brief.pptx` → `brief.zh.pptx` | Notes, fitted text boxes, chart links, master and animation | Green: job `measures a PPTX title and applies the computed font scale`; native `office_pptx_inspects_slides_edits_notes_and_scales_title_type` | **Blocked**: no approved live model request; full desktop viewer comparison of master/animation is not run |
| `Q3_Report.pdf` → `Q3_Report.zh.pdf` | Check A, B and mixed output separately; rendered source/draft comparison for order, glyph coverage, clipping, bilingual placement and images | Green: job `previews PDFs with scoped tools and finalizes the corrected overlay draft` (including `pdf_render` draft and corrected finalize), `reports Typst diagnostics, edits the source and finalizes a compiled PDF draft`, `assembles original, overlay and Typst drafts into one PDF`, `pdf_render returns image content to the provider and pdf_crop stores an asset`; native real PDFium crop test passed on this host; overlay replace/bilingual and assembly native tests pass | **Blocked**: no approved live vision-model request and no interactive system viewer comparison of rendered source/draft pages |

## Task coverage summary

| Tasks | Result | Evidence |
| --- | --- | --- |
| T01–T02 | Green | `ai_document` native `txt_extract...`, `released_source_handle...`; job TXT tests |
| T03–T05 | Green | `ai-job.test.ts` first translation, empty-response and invalid-finalization tests |
| T06–T11 | Green | `session.test.ts` AI route, preflight, save naming/history, cancelled save retry |
| T12–T18 | Green | `ai-job.test.ts` inspect, Markdown edit/protection, glossary, encoding/BOM, multi-range rounds, turn-limit/caps, progress |
| T19–T24 | Green | `ai-recovery.test.ts` path escape, cancellation, committed resume, task separation, confirmation, reopened result |
| T25–T28 | Green | `storage-reconstruction.test.ts`, `document-files.test.ts` route/XLSX picker/drop, native `document_files` tests |
| T29–T41 | Green | native Office DOCX/XLSX/PPTX/font tests and `ai-job.test.ts` Office edit/composition/foreign-draft tests |
| T42–T48 | Green | native `pdfium_runtime` tests and `platform/pdfium-native.test.ts` offline check, cancel/retry |
| T49–T55 | Green | native PDF inspect/render/overlay validation tests, real PDFium render test, T54/T55 job boundary tests above; ignored real render test passed manually on this host |
| T56–T62 | Green | native Typst compile/host-denial/assembly tests; job Typst diagnostic/finalize, mixed assembly and OCR-unavailable tests |
| T63–T74 | Green | `session.test.ts` AI route/gate/auto-target/stale-progress tests; `page.test.tsx` AI route/vision error/PDFium download cancel/retry/progress/cancel tests |
| T75–T76 | Automated Green; desktop manual **blocked** | Native `document_files` XLSX save filter and `app_paths` openable extension tests pass; `mise run dev` desktop Save As dialog and registered spreadsheet viewer reopen were not executed because no interactive desktop session is available |

## Test harness note (intentional out-of-plan change)

`.mise/tasks/test` intentionally invokes the full headless suite with bounded file parallelism:
`nsh test . --jobs "${LANGNEXT_TEST_JOBS:-2}"`. This is an out-of-plan test-harness stabilization change, not a plan feature task. It is kept because unlimited parallel test-file execution makes existing UI/configuration startup tests collide or time out on shared headless data (`review_required` journal state and blank startup frames); `mise run verify` and `mise run test` therefore run with this bound. `LANGNEXT_TEST_JOBS` overrides the bound when needed. Targeted commands such as `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` still run one file directly. This change was not reverted.

## Final validation and remaining blockers

- `mise run verify` runs the dictionary validator, `verify-fast` (format, lint, check), native/script/headless tests and the production build. Final run after the T54/T55 additions and native DOCX preservation assertion: exit 0; dictionary validator passed; `format-check`, `lint-ui`, `lint-native` and `check` passed; native tests 250 passed, 0 failed, 15 ignored (`ai_document` 17 passed, 1 ignored; `pdfium_runtime` 4 passed); headless suite 1943 tests, 1928 passed, 0 failed, 15 skipped; production build succeeded.
- Remaining **blocked** items, not counted as passes:
  - Interactive desktop T75/T76 native Save As dialog and system viewer reopen.
  - Full same-format matrix with an approved live vision model and real file picker/system viewers.
  - macOS and other platform artifacts (`mac-x64`, `mac-arm64`, `win-arm64`); only Windows x64 was run. This includes macOS `libpdfium.dylib` signature/load checks and macOS font coverage.
  - Clean-baseline package-size comparison against `c8016e97` for Windows and macOS packages.
  - Live OCR model inference (`PP-OCRv6 Small` resource not installed); `ocr_region` reports unavailability without downloading.
  - Live T54 provider turn through the desktop app; the offline real-native T54 boundary test passed on this host.

## Corrective pass for the 2026-12-19 fixes plan (R01–R20)

Scope: `docs/plans/2026-12-19-ai-document-translation-fixes-plan.md` from base `11098c00`. Repairs are committed locally through `135699b1`; earlier T01–T76 evidence above is preserved and is not relabelled as desktop/live acceptance.

### Repair evidence by ID and original task

| Repair | Original task mapping | Automated evidence (current host) | Red → green evidence |
| --- | --- | --- | --- |
| R01 | T21 | `mise run test -- tests/features/document-translation/agent/ai-platform.test.ts`: 3 passed. Production session stores AI work under the app data directory in `document-translation/agent.sqlite3`. | Red: reopened first request lost `glossary.json`; green after wiring the dedicated database and existing conversation/workspace recovery. Commit `0c767624`. |
| R02 | T24 | Same platform test: reopened completed task made zero provider requests, stayed `ready`, wrote no file/history before Save, and returned the original bytes on Save. | Already green after R01 persistence; test retained, commit `bd96f74d`. |
| R03 | T22 | Same platform test: changing target language created an empty workspace/conversation and no old glossary was visible; changing credential did not change task identity. Existing `ai-recovery` mismatch test remains green. | Already green after R01 persistence; test retained, commit `413eebd4`. |
| R04 | T23 | `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts`: 9 passed. With a SQLite trigger rejecting the intent write, zero provider requests were sent and the result was `storage`. | Red: provider received one request despite rejected intent; green after making `onSend` awaitable and awaiting durable intent before dispatch. Commit `38a3bbc9`. |
| R05 | T23 | Same recovery file: pending marker is cleared from committed pi-durable assistant/tool-result entries, not tool entry; reopening an uncertain request requires confirmation and confirmation covers only one retry. | Red: reopening after a committed no-tool-entry response still returned `needs-confirmation`; green after commit observation (`7e67507a`). |
| R06 | T23, T69 | `mise run test -- tests/features/document-translation/page.test.tsx`: 28 passed. Charge warning, Cancel and explicit Retry shown; Cancel sends nothing; selection change invalidates confirmation; Retry passes `confirmUnknown: true`. | Red: uncertain state showed generic failure and Start; green after session confirmation state and page actions. Commit `ad21772d`. |
| R07 | T29–T41, T69 | `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`: 27 passed. Office prompt and tool descriptions use `doc_apply_edits`/`baseDraftId`/draft finalize; DOCX job still reopens translated heading. | Red: DOCX request said workspace_file and omitted `doc_apply_edits`; green after format-specific prompt/schema. Commit `403717e4`. |
| R08 | T49–T56, T69 | Same AI job suite: PDF prompt names overlay, Typst compilation, assembly and `pdf_render`, calls `.typ` intermediate and finalizes a draft; PDF job tests pass with the staged real PDFium library. | Red: PDF prompt said workspace_file and lacked `pdf_overlay_page`; green after format-specific instructions. Commit `403717e4`. |
| R09 | T05, T20, T69 | Same AI job suite: binary `doc_finalize` schema only accepts `draft`/`draftId`; TXT/Markdown only accepts `workspace_file`/`path`. Wrong source gives a corrective error before export; TXT UTF-8/UTF-16 BOM tests still pass. | Red: DOCX `doc_finalize` with workspace_file reached native export and returned “not a valid office archive”; green after restricted schemas and execution guard. Commit `403717e4`. |
| R10 | T01 | `mise run test-native -- --test ai_document`: 18 passed, 0 failed, 4 ignored on the normal command. Added continuation-by-byte-offset tests. | Red: `next_line` skipped an unexhausted line (`Some(2)` vs `Some(1)`); green after byte-offset continuation. Commit `a51e248c`. |
| R11 | T01, T17–T18 | `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`: 27 passed. `doc_extract` exposes `lineOffset`, returns `nextLine`/`nextLineOffset`, and keeps the full JSON under a bounded 512 KiB tool output cap. | Red: lineOffset was absent and 64 KiB slice JSON was truncated at the default 50 KiB tool output bound; green after schema/forwarding/output limit. Commit `24d9a67e`. |
| R12 | T49–T51 | `mise run test-native -- --test ai_document -- --include-ignored`: 22 passed, 0 failed; new two-page `mapped-text.pdf` fixture with subset fonts. | Red: mapped CJK came back as Identity-H control characters; green with PDFium ToUnicode extraction on the existing worker. Commit `2d6873e8`. |
| R13 | T49–T55 | Same include-ignored native command: 22 passed, 0 failed. Fixture includes nonzero MediaBox origin; rendered-crop/reference-marker assertions pass. | Red: glyph bbox covered the adjacent blue reference mark; green with public page-coordinate glyph bounds used for crops and overlays. Commit `c47ebe95`. |
| R14 | T67 | `mise run test -- tests/features/document-translation/session.test.ts`: 30 passed. Cancelling while language detection is held aborts the detector and late completion creates no model job. | Red: detector signal was not aborted and late completion created a job; green after immediate token invalidation in `cancelAi`. Commit `ee55b1bb`. |
| R15 | T69 | `page.test.tsx` filter “warns about a text-only”: passed. Inline warning appears in empty state, Start disabled, Go to presets navigates; switching to vision preset removes only the capability restriction. | Red: empty AI state showed no warning; green after effective-capability check from model snapshot (no credential fetch). Commit `a6b7c5a2`. |
| R16 | T73 | `page.test.tsx` filter “allows switching a workbook”: passed. Local option is enabled while idle, XLSX retained, supported-format warning shown, Start blocked, switching back clears warning with no new request. | Red: Local parsing option was disabled for XLSX; green after enabling idle AI/Local switch. Commit `a6b7c5a2`. |
| R17 | T66, T75 | `page.test.tsx` filter “previews the resolved output name”: passed. Ready shows `Will save as Budget_2026.zh.xlsx`; cancelled save keeps it; success replaces it with `Saved to C:\\Out\\Budget_2026.zh.xlsx`. | Red (temporary removal of footer branch): preview text absent; green after `suggestedDocumentName` with resolved target. Commit `a6b7c5a2`. |
| R18 | T18, T74 | `page.test.tsx` filter “localizes PDF and workbook”: passed. Format-specific stage labels for PDF, XLSX and other; only actual event stage/unit shown; no count/percentage invented; existing Sun.txt progress test updated and passing. | Red: old page emitted generic “Translating · sheet 1/2” for every format; green after format-specific localized stages and indeterminate fallback before counts. Commit `a6b7c5a2`. |
| R19 | T67, T72, T74 | `page.test.tsx` “hides AI Cancel while Save As is open” passed; cancellation feedback test passes with selected file retained, no Save, and Start available. | Red: Cancel was shown in `saving`; green after limiting it to `preparing`/`detecting`/`processing`, connecting to R14 cancel and showing `Translation cancelled`. Commit `a6b7c5a2`. |
| R20 | T45 | `mise run test-native -- --test pdfium_runtime`: 5 passed, 0 failed. Test enters real native startup through the registry setup path and seeds isolated obsolete/current/staging revisions. | Red: obsolete revision remained after startup (assertion failure in new startup test); green after registering startup cleanup once before load. Commit `3e020aab`. |

Test-isolation and verification follow-ups: `82c3a19f` keeps platform test history isolated via injectable save/history seams; `fbcc2932` formats the repaired TS files; `135699b1` fixes lint/type findings in the new tests. No generated NSH declarations were edited.

### Final validation

- `mise run verify-fast`: exit 0 after final edits (format-check, lint-ui, lint-native, check).
- `mise run test`: first attempt was aborted by a host rustc allocation failure during an unbounded parallel build; retry with `CARGO_BUILD_JOBS=1` exited 0. It ran `test-native`, the node script tests, and the full headless suite: **1963 tests, 1945 passed, 0 failed, 18 skipped (19m 39s)**. Skipped cases are the existing conditional skips; the staged PDFium prerequisite was present for the real PDF job and native `include-ignored` evidence above.
- Targeted focused commands: `ai-platform.test.ts` 3 passed; `ai-recovery.test.ts` 9 passed; `ai-job.test.ts` 27 passed; `session.test.ts` 30 passed; `page.test.tsx` 28 passed; native `ai_document` normal 18 passed/4 ignored, `--include-ignored` 22 passed; `pdfium_runtime` 5 passed.
- `mise run test-desktop` remains **not counted as passed**. A targeted Windows desktop attempt, `nsh test tests/features/document-translation/page.test.tsx --target windows` (the same UI suite selected by `test-desktop`), exited 1: **8 passed, 20 failed before the test body** because NSH reports `open(..., { modules })` is unsupported on `--target windows`; this is a harness limitation, not a product assertion failure.
- Desktop follow-up (2026-12-19, after the resume request): actual Windows 11 `mise run dev -- --window-size 1040x720`, inspected through the displayed window at default and minimum size. Light and dark empty/blocked states showed the toolbar aligned, the PDFium missing strip and disabled Start; the dark appearance and the Chinese copy were legible. At minimum size the footer remained reachable by scrolling without clipping overlap. In the real native 打开 dialog the AI filter listed `PDF、DOCX、XLSX、PPTX、MD 和 TXT (*.pdf;*.docx;*.xlsx;*.pptx;*.md;*.txt)` and accepted `Budget_2026.xlsx`: the XLSX card showed 3.3 KB, the PDFium strip disappeared and Start enabled. Switching the same file to 本地解析 retained the file, showed `本地解析仅支持 TXT、Markdown 和 DOCX 文档。` and disabled Start; switching back to AI cleared the warning and re-enabled Start. After discarding the fixture, returning to 浅色 and emptying the selection, `storage.json` was byte-identical to the pre-check backup; the dev processes were stopped. Screenshots were captured locally in `docs/reports/evidence/` (ignored by the reports `.gitignore`; not committed because they show existing host history).
- Remaining **blocked / not counted as passes**: the downloading, processing, cancelled, ready and saved visual states require a live-model run; the approved six-format vision-model matrix, real Save As/system viewer reopen (`T75–T76`), full `mise run test-desktop` (blocked by the harness limitation above), and macOS/other platform artifacts. No approved live vision preset request was made (no paid requests), and no macOS host was available. No visual or live-model claim is made for the unlisted states.

## Follow-up: localized timeout retry and failure diagnostics (2026-12-19)

Trigger: after the R01–R20 pass, a live AI translation of `Invoice-I1NY2DHC-0011.pdf` failed on the local Windows dev run. The durable store showed conversation `59` / final generation `108` failed with `reason: model_error`, `detail: 联系服务商时请求超时。`, `stopReason: error`, `durationMs: 20051`; the terminal only showed the generic session warning. The last committed tool result was a `pdf_compile_typst` diagnostics result, and no `doc_finalize` succeeded.

Diagnosis:
- `pi-fetch` starts a 15,000 ms idle timer after response headers. The provider returned HTTP 200, then sent no further stream data for 15 s; the timer raised `timeout` after a 20,051 ms total request. This is a provider-stream stall, not a parser, PDFium or validate failure.
- `session.ts` logged only a fixed sentence and discarded the result code and durable detail; the page only showed the generic translation failure.
- pi-durable already enables model retries, but its retry classifier matches English provider-error text. `protectedStream` replaced the error message with the localized Chinese timeout text, so the timeout was not classified as retryable. Other retryable kinds (network, rate limit, server) had the same localization gap.

Fix (commit `395d5fe5`, with the existing timeout expectation updated in `14f9e7d8`):
- `AI_DOCUMENT_STREAM_IDLE_TIMEOUT_MS = 120_000` is passed only to the agent model created by the document job; the general `pi-fetch` 15,000 ms default and other AI callers are unchanged. `streamIdleTimeoutMs` is an explicit test/tuning override.
- `providerErrorMessageForRetry` keeps a machine-readable suffix for transient kinds (`[timeout]`, `[network_error]`, `[rate_limit]`, `[server_error]`); auth, invalid-request, invalid-response and cancelled errors are not marked. This lets the existing pi-durable retry policy classify localized errors and retry them automatically (default enabled, 3 retries, exponential backoff from 2 s).
- Failed AI results now carry optional `reason` and `detail` from the settled submission (or invalid-finalize/exception context). The session exposes them as `failureDiagnostic` and logs `AI document translation failed: <code> · <reason> · <detail>` (for example `model · model_error · 联系服务商时请求超时。 [timeout]`). The page renders a separate `document-failure-detail` line with `Failure code: %{code}` / `失败码：%{code}` followed by the reason and detail.

Focused evidence:
- `mise run test -- tests/features/document-translation/agent/ai-job.test.ts --filter "uses a longer stream timeout"`: red before the marker (57 ms, `ok=false`, one request); green after the marker + timeout option (2.1 s, automatic retry after the 2 s backoff, 4 requests, finalized bytes decoded as `太阳`). Full `ai-job.test.ts`: 28 passed.
- `session.test.ts`: new test asserts the failure diagnostic object and the exact `AI document translation failed: model · model_error · 联系服务商时请求超时。 [timeout]` warning; full file 31 passed.
- `page.test.tsx`: new test renders the model failure message plus `Failure code: model · model_error · 联系服务商时请求超时。 [timeout]`; full file 29 passed.
- `tests/modules/ai/runtime/pi-model.test.ts`: 21 passed; `pi-fetch.test.ts`: 8 passed. `mise run verify-fast`: exit 0 (format-check, lint-ui, lint-native, check). The full-suite timeout expectation in `tests/modules/agent/model.test.ts` now includes the stable `[timeout]` marker.

### User follow-up: remove the document turn limit

After the retry fix, the live run proceeded past the timeout and reported `AI document translation failed: turn-limit · turn_limit · 12 turns`. This limit came from the document job’s line-based budget (`workUnits * 4 + 8`, capped at 64): a short PDF inspection yields 1 work unit and therefore 12 tool rounds. The user explicitly asked for no such limit.

- Removed the line-count turn budget derivation and every `maxTurns` value passed when creating a document conversation. The document job no longer imposes an arbitrary tool-round ceiling. The unnecessary preflight native `inspect` call used only for that budget is gone; inspection remains available as the `doc_inspect` tool.
- Reopened legacy tasks now check `conversation.agent(context).maxTurns`; when a previously persisted budget exists (the failed `Invoice-I1NY2DHC-0011.pdf` conversation has 12 stored), the job calls `conversation.configure({ maxTurns: null }, context)` before submitting the retry. New conversations omit the field entirely.
- Regression test `ai document job: completes more than twelve tool rounds without a turn limit` replaces the former turn-limit test: 13 `doc_extract` rounds followed by write, finalize and answer all succeed (16 requests; output `太阳`). Focused command `mise run test -- tests/features/document-translation/agent/ai-job.test.ts --filter "completes more than twelve"` passed; full `ai-job.test.ts` 28 passed. `mise run verify-fast` exit 0. Commit `91b2911d`.

### User follow-up: live scrollable Agent activity

The user asked to scroll the Agent’s running output in the progress card. The previous card only showed `AI 解析中`, the last reported progress label and an indeterminate bar; no tool or agent activity was visible.

- The durable commit observer now emits `AiDocumentActivity` for every committed assistant/tool entry: tool calls (`tool-call`), tool results with short detail and error flag (`tool-result`), assistant text (`message`), and provider error messages. Hidden `thinking` content is intentionally not exposed. Observation now also runs for in-memory jobs; storage-backed recovery remains unchanged.
- `session` stores up to 50 recent activities (`onActivity` → `view().aiActivities`), publishes each on change, keeps them visible after a failure for diagnosis, and clears them on a new attempt, success, cancellation, idle reset or ordinary failure. `platform.ts` forwards the callback to the production job.
- The page renders a `document-ai-activity` card with a bounded-height `document-ai-activity-scroll` Scroll (`max-h-36`), localized `aiActivity` labels in EN/ZH, a waiting line before the first event, and an effect that scrolls to the end after each update. The old last-reported progress label remains.
- Tests: `ai document job: emits live activity from committed assistant and tool entries` (29 `ai-job` tests passed); `document page: streams Agent tool activity in a scrollable log` (30 page tests passed); session 31 passed. `mise run verify-fast` exit 0. Commit `53980722`.

### Final follow-up validation

- After removing the turn limit (`91b2911d`) and adding live Agent activity (`53980722`), `mise run verify-fast` exited 0 and `CARGO_BUILD_JOBS=1 mise run test` exited 0. Full headless suite: **1968 tests, 1950 passed, 0 failed, 18 skipped (19 m 59 s)**; native and script suites passed in the same run.
- One earlier full run failed the old `agent model: a request timeout ends the stream with an error` expectation because of the deliberate `[timeout]` marker; the expectation was updated in `14f9e7d8` and the focused test passed. A later native-only rerun hit a transient `oauth_callback::tests::accepts_one_valid_code_and_never_echoes_it` timeout; the test passed alone (0.01 s) and the final full rerun above passed.
- The existing desktop/live-model blockers in the earlier sections are unchanged; these follow-ups add no desktop or live-model acceptance claim.


