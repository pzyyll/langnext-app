# Implementation Plan

**Goal:** Fix the production AI document translation flow so that it resumes safely, delivers the original file format, preserves source content and follows the approved interaction prototype.

**Inputs:** Review of `1bc1f373..11098c00`, [original TDD plan](2026-12-18-ai-pdf-translation-plan.md), [interaction prototype](../drafts/prototypes/document-translation-ai-parse.html), [acceptance record](../reports/2026-12-19-ai-pdf-translation-acceptance.md) and [repository checks](../../AGENTS.md). Start from `11098c00`. The checkboxes below track repairs, not work already verified.

**Assumptions:**

- For user interaction, the prototype takes precedence over T69: explain an incompatible model **before** Start. Keep the independent session check. Do not port the prototype's scene selector, sample files, fixed download size, timers or simulated progress.
- Resume only after the user selects the same document and presses Start. Do not send requests on launch. Reuse a completed result for the same task identity. An uncertain request requires a separate confirmation.
- Keep Local and DeepL independent. Do not change unrelated test concurrency, split large modules solely for size, introduce new providers or publish a release.

**Architecture:** The platform supplies durable storage to the existing agent job. The session owns preflight, cancellation, confirmation and delivery. The agent chooses tools within the source format's constraints; native code validates the bytes before publication. The page derives controls from the session and runtime state.

**Tech Stack:** NSH, TypeScript/TSX, Rust, SQLite, `pi-durable`, PDFium and mise. Reuse installed dependencies.

---

## File map

All paths are repository-relative. `D/` means `src/features/document-translation/`, `A/` means `src/features/document-translation/agent/`, and `N/` means `ext/langnext-native/src/`. Braces list separate files.

| Modify | Responsibility |
| --- | --- |
| `D/{platform,session}.ts`, `A/{ai-job,ai-store}.ts`, `N/agent_database.rs` | Resolve an app-owned database path, match tasks, resume work and protect uncertain sends. |
| `src/modules/ai/runtime/pi-fetch.ts`, `src/modules/agent/model.ts` | Trace the send boundary. Change shared code only if the existing job transport cannot wait for durable intent. |
| `A/{ai-job,ai-tools}.ts` | Align model instructions, extraction parameters and finalization with actual formats. |
| `N/ai_document/{mod,source,overlay}.rs` | Expose continuation data and extract mapped PDF text with accurate geometry. |
| `D/page.tsx`, `D/session.ts`, `locales/{en,zh-CN}.yml` | Gate actions, display warnings, show real progress and preview the output name. |
| `N/{lib,pdfium_runtime}.rs`, `src/platform/pdfium-native.ts` | Run revision cleanup before the first runtime load. Keep discovery offline. |
| `docs/reports/2026-12-19-ai-pdf-translation-acceptance.md` | Append dated corrective evidence. Preserve the original results and blockers. |

Create `tests/features/document-translation/agent/ai-platform.test.ts` for the production factory boundary and `ext/langnext-native/tests/fixtures/ai-document/mapped-text.pdf` for the PDF regression. Extend the existing test files named in each group. Never edit generated NSH declarations.

## Seams and execution rules

Confirm these public boundaries before implementation. Each group gives the exact command to run twice **for each checkbox**. Add one test, observe the stated failure, make only the change needed to pass, then repeat the same command. Record the test name, failing observation and passing result. A build error, skipped test or missing fixture is not a red test. If a case already passes, retain the evidence and do not manufacture a failure. Review refactoring only after green. Commit each completed repair locally with its tests.

| Boundary | Evidence | Not evidence of |
| --- | --- | --- |
| Production `createPlatformDocumentSession` | Results after closing and reopening the app's actual job path | Crash safety at the instant of sending |
| Agent job and provider HTTP boundary | Instructions, visible tools, sends, tool failures and returned bytes | A live model choosing the right operation |
| `AiDocumentNative` and `PdfiumRuntimeNative` | Exact source content, geometry, rendered regions and installed revision | Visual fidelity of every document |
| `createDocumentSession` | Start guards, cancellation and stale-result handling | Button state or notice placement |
| `DocumentTranslationPage` | Actions and visible outcomes through `nsh/test` | Native dialog behavior, pixel alignment or keyboard focus on each OS |

Use isolated app data and real SQLite, native modules, session and job. Supply deterministic provider responses only through `fetchImpl` or NSH's external network boundary. Do not add a production mock mode. Never inspect private SQL rows as proof of recovery. Use synthetic documents with known text and independently verified output.

## Tasks

### P0. Restore the production recovery path — T19–T24

The [platform factory](../../src/features/document-translation/platform.ts#L25) omits `databasePath`. The [job](../../src/features/document-translation/agent/ai-job.ts#L235) therefore uses memory. The existing recovery tests supply a path directly. They cannot prove desktop recovery.

**Production session** · `D/{platform,session}.ts`, `A/{ai-job,ai-store}.ts`, `N/agent_database.rs`.

Red and green: `mise run test -- tests/features/document-translation/agent/ai-platform.test.ts`

- [x] **R01 — Resume a committed section.** **Red:** Start a two-section TXT through `createPlatformDocumentSession`, commit section one and a glossary, then cancel between requests. Recreate the platform session and select the same input. The first translation disappears or runs twice. **Green:** Resolve a stable path under the app data directory, separate from history. Scope the durable conversation to the matched task. Reuse `openAgentStorage`, the saved provider session ID and committed workspace. Make Start use the existing job's resume behavior for unfinished tasks. Fail visibly if durable storage cannot open; do not silently switch to memory.
- [x] **R02 — Reopen completed bytes.** **Red:** After restart, Start for a completed task sends a new provider request. **Green:** Return the validated final bytes for the matching identity. Enter `ready` without writing history or a file until Save succeeds.
- [x] **R03 — Isolate another translation.** **Red:** Change only the target language and reopen the same bytes. The prior conversation, glossary or result leaks into the new task. **Green:** Use the existing source, format, language, preset and model fingerprints. Never share another task's conversation or accept an explicit mismatched resume. Keep credentials out of identity data.

**Agent job** · `A/{ai-job,ai-store,ai-tools}.ts` and the send boundary listed above.

Red and green: `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts`

- [x] **R04 — Save intent before sending.** **Red:** Make the isolated database unavailable for the intent write. The provider can still receive the request. **Green:** Wait for a successful intent write before dispatch. The current synchronous `onSend` notification queues a write and swallows its error; it is not a durability barrier. Fail closed with `storage` and zero sends. Keep unrelated model requests unchanged.
- [x] **R05 — Preserve an uncertain result.** **Red:** Interrupt after dispatch but before a durable result. Reopen the job. It resends without consent or treats a partial result as complete. **Green:** Retain the pending marker until a recoverable response or result exists. Do not clear it solely on entry to a tool. Return `needs-confirmation` without sending. Explicit confirmation authorizes only that retry, not later interrupted requests.

**Page** · `D/{session,platform}.ts`, `D/page.tsx`, both locales.

Red and green: `mise run test -- tests/features/document-translation/page.test.tsx`

- [x] **R06 — Decide whether to retry.** **Red:** Reopen an uncertain task through the page. The user sees only a generic translation failure. **Green:** Preserve `needs-confirmation` in the session. Explain possible repeat charges and offer Cancel and explicit Retry. Cancel sends nothing. Confirm only for the still-selected task and pass `confirmUnknown: true` to its resume operation. Never present a normal Start click as consent.

### P0. Correct the model-facing delivery instructions — T03–T05, T37–T41, T54–T61

[The prompt](../../src/features/document-translation/agent/ai-job.ts#L143) currently directs every format to a UTF-8 workspace file. Scripted tool calls bypass that decision. Inspect the **actual outbound model request** and independently reopen the final bytes. Avoid snapshots of the full prompt.

**Agent job** · `A/{ai-job,ai-tools}.ts`.

Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`

- [x] **R07 — Office delivery.** **Red:** For `letter.docx`, the model is told to deliver a text file. **Green:** Describe `doc_apply_edits`, incremental `baseDraftId` and `doc_finalize` with `{ kind: "draft", draftId }` for DOCX, XLSX and PPTX. Align tool descriptions with that contract. Reopen the returned package and verify the translated heading.
- [x] **R08 — PDF delivery.** **Red:** A PDF request still requires a workspace file or prescribes one fixed generator. **Green:** Describe the overlay, Typst and assembly choices, preview via `pdf_render`, and finalization of a PDF draft. A `.typ` file is an intermediate source, not the result. Keep the same rules on resume.
- [x] **R09 — Reject the wrong source kind.** **Red:** A binary job accepts a workspace file as its final source or returns only a low-level parser error. **Green:** Restrict the exposed schema and execution guard to the appropriate final source. Return a corrective tool error before publication. Keep workspace files available for glossaries and Typst. TXT and Markdown still finalize a validated workspace file with original encoding and BOM.

### P1. Prevent source loss — T12–T17, T49–T55

**Native document** · `N/ai_document/{mod,source}.rs`.

Red and green: `mise run test-native -- --test ai_document`

- [x] **R10 — Read the remainder of a long line.** **Red:** Put a multibyte character across the 64 KiB boundary, a unique suffix on that line and another line after it. Following the returned continuation skips the suffix. **Green:** Add a zero-based UTF-8 byte offset within the current decoded line to the request and continuation. Keep `nextLine` on that line until it is exhausted. Reject invalid character boundaries. Preserve the byte cap and distinguish fragments in stable IDs. Reconstruct the original text exactly once without gaps or duplicates.

**Agent job** · `A/ai-tools.ts`.

Red and green: `mise run test -- tests/features/document-translation/agent/ai-job.test.ts`

- [x] **R11 — Expose the continuation.** **Red:** The provider receives a truncated slice but cannot request its remainder through `doc_extract`. **Green:** Carry the native cursor through the tool schema, validation, result and next request. Verify that the unique suffix reaches the provider, including when the oversized line is the last line.

**Native document** · `N/ai_document/overlay.rs`, `mapped-text.pdf`.

Red and green: `mise run test-native -- --test ai_document -- --include-ignored`

Before R12, stage the pinned, verified library as described in the [acceptance record](../reports/2026-12-19-ai-pdf-translation-acceptance.md). Set `LANGNEXT_PDFIUM_TEST_LIBRARY_DIR` to its absolute directory. Do not fetch it from tests. Missing prerequisites block this group.

- [x] **R12 — Decode mapped text.** **Red:** A two-page fixture with a subset font and a known `ToUnicode` mapping returns incorrect CJK text in the sample or extracted page. **Green:** Use PDFium text extraction on the existing serial worker for inspection and extraction. Do not decode arbitrary PDF string operands as UTF-8. Preserve page identity, bounded results and the existing image references.
- [x] **R13 — Locate real glyphs.** **Red:** In the same fixture, proportional text under a transform has a box that covers an adjacent reference mark or misses glyphs. **Green:** Derive geometry from mapped glyph bounds, convert once to the public page coordinate system and use it consistently for crops and overlays. Compare with independently marked regions and a rendered crop, not the old character-count estimate.

### P1. Match the prototype's decisions and feedback — T63–T74

**Session** · `D/session.ts`.

Red and green: `mise run test -- tests/features/document-translation/session.test.ts`

- [x] **R14 — Cancel before model dispatch.** **Red:** Hold language detection open, cancel, then release the detector. A late completion can start the model. **Green:** Invalidate the operation token immediately, abort detection, cancel an active job and clear progress. Return to `selected` with the same file. Ignore late readiness, model resolution, progress and output. Retain the existing Start guards even when called without a page.

**Page** · `D/page.tsx`, `D/session.ts`, `locales/en.yml`, `locales/zh-CN.yml`.

Red and green: `mise run test -- tests/features/document-translation/page.test.tsx`

- [x] **R15 — Warn before Start.** **Red:** Select a text-only AI preset. The warning only appears after pressing Start. **Green:** Replace the conflicting click-first assertion at `page.test.tsx:1151`. Show the inline warning immediately, including in the empty state. Disable Start and wire “前往预设” to the existing presets action. Read effective capability without fetching credentials. Switching to a compatible model removes only this restriction. See prototype lines 1497–1506 and 1689–1695.
- [x] **R16 — Explain a route mismatch.** **Red:** Select an XLSX under AI and switch to Local. The option is disabled rather than showing the conflict. **Green:** Allow the AI/Local switch when idle, retain the file, name the supported formats and block Start. Switching back clears the warning. Never submit the file implicitly. Preserve DeepL eligibility. See lines 1794–1810 and 2136–2144.
- [x] **R17 — Preview the filename.** **Red:** The ready footer does not show `Budget_2026.zh.xlsx` after automatic target resolution. **Green:** Reuse `suggestedDocumentName` with the resolved target. Show the suggestion alongside Save As, retain it after a cancelled save and replace it with the actual saved path after success. See lines 1825–1834.
- [x] **R18 — Show format-specific progress.** **Red:** PDF layout review and workbook formula checking show the same generic status. **Green:** Localize the reported stage and unit for PDF, XLSX and other documents. Display only work supported by the actual event; do not infer a completed review or invent percentages. Use indeterminate progress until counts are available. See lines 1626–1645 and 1772–1780.
- [x] **R19 — Offer cancellation only when it works.** **Red:** The translation Cancel action is visible while Save As is open, or cancelling during preparation still allows a request. **Green:** Expose Cancel only for cancellable AI phases. Connect it to R14. Restore the selected state and show cancellation feedback without offering Save. Keep download cancellation separate. See lines 2218–2224.

Use `t()` for every visible string and accessibility label. Keep the original PDFium missing, downloading, error and ready states. Verify that switching to a workbook removes the PDF-specific restriction even if the runtime is missing.

### P2. Clean obsolete runtime revisions — T45

**Runtime** · `N/{lib,pdfium_runtime}.rs`, `src/platform/pdfium-native.ts` only if it owns the startup call.

Red and green: `mise run test-native -- --test pdfium_runtime`

- [x] **R20 — Exercise startup, not the cleanup helper.** **Red:** Seed an isolated runtime root with an obsolete revision, the verified current revision and staging. Enter the real native initialization path. The obsolete directory survives. **Green:** Call the existing cleanup operation once before the first load. Keep the verified revision and staging intact. Never replace a loaded DLL, delete unrelated application files or initiate a network request. Test the entry used by production, not a direct call to `installer::cleanup_obsolete`.

## Final validation

- Run `mise run verify-fast` and `mise run test` after integration. For dependency or packaging changes, run `mise run verify` instead of duplicating its constituent checks. Record skipped PDF cases separately. Run `mise run test-desktop` where supported.
- Run `mise run dev` on Windows and macOS. Compare the prototype and app in light and dark appearance at normal and minimum window sizes. Check toolbar alignment, warning placement, focus, keyboard selection, button states, progress, saved path and history. Capture evidence for empty, blocked, downloading, processing, cancelled, ready and saved states. Do not count a headless assertion as visual verification.
- With an approved vision preset and non-sensitive fixtures, repeat the original six-format acceptance matrix. Use the actual picker, Save As and system viewer. Check PDF overlay, rebuild and mixed pages separately. Confirm the model selects valid tools without a scripted response. Do not make paid requests without approval.
- Repeat T75–T76 for XLSX. Verify real OCR only with the existing model available. Check PDFium loading and macOS signatures on the pinned targets. Compare equivalent Windows and macOS packages against `c8016e97` using `mise run package -- --target windows` and `mise run package -- --target macos` on their respective hosts. Report the compressed delta against the original 3.5–6 MB budget.
- Update the acceptance record by repair ID and original task ID. Distinguish automated, desktop and live-model evidence. Mark missing evidence **blocked**. Do not claim full acceptance from the prior 110 passing tests.

## Failure behavior, privacy and rollout

No failed, cancelled or unvalidated job may publish a file or history entry. A failed save retains validated bytes. An uncertain send blocks replay. A changed identity cannot access another task's content. Use app-private storage outside history and portable settings. Keep credentials and host paths out of prompts, tool errors and logs. Keep HTTP on `createHttpFetch` and retain private payload handling.

Fix both P0 groups before live-model acceptance. P1 correctness and prototype checks block sign-off. Record unverified platform checks explicitly. The test-runner concurrency change and general module restructuring remain separate review items.

**Open decisions:** Confirm the proposed restart interaction and test boundaries before implementation. Obtain approval for the live test provider, documents and any charges before live acceptance.
