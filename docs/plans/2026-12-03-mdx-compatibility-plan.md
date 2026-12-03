# Implementation Plan: MDX Compatibility

**Goal:** Match GoldenDict-ng for local dictionary results, resources, and entry interactions without giving dictionary content access to the network or unrelated files.

**Inputs:** The Langnext MDX audit, baseline `da5dfeb`, the pronunciation fix `e9fc0e8`, and [GoldenDict-ng v26.11.1](https://github.com/xiaoyifang/goldendict-ng/releases/tag/v26.11.1). The audit checked the reference source and four installed dictionaries. It did not run a side-by-side comparison in the two apps.

**Assumptions:** Windows is the first full-entry target. Compare the same dictionary files at similar widths and zoom. Require equivalent content and behavior, not pixel equality. Keep Langnext's tabs, channel priority, and summary fallback. For lookup, prefer the author's explicit case setting over GoldenDict-ng behavior when the two differ. Do not strip accents or internal punctuation by default.

**Architecture:** The native dictionary runtime resolves ordered MDX records and dictionary-scoped resources. The WebView renders the entry and sends typed actions to the host; the host owns lookup, history, and drawer scrolling. Keep inline rendering until a separate gate proves that WebView2 can load large local resources on demand without sending requests outside its approved origin.

**Tech stack:** Rust, SQLite, TSX, NSH 0.8.0, WebView2, Node, and mise.

## File Map

| Path | Action and responsibility |
| --- | --- |
| `ext/mdict-analysis/src/readmdict.rs` | Extend the reader to return all exact-key records. Keep block and record limits. |
| `ext/langnext-native/src/dictionary/mod.rs` | Resolve records in indexed and non-indexed lookup. Connect the resource resolver and, after approval, the document session. |
| `ext/langnext-native/src/dictionary/index.rs` and `ext/langnext-native/src/dictionary/migrations/0003_dictionary_lookup_keys.sql` | Query all matching spans. Add folded keys and a way to detect sources that need a rebuild. |
| `ext/langnext-native/src/dictionary/resources.rs` | Create one resolver for loose files, MDD volumes, and resource redirects. |
| `ext/langnext-native/src/dictionary/resource_origin.rs` | Create the scoped local resource service after the approval gate. |
| `ext/langnext-native/src/dictionary/render.rs` | Preserve supported entry markup. Rewrite resource addresses in the correct document or stylesheet context. |
| `ext/langnext-native/src/dictionary/tests.rs` and `ext/langnext-native/tests/fixtures/mdict/` | Extend native contract tests, `generate-fixtures.mjs`, and `README.md`. Use small distributable fixtures. |
| `src/platform/dictionary-native.ts` | Extend the native runtime contract when the document session is needed. |
| `src/features/quick-translate/dictionary-document.ts`, `dictionary-full-entry.tsx`, `dictionary-drawer.tsx`, `session.ts` | Classify link actions, show the active document, and maintain drawer history and anchor position. |
| `src/features/quick-translate/dictionary-audio.ts` | Keep short pronunciation working. Add playback for long local audio. |
| `.mise/tests/dictionary-webview.test.ts`, `.mise/tests/run-dictionary-webview.mjs`, `src/features/quick-translate/__tests__/dictionary-webview-app.tsx` | Extend the real Windows WebView isolation check. |
| `.mise/tests/dictionary-mdx-parity.test.ts` and `src/features/quick-translate/__tests__/dictionary-mdx-parity-app.tsx` | Create Windows interaction tests that use real native reads and WebView rendering. Add the test file to `.mise/tasks/test-desktop`. |
| `nsh.json`, `DESIGN.md`, `locales/en.yml`, `locales/zh-CN.yml` | Edit the capability manifest only after approval. Keep the design notes current. Reuse existing notices unless a new user-facing state needs a new key. |

## Test Seams

- **Lookup:** `DictionaryNative.lookupLocal`, `lookupInDictionary`, and `renderEntry`. Verify which definitions the caller receives, with and without an index. Native tests may call the synchronous entry points that back these operations. Do not assert SQL rows or private helper calls.
- **Resource:** `DictionaryNative.readResource` and `renderEntry`. Verify returned bytes or rendered output when the same logical key is found through different sources.
- **Entry:** `DockedDictionaryDrawer` with the real Windows WebView. Verify visible content, playback, scroll position, and Back behavior from user actions.
- **Isolation:** A real Windows WebView and controlled HTTP listeners. Verify requests received, not only whether NSH reports a navigation error.

For each task, confirm the seam before writing tests. Complete one case at a time: **Red** — run the test and record the expected failure; **Green** — make the smallest change and run the same command; **Refactor** — remove duplication only if the change introduced it, then rerun the same test. A compile error, missing fixture, or failed test setup is not a valid Red. Add the next case only after the current one is green.

## Phase A: Complete Lookup and Resource Reads

Tasks 1–4 do not need a new WebView capability. Ship this phase independently.

### Task 1: Return All Records for a Headword

**Seam:** Lookup. **Files:** `readmdict.rs`, `dictionary/mod.rs`, `dictionary/index.rs`, `dictionary/tests.rs`, and the fixture generator.

- [ ] **Red:** Generate an MDX with two different same-key records. Look up the headword and open its complete entry. Expect both definitions in record order. Start with the indexed path, then repeat with no index. Add a separate case for a redirect that reaches a record already included in the result.
- [ ] **Green:** Read all matching spans, not `LIMIT 1`. Resolve redirects within the same source. Deduplicate the same resolved record, not records that have the same headword. Keep existing cycle and hop guards. Render all distinct records in the source tab. Keep the current summary cap and the ordering between sources. Keep working records visible if another matching record fails to read.
- [ ] **Refactor:** Share record assembly between the indexed and non-indexed paths. Keep each record's parsing independent so malformed HTML in one does not consume the next record.

**Red and Green command:** `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml mdx_parity_duplicate_records`. Red: the second definition is missing. Green: both definitions appear once, in order, by both lookup paths. Real check: ODE `close up` must contain both the closure and near-distance senses.

### Task 2: Match Normalized Headwords

**Seam:** Lookup. **Depends on:** Task 1. **Files:** `dictionary/{index,mod,tests}.rs`, `dictionary/migrations/0003_dictionary_lookup_keys.sql`, and `ext/langnext-native/Cargo.toml` if needed for Unicode support.

- [ ] **Red:** On an indexed source, `HELLO` must find `hello` when `KeyCaseSensitive=No`. Add separate cases for composed and decomposed Unicode, distinct case-sensitive keys, and an index that predates this change. Verify that a `cafe` query does not match `café` solely by stripping its accent.
- [ ] **Green:** Leave the raw key in place. Add a SQLite lookup key built from NFC and Unicode simple case folding where the source permits it. Use exact results first, then other matches in source order, with no duplicate records. Use the same ordered matches for lookup and full-entry rendering. When `KeyCaseSensitive` is absent, use case-insensitive matching for parity with the reference app. For explicit `Yes`, preserve case. Use maintained Unicode libraries rather than deriving case folding from ASCII lowercase.
- [ ] **Green, rebuild case:** Version the derived keys. Report `indexPending` for an old index so the existing background flow rebuilds it. While it is pending, keep exact lookup available. Do not scan all headwords on each miss. Preserve dictionary settings, source priority, and the original files.

**Red and Green command:** `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml mdx_parity_normalized_lookup`. Red: a folded lookup misses despite the source containing the headword. Green: the folded key matches, case-sensitive entries stay distinct, and existing sources still support exact lookup before the rebuild.

### Task 3: Resolve All Local Resources the Same Way

**Seam:** Resource. **Files:** Create `dictionary/resources.rs`; modify `dictionary/{mod,render,tests}.rs` and the fixture generator.

- [ ] **Red:** Put a stylesheet in `demo.2.mdd` and an image in `demo.1.mdd`. Verify that the entry uses them. Add one case at a time for a loose file with the same key, a corrupt primary archive with a readable later volume, and a source with only a numbered volume. Verify that another dictionary's same-named resource is never returned.
- [ ] **Green:** Route `renderEntry` and `readResource` through the shared resolver. Try a loose file in the source's own `<stem>.files` folder, then, when the folder holds only that dictionary, its sibling files, then the primary MDD, then numbered volumes in numeric order. A loose file belongs to exactly one MDX: a folder with several dictionaries never lends them each other's sibling files. Keep the existing key normalization, file identity checks, and reader limits. Use the same discovery when reporting whether a source has resources. Do not make MDX lookup depend on MDD availability.
- [ ] **Refactor:** Replace the separate pronunciation and asset discovery paths. Keep resolution separate from the inline size policy so the current limit stays in effect until Phase C.

**Red and Green command:** `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml mdx_parity_resource_resolution`. Red: the rendered entry lacks an asset in a numbered archive. Green: rendering and direct resource reads share the expected bytes and precedence. Recheck the existing numbered-volume pronunciation regression.

**Loose ownership (Phase C recheck):** Before the fix, the resolver used the MDX folder itself, so two dictionaries in one folder shared every sibling file. Windows Red: the owner's entry loaded `img/foreign-loose.png` from the sibling `img/` folder and could not load its own loose file. Green: the owner loads `resources-v2.files/img/own-loose.png`, omits the foreign name, and the other dictionary loads `langnext-v2.files/img/foreign-loose.png`. The Rust test also checks direct reads: `img/foreign-loose.png` fails as `missing` for the owner while the other source reads its own bytes. Logs: `.nsh/tmp/mdx-loose-ownership-{red,green}.log`.

### Task 4: Follow MDD Resource Redirects

**Seam:** Resource. **Depends on:** Task 3. **Files:** `dictionary/{resources,tests}.rs` and the fixture generator.

- [ ] **Red:** Store a UTF-16LE `@@@LINK=` resource in the primary archive and its target in a numbered archive. `readResource` must return the target bytes. Then add separate cases for a missing target and a loop.
- [ ] **Green:** Recognize the MDD redirect form and resolve it through the same source scope and precedence. Stop on a repeated key or the existing hop limit. Return a stable resource failure for a broken redirect. Do not change MDX entry redirect semantics.

**Red and Green command:** `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml mdx_parity_resource_redirects`. Red: the caller receives the redirect record instead of the content. Green: the target resolves, broken redirects terminate, and unrelated resources still display.

## Phase B: Match Entry Navigation

### Task 5: Route Links to the Right Entry and Sense

**Seam:** Entry. **Depends on:** Tasks 1 and 2. **Files:** `dictionary-document.ts`, `dictionary-full-entry.tsx`, `dictionary-drawer.tsx`, `session.ts`, and the new Windows parity test and app.

- [ ] **Red:** At a known starting scroll position, activate `entry://#sense` and assert that the target is visible. Extend in separate cycles to plain `#sense`, `entry://word#sense`, a script-created `entry://` link, and `bword:`. Use a target below the viewport, so unchanged scroll cannot pass. Add a case in which only another enabled local source contains the target. Verify Back restores the prior source tab and position.
- [ ] **Green:** Map supported static and dynamic links to one typed host action. A fragment-only action does not issue a lookup. For cross-entry links, query enabled local sources only, retain their ordering, and prefer the source tab that issued the link if it has a match. Never call AI or an online dictionary from these links. Leave the current entry and history unchanged on a miss.
- [ ] **Green, positioning case:** Keep one scroll owner: the drawer's outer `Scroll`. After the current WebView reports readiness and layout, resolve the anchor position and use `ScrollRef.scrollTo`. Account for drawer content above the WebView. Ignore messages from inactive documents. Restore the recorded position on Back instead of issuing a new lookup.

**Red and Green command:** `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows --filter entry-navigation`. Red: the visible target or saved position does not change as expected. Green: each link reaches its target, and Back and a failed lookup leave the drawer in the correct state. Real checks: ODE `set` and the entry `委` in the third edition Chinese-English dictionary.

## Phase C: Load Assets on Demand and Retain Entry Fidelity

### Task 6: Qualify a Private WebView Resource Origin

**Seam:** Isolation. **Depends on:** Tasks 3 and 4. **Files:** `dictionary/resource_origin.rs`, `dictionary/mod.rs`, `src/platform/dictionary-native.ts`, `dictionary-full-entry.tsx`, `dictionary-document.ts`, and the Windows WebView gate files.

- [x] **Red:** With the inline production WebView, the large PNG fixture reported `transport-missing`. A valid PNG must decode to 512 × 512, not only report a successful resource read.
- [x] **Green:** The Windows Rust WebView serves numbered image URLs issued by the renderer. Each mount uses one dictionary reference and a fresh document ID. The worker uses the Phase A resolver with the existing 8 MiB read limit and a bounded queue. Replacing or closing the view revokes its lease. The TSX drawer still owns history and summary fallback.
- [x] **Gate:** The production view decodes the 787,127-byte PNG from a numbered MDD. A live listener passes both controls and receives no prohibited top-level, frame navigation, or image requests. The production WebView refuses requests outside its dictionary or session, including an escaped path, a nonexistent index, and a retired URL. The native handler also refuses a previously served URL after revocation. A same-folder dictionary cannot issue a URL for another source's loose asset.

**Red and Green command:** `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows --filter dictionary-resource-origin-isolation`. The same test reports `transport-decoded` after integration. Run `mise exec -- node .mise/tests/run-dictionary-webview.mjs --filter dictionary-resource-origin-isolation` for the listener gate. It asserts browser probe results and zero requests to all three production probe paths. A failed control or port conflict invalidates the run. The older inline gate also used a direct document. Its raw navigation reached the listener once. The fallback test now uses the same isolated document as the app and still attempts both requests at the original endpoints. The full gate passes all four cases with all five request counts at zero.

**Gate result (2026-12-03, Windows):** Failed. The origin served the entry and WebView2 decoded the 520 KiB image, but a dictionary script's top-level navigation reached the disallowed listener (`/navigation-probe=1`) before WebView2 denied it; NSH also logged that the navigation was not granted. The subresource probe stayed at zero. A CSP sandbox did not stop the request. The prototype is removed and no `runtimeOrigin` grant is present. Do not enable Phase C on this transport; choose another verified transport in a separate plan.

**Transport note:** NSH 0.8.0 does implement app-served URL schemes on Windows (`nsh_core::web_resource`; `nsh-platform-windows/src/native/web_scheme.rs` uses `WebResourceRequested`), but the TSX `WebView` exposes no scheme-registration prop.

**Custom-scheme prototype (Windows):** A test-only NSH app in `.nsh/tmp/mdx-transport/` loaded a valid 787,127-byte PNG through Rust `WebView::url_scheme`, with no new WebView capability. The direct document still sent one disallowed navigation request. Moving the entry into a sandboxed `srcdoc` iframe with only `allow-scripts`, and limiting the trusted outer page's `frame-src` to the custom scheme, preserved PNG decoding. The listener self-checks passed; top-level navigation, frame navigation and the external image each produced zero HTTP requests. The custom handler denied another dictionary's URL and a path outside the session. The revocation test failed before the lease check (`after:loaded`) and then passed (`after:refused`). Evidence: `red-retry.log`, `direct-scheme.log`, `session-red.log`, `session-green.log` in the prototype directory. These are prototype results, not production isolation evidence.

**Approved replacement (Windows only):** Use a Rust WebView only for the Windows dictionary content area. Keep the TSX drawer, navigation history and summary fallback. Serve local assets via the registered scheme and an active dictionary lease. Put the dictionary in an opaque sandboxed frame; the trusted outer page owns the bridge and forwards only typed actions from that frame. Do not add `runtimeOrigin`, WebView hosts or an HTTP service. This replaces the failed loopback approach, not its security criteria. An integration test also verifies that a script in the normal drawer cannot read the host document but can follow a dictionary link.

### Task 7: Retain Styles and Interactive Markup

**Seam:** Entry. **Depends on:** Task 6 for large resources. **Files:** `dictionary/render.rs`, `dictionary/resource_origin.rs`, `dictionary-document.ts`, and the Windows parity test and app.

- [x] **Red:** Check computed CSS for nested imports, conditions, cascade layers, and a checkbox label. In the production WebView, test image decoding for a large CSS background and a `srcset` candidate, text width after a local font loads, and hit testing and link activation for an image map. Each new case showed the missing style, fallback image, or inactive control before its change.
- [x] **Green:** Keep each stylesheet's base path and its `@import` media, layer and supports qualifiers. Walk cssparser tokens, including nested rules. Rewrite only parsed import and resource URLs, including CSS escapes. Leave text that contains `url(...)` inside a string unchanged. Serve CSS images and responsive image candidates through scoped resource URLs. Preserve map and area attributes and use the existing offline link bridge for hot spots. WebView2 refuses custom-scheme fonts from the opaque frame, so read verified local font types and inline them within the UTF-16 document limit. Keep the network policy and sandbox unchanged.
- [x] **Regression:** The concise English-Chinese `hello` keeps the header styles in light and dark. Browser checks verify that the drawer scrolls to its anchors and restores its position on Back. The Windows acceptance below records the actual comparison widths.

**Red and Green command:** `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows --filter entry-style`. Red: the nested stylesheet does not affect the visible entry. Green: each supported asset or control works and a missing optional asset leaves the text visible.

**CSS regression evidence:** Limit each stylesheet to 24 nested blocks and imports to four hops at the stylesheet root. The 32-block import first applied unwanted styles (`fixture-style-changed`). With the limit, WebView2 keeps the parent style and the visible sense. A pointer click toggles the checkbox at the same drawer scroll position. Keep `<` in media conditions and CSS text. Escape the closing-tag prefix only when writing a style element into the HTML. At a viewport 1,287 CSS pixels wide, WebView2 applies the matching width range, ignores the other range, and displays the exact generated strings. The range test initially reported missing styles and changed text. See `mdx-css-depth-{red,green}.log` and `mdx-css-range-final-{red,green}.log` in `.nsh/tmp/`.

**CSS path and import limits:** A relative stylesheet or image URL can reach the root, but cannot go above it. Before the fix, the test applied the out-of-root import and received a resource URL for the out-of-root image. After the fix, neither loads. The same entry still applies the valid import and decodes its 512 × 512 background. A second test exhausts the entry's shared budget of 32 attempted import reads with repeated imports that produce no rules. The early style still applies, but later imports in a separate style element and in a duplicate record do not. A pointer click still toggles the visible sense, and the drawer stays at the same scroll position. See `mdx-css-path-{red,green}.log` and `mdx-css-import-budget-{red,green}.log` in `.nsh/tmp/`.

**Windows evidence:** The 787,127-byte background and responsive candidate both decode. A nested stylesheet using CSS hex and simple escapes in quoted and unquoted URLs fails before the parser change and decodes both local backgrounds after it. The 546,860-byte Ahem fixture loads and gives four glyphs a width of 100 CSS pixels. The browser hit test distinguishes points inside and outside the image area, and the hot spot follows a dictionary link. Computed styles confirm nested import paths, screen and print conditions, supports filtering, and cascade priority. The checkbox expands and collapses the sense through its label. Full production gate: all six forbidden request counts remain at zero. The installed concise English-Chinese `hello` matches the reference heading size, weight, and authored phonetic color in both themes at the same measured article width.

### Task 8: Play Long Dictionary Audio

**Seam:** Entry. **Depends on:** Task 6. **Files:** `dictionary-audio.ts`, `dictionary-full-entry.tsx`, `dictionary/resource_origin.rs`, and the Windows parity test and app.

- [x] **Red:** The six-second WAV from a numbered MDD failed promptly on the short-clip path. A delayed read for an older click also reached the player after the newer pronunciation had started.
- [x] **Green:** Keep `Sound` for short clips. On its quota error, stage recognized recording bytes in the app-owned data directory and play the generated local file URL with `AudioPlayer`. The native resolver reads the current dictionary; the page cannot choose the player URL or a filesystem path. Dispose of the player before removing its file. Ignore superseded results on later clicks, replacement, and close. Report missing media without changing the entry or the drawer's scroll offset.

**Red and Green command:** `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows --filter long-dictionary-audio`. WebView2 activates the sound control; the Windows player reports playback start and natural end. Changing entries stops a running clip. A late older read does not play. A missing WAV shows the notice while the selected entry and scroll offset stay the same. ODE `hello` still plays its original 18,808-byte MP3 from the numbered archive without using TTS.

### Task 9: Render Local Inline Media

**Seam:** Entry. **Depends on:** Task 6. **Files:** `dictionary/{render,resource_origin}.rs`, `dictionary-document.ts`, and the Windows parity test and app.

- [x] **Red:** The production drawer omitted the controls for the local WAV, the H.264 MP4, and the audio with a source child. Once those controls played, the old frame continued to play when a test held its replacement pending.
- [x] **Green:** Keep native controls and local sources. Serve the WAV and H.264 MP4 through the existing lease with the correct MIME types. The tested full responses do not need byte ranges. Do not grant autoplay or remote playback. When a read-only drawer keeps an old document visible during a load, pause its media before replacing it. Closing the view disposes its frame and lease.

**Red and Green command:** `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows --filter inline-dictionary-media`. On Windows, pointer clicks start playback and advance the local media clock. The video presents decoded 320 × 160 frames. The source child plays after an unusable source is skipped. The pause test holds the outgoing frame and checks that its clock stops before the next render completes. The Windows tests also click media controls for an unreadable redirect and a corrupt WAV. Both report a browser media error and keep the entry and the existing drawer scroll offset. The isolation gate verifies zero requests to a disallowed media endpoint.

### Task 10: Qualify Additional Local Resource Types

**Seam:** Entry. **Depends on:** Tasks 7–9. **Files:** `dictionary/{resources,render,resource_origin}.rs`, `dictionary-audio.ts`, and the Windows parity test and app.

- [x] **Red:** Verify each synthetic resource in portable GoldenDict-ng v26.11.1 first. Its article displays a 64 × 32 SVG and a 48 × 24 LZW TIFF. The Windows audio session for the reference process gives a nonzero peak for the 2.6-second narrowband Speex tone. Langnext initially reports a decode error for each image and a playback failure for Speex.
- [x] **Green:** Rasterize static SVG assets with resvg. Do not load embedded images, external references, or scripts. Decode TIFF with image-rs and replace both image types with bounded PNG responses. Decode Ogg Speex off the UI thread with the Rust Speex decoder, limit the output, and give PCM WAV to the normal local player. No new network or file access is granted.

**Red and Green command:** `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows --filter additional-dictionary-resources`. WebView2 decodes and displays both images. The native tests check their center pixels and reject oversized SVG; the Speex test checks 20,800 non-silent PCM samples at 8 kHz, and the real Windows player starts the original dictionary pronunciation. This qualifies the tested static SVG, LZW TIFF, and Ogg Speex fixtures. It does not qualify inline SVG, other TIFF variants, or non-Ogg Speex.

## Failure Behavior and Isolation

- Keep the current entry and outer scroll on a failed in-entry link, pronunciation, or media request. When WebView2 replaces a blocked frame navigation with an error document, the trusted shell restores the sandboxed entry frame at the same location. The restored image must decode; a persistent script that repeats the blocked navigation gets a static view. Only a document failure may fall back to the structured summary.
- Retain the native reader's file, block, record, and redirect limits. Reject absolute and escaping paths, including symlink or junction escapes from the loose-file root. A dictionary may not name resources in another dictionary or in arbitrary user files. Loose files are scoped to the source's own `<stem>.files` folder. A folder that holds exactly one dictionary lets it read its sibling files; a folder with several dictionaries exposes no dictionary's sibling files to another.
- When the inline budget drops assets to keep a record within the document limit, keep the article and report that some images, styles, or media are unavailable. Do not let the asset-free article appear complete.
- Keep dictionary HTML, URLs with session tokens, and file contents out of ordinary logs. Do not ship customer dictionaries as fixtures. Keep the current script acknowledgment. It does not substitute for origin and resource isolation.
- When the new service is not permitted, keep the current inline budget and report that large or unsupported assets are not covered by that mode.

## Final Validation and Rollout

1. Run `mise run verify` at each phase boundary. If the pre-existing OCR removal race recurs under default test concurrency, run that test alone, run `mise run test -- --jobs 4`, and run `mise run build` separately if `verify` did not reach it. Record both the original failure and the retry, without changing OCR.
2. Run `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows` once the parity suite exists. Run the full Windows WebView gate before Phase C release. Keep real-data acceptance separate from synthetic automated fixtures.
3. Compare GoldenDict-ng with Langnext on the same data: ODE `close up` (both senses), `HELLO` (case), `hello` (original pronunciation), and `set` (cross-entry anchor); `委` (same-page anchor); concise English-Chinese `hello` (header styles). Record pass, fail, or not tested for each. Test each permission or resource failure without leaving the current entry.
4. Rebuild only derived lookup indexes, not imported settings or dictionary files. Release Phase C only after approval and a passing Windows isolation gate. Commit each completed task locally; do not push without a request.

### Windows acceptance (2026-12-03)

Verified `08838d2` in worktree `dsh-4ef58653-0709`. GoldenDict-ng v26.11.1 ran from its official Windows archive, verified against the release SHA-256. Its portable test configuration and indexes used dictionary copies. The initial reference run had default online sources. They were disabled in the test copy, and the final comparisons used the local sources only. The reference test process and its loopback inspector were closed after the runs. The comparison did not change the original dictionary files, user settings, or application code.

| Real case | GoldenDict-ng | Langnext on Windows |
| --- | --- | --- |
| ODE `close up` | Pass. The article shows the business-use sense and the sense for an opening that gets smaller. | Pass. The rendered WebView2 entry shows both senses. |
| ODE `HELLO` | Pass. It finds `hello`. | Pass with the derived index ready. The MDX header says `KeyCaseSensitive="No"`. Before indexing, the fallback only finds exact keys, as specified in Task 2. |
| ODE `hello` pronunciation | Difference. The original icon still has a dynamic `sound://` link. A pointer click produced no audio on the reference process. The same process and meter passed the Speex control. | Pass. The icon plays the original 18,808-byte MP3 from the numbered MDD without TTS. An absent clip leaves the entry visible. |
| ODE `set` → `mug` | Pass. The link opens `mug` at `mug__2`. | Pass. The production drawer opens `mug` and scrolls 92 points to `mug__2`. The target is visible at the top of the drawer viewport. |
| Chinese-English Dictionary (3rd ed.) `委` | Pass. The link to `hycd_3rd_part_15` moves within `委`. | Pass. The production drawer scrolls 498 points to `hycd_3rd_part_15`, shows the target at the top of its viewport, and keeps `委` active. |
| Concise English-Chinese `hello` | Pass in light and dark. Bold 180% heading and authored `dodgerblue` phonetic text. The reference dark filter adjusts the displayed blue. | Pass in light and dark. Bold 180% heading and authored `dodgerblue` phonetic text. |

**Equal-width style comparison:** Both apps measured an article width of 854 CSS pixels in both themes at 100% scale (`document.documentElement.clientWidth` and `visualViewport.scale`). The earlier comparison used the window width for Langnext and is superseded. The WebView2 probe checks the actual article again after the view resizes. Run `mise exec -- nsh test .nsh/tmp/concise-styles.test.ts --target windows`. See `mdx-concise-equal-width-{red,green}.log` and `mdx-concise-equal-width-{light,dark}-reference.log` in `.nsh/tmp/`.

**Loose asset ownership:** A source reads loose files only from its own `<mdx-stem>.files` folder. Before the fix, two dictionaries in one folder shared every sibling file: Windows Red reported `owner-own-loose-missing | owner-foreign-loose-loaded | foreign-own-loose-loaded`. After the fix, the owner loads `resources-v2.files/img/own-loose.png`, refuses the sibling name, and the other source loads its own 128 × 128 `langnext-v2.files/img/foreign-loose.png` rather than the 512 × 512 sibling. The Rust test also checks direct reads: the sibling name returns `missing` for the owner. A legacy sibling file in `img/` stays valid and unreadable, because that fixture folder holds several dictionaries. A folder with exactly one dictionary keeps its sibling files: the real `Tab牛朗韦柯反查合集` dictionary stores `nlwk.css`, `hytycfc.css`, and `nlwk.js` beside its only MDX. Restricting every folder to `<stem>.files` broke that entry's CSS and tab script. Now the entry passes `nlwk-css-loaded | nlwk-js-loaded | nlwk-text-shown`, with the blue selected tab and numbered sections visible in the screenshot. Rust tests `mdx_parity_loose_resources_beside_a_single_dictionary` and the `.files`-first precedence case cover both sides. Logs: `nlwk-loose-{red,green}.log`, `nlwk-regression-gate.log`. Run `mise exec -- nsh test .mise/tests/dictionary-webview.test.ts --target windows --filter 'loose assets'`; logs `mdx-loose-ownership-{red,green}.log`.

**Inline resource notice:** When the renderer retries a record without assets to fit the document budget, `LocalRenderedEntry.assetsDropped` is true. `DictionaryFullEntry` then shows `dictionary.fullEntry.resourcesUnavailable` above the article, in English and Chinese. The `inline-budget` fixture links the large background twice. Windows Red showed the plain article with no notice; Green shows the same article and the notice in light and dark. Screenshots `mdx-inline-limit-notice-{light,dark}.png`; logs `mdx-inline-limit-{red,green}.log`.

**Real drawer proof:** Run `mise exec -- nsh test .nsh/tmp/mdx-real-landing.test.ts --target windows` with the installed sources. The probe marks the authored target without moving it or controlling the drawer. Both cases require a nonzero outer scroll offset and check the target position against the actual viewport. Screenshots show the target marker at the viewport top; without following the link the marker for `委` stays 498 points below the viewport top and `mug` does not open.

**Automated checks:** Windows MDX parity passed 38/38, including both inline-budget themes. The installed ODE `close up` and `HELLO` lookups, both real drawer landings, and both concise style cases passed again. The CSS text regression changed from `css-literal-changed` to `css-literal-preserved`: the authored `url(...)` text stays visible, and the real background in the same rule group decodes. The two inline media failure tests check both the entry and its outer scroll. Windows isolation passed 5/5 with both listener controls. All six forbidden endpoint counts were zero: inline navigation and subresource, entry frame navigation, top-level navigation, image, and media. The large PNG decoded from its numbered MDD, and cross-source, escaped, out-of-bounds, and revoked URLs were denied. In the same Windows run, the exact foreign asset URL decodes in its live owning view before and after the other dictionary rejects it. The owner stays mounted. The drawer probe requires a new frame time origin and a decoded local image after the blocked navigation. The same entry stays visible at the same scroll offset. The fifth gate case loads two dictionaries that share a folder: each loads the image from its own `<stem>.files` folder, and the owner refuses the other source's sibling name. The Rust dictionary suite passed 87/87. The installed ODE playback and missing-audio checks passed 2/2.

**Full validation after the fifth audit fixes:** The generated validator, format, lint, type checks, and Rust tests passed. `mise run verify` exited 1 with 1,156 NSH tests passed, 1 failed, and 12 skipped. The only failure was `settings-ocr-remove-baidu` disabled. The isolated OCR retry failed the same way. The four-job full rerun passed with 1,157 NSH tests passed, 0 failed, and 12 skipped. The separate release build passed. See `.nsh/tmp/mdx-sixth-audit-{verify,ocr-single,jobs4,build}.log`. The earlier runs with the same OCR failure remain recorded as failures, including `.nsh/tmp/mdx-third-audit-*.log` and `.nsh/tmp/mdx-fourth-audit-*.log`. Mr. Julian accepted this known OCR failure as the only verification exception. No OCR behavior or test was changed. No rebuild, merge, or push was performed on `main`.

**Loose-asset regression fix (`704f5c5`):** Restricting every source to `<stem>.files` broke the real `Tab牛朗韦柯反查合集` dictionary, which keeps `hytycfc.css`, `nlwk.css`, and `nlwk.js` beside its only MDX. A folder with exactly one dictionary now lends it those sibling files; a folder with several dictionaries still refuses them. The real entry changed from `nlwk-css-missing | nlwk-js-missing | nlwk-text-shown` to `nlwk-css-loaded | nlwk-js-loaded | nlwk-text-shown`, and the screenshot shows the blue selected tab and numbered sections. Windows gate 5/5 with six zero counts and parity 38/38 passed again. Default verification reported 1,157 passed, 1 failed, and 12 skipped with only the known OCR failure. The first four-job run also timed out the unrelated `provider storage: delayed duplicate Save` case at 30 s; it passed alone in 2.0 s, and the four-job retry reported 1,157 passed, 1 failed, and 12 skipped with the OCR failure only. The isolated OCR retry failed the same way. The release build passed. Logs: `.nsh/tmp/nlwk-{loose-red,loose-green,regression-gate,regression-parity,regression-verify,regression-jobs4,regression-jobs4-retry,regression-build}.log`.

**Local feature and audit commits:** `7cf0aa8` (resource lease), `0c09cc7` (styles and controls), `47694d2` (long pronunciation), `060a0f5` (inline media), `5d56fc1` (format decoding), `3d6a7eb` (real drawer landings), `e7c1c2b` (escaped CSS URLs), `0dba241` (failure behavior), `386ab95` (CSS token boundaries), `52c97db` (live lease and frame recovery), `db8887d` (CSS block limit), `6d5aa4c` (CSS width ranges and text), `9375bb6` (CSS root bounds), `553e79a` (entry-wide import budget), `f1458c4` (per-dictionary loose assets and inline notice), `592e7e4` (lint fix), `af487b5` (two-theme inline notice test), and `704f5c5` (sibling assets for a lone dictionary).

## Deferred Compatibility and Open Decision

- Follow-up cases: optional accent and punctuation matching, legacy engine and resource encodings, files over the reader limit, registration-protected dictionaries, and full entries on other platforms. Qualify each with a specific legal fixture and a reference-app result before claiming support. An existing parser branch or MDD file read is not proof of rendering or playback.
- Do not widen WebView network permissions. The approved Windows resource transport does not listen on HTTP.
