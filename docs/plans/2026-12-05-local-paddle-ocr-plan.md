# Implementation Plan: Local PaddleOCR

**Goal:** Add a built-in Windows OCR channel that recognizes images on the device. Download its model files only when the user presses **Download model** in the channel settings.

**Inputs:** The PaddleOCR integration proposal and Langnext at `bf24e9a`. The [OCR registry](../../src/integrations/ocr/index.ts) and [settings host](../../src/features/settings/capability-section.tsx) already support built-in channels. The [OCR chain](../../src/features/ocr/recognize.ts) already serves screen capture and pasted images. The [sentence alignment downloader](../../src/features/quick-translate/alignment-model.ts) provides the existing pattern for manual downloads.

**Assumptions:** Start with Windows x64, CPU inference, and one PP-OCRv6 Small model set. Keep the current OCR channel order and fallback behavior. Do not change the translation or language detection flow.

**Architecture:** The app ships a channel definition, its download controls, and a Rust inference adapter. The settings action downloads a fixed set of files to the app data directory. The native adapter reads a verified set from disk, runs detection and recognition on a worker, and returns plain text to the existing OCR chain.

**Tech Stack:** NSH 0.8.0, TSX, Rust, [`oar-ocr` 0.11.2](https://github.com/GreatV/oar-ocr/blob/v0.11.2/Cargo.toml), the existing ONNX Runtime, and mise.

---

## Behavior Contract

| Event | Expected result |
| --- | --- |
| Start the app, add the channel, open its settings, or start OCR | Do not download model files. Adding the channel with no files leaves it unconfigured and disabled. Opening its settings checks local files only. |
| Press **Download model** | Download the three files as one operation. Show the total size before download, byte progress and **Cancel** during download, and **Ready** after verification and installation. A second press must not start a second transfer. |
| Cancel, leave the detail view during download, or fail to install | Do not publish an incomplete set or enable the channel. Clean up staging files. On failure, show an error and a retry action. |
| Install the first verified set | Save its revision through the existing settings host. The existing OCR policy enables the channel on its first successful save. Preserve channel order and the state of all other channels. |
| Re-add the channel with verified files already present | Offer to use the installed model without a new download. Removing the channel removes its settings, not its model files. Do not change a previously configured channel's enabled state when repairing its model files. |
| Run OCR with PaddleOCR enabled | Use the existing PNG validation and delivery path for screen capture and pasted images. Return text in reading order or `no_text`. Do not open a server, upload the image, or fetch assets from the inference path. |
| Run OCR after files become missing or corrupt | Mark the channel unavailable, with recovery through its settings. Do not load a partial set or download a replacement automatically. |

Do not add a plugin loader, Python, a standalone OCR process, GPU settings, model choices, automatic updates, PDF processing, document layout, or orientation models. Do not bundle model files in the repository or the app package.

## Model Files

Use the flat files from the [OAR OCR v0.7.0 release](https://github.com/GreatV/oar-ocr/releases/tag/v0.7.0). This is the asset release, not the runtime crate version. Pin each URL, size, and SHA-256 from the [release metadata](https://api.github.com/repos/GreatV/oar-ocr/releases/tags/v0.7.0) in the native manifest. The two ONNX digests match the official PaddlePaddle [detection](https://huggingface.co/api/models/PaddlePaddle/PP-OCRv6_small_det_onnx/tree/main?expand=true) and [recognition](https://huggingface.co/api/models/PaddlePaddle/PP-OCRv6_small_rec_onnx/tree/main?expand=true) files.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `pp-ocrv6_small_det.onnx` | 9,880,512 | `d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e` |
| `pp-ocrv6_small_rec.onnx` | 21,159,378 | `5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634` |
| `ppocrv6_dict.txt` | 74,947 | `b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d` |

Total: **31.1 MB** (31,114,837 bytes). The [PaddleOCR model guide](https://www.paddleocr.ai/main/en/version3.x/algorithm/PP-OCRv6/PP-OCRv6.html) lists Japanese for Small but not Tiny. Test Simplified Chinese, Traditional Chinese, English, and Japanese on desktop samples rather than treating upstream benchmark results as Langnext results.

## File Map

| Change | Path | Responsibility |
| --- | --- | --- |
| Add | `ext/langnext-native/src/paddle_ocr.rs` | Native model manifest, local readiness, installation, and worker-backed OCR exports. |
| Update | `ext/langnext-native/Cargo.toml`, `ext/langnext-native/Cargo.lock`, `ext/langnext-native/src/lib.rs` | Add the Windows-only library and register `PaddleOcrNative`. |
| Add | `ext/langnext-native/src/model_files.rs` | Share bounded writes and file verification with sentence alignment. Keep the two installers' publish rules separate. |
| Update | `ext/langnext-native/src/sentence_alignment/semantic.rs` | Use the shared file helpers without changing sentence alignment behavior or storage. |
| Test | `ext/langnext-native/tests/paddle_ocr.rs`, `ext/langnext-native/tests/fixtures/paddle-ocr/` | Test native model loading and installation with small PNG fixtures. Do not commit model files. |
| Add | `src/services/model-download.ts`, `src/platform/paddle-ocr-native.ts` | Share streaming downloads and adapt the native OCR exports to the channel contract. |
| Update and test | `src/features/quick-translate/alignment-model.ts`, `src/features/quick-translate/alignment-model.test.ts`, `src/services/model-download.test.ts` | Preserve the existing alignment behavior and test the shared download boundary. |
| Add and register | `src/integrations/ocr/channels/paddle.tsx`, `src/integrations/ocr/index.ts` | Define the credential-free channel and its settings. Reuse the existing collection and settings host. |
| Test | `src/features/ocr/recognize.test.ts`, `src/features/settings/settings.test.tsx` | Cover chain behavior and the settings download flow through their public interfaces. |
| Update | `locales/en.yml`, `locales/zh-CN.yml`, `DESIGN.md`, `docs/license.md` | Localize all labels and errors, record the settings motion, and record third-party attributions. |

## Test Seams

- **Native recognition:** `PaddleOcrRuntime::open` and `recognize` take verified local files and PNG bytes. Observe text, empty results, or a classified error. `PaddleOcrNative` exposes this behavior to TSX without accepting arbitrary model paths from the UI.
- **Installation:** The native installer accepts a fixed file ID and bounded chunks. `createModelDownload` receives an install port and the existing HTTP test injection. Observe whether a complete set is published and whether any transfer starts without an explicit command.
- **OCR chain:** `checkOcrReadiness` and `recognizeScreenshot` are the public feature entry points. Observe outcomes, cancellation, and whether a later channel runs.
- **Settings:** Start from **Settings → OCR**. Observe actions, progress, recovery, and the channel's enabled state through the existing settings UI.

Before writing tests, confirm these seams. In each task, add one behavior test, observe an assertion failure, and implement the smallest change that makes it pass. Run the same command for Red and Green. An import or compilation error is not a Red result. Use test doubles only at the existing HTTP or native host boundaries.

## Tasks

### 1. Prove Native CPU Recognition

**Seam:** Native recognition.

- [ ] **Red:** In `ext/langnext-native/tests/paddle_ocr.rs`, load the three real model files from a test-only directory and recognize a checked-in PNG with three known lines in English, Chinese, and Japanese. Expect the text in order. Add a Traditional Chinese sample, a blank image, and an invalid PNG. Keep the real-model test opt-in: mark it ignored by default and require `LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR` in the test. Supply the files manually for this test; never download them in a test or build script.
- [ ] **Green:** Add `oar-ocr` with default features off under the Windows dependencies. Use the [PP-OCRv6 Small preset](https://github.com/GreatV/oar-ocr/blob/v0.11.2/docs/usage.md) with explicit local paths. Create the runtime lazily on a native worker and reuse it. Decode PNG bytes in memory with a dimension and allocation limit before inference. Do not add a screenshot file or a text log. Keep the existing OCR byte limit and result types.
- [ ] **Gate:** Run `mise exec -- cargo tree --manifest-path ext/langnext-native/Cargo.toml -i ort` on Windows. Check that the resolved `ort` version remains the one used by sentence alignment (`2.0.0-rc.15` at the plan baseline). Build a Windows package to check native linking. After the settings action is wired, use the package check below to confirm that the engine loads on a clean host without a separate ONNX Runtime, PaddlePaddle, or Python installation. If the build needs a second runtime or a dependency upgrade, stop and report the constraint before adding more dependencies.

**Red/Green:** With the test model directory set, run `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml --test paddle_ocr paddle_ocr_real -- --ignored`. Red: valid model files do not produce the expected text. Green: the real model reads the fixture lines in order, returns no text for a blank PNG, and rejects an invalid PNG.

### 2. Install the Model Set on Explicit Request

**Seam:** Installation.

- [ ] **Red:** Test a transfer with an incomplete or wrong-digest file. Readiness must stay false, even when earlier files pass verification. Add a valid set, cancellation, a failed write, and retry. Verify that `checkInstalled` never sends a request and concurrent `download` calls start only one transfer.
- [ ] **Green:** Extract the shared streaming, progress, and cancellation logic from `alignment-model.ts` to `src/services/model-download.ts`. Keep sentence alignment as a caller with its current behavior. Use `createHttpFetch` with `logBodies: false` for model transfers. The OCR native installer writes only manifest files to a staging directory under the app data directory. Reject invalid file IDs, sizes, and offsets. Verify size and SHA-256 before publishing the complete set to `models/paddle-ocr/pp-ocrv6-small-v1/` on the same volume. Only that published directory can be ready. Preserve a usable installation on failure. Do not start a download when checking readiness.
- [ ] **Regression:** Run the existing sentence alignment download tests with `mise exec -- nsh test src/features/quick-translate/alignment-model.test.ts`.

**Red/Green:** Run `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml --test paddle_ocr paddle_ocr_install` and `mise exec -- nsh test src/services/model-download.test.ts`. Red: the failed or cancelled transfer makes a set ready, or a passive check sends a request. Green: only a user-started and fully verified transfer can publish a new set.

### 3. Wire PaddleOCR into the Existing Chain

**Seam:** OCR chain.

- [ ] **Red:** Set up PaddleOCR as the only enabled channel with a ready native runtime. Expect both readiness and recognized text through the existing feature entry points, with no HTTP requests. Then test missing files, a native timeout, and cancellation. With a cloud channel enabled after PaddleOCR, expect fallback on unavailable or failed, but not after recognized text, no text, or cancellation.
- [ ] **Green:** Register `paddle` as a credential-free configurable channel. Use the installed model revision as its only configuration value. Implement readiness and execution in the channel definition through `src/platform/paddle-ocr-native.ts`. Recheck local availability when recognition starts so a model removed after readiness does not run. Use the existing OCR timeout and abort signal. If the library cannot interrupt a running call, discard its late result and bound native work to one active job. Do not add unbounded queues. Map unsupported hosts, missing assets, timeout, and engine errors to existing outcomes and localized messages.

**Red/Green:** Run `mise exec -- nsh test src/features/ocr/recognize.test.ts --filter "PaddleOCR"`. Red: the registered channel cannot return the expected outcome, or the wrong fallback runs. Green: the local channel follows the existing OCR chain rules and never sends a request itself.

### 4. Add the Download Action to OCR Settings

**Seam:** Settings.

- [ ] **Red:** Add PaddleOCR in **Settings → OCR** on Windows. Expect no transfer until **Download model** is pressed. After a valid transfer, show **Ready** and save the binding. Cover cancel, retry, reopening with installed files, and a save failure after a successful download. A retry of that save must not download the files again.
- [ ] **Green:** Add the controls to `paddle.tsx` with the existing Button, Progress, and Badge components. Use `settingsSave: "automatic"` and the host's `onChange` to save the model revision only after verification. Cancel a pending transfer when the detail view closes. On non-Windows hosts, do not offer a download. Add short recovery text and one notice about cloud OCR fallback. Add all labels and accessibility names through `t()` in both locales. Record the motion inventory in `DESIGN.md` before editing the view.

**Red/Green:** Run `mise exec -- nsh test src/features/settings/settings.test.tsx --filter "PaddleOCR"`. Red: no download action exists, or the channel downloads or enables at the wrong time. Green: the user controls the transfer and sees the states in the behavior contract.

## Privacy and Security

- The model download sends only HTTPS GET requests to the pinned asset URLs. The PaddleOCR channel makes no network request during recognition. Do not log PNG bytes or recognized text in the new path.
- The existing chain can upload an image to another enabled OCR channel if PaddleOCR fails or is unavailable. To keep images on the device, enable only PaddleOCR. Do not silently change existing channel priorities or disable existing channels.
- Local OCR does not make translation local. The [Quick Translate session](../../src/features/quick-translate/session.ts#L1473) passes the result to language detection and translation under the existing rules. The text can still go to an enabled online service.

## Final Validation

- Run `mise run verify`. Expect format, lint, type checks, tests, and the release build to pass. Regular tests and builds must not download OCR model files.
- Run `mise exec -- nsh test src/features/settings/settings.test.tsx --target windows --filter "PaddleOCR"`. Check keyboard focus, progress, cancellation, retries, and light and dark appearance on Windows, including reduced motion.
- Run `mise run package -- --target windows`. On a clean Windows x64 installation, add PaddleOCR without network access and confirm there is no automatic transfer. Connect the network, download from settings, and confirm all three files install. Disable other OCR channels, disconnect the network, and restart. Check screenshot OCR and PNG paste with the real models. Record first and subsequent recognition times, package size change, and the result of an OCR attempt after corrupting a test copy of one asset. The app must report a repair path, not download on its own.
- Record third-party attribution and verify that neither the installer nor the repository contains model files. Keep existing settings and model directories intact. No storage migration is planned.

## Risks and Open Questions

- Model sizes and upstream APIs are verified. Windows build compatibility, clean-host runtime loading, and latency have not been measured in Langnext. Task 1 and the package test are required before shipping.
- If the requirement expands to prevent the recognized text from leaving the device, define a separate Quick Translate policy. This plan covers local OCR only.
