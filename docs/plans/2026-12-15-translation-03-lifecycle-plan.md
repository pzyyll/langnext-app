# Implementation Plan

**Goal:** Phase 3 (P1). Stop stale work from changing a newer operation without serializing unrelated translations.

**Inputs:** [Phase 2](2026-12-15-translation-02-outcomes-plan.md), the image session token, Quick Translate query ownership and the local document job.

**Assumptions:** Use the shared helper only for replaceable runs. A user can still run multiple cards. An explicit document retry is not a new document.

**Architecture:** One owner creates one small task slot. Its signal requests cancellation. Its identity decides whether a continuation may publish. A session still owns progress, cached results, timers and user actions.

**Tech Stack:** TypeScript, native promises, `AbortController`, NSH, `nsh/test`, mise.

---

## File Map

- Create `src/shared/latest-task.ts` and `src/shared/latest-task.test.ts` for replaceable runs.
- Modify `src/features/image-translation/session.ts` and test `src/features/image-translation/session.test.ts`. Phase 4 uses the same helper for local documents.
- Guard `src/features/quick-translate/session.ts` with `src/features/quick-translate/popup.test.tsx`. Keep independent query identities and their stream timers.
- Inspect `src/features/quick-translate/source-detection.ts` and test `src/features/quick-translate/source-detection.test.ts`. A shared detection request has multiple waiters.

## Seams

- `createLatestTask()`: replacement, cancellation and completion affect only the owner of the current slot.
- `createImageSession().start()` and `view()`: only the current run affects the image, progress, comparison and history status.
- Popup actions and `createSourceLanguageDetection().detect()`: independent queries stay independent. A cancelled waiter cannot abort another caller's request.

## Tasks

### Task 1: Define the minimum replaceable operation

**Seam:** `createLatestTask()`. **Outcome:** the helper exposes only `start()` and `cancel()`. A run exposes `signal`, `isCurrent()` and `finish()`.

**Files:** `src/shared/latest-task.ts`, `src/shared/latest-task.test.ts`.

- [ ] **Red:** Start A and then B. Finish A after B starts. Expect A aborted and stale, B current and not aborted. Cancel the owner and expect B aborted and stale. A separate owner must stay current.
- [ ] **Green:** Hold one controller in a closure. Install the replacement before aborting the old controller. On cancel, detach the current controller before notifying listeners. This order also handles synchronous abort listeners.
- [ ] **Red / green:** Finish a successful run twice, then cancel the slot. The finished run must no longer be current, and it must not receive an abort event. Clear the slot only if it still belongs to that run.

**Validation:** Run `mise run test -- src/shared/latest-task.test.ts` for each pair. First the entry is missing or an old finish invalidates B. Then both sequences pass. No global map, queue, callback scheduler, retry policy or feature state belongs in this file.

### Task 2: Apply the slot to one image session

**Seam:** `createImageSession`. **Outcome:** rejected and fulfilled operations follow the same ownership rules.

**Files:** `src/features/image-translation/session.ts` and `src/features/image-translation/session.test.ts`.

- [ ] **Red:** Pause A at region translation. Select image B and start it. Reject A after B starts. A must settle without an uncaught rejection, failure notice, composition or history write. B must still finish normally.
- [ ] **Green:** Replace the run token and abort field with one slot per session. Keep the duplicate-start guard, image identity and settings snapshot. Invalidate on select, discard, restore and explicit cancel. Check ownership after each await and before a side effect. Do not rely on the dependency honoring abort.
- [ ] **Red / green:** Reject a current OCR call. Expect the existing recognition failure state and an enabled next start. Map current detector, translation and composition rejections to their respective existing stage failures. Ignore stale rejections. Finish the captured run in `finally`. An old finally block must not clear the new running flag.
- [ ] Keep the comparison usable while `onComplete` saves history. A late history failure may mark only the same comparison. Do not roll back a successful translation or block the next selection.

**Validation:** Run `mise run test -- src/features/image-translation/session.test.ts` before and after each change. First the rejected port escapes or leaves a busy run. Then the old operation settles, B succeeds, and the existing cancel, replacement, progress and history tests pass.

### Task 3: Protect independent work

**Seams:** Popup card actions and `createSourceLanguageDetection().detect()`. **Outcome:** shared machinery does not change who can cancel whom.

**Files:** The Quick Translate session, popup and source detection files in the file map. Do not convert them to a single slot.

- [ ] **Baseline:** Run `mise run test -- src/features/quick-translate/popup.test.tsx src/features/quick-translate/source-detection.test.ts`. Confirm duplicate cards, cached templates, out-of-order replies, late updates after close and shared detection still work.
- [ ] **Red:** In the detection suite, pass an already aborted signal for a fresh valid input with a configured detector. Expect a cancelled waiter (`null`), zero detector calls and no change to an existing unrelated run. The current join checks the signal only after starting or replacing work.
- [ ] **Green:** Check the caller signal before changing the detection key, cache or current request. Keep the disposed-session contract. When a caller joins in-flight work, remove its abort listener in `finally` when either the signal or the shared request settles. Do not abort the shared detector when one waiter leaves.
- [ ] Keep the existing per-card, per-template guards for deltas, delayed flushes and completion. Do not simplify reverse-translation identity checks or dictionary comparison slots.

**Validation:** Run `mise run test -- src/features/quick-translate/source-detection.test.ts` for red and green. The unexpected detector call must disappear. Reuse the passing popup baseline unless popup behavior changes.

## Final Validation

Run `mise run verify-fast` then `mise run test`. Both must pass. Check the stale cases with controlled promises, not sleeps or assumed timing.

## Failure Behavior

Cancel invalidates publication immediately. It does not prove that a native operation stopped. A completed result from an older task must not change the active session or start another stage.

## Privacy and Security

Use non-sensitive test inputs. Do not put content, model credentials or a user identifier in task identity or logs.

## Rollout Notes

Commit the helper with its first consumer. Apply [Phase 4](2026-12-15-translation-04-resources-plan.md) before using it elsewhere.

## Risks and Mitigations

A slot for the entire application would cancel unrelated work. A slot for every async function would duplicate ownership. Keep it at the operation boundary only.

**Open Questions:** None.
