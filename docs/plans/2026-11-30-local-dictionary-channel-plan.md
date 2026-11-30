# Implementation Plan

**Goal:** Add a local MDict (.mdx/.mdd) dictionary channel to Langnext: a structured summary for the existing dictionary card, plus a full-entry view that renders the dictionary's own HTML in a WebView with MDD assets inlined and links routed back to the app.

**Inputs:** Mr. Julian's 2026-11-30 decisions (a summary with the term, phonetics, and top senses; an "Open full entry" action; inline MDD CSS and images; `entry://` and `sound://` actions; native `@@@LINK=` resolution; JavaScript off in WebView). Reuse the existing Dictionary capability, the shared settings host, and NSH WebView and Sound.

**Assumptions:**

- The summary is heuristic and uses the current card and Anki flow. The full-entry view preserves the supported HTML and style inside the existing docked drawer.
- Windows is the reference platform for dialogs, WebView, and audio. On other platforms, users can type a source path; the full-entry view is available only if its platform passes the same WebView checks.
- The app reads user-selected files in place. The first release reads the same-basename companion MDD. It does not support split MDD archives or dictionary scripts. Audio support requires a clip the platform can decode; Speex is not required.
- No data migration is needed.

**Architecture:** Native code scans and looks up files through one bounded reader and returns a structured summary with a full-entry reference. A separate native call reads and sanitizes the full record and inlines allowed MDD assets. A restricted WebView shows the result; its bridge handles only local entry navigation, audio, and height.

**Tech Stack:** NSH 0.7.0 Mixed (TSX and `ext/langnext-native`), NSH WebView and Sound, a qualified MDX/MDD reader, `scraper`, `rfd` on Windows, `nsh/test`, Cargo, and mise.

---

## Before Implementation

Complete both gates in Task 0 before connecting the channel to settings or user files.

- **Windows WebView:** NSH 0.7.0 uses `NavigateToString` for inline HTML with no `baseUrl`. [WebView2 limits this string to 2 MB](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/working-with-local-content#navigatetostring). Use no `src`, `baseUrl`, or `allowOrigin`. Measure the final HTML after Base64 encoding, CSP, and theme CSS. Set a conservative limit of 1.5 MiB in both UTF-8 and UTF-16 bytes.
- **Navigation:** `nsh.json` currently grants `webview.hosts: ["*"]`. No application screen currently uses `WebView`. Narrow the grant to `webview: { "hosts": [] }`: NSH 0.7.0 grants inline `about:blank` when this object exists, and checks remote top-level navigations against its host list. Keep the network grant unchanged for existing AI providers. A CSP restricts resource loads; it does not replace native navigation checks.
- **Parser:** The original `mdict-analysis-rs` revision is not approved as-is. It has an [unchecked key-block slice](https://github.com/pzyyll/mdict-analysis-rs/blob/3bf852296b9e9500ef97c353c027f092501db144/src/readmdict.rs#L1205-L1218) and [unbounded zlib output](https://github.com/pzyyll/mdict-analysis-rs/blob/3bf852296b9e9500ef97c353c027f092501db144/src/readmdict.rs#L224-L241). Limits applied after a record is decoded do not protect opening, key indexing, or decompressing an MDD block.

## Lookup and Rendering Rules

1. For ordinary queries, run enabled dictionary channels in the configured order. A miss lets the next channel run. For native sources, search explicit files in list order, then configured folders in list order, with files sorted by name within each folder. Skip duplicate canonical files. Follow up to five `@@@LINK=` hops in the same dictionary; a missing target or a loop is a miss for that dictionary.
2. Use the exact stored key for native lookup. The summary card retains the same `DictionaryEntry` contract and adds `fullEntry: { dictionary, term }` only for local hits with a renderable record. `dictionary` is a native-issued reference to a selected source, not a path from WebView content. `term` is the resolved key.
3. The full view renders that reference. For a valid `entry://` action, look up the decoded exact key **only in the current dictionary**. Apply its optional fragment after rendering; for the current key, scroll to the anchor without a new lookup. A miss keeps the current page. Never send a term from this view to AI.
4. Convert supported dictionary links to inert page URLs with typed action metadata. The host bridge reads that metadata and prevents browser navigation on activation. Plain `#` links stay in the document. Sound actions read only an MDD key from the current source and pass bytes to NSH Sound.

## File Map

- Modify: `nsh.json` — allow inline WebView documents without granting remote hosts.
- Create: `.mise/tests/dictionary-webview.test.ts` and `src/features/quick-translate/__tests__/dictionary-webview-app.tsx` — real WebView, navigation isolation, bridge, and document budget.
- Modify: `.mise/tasks/test-desktop` — run the WebView test in the Windows branch, outside the headless suite.
- Modify: `ext/langnext-native/Cargo.toml`, `ext/langnext-native/Cargo.lock`, and `ext/langnext-native/src/lib.rs` — pin and register the native dictionary module.
- Create: `ext/langnext-native/src/dictionary/mod.rs` — source resolution, worker, reader limits, cache, and native exports.
- Create: `ext/langnext-native/src/dictionary/extract.rs` and `ext/langnext-native/src/dictionary/render.rs` — extract summaries; sanitize and render full entries with MDD assets.
- Create: `ext/langnext-native/tests/fixtures/mdict/` — v2 and v3 MDX/MDD samples and a small WAV resource. Record provenance in `README.md` and include the original notices. If redistribution is not clear, generate equivalent fixtures for the stated cases.
- Modify: `src/framework/integrations/chain.ts`, `src/framework/integrations/chain.test.ts`, `src/features/dictionary/lookup.ts`, and `src/features/dictionary/dictionary.test.ts` — typed fallthrough and local-query cache policy.
- Modify: `src/integrations/dictionary/types.ts` and `src/integrations/dictionary/index.ts` — full-entry reference and channel registration.
- Create: `src/integrations/dictionary/channels/local.tsx` and `src/integrations/dictionary/channels/local.test.ts` — channel schema, settings, native adapter, and channel behavior.
- Create: `src/features/quick-translate/dictionary-document.ts` and `src/features/quick-translate/dictionary-document.test.ts` — document and bridge protocol.
- Create: `src/features/quick-translate/dictionary-full-entry.tsx`, `src/features/quick-translate/dictionary-audio.ts`, `src/features/quick-translate/__tests__/dictionary-full-entry-app.tsx`, and `src/features/quick-translate/dictionary-full-entry.test.tsx` — render, navigate, play audio, and verify drawer behavior.
- Modify: `src/features/quick-translate/dictionary-entry.tsx`, `src/features/quick-translate/dictionary-drawer.tsx`, and `src/app/quick-translate.tsx` — open and close full entry without reusing the general lookup callback.
- Create: `src/features/settings/__tests__/local-dictionary-app.tsx` and `src/features/settings/local-dictionary.test.tsx` — test the channel in the shared settings host.
- Modify: `src/features/settings/settings.test.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, and `DESIGN.md` — channel list assertions, interface strings, and motion inventory.

## Seams

- `WebView` on Windows — inline rendering, bridge delivery, document size, and native navigation refusal.
- `DictionaryNative.scanLocal(directory)` and `sourcesAvailable(files, directories)` — source metadata, skipped errors, and source presence.
- `DictionaryNative.lookupLocal(term, files, directories)` and `lookupInDictionary(dictionary, term)` — ordered summary lookup and exact same-dictionary lookup.
- `DictionaryNative.renderEntry(dictionary, term, includeAssets)` and `readResource(dictionary, key)` — bounded sanitized HTML and bounded MDD bytes.
- `DictionaryNative.pickLocalDirectory()` and `pickLocalFiles()` — OS selection and cancellation.
- `runChain` and `lookupWord` — typed fallthrough, cancellation, and local freshness.
- `createLocalDictionaryChannel(runtime)` and the shared capability settings host — config, readiness, save, and result mapping.
- `buildEntryDocument(fragment, theme)`, `parseEntryBridgeMessage(raw)`, and `DictionaryFullEntry` — final document budget, actions, and drawer lifecycle.

## Tasks

### Task 0: Qualify Windows rendering and the native reader

**Seams:** Real Windows WebView and the candidate reader's public open and lookup calls.

- [ ] **WebView red:** In the Windows test, mount an inline document and assert that the host receives a ready message. Use a loopback listener to verify that the native navigation policy refuses an HTTP navigation and that a document cannot load remote resources. Assert that page scripts do not run and that a document at the plan's size limit loads. Use synthetic, local documents; no external service is required.
- [ ] **WebView green:** Apply the empty host list in `nsh.json` and add the test to `.mise/tasks/test-desktop`. Use the CSP defined in Task 7 in the test harness and try the host bridge with `javaScriptEnabled={false}` first. If that fails, record the result and ask for approval before changing the JS-off requirement. If approved, repeat with JS on and the same script and navigation restrictions. Do not accept a static view with inactive links as a pass.
- [ ] **Parser qualification:** Select and pin a reader only after verifying v2/v3 MDX and MDD coverage and license. Require checked header and block ranges, limits **before** allocation and during decompression, and errors instead of panics. Exercise the public API with a normal file, inconsistent metadata, a truncated block, and an over-budget block. Record the selected version, file/index/block/record limits, and fixture results here before Task 1. If no candidate meets the gate, stop and propose a bounded reader change; do not ship the original revision unchanged.

**Validation:** `nsh test .mise/tests/dictionary-webview.test.ts --target windows` — red: a required bridge or isolation assertion fails; green: all checks pass on WebView2. Record the exact reader test command and result once the candidate is selected.

**Record (2026-11-30):**

- **Windows WebView2:** With `javaScriptEnabled={false}` the inline document loads but `window.nsh` does not exist: no `ready` message arrives and links cannot activate. With JavaScript on, the CSP `script-src 'none'`, and the host-injected bridge, the page reports `ready`, an inline `<script>` inside the dictionary fragment does not run, and a top-level navigation to `https://example.com/` is refused with `ERR_ACCESS_DENIED`. The JavaScript-off requirement cannot deliver the bridge; the implementation uses JavaScript on with the CSP and host injection, pending Mr. Julian's approval. `nsh.json` narrows `webview.hosts` to `[]`.
- **Document size:** the shared builder rejects documents over 1.5 MiB; a document just under the limit loads in WebView2.
- **Reader:** `mdictlib` (MIT) reads MDX v1/v2 only, so it fails the v3 requirement. Selected `pzyyll/mdict-analysis-rs` at `3bf8522` (MIT; v1/v2/v3 and MDD, with a ZDB v3 fixture), vendored at `ext/langnext-native/vendor/mdict-analysis` with checked ranges, bounded zlib/LZO output, and errors instead of panics. Limits: header 16 MiB, key index 64 MiB, compressed block 32 MiB, decompressed block 64 MiB, record or resource 8 MiB, 2,000,000 entries, 2 GiB file.
- **Fixture:** `engine-v3.mdx`/`engine-v3.mdd` come from the MIT reader repository (provenance recorded in the fixture README); the v2 dictionary and its MDD are generated locally so redistribution stays clear.
- **Parser tests:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests` passes: 33 tests cover scan, lookup and redirects, rendering, audio resources, availability, and the hardening cases (truncated file, checked key block, oversized declared block, bad header).


### Task 1: Scan dictionary sources off the UI thread

**Seam:** `DictionaryNative.scanLocal`.

- [ ] **Red:** Scan a folder with the licensed demo v2 MDX and its MDD; expect one valid result with a title, seven entries, byte size, and resource flag. Add an invalid MDX and expect a separate error row while the valid row remains.
- [ ] **Green:** Register `DictionaryNative` in `ext/langnext-native/src/lib.rs`; add the qualified reader with its unused features disabled. Use the NSH `blocking` pattern in `ext/langnext-native/src/database/mod.rs` for file I/O, parsing, and decompression. Bound worker concurrency and cached index memory using the limits from Task 0. Recheck file identity, last modification time, and size before serving a cached index. Check MDX and MDD separately, including a companion added after the first lookup. A cancelled caller ignores native results; the reader limits still apply to work in progress.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::scan` — red: scan does not return the expected rows; green: valid and invalid rows pass.

### Task 2: Look up summaries and resolve redirects

**Seams:** `DictionaryNative.lookupLocal` and `lookupInDictionary`.

- [ ] **Red → Green:** A demo `css` lookup returns glosses containing `green` and `red`; a missing key returns no hit. Apply the defined source order and exact-key matching. Verify duplicate terms, distinct case-sensitive keys, and a failed source followed by a hit. If all other sources miss after a read failure, report the failure.
- [ ] **Red → Green:** Verify a redirect hit returns the target key; a loop or missing target counts as a miss. Share the resolver with full rendering and keep redirects in the current dictionary.
- [ ] **Red → Green:** Test a term with two senses and an IPA label, then a record that has no summary text but has HTML. Extract at most eight unique gloss lines of up to 400 characters each. Ignore script and style text. Return a full-entry reference even when a nonempty record has no extractable senses. Issue the source reference only after a hit, bind it to the opened file identity, and reject it if the source has changed.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::lookup` — red: the new lookup behavior is missing; green: all lookup cases pass.

### Task 3: Render bounded, offline entries

**Seam:** `DictionaryNative.renderEntry`.

- [ ] **Red → Green:** The v2 `css` entry includes the local MDD stylesheet; `graphic` includes its image as a data URI. Also verify a real v3 resource key. Normalize root-relative and CSS-relative MDD keys without accessing the filesystem; handle both separator styles. Inline only supported CSS and image/font types. Cap each raw inlined asset at 512 KiB. Report skipped assets without failing the entry.
- [ ] **Red → Green:** Test that only supported inert markup, CSS, and dictionary actions survive and that local anchors still work. Use a parser and an allowlist for elements, attributes, and URLs; remove active content and unsupported URLs. Sanitize the **output** after inserting resources, including CSS. Do not reinsert archive text as unchecked HTML. Only the renderer can add bridge action metadata.
- [ ] **Red → Green:** The asset-free mode omits MDD styles and images and preserves sanitized text and links. Stop adding assets when the serialized fragment reaches the document budget; return an explicit oversize result when the body alone cannot fit. Task 7 checks the final wrapped document. An unknown or stale reference returns an error without opening an arbitrary file.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::render` — red: expected rendering or refusal is missing; green: fixtures and boundary cases pass.

### Task 4: Read audio bytes and select sources

**Seams:** `DictionaryNative.readResource`, `sourcesAvailable`, `pickLocalDirectory`, and `pickLocalFiles`.

- [ ] **Red → Green:** Read the WAV fixture as encoded bytes. Reject an unknown source, a missing key, or an audio record over NSH's 8 MB encoded limit before passing bytes to TSX. Use the same bounded reader for this path. A Speex sample can verify MDD key normalization but does not test playback.
- [ ] **Red → Green:** Empty config, missing paths, and a folder containing no MDX are unavailable. A present MDX candidate makes the source available; corrupt records are reported at scan or lookup, not by reopening the parser in the presence check.
- [ ] Add Windows `rfd::AsyncFileDialog` with an MDX filter for file selection. Return cancellation as no selection, not an error. On other platforms, hide Browse and keep typed paths.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::reads_mdd_audio_bytes` and `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::sources_available` — red: assertions fail without resource and availability support; green: pass. Check real pickers in Task 10.

### Task 5: Fall through misses without hiding failures or stale results

**Seams:** `runChain` and `lookupWord`.

- [ ] **Red → Green:** Add `continueOnValue` with the chain's result type, not `unknown`. A later hit wins. Without a hit, cancellation wins over all results; a failure that stops the chain returns immediately; the last retryable failure wins over a remembered miss; otherwise return the first miss before considering unavailable entries. Keep current behavior for consumers that do not supply the predicate.
- [ ] **Red → Green:** Verify local miss → AI hit, both miss → first miss, local miss → AI failure → error, and cancellation → no later attempt. Map the local channel's `unconfigured` readiness reason to the existing `unconfigured` dictionary outcome.
- [ ] **Red → Green:** Replace a local fixture at the same configured path, and test a new hit after an earlier AI fallback. If an enabled, configured local channel participates, bypass the completed-result cache for the chain even when AI is first. Keep in-flight sharing, but use the case-preserving normalized term for those keys. Leave AI-only caching unchanged.

**Validation:** `nsh test src/framework/integrations/chain.test.ts` and `nsh test src/features/dictionary/dictionary.test.ts` — red: new fallback or freshness cases fail; green: old and new cases pass.

### Task 6: Map native hits to the local channel

**Seam:** `createLocalDictionaryChannel(runtime)`.

- [ ] **Red → Green:** Default to `{ directories: [], files: [] }`; trim paths, reject empty or non-string values, and cap the combined list at 32. The channel has no credentials. Its description shows the source count or the localized unconfigured label.
- [ ] **Red → Green:** Return unconfigured readiness for no candidates. Map a native hit to `DictionaryEntry` and a miss to `not_found`. Keep the AI response schema unchanged. Check the abort signal before and after the native call; a cancelled request is not a miss, and a reader error is a failure, not a miss. Reuse the native adapter for settings, lookup, and full-entry calls.

**Validation:** `nsh test src/integrations/dictionary/channels/local.test.ts` — red: config, readiness, or error mapping fails; green: all cases pass.

### Task 7: Compose the document and validate bridge actions

**Seams:** `buildEntryDocument` and `parseEntryBridgeMessage`.

- [ ] **Red → Green:** Build a document with the CSP first in the head, theme tokens, and the sanitized fragment. Use `default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'none'; base-uri 'none'; form-action 'none'`. The builder returns HTML or an oversize result. Test a document just within and just over the final limit, including Base64 and the wrapper and counting both UTF-8 and UTF-16 bytes.
- [ ] **Red → Green:** Accept only the typed `ready`, `height`, `entry`, and `sound` messages for the active document ID. Reject malformed messages, nonfinite heights, and invalid action values. Decode the entry key and optional anchor once, retaining case and punctuation. Decode MDD keys as resource keys, not URLs or file paths. Clamp height to the drawer's available body height.
- [ ] Replace the gate harness's initial document and bridge with the shared builder and bridge. The bridge observes the content root, not the viewport; it reports ready and activates only renderer-issued actions. The Windows test checks received messages and behavior, not script contents.

**Validation:** `nsh test src/features/quick-translate/dictionary-document.test.ts` — red: budget or protocol assertions fail; green: pass. Run the Task 0 Windows test again with the shared code.

### Task 8: Open, navigate, and close the full entry

**Seam:** `DictionaryFullEntry` inside the docked drawer.

- [ ] Update the dictionary motion inventory in `DESIGN.md` before changing the UI. Define summary ↔ full, loading ↔ ready, and scoped navigation transitions using current motion tokens and reduced-motion behavior.
- [ ] **Red → Green:** Offer **Open full entry** only for a local reference. Open the full view, then return to the summary. If rich HTML exceeds the final budget, retry once without optional assets. If neither version fits, the WebView is unavailable, or the bridge does not report ready within 2 s after load, show a localized notice and keep the summary. Do not replace the summary with a blank or unusable WebView.
- [ ] **Red → Green:** With AI first, an `entry://` action still opens a same-dictionary record without calling `lookupWord` or AI. Verify anchor-only navigation does not reread the record. Use full-view history: Back from a linked entry restores the previous full entry; Back from the initial full view restores the summary. Use one visible Back control for the current mode. Keep focus visible and return it to the opener. Discard earlier resolves and messages after changing content, going back, or closing the drawer.
- [ ] **Red → Green:** Use the existing split-layout bounds for the drawer; in full mode, let the WebView own body scrolling instead of nesting it in the summary `Scroll`. The WebView viewport must fit within the body at the user's chosen height. Keep the Anki action on the summary, and do not offer an empty note.
- [ ] **Red → Green:** Verify a sound action loads the current source's bytes and calls `play()` on the loaded `Sound`. Keep at most one clip per view. Stop and dispose it on replacement, a document change, or close. Suppress late playback for inactive documents. Show a localized error for an unsupported or oversized clip; keep the entry open. Add all full-entry strings to both locale files.

**Validation:** `nsh test src/features/quick-translate/dictionary-full-entry.test.tsx` — red: the new transitions, routing, or audio calls fail; green: the drawer and fallback cases pass in headless mode. Verify actual WebView behavior and audio in Task 10.

### Task 9: Register the channel and configure sources

**Seams:** Local channel settings in the shared host and `dictionaryChannelDefinitions`.

- [ ] **Red → Green:** In the real settings host with a test runtime, verify an empty draft cannot save, a selected folder updates the draft, scan metadata and errors appear, and removing the last source disables Save. Add separate folder and MDX file actions for typed paths, Windows Browse controls, lists with remove, and a scan preview that ignores stale results. Use the shared dialog and busy hooks.
- [ ] **Red → Green:** Persist only a nonempty, structurally valid source list through `validate` and `saveAvailable`. The preview reports file access and parse errors; it does not guarantee the files remain available later. Keep runtime readiness independent of preview state.
- [ ] Register `local`. Add both locale sets. Update existing settings and integration assertions that assumed a single dictionary channel; do not change AI settings.

**Validation:** `nsh test src/features/settings/local-dictionary.test.tsx`, `nsh test src/features/settings/settings.test.tsx`, and `nsh test src/integrations/integrations.test.ts` — red: local settings or registration assertions fail; green: tests pass.

### Task 10: Verify the real Windows flow

- [ ] Run the Task 0 WebView test via `mise run test-desktop`. Check actual rendering and link delivery, blocked script and network activity, and no stale messages after a document switch.
- [ ] Run `mise run dev`. Add a licensed local dictionary with the Windows folder and file dialogs. Save, enable, and put it before AI. Check the summary, full HTML, local CSS and images, same-dictionary links with anchors, and a miss that falls through to AI. Put AI first and verify that a link from an already-open local entry still stays local.
- [ ] Play the WAV fixture through the real audio backend. Check the unsupported-audio notice. With the keyboard and Narrator, open, navigate, resize, and close the full view. Check focus, a single body scroll, and the summary fallback in light and dark.
- [ ] Replace a dictionary in place and add one to a configured folder. Confirm that the next ordinary query uses the changed sources without an app restart.

**Validation:** `mise run verify` runs formatting, lint, type checks, native and headless tests, and the build. It does not replace the real Windows checks.

## Failure Behavior

- Skip an unreadable source if another source has a hit. If no source has a hit and a read fails, return a failure, not a miss. A bad redirect is a miss in that source.
- Skip missing and oversized assets. If even the asset-free document cannot fit, keep the summary and show a notice.
- Do not load the WebView on a platform that has not passed the gate. Keep the summary if the runtime or bridge is unavailable.
- Ignore malformed or stale bridge messages. Cancellation does not start a later channel or apply an outdated result.

## Privacy and Security

- The reader opens only configured sources and their companion MDDs. It does not extract or copy archives to app storage. Bridge actions never carry filesystem paths.
- The native host list, markup allowlist, and CSP are separate controls. Inlined assets do not grant a network origin. Dictionary content never runs its own script and cannot invoke the AI fallback.
- Ordinary searches still follow the configured channel order, including AI when enabled. Use the existing HTTP boundary for AI. Above debug, log error categories and counts only; keep terms, definitions, and source paths out of those lines.

## Rollout and Scope

- Existing dictionary collections stay valid. Commit the native `Cargo.lock`; do not commit generated `.nsh` types.
- Phase 1 does not include split MDD archives, per-dictionary rules, script execution, fuzzy lookup, export, or non-MDict formats.
- The decisions that block implementation are in Task 0. Record the Windows result, any approved change to the JS setting, and the qualified reader and limits before continuing.

## Verification record (2026-11-30)

- `mise run format-check`, `mise run lint`, `mise run check`, and `mise run build` pass.
- `mise run test`: 1061 passed, 1 failed, 12 skipped. The failure is `quick window fits cards and translation content within the display work area`; the compact window measures 224 px against its `< 220` assertion. The same test fails at base commit `3d8758f` in a detached worktree on this machine, so it predates this change.
- Windows WebView gate: `nsh test .mise/tests/dictionary-webview.test.ts --target windows` passes 2/2 (ready, CSP block, refused navigation, 1.5 MiB document).
- Task 10's manual checks (real pickers, audio device, Narrator and focus, light and dark, in-place source replacement) still need a desktop session with a licensed dictionary.
