# Implementation Plan

**Goal:** Phase 1 (P0). Give Quick Translate, image translation, local documents and the document agent one preset executor that does not depend on a feature.

**Inputs:** The agreed architecture principles and `main` at `f2428951`. Start here for all six phases.

**Assumptions:** Keep visible behavior, stored data, provider requests and language keys unchanged in this phase. The Effect spike stays on its branch.

**Architecture:** A feature session owns the user operation. A small adapter connects saved settings to the shared executor. The executor uses the existing AI and translation clients, not UI state or a service container.

**Tech Stack:** TypeScript, NSH, `nsh/test`, existing provider clients, mise.

---

## Delivery order

| Phase | Priority | Prerequisite | Exit condition |
| --- | --- | --- | --- |
| 1. Shared executor (this file) | P0 | None | No caller imports Quick Translate to execute a preset. |
| [2. Typed outcomes](2026-12-15-translation-02-outcomes-plan.md) | P0 | 1 | Each caller distinguishes success, cancellation and failure. |
| [3. Task lifetime](2026-12-15-translation-03-lifecycle-plan.md) | P1 | 2 | Replaced work cannot publish results or stop its replacement. |
| [4. Resource ownership](2026-12-15-translation-04-resources-plan.md) | P1 | 3 | A cancelled document cannot leak a handle or release a new one. |
| [5. Failure and recovery](2026-12-15-translation-05-recovery-plan.md) | P1 | 2; apply after 4 to avoid overlapping edits | A failure keeps its cause. Each feature owns its retry decision. |
| [6. Native boundary](2026-12-15-translation-06-native-plan.md) | P2 | 4 and 5 | Evidence supports keeping or revisiting the TS/Rust boundary. |

Use the order above. Each phase must leave the application usable. Do not add a runtime, a global task manager, a generic result library or a second HTTP path. Do not merge the spike, change persisted formats or add automatic paid requests.

For each phase, confirm the listed public test boundaries before implementation. Use `/tdd`: run one failing case, make it pass, then continue. For a move with no behavior change, run the same existing tests before and after. Do not break working code to produce a failure. Check that each command ran the intended tests. Stop on an unrelated failure and record it separately.

Commit only the completed phase locally after its checks pass. Record the commit, checks, skipped cases and next phase in the handoff. Do not push. If a phase fails its exit condition, keep the last passing boundary and do not start a dependent phase.

## File Map

- Create `src/modules/translation/types.ts` for preset data and execution contracts. Move the runtime preset types from `src/features/presets/types.ts`. Keep editor, storage and validation types there. Re-export the moved types from that file for its existing callers.
- Move `SavedModelRequestResolution` from `src/features/models/store.ts` to `src/modules/ai/runtime/client.ts` next to `AiClientInput`. Keep a type re-export in the store. Do not change the model resolver or drop `modelFacts`.
- Create `src/modules/translation/execute.ts` for `createPresetTranslator`, `resolvePresetTemplate` and the prompt renderer. Move logic from `src/features/quick-translate/translate.ts`. Remove the old implementation after the last caller moves.
- Create `src/features/presets/translate.ts` for the configured `translateWithPreset` function. Bind the existing model store, `src/features/presets/store.ts` and `src/features/presets/google-cloud-usage.ts` here only.
- Create `src/modules/translation/execute.test.ts` for isolated executor tests. Keep the existing saved-preset integration tests in `src/features/quick-translate/translate.test.ts` with their relative app entry.
- Modify the caller files in Task 2. No native, locale, manifest or dependency changes.

## Seams

- `createPresetTranslator(defaults)(input, options?)`: supplied settings produce the correct request and outcome without reading app stores. This does not test store setup.
- `translateWithPreset(input, options?)`: real saved settings select the right engine and privacy mode. Existing NSH tests intercept requests, not the production encoder.
- `resolvePresetTemplate`: a missing override resolves to the saved default for callers that select templates.

## Tasks

### Task 1: Execute a saved preset without a feature import

**Seam:** `createPresetTranslator`. **Outcome:** one implementation serves both injected and saved settings.

**Files:** The new module, its test, both type sources and the adapter in the file map. Modify `src/features/quick-translate/translate.ts` during the move.

- [ ] **Red:** In `src/modules/translation/execute.test.ts`, provide a model resolver and use the existing `streamText` option. Use two model IDs with the first unavailable. Assert one call with the second model key, the resolved language pair and the selected template. Assert the returned local model ID, not the remote key.
- [ ] **Green:** Introduce the type contracts and factory. Supply defaults for `resolveModelRequest`, `readDeepLCredential`, `readDeepLXToken`, `readGoogleCloudCredential`, `recordGoogleCloudUsage` and `countUsageCharacters`. Keep reads lazy. Use the existing per-call overrides when supplied. An omitted option must not erase a default.
- [ ] Move the five engine paths, one-pass template substitution, back-translation prompt and AI request options without rewriting them. Preserve per-model thinking, output limits, stream callbacks, timeout, signal and opaque session ID. Count Google Cloud usage once after success, in Unicode code points.
- [ ] Bind the factory once in the preset adapter. Route existing calls through it during the move. Keep only one copy of each implementation. Do not import `src/features` or `src/app` in the new module.

**Validation:** Run `mise run test -- src/modules/translation/execute.test.ts` before and after. First the new public entry is missing. Then the second model alone receives the request. Run `mise run test -- src/features/quick-translate/translate.test.ts src/features/presets/google-cloud-usage.test.ts` before the move and after binding. Both suites must stay green.

### Task 2: Move all consumers to the new boundary

**Seams:** `translateWithPreset` and `resolvePresetTemplate`. **Outcome:** consumers no longer depend on the Quick Translate implementation.

**Files:** Change only imports and the associated type references in this table. All paths are relative to `src/features/`.

| Directory | Files |
| --- | --- |
| `quick-translate/` | `session.ts`, `preferences.ts`, `popup.tsx`, `translate.test.ts`, `__tests__/translate-app.tsx`, `__tests__/popup-harness.tsx` |
| `image-translation/` | `platform.ts`, `session.ts`, `session.test.ts` |
| `document-translation/` | `local-text-job.ts`, `private-translation.test.ts`, `agent/run.ts`, `agent/recovery.ts` |

- [ ] **Baseline:** Run the tests below. Check ordinary and private calls, duplicate cards, back-translation and agent authorization.
- [ ] Import the configured function from `src/features/presets/translate.ts`, pure template selection from `src/modules/translation/execute.ts` and execution types from `src/modules/translation/types.ts`. Keep store wiring out of the sessions.
- [ ] Retire `src/features/quick-translate/translate.ts` as part of the move. Do not leave a compatibility wrapper. Preserve the existing integration test location and `open("./__tests__/translate-app.tsx")`.

**Validation:** Run `mise run test -- src/features/quick-translate/preferences.test.ts src/features/quick-translate/popup.test.tsx src/features/image-translation/session.test.ts src/features/document-translation/private-translation.test.ts src/features/document-translation/agent/run.test.ts` before and after. Expect unchanged results and request counts.

## Final Validation

- `git grep -n 'quick-translate/translate' -- src`: no stale module imports. Inspect any log labels separately.
- `git grep -nE '(features|app)/' -- src/modules/translation`: no feature or app imports. Check relative imports too.
- `mise run verify-fast` then `mise run test`: both pass. Review skips. No release build is necessary for a source-only move.

## Failure Behavior

A disabled preset, blank input or missing template sends no request. Cancellation stops the chain. Keep the old output shape until Phase 2. Do not change recovery policy here.

## Privacy and Security

Keep `privacy: "image"` and `privacy: "document"` at their existing call sites. Preserve private AI and non-AI transports, HTTP consent and credential lookup by reference. Use `createHttpFetch` and `createLogger` through existing clients. Do not log credentials or private text.

## Rollout Notes

Commit the move and its caller changes together. The commit must not require any data migration. Continue with Phase 2.

## Risks and Mitigations

A file move alone would make the executor import feature stores. The adapter prevents this. Do not replace `AiClientInput` with the similar integration route type: the two contracts carry model facts differently.

**Open Questions:** None.
