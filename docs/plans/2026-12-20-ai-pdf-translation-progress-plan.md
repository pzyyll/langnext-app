# Implementation Plan

**Goal:** Show four readable steps for AI PDF translation, explain automatic repairs, and keep technical details out of the default view.

**Inputs:** Approved local prototype `docs/drafts/prototypes/translation-progress.html`, the user’s four progress requirements, [repository rules](../../AGENTS.md), and the document translation code at `00921d8e`. The prototype stays outside Git. The behavior below is sufficient to implement the feature without that file.

**Assumptions:**

- Apply the new card only to PDF files on the AI route. Keep preflight, PDFium setup, other formats, Local, DeepL, and history unchanged.
- The host supplies the four steps. Use `report_progress` instead of adding a general Todo tool or a mandatory planning round. The model can omit reports. Do not simulate progress.
- Details show recent tool events and safe JSON fields, not an unfiltered transcript. The prototype's scenario picker, timers, sample data, and replay buttons are not product controls. Keep the all-steps toggle in the card.

**Architecture:** The job sends validated stage reports and execution facts to the session. The session owns one PDF progress snapshot per active run, separate from the bounded activity list. The page renders this snapshot and sends user actions to the session; only the job result can complete translation.

**Tech Stack:** TypeScript, NSH TSX, `nsh/i18n`, existing AI document tools and durable job storage, NSH tests, and mise. No new dependencies.

---

## File Map

`D/` = `src/features/document-translation/`. `T/` = `tests/features/document-translation/`. All other paths start at the repository root.

| Action | File | Responsibility |
| --- | --- | --- |
| Modify | `D/agent/ai-job.ts` | PDF prompt, job callbacks, tool result classification, safe details |
| Modify | `D/agent/ai-tools.ts` | Emit execution facts where PDF operations actually run |
| Modify | `D/platform.ts` | Forward the PDF callback to the job |
| Create | `D/pdf-progress.ts` | Stage order, transition rules, repair state, terminal snapshot |
| Modify | `D/session.ts` | Own the snapshot, guard callbacks, cancel, retry, and deliver results |
| Create | `D/pdf-progress-card.tsx` | Render the step header, segments, rows, and disclosures |
| Modify | `D/page.tsx` | Select the PDF card, badge, notices, and footer actions |
| Modify | `locales/en.yml`, `locales/zh-CN.yml` | Matching `documentTranslation` text and accessibility keys |
| Test | `T/agent/ai-job.test.ts` | Model requests, real PDF tools, activity, and repair events |
| Test | `T/session.test.ts` | Visible state, job identity, retry, cancellation, and delivery |
| Modify | `T/__tests__/ai-stage-app.tsx` | Drive the existing test page through job callbacks and settlement |
| Test | `T/page.test.tsx` | User-visible states, disclosure, controls, and localization |

## Seams

- **Job:** `createAiDocumentAgentJob(...).start()` and `.resume()` — observe provider requests, callbacks, and final bytes. This does not test layout.
- **Session:** `createDocumentSession(...).view()`, `start()`, `cancelAi()`, `checkAgain()`, and `save()` — observe state and which job runs, not private reducer fields.
- **Page:** `DocumentTranslationPage` through the existing NSH test app — observe visible text, accessible controls, and actions. Use the real job tests for compiler behavior.

Confirm these seams before writing tests. Follow `/tdd`: run one failing case, implement only that behavior, then repeat for the next case. For each task below, run its validation command before and after the change. Confirm the named case ran. A setup or compilation error is not the expected red result. Commit only each completed task's files locally.

## Tasks

### Task 1: Ask for real stage reports

**Seam:** Job. **Files:** `D/agent/ai-job.ts`, `T/agent/ai-job.test.ts`.

- [ ] **Red:** Extend the PDF provider-request test. The request must tell the agent when to use `report_progress`, how to report actual units, and how to handle corrections. The current PDF prompt only describes document operations.
- [ ] **Green:** In the PDF branch of `promptFor`, ask for a report on entry to `inspect`, `translate`, `compose`, and `verify` when applicable. Use actual counts, or `0/1` without a unit for a single unmeasured stage. Do not invent page totals. Keep corrections within compose. On resume, report the current stage without repeating work. Do not require a report before a tool can run.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — missing reporting instructions → instructions present and existing PDF workflows without reports still succeed.

### Task 2: Distinguish a failed compile from a failed job

**Seam:** Job. **Files:** `D/agent/ai-job.ts`, `D/agent/ai-tools.ts`, `T/agent/ai-job.test.ts`.

- [ ] **Red:** Use the existing `officeJob` test with `Q3_Report.pdf`, a broken `main.typ`, an edit, and a good compile. Capture `onActivity`. The first compile currently looks successful because it returns JSON with `ok: false` and no `isError`.
- [ ] **Green:** For PDF tool results, read the complete structured text before the current 220-character preview limit. Treat `isError === true` or a top-level boolean `ok: false` as a failed operation. Do not search arbitrary text for error words. Unparseable text alone proves neither a repair nor a successful draft. Keep the original result for the model.
- [ ] **Next red → green:** In the same job test, observe actual execution order, not the list of proposed calls in one assistant turn. Add an optional `onPdfEvent` port to `AiDocumentJobPorts` and `AiDocumentToolState`. Emit typed facts for compile start, compile rejection, successful Typst source write/edit, successful draft creation (Typst, overlay, assembly), and finalization start. Emit compile start after argument and cancellation checks, immediately before the native call. Emit rejection on a negative native result and draft creation only after storage succeeds. Reads and failed writes are not edits. Include no source content. Keep committed calls for diagnostics, not retry counting.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — false success or missing execution facts → rejected compile, edit, new attempt, stored draft, and valid final PDF in order.

### Task 3: Track progress independently of the log

**Seam:** Session. **Files:** `D/pdf-progress.ts`, `D/session.ts`, `D/platform.ts`, `T/session.test.ts`.

- [ ] **Red:** Hold a PDF job open. Before its first report, expect step 1 of 4. Send `compose`, page 6 of 8, then `verify`, unit null, 1 of 1. Expect step 3 with two steps complete, then step 4 with three complete and no page count. Neither report makes Save available.
- [ ] **Green:** Add nullable `pdfProgress` to `DocumentSessionView`. Initialize it immediately before creating the PDF job, after preflight. Forward `onPdfEvent` through `AiDocumentJobRequest` and the platform. Reduce reports and execution facts into a new snapshot. Store stage, optional current unit counts, repair status and attempt count, and run outcome. Use stable stage IDs, not translated text. Use the session's current-run guard on every callback.
- [ ] **Next red → green:** Omit reports. Compile start or a stored PDF draft advances to compose; finalization start advances to verify. Source inspection, extraction, ordinary workspace access, and input rendering do not establish later stages. Ignore older stage reports and clear stale counts on a stage change. A successful job, including a reopened completed result, can finish without intermediate reports. Never derive progress by replaying the last 50 activities.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — missing or incorrect stage snapshot → correct stages and counts with or without reports.

### Task 4: Show repair only when work occurs

**Seam:** Session. **Files:** `D/pdf-progress.ts`, `D/session.ts`, `T/session.test.ts`.

- [ ] **Red:** Send compile rejection, a source edit, two failed recompile attempts, and a successful third retry. Verify each intermediate view and keep the job running. Include more than 50 unrelated activities between attempts.
- [ ] **Green:** Keep one compose row. A rejected compile means a layout issue was detected, not that a retry started. A successful `.typ` write or edit after rejection means correction is in progress. Increment the retry number only at the next actual compile start. Keep the count across repeated rejections. Do not advance on a premature verify report while the issue is unresolved. A stored Typst draft clears the warning and records automatic recovery. A different successful layout route clears the issue without claiming a Typst fix. A later failed compile reopens compose even after a preview. Do not count normal successive drafts as retries.
- [ ] **Next red → green:** End the job without a valid result. Only then mark the active step failed. A model, storage, or configuration failure must retain its own explanation. Do not claim an automatic correction failed if no retry occurred. Do not add a retry loop, delay, or provider request.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — incorrect retry number or early terminal state → exact attempt count, honest recovery, and one terminal outcome.

### Task 5: Preserve the result and protect user actions

**Seam:** Session. **Files:** `D/session.ts`, `D/pdf-progress.ts`, `T/session.test.ts`.

- [ ] **Red:** Cancel during repair. Deliver late progress, an activity, and successful bytes. Expect a stopped snapshot, no ready bytes, and no changes to a subsequent run. The current cancel path clears all activity and returns to selection.
- [ ] **Green:** Keep the existing session phases. Freeze the PDF snapshot on cancel, failure, or success; retain it for the same file through `ready`, `saving`, and `saved`. Stop accepting events from settled or superseded attempts. Clear it on discard, replacement, changed task inputs, or fresh start. Cancel must still invalidate the token and stop the live control. Restart uses `start()` and the existing durable task identity.
- [ ] **Next red → green:** For an unresolved layout rejection followed by `empty-response` or `invalid-output`, offer layout retry only if the original control supports `resume`. Add a `layout` retry value and handle it in `checkAgain()`. Retain the control with the same identity checks as pending confirmation. On explicit retry, resume once without `confirmUnknown`, restore compose, reset automatic attempts, and mark a successful new draft as manually regenerated. An uncertain request must still surface `needs-confirmation` and the charge warning. Only explicit confirmation can pass `confirmUnknown: true`. Reject changed inputs and double clicks. Keep the active resumed control cancellable. Without a usable control, offer ordinary Start, not a promised stage resume.
- [ ] **Next red → green:** On a successful job result, mark all four steps complete. Confirm a failed or cancelled Save As leaves the PDF ready. Only a successful `save()` records history and a saved path. Never show “saved” from a tool call or progress report.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — lost outcome or unavailable retry → stopped state, guarded resume, and save without retranslation.

### Task 6: Provide useful, bounded diagnostics

**Seam:** Job, then Session in a separate cycle. **Files:** `D/agent/ai-job.ts`, `D/session.ts`, `T/agent/ai-job.test.ts`, `T/session.test.ts`.

- [ ] **Red:** Capture a PDF result with long diagnostics and a workspace read containing unique source text. Expect valid diagnostic JSON with useful location fields, but no source text. The current preview can cut JSON midway and expose file content.
- [ ] **Green:** For PDF details, select safe fields before serialization: known tool name, outcome, stage and counts, page count, and the first compiler diagnostic's severity, line, and column. Include omission counts when applicable. Use existing event IDs and order. Omit arbitrary tool arguments, free-form messages, and unknown payloads; keep a tool outcome even without JSON. Keep non-PDF behavior unchanged.
- [ ] **Next red → green:** In the session, retain the most recent 50 safe activities for the current PDF run through settlement. Count omitted entries and expose that count. Clear details on a new task. For manual resume, distinguish the new attempt from the earlier one. Keep step state independent of eviction.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — clipped or sensitive preview → safe parseable JSON. Then `mise run test -- tests/features/document-translation/session.test.ts` — discarded or silently shortened history → bounded details with an accurate omission count.

### Task 7: Render the approved step card

**Seam:** Page. **Files:** `D/pdf-progress-card.tsx`, `D/page.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `T/__tests__/ai-stage-app.tsx`, `T/page.test.tsx`.

- [ ] **Red:** Update only the PDF expectations in the existing PDF/workbook progress test. Start with a generic processing badge, step 1 of 4, and Cancel. Send compose page 6/8. Expect step 3 of 4, two completed steps, and a separate page count. Keep the workbook assertions.
- [ ] **Green:** Replace the PDF-only progress and activity block when a snapshot exists. Show a single stage heading, completed-step count, and four segments. Use the rows Inspect layout, Translate text and tables, Generate PDF preview, and Validate and generate PDF. For steps 1–2 show rows 1–3; for steps 3–4 and completion show rows 2–4. Toggle all four independently of details. Remove the duplicate busy button and fixed-height activity scroll for this branch. Keep page scrolling and natural row height.
- [ ] **Next red → green:** Add host events to the existing stage fixture for execution facts, activity, and settlement. Test detection, correction, retry number, recovery, and failed layout. Show an inline explanation under compose. Use neutral wording unless a specific cause is known. Show localized status text with MDI icons for pending, active, complete, retry, failed, stopped, and not run. Use existing theme tokens, Tailwind utilities, and wrapping controls. Add matching `t()` keys for both locales, including disclosure actions and accessible status labels.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx` — raw log or duplicate busy state → compact and full step views, correct annotations, unchanged workbook progress.

### Task 8: Connect disclosures and terminal actions

**Seam:** Page. **Files:** `D/pdf-progress-card.tsx`, `D/page.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `T/__tests__/ai-stage-app.tsx`, `T/page.test.tsx`.

- [ ] **Red:** Send a failed compile and a final failure. No tool name, JSON, or provider diagnostic may appear by default. Expand details, toggle all steps, collapse details, and start another run. Check each view.
- [ ] **Green:** Put a details toggle at the top right of the process panel. Show ordered, wrapping, selectable diagnostic text and the omission count only while expanded. Hide the separate PDF failure-detail line. Keep one actionable localized failure explanation, including the charge warning when required. Reset both disclosures for a new run. Do not expose unsanitized content through accessibility labels.
- [ ] **Next red → green:** Exercise Cancel → Restart, failed layout → Retry layout, uncertain retry → confirm or decline, and ready → Save As → saved. Wire the existing session actions. Show Cancel during processing, not during Save As. Keep the existing result and folder actions after saving. Show no active spinner after failure or cancellation. Verify English and Simplified Chinese in compact and regular windows, including dark mode and reduced motion. Keep the existing text-file activity and failure tests intact.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx` — exposed details or wrong actions → independent disclosures, localized states, and correct controls.

## Final Validation

- Run `mise run verify-fast`, then `mise run test`. Expect formatting, lint, type checks, and all tests to pass, including durable recovery, confirmation, PDFium, non-PDF routes, and save/history tests. Confirm the real broken-to-corrected Typst case ran.
- Compare NSH test renders with the local prototype at normal and narrow widths. Check long filenames, wrapped retry notes, the last row, and keyboard access to both disclosures and the footer. No clipping, nested step scroll, or repeated processing label. Do not submit a paid model request for visual verification.

## Failure Behavior

Preflight errors stay outside the step card. Missing reports do not block translation. A tool error is not a job failure. An uncertain request pauses for a decision; it is not an automatic repair. A save error does not invalidate generated bytes.

## Privacy and Security

Treat document and model output as untrusted data. Never render hidden reasoning, credentials, file bodies, translated content, binary data, or full provider payloads in details. Do not persist a second transcript or send diagnostic payloads to application logs. Keep existing durable recovery data intact.

## Rollout Notes

No schema, provider, native, or packaging changes. Do not add the ignored prototype or test artifacts to Git. No migration or release is required.

## Risks and Mitigations

- A committed assistant turn can request several tools before any run. Count real executions, not requested calls.
- PDF translation can mix overlays, Typst, and assembly. The four segments indicate workflow stages, not elapsed time, exact work percentages, or a requirement to compile Typst.
- A resumed agent can choose another valid workflow. Reuse its workspace and reflect observed work; never promise that earlier operations cannot repeat.

**Open Questions:** None. Confirm the three test seams before implementation.
