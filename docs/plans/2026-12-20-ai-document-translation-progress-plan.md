# Implementation Plan

**Goal:** Show four readable steps for every document translated on the AI route, explain automatic repairs, and keep technical details out of the default view.

**Inputs:** Approved local prototype `docs/drafts/prototypes/translation-progress.html`, the confirmed scope of all AI formats in `src/features/document-translation/route.ts`, [repository rules](../../AGENTS.md), and the document translation code at `00921d8e`. PDF is the example, not the feature boundary. The prototype stays outside Git. The behavior below is sufficient to implement the feature without that file.

**Assumptions:**

- Apply one card to PDF, DOCX, XLSX, PPTX, Markdown, and TXT on the AI route. Keep Local, DeepL, format support, preflight, PDFium setup, and history unchanged.
- The host supplies the four steps. Use `report_progress` instead of adding a general Todo tool or a mandatory planning round. The model can omit reports. Do not simulate progress.
- Details show recent tool events and safe JSON fields, not an unfiltered transcript. The prototype's scenario picker, timers, sample data, and replay buttons are not product controls. Keep the all-steps toggle in the card.

**Architecture:** The job sends validated stage reports and execution facts to the session. The session owns one shared document progress snapshot per active run, separate from the bounded activity list. Format-specific tools supply facts, not UI state. The page renders this snapshot and sends user actions to the session; only the job result can complete translation.

**Tech Stack:** TypeScript, NSH TSX, `nsh/i18n`, existing AI document tools and durable job storage, NSH tests, and mise. No new dependencies.

---

## File Map

`D/` = `src/features/document-translation/`. `T/` = `tests/features/document-translation/`. All other paths start at the repository root.

| Action | File | Responsibility |
| --- | --- | --- |
| Modify | `D/agent/ai-job.ts` | Shared prompt, job callbacks, tool result classification, safe details |
| Modify | `D/agent/ai-tools.ts` | Emit execution facts where document operations actually run |
| Modify | `D/platform.ts` | Forward the document event callback to the job |
| Create | `D/ai-document-progress.ts` | Stage order, transition rules, repair state, terminal snapshot |
| Modify | `D/session.ts` | Own the snapshot, guard callbacks, cancel, retry, and deliver results |
| Create | `D/ai-document-progress-card.tsx` | Render the step header, segments, rows, and disclosures |
| Modify | `D/page.tsx` | Select the AI card, badge, notices, and footer actions |
| Modify | `locales/en.yml`, `locales/zh-CN.yml` | Matching `documentTranslation` text and accessibility keys |
| Test | `T/agent/ai-job.test.ts` | Model requests, tools for all six formats, activity, and repair events |
| Test | `T/session.test.ts` | Visible state, job identity, retry, cancellation, and delivery |
| Modify | `T/__tests__/ai-stage-app.tsx` | Drive the existing test page through job callbacks and settlement |
| Test | `T/page.test.tsx` | User-visible states, disclosure, controls, and localization |

## Seams

- **Job:** `createAiDocumentAgentJob(...).start()` and `.resume()` — observe provider requests, callbacks, and final bytes. This does not test layout.
- **Session:** `createDocumentSession(...).view()`, `start()`, `cancelAi()`, `checkAgain()`, and `save()` — observe state and which job runs, not private reducer fields.
- **Page:** `DocumentTranslationPage` through the existing NSH test app — observe visible text, accessible controls, and actions. Use the real job tests for compiler behavior.

Confirm these seams before writing tests. Follow `/tdd`: run one failing case, implement only that behavior, then repeat for the next case. For each task below, run its validation command before and after the change. Confirm the named case ran. A setup or compilation error is not the expected red result. Commit only each completed task's files locally.

## Shared workflow

Use the same ordered IDs from `AiProgressStage` for all AI jobs: `inspect` → `translate` → `compose` → `verify`. The host creates the list before the first tool runs. The agent reports work, not display text. Save As remains a separate action. Use one transition function and one card. Only labels, relevant units, and evidence for each step vary.

| Input | Inspect | Translate | Compose | Verify | Preferred unit |
| --- | --- | --- | --- | --- | --- |
| PDF | Inspect layout | Translate text and tables | Prepare page layout | Validate PDF | Page |
| DOCX | Inspect document structure | Translate paragraphs and tables | Apply document edits | Validate document | Section |
| XLSX | Inspect worksheets | Translate cells and headers | Apply workbook edits | Validate workbook | Sheet |
| PPTX | Inspect slides | Translate slide content | Fit text and apply edits | Validate presentation | Slide |
| Markdown | Inspect Markdown structure | Translate sections | Write Markdown | Validate Markdown | Section |
| TXT | Inspect text | Translate text | Write translated text | Validate text | Section |

Use `documentExtension` and `AI_DOCUMENT_EXTENSIONS` from `D/route.ts` to select labels. The file extension is `md`; the job format is `markdown`. Only show real compatible counts. Hide absent or mismatched units; never relabel a sheet as a page. Reuse common text and controls.

**Implementation handoff:** The working tree at planning time contains unfinished PDF-specific work in `D/agent/ai-job.ts`, `D/agent/ai-tools.ts`, and `D/pdf-progress.ts`. Recheck its status and coordinate edits before implementation. Reuse applicable execution facts and transitions in the shared contract below. Do not maintain a second PDF controller or overwrite unrelated changes. The file map describes the target relative to the committed baseline.

## Tasks

### Task 1: Ask for real stage reports

**Seam:** Job. **Files:** `D/agent/ai-job.ts`, `T/agent/ai-job.test.ts`.

- [ ] **Red:** Start with the TXT provider-request test, then cover Office and PDF requests. Each request must tell the agent when to use `report_progress`, how to report actual units, and how to handle corrections. The original prompt only describes document operations.
- [ ] **Green:** In the shared part of `promptFor`, ask for a report on entry to `inspect`, `translate`, `compose`, and `verify` when applicable. Use actual counts, or `0/1` without a unit for a single unmeasured stage. Use the units above. Never invent totals. Keep corrections in the affected stage. Preserve each format’s tool and delivery restrictions. On resume, report the current stage without repeating work. Do not require a report before a tool can run.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — missing reporting instructions → instructions present and workflows for all six formats without reports still succeed.

### Task 2: Distinguish an operation failure from a job failure

**Seam:** Job. **Files:** `D/agent/ai-job.ts`, `D/agent/ai-tools.ts`, `T/agent/ai-job.test.ts`.

- [ ] **Red:** Use the existing `officeJob` test with `Q3_Report.pdf`, a broken `main.typ`, an edit, and a good compile. Capture `onActivity`. The first compile currently looks successful because it returns JSON with `ok: false` and no `isError`.
- [ ] **Green:** For all document tool results, read the complete structured text before the current 220-character preview limit. Treat `isError === true` or a top-level boolean `ok: false` as a failed operation. Do not search arbitrary text for error words. Unparseable text alone proves neither a repair nor a successful draft. Keep the original result for the model.
- [ ] **Next red → green:** Extend the TXT invalid-output correction test. Add one optional `onDocumentEvent` callback to `AiDocumentJobPorts` and `AiDocumentToolState`. Emit typed start, rejection, and success events. Use operation IDs `validate-output` for the export check in `doc_finalize`, `apply-edits` for Office, and `compile`, `overlay`, or `assemble` for PDF. Emit start immediately before execution after argument and cancellation checks. A native rejection is distinct from a storage failure. Report a new draft only after storage succeeds. Do not count proposed tool calls as attempts.
- [ ] **Next red → green:** Extend the existing Markdown edit, DOCX batch, XLSX layout, PPTX fit, and PDF repair tests one at a time. Emit a content-free write event after a successful workspace write or edit. For text, identify candidate outputs by the expected extension. After a failed validation match the rejected path inside the job. For PDF, identify Typst source edits. Do not send paths or content to the view. Reads, failed writes, glossary updates, and successive normal draft batches are not retries. Preserve draft versus workspace-file delivery rules.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — false success or missing execution facts → ordered operation outcomes and valid same-format results for all six formats.

### Task 3: Track progress independently of the log

**Seam:** Session. **Files:** `D/ai-document-progress.ts`, `D/session.ts`, `D/page.tsx`, `D/platform.ts`, `T/session.test.ts`.

- [ ] **Red:** Hold an XLSX job open. Before its first report, expect step 1 of 4. Send `compose`, sheet 6 of 8, then `verify`, unit null, 1 of 1. Expect step 3 with two steps complete, then step 4 with three complete and no unit count. Neither report makes Save available.
- [ ] **Green:** Add nullable `aiDocumentProgress` to `DocumentSessionView`. Initialize it immediately before creating any AI job, after preflight. Forward `onDocumentEvent` through `AiDocumentJobRequest` and the platform. Reduce reports and execution facts into a new snapshot. Store stage, optional current unit counts, repair status and attempt count, and run outcome. Use stable stage IDs, not translated text. Replace the parallel `aiProgress` view field and migrate its current session and page consumers together. Use the session's current-run guard on every callback.
- [ ] **Next red → green:** Omit reports for each format. A text output write, Office edit, or PDF layout operation indicates compose. Output validation starts verify for any format. Inspection, extraction, ordinary workspace access, and input rendering do not establish later stages. Ignore older reports unless execution establishes a correction. Clear stale counts on a stage change. A cached completed result can finish without reports. Never reconstruct progress from the last 50 activities.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — missing or incorrect stage snapshot → correct stages and counts with or without reports.

### Task 4: Show repair only when work occurs

**Seam:** Session. **Files:** `D/ai-document-progress.ts`, `D/session.ts`, `T/session.test.ts`.

- [ ] **Red:** Start with a TXT output that fails validation, is edited, then passes validation. Observe the session after each event. Repeat with a rejected Office edit and a failed Typst compile. Include two failed recompiles before a successful third retry and more than 50 unrelated activities.
- [ ] **Green:** Track the failed operation and its stage. A rejection means an issue was detected. Show correction only on evidence of an edit to the affected output. Increment the retry count only at the next real start of the rejected operation. Keep output validation retries in verify and draft retries in compose. Do not add rows or advance on premature reports. Success clears the warning and records recovery. Normal writes or multiple successful drafts are not retries.
- [ ] **Next red → green:** A real layout or Office edit rejection after a preview can reopen compose. An alternative successful PDF route clears a pending layout issue without claiming a Typst fix. A replacement draft after failed validation still needs successful validation. Never let one operation's failure inflate another operation's retry count.
- [ ] **Next red → green:** End the job without a valid result. Only then mark the active step failed. A model, storage, or configuration failure must retain its own explanation. Do not claim an automatic correction failed if no retry occurred. Do not add a retry loop, delay, or provider request.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — incorrect retry number or early terminal state → exact attempt count, honest recovery, and one terminal outcome.

### Task 5: Preserve the result and protect user actions

**Seam:** Session. **Files:** `D/session.ts`, `D/ai-document-progress.ts`, `T/session.test.ts`.

- [ ] **Red:** Cancel during repair. Deliver late progress, an activity, and successful bytes. Expect a stopped snapshot, no ready bytes, and no changes to a subsequent run. The current cancel path clears all activity and returns to selection.
- [ ] **Green:** Keep the existing session phases. Freeze the AI snapshot on cancel, failure, or success; retain it for the same file through `ready`, `saving`, and `saved`. Stop accepting events from settled or superseded attempts. Clear it on discard, replacement, changed task inputs, or fresh start. Cancel must still invalidate the token and stop the live control. Restart uses `start()` and the existing durable task identity.
- [ ] **Next red → green:** For an unresolved composition or validation rejection followed by `empty-response` or `invalid-output`, offer a retry for that step only if the original control supports `resume`. Add a `ai-step` retry value and handle it in `checkAgain()`. Retain the control with the same identity checks as pending confirmation. On explicit retry, resume once without `confirmUnknown`, restore the affected stage, reset automatic attempts, and mark success as a user-requested recovery. An uncertain request must still surface `needs-confirmation` and the charge warning. Only explicit confirmation can pass `confirmUnknown: true`. Reject changed inputs and double clicks. Keep the active resumed control cancellable. Without a usable control, offer ordinary Start, not a promised stage resume.
- [ ] **Next red → green:** On a successful job result, mark all four steps complete. Confirm a failed or cancelled Save As leaves the document ready. Only a successful `save()` records history and a saved path. Never show “saved” from a tool call or progress report.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — lost outcome or unavailable retry → stopped state, guarded resume, and save without retranslation.

### Task 6: Provide useful, bounded diagnostics

**Seam:** Job, then Session in a separate cycle. **Files:** `D/agent/ai-job.ts`, `D/session.ts`, `T/agent/ai-job.test.ts`, `T/session.test.ts`.

- [ ] **Red:** Capture a PDF result with long diagnostics and a TXT workspace read containing unique source text. Expect valid diagnostic JSON with useful location fields, but no source text. The current preview can cut JSON midway and expose file content.
- [ ] **Green:** For all AI document details, select safe fields before serialization: known tool name, outcome, stage and counts, page count, and the first compiler diagnostic's severity, line, and column. Include omission counts when applicable. Use existing event IDs and order. Omit arbitrary tool arguments, free-form messages, and unknown payloads; keep a tool outcome even without JSON. Update the existing TXT activity test to preserve tool order and outcomes without exposing assistant text.
- [ ] **Next red → green:** In the session, retain the most recent 50 safe activities for the current AI run through settlement. Count omitted entries and expose that count. Clear details on a new task. For manual resume, distinguish the new attempt from the earlier one. Keep step state independent of eviction.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — clipped or sensitive preview → safe parseable JSON. Then `mise run test -- tests/features/document-translation/session.test.ts` — discarded or silently shortened history → bounded details with an accurate omission count.

### Task 7: Render the approved step card

**Seam:** Page. **Files:** `D/ai-document-progress-card.tsx`, `D/page.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `T/__tests__/ai-stage-app.tsx`, `T/page.test.tsx`.

- [ ] **Red:** Update the existing PDF and workbook test to expect the same card on both inputs. Start with a generic processing badge, step 1 of 4, and Cancel. Send compose with page 6/8 for PDF and sheet 4/4 for XLSX. Expect step 3 of 4, two complete steps, and the correct unit. Change the TXT progress test in `T/page.test.tsx` to report sections; test an incompatible sheet count separately.
- [ ] **Green:** Replace the AI progress and activity block when a snapshot exists. Show a single stage heading, completed-step count, and four segments. Replace the PDF/XLSX/other label selection with the shared table above. Reuse `documentTranslation.aiStages` and `aiUnits`. For steps 1–2 show rows 1–3; for steps 3–4 and completion show rows 2–4. Toggle all four independently of details. Remove the duplicate busy button and fixed-height activity scroll for this branch. Keep page scrolling and natural row height.
- [ ] **Next red → green:** Add host events to the existing stage fixture for execution facts, activity, and settlement. Test detection, correction, retry number, recovery, and final rejection. Show an inline explanation under the affected step. Cover DOCX, PPTX, Markdown, and TXT alongside PDF and XLSX. Never show PDF layout or compiler messages on other formats. Use neutral wording unless a specific cause is known. Show localized status text with MDI icons for pending, active, complete, retry, failed, stopped, and not run. Use existing theme tokens, Tailwind utilities, and wrapping controls. Add matching `t()` keys for both locales, including disclosure actions and accessible status labels.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx` — raw log or duplicate busy state → compact and full step views, correct annotations, correct format-specific units.

### Task 8: Connect disclosures and terminal actions

**Seam:** Page. **Files:** `D/ai-document-progress-card.tsx`, `D/page.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `T/__tests__/ai-stage-app.tsx`, `T/page.test.tsx`.

- [ ] **Red:** Replace the TXT tests that expect a visible log and provider detail. Send a failed validation and a final failure, then cover a PDF compile error. No tool name, JSON, or provider diagnostic may appear by default. Expand details, toggle all steps, collapse details, and start another run. Check each view.
- [ ] **Green:** Put a details toggle at the top right of the process panel. Show ordered, wrapping, selectable diagnostic text and the omission count only while expanded. Hide the separate AI failure-detail line. Show the failure code in details, not free-form provider text. Keep one actionable localized failure explanation, including the charge warning when required. Reset both disclosures for a new run. Do not expose unsanitized content through accessibility labels.
- [ ] **Next red → green:** Exercise Cancel → Restart, rejected output → Retry validation, failed layout → Retry layout, rejected Office edit → Retry edits, uncertain retry → confirm or decline, and ready → Save As → saved. Wire the existing session actions. Show Cancel during processing, not during Save As. Keep the existing result and folder actions after saving. Show no active spinner after failure or cancellation. Verify English and Simplified Chinese in compact and regular windows, including dark mode and reduced motion. Verify Local and DeepL keep their existing controls.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx` — exposed details or wrong actions → independent disclosures, localized states, and correct controls.

## Final Validation

- Run `mise run verify-fast`, then `mise run test`. Expect formatting, lint, type checks, and all tests to pass, including durable recovery, confirmation, PDFium, non-PDF routes, and save/history tests. Confirm all six same-format delivery tests ran. Include TXT validation correction, Markdown structure, Office edits, and the real broken-to-corrected Typst case.
- Compare NSH test renders with the local prototype for layout and the table above for format-specific labels at normal and narrow widths. Check long filenames, wrapped retry notes, the last row, and keyboard access to both disclosures and the footer. No clipping, nested step scroll, or repeated processing label. Do not submit a paid model request for visual verification.

## Failure Behavior

Preflight errors stay outside the step card. Missing reports do not block translation. A tool error is not a job failure. An uncertain request pauses for a decision; it is not an automatic repair. A save error does not invalidate generated bytes.

## Privacy and Security

Treat document and model output as untrusted data. Never render hidden reasoning, credentials, file bodies, translated content, binary data, or full provider payloads in details. Do not persist a second transcript or send diagnostic payloads to application logs. Keep existing durable recovery data intact.

## Rollout Notes

No schema, provider, native, or packaging changes. Do not add the ignored prototype or test artifacts to Git. No migration or release is required.

## Risks and Mitigations

- A committed assistant turn can request several tools before any run. Count real executions, not requested calls.
- Translation and output edits can overlap. The four segments indicate workflow stages, not elapsed time or exact work percentages. Keep format-specific operations out of the shared card.
- A resumed agent can choose another valid workflow. Reuse its workspace and reflect observed work; never promise that earlier operations cannot repeat.

**Open Questions:** None. Confirm the three test seams before implementation.
