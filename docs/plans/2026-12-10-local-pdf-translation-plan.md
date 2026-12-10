# Implementation Plan

**Goal:** Translate a supported text-layer PDF with an existing text preset and save a searchable, reflowed PDF with source page references. Never upload the source file on the local route.

**Inputs:** Step 7 of the [local document translation plan](2026-12-10-local-document-translation-plan.md) and the implementation at `3741feef`. This plan starts after local TXT, Markdown, and DOCX support; it does not rebuild their translation pipeline.

**Assumptions:**

- First release: horizontal prose on single-column pages and simple, separated two-column pages. Accept a document only if **every** page passes inspection. Fail at the first unsupported page, using its physical, one-based page number rather than a printed page label. Reject even an intentionally blank page in this release rather than silently skipping an image-only page.
- The output is a reading copy, not a facsimile. It preserves paragraph order and source page references, not page count, figures, formulas, tables, hyperlinks, annotations, or signatures. No OCR, password entry, side-by-side edition, or attempt to fit text back into the original rectangles. Keep DeepL whole-file PDF translation available as an independent, explicit choice.
- Qualify Windows and macOS on the architectures that the release workflows package. Keep local PDF unavailable on targets without a qualified reader, writer, and font set. Other local formats must work without these components.

**Architecture:** Add a PDF variant to the existing native document handle. Prepare all pages locally, return ordinary text segments with `Page` locations, then let `createLocalTextJob()` resolve languages, translate, retry, and render as it does today. Generate a new PDF from translated paragraphs; do not copy the input PDF and cover its source text.

**Tech stack:** Rust `langnext-native`, the existing NSH TypeScript bridge and document workspace, [PDFium via pdfium-render](https://github.com/ajrcarey/pdfium-render) as the extraction candidate, and embedded [Typst PDF export](https://typst.app/docs/reference/pdf/) as the reflow candidate. These are choices to qualify, not installed dependencies or measured results.

---

## File map and seams

| Public boundary | Change | Test |
| --- | --- | --- |
| `LocalDocumentNative.prepare/render/release` | Extend `ext/langnext-native/src/local_document/mod.rs`. Create `ext/langnext-native/src/local_document/pdf/{mod.rs,read.rs,write.rs}` for the PDF data, page inspection, and typesetting. Keep binding types and ID validation in the existing module. | New `ext/langnext-native/tests/local_pdf.rs` and `ext/langnext-native/tests/fixtures/local-document/pdf/`; update the old unsupported-PDF assertion in `ext/langnext-native/tests/local_document.rs`. |
| Local PDF availability | Add a native `pdfAvailable()` query to the existing module. In `src/features/document-translation/platform.ts` supply one capability snapshot to the job/session and picker. Extend `src/features/document-translation/route.ts` and `src/platform/document-files.ts`; reuse the current PDF MIME type and native file reader. | `src/platform/document-files.test.ts`, `src/features/document-translation/session.test.ts`. |
| `createLocalTextJob()` and session view | Extend `src/features/document-translation/{local-text-job.ts,session.ts,platform.ts}` to retain the failure reason and location across the bridge. `LocalDocumentPrepareResult` already has `location`; the session view has no failure location today. | `src/features/document-translation/{local-text-job.test.ts,session.test.ts}`. |
| Document workspace | Extend `src/features/document-translation/page.tsx` and `locales/{en,zh-CN}.yml`. Use the existing route selector, primary action, error notice, and save/history flow. | `src/features/document-translation/page.test.tsx`. |
| Installed desktop package | `ext/langnext-native/Cargo.toml` and `Cargo.lock` in the same directory; `.mise/tasks/package`, `.github/workflows/{package-windows.yml,package-macos.yml}`, and `docs/license.md`. Keep runtime artifacts and notices together. | Installed-package checks in Task 6, not a test against a developer's system PDFium or fonts. |

## Tasks

Use `/tdd`: run each named test command after adding its failing scenario and again after the minimal change. For filtered Rust tests, check that at least one named test ran. The first implementation task has a separate go/no-go check; do not enable PDF in the picker during the native tasks.

### 1. Qualify one offline read/write round trip

**Seam:** `LocalDocumentNative.prepare/render/release`. **Files:** native PDF files, manifest, lockfile, and `tests/local_pdf.rs` above.

- [ ] **Red:** Add `pdf_round_trip` with a small redistributable PDF containing two English paragraphs. Prepare it, supply Chinese translations in reverse segment-ID order, render, reopen the resulting bytes, and extract the translated paragraphs in source order. Today a valid `.pdf` returns `Unsupported`.
- [ ] **Green:** Add `PreparedDocument::Pdf` behind the native capability. Bind PDFium to a pinned build at an app-controlled path (or link it at build time). Do not search the working directory or download a library at runtime. Use a fixed local typesetting template, data-only paragraph values, and a redistributable Latin/CJK font set. No shell command, font installation, network package import, or writable template directory should be required.
- [ ] **Decision:** Record the exact crate, PDFium build, target architectures, font sources, integrity checks, embedding/redistribution terms, build time, and clean-package size delta against the same target without PDF. Confirm that the exporter embeds searchable text and works with system fonts unavailable. A missing runtime must not prevent the app from starting. If the candidate stack cannot satisfy these checks, leave PDF off and report the failed constraint before choosing a substitute.
- **Run:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --test local_pdf pdf_round_trip`. Also run the existing `local_document` suite: on PDF-capable builds the truncated `%PDF` fixture is invalid, not an unsupported extension. Retain a separate unknown-extension test on all builds.

### 2. Establish reading order and reject incomplete inputs

**Seam:** `LocalDocumentNative.prepare`. **Files:** `pdf/read.rs`, `pdf/mod.rs`, native status types, and PDF fixtures/tests.

- [ ] **Red:** Use independently authored PDFs and a hand-checked transcript. Include wrapped prose; two columns whose content-stream drawing order alternates left/right; and a two-page document with selectable text on page 1 but only a scan on page 2. A whole-page text dump cannot satisfy both the order and rejection tests.
- [ ] **Green:** Read visible, mapped Unicode glyphs and their bounds in normalized page coordinates. Group by baseline, lines, and paragraph spacing relative to local text height. For a verified two-column body, require a persistent non-overlapping gutter and order paragraphs down the left column before the right. Preserve punctuation and CJK text without inserting a space between every glyph. Keep ordinary hyphens unless a soft hyphen is explicitly encoded. Emit one stable segment per paragraph, in reading order, tagged with its source page. Keep geometry native.
- [ ] Inspect **all pages before returning a handle**. Reject pages with no usable text, unusable character mapping, inconsistent text direction, or ambiguous layout; reject detected tables, overlapping columns, or pages dominated by an image with only a small text footer. Do not treat a page number or hidden scan text as proof of supported prose. Use fixtures for each accepted class and near misses (e.g., a heading spanning two columns). Do not claim a classifier can recognize every table or scan.
- [ ] Distinguish malformed input, protected input, unsupported page, and resource limit. Keep the 10,000,000-byte file limit; also bound page count, accumulated glyphs/segments, generated pages, and output bytes. Derive named limits from Task 1 measurements, record their values and rationale alongside the implementation, and test just below/above each limit. Do not execute embedded actions, open attachments, or resolve links. On failure return no segments, handle, or partial bytes; attach a page location if known.
- **Run:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --test local_pdf pdf_prepare`. Expected: exact transcript and one-based page indices on supported inputs; no partial success on mixed inputs.

### 3. Generate a readable translation, not a replica

**Seam:** `LocalDocumentNative.render`. **Files:** `pdf/write.rs`, `pdf/mod.rs`, `local_document/mod.rs`, and PDF tests/fixtures.

- [ ] **Red:** Supply a short and a deliberately long translation for two original pages. Assert that the output contains both source references and all translated text, even when page 2 requires multiple output pages. Include Latin, accented text, Chinese punctuation, and literal typesetting syntax. Inspect extracted text, not a hash of the PDF bytes.
- [ ] **Green:** Start a section for each source page. Use a numeric source-page marker distinct from output pagination, keep it with the first paragraph, and allow normal line wrapping and page breaks. Reserve margins; do not shrink a long translation to fit one original page. Pass translations as literal text. Disable filesystem/network access in the typesetting environment. Use packaged fonts and fail with the affected source page if glyphs cannot be represented; do not return boxes or silently drop text.
- [ ] Keep ID validation and release behavior shared with other formats. Retain owned segment/page data, not borrowed PDFium page objects, in the handle. The current render path holds the global handle-map mutex while writing: take an owned reference under the lock, then typeset outside it. Run expensive PDF preparation/rendering off the UI thread. Releasing or cancelling a job must not publish stale bytes; other document handles must remain usable.
- **Run:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --test local_pdf pdf_render`. Reopen the result in an independent desktop viewer; select, search, and copy the Chinese sentence, and inspect the page break for clipping or missing final text.

### 4. Surface page errors without sending or retransmitting text

**Seam:** `createLocalTextJob()` and `createDocumentSession()`. **Files:** the job/session/bridge and their tests in the file map.

- [ ] **Red:** A prepare failure for page 2 of a mixed PDF must reach the session view with its reason and page number. Assert zero calls to language detection, text translation, DeepL upload, and save. Today non-ready native statuses collapse into `prepare` or `unsupported-format`, and the session view loses the location.
- [ ] **Green:** Propagate bounded error codes and the existing `Page` location through `platform.ts`, the job, and the session. Reset these values on a new selection. Distinguish a selectable-file problem from an unavailable PDF runtime. A parser exception must not put native diagnostics, paths, or snippets into logs. Keep detector samples and translation calls on the existing document-private path.
- [ ] Cover cancellation while native prepare is pending: invalidate the operation immediately, release a handle returned late exactly once, and never start detection or translation for it. Cancel during render: discard late bytes. For a failed translation on page 2, reuse the existing part retry; prove that page 1 is not sent again. No new PDF-specific translation client, retry policy, or history store.
- **Run:** `mise run test-file -- src/features/document-translation/local-text-job.test.ts` and `mise run test-file -- src/features/document-translation/session.test.ts`. Expected: page-aware errors, unchanged charge warning for uncertain requests, and no automatic upload.

### 5. Expose the local route only when it can work

**Seam:** `supportsDocumentFormat()`, picker/drop, and the document workspace. **Files:** `route.ts`, file ports, page, both locales, and corresponding tests in the file map.

- [ ] **Red:** With local PDF available and only a text preset enabled, pick or drop `report.PDF`, translate it, and save `report.zh.PDF` under the existing naming rule. With the capability off, local picker, drop validation, and session start must all reject it. Keep PDF on the DeepL route in both cases when that route is configured.
- [ ] **Green:** Derive extensions and eligibility from one capability value for the active route; do not simply append `pdf` to the unconditional local extension constant. Show one consequence before dispatch: local PDF produces reflowed text, not the original layout. For a failed preflight show the reason and source page, without quoting content. Do not switch to upload or begin a second job on failure. Use the existing no-overwrite save and saved-file history; retrying a cancelled save must not translate again.
- **Run:** `mise run test-file -- src/platform/document-files.test.ts` and `mise run test-file -- src/features/document-translation/page.test.tsx`. Verify both interface languages and keep the TXT/Markdown/DOCX and DeepL PDF/PPTX regressions green.

### 6. Verify installed packages and make the release decision

**Seam:** Installed app on each release target. **Files:** packaging task/workflows and license notices in the file map.

- [ ] First demonstrate the missing-runtime case on a clean host. Stage the qualified library, fonts, and notices **before** Windows portable/installer creation and macOS signing/disk-image creation. Pin and verify artifact hashes during build. Do not rely on a build-machine `PATH`, Homebrew, or fonts installed by a developer. Test the actual archived/installed artifact, not just `.nsh` build output.
- [ ] Run `mise run verify`, then `mise run test-desktop`. On the corresponding hosts run `mise run package -- --target windows` and `mise run package -- --target macos`. Check Windows portable and installer, plus Intel and Apple Silicon macOS bundles. Record package-size deltas and prepare/render duration and peak memory on the same fixture set as Task 1. Exercise offline **native read/write** independently from network-dependent presets; offline translation is not a release claim.
- [ ] With approved non-sensitive files and credentials, run one machine translation preset and one AI preset against the same supported PDF. Confirm source order, search/copy, page references, save/reopen, and absence of document text in logs. A mixed scan must fail before either preset sees text. Do not make paid requests without approval.
- **Ship rule:** Enable local PDF only for a target that passes these checks. If redistribution, glyph coverage, desktop responsiveness, or reading order fails, disable the affected target or reject the affected layout class. Record what was not verified. Do not change how the other local formats or DeepL handle their files.
