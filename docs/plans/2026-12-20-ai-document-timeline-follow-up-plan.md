# Implementation Plan

**Goal:** Fix the five remaining Timeline defects: inconsistent path validation, stale output references, lost retry evidence, altered display text, and indistinct active segments.

**Inputs:** Second review of `c70942b3..e2bccdea`, [first repair plan](2026-12-20-ai-document-timeline-fixes-plan.md), [Timeline contract](2026-12-20-ai-document-translation-progress-plan.md), and [repository rules](../../AGENTS.md). Use the local prototype `docs/drafts/prototypes/translation-progress.html` and the Windows captures under `.nsh/tmp/timeline-review-e2bccdea/` for comparison. Do not commit these references.

**Assumptions:**

- Start from `e2bccdea`. Preserve the current card hierarchy, mandatory agent planning, UI-language contract, six AI document formats, and separate Save As action. Local and DeepL are out of scope.
- Workspace paths are virtual, not Windows file paths. A path accepted by the workspace must survive checkpoint recovery. Do not shorten, rewrite, or silently drop it.
- Count actual retry starts, including an attempt interrupted after it started. Restoring a checkpoint is not another attempt. Explicit manual repair still starts a new count.

**Architecture:** Use one path validator for workspace access and checkpoint parsing. Keep the last verified rejection separate from the temporary execution lock. Let the NSH view wrap text without modifying it, and give the active segment two visibly distinct theme colors.

**Tech Stack:** Existing TypeScript, NSH TSX, SQLite task storage, NSH tests, and mise. No new dependency or database table.

---

## File Map

`D/` means `src/features/document-translation/`. `T/` means `tests/features/document-translation/`.

| Action | Path | Responsibility |
| --- | --- | --- |
| Create | `D/agent/workspace-path.ts` | Dependency-free task-relative path validation |
| Modify | `D/agent/ai-store.ts`, `D/agent/ai-tools.ts` | Move the existing validator, use it at tool boundaries, and pass current rejection evidence |
| Modify | `D/agent/timeline.ts`, `D/agent/ai-job.ts` | Validate stored references and recover interrupted retries |
| Modify | `D/ai-document-progress.ts` | Project restored issues and retry counts without synthetic attempts |
| Modify | `D/format.ts`, `D/page.tsx`, `D/ai-document-progress-card.tsx` | Preserve original text, constrain layout, and distinguish active segments |
| Test | `T/agent/ai-recovery.test.ts`, `T/session.test.ts` | Reopen actual task storage and check observable repair behavior |
| Test | `T/page.test.tsx` | Verify text fidelity, layout, and Windows captures through the existing stage fixture |

## Seams

- **Job:** `createAiDocumentAgentJob(...).start()` and `.resume()` with the existing temporary database and scripted provider. Observe job results, tool responses, and `onDocumentEvent`. Seed a checkpoint only to simulate process death or invalid stored data.
- **Session:** `createDocumentSession(...).view()` and `checkAgain()` expose the current row, repair status, count, and confirmation requirement. Do not test private reducer fields.
- **Page:** `DocumentTranslationPage` through `T/__tests__/ai-stage-app.tsx`. Verify `app.texts()`, `app.layout()`, and actual Windows rendering. A successful text query does not prove that text is legible or safe to copy.

Confirm the seams before implementation. Follow `/tdd`: add one failing case, run the named command, implement the smallest change, and rerun the same command. Repeat for each additional case. Confirm the selected tests ran. A setup failure is not a red test. Commit each completed task locally with only its own files.

## Tasks

### Task 1 — P1: Accept the same virtual paths on write and recovery

**Seam:** Job. **Files:** `D/agent/workspace-path.ts`, `D/agent/ai-store.ts`, `D/agent/ai-tools.ts`, `D/agent/timeline.ts`, `T/agent/ai-recovery.test.ts`.

- [ ] **Red:** Extend the existing blank-output validation scenario. Use `"a".repeat(253) + ".txt"` (257 characters). Write a whitespace-only file, call `doc_finalize`, and expect `invalid-output`. Reopen the same task, correct that path, and finalize it. The baseline rejects the stored `outputRef` as `storage` before the agent can correct it.
- [ ] **Green:** Move `isTaskRelativePath` from `ai-store.ts` into `workspace-path.ts`. Import it directly from `ai-tools.ts` and `timeline.ts`. Remove the duplicate `validOutputRef` path rules and the checkpoint-only 256-character limit. Retain the stored-value type check and the restriction to `validate-output`. Do not import `ai-store.ts` into `timeline.ts`: the store already imports the Timeline parser.
- [ ] **Next red → green:** Cover 256 characters, a longer nested path, and a checkpoint without `outputRef`. Reject absolute paths, traversal segments, empty segments, drive prefixes, backslashes, percent escapes, and non-string references. A malformed checkpoint must block dispatch, not open a new task.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts` — valid long paths reopen and deliver the corrected bytes; invalid paths remain blocked.

### Task 2 — P2: Track the most recently rejected output

**Seam:** Job. **Files:** `D/agent/timeline.ts`, `D/agent/ai-tools.ts`, `T/agent/ai-recovery.test.ts`.

- [ ] **Red:** Reject `first.txt`, then reject `second.txt` on the same active step. Reopen the job. Write to `first.txt`, then to `second.txt`. The baseline restores the first path and marks the wrong edit as a correction.
- [ ] **Green:** In `rejectTimelineOperation`, use the current native validation failure's `options.outputRef` instead of the running operation's older reference. Keep the retry count. If the new rejection has no file reference, do not attach an unrelated old path. Keep the live `rejectedOutputPath` and checkpoint consistent. A storage failure must not become a native output issue.
- [ ] **Next red → green:** Assert `correction: false` for the old file and an unrelated glossary, then `correction: true` for the latest output. Require a successful validation before showing recovery. Repeat with a Markdown output. Do not expose either path in user-facing events.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts` — correction follows the latest rejected file before and after reopen.

### Task 3 — P2: Release interrupted execution without losing retry evidence

**Seams:** Job, then Session. **Files:** `D/agent/timeline.ts`, `D/agent/ai-job.ts`, `D/agent/ai-tools.ts`, `D/ai-document-progress.ts`, `T/agent/ai-recovery.test.ts`, `T/session.test.ts`.

- [ ] **Red:** Use the existing orphaned-validation fixture. Start with a real native rejection. Persist a matching `running` retry with `retries: 2` and `outputRef: "out.txt"`, then reopen with no live executor. The baseline clears the entire operation to `idle`, losing both fields.
- [ ] **Green:** When starting a matching retry, retain the prior rejection reason and reference separately from the running flag in the existing checkpoint JSON. Preserve the count already incremented at start. Validate the optional reason on read. On confirmed reopen, release the lock and restore the prior unresolved native rejection for the same operation and active step. An interrupted first attempt returns to idle. Never claim that the interrupted attempt itself failed or succeeded.
- [ ] For older running checkpoints without a prior reason, keep known counts and references for the next matching attempt, but do not infer a native failure from the count alone. An idle operation must not block progress. Keep this recovery logic distinct from live-operation exclusion and ordinary cancellation. Do not reset a live executor.
- [ ] **Next red → green:** Reopen twice. The restored issue still shows two retries. A matching edit changes the correction status, not the count. The next real matching execution is retry 3. Its success clears the warning. Cover a Typst retry without a text reference, a different PDF route, and explicit manual retry with its own count. Do not transfer evidence to another step.
- [ ] **Next red → green:** Preserve the existing order: completed output first, uncertain request confirmation before mutation, then reconciliation and persistence before dispatch. A failed recovery write sends no request. Declining confirmation does not modify the checkpoint.

**Validation (red → green):** `mise run test -- tests/features/document-translation/agent/ai-recovery.test.ts tests/features/document-translation/session.test.ts` — no stuck operation, lost evidence, fabricated failure, or extra retry on reopen.

### Task 4 — P2: Wrap long content without changing the copied text

**Seam:** Page. **Files:** `D/format.ts`, `D/page.tsx`, `D/ai-document-progress-card.tsx`, `T/page.test.tsx`.

- [ ] **Red:** In a `Timeline layout` case, render a compact filename or title containing `"a".repeat(17) + "📊" + "b".repeat(15)`. Expand a safe synthetic JSON detail with a 180-character unbroken string. Assert the visible title equals the original and the JSON suffix after its tool label parses to the original value. The baseline inserts a newline between UTF-16 surrogate halves and inside a JSON string.
- [ ] **Green:** Remove `breakableDisplayText` and its call sites. Bind filenames, language direction, headings, titles, notes, repair hints, and selectable details to unmodified strings. Constrain the text container to the available width and allow it to grow vertically. Verify supported wrapping behavior in the installed NSH version before using any new text option. Do not substitute hard line breaks, zero-width characters, or ellipses. If native wrapping cannot preserve selectable content, report the limitation before expanding scope to a new control.
- [ ] **Next red → green:** Retain the existing 375 and 1040 layout assertions. Include Chinese, English, combining marks, emoji, a long unbroken token, and original newlines in the diagnostic fixture. Verify sibling bounds and access to the last row and footer after scrolling. On Windows, select and copy the synthetic JSON and compare the pasted value with the fixture. Do not use real provider content.

**Validation (red → green):** `mise run test -- tests/features/document-translation/page.test.tsx --filter "Timeline layout"` — exact text and parseable JSON, with no overlap or clipping. Repeat on Windows with the capture procedure below.

### Task 5 — P3: Make the active progress segment distinguishable

**Seam:** Page. **Files:** `D/ai-document-progress-card.tsx`, `T/page.test.tsx`.

- [ ] **Red:** Capture a six-step plan with step 5 active at both widths in light and dark themes. Add a warning-state capture. The baseline paints translucent primary bands over opaque primary, so the normal active segment appears solid. Record the visual failure rather than asserting CSS classes.
- [ ] **Green:** Keep the rounded segment mask. Render alternating opaque and translucent theme bands over a contrasting neutral surface, not the same opaque color. Use the corresponding warning color for an issue. Keep completed, pending, stopped, and failed segments unstriped. Preserve accessible status labels, reduced motion, and the existing geometry.
- [ ] **Next red → green:** Inspect six-step and 24-step plans. When a segment is too narrow for eight visible bands, reduce the band count or use a distinct solid active marker. Keep the current position legible without relying on animation. Do not change the global theme to fix this card.

**Validation (red → green):** Run the Windows capture command below before and after the change. The six-step active segment must show distinct bands in both themes. Confirm the short segments remain distinguishable and the desktop and compact layouts do not regress.

## Final Validation

1. Run `mise run verify-fast`, then `mise run test`. Expect all checks to pass. Confirm that the new recovery and page cases ran. Use the explicit file paths above for focused runs.
2. Run `LANGNEXT_VISUAL_DIR="$(cygpath -am .nsh/tmp)" mise run test -- tests/features/document-translation/page.test.tsx --target windows --filter "Timeline layout"` from the repository root in MSYS Bash. Ensure `.nsh/tmp/` exists first. Keep the Windows fixture free of headless-only `modules` overrides.
3. The previous review saw a successful Windows run with no image files. Verify new, nonempty PNGs and inspect them. If the environment variable does not reach the runner, use an ignored temporary capture test under `.nsh/tmp/` with an explicit absolute screenshot destination, as in the review. Do not hardcode a machine path in tracked tests. Save before and after captures separately.
4. Compare the six-step desktop and narrow views and the expanded 24-step stress case against the local references. Record widths, themes, text-copy results, and any unverified cases. Check `git diff --check` and `git status --short`. Do not stage prototypes, screenshots, temporary tests, or unrelated edits.

## Failure Behavior

Invalid checkpoint data must stop dispatch. Missing optional evidence must not fabricate a correction. An interrupted local operation cannot bypass an uncertain provider request. A save failure must not rerun translation.

## Privacy and Security

Keep output references in local task storage. Do not include them in Timeline summaries, logs, or agent-facing recovery instructions. Retain the code-only failure warning and the safe diagnostic field list. Use synthetic test inputs only.

## Rollout Notes

Use optional checkpoint metadata compatible with the current table. Do not delete tasks or reset the workspace. No release, push, paid model request, or dependency upgrade is required.

## Risks and Mitigations

- A historic checkpoint that already contains the wrong path cannot identify the latest failure reliably. Never guess from workspace file order. Refresh the reference on the next confirmed rejection.
- A layout test can pass while a glyph is damaged or the stripe colors blend. Require text fidelity checks and real Windows inspection in addition to geometry assertions.

**Open Questions:** None for planning. Confirm the three test seams before implementation.
