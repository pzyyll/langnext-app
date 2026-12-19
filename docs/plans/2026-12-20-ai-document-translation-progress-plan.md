# Implementation Plan

**Goal:** Require the AI document agent to create a document-specific Timeline before translation, then use the same tool to name steps, report progress, and update their status.

**Inputs:** The user confirmed one mandatory planning tool, titles and progress notes in the current interface language, permission to inspect the source and extract body text before planning, and all formats on the AI route. See the local prototype `docs/drafts/prototypes/translation-progress.html` and [repository rules](../../AGENTS.md). This revision supersedes the fixed-stage design at `d2d4be74`. The prototype is not in Git.

**Assumptions:**

- Apply one card to PDF, DOCX, XLSX, PPTX, Markdown, and TXT on the AI route. Keep Local, DeepL, format support, preflight, PDFium setup, and history unchanged.
- The agent chooses the number, order, IDs, and user-facing titles of steps after any necessary reading. No fixed stages, format templates, separate Todo list, or parallel `report_progress` tool. Planning is mandatory; user approval of the plan is not.
- Details show recent tool events and safe JSON fields, not an unfiltered transcript. The prototype's scenario picker, timers, sample data, and replay buttons are not product controls. Keep the all-steps toggle in the card.

**Architecture:** A task-scoped `timeline` tool validates and commits the plan and updates. Document tools check the committed state before work and report execution facts against the current step ID. The session presents that state, while the host owns cancellation, recovery evidence, validation, and delivery.

**Tech Stack:** TypeScript, NSH TSX, `nsh/i18n`, existing AI document tools and durable job storage, NSH tests, and mise. No new dependencies.

---

## File Map

`D/` = `src/features/document-translation/`. `T/` = `tests/features/document-translation/`. All other paths start at the repository root.

| Action | File | Responsibility |
| --- | --- | --- |
| Modify | `D/agent/ai-job.ts` | Prompt, tool state, recovery, callbacks, and safe activity |
| Modify | `D/agent/ai-tools.ts` | Replace the progress tool, enforce permissions, and report real operations |
| Create | `D/agent/timeline.ts` | Timeline contract, validation, transitions, and tool result |
| Modify | `D/agent/ai-store.ts` | Store a task-scoped Timeline checkpoint with the existing job |
| Modify | `D/platform.ts` | Forward the document event callback to the job |
| Create | `D/ai-document-progress.ts` | Project accepted Timeline steps, repair evidence, and terminal outcomes |
| Modify | `D/session.ts` | Own the snapshot, guard callbacks, cancel, retry, and deliver results |
| Create | `D/ai-document-progress-card.tsx` | Render the step header, segments, rows, and disclosures |
| Modify | `D/page.tsx` | Select the AI card, badge, notices, and footer actions |
| Modify | `locales/en.yml`, `locales/zh-CN.yml` | Matching `documentTranslation` text and accessibility keys |
| Test | `T/agent/ai-job.test.ts`, `T/agent/__tests__/ai-job-harness.ts` | Real tool sequences, explicit planning rounds, and format delivery |
| Test | `T/agent/ai-recovery.test.ts`, `T/agent/ai-platform.test.ts` | Restore, cancellation, uncertain requests, and production callback wiring |
| Test | `T/session.test.ts` | Visible state, job identity, retry, cancellation, and delivery |
| Modify | `T/__tests__/ai-stage-app.tsx` | Drive the existing test page through job callbacks and settlement |
| Test | `T/page.test.tsx` | User-visible states, disclosure, controls, and localization |

## Seams

- **Job:** `createAiDocumentAgentJob(...).start()` and `.resume()` — observe provider requests, callbacks, and final bytes. This does not test layout.
- **Recovery:** The same job reopened against its database, and `createPlatformDocumentSession` — verify the next request, restored view, and preserved workspace, not private SQL rows.
- **Session:** `createDocumentSession(...).view()`, `start()`, `cancelAi()`, `checkAgain()`, and `save()` — observe state and which job runs, not private reducer fields.
- **Page:** `DocumentTranslationPage` through the existing NSH test app — observe visible text, accessible controls, and actions. Use the real job tests for compiler behavior.

Confirm these seams before writing tests. Follow `/tdd`: run one failing case, implement only that behavior, then repeat for the next case. For each task below, run its validation command before and after the change. Confirm the named case ran. A setup or compilation error is not the expected red result. Commit only each completed task's files locally.

## Timeline contract

### Before translation

1. After normal preflight, the UI shows **Reading document** during source reads and **Planning translation** while waiting for a plan. These are host states, not invented step rows. Show no step count or percentage yet.
2. Allow `doc_inspect` and `doc_extract`, including body text, ranges, and continuation offsets. Also allow `pdf_render` of the original input and `ocr_region` of an original page where available. Reads remain available after planning. Keep existing source bounds, validation, and cancellation. Do not require any read before creation.
3. Before a step is active, allow only those read operations and `timeline`. In particular, reject workspace access, drafts, extraction that stores assets, image composition, edits, compilation, and `doc_finalize`. New tools default to blocked. A rejected call returns a corrective tool error and has no side effects.
4. Tell the agent to read only what it needs, then submit the plan and wait for acceptance before translating. Require a committed plan before the first translation tool round. Check authorization at execution, not when rendering activity. A write bundled with initial planning must not bypass the gate. If the agent never plans, never invent a default plan or publish an answer as a document.

The gate controls tool effects and delivery. An agent allowed to read source text could translate it internally. The host cannot detect or prevent private inference. Do not expose reasoning or stream assistant text into the card.

### One tool, two actions

Example calls for a short workbook, in order. Examples describe behavior, not a template to inject.

```json
{"uiLocale":"en","action":"create","steps":[{"id":"labels","title":"Translate worksheet labels"},{"id":"check","title":"Check formulas and produce the workbook"}]}
```

```json
{"uiLocale":"en","action":"update","stepId":"labels","status":"in_progress","note":"Checking repeated labels","progress":{"unit":"sheet","completed":2,"total":6}}
```

```json
{"uiLocale":"en","action":"update","stepId":"labels","status":"completed"}
```

```json
{"uiLocale":"en","action":"update","stepId":"check","status":"in_progress"}
```

- **Create:** Accept one nonempty ordered plan. All rows start pending. Use unique stable IDs and short plain-text titles. The final row must include output validation and delivery in its scope. A one-step plan can include both translation and validation. No format-specific minimum. A different workbook may require six entirely different steps.
- **Update:** Start only the first pending row when no row is active. Update the active row's optional note and counts or complete it. No skips, regressions, replacement plans, or two active rows. Completed rows are immutable. Between rows, show the next pending title as waiting and require its activation before further work. Do not force one update per low-level call.
- **Validation defaults:** Use 1–24 rows, IDs matching `^[a-z][a-z0-9_-]{0,31}$`, titles of 1–80 and notes of 1–120 Unicode characters after trimming. Reject control characters, multiline text, unknown fields, and invalid action combinations. Use the existing unit vocabulary (`page`, `sheet`, `slide`, `section`). Counts are optional integers with `0 <= completed <= total` and `total > 0`. Within a step use one unit and total, with nondecreasing counts. Omit counts if unknown. Clear notes and counts on step changes. Counts alone never complete a row.
- **Responses:** Return the accepted ordered IDs, statuses, current ID, and allowed next action. Reject invalid updates with a short correction and the unchanged current ID. Treat an exact replay of an accepted create or update as a no-op, never a reset. Serialize mutations per task. An update cannot advance a step while an operation is outstanding or an output error is unresolved.
- **Final row:** Permit `doc_finalize` only on the active last step with all earlier rows complete. Reject an agent claim that the last row is complete. The host completes it only for a successful result with validated same-format bytes. A failed check leaves it active for correction. Save As remains separate.

### Language contract

- Resolve the current interface language through the same i18n catalog as the page. Add `documentTranslation.timeline.uiLocale` with the literal value `en` in `locales/en.yml` and `zh-CN` in `locales/zh-CN.yml`. Read it with `t()`; keep preference selection in `src/features/settings/language.ts`. Never pass the raw preference `system`, the operating system locale when overridden, or a document language as the UI locale.
- Include this instruction in the agent request and Timeline tool description on start and resume: **Current UI language: {uiLanguageName} ({uiLocale}). Write every Timeline step title and progress note in {uiLocale}. Do not use the source or target language to choose Timeline text. Translate the document itself into {targetLanguage}.** Give the resolved language name and code. Use the current value for each new text-producing call.
- Require `uiLocale` on create and update. Check it against the current UI locale before accepting the call. On a mismatch return the required language and request corrected text without changing status. If the interface changes mid-run, use this correction path for new text. Do not restart the job, translate existing labels retroactively, or change task identity. A matching tag confirms the instruction, not linguistic compliance. Verify actual text separately; do not infer language from short strings or add another model call.
- Localize controls, units, status, safety notices, and accessible labels with `t()`. Treat accepted titles and notes as plain data. IDs, tool names, keys, and status values stay language-independent. Example: with an English UI and English → Chinese translation, show “Check formulas”, not “检查公式”. With a Chinese UI and the same translation direction, show “检查公式”.

### Example: two documents, one format

A simple contact list can have two steps: translate headers, then validate and generate the workbook. A budget can have six: align terminology, translate categories, translate notes, adjust worksheet names, check references, then validate and generate the workbook. Display the accepted plan, not examples chosen by extension. The HTML uses sample tool calls to demonstrate the contract without a model.
## Tasks

### Task 1: Replace stage reporting with the Timeline protocol

**Seam:** Job. **Files:** `D/agent/timeline.ts`, `D/agent/ai-tools.ts`, `D/agent/ai-job.ts`, `locales/en.yml`, `locales/zh-CN.yml`, `T/agent/ai-job.test.ts`, `T/agent/__tests__/ai-job-harness.ts`.

- [ ] **Red:** Replace the progress-report test with a scripted job that reads body text and creates a plan. Inspect the provider tool list and callback. Expect `timeline`, no `report_progress`, and the exact ordered titles and pending states. Run a second job with the same extension and different steps.
- [ ] **Green:** Replace `createProgressTool` in the shared tool list. Implement the above actions and an immutable `onTimeline` snapshot. Preserve the existing format-specific tool lists. In `promptFor` and the shared instructions require read → plan → activate → work → update → finalize, including the resolved UI language and restrictions on source text. Do not send a default task list.
- [ ] **Next red → green:** Test valid activation, counts, completion, the next activation, and a single-row plan. Then reject an empty plan, duplicate IDs, malformed fields, unknown ID, skipped row, competing activation, count regression, and premature final completion one case at a time. Observe tool responses and emitted snapshots. Add explicit planning helpers to the test harness, not a test-only production path.
- [ ] **Integration order:** Keep the old view compiling until Task 3 if necessary, but never register both tools. Migrate the protocol, guard, and consumers as one integration change before committing. Do not leave stale fixtures failing in a commit.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — missing Timeline or invalid transitions accepted → one tool, dynamic text, and validated state changes.

### Task 2: Enforce the plan before tool effects

**Seam:** Job. **Files:** `D/agent/ai-job.ts`, `D/agent/ai-tools.ts`, `D/agent/timeline.ts`, `T/agent/ai-job.test.ts`, `T/agent/ai-recovery.test.ts`, `T/agent/ai-platform.test.ts`, `T/page.test.tsx`.

- [ ] **Red:** Before planning, inspect and extract actual body ranges. Try a workspace write, then create and activate a valid plan and read the same path. Expect the read to find no file. Repeat with Office edits, PDF draft creation, and finalization. Check the agent receives a correction and can continue the same job.
- [ ] **Green:** Place one permission check at the common tool execution boundary in `createAiDocumentTools`, before every side effect. Use the source-read allowlist above. Reject writes before activation or between rows. Require a prior accepted planning round: record whether a plan existed at provider send time in the job, and also verify current state at execution. A request that creates a plan cannot also produce output. Do not process blocked calls later. Recheck cancellation before storing or publishing bytes.
- [ ] **Next red → green:** Test an assistant turn that bundles planning with a write, finalization on a nonfinal row, and an answer without a plan. If the job ends without required planning, return a dedicated `timeline-required` failure, not success. Preserve cancellation, storage, provider, and uncertain-request errors. Test legitimate reads after activation too.
- [ ] Update successful scripted runs with explicit accepted plans and activation before work. Adjust request counts and indices. Keep negative tests free of automatic plan injection. Keep existing assertions for format constraints, path protection, timeouts, cancellation, and final bytes.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts tests/features/document-translation/agent/ai-recovery.test.ts` — unplanned output possible → reads allowed, effects blocked, planned output succeeds.

### Task 3: Connect the live plan to the session

**Seam:** Session. **Files:** `D/ai-document-progress.ts`, `D/session.ts`, `D/platform.ts`, `D/page.tsx`, `D/agent/ai-job.ts`, `T/session.test.ts`, `T/agent/ai-platform.test.ts`, `T/__tests__/ai-stage-app.tsx`, `T/page.test.tsx`, `locales/en.yml`, `locales/zh-CN.yml`.

- [ ] **Red:** Hold an AI job open before planning. Expect no synthetic steps. Send a six-row plan, activate the second row after completing the first, then update only its counts. Check titles, order, and completed count in `view()`. Repeat with two rows on the same file type.
- [ ] **Green:** Forward `onTimeline` through the job request and platform. Replace the AI-only `onProgress`, `aiProgress`, and fixed stage types with one nullable `aiTimeline` snapshot. Keep Local progress independent. Map the planning failure to localized copy. Move the existing AI view and stage fixture to this source in the same change. Use active-run guards. Before a plan, show only reading/planning status. No activity or elapsed time may add steps, choose a title, or move the active index.
- [ ] **Next red → green:** Simulate missing updates and stale callbacks. A legitimate write cannot mark an unrelated step complete. Reject an early finalize even when the last count equals its total. Keep old-run callbacks out of the next file. Exercise the production platform callback and remove the remaining legacy test events.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts tests/features/document-translation/agent/ai-platform.test.ts tests/features/document-translation/page.test.tsx` — missing or fixed progress → live accepted rows, correct active ID, and no cross-run leakage.

### Task 4: Attach tool outcomes to the active step

**Seam:** Job. **Files:** `D/agent/ai-job.ts`, `D/agent/ai-tools.ts`, `D/agent/timeline.ts`, `T/agent/ai-job.test.ts`.

- [ ] **Red:** Use the existing `officeJob` test with `Q3_Report.pdf`, a broken `main.typ`, an edit, and a good compile. Capture `onActivity`. The first compile currently looks successful because it returns JSON with `ok: false` and no `isError`.
- [ ] **Green:** For all document tool results, read the complete structured text before the current 220-character preview limit. Treat `isError === true` or a top-level boolean `ok: false` as a failed operation. Do not search arbitrary text for error words. Unparseable text alone proves neither a repair nor a successful draft. Keep the original result for the model.
- [ ] **Next red → green:** Extend the TXT invalid-output correction test. Add one optional `onDocumentEvent` callback to `AiDocumentJobPorts` and `AiDocumentToolState`. Bind each operation to the active step ID at start. Emit typed start, rejection, and success events with that ID. Forward them through the platform for display. Use operation IDs `validate-output` for the export check in `doc_finalize`, `apply-edits` for Office, and `compile`, `overlay`, or `assemble` for PDF. Emit start immediately before execution after argument and cancellation checks. A native rejection is distinct from a storage failure. Report a new draft only after storage succeeds. Do not count proposed tool calls as attempts.
- [ ] **Next red → green:** Extend the existing Markdown edit, DOCX batch, XLSX layout, PPTX fit, and PDF repair tests one at a time. Emit a content-free write event after a successful workspace write or edit. For text, identify candidate outputs by the expected extension. After a failed validation match the rejected path inside the job. For PDF, identify Typst source edits. Do not send paths or content to the view. Reads, failed writes, glossary updates, and successive normal draft batches are not retries. Preserve draft versus workspace-file delivery rules.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — false success or missing execution facts → ordered operation outcomes and valid same-format results for all six formats.


**Seam:** Session. **Files:** `D/ai-document-progress.ts`, `D/session.ts`, `D/platform.ts`, `T/session.test.ts`.

- [ ] **Red:** Start with a TXT output that fails validation, is edited, then passes validation. Observe the session after each event. Repeat with a rejected Office edit and a failed Typst compile. Include two failed recompiles before a successful third retry and more than 50 unrelated activities.
- [ ] **Green:** Track the failed operation and its step ID. A rejection means an issue was detected. Show correction only on evidence of an edit to the affected output. Increment the retry count only at the next real start of the rejected operation. Keep retries on the same step. Do not add rows or advance the plan. Success clears the warning and records recovery. Normal writes or multiple successful drafts are not retries.
- [ ] **Next red → green:** A real layout or Office edit rejection after a preview stays on the active step. An alternative successful PDF route clears a pending layout issue without claiming a Typst fix. A replacement draft after failed validation still needs successful validation. Never let one operation's failure inflate another operation's retry count.
- [ ] **Next red → green:** End the job without a valid result. Only then mark the active step failed. A model, storage, or configuration failure must retain its own explanation. Do not claim an automatic correction failed if no retry occurred. Do not add a retry loop, delay, or provider request.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — incorrect retry number or early terminal state → exact attempt count, honest recovery, and one terminal outcome.

### Task 5: Restore the accepted plan with the task

**Seam:** Recovery. **Files:** `D/agent/ai-store.ts`, `D/agent/timeline.ts`, `D/agent/ai-job.ts`, `T/agent/ai-recovery.test.ts`, `T/agent/ai-platform.test.ts`.

- [ ] **Red:** Stop after one completed row, a partial count on the next, and a stored workspace file. Reopen the same task. Expect the same IDs, text, counts, current row, and workspace before the next action. A different target or model must not inherit them.
- [ ] **Green:** Add a task-keyed Timeline table in `ensureAiDocumentTables`. Persist a validated snapshot, including unresolved operation state, before acknowledging an update or publishing it to the session. Keep ephemeral jobs in memory. Restore by the existing task identity, including when Start reopens a task. Tell the agent which row to continue, not to recreate it. A failed checkpoint must not open the gate. Treat invalid stored data as a storage failure.
- [ ] **Next red → green:** Reopen an uncertain request without sending a new one. Preserve confirmation and cancellation. Only explicit confirmation permits the next request. A completed cached output can reopen without a model call. Use the existing validated final output reference to settle the last row on recovery. Never derive completion from an agent message or a stale checkpoint.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts tests/features/document-translation/agent/ai-platform.test.ts` — lost plan or repeated work → task-scoped continuation with unchanged confirmation rules.

### Task 6: Preserve the result and protect user actions

**Seam:** Session. **Files:** `D/session.ts`, `D/ai-document-progress.ts`, `T/session.test.ts`.

- [ ] **Red:** Cancel during repair. Deliver late progress, an activity, and successful bytes. Expect a stopped snapshot, no ready bytes, and no changes to a subsequent run. The current cancel path clears all activity and returns to selection.
- [ ] **Green:** Keep the existing session phases. Freeze the AI snapshot on cancel, failure, or success; retain it for the same file through `ready`, `saving`, and `saved`. Stop accepting events from settled or superseded attempts. Clear it on discard, replacement, changed task inputs, or fresh start. Cancel must still invalidate the token and stop the live control. Restart uses `start()` and the existing durable task identity.
- [ ] **Next red → green:** For an unresolved composition or validation rejection followed by `empty-response` or `invalid-output`, offer a retry for that step only if the original control supports `resume`. Add an `ai-step` retry value and handle it in `checkAgain()`. Retain the control with the same identity checks as pending confirmation. On explicit retry, resume once without `confirmUnknown`, restore the same active step ID, reset automatic attempts, and mark success as a user-requested recovery. An uncertain request must still surface `needs-confirmation` and the charge warning. Only explicit confirmation can pass `confirmUnknown: true`. Reject changed inputs and double clicks. Keep the active resumed control cancellable. Without a usable control, offer ordinary Start, not a promised stage resume.
- [ ] **Next red → green:** On a successful job result, mark all planned steps complete. Confirm a failed or cancelled Save As leaves the document ready. Only a successful `save()` records history and a saved path. Never show “saved” from a tool call or progress report.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts` — lost outcome or unavailable retry → stopped state, guarded resume, and save without retranslation.

### Task 7: Provide useful, bounded diagnostics

**Seam:** Job, then Session in a separate cycle. **Files:** `D/agent/ai-job.ts`, `D/session.ts`, `T/agent/ai-job.test.ts`, `T/session.test.ts`.

- [ ] **Red:** Capture a PDF result with long diagnostics and a TXT workspace read containing unique source text. Expect valid diagnostic JSON with useful location fields, but no source text. The current preview can cut JSON midway and expose file content.
- [ ] **Green:** For Timeline events show only action, status, ordinal, and counts, not agent text. For other AI document details, select safe fields before serialization: known tool name, outcome, step ordinal and counts, page count, and the first compiler diagnostic's severity, line, and column. Include omission counts when applicable. Use existing event IDs and order. Omit arbitrary tool arguments, free-form messages, and unknown payloads; keep a tool outcome even without JSON. Update the existing TXT activity test to preserve tool order and outcomes without exposing assistant text.
- [ ] **Next red → green:** In the session, retain the most recent 50 safe activities for the current AI run through settlement. Count omitted entries and expose that count. Clear details on a new task. For manual resume, distinguish the new attempt from the earlier one. Keep step state independent of eviction.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-job.test.ts` — clipped or sensitive preview → safe parseable JSON. Then `mise run test -- tests/features/document-translation/session.test.ts` — discarded or silently shortened history → bounded details with an accurate omission count.

### Task 8: Render an arbitrary number of steps

**Seam:** Page. **Files:** `D/ai-document-progress-card.tsx`, `D/page.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `T/__tests__/ai-stage-app.tsx`, `T/page.test.tsx`.

- [ ] **Red:** Open one XLSX with a two-row plan and another with six rows. Before creation expect no denominator. After creation expect the exact supplied titles. With row 5 active and four complete, expect step 5 of 6, four complete segments, and rows 4–6. Test full-list expansion. Include a one-step TXT plan. Hold the translation direction constant. With an English UI verify English titles and a live note. Repeat with a Simplified Chinese UI and Chinese text. Confirm the translation target never changes.
- [ ] **Green:** Remove `aiProgressProfile`, the fixed stage map, old AI activity scroll, and repeated busy button. Key rows by stable ID. Derive segments and denominator from accepted steps, and completed count from statuses only. With no active step, show “Plan ready” or “Waiting for the next step” and highlight none. Show the full plan when first accepted. During execution default to at most three consecutive rows around the active or next step, clamped at the ends. Hide the toggle for three or fewer. Keep titles and active notes wrapping, optional unit counts secondary, both disclosures independent, and page scrolling natural. Do not generate labels from the extension. Remove unused `aiStages` translations only after checking callers.
- [ ] **Next red → green:** Add host events to the existing stage fixture for execution facts, activity, and settlement. Test detection, correction, retry number, recovery, and final rejection. Show an inline explanation under the affected step. Cover DOCX, PPTX, Markdown, and TXT alongside PDF and XLSX. Never show PDF layout or compiler messages on other formats. Use neutral wording unless a specific cause is known. Show localized status text with MDI icons for pending, active, complete, retry, failed, stopped, and not run. Use existing theme tokens, Tailwind utilities, and wrapping controls. Add matching `t()` keys for both locales, including disclosure actions and accessible status labels.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx` — raw log or duplicate busy state → compact and full step views, correct annotations, correct dynamic titles, notes, and counts.

### Task 9: Connect disclosures and terminal actions

**Seam:** Page. **Files:** `D/ai-document-progress-card.tsx`, `D/page.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `T/__tests__/ai-stage-app.tsx`, `T/page.test.tsx`.

- [ ] **Red:** Replace the TXT tests that expect a visible log and provider detail. Send a failed validation and a final failure, then cover a PDF compile error. No tool name, JSON, or provider diagnostic may appear by default. Expand details, toggle all steps, collapse details, and start another run. Check each view.
- [ ] **Green:** Put a details toggle at the top right of the process panel. Show ordered, wrapping, selectable diagnostic text and the omission count only while expanded. Hide the separate AI failure-detail line. Show the failure code in details, not free-form provider text. Keep one actionable localized failure explanation, including the charge warning when required. Reset both disclosures for a new run. Do not expose unsanitized content through accessibility labels.
- [ ] **Next red → green:** Exercise Cancel → Restart, rejected output → Retry validation, failed layout → Retry layout, rejected Office edit → Retry edits, uncertain retry → confirm or decline, and ready → Save As → saved. Wire the existing session actions. Show Cancel during processing, not during Save As. Keep the existing result and folder actions after saving. Show no active spinner after failure or cancellation. Verify English and Simplified Chinese in compact and regular windows, including dark mode and reduced motion. Verify Local and DeepL keep their existing controls.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx` — exposed details or wrong actions → independent disclosures, localized states, and correct controls.

## Final Validation

- Run `mise run verify-fast`, then `mise run test`. Expect formatting, lint, type checks, and all tests to pass, including durable recovery, confirmation, PDFium, non-PDF routes, and save/history tests. Confirm all six same-format delivery tests ran. Include TXT validation correction, Markdown structure, Office edits, and the real broken-to-corrected Typst case.
- Compare NSH test renders with the local prototype at normal and narrow widths. Run the two workbook scenarios. Switch the prototype UI language while keeping the document language pair fixed. Compare both titles and progress notes. The demo selects a new example run, not a live translation of an existing plan. Verify that source reads precede planning, the blocked-write example adds no step, the total differs between plans, and a retry keeps its step ID. Check long text, the last row, and keyboard access to the disclosures and footer. No clipping, nested step scroll, or repeated processing label. Do not submit a paid model request.

## Failure Behavior

Preflight errors stay outside the step card. Missing or invalid plans block translation tools and publication. Missing updates never trigger guessed step changes. A planning failure offers Start again with no fabricated progress. A tool error is not a job failure. An uncertain request pauses for a decision; it is not an automatic repair. A save error does not invalidate generated bytes.

## Privacy and Security

Treat document and model output as untrusted data. Never render hidden reasoning, credentials, file bodies, translated content, binary data, or full provider payloads in details. Request generic task titles without source quotations, personal information, tool names, paths, or reasoning. If text is malformed, reject it before persistence. Keep accepted labels only in the existing local task privacy boundary. Do not persist a second transcript or send diagnostic payloads to application logs. Keep existing durable recovery data intact.

## Rollout Notes

The new checkpoint table is additive. An unfinished older task without a checkpoint must plan before further work. Do not run an old tool registry with `report_progress`: if the old conversation cannot use the current tools, bind a new conversation to the same workspace only after the existing uncertainty check. Preserve completed cached outputs without fabricating a historical plan. No new dependency, native, provider, or packaging change. Keep the prototype and test artifacts out of Git.

## Risks and Mitigations

- A committed assistant turn can request several tools before any run. Count real executions, not requested calls.
- The model can claim a logical step is complete without proof. The UI reports accepted agent status; tool evidence prevents premature delivery but cannot prove translation quality. Never present a step ratio as elapsed time or a percentage of content translated.
- A resumed agent can choose another valid workflow. Reuse its workspace and reflect observed work; never promise that earlier operations cannot repeat.

**Open Questions:** None for planning. Confirm the four test seams before implementation.
