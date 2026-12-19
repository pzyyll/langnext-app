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
