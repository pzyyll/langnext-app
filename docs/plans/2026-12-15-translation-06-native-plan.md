# Implementation Plan

**Goal:** Phase 6 (P2). Check the native boundary and require measurements before moving more work to Rust.

**Inputs:** [Phase 4](2026-12-15-translation-04-resources-plan.md), [Phase 5](2026-12-15-translation-05-recovery-plan.md) and the existing native tests.

**Assumptions:** No current measurement identifies a TypeScript bottleneck. This phase can end with no code change. The Windows Effect microbenchmark does not measure document processing, OCR or bridge cost.

**Architecture:** TypeScript owns user actions, language and model selection, cancellation decisions, retry policy and progress. Rust owns document parsing, byte encoding, native handles, OCR inference and image composition. Keep provider calls on the existing HTTP path.

**Tech Stack:** NSH, TypeScript, Rust, Cargo integration tests through mise. No new benchmark package.

---

## File Map

| Boundary | Inspect | Existing validation |
| --- | --- | --- |
| Document bridge | `src/features/document-translation/platform.ts`, `ext/langnext-native/src/local_document/mod.rs` | `src/features/document-translation/agent/run.test.ts`, `ext/langnext-native/tests/local_document.rs` |
| OCR and composition | `src/features/image-translation/platform.ts`, `ext/langnext-native/src/paddle_ocr.rs`, `ext/langnext-native/src/image_translation.rs` | `src/features/image-translation/session.test.ts`, `ext/langnext-native/tests/paddle_ocr.rs` |
| Job timing, only if a slow operation is reported | `src/features/document-translation/local-text-job.ts`, `src/features/image-translation/session.ts` | Existing job and session suites. Use a local profiler on the reported operation. |

No planned production edits. Report the decision with the measurements. Do not add telemetry, an always-on profiler or a new bridge API.

## Seams

- `LocalDocumentNative.prepare/render/release`: segment order, format preservation, invalid translations and stale handles.
- `PaddleOcrRuntime` on supported systems: real recognition with supplied models. A session test cannot verify model inference.
- User action to completed result: distinguish time in TypeScript, the native call, model I/O and UI work. A cancelled client does not prove that native computation stopped.

## Tasks

### Task 1: Verify the existing split

**Seams:** The document and OCR boundaries above. **Outcome:** identify what ran on the real host and which cases remain unverified.

**Files:** Inspect the first two rows of the file map. Do not edit working code to force a failing test.

- [ ] Reuse matching Phase 4 and 5 results on the same revision. Otherwise run `mise run test-native -- --test local_document`. Verify the TXT, Markdown and DOCX cases, invalid segment sets and stale handles. A filter that executes no tests is not a pass.
- [ ] Run `mise run test -- src/features/document-translation/agent/run.test.ts --filter "real native parser"`. Expect the two paragraphs in source order through the NSH bridge. This is a correctness test, not a benchmark.
- [ ] Run `mise run test -- src/features/image-translation/session.test.ts`. Expect one composition for a successful image and none for a cancelled or replaced run. This covers orchestration, not native image quality.
- [ ] On Windows or macOS with verified PP-OCRv6 Small assets already configured in `LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR`, run `mise run test-native -- --test paddle_ocr paddle_ocr_real --ignored`. Confirm `paddle_ocr_real` executed and passed. Otherwise report the missing platform or assets. Do not download models as part of this phase.

**Validation:** Report test names, platform, revision and skipped native capabilities. If a correctness test fails, isolate it before measuring performance. Any fix needs a separate red/green case at the failing boundary.

### Task 2: Decide whether work should cross the bridge

**Seam:** The reported user operation. **Outcome:** keep the current split, request missing evidence, or propose one measured change.

**Files:** Inspect only the affected row of the file map. No code changes in this task.

- [ ] If no reproducible slowdown, resource issue or missing platform capability exists, stop. Record "Keep the current boundary; no demonstrated reason to move work." Do not infer that the app meets an unmeasured performance target.
- [ ] For a reported slowdown, record the operation, public fixture, input size, OS, hardware, revision, build mode and observed delay. Use `mise run dev` to reproduce with a local fixture. Do not send source material to a provider or spend money without approval. Stop if the workload needs unavailable inputs.
- [ ] Profile the affected stage, not the Cargo build or test process. Separate preparation, local computation, bridge transfer, provider wait, rendering and history writes where the trace permits. Report combined time if a trace cannot distinguish two stages. Do not claim native CPU time from an awaited call alone.
- [ ] Separate cold startup from repeated runs. Use the same fixture, settings and build profile. Record one cold run and five warm samples with their median and range. Include retained memory or UI stalls only when measured. Treat these counts as a sampling procedure, not a performance budget.
- [ ] Keep network latency and business rules in TypeScript. If bridge transfers dominate, first examine duplicate data transfers. If local CPU work dominates or a native resource needs direct control, identify one bounded operation. Specify its inputs, outputs, failure paths, cancellation and resource owner before proposing a migration.

**Validation:** Provide the reproduction command and measurements or the explicit reason no measurement was possible. If no local bottleneck is isolated, do not propose a Rust rewrite.

## Final Validation

Report one row per investigated operation: revision, platform, test coverage, measurement, limitation, decision and next action. With no edits, no extra build is required. Do not repeat a passing check on an unchanged revision.

A future migration requires separate approval and a focused plan. First reproduce the issue at the public boundary. Freeze output and cancellation behavior with tests. Compare the same workload before and after. For a bridge change run `mise run verify-fast` and `mise run test`. Reject changes that lose correctness, alter billable calls or lack a demonstrated benefit.

## Failure Behavior

Do not substitute mock results for missing native models. An unavailable measurement is not a pass. Retain the current implementation until the evidence supports a change.

## Privacy and Security

Use repository fixtures or approved non-sensitive inputs. Record timings, counts and sizes only. Do not collect document content, images, prompts, credentials or personal file paths in traces.

## Rollout Notes

No release, dependency, storage, packaging or deployment change. Keep Effect outside the application. Revisit it only if multiple features require the same complex scheduling or cleanup behavior that the small helpers cannot express.

## Risks and Mitigations

Headless tests and development hosts do not establish release performance. Match the reported build mode before making a performance claim. A release-only issue requires a comparable release measurement.

**Open Questions:** None for the assessment. Any migration is a separate decision.
