# Implementation Plan

**Goal:** Add an Images page next to Documents in the desktop sidebar. Import one image, recognize its text and line positions with the configured Baidu OCR channel, translate it with the selected preset, and compare the original with a new image in the same format.

**Inputs:** The requested image translation workflow and the supplied `rex-clipboard-4573.png` (empty workspace) and `rex-clipboard-4580.png` (completed comparison). Use the current Documents page for the shell, controls, density, and history conventions. The sample names, services, and results in the prototypes are not app data.

**First release:** Baidu is the only OCR provider for Images. Use its configured `general` or `accurate` operation. Keep other OCR channels and Baidu basic modes unchanged for screenshot OCR. Translation preset selection is independent of the OCR provider.

**Assumptions:**

- Accept one still PNG, JPEG, or WebP per run. Keep the source dimensions, orientation as displayed, and file format. Use PNG when the clipboard provides decoded pixels without a source format. Do not change the original file.
- Start on explicit drop, open, or paste. Selecting a different preset or language does not upload the current image again. The download icon in the result prototype saves a copy; saving is not required to create history.
- Composition means replacing text in its original regions, not reproducing the exact typeface or reconstructing artwork hidden behind text. No batch input, screenshot capture, manual region editor, currency conversion, or new OCR provider.

**Architecture:** The shell owns one image session. The page sends it input and settings; the session takes a snapshot, obtains positioned OCR regions, resolves the language pair, translates the regions, and asks Rust to render and encode the result. History keeps a local snapshot of the completed comparison so reopening it never runs a provider.

**Tech stack:** Existing NSH TSX controls, `langnext-native` Rust extension, `image` codecs, OCR channel collection, text translation presets, NSH storage and clipboard. Use the project's mise tasks.

## Page contract

| State | What the user sees and can do |
| --- | --- |
| Empty | Sidebar item **Images** (`图片翻译`). Toolbar: OCR channel and translation preset on the left, source → target on the right. Large drop area with **Open image** and **Paste**; show the platform paste shortcut. Recent image translations below. No placeholder results. |
| Processing | Collapse the drop area to the file strip. Show the original and the current stage: recognizing, translating, or composing. Do not show the previous image's translation. Offer cancellation; never show invented percentage progress. |
| Complete | Keep the toolbar and file strip. Two equal-width panes share a preview height. Left: original, dimensions, **Copy Text**. Right: translated image, completion state, **Copy Text**, save-copy action. Fit both images without cropping or stretching. Each button copies only the plain text for its pane, in reading order. |
| Recent | Show count and newest first. Each row shows file name (or localized clipboard name), OCR channel, language pair, preset, time, and **View comparison**. Opening a row restores both previews and both copy actions without changing the defaults for the next input. |
| Blocked or failed | If no usable OCR channel or preset exists, say which is missing and link to its existing settings page. For no text, detection failure, provider failure, or composition failure, retain the original, identify the failed step, and let the user retry or choose another image. Do not create a completed row. |

At the minimum window width, wrap the toolbar before shrinking the images; retain left/right order. Use existing semantic colors, typography, spacing, and MDI icons. Give the two visually identical copy buttons distinct accessible names. Keep Tab order aligned with the visual order and return focus after a picker or menu closes. Use the existing motion tokens for drop hover, the strip transition, and result reveal; remove nonessential motion when reduced motion is enabled.

## File map and seams

Paths in the **New** column are proposed. Paths under `ext/langnext-native/` are relative to the existing native crate; no second app or integration registry is needed.

| Public seam | New | Reuse or modify |
| --- | --- | --- |
| `imageFiles.open / acceptDrop / paste` → one validated input | `src/platform/image-files.ts`, `src/platform/image-files.test.ts`, `ext/langnext-native/src/image_translation.rs`, `ext/langnext-native/tests/image_translation.rs` | `src/platform/file-uri.ts`, bounded file reads in `ext/langnext-native/src/document_files.rs`, `ext/langnext-native/src/lib.rs`, `ext/langnext-native/Cargo.toml` and lockfile |
| `recognizeImageLayout` → ordered line rectangles from the selected Baidu binding | `src/features/ocr/layout.ts`, `src/features/ocr/layout.test.ts` | `src/features/ocr/{store,recognize}.ts`, `src/integrations/ocr/recognition.ts`, `src/integrations/ocr/channels/baidu.tsx`, `src/integrations/ocr/vendor/{baidu,baidu.test}.ts` |
| `composeImage` → decodable output bytes | Same native image module and integration test as the input seam | Existing `image` dependency; use a maintained text shaping and rasterization library with system font fallback |
| `createImageSession` → comparison or a stage-specific outcome | `src/features/image-translation/{session,platform,session.test}.ts` | `src/features/quick-translate/translate.ts` (`translateWithPreset`), `src/features/language-detection/{detect,preferences,resolve}.ts`, `src/features/presets/store.ts` |
| `imageHistory.record / open / remove / clear` → offline comparison | `src/features/image-translation/{history,history.test}.ts` | Follow the bounded history and serialized writes in `src/features/document-translation/history.ts`; use `src/services/app-data.ts` for the local root |
| `Images` route → user workflow | `src/features/image-translation/{page,history-section,page.test}.tsx`, `assets/icons/mdi--image-outline.svg` | `src/components/sidebar.tsx`, `src/app/shell.tsx`, `App.test.tsx`, `locales/{en,zh-CN}.yml`, `src/components/ui/`, Documents page and history section |

## Implementation sequence

Use `/tdd` for each slice. Each **Check** below is a red/green command: first add the scenario and run it against the missing behavior; add the smallest implementation and run the same command again. Keep test doubles at the OS, provider, and storage boundaries. Production must use real files, credentials, providers, and codecs.

### 1. Import a real image

- **Red:** Through `imageFiles`, open and drop the same JPEG and paste a screenshot. Expect the same input contract: display name, source bytes, verified format, oriented dimensions, and a PNG for OCR. Test picker cancellation, clipboard with only text, multiple files, a remote URL, corrupt data, and animated WebP. None starts an upload.
- **Green:** Adapt the Documents picker/drop flow, not its document-extension filter. Use `Clipboard.readImage()` only after a paste action; in the installed types it returns a local image URL, not bytes. Read that resource through the app transport boundary (extend `src/services/http.ts` with a bounded local binary reader and test in `src/services/http.test.ts` if needed); never follow an external image URL. Bind Ctrl+V / Cmd+V only while Images has focus, and route both shortcut and button through the same function.
- Enable JPEG and WebP alongside PNG in the native crate. Sniff and decode before OCR. Normalize orientation once for recognition and rendering. Bound compressed input before reading and decoded pixels before allocating (proposed desktop budgets: 10 MB and 16 megapixels). Keep the existing `OCR_MAX_IMAGE_BYTES` limit on the working PNG: fail with an actionable size message rather than silently shrinking or sending an oversized image. Retain original bytes for the left pane and history.
- **Check:** `mise run test-file -- src/platform/image-files.test.ts`. For real codec fixtures, run `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml --test image_translation`. Expect valid inputs to round-trip and invalid inputs to stop before OCR.

### 2. Preserve Baidu line positions from response to renderer

**Current behavior:** `src/integrations/ocr/channels/baidu.tsx` defaults to `accurate` and forwards the saved operation. The vendor client posts `image` and `language_type` to `/rest/2.0/ocr/v1/<operation>`. The `general` and `accurate` endpoints already return line rectangles in `words_result[].location` ([Baidu response fields](https://ai.baidu.com/ai-doc/OCR/gkibizxd5)). The gap is in the response path: `parseWords` in `src/integrations/ocr/vendor/baidu.ts` reads only `words`, trims each line, and joins the lines with newlines. Both the channel and the screenshot runner forward only `text`. The existing vendor test supplies partial `location` objects and expects text only; keep that test for screenshot OCR.

- **Red (vendor):** For both `general` and `accurate`, send a PNG through the client with a test transport. Return two lines with different complete rectangles. Assert the configured endpoint and unchanged form fields, then assert that each line retains its own `left`, `top`, `width`, and `height` in response order. The current parser discards both rectangles.
- **Green (vendor):** Add a layout result alongside the existing text result. Reuse the token exchange and recognition request; do not upload the image twice or request character boxes. In layout mode, require a valid rectangle for each nonblank line: integer pixel coordinates, nonnegative origin, positive extent, and bounds inside the submitted PNG. Assign each region its response index as its ID. All blank lines mean `no_text`; a nonblank line with missing or invalid bounds fails the layout job before translation. Do not guess coordinates or reorder the lines.
- **Red/green (feature):** Test the Images selector and `recognizeImageLayout` with another OCR channel ranked ahead of Baidu. Only a configured, enabled, ready Baidu binding in `general` or `accurate` mode may receive the image. For `general_basic` or `accurate_basic`, explain that a position-bearing mode is required and link to OCR Settings. Recheck the binding before upload. Do not change the saved operation or fall back to another channel. Leave `recognizeScreenshot` and its text-only fallback policy unchanged.
- **Check:** `mise run test-file -- src/integrations/ocr/vendor/baidu.test.ts`; `mise run test-file -- src/features/ocr/layout.test.ts`; `mise run test-file -- src/features/ocr/recognize.test.ts`. Expect paired text and rectangles for both eligible operations, zero OCR requests for an ineligible selection, and unchanged plain-text results for screenshot OCR.

### 3. Render and encode the translated image

- **Red:** Give `composeImage` a small image with two known regions and two translated strings. Decode its output. Check the magic bytes, displayed dimensions, region placement, and legible glyph coverage. Pixels outside the masks must be unchanged before encoding (use tolerance after lossy encoding). Include transparent PNG, JPEG with orientation, WebP, and a longer Chinese translation.
- **Green:** Work on an oriented copy, never on the source bytes. Mask each source text region, estimate its background from adjacent pixels, then paint translated glyphs with contrasting color. Shape with system font fallback, wrap at measured boundaries, and reduce type size to fit. Use the returned axis-aligned line rectangles in the oriented image; preserve alpha outside the mask. Do not infer text rotation from a rectangle. Do not clip or drop words to report success. If a region cannot fit legibly or has unsupported geometry, return a composition error. Verify shaping, fallback fonts, and JPEG/WebP encoding with fixtures before wiring the UI.
- Encode in the verified input codec; do not rename PNG output to `.jpg` or `.webp`. Save only on explicit request, using a translated filename and the existing save-new-file behavior. A cancelled save leaves the comparison and history intact.
- **Check:** `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml --test image_translation`. Expect three decodable formats and no modification of the input. Inspect a bilingual menu image at native size for text coverage, layout, and readability; byte tests alone cannot establish visual quality.

### 4. Run OCR → translation → composition as one session

- **Red:** Through `createImageSession`, select an enabled text preset, OCR binding, and language pair. Import an image with two regions. Verify that the selected services receive the right data and that each translated string appears at its own region ID. A delayed reply from a cancelled or replaced job must not change the current comparison or history.
- **Green:** Use `idle → recognizing → translating → composing → complete`; expose failure stage and cancellation separately. Snapshot settings per run. For Auto source, detect once from the ordered OCR text. Resolve the target with the existing language preferences and `resolveTargetLanguage`; a manual source needs no detector. Display the resolved language next to Auto after recognition. Do not use the DeepL-only document preset filter or document upload API: the payload here is text.
- Call `translateWithPreset` once per nonempty region, in order, with the same resolved pair, preset, and abort signal. Associate results by region ID, not by splitting translated paragraphs on newlines. Store the two full copy strings in reading order. Stop on the first failed or blank translation. Submit a complete region set to the renderer only once. Use an abort signal and a job ID to ignore late native results as well as network results. Retry is explicit because provider calls may incur charges.
- **Check:** `mise run test-file -- src/features/image-translation/session.test.ts`. Expect no translation after empty OCR, no composition after a failed region, and no completed event after cancellation. Test one non-DeepL text preset as well as DeepL.

### 5. Reopen a completed comparison offline

- **Red:** Record a clipboard run. Construct a fresh history store, disable provider access, and open its row. Both images, both texts, the resolved pair, and original provider labels must match. Delete the source file or rename the preset; replay must not depend on either.
- **Green:** Use a separate `imageTranslation.history.v1` index. Keep the newest 20 results, as Documents does. Store source and encoded result as app-owned files under an opaque entry ID, with plain texts and the settings snapshot in local metadata. Never put image base64 in the index. Write artifacts before publishing the row; serialize updates. Remove only files owned by this cache on eviction, removal, or clear. A missing artifact marks that comparison unavailable; it must not trigger a new upload. A cache write failure leaves the live result usable and reports that it was not saved to history.
- **Check:** `mise run test-file -- src/features/image-translation/history.test.ts`. Expect offline replay, newest-first order, cleanup at the limit, and no published half-written row.

### 6. Connect the shell, page, and result actions

- **Red:** Navigate Documents → Images in `App.test.tsx`. In the page test, select configured Baidu OCR, a text preset, and languages. With only non-Baidu channels or a Baidu basic mode configured, verify that Images offers setup guidance instead of starting OCR. Drive each input path. Complete a run, press each **Copy Text** by its distinct accessible name, verify clipboard contents, then reopen the comparison from history. Check that Documents still opens its own history.
- **Green:** Implement the page contract above using the existing page surface, controls, and language conventions. Keep the Images history separate from Documents. Load real saved options; never show the prototype's example services as configured options. Link missing OCR to Settings and missing presets to Presets. Add English and Simplified Chinese keys through `t()` for all labels, progress, accessible names, errors, and recovery actions. Clipboard or save failure must not dismiss the result. Hide the completed job's copy/save controls until their data exists.
- **Check:** `mise run test-file -- App.test.tsx`; `mise run test-file -- src/features/image-translation/page.test.tsx`. Expect working keyboard and button paste, distinct copy results, correct settings navigation, and offline history replay.

## Privacy and release checks

- Images sends the working image to Baidu for cloud OCR. The selected translation preset and any configured source-language detector receive text, not image bytes. No other OCR channel receives a copy.
- Keep image bytes, paths, OCR/translation text, keys, and provider bodies out of this workflow's logs, including debug logs. Audit the actual vendor clients and AI streaming transport, not just the session logger. `src/services/http.ts` suppresses bodies for a static `logLabel`; it does not do so for every request by default. Propagate a content-suppression option through reused clients where needed. Test with sentinel strings in request, response, streamed chunks, URL, and error paths. Do not change unrelated callers' logging behavior.
- For this plan-only change, run `mise run format-check`. After implementation, run `mise run verify`, then `mise run test-desktop`. On Windows and macOS, exercise native drop, picker, keyboard paste, both copy actions, and save. Check light and dark appearances in English and Chinese at default and minimum window sizes. Compare empty and completed screens with the two supplied references.
- Use a non-sensitive menu or dialog image with an authorized Baidu `general` or `accurate` binding and a saved text preset for the final end-to-end check. Reopen the result after restart without network access. Report untested platforms or provider configurations explicitly; a headless pass is not evidence of native clipboard behavior, provider geometry quality, or readable image composition.
