# Implementation Plan

**Goal:** Make interrupted AI document translations recoverable, keep provider data out of logs, and match the approved Timeline layout on desktop and narrow windows.

**Inputs:** Review of `fd3aa747..f0a98508`, [Timeline requirements](2026-12-20-ai-document-translation-progress-plan.md), [repository rules](../../AGENTS.md), local prototype `docs/drafts/prototypes/translation-progress.html`, and Windows captures `.nsh/tmp/timeline-review-f0a98508/actual1040.png` and `actual375.png`. The HTML and captures are local references, not tracked dependencies.

**Assumptions:**

- Start from `f0a98508`. Repair the five review findings. Keep one mandatory `timeline` tool, dynamic agent-authored titles and notes in the current UI language, source reads before planning, and the existing six AI formats. Do not change Local, DeepL, or the translation language pair.
- Preserve task identity, explicit Start, charge confirmation, validated output, and Save As. A previous process cannot still own a tool execution after it has exited. Never reset an operation on an active job.
- Match the prototype's layout and interaction, not its sample documents, timers, scenario picker, format switcher, or UI-language switcher.

**Architecture:** The job reconciles a stored checkpoint before it starts work. The session projects the accepted plan and real repair evidence. The page presents the file, progress summary, step list, and diagnostics in one responsive card without changing tool semantics.

**Tech Stack:** Existing TypeScript, NSH TSX, SQLite task storage, `nsh/i18n`, NSH headless and Windows tests, and mise. No new dependency.

---

## File Map

`D/` means `src/features/document-translation/`. `T/` means `tests/features/document-translation/`.

| Action | Path | Responsibility |
| --- | --- | --- |
| Modify | `D/agent/timeline.ts`, `D/agent/ai-job.ts` | Reconcile interrupted operations on reopen and handle storage failures |
| Modify | `D/agent/ai-tools.ts` | Restore correction context for an affected output without exposing paths |
| Reuse | `D/agent/ai-store.ts` | Existing `readAiTimelineState` and `saveAiTimelineState` checkpoint boundary |
| Modify | `D/ai-document-progress.ts`, `D/session.ts` | Restore repair state and restrict failure logs |
| Modify | `D/page.tsx`, `D/ai-document-progress-card.tsx` | File header, status, progress, disclosures, actions, and compact layout |
| Modify | `locales/en.yml`, `locales/zh-CN.yml` | Matching labels and accessibility text |
| Test | `T/agent/ai-recovery.test.ts`, `T/agent/ai-platform.test.ts` | Reopen real task storage and verify callback behavior |
| Test | `T/session.test.ts`, `T/private-translation.test.ts` | Repair transitions and log privacy |
| Create | `T/__tests__/capture-logs.ts` | Share the existing `captureLogs` test helper between the two suites |
| Test | `T/page.test.tsx`, `T/__tests__/ai-stage-app.tsx` | Actual page, layout assertions, user actions, and optional Windows captures |

## Seams

- **Job:** `createAiDocumentAgentJob(...).start()` and `.resume()` against the same task database. Verify accepted operations, provider requests, and delivered bytes. Use a checkpoint fixture only to simulate process death.
- **Session:** `createPlatformDocumentSession` and `createDocumentSession(...).view()`, `checkAgain()`, and `cancelAi()`. Observe restored progress, repair counts, and actual actions.
- **Logs:** Capture the session's emitted log calls, including detail arguments. Hidden UI text is not proof of safe logging.
- **Page:** `DocumentTranslationPage` through `open`, `app.layout`, and `app.screenshot`. Verify geometry and user actions, not class names. Headless text assertions do not establish Windows layout quality.

Confirm these seams before writing tests. Follow `/tdd`. For each task, run the specified command with the new test first. Confirm the intended behavior fails, make the smallest fix, then rerun the same command. Repeat for each additional case. A setup failure is not a red test. Commit each completed task locally with only its own changes.

## Tasks

### Task 1 — P1: Recover an orphaned operation

**Seam:** Job. **Files:** `D/agent/ai-job.ts`, `D/agent/timeline.ts`, `T/agent/ai-recovery.test.ts`.

- [ ] **Red:** In the existing temporary database harness, prepare a valid task with an active final row, prior completed work, counters, and a workspace output. Use `beginTimelineOperation` and `saveAiTimelineState` to leave `validate-output` running without a live executor. Reopen through Start and submit a note update followed by `doc_finalize`. The baseline rejects both because `applyTimelineAction` and `beginTimelineOperation` still see `running`.
- [ ] **Green:** Keep the completed-output fast path first. Parse and validate the checkpoint. If a request is uncertain, return `needs-confirmation` before any execution or checkpoint mutation. After explicit approval, or when no confirmation is needed, reconcile only the orphaned `running` operation on the reopened task. Use `clearTimelineOperation` on that state only. Keep the active ID, order, text, units, counts, replay history, workspace, and drafts. Persist the reconciled revision before notifying the session of runnable state or dispatching a request. Never mark the interrupted step complete or invent a rejection.
- [ ] **Next red → green:** Repeat for an interrupted nonfinal Office edit and PDF compile. Check Start and Resume. Verify a second reopen does not repeat reconciliation, stale `running` cannot block progress, and the model receives the existing plan rather than a request to create another one.
- [ ] **Next red → green:** Force the recovery write to fail. Expect `storage`, no new provider request, and no newly published output. Test uncertain request → decline and uncertain request → confirm. A completed cached result still opens without a request. A live duplicate operation must still be rejected.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts` — a blocked restored job becomes resumable without bypassing confirmation or weakening live-operation checks.

### Task 2 — P1: Keep provider details out of application logs

**Seam:** Logs. **Files:** `D/session.ts`, `T/session.test.ts`, `T/private-translation.test.ts`, `T/__tests__/capture-logs.ts`.

- [ ] **Red:** Move the existing `captureLogs` helper without changing its behavior. Extend the session failure case with separate unique markers in the free-form reason and detail. Include a provider body, credential-shaped value, and document excerpt. Capture all levels and arguments. Restore the logger in `finally`. The baseline `applyAiResult` warning includes the markers.
- [ ] **Green:** Keep `createLogger` and the existing failure mapping. Log only a fixed message and a known job failure code. Omit provider reason, raw detail, exceptions, and serialized response objects from this warning. Do not move them to debug. Keep user-facing guidance localized and the technical view limited to safe fields. Preserve the existing in-memory diagnostic contract where required by callers.
- [ ] **Next red → green:** Verify ordinary model failure, invalid output, and failed manual resume. Require a useful code in the warning and no marker at any level. Check that expanding the UI details still cannot reveal the provider payload.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts tests/features/document-translation/private-translation.test.ts tests/features/document-translation/page.test.tsx` — reproduce the leaked marker, then verify its absence in captured calls and test output, including the existing `raw provider body confidential` case.

### Task 3 — P1: Restore the approved desktop hierarchy

**Seam:** Page. **Files:** `D/page.tsx`, `D/ai-document-progress-card.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `T/page.test.tsx`, `T/__tests__/ai-stage-app.tsx`.

- [ ] **Red:** Open `Annual-Budget-2026.xlsx` at 1040 × 960 with a six-row plan and row 5 active. Use the existing stage fixture, not a PDF with workbook labels. Add stable test IDs for the file header, metadata, badge, summary, and process header. Assert the filename is to the right of the icon, the badge sits at the trailing edge, and the progress segments span the same content width as the process panel. The baseline centers the file above a narrow nested card.
- [ ] **Green:** For an AI Timeline, bypass the centered `max-w-lg` file wrapper in `page.tsx` and the nested `max-w-2xl` limit in the progress card. Keep the empty drop target and preflight unchanged. Use one outer card. Align the file icon and filename left, with format, size, and actual language direction below the name. Use the resolved languages when known and localized Automatic otherwise. Put one state badge on the right. Do not retain an inner dashed upload frame during processing.
- [ ] Put the current heading and completed count on one desktop row, then the full-width segmented bar. Below it, place the process panel with its own localized heading, all/key steps toggle beside it, and details toggle on the right. Keep the footer outside the panel. For an accepted pending plan, show all rows. During execution default to at most three rows around the active or next step. Hide the toggle when there are no additional rows to show.
- [ ] **Next red → green:** Test a two-step workbook, a six-step workbook, and an unplanned source read. No count or bar before planning. Keep the waiting state distinct from paused: use an outlined circle for pending, a check for complete, and a distinct active segment with the prototype's striped treatment using supported theme styling. Preserve text labels and reduced motion. Keep safe details accessible independently of step expansion, including pre-plan activity when available.
- [ ] **Next red → green:** For stopped, failed, and uncertain outcomes, prioritize the actual outcome over a stale active title. Show Restart after cancellation, the operation-specific retry after failure, and confirmation before a possible charge. Verify normal completion offers Save As, not a claim that bytes are already saved. Keep diagnostic disclosure and retry actions separate.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx` — the original centered layout fails geometry checks; the revised summary and process panel align without changing other routes.

### Task 4 — P1: Prevent narrow-window overlap and clipping

**Seam:** Page. **Files:** `D/page.tsx`, `D/ai-document-progress-card.tsx`, `T/page.test.tsx`, `T/__tests__/ai-stage-app.tsx`.

- [ ] **Red:** Reproduce the reviewed 375 × 960 Windows case with `Step 5 of 6 · Check formulas and references`, `Checking expense references`, and sheet 5/6. The old heading overlaps Show details and extends outside the card. Add a test named with `Timeline layout` for each width. Use `app.layout` to check both horizontal edges of the heading and controls against their parent. Assert positive sizes and no rectangle intersection between visible siblings. Check vertical clipping after scrolling each control into view, not while it is off screen.
- [ ] **Green:** Use available content width, not the platform name. Let the summary wrap, keep disclosures on a separate wrapping row, and move each trailing status underneath its step title on narrow layouts. Align notes and counts with the title. Allow long names, titles, and diagnostic lines to wrap. Keep natural height and one page scroll; do not truncate text or restore the fixed-height activity scroll.
- [ ] **Next red → green:** Test 375 and 1040 widths with both locales, light and dark themes, and reduced motion. Include an 80-character title, 120-character note, 24 steps, retry warning, expanded logs, and final row. Check that toggling details does not collapse the list or hide footer actions. Test keyboard access to disclosures and the footer.
- [ ] **Windows proof:** Use the existing `LANGNEXT_VISUAL_DIR` convention for optional screenshots. The Windows capture cases must use the actual page with the stage fixture and a workbook, without the headless-only `modules` option. Supply test storage and host parameters as in the reviewed capture. Save distinct before/after filenames under `.nsh/tmp/`. Compare with the local HTML at equivalent widths. A screenshot write alone is not a pass: inspect the title, controls, active segment, final row, and footer. Do not commit captures.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx --filter "Timeline layout"` and `LANGNEXT_VISUAL_DIR="$PWD/.nsh/tmp" mise run test -- tests/features/document-translation/page.test.tsx --target windows --filter "Timeline layout"`. Confirm both widths actually ran. The baseline shows overlapping text; the corrected Windows renders must show none.

### Task 5 — P2: Restore real repair evidence

**Seam:** Session, then Job. **Files:** `D/ai-document-progress.ts`, `D/session.ts`, `D/agent/ai-job.ts`, `D/agent/ai-tools.ts`, `D/agent/timeline.ts`, `T/session.test.ts`, `T/agent/ai-platform.test.ts`, `T/agent/ai-recovery.test.ts`.

- [ ] **Red:** Open a fresh session with an active row and a stored native `rejected` operation. No in-memory repair exists. Expect an issue on that row before the next call. The baseline `adoptAiTimelineSnapshot` only preserves the previous in-memory repair.
- [ ] **Green:** Rebuild the unresolved issue from the checkpoint's operation and active step ID. Preserve more recent evidence for the same live attempt. Do not turn `idle`, interrupted `running`, or storage failures into a native rejection. Never attach a repair to another row merely because that row exists in the plan.
- [ ] **Next red → green:** Reopen a rejected Typst compile and a rejected TXT validation. Restore the Typst rejection flag and the identity of the affected text output. For text, store only a task-local output reference in the existing checkpoint JSON, not a file body or a path in the UI. Validate this optional field on read. For older checkpoints with no reference, remain at detected issue until the actual retry. An unrelated workspace write must not show a correction.
- [ ] **Next red → green:** Persist the known automatic retry count with the unresolved operation and carry it through checkpoint transitions. Default absent counts to zero. Never count restoration as a retry. Increment once on the next matching execution, not on an edit. Show recovery only after success. A different valid PDF route clears the issue without claiming a Typst fix. Manual retry starts its own attempt, preserving the original charge confirmation rules.

**Validation (red → green):** `mise run test -- tests/features/document-translation/session.test.ts tests/features/document-translation/agent/ai-platform.test.ts tests/features/document-translation/agent/ai-recovery.test.ts` — missing restored issue → correct detection, correction, retry count, and recovery after reopen.

## Final Validation

- Run `mise run verify-fast`, then `mise run test`. Expect all checks to pass. Confirm the new recovery, privacy, and layout cases ran alongside the six original document formats. Use explicit test paths for targeted runs; the feature directory alone failed entry resolution during review.
- Compare the Windows captures from Task 4 with the original reviewed screenshots and the prototype. Report any missing platform coverage. Repeat after later layout changes only.
- Verify `git status --short` and the task commits. Keep prototype files and screenshots out of Git. No live provider calls, paid translations, release build, or push are required.

## Failure Behavior

A bad checkpoint or failed recovery write blocks dispatch. An uncertain provider request still requires explicit consent. A missing optional repair reference suppresses an unverified correction claim, not access to the document. A failed save leaves valid bytes available.

## Privacy and Security

Use synthetic markers in tests. Do not copy real customer content into screenshots, diagnostics, or logs. Keep task-local recovery metadata out of the provider prompt, visible Timeline, and application logs.

## Rollout Notes

Reuse the existing SQLite table. Validate older checkpoint JSON with absent optional repair fields. Keep the tool interface and locale contract unchanged. No destructive reset or new package is required.

## Risks and Mitigations

- An interrupted execution is not evidence that a provider request failed. Reconcile local execution separately from request confirmation.
- A passing text query can conceal overlapping controls. Require both bounds checks and actual Windows inspection.
- The earlier 120 passing tests did not cover these defects. Use each new regression case as the acceptance criterion, not a fixed test count.

**Open Questions:** None for planning. Confirm the listed seams before implementation.
