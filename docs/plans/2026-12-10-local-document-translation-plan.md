# Implementation Plan

**Goal:** Translate local documents with an existing text preset and save a new document in the same format, without a provider document API.

**Inputs:** The multi-format document translation request; the current text preset executor; the [DeepL document plan](2026-12-09-deepl-document-translation-plan.md) and [document workspace plan](2026-12-10-document-translation-ui-redesign.md).

**Assumptions:**

- Start with desktop TXT, Markdown (`.md`), and Word (`.docx`). Add text-layer PDF after a separate packaging and quality check. Do not hold the first three formats for PDF.
- Keep DeepL whole-file translation as a separate, explicit choice. Keep its existing PDF, DOCX, PPTX, and TXT support. Local PPTX, binary Word `.doc`, `.docm`, OCR, and original-layout PDF replacement are outside this release. Do not offer Google Cloud V3 as an installed document channel.
- A text preset means an enabled AI, DeepL, DeepLX, Google Cloud, or Google Web preset. Use its normal credentials, supported languages, template, model order, and usage accounting. A custom AI template that summarizes text will still summarize it; do not silently replace it with another prompt.

**Architecture:** The format reader and writer run locally and retain the source structure. The session sends ordered prose segments, not the file or its markup, through the same `translateWithPreset()` that Quick Translate uses. The writer places completed translations at their source locations; only an explicit save writes the result to disk.

**Tech Stack:** Existing NSH TypeScript session and UI, Rust `langnext-native`, the shared HTTP transport, and mise. Prefer the native crate's existing ZIP and XML dependencies for DOCX. Use a maintained Markdown parser with source offsets. Evaluate PDFium and Typst for PDF; neither is a prerequisite for TXT, Markdown, or Word.

---

## Format contract

| Local input | Translate | Preserve or report |
| --- | --- | --- |
| TXT | Paragraphs separated by blank lines. Join soft line breaks inside prose for translation. | Keep blank-line separators, newline convention, final newline, and supported encoding/BOM. Accept UTF-8 and BOM-marked UTF-16 LE/BE. Reject undecodable input rather than replacing characters. |
| Markdown | Prose in headings, paragraphs, lists, link labels, and pipe-table cells. | Preserve delimiters, link targets, reference definitions, code spans/blocks, front matter, and raw HTML. Keep explicit hard breaks. Escape translated text for its location; never treat output as new Markdown syntax. |
| DOCX | Body paragraphs, including paragraphs in table cells. Join adjacent text runs with the same effective formatting before translation. | Edit a copy of `word/document.xml`. Preserve package relationships, images, table structure, paragraph properties, and hyperlink targets. Keep headers, footers, comments, notes, fields, revisions, and drawing text unchanged; disclose the body-only scope before starting. Do not claim identical pagination. |
| PDF (later) | Selectable prose in verified reading order. | Write a searchable, reflowed PDF with source page references. Do not claim original layout, image translation, or table reconstruction. Report unreadable or unsupported pages before translation; do not silently omit them. |

For Markdown and Word, keep protected boundaries local. Translate a paragraph as one segment when possible. Where inline code, links, or a change of style divides a paragraph, translate contiguous prose spans separately and preserve their order. This trades some fluency for reliable structure across ordinary text APIs. Do not require a provider to echo placeholders, XML, segment IDs, or JSON. Test the trade-off on a sentence whose clause order changes in translation.

## File map and public seams

Paths marked **new** are proposed. Other paths refer to the current worktree, including the in-progress language detection and document UI changes. Integrate with those changes; do not replace them with an older version from the DeepL plan.

| Boundary under test | Implementation and responsibility | Test location |
| --- | --- | --- |
| `LocalDocumentNative.prepare/render/release` (new) | **New:** `ext/langnext-native/src/local_document/mod.rs`, `txt.rs`, `markdown.rs`, `docx.rs`, and later `pdf.rs` in that directory. Register the module in `ext/langnext-native/src/lib.rs`. Add native dependencies in `ext/langnext-native/Cargo.toml` and its lockfile only when needed. | **New:** `ext/langnext-native/tests/local_document.rs`; small fixtures under `ext/langnext-native/tests/fixtures/local-document/`. |
| `translateWithPreset()` | `src/features/quick-translate/translate.ts` remains the single dispatcher. Extend its call options for private document text. Propagate the policy through `src/modules/{deepl,deeplx,google-cloud-translation,google-web-translation}/client.ts`, `src/modules/ai/runtime/client.ts`, `src/modules/ai/runtime/http.ts`, and `src/services/http.ts` as needed. | `src/features/quick-translate/translate.test.ts`; **new:** `src/features/document-translation/private-translation.test.ts`. |
| `createLocalTextJob()` (new) | **New:** `src/features/document-translation/local-text-job.ts`. Own one operation, ordered work, cancellation, retry, and output bytes. `platform.ts` in the same directory binds the real native module and text executor. | **New:** `src/features/document-translation/local-text-job.test.ts`. |
| `createDocumentSession()`, document page, and file ports | Extend `src/features/document-translation/{session.ts,platform.ts,page.tsx,format.ts}`, `src/features/presets/store.ts`, `src/platform/document-files.ts`, `ext/langnext-native/src/document_files.rs`, and both `locales/{en,zh-CN}.yml`. Keep `setup-dialog.tsx` specific to DeepL. Reuse the existing save and history ports. | `src/features/document-translation/{session.test.ts,page.test.tsx}`, `src/platform/document-files.test.ts`, `ext/langnext-native/tests/document_files.rs`. |

`prepare(name, bytes)` returns an in-memory handle and ordered `{id, text}` segments, or a typed error with source locations when available. Native code keeps byte ranges, XML nodes, encoding, page references, and original bytes behind the handle. `render(handle, translations)` accepts exactly one final value per segment; reject missing, duplicate, or unknown IDs. It returns bytes, not a file path. `release(handle)` frees the source and mapping, including on cancel, replacement, or failure that cannot be retried. Never keep handles across app restarts. The existing bounded `document_sample.rs` is for detection, not full extraction.

## Implementation sequence

Use `/tdd`: add one observable scenario at the named seam, run its command and confirm the expected failure, make it pass, then repeat for the next scenario. Each command below is both the red and green check. A build or environment failure unrelated to the scenario is not a red test.

### 1. Round-trip one TXT document locally

- [ ] At the native seam in `tests/local_document.rs`, prepare a UTF-16 LE file with two paragraphs, CRLF and a trailing newline. Supply translations in reverse ID order. Assert that decoded output is in source order and that encoding and separators survive. Red: the native seam does not exist. Green: implement the TXT reader, handle, renderer, and registration.
- [ ] Extend the same test boundary to UTF-8, UTF-16 BE, invalid bytes, empty prose, stale handles, and an incomplete translation set. No output on failure. Retain the existing 10,000,000-byte input cap for all formats.
- **Run:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --test local_document txt`.

### 2. Send document text through the real preset dispatcher privately

- [ ] Exercise each engine through `translateWithPreset()` using its production transport construction and an injected HTTP boundary. Capture the outgoing request and log sink separately. Use distinct markers for source, translation, error body, and credentials. Red: at least one normal text path can log payloads. Green: add a document-private call option, use the existing private AI transport where applicable, and suppress payloads, sensitive URLs, and remote error text for these calls, including streamed responses and fallback attempts. Leave ordinary Quick Translate behavior unchanged.
- [ ] Assert that only the selected engine receives the segment, AI still uses the selected template/model chain, cancellation propagates, and Google Cloud usage is recorded by the existing executor, not again by the document session. Use test doubles only at external boundaries; do not ship a mock translation path.
- **Run:** `mise run test-file -- src/features/document-translation/private-translation.test.ts`; regression: `mise run test-file -- src/features/quick-translate/translate.test.ts`.

### 3. Translate and retry one local job

- [ ] At `createLocalTextJob()`, translate a three-paragraph TXT. Make the second request fail. Red: the job cannot retry from this point. Green: snapshot the preset and resolved language pair, execute requests sequentially, track completed parts in memory, and render only after all parts succeed. Retry starts at the failed part and then processes the remaining parts. Do not repeat the first request or record provider billing twice. For a timeout after dispatch, warn that an explicit retry can incur another charge.
- [ ] Split an oversized segment at sentence, then word, then Unicode grapheme boundaries. Apply the chosen client's serialized request limit and the selected model's available input/output budget; leave room for its template. When no reliable token limit is known, use a documented conservative budget verified with a non-ASCII fixture. Retain part order locally. Test a boundary shorter than one valid unit, an empty response, a limit rejection, and cancellation during a request. Fail visibly rather than truncating or retrying indefinitely.
- [ ] Resolve languages once per document using existing language preferences. With two explicit languages, make no detection call. For automatic resolution, sample prepared prose, not raw file bytes. Keep the existing language-resolution failures and offer manual selection. Cancel, file change, preset change, or language change invalidates outstanding responses; no stale bytes become ready to save.
- **Run:** `mise run test-file -- src/features/document-translation/local-text-job.test.ts`.

### 4. Deliver a working TXT path alongside DeepL

- [ ] At the page/session seam, start with only a Google Web or AI preset enabled and no DeepL account. Open a TXT, select the local route, translate, and save `notes.zh.txt`. Red: the current document workspace requires an eligible DeepL document preset. Green: make eligibility depend on the selected route and format. A local route requires a compatible enabled text preset, not DeepL's document opt-in or key; whole-file upload still requires both the DeepL channel and an eligible account. Do not apply DeepL language lists to other engines.
- [ ] Wire `prepare → translate → render → save`. Use the existing no-overwrite save port. On save cancellation or collision, retain ready bytes for another save without retranslating. Record history only after a successful save; use `null` for unknown billed characters, not a source-length estimate. Release source state when no longer needed.
- [ ] Show which route sends text and which uploads the whole file **before dispatch**. If automatic detection can use a remote detector, disclose the sample transfer or let the user select languages manually. Do not silently switch routes. Picker, drop, badges, actions, progress, and errors must agree on supported formats and use both locale files. Keep the DeepL setup, quota display, upload/poll/download, and PPTX path intact.
- **Run:** `mise run test-file -- src/features/document-translation/session.test.ts`, then `mise run test-file -- src/features/document-translation/page.test.tsx` and `mise run test-file -- src/platform/document-files.test.ts`.

### 5. Add Markdown without rewriting its syntax

- [ ] Add a Markdown fixture containing a heading, link with an escaped URL, list, code fence, inline code, front matter, raw HTML, and a pipe table. At the native seam, assert that only prose reaches the segment list. Return translations containing brackets, backticks, and a literal pipe. Red: `.md` is unsupported. Green: implement the offset-based reader and context-aware writer in `markdown.rs`. Reparse the result and compare link targets, code, and table shape; untouched bytes must stay unchanged.
- [ ] Enable `.md` in both TS and native file filters, MIME mapping, drop, and format badge **only for the local route**. Select a real Markdown file in the UI test and verify that DeepL whole-file upload is unavailable for it. Do not infer support from `text/plain` alone.
- **Run:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --test local_document markdown`; `mise run test-file -- src/features/document-translation/page.test.tsx`.

### 6. Add editable Word output

- [ ] Use a genuine `.docx` fixture with a multi-run sentence, bold phrase, hyperlink, image, table, and header. Red: the local reader rejects it. Green: use ZIP entries and namespace-aware XML ranges in `docx.rs`. Patch only the selected text ranges; XML-escape replacements and preserve significant spaces. Never extract archive paths to the filesystem or resolve external relationships.
- [ ] Open the output as a package and as a document. Assert translated paragraphs and cells, unchanged relationship targets, equal image and header entry contents, and intact paragraph/run properties. Reject malformed, encrypted, signed, or over-budget packages before the first provider call. Bound entry count and cumulative decompressed bytes independently of the compressed input cap; test each boundary. Never label binary `.doc` as DOCX.
- [ ] Enable local `.docx` only after the fixture passes. The same `.docx` must still be eligible for explicit DeepL upload when configured.
- **Run:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --test local_document docx`; `mise run test-file -- src/features/document-translation/page.test.tsx`.

### 7. Qualify reflowed PDF as a separate release step

- [ ] Before enabling the route, evaluate [pdfium-render](https://github.com/ajrcarey/pdfium-render) for text and coordinates and [Typst PDF output](https://typst.app/docs/reference/pdf/) for flow, font fallback, and searchable output. Verify native library and font licenses, redistribution, package-size change, and offline startup on each target. Treat translations as text data, never executable typesetting markup. If dependencies cannot ship, keep local PDF disabled; other formats and DeepL PDF remain available.
- [ ] At the native seam, start with single-column prose, a two-column page with numbered sentinel paragraphs, and a mixed document with an image-only page. Red: there is no local PDF writer. Green: implement `pdf.rs` to emit reflowed, selectable text with source page references and allow additional output pages for long translations. Reject unsupported layout or missing text with source page numbers before sending any text. Enable only the layout classes verified by fixtures; do not advertise OCR or guaranteed reading order on arbitrary PDFs.
- **Run:** `cargo test --manifest-path ext/langnext-native/Cargo.toml --test local_document pdf`. Reopen the output and verify source order, CJK copy/search, and no clipping in a desktop viewer. Compare package size with the same target before the change.

## Release checks and failure behavior

- For **implementation**, run `mise run verify`. Run `mise run test-desktop` on a supported desktop. Confirm keyboard selection, localized failure/recovery, and no upload after local failure. Re-run the existing DeepL document tests as part of the suite. For this **plan-only** change, run only `mise run format-check`.
- With approved non-sensitive fixtures and test accounts, run the same Markdown and DOCX through one real machine translation preset and one real AI preset. Confirm no missing prose, protected content unchanged, editable output, and correct preset usage. Open DOCX in Word or LibreOffice and inspect the bold and linked spans in context. Do not send user documents or spend provider credit for this check without approval. Report untested providers separately from engines exercised with transport doubles.
- Keep plaintext, source paths, source bytes, prompts, detector samples, remote error bodies, and translations out of logs. Test failure, cancellation, and streaming, not just success. Preserve existing saved-file history metadata; never persist segment text, intermediate output, handles, or secrets there.
- Never replace the source or save a partial translation as complete. Report the affected paragraph, cell, or page by local location, not by quoting source text. A damaged document, unresolved language pair, unavailable preset, or failed writer must not trigger a different provider or whole-file transfer. Model fallback explicitly configured **inside** the chosen AI preset keeps its usual meaning.
- **Release decision:** Ship TXT, Markdown, and Word when their format checks and preset checks pass. Ship PDF independently after its quality and packaging checks pass. Extending Word beyond body text, adding legacy formats, or implementing OCR requires a separate scope decision.
