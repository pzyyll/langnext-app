# Implementation Plan

**Goal:** Phase 2 (P0). Give every preset caller the same three outcomes without changing transport or UI behavior.

**Inputs:** [Phase 1](2026-12-15-translation-01-module-plan.md), `ProviderErrorKind` and the current session, document and agent contracts.

**Assumptions:** Phase 1 has passed. The new contract is internal. Keep stored records, NSH view states and the document agent journal unchanged.

**Architecture:** Clients can throw `ProviderProtocolError`. The preset executor converts expected failures into data at one boundary. Consumers decide what to display, keep or retry. Ordinary utility functions still return plain values or promises.

**Tech Stack:** TypeScript discriminated unions, NSH, `nsh/test`, mise.

---

## File Map

- Modify `src/modules/translation/types.ts` and `src/modules/translation/execute.ts` for the result and its construction. Test `src/modules/translation/execute.test.ts`.
- Keep `src/modules/ai/contracts/errors.ts` as the source of provider categories. Do not create an application-wide error enum.
- Update the consumer and fixture files listed in Task 2. Keep `src/features/presets/translate.ts` as the configured entry point, not a result converter.

## Seams

- `createPresetTranslator` and `translateWithPreset`: the same business outcome has the same shape with or without privacy flags.
- `createQuickTranslateSession`, `createImageSession`, `createLocalTextJob` and the document agent tool: only a successful current operation can publish a completed translation.

## Tasks

### Task 1: Separate cancellation from failure

**Seam:** The executor returned by `createPresetTranslator`. **Outcome:** cancellation has no error payload or retry category.

**Files:** `src/modules/translation/types.ts`, `src/modules/translation/execute.ts`, `src/modules/translation/execute.test.ts`.

- [ ] **Red:** Start with an already aborted signal. Expect exactly `{ status: "cancelled" }` and zero credential, model and transport calls.
- [ ] **Green:** Replace `TranslateWithPresetResult` with the union below. Return the cancelled variant for an aborted signal or provider cancellation. Check again when an awaited dependency rejects after cancellation. Never classify a cancelled call as a network error.
- [ ] **Red / green:** Add one case at a time for a disabled preset, an unavailable model, a missing credential and an authentication failure. Check the stable category and safe localized message. Use the same category for private and ordinary requests. Remove the wrapper that strips `failureKind` for ordinary calls.
- [ ] Preserve the success fields for all five engines. Keep null identifiers where no model or template applies. Do not include the original exception, request, credential, endpoint or payload in the result.

```ts
type TranslationError =
  | { kind: "input" | "preset" | "credential" | "unavailable"; message: string }
  | { kind: "provider"; code: Exclude<ProviderErrorKind, "cancelled">; message: string };

type TranslateWithPresetResult =
  | { status: "success"; text: string; modelId: string | null; templateId: string | null }
  | { status: "cancelled" }
  | { status: "failed"; error: TranslationError };
```

Use `input` for blank source text, `preset` for disabled or incomplete presets, `credential` for missing or unreadable stored credentials, and `unavailable` when no model resolves. Use `provider` for classified request failures. Keep the existing localized fallback for an unclassified transport rejection; do not grant it a new fallback attempt. Do not catch arbitrary programming errors as business failures.

**Validation:** Run `mise run test -- src/modules/translation/execute.test.ts` for each red and green pair. The old result has `ok` and a boolean or lacks a category. The new result matches exactly. Do not commit a partial contract migration.

### Task 2: Migrate consumers without a second result model

**Seams:** Configured preset entry, feature sessions and document tool. **Outcome:** consumers narrow on `status`. Privacy affects transport, not error shape.

**Files and steps:** Paths below are relative to `src/features/`. Use each row as one test-first slice. Do not convert unrelated `ok` results such as language detection, file preparation or agent results.

| Consumer | Update | Test | Required behavior |
| --- | --- | --- | --- |
| Saved preset | `quick-translate/__tests__/translate-app.tsx` | `quick-translate/translate.test.ts` | The harness serializes the new outcome. Preserve localized errors, exact prompt, model key and thinking settings. |
| Forward and reverse cards | `quick-translate/session.ts`, `quick-translate/__tests__/popup-harness.tsx` | `quick-translate/popup.test.tsx` | A cancelled query ends without an error or history write. A failed stream keeps the visible partial text. A cancelled reverse translation closes only the reverse view. |
| Image regions | `image-translation/session.ts` | `image-translation/session.test.ts` | Cancellation stops composition. Preserve the existing dedicated cancelled view and the original image. A failure uses `error.message`. |
| Local paragraphs | `document-translation/local-text-job.ts` | `document-translation/local-text-job.test.ts`, `document-translation/private-translation.test.ts` | Read `error.code` only for a provider failure. Preserve limit handling, retry availability and charge warnings. Cancellation never offers retry. |
| Authorized segment | `document-translation/agent/run.ts` | `document-translation/agent/run.test.ts`, `document-translation/agent/recovery.test.ts` | Only success calls the journal completion path. Preserve failure recording, cancellation and the unknown-attempt confirmation rule. |

- [ ] **Red:** Update one boundary assertion or injected translation outcome in the row. Reproduce the old caller reading `ok`, `cancelled` or a string error. For already protected behavior, use the existing passing test as a guard.
- [ ] **Green:** Update that caller, then its remaining translation fixtures. Use an exhaustive switch or equivalent narrowing. Preserve the outer feature result type. Repeat with the next row.
- [ ] Remove old result constructors and casts. Do not return both shapes or make success fields optional to satisfy fixtures.

**Validation:** For each row run the matching command before and after its change. Expect a contract mismatch first, then the behavior in the table.

1. `mise run test -- src/features/quick-translate/translate.test.ts`
2. `mise run test -- src/features/quick-translate/popup.test.tsx`
3. `mise run test -- src/features/image-translation/session.test.ts`
4. `mise run test -- src/features/document-translation/local-text-job.test.ts src/features/document-translation/private-translation.test.ts`
5. `mise run test -- src/features/document-translation/agent/run.test.ts src/features/document-translation/agent/recovery.test.ts`

## Final Validation

Run `mise run verify-fast` then `mise run test`. Both must pass with no unhandled outcome or new skip. Search `git grep -n 'failureKind' -- src` for stale preset fields. Do not change unrelated error domains.

## Failure Behavior

An error is not a successful empty response. Preserve the existing feature checks for empty text. Never commit truncated text to history, a rendered document or the agent journal.

## Privacy and Security

Reuse existing `t()` keys. No branch may parse a localized string to choose recovery. Private requests must still redact endpoint and content. Do not log raw exceptions from credential readers.

## Rollout Notes

Commit the producer, consumers and fixtures together. No storage migration or fallback adapter is needed. Proceed to [Phase 3](2026-12-15-translation-03-lifecycle-plan.md).

## Risks and Mitigations

The image view currently represents cancellation as a special display state. Adapt the new domain outcome to that state. Changing UX or locale keys is not part of this contract change.

**Open Questions:** None.
