# Implementation Plan: Local Dictionary Fixes

**Goal:** Fix the four findings from the review of the local MDict channel without changing ordinary dictionary lookup behavior.

**Inputs:** [Local Dictionary Channel Plan](2026-11-30-local-dictionary-channel-plan.md), implementation commit `26c3f48`, and the review against plan commit `3d8758f`.

**Assumptions:** Work in `dsh-b1c2e680-5694`. Windows is the only platform in scope for full-entry verification. Enabling WebView JavaScript still requires Mr. Julian's approval. Tasks 1–3 and the isolation tests in Task 4 can proceed before that decision.

**Architecture:** Keep the current summary, native renderer, and WebView bridge. Use the active full document's content height for drawer bounds. Open the MDX independently of its optional MDD, and send pronunciation actions through a keyboard-operable control.

**Tech Stack:** NSH 0.7.0, WebView2, Rust, TSX, Node, and mise.

---

## File Map

- Modify `src/features/quick-translate/dictionary-full-entry.tsx`, `src/features/quick-translate/dictionary-document.ts`, `src/features/quick-translate/dictionary-drawer.tsx`, and `src/features/quick-translate/split-layout.tsx` for full-entry height and availability. Extend `src/features/quick-translate/dictionary-document.test.ts`, `src/features/quick-translate/split-layout.test.ts`, and `src/features/quick-translate/dictionary-full-entry.test.tsx`. Update the drawer behavior in `DESIGN.md` before changing the UI.
- Modify `ext/langnext-native/src/dictionary/mod.rs`, `ext/langnext-native/src/dictionary/render.rs`, and `ext/langnext-native/src/dictionary/tests.rs` for optional MDD loading, sound controls, and regression tests.
- Modify `ext/langnext-native/tests/fixtures/mdict/generate-fixtures.mjs`, `ext/langnext-native/tests/fixtures/mdict/langnext-v2.mdd`, and `ext/langnext-native/tests/fixtures/mdict/README.md` to provide a playable sample and document it.
- Modify `.mise/tests/dictionary-webview.test.ts`, `src/features/quick-translate/__tests__/dictionary-webview-app.tsx`, and `.mise/tasks/test-desktop` for Windows verification. Create `.mise/tests/run-dictionary-webview.mjs` for a local listener and `.mise/tests/dictionary-webview-loopback.ts` for its shared test address.

## Seams

- `resolveEffectiveDrawerBounds` and the docked drawer: the active document sets the natural height; the screen bounds and the user's choice set the viewport height.
- `DictionaryNative.lookupLocal`, `renderEntry`, and `readResource`: MDD failure does not block MDX lookup or text rendering.
- Native renderer and WebView bridge: a sound action works by keyboard.
- `DictionaryFullEntry` and the Windows WebView test: only qualified platforms load full entries; page scripts, remote navigation, and remote resource requests stay blocked.

## Tasks

### Task 1: Resize the full-entry drawer

**Seam:** `resolveEffectiveDrawerBounds` and the docked drawer.

- [ ] **Red:** In `src/features/quick-translate/split-layout.test.ts`, test the natural-height decision with both a short summary and a long full entry. A preferred height above the summary height must be reachable in full mode, limited by the screen. Returning to the summary must restore its bounds. Add a bridge test that preserves measured content height even when the current viewport is smaller.
- [ ] **Green:** In `dictionary-full-entry.tsx`, report the active document's measured content height to the drawer. Validate the value in `dictionary-document.ts`, but do not clamp it to the current viewport. Add a natural-height helper in `split-layout.tsx` that selects the active mode's content height plus its controls. Use the helper in `dictionary-drawer.tsx` and report the result through the existing layout callback. Use the summary height until the first full-entry measurement. Ignore old documents' messages and clear their measurements on Back or close. Keep the WebView as the only body scroll area.

**Validation:** Run `nsh test src/features/quick-translate/split-layout.test.ts` and `nsh test src/features/quick-translate/dictionary-document.test.ts` before and after the change. The new cases must fail first and pass after the fix. Verify actual dragging in the Windows flow below.

### Task 2: Keep the MDX usable when its MDD fails

**Seam:** `DictionaryNative.lookupLocal`, `renderEntry`, and `readResource`.

- [ ] **Red:** Copy the generated v2 MDX to a temporary directory and pair it with an unreadable or invalid MDD. The same term must return a summary hit and render its text with assets on or off. A direct resource request must report a resource error. Verify separately that the UI retains the entry and shows its existing audio notice when playback fails.
- [ ] **Green:** In `ext/langnext-native/src/dictionary/mod.rs`, open and cache the MDX separately. Only asset rendering and resource reads open the MDD. If the MDD cannot open, render the rich entry without those assets; the asset-free path must not open the MDD at all. Keep the existing reader limits, stamp checks, and audio error notice. A read failure in the MDX still follows the existing lookup error policy.

**Validation:** Run `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests` before and after the change. The new companion-file case must fail first; all native dictionary tests must pass after the fix.

### Task 3: Enable keyboard pronunciation

**Seam:** Native renderer and WebView bridge.

- [ ] **Red:** In `ext/langnext-native/src/dictionary/tests.rs`, check that a supported `sound://` link produces a real button with the existing sound action metadata and its visible label. The current anchor has no `href` and cannot receive Tab focus.
- [ ] **Green:** In `ext/langnext-native/src/dictionary/render.rs`, generate a `<button type="button">` for supported sound actions. Preserve the source label and the bridge action data. Reuse the existing bridge activation and audio helper. Keep focus visible. Generate a short PCM WAV with nonzero sample data for `langnext-v2.mdd` and update its fixture notes. The current 44-byte WAV only proves that the bytes can be read.

**Validation:** Run `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests` before and after the change. Run `nsh test src/features/quick-translate/dictionary-audio.test.ts` to check the audio helper. On Windows, Tab must focus the sound control and Enter and Space must start playback of the fixture.

### Task 4: Complete the Windows WebView gate

**Seam:** `DictionaryFullEntry` and the real WebView2 test.

- [ ] **Red:** Add an availability-policy test for an unqualified platform that reports WebView support. Test the platform decision separately from the existing headless case that keeps the summary when WebView is unavailable.
- [ ] **Green:** Apply that decision before checking runtime WebView availability or constructing the WebView. Do not use `WebView.available()` as proof of qualification. Until Mr. Julian approves JavaScript on, keep the summary and make the full-entry view unavailable. If approved, enable the existing host-only bridge on qualified Windows builds. Do not change the empty WebView host list, CSP, document size limit, or same-dictionary routing.
- [ ] **Add Windows evidence:** Start a Node HTTP listener on `127.0.0.1` before running the existing Windows test. Pass its address through test storage to the harness. Use distinct endpoints for the navigation and subresource probes. Use a listener self-check and fail on bind failure so that zero probe requests cannot mean the listener never started. Close the listener after the test. Do not use public URLs or add any production grants.
- [ ] In the harness, check bridge readiness and check that an inline page script cannot set a sentinel that the host reads. Check that a top-level navigation reports `ERR_ACCESS_DENIED` and that neither probe reaches the listener. Keep the near-limit document test. Run the revised check from the Windows branch of `.mise/tasks/test-desktop`.

**Validation:** Run `nsh test src/features/quick-translate/dictionary-full-entry.test.tsx` before and after adding the platform check. Run `node .mise/tests/run-dictionary-webview.mjs`, which runs `nsh test .mise/tests/dictionary-webview.test.ts --target windows` and checks the listener counts. Record the JavaScript decision and the actual Windows result; a test pass does not substitute for approval.

## Final Validation

- Run `mise run verify`. If the previously recorded window-size failure recurs, run the affected test on `3d8758f` under the same conditions and report the baseline result separately. Do not fix that test in this work.
- On Windows, use the generated dictionary to open a short summary, show the full entry, drag the drawer larger, follow a same-dictionary link, play the sound by keyboard, and return to the summary with focus on the opener. Put AI first before activating the in-entry link and confirm that the link does not call AI.
- Do not mark full-entry delivery complete without JavaScript approval and a passing Windows gate. If approval is not granted, keep the summary-only experience and report full entry as blocked.

## Scope

Do not change the parser, supported dictionary formats, configured channel order, or AI cache rules. Do not add a user preference for JavaScript. The only open decision is whether to enable JavaScript on qualified Windows builds with the current host-only bridge and isolation controls.

## Record (2026-11-30)

- **Task 1:** `resolveDrawerNaturalHeight` selects the summary or the measured full-entry body. The bridge keeps the measured height and rejects messages from a document that is no longer visible. `split-layout.test.ts` 6/6, `dictionary-document.test.ts` 7/7, `dictionary-full-entry.test.tsx` 4/4.
- **Task 2:** the MDX opens and caches independently; lookup and summaries never open the MDD. A corrupt, locked, or oversized MDD degrades rich rendering to no assets and reports a resource error on `readResource`. `cargo test --manifest-path ext/langnext-native/Cargo.toml`: 88 passed, 0 failed, 12 ignored; `dictionary::tests`: 38 passed.
- **Task 3:** supported `sound://` links render as `<button type="button">` with the bridge action and the visible label; the document gives the button and its focus ring theme colors. `langnext-v2.mdd` carries a playable 8 kHz mono 16-bit PCM WAV (60 ms, nonzero samples).
- **Task 4:** the platform decision runs before `WebView.available()`. `FULL_ENTRY_JAVASCRIPT_APPROVED` remains false. The corrected wrapper handles HTTP while the Windows tests run and requires a successful control request during that run. Both WebView cases pass, but the wrapper fails because WebView2 sends `GET /navigation-probe` even though NSH rejects the navigation. The subresource count stays zero. [WebView2 documents](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2navigationstartingeventargs.cancel?view=webview2-dotnet-1.0.4129.50) that a GET can occur while the host responds. Keep full entry unavailable until a pre-request restriction passes the gate and JavaScript is approved.
- **Verification:** The previous `mise run verify` reported 1071 passed, 1 failed, and 12 skipped. The window-size failure was reproduced at `3d8758f`. The follow-up run showed the same test fail and timed out before the suite finished. `mise run build` passed separately. The manual Windows full-entry flow (drag, link, keyboard sound) remains blocked by the failed network gate and the pending JavaScript decision.
