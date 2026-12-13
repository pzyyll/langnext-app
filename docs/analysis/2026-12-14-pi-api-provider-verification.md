# Pi API Provider Refactor & OpenCode Go Verification Report

This report records the verified implementation commits, test evidence, OpenCode Go routing matrix, architectural boundary checks, and unverified/skipped items for the 7-stage plan in [docs/plans/2026-12-14-pi-api-provider-plan.md](file:///F:/workspace/labs/langnext/docs/plans/2026-12-14-pi-api-provider-plan.md).

## Stage-by-Stage Delivery and Red/Green Summary

| Stage | Commit | Scope | Recorded Baseline / Final Check Evidence |
| --- | --- | --- | --- |
| 1. Native `Api` IDs | `044a7516` | `refactor(ai): unify protocol IDs on native Pi Api values` | Replaced legacy protocol IDs with native `@earendil-works/pi-ai` `Api` identifiers. Historical Stage 1 targeted check counts were not separately archived outside git history; full final post-edit suite covers the same paths below. |
| 2. Persisted `api` Fields | `31c9e55c` | `refactor(ai): unify persisted channel/model api fields and consumers` | Unified channel and model `api` fields across storage, presets, discovery, and consumers. Covered by final `mise run verify-fast` and `mise run test`. |
| 3. Split Discovery / Probe / Generation | `15e9db41` | `refactor(ai): split model discovery and connection test from generation APIs` | Separated catalog discovery and `testConnection` probes from generation APIs (`deepseek-v4`/Chat/Messages preservation). Covered by final `client.test.ts` (68/68) and `channels.test.tsx` (45/45). |
| 4. Provider Factory & Catalog Policy | `4b48112b` | `refactor(ai): bind Pi provider factories to definitions and unify validation` | Bound Pi provider factories (`createPiProvider`), `modelApiInitialization`, and catalog mapping validation to `ProviderDefinition`. Covered by final `registry.test.ts` and `client.test.ts`. |
| 5. Remove Legacy Protocol Layer | `bdba0ce4` | `refactor(ai): remove legacy protocol layer and keep executable bindings` | Stage 5 check run recorded `verify-fast` (510 files) and 14 suites passing (`ui/registry.test.ts` 4/4, `gemini-interactions/pi-api.test.ts` 5/5, `framework/integrations/registry.test.ts` 7/7, `modules/ai/runtime/registry.test.ts` 8/8, `ai-setup.test.ts` 4/4, `client.test.ts` 67/67, `channels.test.tsx` 45/45, `models.test.tsx` 18/18, `agent/model.test.ts` 17/17, `translate.test.ts` 21/21, `discovery.test.ts` 5/5, `host-models.test.ts` 2/2, `detect.test.ts` 31/31, `presets.test.tsx` 31/31). Final re-verification also passed `git grep` residual audit (`0` runtime hits). |
| 6. Multi-API Dispatch & Session Propagation | `53ae2b9a` | `feat(ai): support multi-API factory routing and session propagation` | Red reproduction: `src/modules/ai/runtime/pi-model.test.ts:615:58` failed with `expected null to be "sess-same-channel"` before multi-API factory dispatch and session forwarding were implemented. Green run recorded `verify-fast` (510 files) plus `pi-model.test.ts` (14/14), `pi-fetch.test.ts` (8/8), `translate.test.ts` (22/22), `local-text-job.test.ts` (9/9), `agent/recovery.test.ts` (9/9), and `agent/model.test.ts` (17/17). |
| 7. OpenCode Go Registration, Icon & Acceptance | `8882e1f6` | `feat(ai): register opencode-go provider and verify routing` | Red reproduction: `mise run test-file -- src/features/models/models.test.tsx --filter "OpenCode Go"` failed (`2 failed`: `no pressable view matches id:provider-preset-opencode-go` in English and `zh-CN`). Pre-icon run after runtime edits passed `client.test.ts` (68/68), `model.test.ts` (18/18), `recovery.test.ts` (10/10), `translate.test.ts` (23/23), `models.test.tsx` (20/20), and `pi-ai-opencode.test.ts` (1/1). Wired `assets/icons/opencode.svg` (`markStyle: "brand"`) and executed final post-edit offline and Windows desktop checks below. |

## OpenCode Go Routing and Session Matrix (Offline Verification)

All entries below were exercised against mocked HTTP handlers (`fetchImpl` / NSH network boundary) after registration without real network calls or live credentials. Paths are shown without scheme/credentials.

| API | Sanitized Request Path | `x-opencode-session` | Same-Task Consistency | Call Outcome |
| --- | --- | --- | --- | --- |
| `openai-completions` | `/inference/go/openai/v1/chat/completions` | Present (non-empty) | Same opaque ID reused across 429 fallback and start/resume; isolated across tasks | Pass (`Go Chat OK` / translation text; 429 fallback tested) |
| `openai-responses` | `/inference/go/openai/v1/responses` | Present (non-empty) | Preserved when task ID / caller ID applies (`model.test.ts`, `client.test.ts`) | Pass (`Go Responses OK`; prompt-budget clamped `max_output_tokens`) |
| `anthropic-messages` | `/inference/go/anthropic/v1/messages` | Present (non-empty) | Propagated cleanly after stripping Pi `applyAuth` pre-injection | Pass (`Go Messages OK`; `x-api-key` auth) |
| `google-generative-ai` | `/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse` | Present (non-empty) | Propagated cleanly on official Go factory stream | Pass (`Go Google OK`; `x-goog-api-key` auth) |
| `anthropic-messages` (explicit override on `deepseek-v4.1-flash`) | `/inference/go/anthropic/v1/messages` | Present (`sess-go-override`) | Explicit session ID preserved without copying original chat payload flags | Pass (`Go Messages OK`; `model: "deepseek-v4.1-flash"`, `max_tokens: 2048`) |
| `openai-responses` (manual model `manual-custom-go`) | `/inference/go/openai/v1/responses` | Present (`sess-go-manual`) | Enters official Go factory even for uncataloged manual IDs | Pass (`Go Responses OK`) |
| All 4 APIs on custom non-official root (`https://relay.example.test/go` and pre-suffixed bases) | `/go/openai/v1/chat/completions`, `/go/openai/v1/responses`, `/go/anthropic/v1/messages`, `/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse` | Absent (`null`) | Not forwarded (direct Pi binding; pre-injected header stripped even though `provider === "opencode-go"`) | Pass (`Relay Chat OK`, `Relay Responses OK`, `Relay Messages OK`, `Relay Google OK`; suffix appended once) |

## Evidence by Execution Environment

### 1. Offline Verification (Post-Final Edit)

Executed serially after the final code/asset edit (`opencode.svg` wiring in `presentation.ts`):

- `mise run verify-fast` — exited `0`:
  - `format-check`: passed (`512` files).
  - `lint` (`oxlint` + `clippy`): passed.
  - `nsh check`: passed (`langnext-native` check + dev build + TypeScript check).
- `mise run test` — exited `0`:
  - `mise run test-native` (`cargo test` in `ext/langnext-native`): `182` passed, `0` failed, `14` `#[ignore]` across 8 test targets (`src/lib.rs`: 139 passed / 12 ignored; `agent_database`: 3 passed; `document_files`: 2 passed; `image_translation`: 8 passed / 1 ignored; `local_document`: 12 passed; `paddle_ocr`: 1 passed / 1 ignored; `quick_translate_input`: 12 passed; `screen_capture`: 5 passed; doc-tests: 0 tests).
  - `node --test .mise/scripts/*.test.mjs`: `22` tests, `22` passed, `0` failed, `0` skipped.
  - `nsh test .`: `1549` tests, `1535` passed, `0` failed, `14` skipped (`5m 9s`). Every skipped entry is one of the 14 `#[ignore]` Rust tests above; `0` JS/TS tests were skipped (`1325` `src/` tests, `28` root `App*.test.tsx` tests, and `182` Rust tests passed).
  - Confirmed executed and passing in the `1535` total:
    - AI runtime & routing isolation: `client.test.ts` (`68`), `pi-model.test.ts` (`14`), `pi-fetch.test.ts` (`8`), `thinking-levels.test.ts` (`8`), `agent/model.test.ts` (`18`), `agent/pi-ai-opencode.test.ts` (`1`), `ui/registry.test.ts` (`4`), `gemini-interactions/pi-api.test.ts` (`5`), `framework/integrations/registry.test.ts` (`7`), `modules/ai/runtime/registry.test.ts` (`8`).
    - Registration, channels & presets UI: `ai-setup.test.ts` (`4`), `channels.test.tsx` (`45`), `models.test.tsx` (`20`), `presets.test.tsx` (`31`), `provider-settings.test.tsx` (`2`), `host-models.test.ts` (`2`), `logic.test.ts` (`12`), `storage.test.ts` (`7`).
    - Quick translate & document recovery: `quick-translate/translate.test.ts` (`23`), `quick-translate.test.tsx` (`106`), `popup.test.tsx` (`107`), `document-translation/agent/recovery.test.ts` (`10`).
    - OCR, dictionary & language detection: `ocr/recognize.test.ts` (`30`), `ocr/layout.test.ts` (`9`), `ocr/settings.test.ts` (`7`), `integrations/ocr/channels/channels.test.ts` (`13`), `integrations/ocr/vendor/{baidu,google-cloud}.test.ts` (`12`, `8`), `dictionary/dictionary.test.ts` (`34`), `settings/local-dictionary.test.tsx` (`25`), `integrations/dictionary/channels/{channels,local}.test.ts` (`14`, `11`), `language-detection/{detect,resolve,settings}.test.ts` (`31`, `6`, `15`).

### 2. Windows Desktop Verification (`--target windows`)

- Command `mise run test-file -- src/features/models/models.test.tsx --target windows --filter "OpenCode Go"` initially failed with Windows `os error 5` (Access Denied replacing `target/debug/nsh-app-langnext-native-windows-host.exe`) because an existing `nsh` dev host instance (`PID 30164`, running since `2026/12/14 03:49:36`) already locked that binary.
- Re-running the same command with `CARGO_TARGET_DIR="F:\workspace\labs\langnext\target\windows-test"` succeeded without closing the running dev instance:
  - Built `langnext-native` and `nsh-app-langnext-native-windows-host`.
  - Executed `2 tests: 2 passed, 0 failed` (`9m 1s`) in real Windows windows:
    - `models: OpenCode Go imports built-in models with native APIs at zero HTTP and preserves user edits across reload` (`17.9s`)
    - `models: OpenCode Go renders cleanly in zh-CN light and dark themes at minimum viewport` (`8.1s`) — verified English and `zh-CN` labels, light/dark themes, minimum `720x520` viewport bounds, and rendered UI with `assets/icons/opencode.svg`.

### 3. Live Network / Account Verification (Not Executed)

- Real-account probing with `OPENCODEGO_KEY` against live `https://opencode.ai/inference/go` endpoints was **not executed**. Per project/task scope, automated verification ran strictly offline with injected HTTP mocks (`fetchImpl` / NSH network mocks) and no billing calls were issued; `.env` was neither read nor passed to tests. Upstream OpenCode Go account quota, live model availability, and remote HTTP status behavior remain unverified.

## Architectural Boundary Audit

- `git grep -nE 'ProtocolId|ProtocolDefinition|registerProtocol|allowedProtocolIds|catalogProtocolId|sourceAdapterId|apiTypeOverride|openai-compatible|gemini-v1beta' -- src` returned only two negative property-absence assertions in tests (`channels.test.tsx:2261`, `logic.test.ts:243`), confirming zero legacy protocol runtime or schema definitions remain in `src/`.
- `git grep -n 'opencode-go' -- src` confirmed `"opencode-go"` appears only in [src/modules/ai/providers/opencode-go/definition.ts](file:///F:/workspace/labs/langnext/src/modules/ai/providers/opencode-go/definition.ts), [src/modules/ai/providers/opencode-go/presentation.ts](file:///F:/workspace/labs/langnext/src/modules/ai/providers/opencode-go/presentation.ts), [src/integrations/ai/index.ts](file:///F:/workspace/labs/langnext/src/integrations/ai/index.ts), and test files (`0` `providerId === "opencode-go"` special-cases in shared runtime, quick translate, document recovery, or agent harness).

## Unverified / Skipped Summary

- **Skipped in offline test suite (`14` Rust `#[ignore]` tests):**
  - 6 Win32 selection UI-automation tests (`selection_text::desktop_tests::*`)
  - 2 Win32 screen capture overlay tests (`screen_capture::windows::tests::*`)
  - 4 semantic sentence-alignment model tests (`sentence_alignment::semantic::tests::*`)
  - 1 manual image-composition test (`image_translation::writes_a_menu_comparison_preview`)
  - 1 manual real PaddleOCR model test (`paddle_ocr::paddle_ocr_real`)
- **Unverified online:** Live OpenCode Go service behavior with a real `OPENCODEGO_KEY`.
- **Not requested/run:** `mise run verify` full release packaging bundle build (dependencies and packaging configs were untouched; `verify-fast`, `test`, and `--target windows` UI verification were run).
