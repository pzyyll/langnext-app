# Implementation Plan

**Goal:** Phase 5 (P1). Keep a failure's category and message together, and separate model fallback from a user's decision to retry.

**Inputs:** [Phase 2](2026-12-15-translation-02-outcomes-plan.md), [Phase 4](2026-12-15-translation-04-resources-plan.md) and the existing `runChain` contract.

**Assumptions:** Keep configured model order, allowed fallback categories, request limits, prompts and billing warnings. Do not add a retry, backoff, parallel provider call or new user action.

**Architecture:** The provider classifies a request. The preset executor decides whether to try the next configured model. A feature decides whether it can resume work. No global retry policy owns these three decisions.

**Tech Stack:** TypeScript, existing integration chain, Pi AI clients, NSH, `nsh/test`, mise.

---

## File Map

- Modify `src/modules/translation/execute.ts`. Test `src/modules/translation/execute.test.ts` and `src/features/quick-translate/translate.test.ts`.
- Reuse `src/framework/integrations/chain.ts`. Guard `src/framework/integrations/chain.test.ts`. Do not change generic chain semantics or other capability channels.
- Inspect `src/modules/ai/contracts/errors.ts` and `src/framework/integrations/model-chain.ts`. Do not use the latter's reduced failure categories for preset billing decisions.
- Modify `src/features/document-translation/local-text-job.ts` only for local retry decisions. Test `src/features/document-translation/local-text-job.test.ts` and `src/features/document-translation/private-translation.test.ts`.
- Guard `src/modules/ai/runtime/client.test.ts`, `src/features/document-translation/session.test.ts` and `src/features/document-translation/agent/recovery.test.ts`.

## Seams

- `translateWithPreset`: attempted models in order, calls per model, streamed text, emitted failure and opaque session ID.
- `createLocalTextJob().start/retry`: explicit retry availability, possible charge, progress and resource retention.
- `createDocumentSession` and document agent recovery: a retry does not silently submit the same remote job or an uncertain agent segment.

## Tasks

### Task 1: Return one coherent failure

**Seam:** `translateWithPreset`. **Outcome:** an unavailable fallback cannot overwrite the cause of a failed request.

**Files:** `src/modules/translation/execute.ts` and `src/modules/translation/execute.test.ts`.

- [ ] **Red:** Configure A then B. A sends one request and times out. B fails model resolution with a different reason. Expect one request, a provider timeout and the localized timeout detail, not B's reason. Repeat in document privacy mode.
- [ ] **Green:** Use `runChain` with the ordered preset IDs, caller signal and one typed failure value per attempt. Map resolution failures to `unavailable`, provider failures to `failed`, cancellation to `cancelled` and a completed translation to `done`. Check the signal after resolution and before dispatch inside the step.
- [ ] Preserve the last actual failed request over skipped entries. When all entries are unavailable, use the first unavailable reason as specified by `runChain`. Test this case separately with two distinct reasons and zero sends. Empty model lists still fail preflight.
- [ ] Preserve the existing localized summary for exhausted models and direct messages for terminal provider errors. Keep the opaque session ID outside the loop. Resolve thinking settings, prompt limits and connection details for each model. Do not collapse `server` into `network` or `invalid_request` into an unrelated category.

**Validation:** Run `mise run test -- src/modules/translation/execute.test.ts` before and after each case. The baseline can pair A's timeout with B's message. The result must name one cause. If Phase 2 already prevents the mismatch, use the passing case as a guard and reproduce the all-unavailable ordering difference before changing the loop.

### Task 2: Keep fallback and retry distinct

**Seams:** `translateWithPreset` and `createLocalTextJob().retry()`. **Outcome:** the same cause can lead to different decisions at different boundaries.

**Files:** The executor and local job plus their tests in the file map.

| Outcome | Next configured AI model | Local document action |
| --- | --- | --- |
| Model unavailable before dispatch | Skip that entry | No retry if no entry could run |
| Classified timeout or network failure | Allowed | Offer explicit retry and flag possible duplicate billing |
| Rate limit or server failure | Allowed | Offer explicit retry |
| Invalid response, including truncation | Stop | Allow explicit retry of the failed part only |
| Invalid request | Stop | Report the existing limit failure. No retry. |
| Authentication or configuration failure | Stop | No retry |
| Cancelled | Stop | Release resources. No error prompt or retry. |

- [ ] **Red:** Use the existing document job harness with a real preset executor and the A-timeout/B-unavailable inputs. Check that the failed part remains retryable with `retryMayCharge: true`, no implicit second attempt and no output bytes. Then explicitly retry with A succeeding. Assert one completed copy per part and the same session ID.
- [ ] **Green:** Keep provider code and safe message together through the job boundary. Derive retry availability and charge warning together in the local job. Use the table only for classified outcomes. Preserve handling of an unexpected exception without granting it additional automatic attempts. Keep the current separate empty-text and request-budget checks.
- [ ] For a row already covered by earlier fixes, run the existing assertion instead of forcing red. Add a missing case one at a time. Keep the current authentication stop, cancellation stop, 429 fallback and incomplete-output cases. Do not replace provider errors with message matching.
- [ ] Retain one request per client invocation. A fallback to a different configured model is not a transport retry. Keep a partial response out of completed history and final documents. Do not change the product policy for switching models after visible output in this refactor.

**Validation:** Run `mise run test -- src/features/document-translation/local-text-job.test.ts` before and after each local change. A missing warning, unexpected call or repeated completed part fails the case. Run `mise run test -- src/features/quick-translate/translate.test.ts src/features/document-translation/private-translation.test.ts` to confirm normal and private behavior.

## Final Validation

- `mise run test -- src/framework/integrations/chain.test.ts src/modules/ai/runtime/client.test.ts`: provider dispatch counts, terminal failures, cancellation and stream inactivity deadlines remain correct.
- `mise run test -- src/features/document-translation/session.test.ts src/features/document-translation/agent/recovery.test.ts`: poll the existing remote job, preserve ready bytes and require confirmation for uncertain agent attempts.
- `mise run verify-fast` then `mise run test`: no failures or new skips.

## Failure Behavior

Never treat a timeout as proof that the provider did not process a request. A user cancellation wins over fallback. Do not turn a failed or truncated stream into a successful result.

## Privacy and Security

Use the current request and storage test boundaries. No live provider calls. Keep private request labels and body redaction. Do not expose raw provider exceptions or credentials to the UI or agent.

## Rollout Notes

Review the diagnostic change for mixed failures and all-unavailable chains in isolation. Commit without provider configuration or transport changes. Continue to [Phase 6](2026-12-15-translation-06-native-plan.md).

## Risks and Mitigations

Changing a generic chain to fit one feature would affect other integrations. Keep its semantics fixed and put only the preset decision in the executor. If an existing test requires another request sequence, stop and report the conflict instead of weakening the assertion.

**Open Questions:** None for this scope. A change to fallback after visible output requires a separate product decision.
