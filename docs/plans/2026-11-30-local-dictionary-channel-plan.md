# Implementation Plan

**Goal:** Add a local MDict (.mdx/.mdd) dictionary channel to Langnext: a structured summary for the existing dictionary card, plus a full-entry view that renders the dictionary's own HTML in a WebView with MDD assets inlined and links routed back to the app.

**Inputs:** Mr. Julian's 2026-11-30 decisions (lightweight extraction for term, phonetics, and top senses; a "Open full entry" action that renders the original HTML in NSH WebView; MDD CSS and images inlined; `entry://` re-query, `sound://` native playback, `@@@LINK=` resolved natively); the existing Dictionary capability (`src/features/dictionary/`, `src/integrations/dictionary/`); the shared capability settings host; NSH WebView and Sound APIs; `mdict-analysis-rs` rev 3bf852296b9e9500ef97c353c027f092501db144.

**Assumptions:**

- The summary stays heuristic. It fills the existing card and the Anki flow; it is allowed to be plain text and to degrade on rich dictionaries.
- The full-entry view is the fidelity path. It renders the record HTML as a document, not a parsed structure.
- MDD is read for CSS, images, fonts, and audio bytes; files are never copied into app storage.
- `@@@LINK=` redirects are followed natively, up to 5 hops, before summary or full rendering.
- One WebView sits inside the docked drawer with a clamped height (120-600 pt) and its own scroll. The bridge reports content height; the drawer stays resizable.
- NSH has no directory picker and `Picker.pickFiles` returns bytes without paths, so folder and file selection use `rfd` dialogs in the native crate on Windows. Other platforms accept a typed path in Phase 1.
- No `nsh.json` capability change is needed; native code reads configured paths directly, like the existing Win32 modules.
- Demo-stage app: no compatibility shims for earlier local-channel configs.

**Architecture:** Two layers share one native dictionary library. `DictionaryNative.lookupLocal` returns a `LocalDictionaryHit` built by a heuristic extractor: term, phonetics, gloss lines, and a reference to the dictionary file and term for later rendering. The `local` channel maps that to `DictionaryEntry` and adds `fullEntry: { dictionary, term }`. When the user chooses "Open full entry", a second native call, `DictionaryNative.renderEntry`, resolves the record HTML, follows redirects, inlines MDD CSS and images as `<style>` and `data:` URIs, sanitizes untrusted markup, and returns an HTML fragment. The TSX side wraps that fragment in a document with theme CSS, a strict CSP, and one host-injected bridge script that reports height and forwards `entry://` and `sound://` clicks.

**Tech Stack:** NSH 0.7.0 Mixed (TSX plus `ext/langnext-native`), NSH `WebView`, NSH `Sound`, `mdict-analysis-rs`, `scraper`, `rfd` on Windows, `nsh/test`, `cargo test`, and mise.

---

## Current Architecture Findings

| Fact | Evidence |
| --- | --- |
| Dictionary is a capability with channels | `CapabilityId` includes `"dictionary"`; one channel (`ai`) in `src/integrations/dictionary/index.ts` |
| The drawer renders structured entries only | `src/features/quick-translate/dictionary-drawer.tsx` line 246 renders `DictionaryEntryView` inside a measured `Scroll` |
| Channel results are typed | `DictionaryLookupResult` = `{ kind: "entry"; entry } | { kind: "not_found"; term }` in `src/integrations/dictionary/types.ts` |
| `not_found` currently stops the chain | `executeLookupChain` wraps every `execute` result as `done` in `src/features/dictionary/lookup.ts` |
| NSH WebView takes an HTML string and a base URL | `WebViewHostProps`: `html`, `baseUrl`, `injectedJavaScript`, `onMessage`, `javaScriptEnabled`, `scrollable` |
| WebView navigation cannot be cancelled | `WebViewRef` exposes `load`, `stopLoading`, `evaluate`, `injectJavaScript`; navigation events carry no cancel hook |
| Short sounds load from bytes | `Sound.load(src: string | Uint8Array)` accepts encoded bytes; limit 5 s and 8 MB encoded |
| MDD keys are root-relative, but the separator varies | v2 demo keys: `\1.jpg`, `\inline0.css`, `\mdict.gif`, `\test.spx`; v3 demo keys: `/inline1.css`, `/test.spx` |
| Native modules are not capability-gated | `screen_capture.rs` uses Win32 APIs while `nsh.json` declares no screen capability |

## Full-Entry Rendering Decision

The requested `javaScriptEnabled={false}` and the requested link routing cannot both hold: with page JavaScript off, `window.nsh.postMessage` and `injectedJavaScript` do not run, so `entry://` clicks and height reports cannot reach the app. The plan therefore keeps the web view's JavaScript engine on for **one host-injected bridge** and makes dictionary scripts inert:

- The native sanitizer removes `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<base>`, every `on*` attribute, and every `javascript:` URL.
- The composed document carries a CSP meta tag: `default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; script-src 'none'`. The page cannot load the network, run a page script, or fetch a file.
- The bridge is injected through `injectedJavaScript` and is the only script that runs. Task 8 verifies on Windows that the injected script executes under this CSP. If the platform blocks it, fall back to JavaScript off, a fixed height, and inert links.

## Data Flow

1. The user adds `local`, configures folders and/or imports .mdx files; `LocalDictionaryConfig` is saved in the dictionary collection.
2. `lookupWord` runs enabled channels in order. The local channel checks `sourcesAvailable`, then calls `lookupLocal(term, files, directories)`.
3. Native resolves sources (files first, then directory entries), follows `@@@LINK=`, and extracts a summary from the first hit. The channel returns `{ kind: "entry", entry }` with `fullEntry` set.
4. The card shows the summary and an "Open full entry" action.
5. The action calls `renderEntry(dictionary, term)`. Native returns a sanitized fragment with assets inlined. TSX composes the document and shows the WebView.
6. Bridge messages: `height` resizes the view, `entry` runs a new lookup, `sound` calls `readResource` and plays the bytes through `Sound`.

## File Map

- Create: `ext/langnext-native/src/dictionary/mod.rs` — DTOs, library cache (MDX + lazy MDD), source resolution, scan/lookup/availability/resource/picker methods.
- Create: `ext/langnext-native/src/dictionary/extract.rs` — summary extraction from HTML (text blocks, part of speech, phonetics) and unit tests.
- Create: `ext/langnext-native/src/dictionary/render.rs` — redirect resolution, resource lookup, CSS and image inlining, sanitizer, link preservation, and unit tests.
- Create: `ext/langnext-native/tests/fixtures/mdict/demov2.mdx` and `demov2.mdd` — MIT fixture from `mdict-analysis-rs` rev 3bf8522.
- Modify: `ext/langnext-native/Cargo.toml`, `ext/langnext-native/src/lib.rs`.
- Modify: `src/integrations/dictionary/types.ts` — add `DictionaryEntry.fullEntry?: { dictionary: string; term: string }`.
- Create: `src/integrations/dictionary/channels/local.tsx` — config schema, runtime interface, channel factory, native adapter.
- Create: `src/integrations/dictionary/channels/local.test.ts` — channel tests with a fake runtime.
- Modify: `src/integrations/dictionary/index.ts` — export and register the local channel.
- Create: `src/features/quick-translate/dictionary-document.ts` — `buildEntryDocument`, bridge script, bridge message parser, theme CSS.
- Create: `src/features/quick-translate/dictionary-document.test.ts` — document and parser tests.
- Create: `src/features/quick-translate/dictionary-full-entry.tsx` — WebView view, loading and fallback states, bridge handling.
- Create: `src/features/quick-translate/dictionary-audio.ts` — `sound://` playback through `readResource` and `Sound`.
- Modify: `src/features/quick-translate/dictionary-entry.tsx` — "Open full entry" action when `fullEntry` is present.
- Modify: `src/features/quick-translate/dictionary-drawer.tsx` — full-entry mode, fallback height, back control.
- Create: `src/features/quick-translate/__tests__/dictionary-full-entry-app.tsx` and `src/features/quick-translate/dictionary-full-entry.test.tsx` — headless component and drawer tests.
- Modify: `src/framework/integrations/chain.ts`, `chain.test.ts`, `src/features/dictionary/lookup.ts`, `dictionary.test.ts` — not-found fallthrough.
- Create: `src/features/settings/__tests__/local-dictionary-app.tsx` and `src/features/settings/local-dictionary.test.tsx`.
- Modify: `src/features/settings/settings.test.tsx` (only assertions that count dictionary channels), `locales/en.yml`, `locales/zh-CN.yml`.

## Seams

- **Seam:** `DictionaryNative.scanLocal(directory)` — .mdx files with title, entries, bytes, companion-MDD flag, or error.
- **Seam:** `DictionaryNative.lookupLocal(term, files, directories)` — first summary hit, with `@@@LINK=` resolved.
- **Seam:** `DictionaryNative.renderEntry(dictionary, term)` — sanitized HTML fragment with inlined assets, or `null`.
- **Seam:** `DictionaryNative.readResource(dictionary, path)` — MDD bytes for audio.
- **Seam:** `createLocalDictionaryChannel(runtime)` — config, describe, readiness, validate, saveAvailable, execute.
- **Seam:** `buildEntryDocument(fragment, theme)` and `parseEntryBridgeMessage(raw)` — pure document and bridge contracts.
- **Seam:** `runChain` with `policy.continueOnValue` — a miss does not stop later channels.
- **Seam:** `DictionaryFullEntry` and the drawer's full-entry toggle — summary-to-full and back transitions.

## Tasks

### Task 1: Native scan of a dictionary folder

**Seam:** `DictionaryNative.scanLocal`

**Outcome:** Scanning the fixture folder returns one entry with title, 7 entries, size, and a companion MDD flag.

**Files:** `ext/langnext-native/src/dictionary/mod.rs`, fixtures, `Cargo.toml`, `lib.rs`.

**Steps:**

- [ ] **Red:** Copy `demov2.mdx` and `demov2.mdd` from `mdict-analysis-rs` and add `dictionary::tests::scan_lists_the_fixture_dictionary`: temp folder, one .mdx and one .mdd, expect `title` non-empty, `entries` 7, `bytes` > 1000, `hasResources` true.
- [ ] **Green:** Add `mdict_analysis` (git rev, `default-features = false`), `scraper = "0.29"`, Windows `rfd = { version = "0.18", default-features = false }`. Define `LocalDictionaryInfo` with `#[derive(JsObject)]`, register `DictionaryNative` in `lib.rs`, implement `scan_local` with `read_dir`, `MDX::try_new`, `header().get("Title")`.
- [ ] **Green:** Cache scan metadata by `(path, modified, len)` and record fixture provenance (MIT, commit 3bf8522) in a comment.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::scan_lists_the_fixture_dictionary` — red: missing method; green: 1 passed.

### Task 2: Native summary lookup and redirects

**Seam:** `DictionaryNative.lookupLocal`

**Outcome:** `css` returns two glosses; a missing term returns `null`; `@@@LINK=graphic` resolves to the graphic entry.

**Files:** `ext/langnext-native/src/dictionary/extract.rs`, `mod.rs`.

**Steps:**

- [ ] **Red:** Extractor tests: `<p>n. a fruit</p><p>v. to pick</p>` yields two senses with parts of speech; `<span class="phon">/ˈæpəl/</span>` yields a phonetic; `<script>` text is ignored; empty HTML yields `None`.
- [ ] **Red:** `dictionary::tests::lookup_returns_summary`: `css` hit has two glosses containing `green` and `red`; `missing-term` returns `None`; `internal redirect to "graphic"` returns term `graphic`.
- [ ] **Green:** Implement the walker (emit a line at `br` and block boundaries, collapse whitespace, drop blanks and duplicates, cap 8 lines at 400 chars), part-of-speech stripping, IPA collection, and `@@@LINK=` following (max 5 hops).
- [ ] **Green:** Implement the cache as `Mutex<Library>` with a 4-entry LRU keyed by path and invalidated by modification time and size; skip unreadable files with a warn log.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::lookup` — red: fails; green: passes.

### Task 3: Native full-entry rendering with inlined MDD assets

**Seam:** `DictionaryNative.renderEntry`

**Outcome:** `css` renders with the MDD stylesheet inlined and no `<link>`; `graphic` has a `data:image/gif` source; `@script` and handlers are removed; link schemes survive.

**Files:** `ext/langnext-native/src/dictionary/render.rs`, `mod.rs`.

**Steps:**

- [ ] **Red:** Tests against the fixture:
  - `render_entry(demov2.mdx, "css")` contains `<style` and no `<link`; keeps `This line should appear green.`
  - `render_entry(demov2.mdx, "graphic")` contains `src="data:image/gif;base64,`.
  - `render_entry(demov2.mdx, "index")` keeps `href="entry://index#section name"` and `href="source://#"` is rewritten to `#`.
  - Synthetic sanitizer test: `<script>`, `onclick=`, `javascript:`, `<iframe>`, `<object>` are removed.
- [ ] **Green:** Resolve resources by normalizing the reference: strip `#` and query, treat a relative path as root-relative, then try `/path`, `\path`, and `path` against the MDD. The v2 fixture stores `\inline0.css` and `\mdict.gif`; v3 demo files store `/inline1.css`. Look up MDD with `MDD::try_new` and `lookup`.
- [ ] **Green:** Replace `<link rel="stylesheet">` with `<style>`; rewrite CSS `url()` references against the CSS path; replace `<img src>` with a data URI from a small MIME table (png, gif, jpeg, webp, svg, woff2); cap 512 KB per asset and 4 MB per entry; count skipped assets in `missingAssets`.
- [ ] **Green:** Sanitize: drop `script/iframe/object/embed/form/base` and `meta[http-equiv=refresh]`, drop `on*` attributes, keep only `entry://`, `sound://`, and `#` hrefs, add `rel="noopener"` to anchors.
- [ ] **Green:** Follow `@@@LINK=` before rendering and return the target term.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::render` — red: fails; green: passes.

### Task 4: Native resource bytes, availability, and pickers

**Seam:** `DictionaryNative.readResource`, `sourcesAvailable`, `pickLocalDirectory`, `pickLocalFiles`

**Outcome:** Audio bytes can be read from MDD; availability is a cheap stat check; Windows users can pick a folder or .mdx files.

**Files:** `ext/langnext-native/src/dictionary/mod.rs`, `Cargo.toml`.

**Steps:**

- [ ] **Red:** `dictionary::tests::reads_mdd_audio_bytes`: `read_resource(demov2.mdx, "/test.spx")` returns bytes starting with `OggS` (the demo stores `\test.spx`). `dictionary::tests::sources_available`: empty config false, missing path false, fixture true.
- [ ] **Green:** Implement `read_resource` through the cached lazy MDD; implement `sources_available` with `Path::is_file` plus one `read_dir` per directory.
- [ ] **Green:** Implement `pick_local_directory` and `pick_local_files` with `rfd::AsyncFileDialog` (not the blocking dialog) under `#[cfg(windows)]`; off Windows return `Err("unsupported")`.

**Validation:** `cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary::tests::reads_mdd_audio_bytes` and `...::sources_available` — red: fails; green: passes. Manual dialog check in Task 10.

### Task 5: Dictionary chain continues past not-found

**Seam:** `runChain` with `policy.continueOnValue`

**Outcome:** A local miss falls through to AI; when both miss, the first miss wins.

**Files:** `src/framework/integrations/chain.ts`, `chain.test.ts`, `src/features/dictionary/lookup.ts`, `dictionary.test.ts`.

**Steps:**

- [ ] **Red:** Chain test: values 1, 2, 3 with `continueOnValue: () => true` returns 1; a false predicate returns the first value at once.
- [ ] **Green:** Add `continueOnValue?(value: unknown): boolean`; remember the first continued value and return it as `done` when nothing later succeeds.
- [ ] **Red:** Dictionary test: local returns `not_found`, AI returns an entry, expect the AI entry and `channelId "ai"`; both miss returns the local result.
- [ ] **Green:** Pass the policy from `executeLookupChain` with `value.result.kind === "not_found"`.

**Validation:** `nsh test src/framework/integrations/chain.test.ts` and `nsh test src/features/dictionary/dictionary.test.ts` — red: new case fails; green: pass.

### Task 6: Local channel returns summary plus a full-entry reference

**Seam:** `createLocalDictionaryChannel(runtime)`

**Outcome:** A hit maps to `DictionaryEntry` with `fullEntry: { dictionary, term }`; misses, cancellation, and native failures map as specified.

**Files:** `src/integrations/dictionary/types.ts`, `channels/local.tsx`, `channels/local.test.ts`.

**Steps:**

- [ ] **Red:** Extend `DictionaryEntry` with `fullEntry?: { dictionary: string; term: string }`; channel tests cover:
  - config defaults `{ directories: [], files: [] }`; parse trims strings, rejects non-strings, caps 32 sources;
  - `describe` reports the source count or "Not configured";
  - `readiness` `unconfigured` without sources or when `sourcesAvailable` is false;
  - `execute` maps a hit to `{ kind: "entry", entry }` with phonetics, senses, and `fullEntry`; `null` to `not_found`;
  - aborted signal throws `cancelled`; a rejected runtime throws `unknown`.
- [ ] **Green:** Implement the runtime interface, native adapter (`scanLocal`, `lookupLocal`, `renderEntry`, `readResource`, `sourcesAvailable`, pickers), config schema, and definition; export `localDictionaryChannel`.

**Validation:** `nsh test src/integrations/dictionary/channels/local.test.ts` — red: module missing; green: pass.

### Task 7: Document builder and bridge protocol

**Seam:** `buildEntryDocument`, `parseEntryBridgeMessage`, `ENTRY_BRIDGE_SCRIPT`

**Outcome:** The composed document carries a strict CSP, theme CSS, and the fragment; the parser accepts height, entry, and sound messages and rejects malformed input.

**Files:** `src/features/quick-translate/dictionary-document.ts`, `dictionary-document.test.ts`.

**Steps:**

- [ ] **Red:** `buildEntryDocument(fragment, theme)` test: output starts with `<!doctype html>`, contains the CSP meta, uses the theme's background and foreground values, and embeds the fragment unchanged. The component builds `theme` from `token("background")`, `token("foreground")`, and `token("primary")`.
- [ ] **Red:** `parseEntryBridgeMessage` tests: `{"type":"height","height":480}` returns 480 and clamps to 120-600; `NaN` and missing fields return `null`; `entry://ask` and `sound://test.mp3` parse; unknown types return `null`.
- [ ] **Red:** `ENTRY_BRIDGE_SCRIPT` contains `postMessage`, `entry://`, `sound://`, and a `ResizeObserver`.
- [ ] **Green:** Implement the constants and functions; export the theme parameter type.

**Validation:** `nsh test src/features/quick-translate/dictionary-document.test.ts` — red: module missing; green: pass.

### Task 8: Full-entry WebView and drawer integration

**Seam:** `DictionaryFullEntry` and the drawer's full-entry toggle

**Outcome:** The card shows "Open full entry" when `fullEntry` exists; the drawer swaps to the WebView with a back action; headless (no WebView) shows the fallback notice; `sound://` plays bytes through `Sound`.

**Files:** `src/features/quick-translate/dictionary-full-entry.tsx`, `dictionary-entry.tsx`, `dictionary-drawer.tsx`, `dictionary-audio.ts`, `__tests__/dictionary-full-entry-app.tsx`, `dictionary-full-entry.test.tsx`.

**Steps:**

- [ ] **Red:** Entry view test: with a `fullEntry` entry and an `onOpenFullEntry` callback the button `quick-translate-dictionary-drawer-full-entry` appears; without `fullEntry` it does not.
- [ ] **Red:** Drawer test app: mocked `DictionaryNative.renderEntry` returns a fragment; pressing the button shows `quick-translate-dictionary-drawer-full-entry-back`; pressing back restores the summary. Headless runs report no WebView (`WebView.available()`), so the component shows `dictionary.fullEntry.unavailable` and keeps the summary.
- [ ] **Red:** `parseSoundHref` (or equivalent) maps `sound://test.spx` to `/test.spx`; a mocked `readResource` returns bytes and the audio helper calls `Sound.load`.
- [ ] **Green:** Implement `DictionaryFullEntry`: load via an effect with a request counter; compose with `buildEntryDocument`; render `WebView` with `injectedJavaScript={ENTRY_BRIDGE_SCRIPT}`, `onMessage`, `scrollable`, `style={{ height }}`, and `javaScriptEnabled` on; on `onError` or unavailable show the notice; route `entry` messages to `onDrillDown` and `sound` messages to `playDictionarySound`.
- [ ] **Green:** Add the entry-view action, drawer `fullEntryOpen` signal, back control, and height clamp; add `dictionary.fullEntry.*` keys to both locales.

**Validation:** `nsh test src/features/quick-translate/dictionary-full-entry.test.tsx` — red: modules missing; green: pass. Manual WebView check in Task 10.

### Task 9: Settings UI, registration, and localization

**Seam:** `LocalDictionarySettings`, `dictionaryChannelDefinitions`

**Outcome:** The dictionary settings page offers `local`, lists folders and imported files, previews scan results, and saves only a valid config.

**Files:** `channels/local.tsx`, `index.ts`, `src/features/settings/__tests__/local-dictionary-app.tsx`, `local-dictionary.test.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `settings.test.tsx` (channel-count assertions only).

**Steps:**

- [ ] **Red:** Settings test app with the real channel and a fake runtime: empty hint; add folder calls `pickDirectory` and updates the draft; two seeded scan results render titles and counts; removing a folder disables Save.
- [ ] **Green:** Implement the Settings component: path input with `Add`, `Browse…` buttons, folder and file lists with remove, scan preview with `effect` and a stale-result counter, inline errors, `disabled` handling.
- [ ] **Green:** Append the local channel to `dictionaryChannelDefinitions`; add `settings.dictionary.local.*` keys in both locales.
- [ ] **Green:** Update only the settings assertions that assume one dictionary channel.

**Validation:** `nsh test src/features/settings/local-dictionary.test.tsx` and `nsh test src/integrations/integrations.test.ts` — red: failing; green: pass.

### Task 10: Desktop verification

**Outcome:** A real dictionary renders in the drawer, the bridge works, and AI behavior is unchanged.

**Steps:**

- [ ] Run `mise run check`, `mise run lint`, `mise run test`.
- [ ] `mise run dev`: add `local`, add a licensed .mdx folder, save and enable, put `local` above `ai`.
- [ ] Look up a word, open the full entry, confirm CSS and images from MDD, click an `entry://` link, press play on a `sound://` sample, and check the height clamp/resize.
- [ ] Confirm the CSP blocks a synthetic dictionary script (test fixture) and the console reports no network request.
- [ ] Move `ai` above `local` and confirm AI entries still fill the same card.

**Validation:** `mise run verify` — expected: formatting, lint, type checks, Rust and headless UI tests, and the build pass.

## Final Validation

- `mise run check` — no TypeScript or Rust errors; `.nsh/types` regenerated.
- `mise run lint` — oxlint and clippy with `-D warnings` pass.
- `mise run test` — native tests plus all `*.test.ts(x)` pass.
- `mise run verify` — full gate before delivery.

## Failure Behavior

- Missing folder or file: skipped; readiness false only when no source remains.
- Corrupt .mdx: scan marks it invalid; lookup and render skip it.
- Summary extraction empty: the entry still offers the full view if the record has HTML; otherwise it counts as a miss.
- Redirect loop: stop after 5 hops and treat it as a miss.
- Missing or oversized asset: leave the reference out, count it, log at debug; the text still renders.
- WebView unavailable: show `dictionary.fullEntry.unavailable` and keep the summary.
- Bridge message malformed: ignore it.
- Cancelled lookup: native cannot cancel, so the channel checks the signal before and after and throws `cancelled`.

## Privacy and Security

- Reads only configured paths; no writes; the web view cannot reach the network because of its CSP, and assets are inlined as data URIs.
- Dictionary HTML is untrusted: sanitizer plus CSP; no page scripts; `javascript:` URLs removed; no file URLs exposed.
- Logs record paths and terms, not definitions, above debug.
- Native dialogs are the operating system's; no new `nsh.json` capability.

## Rollout Notes

- New channel id `local`; existing collections stay valid.
- Git dependency pinned by commit; `Cargo.lock` committed.
- `nsh check` regenerates types; do not commit `.nsh`.
- Windows is the verified dialog and WebView platform (WebView2 runtime required).

## Risks and Mitigations

- CSP versus injected bridge behavior differs per platform — Task 8 verifies; fallback is JS off, fixed height, inert links.
- Heuristic summary quality varies — the full view is the fidelity path; keep the extractor isolated and fixture-tested.
- WebView inside a resizable drawer: nested scrolling and height jitter — clamp heights and measure via bridge; fall back to a fixed height.
- Large entries or images tax memory — caps per asset and entry; drop oversized assets.
- Sanitizer bypass — CSP is the backstop; script and network are both denied.
- `Sound` rejects `.spx` or long clips — catch and log; MP3/OGG/WAV work.
- MDD key separators differ between dictionaries (`\` in v2, `/` in v3) — the resolver tries both forms; fixtures cover v2 and a synthetic test covers v3 keys.
- Adding a channel breaks channel-count assertions — update those tests in Task 9.

## Out of Scope

- Per-dictionary profiles or CSS-selector mappings.
- Editing or exporting dictionaries.
- Word-by-word selection menus inside the WebView beyond link clicks.
- Prefix, fuzzy, or inflected-form lookup.
- Copying dictionary files into app storage.
- Non-MDict formats.

## Open Questions

- Confirm the bridge design: page JavaScript stays on for one host script, dictionary scripts are stripped and blocked by CSP. Literal JS-off would mean a fixed height and inert links.
- Should `sound://` playback ship in the first release, given `.spx` may not decode?
- Should the full entry replace the drawer body or open a separate window?
