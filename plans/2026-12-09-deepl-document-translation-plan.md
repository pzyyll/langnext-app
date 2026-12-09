# Implementation Plan: DeepL Document Translation

**Goal:** Translate one PDF or DOCX from the main window with a DeepL preset. Save a new file in the same format without changing the source.

**Inputs:** The document translation requirements and the decision to ship only DeepL in the first release. Use the [DeepL document workflow](https://developers.deepl.com/docs/translate/translate-documents-quickstart), [format and billing rules](https://developers.deepl.com/docs/best-practices/document-translations), and [service limits](https://developers.deepl.com/docs/resources/usage-limits) as the protocol references.

**Assumptions:** Target Windows and macOS, where this project already uses native file dialogs. Keep Models as the startup page. Start with document translation off for each preset. Support one active file, not a queue. Use a conservative application input limit of 10 MB (10,000,000 bytes); this is not a claim about the user's DeepL plan.

**Architecture:** The main window owns one in-memory document session so that navigation does not lose an active job or a downloaded result. The page selects an eligible preset and languages. Only an explicit Start action reads the credential and calls the DeepL document client. The client uses the shared HTTP boundary; a separate file adapter handles local input and Save As. Do not route files through Quick Translate, its text history, or its clipboard flow.

**Tech stack:** NSH TSX, TypeScript, the existing Rust extension and desktop dialog dependency, NSH tests, and mise. No new network SDK or document renderer.

## Scope and acceptance

- Add **Document translation** to the main sidebar. The page header contains a preset selector and source and target language selectors. Support automatic source detection; the target must be explicit.
- Opening or dropping one file selects it locally. Show its name, size, destination service, and the DeepL minimum charge of **50,000 characters per PDF or DOCX** before Start. Do not upload on selection. With no eligible preset, offer a link to Presets instead of a dead Start button.
- Deliver PDF → PDF and DOCX → DOCX. Do not offer `.doc`, conversion, AI, DeepLX, Google, batch jobs, local OCR, or a guarantee of identical pagination. Do not add a startup migration, background service, or job recovery after app exit.

## File map and interfaces under test

Paths marked **new** are proposed; the other paths already exist. Keep the tests beside the feature unless listed otherwise.

| Seam                                                           | Production files                                                                                                                                                 | Test files                                                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Preset opt-in and eligibility                                  | `src/features/presets/{types,draft,validation,store}.ts`, `src/features/presets/editor.tsx`                                                                      | `src/features/presets/store.test.ts`, `src/features/presets/presets.test.tsx`                 |
| Multipart upload and private logging through `createHttpFetch` | `src/services/http.ts`; adapt `src/services/http-log.ts` for safe URL labels                                                                                     | `src/services/http.test.ts`                                                                   |
| DeepL `upload`, `status`, and `download`                       | **New:** `src/modules/deepl/documents.ts`; extract shared host and credential helpers from `src/modules/deepl/client.ts`; reuse `src/modules/deepl/languages.ts` | **New:** `src/modules/deepl/documents.test.ts`; existing `src/modules/deepl/client.test.ts`   |
| Local open, drop, and Save As                                  | **New:** `src/platform/document-files.ts`, `ext/langnext-native/src/document_files.rs`; register in `ext/langnext-native/src/lib.rs`                             | **New:** `src/platform/document-files.test.ts`, `ext/langnext-native/tests/document_files.rs` |
| One translation session: select, start, poll, download, save   | **New:** `src/features/document-translation/session.ts`                                                                                                          | **New:** `src/features/document-translation/session.test.ts`                                  |
| Page and navigation                                            | **New:** `src/features/document-translation/page.tsx`; `src/components/sidebar.tsx`, `src/app/shell.tsx`, `locales/en.yml`, `locales/zh-CN.yml`                  | **New:** `src/features/document-translation/page.test.tsx`; existing `App.test.tsx`           |

## Implementation sequence

Use the `/tdd` red-green loop. For each behavior below, run its **Check** command with the new test first: it must fail because the stated behavior is missing. Implement only that behavior, rerun the same command, and require a pass. Test doubles belong at file, clock, and HTTP boundaries in tests only. Do not contact DeepL in automated checks.

### 1. Opt a DeepL preset into document translation

- **Red:** Save an opted-in DeepL preset, reload it, and filter the list. Only enabled DeepL presets with opt-in and a credential reference qualify. A record without opt-in must still work for text translation. Editing and cancelling the switch must leave the saved value unchanged; unrelated engine editors must not show the switch.
- **Green:** Add `documentTranslationEnabled` to the DeepL engine, its save input, draft, validation, and storage path. Treat a missing flag as false. Preserve the credential reference when the key field is blank. Use the existing switch and add its label in both locales. Derive eligibility from preset state without reading the secret or making a network call. Do not duplicate DeepL accounts or change how Quick Translate selects presets.
- **Check:** `mise run test-file -- src/features/presets/store.test.ts` and `mise run test-file -- src/features/presets/presets.test.tsx`.

### 2. Send document traffic through the shared HTTP boundary

- **Red:** Send multipart data through `createHttpFetch` with body logging off. Capture the request and read non-text bytes from the response. The bytes must survive unchanged. Capture logs for success and failure: neither input bytes, filename, credentials, document key, nor document ID may appear, even at debug level.
- **Green:** Extend the narrow request body type to support `FormData`; let the runtime set its multipart boundary. Keep the existing readable response stream. For document calls, log the method, static route label and status, not the raw dynamic URL, thrown payload, or body. Keep existing JSON and stream logging behavior for other callers. Reject redirects on credentialed document requests.
- **Check:** `mise run test-file -- src/services/http.test.ts`.

### 3. Implement the DeepL file protocol

- **Red:** Drive the document client through a recording transport: upload a PDF with auto source, then a DOCX with an explicit source. Assert the correct Free or Pro host, exact file bytes, target mapping, omission of `source_lang` for auto, and no format conversion. Follow a returned document ID and key through status and download. A malformed receipt, an error status, an empty result, or a JSON error body must never become a file.
- **Green:** Share the existing Free/Pro host selection and authorization with the text client. Use `POST /v2/document` with `file` and language fields. Keep `document_id` and `document_key` in memory. Use `POST /v2/document/{id}` for status and `POST /v2/document/{id}/result` for bytes, sending `document_key` in the body. Download only after `done`; handle `queued`, `translating`, and `error` explicitly. Keep opaque binary responses valid; do not decode them as text. Do not reuse the text client's 128 KiB request cap. Set bounded request timeouts and a named result-size ceiling (initial app limit: 50 MB); enforce it while reading, not just from `Content-Length`.
- **Check:** `mise run test-file -- src/modules/deepl`. Existing text and usage tests must also pass.

### 4. Handle local files without broad filesystem permissions

- **Red:** Open and drop a valid PDF and DOCX through the adapter. Reject zero-length, oversized, unsupported, multiple, directory, and web-link inputs before upload. Cover spaces, Unicode names, and Windows file URLs. In temporary-directory tests, verify exact saved bytes, cancellation, an existing target, and a failed write: leave the original and any existing target unchanged.
- **Green:** Use `Picker.pickFiles` with one file, format filters, and `maxSize`. Desktop `onFileDrop` supplies local `uris`, not file bytes; use a narrow native reader for the single dropped file. Both paths enforce the same extension and size rules. Bound the native read even if the file grows after its size check. Do not grant wider `nsh.json` filesystem access or fetch dropped URLs. Use the existing `rfd` desktop dependency for Save As; propose `<source-stem>.<target-language-id>.<original-extension>`. Refuse existing destinations, including the source, and ask for another name. Publish only a complete file, with a no-overwrite operation. Keep native errors free of paths and document data.
- **Check:** `mise run test-file -- src/platform/document-files.test.ts` and `cargo test --manifest-path ext/langnext-native/Cargo.toml --test document_files`. Run the real picker, drop, and save checks in release acceptance; headless tests do not prove native dialogs work.

### 5. Run one job without accidental resubmission

- **Red:** Selection makes zero network calls. Two Start clicks produce one upload. Test queued → translating → done → downloaded with a controllable clock. Cancel Save As, then simulate a disk failure, then save successfully: there is still one upload and one download. A lost upload response must not trigger an automatic upload. A late response for a discarded session must not replace the current file.
- **Green:** Snapshot the selected file, preset, and languages at Start; recheck eligibility and read the credential then. Use the DeepL language maps; omit an automatic source and reject an explicit source equal to the target. Poll with a delay, not a tight loop. Respect `Retry-After` on status requests where supplied. On a transient polling failure, offer to check the same job again. If submission or result retrieval has an unknown outcome, explain it; do not silently start another paid job. Keep downloaded bytes until the user saves or discards them. Release credentials, receipt, and buffers as soon as they are no longer needed. No persisted job, credential copy, or document history.
- **Check:** `mise run test-file -- src/features/document-translation/session.test.ts`.

### 6. Expose the workflow in the main window

- **Red:** Navigate from Models to Document translation. With no eligible preset, open Presets from the empty state. With an eligible preset, select languages, open or drop one file, then explicitly start. Verify phase labels, Save As, and recovery from save failure. Switch pages during polling and return: the same job must remain visible without a second upload.
- **Green:** Add the page to `SidebarPage` and `MainWindow`. Keep the session above conditional page rendering. Reuse `PageSurface`, the app's select controls, its language labels, and the drag feedback pattern in `src/integrations/dictionary/channels/local-import-card.tsx`. Show only supported source and target choices. Use phase labels rather than invented progress percentages. Keep parameters fixed for the running job. Provide a keyboard equivalent for drop, accessible labels, visible focus, and English and Chinese strings through `t()`. Do not alter Quick Translate or the default startup page.
- **Check:** `mise run test-file -- src/features/document-translation/page.test.tsx` and `mise run test-file -- App.test.tsx`.

## Failure and recovery rules

| Failure                                          | User-visible result and permitted retry                                                                                                                          |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No eligible preset, missing key, or rejected key | Show the configuration problem and link to Presets. Do not try a different preset.                                                                               |
| Invalid local file or service rejection          | Keep the page usable. Distinguish size/format, quota, rate limit, and service errors. Do not expose raw provider messages or return an error body as the result. |
| Upload response lost                             | Warn that DeepL may already have accepted a billable file. A new submission requires an explicit user action.                                                    |
| Save cancelled, name exists, or disk full        | Retain the downloaded result. Retry Save As locally without another DeepL request.                                                                               |
| Application exits                                | Stop local polling and release memory. Do not promise remote cancellation, a refund, or recovery on restart.                                                     |

## Final validation and release acceptance

1. Run `mise run verify` after implementation. Expect formatting, lint, type checks, tests, and build to pass. No production key or external service is needed for this check.
2. On Windows and macOS, run `mise run dev`. Check sidebar navigation, empty state, keyboard-only file selection, OS file drop, and native Save As in light and dark appearance. Confirm that a file outside the app data directory works without changing filesystem grants.
3. **Paid check, approval required:** Use an authorized DeepL account and non-sensitive samples only. Translate one two-column PDF and one DOCX with a table and header. Open the results in a PDF viewer and Word-compatible editor. Check the file type, translated body and reading order, table/header usability, and unchanged originals. Record any layout loss; byte-for-byte visual fidelity is not an acceptance criterion.
4. Cancel Save As after download and save again under a different name. Verify that the session issues no second upload or download. Inspect debug logs for the two jobs: no document contents, keys, IDs, filenames, or full paths. If a platform or paid check cannot run, record it as unverified rather than passed.
