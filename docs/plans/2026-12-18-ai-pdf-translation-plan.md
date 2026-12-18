# Implementation Plan

**Goal:** Add “AI 解析” (`ai`) to Document Translation. Let a vision agent translate PDF, DOCX, XLSX, PPTX, Markdown and TXT. Save a valid document in the **input format** and record it only after a successful save.

**Inputs:** The AI document plan at `71dcbf17` (original baseline `c8016e97`), [repository checks](../../AGENTS.md), [document session](../../src/features/document-translation/session.ts), [agent prototype](../../src/features/document-translation/agent/run.ts) and [recovery tests](../../tests/features/document-translation/agent/recovery.test.ts).

**Assumptions:**

- An enabled AI preset makes the route available. Check its primary model at Start, not when the user opens the page. Never substitute a text-only model, another preset, Local or DeepL.
- The workspace holds Unicode text. Validate the nonempty UTF-8 representation there. Preserve the input encoding and BOM on export, including BOM-marked UTF-16 input. This distinguishes workspace validation from file encoding.
- Demo data can change. Keep the prototype's segment authorization and recovery tests valid. Its one-segment limit, two-turn limit and instruction not to translate do **not** apply to the new job.

**Architecture:** `DocumentSession` owns the selection, progress, cancellation, save and history. A task-scoped `pi-durable` session gives the selected model a read-only source, a private SQLite workspace and only the tools valid for that format. The model chooses the work and the order; native code validates the final bytes before the session can enter `ready`.

**Tech Stack:** NSH, TypeScript/TSX, Rust, `pi-ai`, `pi-durable`, SQLite and mise. Add native dependencies only when the corresponding test requires them.

---

## File map

Paths below are relative to the repository root. In the tasks, `D/` means `src/features/document-translation/`, `A/` means `src/features/document-translation/agent/` and `N/` means `ext/langnext-native/src/`. Braces list separate files.

| Area | Create or modify | Responsibility |
| --- | --- | --- |
| Agent | Create `A/{ai-job,ai-tools,ai-store}.ts`. Adapt `A/{run,recovery}.ts` where shared behavior is needed. | Run the vision model, scope tools, store checkpoints and resume. Reuse `src/modules/agent/{model,session,sqlite}.ts`. |
| Session | Modify `D/{route,session,platform,preferences,format}.ts` and `D/page.tsx`. | Select the route, resolve the model and languages, show progress, save and call `documentHistoryStore.record` in `D/history.ts`. |
| Files and settings | Modify `src/platform/document-files.ts`, `N/{document_files,app_paths}.rs`, `locales/{en,zh-CN}.yml`. | Select, drop, label, save and reopen files. Verify `src/features/configuration/{translation,payload,storage-reconstruction}.ts` through their existing preference codec; change only a failing owner. |
| Native bridge | Modify `N/lib.rs`. Create `N/ai_document/{mod,source}.rs`. | Register `AiDocumentNative`; own handles, inspection, extraction and output validation. Use generated NSH bindings, not hand-written declarations. |
| Office and PDF | Create `N/ai_document/{ooxml_patch,fonts,overlay,typst_world}.rs`. | Patch Office parts, select fonts, overlay PDF regions and compile in memory. Keep page assembly behind `AiDocumentNative`. |
| Runtime | Create `N/pdfium_runtime.rs` and `src/platform/pdfium-native.ts`. Modify `N/lib.rs`. | Register `PdfiumRuntimeNative`. Reuse `N/model_files.rs` and `src/services/model-download.ts` for explicit downloads. |
| Dependencies | Modify `ext/langnext-native/Cargo.toml` and regenerate `ext/langnext-native/Cargo.lock` as needed. | Verify stable crate versions, feature flags and the PDFium ABI before each addition. Do not upgrade unrelated crates. |

**Tests to create:** `ext/langnext-native/tests/{ai_document,pdfium_runtime}.rs`, `tests/features/document-translation/agent/{ai-job,ai-recovery}.test.ts` and `tests/platform/pdfium-native.test.ts`. Put small, known-good inputs under `ext/langnext-native/tests/fixtures/ai-document/`. Add each fixture with its first test, not as a separate infrastructure phase.

**Tests to extend:** `ext/langnext-native/tests/document_files.rs`, `tests/platform/document-files.test.ts`, `tests/features/document-translation/{session.test.ts,page.test.tsx}` and `tests/features/configuration/storage-reconstruction.test.ts`. Keep the existing Local, DeepL, privacy, history, preference and agent suites as regression checks.

## Seams

Confirm these boundaries with the implementer and user before writing tests. The new names below are proposed interfaces, not APIs already in the tree.

| Boundary | What the test observes | What it does not prove |
| --- | --- | --- |
| **Native document** — `AiDocumentNative` | Fragments, identifiers, diagnostics and independently reopened output bytes | Which tools a model will select |
| **Agent job** — new `createAiDocumentAgentJob(ports)` with `start`, `cancel` and `resume` | Tools and results visible to the model, progress, final bytes, errors and recovery after reopen | Live model quality or UI state |
| **Session** — `createDocumentSession` | `setRoute`, `select`, `start`, `view`, `save`, cancellation and saved history | Native dialogs or on-screen labels |
| **File I/O** — `createDocumentFiles` or `DocumentFilesNative` | Picker filters, accepted drops, read results and proposed save names | Document fidelity |
| **Configuration** — `readConfiguration` through payload and storage reconstruction | The route after export, import and reload | Whether the selected model is usable |
| **Runtime** — `PdfiumRuntimeNative` or new `createPdfiumRuntime()` | Verified availability, loading, transfer progress, cancellation and retry | Signed package behavior on a different host |
| **Page** — `DocumentTranslationPage` in the app | Controls, messages and state after a user action | Whether a saved file is structurally valid |

## How to run each task

1. Work in ID order. Each checkbox is **one test at one boundary**, not a list of tests to write in advance. Each test group supplies its boundary, files and exact command for both runs. Red describes an expected failure, not an observed test result.
2. **Red:** Add only that test. Run the command under the heading. Confirm that the named test ran and failed for the stated reason. For a new API, add only enough of its signature to reach the assertion. A build error, missing fixture, zero matches or an unavailable runtime is not a red test.
3. **Green:** Make the smallest change that produces the stated result. Run **the identical command**. Require the new test and earlier cases in that target to pass. If the behavior already works, record the passing coverage; do not break it to manufacture a failure.
4. Record the failing observation and passing result before ticking the box. Review duplication and naming only after green. Re-run the affected checks after a review change. Commit only the completed change locally.

Use real native modules and real storage. For short agent runs use `openAgentSession` with its default `MemoryStorage`; for recovery use `openAgentStorage` with a temporary database. Use the tool-call stream format in [run.test.ts](../../tests/features/document-translation/agent/run.test.ts). Inject responses only at the external HTTP boundary via `fetchImpl`. Check the source fragment in the provider request independently of the scripted translation. Do not replace the job, parser, tools or database. Inspect public results, not SQL rows, private functions or internal call order. Use fixed expected text, original ZIP parts or known page marks, not output generated by the code under test.

## Tasks

### 1. Read one TXT fragment

**Native document** · `N/lib.rs`, `N/ai_document/{mod,source}.rs` · Red and green: `mise run test-native -- --test ai_document`

- [ ] **T01 — Read the requested line.** **Red:** Open `sun.txt` with the bytes for `Sun\nMoon\n`. Request line 1. The first slice includes `Moon` or lacks `hasMore: true` and a stable `nodeId`. **Green:** Register `open_source(name, bytes)` and `extract(handle, { lineRange })` for UTF-8 TXT. Return a read-only `docHandle`, line numbers and a continuation. Keep the ID stable when reading the same range again.
- [ ] **T02 — Close the source.** **Red:** Reading with the old handle after `release_source` still returns text. **Green:** Invalidate that handle and reject later use without exposing a host path.

### 2. Produce the first same-format translation

**Agent job** · `A/{ai-job,ai-tools,ai-store,run}.ts`, `N/ai_document/mod.rs` · Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`

- [ ] **T03 — Translate one line.** **Red:** Start `sun.txt` with `Sun` and explicit `en → zh`. The provider fixture requests `doc_extract`, writes `太阳` to `out.txt` with `workspace_file`, then calls `doc_finalize`. The prototype cannot return those UTF-8 bytes as TXT. **Green:** Bind the handle to the job, use `createAgentModel` and `openAgentSession`, and register only these operations with `defineTool` in a task `Registry` for the `Harness`. Permit enough turns for this exchange. Validate the workspace file and return the bytes, format and resolved target. Close the session and release the source on every exit.
- [ ] **T04 — Require an actual result.** **Red:** A provider reply of `done` without a successful finalization appears to complete the job. **Green:** Return `empty-response` with no bytes. Only a successful `doc_finalize` may publish an output reference.
- [ ] **T05 — Refuse an invalid final file.** **Red:** Finalizing a whitespace-only `out.txt` yields a deliverable. **Green:** Reject empty text in `validate_output`. Send the validation error to the agent, keep the previous draft and allow correction within the turn budget.

### 3. Start and save the TXT job from the session

**Session** · `D/{route,session,platform}.ts`, `A/ai-job.ts` · Red and green: `mise run test -- tests/features/document-translation/session.test.ts`

- [ ] **T06 — Select AI without running it.** **Red:** With an enabled AI preset, `setRoute("ai")` cannot select an independent route. **Green:** Extend `DocumentTranslationRoute` and add `supportsAiRoute` to `DocumentSessionView`. Selecting a file must not start a request. Keep `local` and `deepl` defaults. Never let `ai` fall through to the DeepL branch.
- [ ] **T07 — Block a text-only preset.** **Red:** Start with a primary model whose effective image capability is false. There is no actionable vision failure. **Green:** Resolve the selected primary ID with `resolveSavedModelRequest(id, "image")` in `src/features/models/store.ts`. Require `resolveEffectiveCapabilities(model).image === true`; return a distinct vision failure before any model request. Do not read a DeepL key.
- [ ] **T08 — Reject the unsupported protocol.** **Red:** An image-capable `GEMINI_INTERACTIONS_API` model reaches job creation. **Green:** Reject that effective API at preflight, consistent with `src/modules/agent/model.ts`. Report `model` and send nothing.
- [ ] **T09 — Reach Ready.** **Red:** With an eligible preset, `sun.txt` does not reach `ready` with `zh` as its resolved target. **Green:** Connect a new AI job port in `platform.ts` to T03. Pass the resolved connection, model key and facts. Hold the validated bytes in the session. Do not reuse DeepL polling, quota or language restrictions.
- [ ] **T10 — Save once.** **Red:** Saving the ready result does not yield `sun.zh.txt` with `太阳` and one saved history entry. **Green:** Reuse `files.save`, `suggestedDocumentName` and the existing `onSaved` callback. Record the original name and size, languages and actual saved path only after the write succeeds.
- [ ] **T11 — Retry a cancelled save.** **Red:** Cancelling the save dialog loses the AI result or records an unsaved file. **Green:** Return to `ready` without history and retain the same bytes for another Save. Keep existing no-overwrite behavior.

### 4. Let the agent read and revise longer text

**Agent job** · `A/{ai-job,ai-tools,ai-store,run}.ts`, `N/ai_document/{mod,source}.rs` · Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`

- [ ] **T12 — Inspect before translating.** **Red:** The agent cannot discover the two headings and line count of `guide.md`. **Green:** Expose `doc_inspect({ includeOutline: true })` via `inspect`. Return `format`, a bounded `languageSample`, `summary` and the requested outline. Use `pulldown-cmark` for Markdown. Include line counts and bounded `lineRange` extraction for both text formats.
- [ ] **T13 — Revise a Markdown translation.** **Red:** The agent writes a first draft, reads the title and corrects it with an exact edit. The resulting `guide.md` is missing or alters the fixture's frontmatter key, link destination, fenced code, indentation or variable placeholder. **Green:** Support workspace reads and `edit` by `oldText/newText`. Give the agent the protected spans and preserve them in the edited document. Validate the final Markdown against the source structure rather than converting it to TXT.
- [ ] **T14 — Maintain a glossary.** **Red:** A glossary created beside the draft cannot be found by `list` and removed by `delete` without losing the draft. **Green:** Complete those workspace operations with task-relative paths and return the affected file or line range.
- [ ] **T15 — Preserve encoding.** **Red:** A BOM-marked, two-line UTF-16LE TXT fixture returns UTF-8 bytes or loses its line endings. **Green:** Carry source encoding, BOM and newline information through text export. Reuse the encoding rules in `N/local_document/txt.rs`. Check the output against independently encoded bytes. Retain UTF-8 with and without BOM.
- [ ] **T16 — Finish multiple sections.** **Red:** Translating two separate ranges and reviewing the second one stops at the prototype limit or drops the first edit. **Green:** Allow successive tool rounds. Derive a finite `maxTurns` from the inspected work units and a review allowance, not `translatedCount >= 1` or `maxTurns: 2`. The agent, not a format switch, chooses the next operation.
- [ ] **T17 — Stop a runaway job.** **Red:** A provider that repeatedly requests the same slice never returns a bounded failure. **Green:** Enforce a hard upper bound and return `turn-limit` without publishing a partial file. Cap extraction ranges and response sizes independently of the model.
- [ ] **T18 — Report real progress.** **Red:** After the agent reports `translate`, `section`, `1/2`, the job exposes no such update. **Green:** Register `report_progress({ stage, unit, completed, total })` and forward valid counts. Support stages `inspect`, `translate`, `compose`, `verify` and units `section`, `sheet`, `slide`, `page`.

### 5. Contain untrusted content and resume work

**Agent job** · `A/{ai-job,ai-tools,ai-store,recovery}.ts` · Red and green: `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts`

- [ ] **T19 — Refuse a host path.** **Red:** A document asks the model to read `../outside.txt`. The workspace accepts the path or discloses the host directory. **Green:** Accept only task-relative virtual paths. Reject traversal, absolute paths and host aliases; return a path-free tool error. Never install `CodingTools` (`read`, `write`, `edit`, `bash`, `powershell`), arbitrary network or credential tools.
- [ ] **T20 — Cancel in flight.** **Red:** Cancel while a tool is pending. Its late result still finalizes the file. **Green:** Pass the job signal to the session and honor `context.abortSignal` in each tool. Reject late commits, close the session and release the handle even on cancellation or failure.
- [ ] **T21 — Resume a committed draft.** **Red:** Cancel after writing the first section and `glossary.json`, close storage, then resume with the original bytes. A new run loses the first translation or asks for it again. **Green:** Use `openAgentStorage` outside the history database. Reopen the task's `Conversation` and files, recreate the source handle and continue from the last committed work with the same opaque `provider_session_id`. Do not persist a live handle.
- [ ] **T22 — Keep tasks separate.** **Red:** Resume the same bytes with a different target language. The new task reads the old glossary. **Green:** Include the source SHA-256, format, language pair and non-secret preset/model fingerprints in the task identity. Reject mismatched resume before scheduling. Scope every lookup to the current task, including future assets and drafts.
- [ ] **T23 — Do not silently pay twice.** **Red:** Interrupt a sent request before committing its result. Reopening it resends automatically. **Green:** Reuse the intent/commit distinction from `recovery.ts`. Return `needs-confirmation` before another send. Only explicit confirmation can retry the uncertain request. Never commit a truncated response as a completed translation.
- [ ] **T24 — Reopen a completed result.** **Red:** A completed job requires another provider request to retrieve its output after restart. **Green:** Atomically publish its final reference and completed state. Resolve the same validated bytes on reopen without contacting the provider.

**Storage contract for T21–T24 and later binary results.** Let `SqliteStorage` own the conversation. Use `AgentSqliteDatabase` for the following records in the same dedicated agent database. Add each record type on first use. Preserve the existing prototype's separate task identity.

| Table | Key | Data |
| --- | --- | --- |
| `agent_ai_document_tasks` | `task_id` | `source_fingerprint`, `source_name` (basename), `source_format`, `source_language`, `target_language`, `preset_fingerprint`, `model_fingerprint`, `provider_session_id`, `status`, nullable `final_output_ref` and `detected_source_language`, `created_at`, `updated_at` |
| `agent_ai_workspace_files` | `task_id, path` | `content` as text, `updated_at` |
| `agent_ai_assets` | `task_id, asset_id` | `mime_type`, `width`, `height`, `bytes` as BLOB, `created_at` |
| `agent_ai_drafts` | `task_id, draft_id` | `kind`, `extension`, `mime_type`, `meta_json`, `bytes` as BLOB, `created_at` |

Use `running`, `completed`, `cancelled` or `failed` for task status. Draft kinds are `text_file`, `ooxml_patch`, `pdf_overlay`, `pdf_typst` and `pdf_assembled`. Store the result of a successful finalization, not a mutable pointer to unfinished work.

### 6. Preserve route choices and accept the right files

**Configuration** · `D/preferences.ts`, `src/features/configuration/{translation,payload,storage-reconstruction}.ts` · Red and green: `mise run test -- tests/features/configuration/storage-reconstruction.test.ts`

- [ ] **T25 — Round-trip the route.** **Red:** Export a configuration with `translation.document.route = "ai"` using `encodePayload`, decode it, apply `buildConfigurationWriteEntries` to test storage and call `readConfiguration`. Strict parsing rejects the route or returns `null`. **Green:** Extend the shared `isRoute` in `preferences.ts`. Keep the existing version and reject unknown values such as `cloud`. Reuse the owner codec for local load and configuration transfer.

**File I/O** · `D/{route,format}.ts`, `src/platform/document-files.ts`, `locales/{en,zh-CN}.yml` · Red and green: `mise run test -- tests/platform/document-files.test.ts`

- [ ] **T26 — Pick an AI workbook.** **Red:** `open("ai")` offers the wrong filter or rejects `Budget_2026.xlsx`. **Green:** Define `AI_DOCUMENT_EXTENSIONS = ["pdf", "docx", "xlsx", "pptx", "md", "txt"]` for the picker and `supportsDocumentFormat`. Add `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` and a translated AI filter. Keep the existing 10,000,000-byte limit.
- [ ] **T27 — Keep formats route-specific.** **Red:** An uppercase `.XLSX` drop is not recognized as an XLSX document on AI, or leaks into the other routes. **Green:** Use the same case-insensitive acceptance rule for picks and drops. Add the XLSX format tag. Local remains TXT/MD/DOCX; DeepL remains PDF/DOCX/PPTX/TXT.

**Native file I/O** · `N/{document_files,app_paths}.rs` · Red and green: `mise run test-native -- --test document_files`

- [ ] **T28 — Read a dropped workbook from disk.** **Red:** `DocumentFilesNative` reports `unsupported` for a valid temporary `Budget_2026.xlsx`. **Green:** Extend `document_extension` for XLSX. Check the native Save As filter and reopening separately on a desktop in T75–T76; this read test cannot prove either behavior.

### 7. Translate Office documents without rebuilding them

**Native document** · `N/ai_document/{mod,source,ooxml_patch,fonts}.rs`, `ext/langnext-native/Cargo.{toml,lock}` · Red and green: `mise run test-native -- --test ai_document`

- [ ] **T29 — Find content outside the DOCX body.** **Red:** In `letter.docx`, extracting a header range misses the known heading and table location. **Green:** Inspect sections, paragraphs, tables and media. Resolve `part + blockRange` to stable nodes in body, headers, footers, comments, footnotes and text boxes. Do not change the Local reader's exclusions.
- [ ] **T30 — Edit styled text.** **Red:** Reopen a DOCX with a heading split across styled runs after translating it to `研发 & 支持`. It has malformed XML or loses formatting. **Green:** Implement `apply_ooxml_edits` by patching XML byte ranges with `zip` and `roxmltree`. Align formatting signatures as `GroupBuilder` does in [docx.rs](../../ext/langnext-native/src/local_document/docx.rs). Escape text, retain the original XML encoding and leave unrelated parts unchanged. Reparse changed XML before publishing.
- [ ] **T31 — Inspect a worksheet range.** **Red:** Reading `Budget_2026.xlsx` at `Plan!A1:C2` hides its merge, formula marker or shared-string references. **Green:** Use `calamine` for workbook data and XML parts for stable edit locations, including `sharedStrings.xml`. Return sheet names, dimensions, merged cells and media counts on inspection. Extract only the requested sheet, rows and columns with cell coordinates, value, `hasFormula` and a continuation.
- [ ] **T32 — Protect a formula.** **Red:** An edit to `C2` changes `<f>SUM(A2:B2)</f>` or its cached value. **Green:** Skip cells containing `<f>`, including string caches. Report one skipped formula and no applied edit for this request. Compare the reopened cell with the original.
- [ ] **T33 — Change one shared string.** **Red:** Translating `Plan!A1` from `Cost` to `成本` also changes `Archive!A1`. **Green:** Split the referenced shared-string entry or write an inline string for the selected cell. Keep unrelated cell types, formatting, borders and merges intact.
- [ ] **T34 — Fit an Office label.** **Red:** A known long label in a narrow box is reported as fitting at its original size. **Green:** Add `N/ai_document/fonts.rs` and `measure_text_batch`. Use `cosmic-text` with `fontdb` for system font lookup and CJK fallback. Prefer an existing re-export; do not assume transitive dependencies are direct imports. Return each item ID, fit, used width/height, line count, suggested size and overflow ratio. Respect style, width, optional height, line height and minimum size.
- [ ] **T35 — Translate slide notes.** **Red:** Editing the notes of `brief.pptx` loses the note or changes the slide master. **Green:** Resolve slide, text box, table, note and chart-title nodes. Expose slide count, geometry and type size. Patch only selected runs; retain masters, animation and relationships.
- [ ] **T36 — Reject a different Office format.** **Red:** A valid PPTX renamed to `letter.docx` passes final validation. **Green:** Check ZIP integrity, the expected main part and content type, and XML validity in `validate_output`. An extension or a ZIP signature alone is not proof.

**Agent job** · `A/{ai-job,ai-tools,ai-store}.ts`, `N/ai_document/{source,ooxml_patch}.rs` · Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`

- [ ] **T37 — Deliver a DOCX in two batches.** **Red:** The agent translates a header, then a table via `baseDraftId`. The finalized DOCX loses the first edit. **Green:** Bind `doc_apply_edits` to Office inputs. Apply `textEdits` by `nodeId` and `translatedText` to the requested base, save a new immutable draft and return `draftId`, `appliedCount`, `skippedFormulaCount` and warnings. Accept that draft in `doc_finalize`.
- [ ] **T38 — Update a workbook layout.** **Red:** A workbook with an unreferenced sheet named `Notes` reopens without the translated tab name or requested column width. **Green:** Support `sheetRenames` and `colWidths` by sheet ID. Handle inline strings, comments and chart titles as text nodes. Reject a rename that would invalidate protected references rather than rewriting formulas.
- [ ] **T39 — Fit a translated slide title.** **Red:** The agent cannot use the measured size to fit the translation in the original title box. **Green:** Expose `measure_text({ items })` and allow `fontScale` on selected PPTX runs. Return a PPTX, not a rendered PDF. Report overflow warnings when the minimum size still does not fit.
- [ ] **T40 — Replace an embedded screenshot.** **Red:** Reopen a document after replacing its screenshot. The old pixels remain or a second image changes. **Green:** Resolve `doc_extract_image` with `source_image` and `imageId` to a scoped `assetId`, dimensions, MIME type and optional preview. Where image translation is available, use `ImageTranslationNative.compose` to store the translated image as another task asset. Apply only the requested `imageReplacements` and retain unrelated media and relationships.
- [ ] **T41 — Reject a foreign draft.** **Red:** A second job can finalize a valid Office `draftId` from the first job. **Green:** Enforce task ownership before resolving the draft, asset or node. Return a non-disclosing error, with no result bytes. Do not expose PDF generation tools on this route.

### 8. Install PDFium only on request

**Runtime (native)** · `N/{lib,pdfium_runtime}.rs`, `ext/langnext-native/Cargo.{toml,lock}` · Red and green: `mise run test-native -- --test pdfium_runtime`

- [ ] **T42 — Discover a missing runtime offline.** **Red:** On a supported host with an empty data directory, the runtime cannot distinguish missing from unsupported. **Green:** Register `PdfiumRuntimeNative` with `runtime_supported`, `model_assets`, `model_ready` and `load_status`. Use `cfg` for OS and architecture. Resolve a pinned `bblanchon/pdfium-binaries` revision for `win-x64`, `win-arm64`, `mac-x64` and `mac-arm64`. Check only local files. Never load an arbitrary library from the search path.
- [ ] **T43 — Reject a damaged archive.** **Red:** Append a known archive in chunks with one changed byte. Finishing it incorrectly makes the runtime available. **Green:** Reuse `ModelAssetSpec`, `append_chunk`, `finish_asset` and partial cleanup from `model_files.rs`. Expose `append_model_chunk`, `finish_model_asset` and `clean_model_download`. Verify length and SHA-256 of the `.tgz` before extraction.
- [ ] **T44 — Reject a substituted library.** **Red:** A test archive with a valid archive digest but the wrong library digest is published. **Green:** In `publish_model_download`, use `flate2` and `tar` to extract only the expected regular library file. Reject other paths and links as library candidates. Verify its independent SHA-256 before publishing. Keep an existing verified runtime intact on failure.
- [ ] **T45 — Upgrade without overwriting a loaded DLL.** **Red:** Publishing a verified second revision tries to replace the first revision's file. **Green:** Publish under `${dataDir}/runtime/pdfium/<revision>/`. Keep the active revision intact. Clean obsolete versions on the next startup before loading, not during an active job.

Use temporary directories and small archive fixtures with independently known digests for archive tests. They prove installation integrity, **not** that a library loads. Obtain the actual pinned revision, platform URLs, sizes and both hashes from verified release artifacts before implementing the production manifest. Do not substitute test hashes for release data.

**Runtime (controller)** · `src/platform/pdfium-native.ts` · Red and green: `mise run test -- tests/platform/pdfium-native.test.ts`

- [ ] **T46 — Check without downloading.** **Red:** The controller cannot report `missing` on `checkInstalled()` without a transfer. **Green:** Implement `canUsePdfium(os)` and `createPdfiumRuntime()` using `createModelDownload` and the native support check. Follow [paddle-ocr-native.ts](../../src/platform/paddle-ocr-native.ts). Only an explicit `download()` may fetch the pinned asset.
- [ ] **T47 — Cancel a transfer.** **Red:** Cancel during a streamed response after visible progress. A partial runtime is treated as ready. **Green:** Wire the controller's progress, cancellation and native cleanup. Return to the installed state; do not publish partial bytes.
- [ ] **T48 — Retry a failed download.** **Red:** After an HTTP error, a second explicit download cannot recover. **Green:** Surface the error and allow a fresh transfer. Report `ready` only after verified publication and a successful local readiness check.

### 9. Translate and inspect a PDF

For the PDF cases install the pinned, verified runtime explicitly in an isolated test data directory on the target host. Use a known system font with the required glyphs. Record OS, architecture, revision and font. Keep the normal suite offline. If these prerequisites are missing, report the affected integration cases as **blocked**, not green. Never replace rendering with canned pixels.

**Native document** · `N/pdfium_runtime.rs`, `N/ai_document/{mod,source,fonts,overlay}.rs`, `ext/langnext-native/Cargo.{toml,lock}` · Red and green: `mise run test-native -- --test ai_document`

- [ ] **T49 — Read a PDF page.** **Red:** Inspecting the two-page `Q3_Report.pdf` cannot return the second page's known heading and image region. **Green:** Dynamically load `pdfium-render` on a dedicated worker. Keep one `Pdfium` instance there and serialize all PDFium calls. Expose page count, dimensions and density; extract page nodes with `bbox`, font size, color and `imageId`. PDFium reads and renders; it does not write text.
- [ ] **T50 — Render only the requested region.** **Red:** A crop of the known blue rectangle includes the red margin or returns a full page. **Green:** Implement `render_source_page` with a bounded page, crop and DPI. Route concurrent requests through the same worker. Return the actual image dimensions. Reject out-of-range requests before allocating a bitmap.
- [ ] **T51 — Replace one PDF region (A).** **Red:** Reopen a one-page overlay with `季度报告` in the title box. The translation is missing, clipped or changes an untouched page mark. **Green:** Use `lopdf` to cover the selected area with the specified or edge-sampled color. Use the shared text measurements for wrapping and size reduction. Embed a `subsetter` Type0/CIDFont subset and draw placements and optional images. Preserve the original page geometry. Warn about missing glyphs or overflow.
- [ ] **T52 — Preserve the source in bilingual mode.** **Red:** A bilingual overlay erases the original heading. **Green:** Keep source text visible for `mode: "bilingual"`. Apply the requested region covers only in replacement mode. An overlay is not secure removal of underlying text.
- [ ] **T53 — Reject a broken PDF.** **Red:** A draft with an unresolved page or font reference passes finalization. **Green:** Validate the object tree, page references and required fonts, then reopen the result. Refuse invalid bytes; never fall back to the input file.

**Agent job** · `A/{ai-tools,ai-job,ai-store}.ts`, `N/ai_document/mod.rs` · Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`

- [ ] **T54 — See the input image.** **Red:** The provider receives a text placeholder instead of the requested PDF region. **Green:** Bind `pdf_render` with `source: "input"`, page, optional `cropBbox` and DPI. Send PNG/JPEG `ImageContent` plus dimensions. Expose `doc_extract_image` with `pdf_crop` for a reusable asset. Do not register `doc_apply_edits` for PDF.
- [ ] **T55 — Correct a draft before delivery.** **Red:** The provider requests an overlay, views the resulting draft and moves the title to the correct box. Final output still contains the first placement. **Green:** Register `pdf_overlay_page({ page, redactions, placements, images, mode })` and return a one-page `draftId` with warnings. Use `render_pdf_bytes` for `pdf_render({ source: "draft", draftId, page })`. Finalize the corrected draft selected by the agent, not the first draft created.

### 10. Rebuild a PDF page and mix outputs

**Native document** · `N/ai_document/{mod,typst_world,fonts}.rs`, `ext/langnext-native/Cargo.{toml,lock}` · Red and green: `mise run test-native -- --test ai_document`

- [ ] **T56 — Compile a translated page (B).** **Red:** A workspace `main.typ` containing CJK text and `assets/<assetId>` cannot produce a readable page. **Green:** Add `typst` and `typst-pdf` without the default `typst-assets` font bundle. Implement `compile_typst` in an in-memory `TypstWorld` that implements `typst::World` using task sources, task images and the same system font selection as A.
- [ ] **T57 — Deny host reads.** **Red:** A Typst source can resolve a file outside the workspace. **Green:** Resolve only virtual sources and owned assets. Block host paths, traversal, package downloads and network access. Return no host path in diagnostics.
- [ ] **T58 — Locate a compile error.** **Red:** A deliberate syntax error on line 3 returns no usable location. **Green:** Return the virtual filename, line, column and diagnostic without creating a draft. Keep the source editable.
- [ ] **T59 — Assemble mixed pages.** **Red:** Reopen an assembled file ordered as original page 2, overlay page 1, Typst page 1. The distinct page marks appear in the wrong order or the font references break. **Green:** Implement `assemble_pdf` for ordered input and draft references, optional outline and metadata. Remap objects and deduplicate only equivalent embedded font subsets.

**Agent job** · `A/{ai-tools,ai-job,ai-store}.ts` · Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`

- [ ] **T60 — Deliver a rebuilt PDF.** **Red:** After editing the failing line in `main.typ`, the agent cannot produce and preview a corrected route B result. **Green:** Bind `pdf_compile_typst({ entryPath })` to the workspace. Return either a location diagnostic or `draftId`, `pageCount` and warnings. Allow the same preview and finalization as route A.
- [ ] **T61 — Let the agent mix routes.** **Red:** The mixed-page scenario from T59 cannot be delivered as one PDF through the job. **Green:** Register `pdf_assemble({ pages, outline })`. Resolve `source`, `draftId` and `page` per entry. Return the assembled draft and page count. Do not force A, B, assembly or a fixed tool sequence based on extension.

**Agent job (optional OCR)** · `A/ai-tools.ts` · Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` with the existing OCR channel available.

- [ ] **T62 — Locate scanned text.** **Red:** A known scanned word has no usable position. **Green:** Bind `ocr_region` to a PDF page/crop or a task asset through the existing OCR channel or `PaddleOcrNative`. Return `id`, `text` and `bbox`. Do not require OCR for other files or automatically download a model. Report unavailable OCR separately from the required PDFium checks.

### 11. Apply the PDF gate and connect the page

**Session** · `D/{session,platform}.ts` · Red and green: `mise run test -- tests/features/document-translation/session.test.ts`

- [ ] **T63 — Restore the route.** **Red:** `restorePreferences` turns a saved AI selection back into Local for an eligible preset. **Green:** Restore `ai` and the saved languages. Re-evaluate eligibility when presets change. Do not select a disabled preset or send the document to another provider.
- [ ] **T64 — Guard Start even without the UI.** **Red:** Starting an AI PDF without a usable library reaches the model. **Green:** Check readiness before opening a PDF or sending a model request. Return `missing-pdfium` when unavailable. Do not start a download from `start()`.
- [ ] **T65 — Start a workbook without PDFium.** **Red:** With PDFium missing, a supported workbook cannot reach `ready`. **Green:** Restrict the gate to `route === "ai"` and a PDF extension. Keep all five non-PDF formats independent of PDFium, including after switching away from a PDF.
- [ ] **T66 — Resolve an automatic target.** **Red:** A document detected as English with Chinese as the native language would save with `auto` in the name. **Green:** Use the inspected sample for the existing language-resolution path when detection is necessary. Reuse `resolveTargetLanguage`, preserve the detected source and use the concrete target for the job, filename and history. Surface an unresolved language before translating.
- [ ] **T67 — Discard late progress.** **Red:** Cancel a job after `sheet 1/2` and select a different file. Progress or output from the first job appears on the second. **Green:** Expose `aiProgress` and a cancel action. Invalidate the operation token, stop the job and ignore stale progress and final bytes. Reset the view without adding history.

**Page** · `D/page.tsx`, `D/{platform,session}.ts`, `locales/{en,zh-CN}.yml` · Red and green: `mise run test -- tests/features/document-translation/page.test.tsx`

- [ ] **T68 — Choose AI.** **Red:** Press `id:document-route` with an AI preset. The AI option is absent or its selection does not change the empty state. **Green:** Add `documentTranslation.routeAi` (“AI 解析”) and `documentTranslation.emptySubAi` showing `PDF · DOCX · XLSX · PPTX · MD · TXT`. Update the selection handler, language choices and preference write. Keep the option out of unrelated presets.
- [ ] **T69 — Explain a blocked model.** **Red:** Press `id:document-start` with a text-only AI preset. No usable recovery message appears. **Green:** Map the vision, unsupported protocol, model and empty-result failures to concise localized messages. No silent text fallback.
- [ ] **T70 — Offer, but do not start, a download.** **Red:** Open the page with restored `ai`, no file and a missing runtime. The download prompt is absent or a network request starts automatically. **Green:** Run the same local check on route entry and restore. Show an inline prompt in the workspace for `missing`, `downloading` or `error` only when no file is selected or the file is a PDF. Follow the existing [Paddle control](../../src/integrations/ocr/channels/paddle.tsx).
- [ ] **T71 — Unblock a PDF.** **Red:** Choose a PDF and press Download. Start stays enabled too early or remains blocked after successful installation. **Green:** Show actual transfer progress, keep Start disabled while the PDF runtime is unavailable and enable it when all gates pass. Installation must not start translation.
- [ ] **T72 — Cancel and retry the download.** **Red:** Cancel an active transfer. The page remains busy and offers no way to try again. **Green:** Connect cancellation and explicit retry to the controller. Allow another download from the missing or error state.
- [ ] **T73 — Switch to a non-PDF.** **Red:** Replace a blocked PDF with `Budget_2026.xlsx`. The download strip or PDF-specific Start restriction remains. **Green:** Derive the strip and Start state from the live route, selection and runtime status. Preserve other Start restrictions.
- [ ] **T74 — Stop translation from the page.** **Red:** The user cannot see `translate · sheet 1/2` and stop the running job. **Green:** Render localized stage and unit labels with the shared progress control. Wire cancellation to T67. A cancelled job must not expose Save.

Use `t()` from `nsh/i18n` for all labels, errors, accessibility names and filters. Add the matching keys in both locales with the behavior. Use existing NSH controls, Material Design Icons and Tailwind utilities. Exercise controls by pressing them and waiting for the outcome, not by checking that the page mounted.

### 12. Save and reopen a workbook on the desktop

**Native file I/O** · `N/{document_files,app_paths}.rs` · Red and green: `mise run dev` on a desktop with a spreadsheet viewer. Run these two acceptance tests manually because the headless file ports bypass the system dialog and file association. Use a non-sensitive workbook and an approved test preset. Do not make an unapproved paid model request.

- [ ] **T75 — Save a workbook with the native dialog.** **Red:** On a desktop run `mise run dev`. Translate the workbook, press Save As and inspect the filter. XLSX is missing. **Green:** Extend `choose_save_path_dialog` in `N/document_files.rs`. Repeat `mise run dev` and the same steps. The dialog offers XLSX and suggests `Budget_2026.zh.xlsx`.
- [ ] **T76 — Reopen the saved workbook.** **Red:** In `mise run dev`, open that workbook from document history. The native extension check refuses it. **Green:** Extend the supported document extensions in `N/app_paths.rs`. Repeat `mise run dev` and open the same entry with a registered spreadsheet application. A missing application is an environment blocker, not evidence of a bad extension check.

## Final validation

Run the smallest applicable check after a change. The commands above are the red/green loop; the checks below are integration and release gates, **not** a last phase for writing missing tests.

| Change or checkpoint | Run | Required evidence |
| --- | --- | --- |
| Local Rust | `mise run format-check`, `mise run lint-native`, then the relevant native command above | Formatting and Clippy pass. Confirm that the named cases ran. Run `mise run test-native` for the complete native checkpoint. |
| Local TS, TSX or locale | `mise run lint-ui`, `mise run check`, `mise run test -- tests/features/document-translation tests/features/configuration tests/platform` | Types, locales and affected tests pass, including previous Local and DeepL behavior. NSH also runs Cargo tests. |
| Shared changes | `mise run verify-fast`, then `mise run test` | Formatting, lints, types, native, script and headless suites pass. |
| Desktop available | `mise run test-desktop` | Verify selection, cancellation and saving on the actual host. Report unsupported desktop checks separately. |
| Dependency and packaging changes | `mise run verify` | Validator, fast checks, full tests and release build pass. Use this instead of duplicating its constituent checks on the same revision. |

### Same-format acceptance matrix

Use the real file picker and the system's document viewer. For each row, start with the specified input and target `zh`. Compare the reopened file with the stated evidence. Verify that a cancelled or failed save adds no history; a successful save adds one entry that opens the actual result. Do not use an extension alone as proof of format.

| Input → suggested output | What must survive |
| --- | --- |
| `sun.txt` → `sun.zh.txt` | Translated text, line boundaries, source encoding and BOM |
| `guide.md` → `guide.zh.md` | Translated prose, frontmatter keys, code, URLs, placeholders and indentation |
| `letter.docx` → `letter.zh.docx` | Header, footer, styled runs, table, comments, footnotes and image relationships |
| `Budget_2026.xlsx` → `Budget_2026.zh.xlsx` | Multiple sheets, selective shared-string edits, formulas and caches, merges, borders and requested widths |
| `brief.pptx` → `brief.zh.pptx` | Notes, fitted text boxes, chart links, master and animation |
| `Q3_Report.pdf` → `Q3_Report.zh.pdf` | Check A, B and mixed output separately. Compare rendered source and draft pages for order, glyph coverage, clipping, bilingual placement and images. |

## Failure behavior and privacy

- Treat documents, model arguments, archives and Typst sources as untrusted. Keep `docHandle` inside the job. The model sees scoped `nodeId`, `imageId`, `assetId`, `draftId`, ranges and virtual paths only. It must never receive a host path, credential or general-purpose host capability.
- `doc_finalize` accepts `source: { kind: "draft", draftId }` or `source: { kind: "workspace_file", path }`, with optional `detectedSourceLanguage` and `summary`. Check the actual content against the **source** format. Return `{ ok: true, format, byteLength }` to the model, not raw output bytes. Invalid or foreign content cannot set `ready`.
- A tool error can be corrected within the budget. A terminal model error, cancellation, invalid output or exhausted budget cannot create a saved result. A failed save is different: keep validated bytes for retry.
- Use `createHttpFetch({ scope })` for HTTP, `createLogger` in TS and `log` in Rust. Keep private model payload handling. Never log credentials or API keys. Do not log document text, images or translations at normal levels. Keep agent content out of history and portable settings.

## Rollout and risks

- **Size:** On equivalent clean builds of `c8016e97` and the candidate, run `mise run package -- --target windows` on Windows and `mise run package -- --target macos` on macOS. Compare like-for-like compressed packages and executables in `.nsh/out/` by architecture. Record sizes and deltas. The original compressed increase of about 3.5–6 MB is a budget, not a measurement. Ship no PDFium binary or default Typst font pack. Investigate an increase above 6 MB before acceptance.
- **Fonts:** Verify CJK and mathematical glyphs on both platforms. Warn on missing glyphs. Evaluate a single small math font only if the evidence justifies its size and license; do not bundle it by default.
- **macOS:** The [package task](../../.mise/tasks/package) defaults to ad-hoc signing. Check the pinned arm64 `libpdfium.dylib` signature and test loading on both Mac architectures. A future hardened build needs a signing and library-validation review. Prefer a compatible re-signed library; do not silently disable library validation. A Mac App Store build needs a bundled framework or PDFKit instead of the runtime download.
- **Scope:** No new Local or DeepL formats, generic host tools, automatic runtime downloads or mandatory OCR. Defer `delegate_subtask` and child conversations for very large documents to phase two. This plan does not authorize publishing a release.

**Open evidence before implementation:** Confirm the seams before the first test. Record the pinned PDFium build and digests before T42, and the measured turn, range and rendering limits with their boundary tests. Missing platform artifacts, font coverage, desktop access or package measurements must be reported, not counted as passes.
