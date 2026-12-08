# Implementation Plan: macOS Parity

**Goal:** Langnext builds, runs, packages, and behaves on macOS as it does on Windows. Windows remains the reference for every platform-specific feature.

**Inputs:** Langnext at `2e848bf` on macOS 26 (x86_64), NSH 0.8.0. The README lists five features "on Windows". The code gates them in `src/platform/` and in `ext/langnext-native/src/` with `#[cfg(windows)]`.

**Assumptions:** The project stays in its Demo stage, so no migration or compatibility work. This machine builds `x86_64`; the Apple Silicon path uses `ort`'s prebuilt binaries and compiles from here.

---

## Phases

| Phase | Deliverable | State |
| --- | --- | --- |
| 1 | The app checks, tests, builds, launches, and packages on macOS. Windows-only features stay hidden. | Done — `nsh test .` 1236/1236, `mise run verify` green, `.app` launches |
| 2 | Selection Translate, Screenshot Translate, Double-copy, drag button, local OCR, sentence alignment run on macOS. System fonts and folder opening already run on both. | Done — selection, capture, double-copy and the drag button were each run live here; local OCR and the alignment model both ran here through the shipped path with real models (see [Local OCR and sentence alignment](#local-ocr-and-sentence-alignment-landed)) |

Nothing in phase 1 changes Windows behavior.

## Verified environment facts

- **Cargo source.** `~/.cargo/config.toml` replaced crates.io with `git://mirrors.ustc.edu.cn/crates.io-index`, a protocol the mirror no longer serves; every fetch failed with `Eof (-20)`. The file now uses `sparse+https://mirrors.ustc.edu.cn/crates.io-index/`. The previous file is kept beside it.
- **Task files.** `.mise/tasks/*` need the executable bit on macOS and Linux. The mode is now committed, so `chmod +x` after checkout is no longer necessary.
- **Headless `platform`.** `nsh test` opens a headless app as `ios` unless `open(entry, { platform })` says otherwise, and its key steps (`mod+…`) follow the **host** modifier, not the pinned one. A suite pinned to `"windows"` that presses `mod+a` therefore fails on a macOS host: the app expects Ctrl, the harness sends Command. Phase 2 moves such suites to `process.platform`, which reports the host (`process` exists in the test runtime but has no TS declaration).
- **Rust tests.** `cargo test --manifest-path ext/langnext-native/Cargo.toml` passes on macOS. `screen_capture` and `selection_gesture` already keep their rectangle and gesture math platform-neutral, so only the Win32 adapters are Windows-only.

## Phase 1 progress

Landed:

| Area | Change | File |
| --- | --- | --- |
| Open folder | Finder opens folders with `open`; the logs folder opens too. | `ext/langnext-native/src/app_paths.rs`, `src/platform/folders.ts`, `src/platform/logs.ts` |
| System fonts | CoreText lists the enabled families; `canListSystemFonts` accepts `macos`. | `ext/langnext-native/src/system_fonts/macos.rs`, `src/platform/system-fonts.ts` |
| Dictionary full entry | WKWebView qualifies like WebView2, read-only and interactive. | `src/features/quick-translate/dictionary-full-entry-policy.ts` |
| Task files | Executable mode committed. | `.mise/tasks/*` |

Verified on this Mac:

- `mise run dev`: the first start compiled `nsh_base`, `nsh_core` and the macOS host (about 4 hours in all), then built the app and opened its window. Later starts reuse it (the host alone took 6m35s).
- `mise run package -- --target macos`: wrote `.nsh/out/Langnext.app` (50 MB, x86_64, ad hoc signed, `com.dev.langnext`); the release runner took 14m39s.
- `mise run check`, oxfmt and oxlint pass. `cargo test` passes (114 tests).
- `nsh test .`: 1211 of 1211 pass on macOS. `mise run verify` passes all five stages.
- One warning on start: the macOS backend ignores one `Tokens` command. It is a native-side no-op, and the interface draws with the theme's tokens.

The packaged app launches: `.nsh/out/Langnext.app` started, wrote `logs/app.log`, and set its windows up. Its three chords were refused while the development app was running, because Carbon hot keys are exclusive between apps; that is expected, not a defect. Distribution signing and notarization need a Developer ID certificate, which this Mac does not have. The steps are in [Development](../development.md#macos-distribution).

## Test failures on macOS

| Suite | Failing tests | Cause |
| --- | ---: | --- |
| Suite | Failures | Cause |
| --- | ---: | --- |
| all | 0 | Resolved by `12dc570` (editor select-all) and the macOS ports. |

The suites that pin `"windows"` for Windows-only UI must keep doing so and stop pressing `mod`. Suites that test platform-neutral UI move to the host platform in phase 2, once the macOS paths exist.

Moving `popup.test.tsx` to the host platform today turns 10 failures into 19, and the extra ones name a real defect: the popup binds the dictionary lookup to `alt+d`, which on macOS is Option+D, a dead key that types `∂`. The binding never matches, so the lookup opens only from the context menu. The in-popup chords now take `mod+d` and `mod+[` on macOS, but pinning the suite to the host still leaves 19 failures, and the dictionary drawer still never opens: after `mod+a` selects the source text, the lookup chord does not reach the selection handler, so `activeSelection` stays null. Debug that path before pinning the suite; the chord change alone does not fix it. Measured with probes: `handleSelection` is never called at all and `activeSelection` stays null, so Command+A in the popup leaves no document selection for the app to see. Two minimal headless probes settled where it is not:

- a plain `RichEditor` reports `selected` after `mod+a` under both pins;
- a `RichEditor` on a `createRichEditor` session with `baseKeymap` reports `selected` under the macOS pin and `empty` under the Windows pin, on this macOS host.

The popup builds exactly that second shape and its suite pins Windows, so the popup failures are the harness's `mod` mismatch (Command arrives where the pinned app expects Control) and not an app defect. Resolved: the suite keeps its Windows pin and passes 106/106. The real defect was in the app, not the harness. The popup's editor builds its own `keymap` plugin, which names chords with a hyphen (`"Shift-Enter"`), and `baseKeymap()` resolves `mod` once for the pinned platform. Naming each platform's select-all literally in that plugin (`"Mod-a"`, `"Ctrl-a"`, `"Cmd-a"`) makes the editor answer Command+A and Control+A alike, which fixed `app.clear()` and every selection row; `sentence-highlight.test.tsx` came with it. Commit `12dc570`.
 Binding `selectAll` in the editor's own keymap and in the app keymap changed neither. NSH's default editor keymap already binds `mod+a` to SelectAll and `mod+d` to SelectNextOccurrence (`nsh-base-0.8.0/src/editor/keymap.rs`), so the missing selection is not a missing binding: Command+A never reaches the popup's editor in this harness. Note also that the app's macOS lookup chord (`mod+d`) shares a keystroke with the editor's SelectNextOccurrence, so the app keymap must keep winning that one. Next step: run the same steps with `--target macos` and compare the event path with headless.

That comparison is blocked before it starts: `nsh test <file> --target macos` fails with `could not load module 'langnext-native' (only registered native modules and bundle chunks can be imported at run time)`, so the desktop host does not register the app's native module for tests while `mise run dev` and the headless runner both do. Solve that first; `mise run test-desktop` depends on it for every UI suite on macOS. Every generated host registers the module, `test` and `macos-host` included (`grep -l set_app_langnext_native .nsh/rust/*/main.rs` lists them all), so the failure is not a missing registration. The generated `.nsh/rust/macos-app/main.rs` does register the module (`set_ui_sets(vec![nsh_base::registry(), set_app_langnext_native()])`), and `mise run dev` loads it, so the gap is in what `nsh test --target` runs: likely the development host built for the test run, or the bundle it is handed. The failure happens while bundling (`error js bundle failed`), not in the host, so the host registrations are not the cause: `nsh test --target macos` cannot link the crate into the desktop target's bundle for this app. `nsh.json` dependencies have no "targets" option (the only `targets` in NSH is an asset set's), so the remaining path is to ask NSH whether `--target` supports a `nsh.json` mixed app at 0.8.0, or to upgrade the CLI and crates together. Until then headless is the verification path, and `mise run test-desktop` cannot run the suites that import the crate on macOS.

## Phase 2 designs

### Shortcut registration (landed)

Each action registers only where it can run: Quick Translate (`⇧⌘D`) and Translate Selection (`⇧⌘T`) start on macOS today, and Screenshot Translate joins them when the capture port lands. `translationShortcutAvailable` in `src/features/settings/shortcuts.ts` is the single decision, so the settings rows and the native registrations cannot disagree. macOS gets an application menu from `Menu.setApplicationMenu` (app menu with About, Hide and Quit; Edit and Window roles); Windows keeps the menu it had. The title bar already reserves the traffic lights through `titleBar().left` and `.right`.

### Shortcut vocabulary (done)

macOS takes Command chords: `⇧⌘D` opens Quick Translate, `⇧⌘S` takes a screenshot, `⇧⌘T` translates the selection. They avoid `⌘S` and `⌘D`, which every application uses for Save and Don't Save. Stored chords keep the canonical order (`shift+win+d`), `formatShortcut` draws Apple glyphs for `macos`, and `⌘C` is refused beside `Ctrl+C`. The Chord set lives in `src/features/settings/shortcuts.ts`; registering the chords still waits for the features behind them.

### Selection Translate (reader landed)

Windows reads UI Automation and falls back to a simulated copy. macOS reads the Accessibility API and falls back to the same simulated copy.

The macOS reader is `ext/langnext-native/src/selection_text/macos.rs` (landed): the focused application and control name the target, `AXSelectedText` gives the text, `kAXStringForRange` covers controls that expose only a range, and ⌘C through a HID event tap fills the gap when the control answers neither. `SelectionTextNative.permission`/`requestPermission` report and ask for the Accessibility grant, and the Shortcuts settings section shows the grant while it is missing. Checked on this Mac after the user added the running binary to Accessibility:

| App | ⇧⌘T with the text selected | Result |
| --- | --- | --- |
| TextEdit | "Selection translate works on macOS." | `status: selected`, 35 characters, and the Quick Translate window named 快速翻译 opened |
| Safari | a local page's line, ⌘A | `status: selected`, 26 characters |

The grant is recorded against the dev binary's path (`TCC.db`: `client_type = 1`, `auth_value = 2`), which is the identity `mise run dev` runs, so a packaged `.app` needs its own entry. Shortcut registration logs its outcome (`settings/shortcuts`), and it registered `shift+win+d` and `shift+win+t` on macOS.

- **Snapshot.** `AXUIElementCreateSystemWide` with `kAXFocusedApplicationAttribute`, then `kAXFocusedUIElementAttribute` on that application. Encode `pid`, the focused element's `AXRole`, `AXSubrole`, `AXIdentifier`, and `AXWindow` title as the target string; `is_current` compares a fresh snapshot with it. Keep the `v1` prefix convention of `selection_text/windows.rs:677`.
- **Read.** `kAXSelectedTextAttribute` on the focused element. Where only a range is exposed, read `kAXSelectedTextRangeAttribute` and ask for `kAXStringForRangeAttribute`. Empty text with the element focused is `noSelection`; a refused attribute is `unavailable`.
- **Copy fallback.** Post ⌘C as a `CGEvent` pair to `kCGHIDEventTap`, then poll `NSPasteboard.changeCount` for at most the budget `copy.rs` uses. Restore the previous pasteboard contents when the read fails.
- **Permission.** `AXIsProcessTrusted()` gates the read. When it is false, the settings section shows the system prompt (`AXIsProcessTrustedWithOptions` with `kAXTrustedCheckOptionPrompt`) and links to **System Settings → Privacy & Security → Accessibility**.
- **TS changes.** `canReadSelectionText` accepts `macos`; the "Simulate Copy to Get Text" setting keeps its meaning.
- **Rust.** New file `ext/langnext-native/src/selection_text/macos.rs`, gated in `selection_text.rs` beside `windows`. Dependencies: `objc2-application-services` (AXUIElement), `objc2-core-graphics` (CGEvent), `objc2-app-kit` (NSPasteboard).

### Screenshot Translate (landed)

Landed:

- `ext/langnext-native/src/screen_capture/macos.rs` captures one rectangle with `CGWindowListCreateImage` and packs the window server's BGRA rows into the RGB PNG the OCR upload takes. The call is deprecated in favour of ScreenCaptureKit and carries a file-level `#![allow(deprecated)]` with the reason.
- `ScreenCaptureNative.captureRect(x, y, width, height)` exposes it; the other platforms answer `None`.
- The selection surface is the app's own: `src/features/screen-capture/selection-overlay.tsx` opens one transparent `<Window kind="overlay" level="floating">` per display, dims it, draws the selection, and answers the pending request through `src/app/screen-selection.ts`. `ScreenCapture.capture` on macOS waits for that answer and then captures `toCaptureRect`'s rectangle (the window server's flipped Y).
- `canCaptureScreen("macos")` is on, so the tray and the Quick Translate OCR action appear, and `settings.ocr.windowsOnly` now overstates: it means "screen capture", which macOS has too.
- The surface opens only when `nsh.json` grants it: `"capabilities.windows": { "overlay": true }`. Without that, every `<Window kind="overlay">` throws. A headless test now drags on the surface and reads the confirmed rectangle, so the capability cannot silently go missing again.
- `capture_png` runs only after every selection window reports itself hidden. Hiding a window and capturing at once would otherwise photograph the surface's own dimming and outline, which the Windows path never does because it draws its snapshot under the overlay.
- `AppShell` renders the surface while `screenSelectionOpen()` is true, with the colors the capture request carries. It was only mounted by its own test harness before, so a live ⇧⌘S would have awaited a window that never appeared. `App.selection.test.tsx` and `src/app/shell-tray.test.ts` cover the mount point and the tray item.

The Screen Recording grant is `SystemPermissionsNative.screenRecording`, and the live run above confirmed the surface, the drag, the capture rectangle and the OCR on the primary display at 2× scale.

A second display is the case this one-display Mac cannot run live, so it is covered by tests instead: a `CGVirtualDisplay` cannot be created while the session is locked, and `CGGetActiveDisplayList` answers nothing then. `src/features/screen-capture/selection-overlay.test.tsx` mounts the surface with a primary display and one to its left at `(-1600, -200)`, drags on the left one, and checks the confirmed rectangle carries that negative origin — the arithmetic that decides which pixels `ScreenCaptureNative.captureRect` asks the window server for. The capture call itself is the identity mapping proved live above.

`TCC.db` holds `kTCCServiceScreenCapture|2` for `com.dev.langnext` and `kTCCServiceAccessibility|2` for the dev host, which is what the live runs used. The grant is stored against the build's `cdhash`, so each `mise run package` needs it again; `docs/development.md` records that property. The settings card, its pane link, and the refusal path are covered by tests.

- **Overlay.** One borderless `NSPanel` per display at `CGShieldingWindowLevel`, transparent, ignoring the mouse, drawn by the existing selection math (`screen_capture.rs`).
- **Capture.** `CGWindowListCreateImage` for the union rectangle, then crop per display; the PNG encode path and `MAX_PNG_BYTES` already exist.
- **Coordinates.** Keep `MonitorRect` in physical pixels: multiply the AppKit point rectangle by `backingScaleFactor` per display, as the Windows adapter does with DPI.
- **Permission.** `CGPreflightScreenCaptureAccess()` decides the `unavailable` answer; the settings section links to **Privacy & Security → Screen Recording**.

### Double-copy (landed)

Double-copy listens through `ext/langnext-native/src/quick_translate/macos.rs`: a `CGEventTap` at the HID tap for `KeyDown`/`KeyUp`, the shared `DoubleCopyRecognizer` driven with `kVK_ANSI_C`, and the pasteboard's `changeCount` for the same settle check the Windows path runs. `canUseDoubleCopy("macos")` is on, and the settings copy names ⌘C on macOS. A missing Input Monitoring grant answers an error the app shows, with the card that links to the pane.

The drag button rides the same tap: a second and third tap report every left-button press and feed the shared `SelectionDragRecognizer`, so `canMonitorPointerPress` and `canDetectSelectionDrag` are on for macOS too. The window server tells a tap nothing about the pointer's image, so every sample passes the recognizer's I-beam hint: macOS treats any drag past 4 points as a possible selection, and the app's own selection read decides whether the text is there.

### The drag button (landed)

Windows uses Raw Input; macOS uses the three tap masks described above.

- **Tap.** `CGEventTapCreate` at `kCGHIDEventTap` for `keyDown`, `leftMouseDown`, and `leftMouseDragged`, in a dedicated thread with a run loop. Reuse `quick_translate/selection_gesture.rs` unchanged: it already takes drag samples and cursor shapes.
- **Double copy.** ⌘C twice within `MAX_DOUBLE_COPY_INTERVAL`, using the same clipboard `changeCount` settle logic.
- **Cursor anchor.** `CGEventGetLocation` gives a point; divide by the display's `backingScaleFactor` and subtract its frame origin for the NSH display id and offsets. `NSEvent.mouseLocation` is the fallback when the tap is unavailable.
- **Permission.** Input Monitoring (event tap) plus Accessibility (the pasted copy). Both belong in the settings section with a link to their privacy pane.

### Local OCR and sentence alignment (landed)

Both are ONNX Runtime work, sharing one loader in `ext/langnext-native/src/onnx_runtime.rs`:

- Windows and Apple Silicon link the runtime at build time (`ort`'s prebuilt binaries), so `onnx_runtime::load()` answers `true` there.
- Intel Macs have no prebuilt binaries from `ort` (`dist.tsv` lists `aarch64-apple-darwin` alone), so the crate builds with `ort`'s `load-dynamic` feature and calls `ort::init_from` on the first library it finds: `ORT_DYLIB_PATH`, the copy beside the executable (which is what `mise run package` bundles), `../Frameworks/libonnxruntime.dylib`, then `/usr/local/lib` and `/opt/homebrew/lib`.
- Missing library is not a crash: `load()` logs one warning, `PaddleOcrNative.runtimeAvailable()` and `SentenceAlignmentNative.runtimeAvailable()` answer `false`, and the settings rows explain the feature is unavailable instead of offering a download that cannot run.
- The gates now read `cfg(any(windows, target_os = "macos"))` in `paddle_ocr.rs`, `sentence_alignment.rs`, `Cargo.toml`, and the `paddle_ocr` integration test.
- `canUsePaddleOcr` and `canUseLocalAlignment` accept Windows and macOS; the readiness check and the settings rows then ask the native module whether the runtime loaded, because only the host knows. Linux and iOS still answer `false`.
- `mise run package` copies `libonnxruntime.dylib` into `Contents/MacOS` on Intel macOS, ad-hoc signs it and re-signs the bundle, so the packaged app carries what it needs. Without a local ONNX Runtime the task warns and packages anyway, and the app reports the feature unavailable.

Checked on this Intel Mac with real models (not an experiment — this is the shipped code path):

- `paddle_ocr_real` with `LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR` against the pinned PP-OCRv6 Small assets: passes.
- The four `sentence_alignment::semantic` real-model tests with `LANGNEXT_ALIGNMENT_MODEL_DIR` against the pinned e5-small int8 assets: all pass, including the prose/markdown pairs and the unrelated-text case.
- Both ran against Homebrew's `onnxruntime 1.32.0` (built from source for x86_64), which satisfies `fastembed`'s API-24 requirement; the earlier 1.22.0 experiment did not, which is why it could not cover alignment.
- The packaged `.app` loads the bundled copy: `DYLD_PRINT_LIBRARIES=1 .nsh/out/Langnext.app/Contents/MacOS/Langnext` reports `Contents/MacOS/libonnxruntime.dylib`, and `codesign --verify --deep --strict` passes with it in place.

- The popup showed alignment and used the rich source editor only on Windows; both now follow `canUseLocalAlignment(platform.os)`, so an Apple Silicon Mac gets the same sentence highlighting, and an Intel Mac gets it too once the runtime loads. The capability gates themselves (`canCaptureScreen`, `canUseDoubleCopy`, `canMonitorPointerPress`, `canDetectSelectionDrag`, both model gates) have tests that pin every platform answer.
- That source editor is `RichEditor` from `nsh/base`, built in Rust with one registration for every platform (`nsh-base-0.8.0/src/lib.rs` registers it beside the other elements, and no file under `src/rich_editor/` carries a platform `cfg`). The headless suites render it under a macOS platform, so the component is not Windows-only.

## App-level macOS work

- **Title bar.** `titleBar() `already reports the traffic-light area; check that `TITLE_BAR_HEIGHT` and the sidebar leave room on the left.
- **Shortcuts.** The stored chords use `ctrl`/`alt`/`shift`/`win`; on macOS `win` should read as Control and the defaults should use ⌘. Decide the chord vocabulary before shipping the port: `settings/shortcuts.ts` parses and formats it, so this is one module.
- **Menus and tray.** The application menu needs the macOS shape (app menu with Quit/Hide, Edit with the standard responder actions) instead of the Windows menu bar.
- **Packaging.** `mise run package -- --target macos` writes an `.app`; distribution needs a Developer ID signature and notarization. Both need credentials that do not belong in the repository.
- **Dictionary import.** `rfd` was a Windows-only dependency, so the directory and MDX pickers answered `None` and Settings hid the **Add…** menu on macOS. The crate now builds for macOS too and the menu appears; drag-and-drop already worked on both.

## What the live runs on 2026-12-07 showed

Both a dev host and a packaged `.app` were driven with real windows, the app's own shortcuts and
synthetic pointer input while the screen was unlocked in short windows:

- ⇧⌘S opened the surface on the whole 1440×900 display, drawing the instruction line. Nothing
  was dimmed, because the alpha reached the renderer as a ten-digit value (`#0c111aff66`) the
  style parser rejects, and because the root view was `h-full` inside a window whose content is
  laid out by flex, so it measured zero. `withAlpha` replaces the alpha rather than appending to
  it, and the root view is `flex-1`.
- The overlay kind passes the pointer through by default (`pointerEvents: "none"`), so the
  surface took no presses at all until it said `pointerEvents="auto"`.
- A drag then closed the surface, the Quick Translate window came back with the OCR status, and
  the Baidu OCR request answered `200`: the surface, the answer, the close-before-capture wait
  and the popup reveal all ran.
- The capture returned real pixels — a 13×13 point region came back as 26×26 pixels, so the
  window server's Retina scale and the BGRA row packing are right — but at the wrong place,
  because `toCaptureRect` flipped Y. `CGWindowListCreateImage` takes screen coordinates with the
  origin at the primary display's top left and Y growing down, the same space the app's displays
  report, so the rectangle now passes through unchanged. `screencapture -R30,200,260,260` shows
  exactly the region the drag selects, which is the check for it.
- The last run confirms the whole path on the 1440×900 primary display: dragging (30, 200) →
  (290, 460) logged `capture rect=30,200,260,260 px=520x520` — the drag's own rectangle, at the
  display's 2× scale — and Baidu OCR answered the text in it, which reached the Quick Translate
  source field.
- `nsh test src/features/screen-capture/selection-overlay.test.tsx --target macos` passes in a
  real macOS window: the test agent drags the surface and reads the confirmed rectangle, which
  is the drag path without synthetic CGEvent input.
- The dev host captured even though `TCC.db` holds no entry for it, because it runs as a child
  of Terminal and macOS credits the grant to that responsible process. A packaged `.app` has to
  hold its own grant.
- That packaged grant is stored against the binary's `cdhash`, which an ad hoc build changes on
  every `mise run package`. The capture then refuses with `Screen Recording is not allowed for
  this app.`, which is the ad hoc signing property `docs/development.md` records.

Local OCR and sentence alignment were checked on this Intel Mac through the shipped code path:

- `cargo test --test paddle_ocr -- --ignored` with `LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR` passes on
  the same fixtures Windows uses: `single-line-en.png` → "Quick translate desktop capture",
  `multiline-en-zh-ja.png` → "Hello world from Langnext / 本地文字识别测试 / 日本語の認識テスト",
  `traditional-zh.png` → "繁體中文文字辨識", `blank.png` → no text.
- `cargo test --lib -- --ignored` with `LANGNEXT_ALIGNMENT_MODEL_DIR` passes all four real-model
  alignment tests: the prose/markdown pairs, the three-line wrap, the translated tail clause, and
  the unrelated text that must stay unmatched.
- The runtime is Homebrew's `onnxruntime 1.32.0` (built from source for x86_64), which satisfies
  `fastembed`'s API-24 requirement. Microsoft ships no x86_64 macOS build at 1.24 or later, which
  is why the crate loads the library at run time on this architecture instead of linking it.
- The packaged bundle carries that library: `DYLD_PRINT_LIBRARIES=1` on the `.app` binary reports
  `Contents/MacOS/libonnxruntime.dylib`, and `codesign --verify --deep --strict` still passes.

## Checks before release

Verified on this machine:

1. `mise run verify` passes: formatting, lint, type checks, `nsh test .` at 1236 passed / 0 failed / 5 skipped, and the build. Three consecutive full runs were green after the two timing defects below were fixed.
2. The live runs of the double-copy path found three real defects, all fixed: the event tap's thread waited on a channel instead of running its loop, so the tap never fired; the hint's own click took the system focus, so the read of the named target failed; and the offsets were halved because `CGDisplayPixelsWide` reports points on a HiDPI display while the shared code reads pixels.
   Two suites also failed intermittently and both were test defects, not product ones: `features/models/channels.test.tsx` left a fetch answer ungiven, so the panel's own request timeout outlasted the test, and `integrations/ocr/channels/paddle.tsx` was checked against a host without ONNX Runtime. The stub now answers every request it holds, and the readiness check asks the module whether the runtime loaded.
3. `mise run package -- --target macos` writes `.nsh/out/Langnext.app` (release runner 8m48s, `codesign --verify --deep --strict` clean); it launches, draws its window, and registers all three global shortcuts once no other copy of the app holds them. Carbon hot keys are exclusive: a packaged copy started beside the dev app is refused every chord, and the log says so (`[settings/shortcuts] The system refused the shortcut`). The refusal is the expected answer, not a defect.
4. `cargo test` in `ext/langnext-native` passes 117 unit tests, including the capture row packing, the selection target encoding, and the Command double-copy recognizer.

What still needs a different machine:

| Item | Why it waits |
| --- | --- |
| The capture's pixels after the last rebuild | Screen Recording is stored against the granted build's `cdhash`, and an ad hoc signature changes on every `mise run package`. The pixels were checked live on the build granted on 2026-12-07; approve the permission once more on the build you test. |
| An Apple Silicon run of both models | This Mac is Intel. The Apple Silicon block is `ort`'s prebuilt binaries, the same call shape already proven here through `load-dynamic`; `cargo check --target aarch64-apple-darwin --tests` passing is the strongest check this machine can give. |
| A second display at a negative origin | This Mac has one display. The rectangle now passes through unchanged, which the primary display proved with a real capture. |
| Windows after the shared gates change | `mise run verify` on a Windows machine. The gates that changed are shared, so this is the only check this Mac cannot run. |
