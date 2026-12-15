# Implementation Plan

**Goal:** Phase 4 (P1). Release each local document handle once, even when the user cancels or replaces a job during a native call.

**Inputs:** [Phase 3](2026-12-15-translation-03-lifecycle-plan.md), `createLocalTextJob`, `createDocumentSession` and `LocalDocumentNative`.

**Assumptions:** The same job object can receive another start. Retry retains only the failed job's prepared document and completed translations. Do not add durable checkpoints.

**Architecture:** The local job owns the TypeScript lifetime of a prepared document. Rust owns the bytes and segment mapping. A run starts before preparation, keeps its identity through explicit retry and ends on success, terminal failure, replacement, cancellation or release.

**Tech Stack:** TypeScript, NSH native bridge, existing Rust document module, `nsh/test`, mise.

---

## File Map

- Modify `src/features/document-translation/local-text-job.ts`. Use `src/shared/latest-task.ts` from Phase 3. Test `src/features/document-translation/local-text-job.test.ts`.
- Guard `src/features/document-translation/platform.ts` and `src/features/document-translation/session.ts` with `src/features/document-translation/session.test.ts`. Keep their public contracts.
- Inspect `ext/langnext-native/src/local_document/mod.rs`. Check `ext/langnext-native/tests/local_document.rs`. No Rust API change.
- Keep HTTP stream ownership in `src/modules/ai/runtime/pi-fetch.ts` and UI timer ownership in `src/features/quick-translate/session.ts`. Check their existing suites below.

## Seams

- `createLocalTextJob(ports).start/retry/cancel/release`: returned result, progress, translated segments, rendered bytes and releases through `LocalDocumentNativePort`. The port tests cannot prove physical native interruption.
- `createDocumentSession().view()`: no stale bytes, failure or retry prompt after selection changes.
- `LocalDocumentNative.prepare/render/release`: Rust rejects a released handle. Test this separately from the TypeScript release count.

## Tasks

### Task 1: Cancel before a handle exists

**Seam:** `createLocalTextJob().start()` and `cancel()`. **Outcome:** a late preparation cannot start a translation.

**Files:** `src/features/document-translation/local-text-job.ts` and `src/features/document-translation/local-text-job.test.ts`.

- [ ] **Red:** Defer `native.prepare`. Start A, wait for entry into prepare, call `cancel()` and then return a ready handle with a valid segment. Assert a cancelled, non-retryable result, one release of A, no later progress, zero translations and zero renders.
- [ ] **Green:** Allocate a run before publishing prepare progress. At the baseline, `state` is assigned only after preparation, so cancellation can miss it. Invalidate the run before releasing state. Check ownership on both resolution and rejection. Release a late ready handle by its own value, never through the current state.
- [ ] Store the run with its job data. Replace the job's second abort controller with the run signal. Pass that signal to detection and translation. Do not pass it to native functions that do not accept it.

**Validation:** Run `mise run test -- src/features/document-translation/local-text-job.test.ts` before and after. Initially a late ready result can continue. Then the release list contains only A and the result is cancelled.

### Task 2: Keep old completions away from new resources

**Seam:** The same job's `start()` and `release()`. **Outcome:** late success, rejection or cleanup affects only the captured run.

**Files:** `src/features/document-translation/local-text-job.ts` and `src/features/document-translation/local-text-job.test.ts`.

- [ ] **Red:** Suspend A in translation. Start B with a different handle and suspend B. Resolve A, then B. Assert A cannot render or clear B. Expect B's bytes, and one release for each handle.
- [ ] **Green:** Use the captured job and run after each await, including detection, translation and render. Guard both result and exception paths before changing shared state, `lastFailure`, progress or completed parts. Recheck after a progress callback that can cancel synchronously.
- [ ] **Red / green:** Cancel A while rendering, then resolve or reject its render. A must not return success, publish bytes or replace the next job's error. Call `release()` again; the release count must not increase.
- [ ] Detach a handle before calling its release port. Do not let a cleanup exception hide the operation result or release another handle. Treat `release()` as terminal even if a continuation is still pending.

**Validation:** Run `mise run test -- src/features/document-translation/local-text-job.test.ts` for each pair. A stale render or cleanup must first violate the ownership assertion, then leave B unchanged. If the first fix already covers a case, retain it as regression coverage.

### Task 3: Keep only explicitly retryable state

**Seam:** `createLocalTextJob().retry()` and the session view. **Outcome:** no unowned handle on an exceptional exit.

**Files:** `src/features/document-translation/local-text-job.ts`, `src/features/document-translation/local-text-job.test.ts` and `src/features/document-translation/session.test.ts`.

- [ ] **Red:** Prepare a valid document, then reject source detection in automatic mode. Assert a terminal resolution failure, one release and no translation. A rejection after cancellation must instead return cancellation.
- [ ] **Green:** Route a current detection rejection to the existing resolution failure path. On a terminal exit, release owned resources and finish the captured run. Keep the handle, session ID, completed parts and next index only for an explicit retry. Do not unconditionally release in the finally block of each attempt.
- [ ] **Guard:** Run the existing retry, stale-selection, save-cancellation and collision tests. A save retry reuses rendered bytes. A translation retry resumes at the failed part. Neither starts a new remote job.

**Validation:** Run `mise run test -- src/features/document-translation/local-text-job.test.ts` for red and green. The detection rejection must stop escaping with the handle still held. Then run `mise run test -- src/features/document-translation/session.test.ts`. Expect no regression in the local or remote routes.

## Final Validation

- `mise run test-native -- --test local_document`: the stale-handle and document round-trip tests run and pass. The Rust release operation tolerates unknown handles. This does not excuse two releases in TypeScript.
- `mise run test -- src/modules/ai/runtime/pi-fetch.test.ts src/features/quick-translate/popup.test.tsx`: cancellation stops an active read, stream activity resets the idle timer, and a closed popup ignores delayed flushes. Do not add a second timeout or a global cleanup registry.
- `mise run verify-fast` then `mise run test`: both pass. Reuse unchanged passing checks from the same worktree when applicable.

## Failure Behavior

| Exit | Owner action |
| --- | --- |
| No handle returned | Finish the run. Do not call release. |
| Ready handle after replacement | Release that handle. Return cancellation to the old caller. |
| Retryable failure | Retain state until retry, cancellation, replacement or explicit release. |
| Success or terminal failure | Detach and release the handle. Return only the output or failure. |

## Privacy and Security

Use test fixture text. Never log source bytes, translated text, detection samples or file paths. Retain the document privacy option on every part and retry.

## Rollout Notes

Commit the local job fix separately from [Phase 5](2026-12-15-translation-05-recovery-plan.md). No file format or agent journal change.

## Risks and Mitigations

A cancelled TypeScript operation can still receive a native answer. Use deferred public ports to control the order. Do not use wall-clock delays to test races.

**Open Questions:** None.
