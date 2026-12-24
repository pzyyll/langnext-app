# Development

This document is for people who build Langnext. The application guide for users is the [README](../README.md).

Langnext is a desktop application built with NSH Mixed. TSX owns the interface and state. Rust provides an extension entry for features that need native code.

## Set up

Install [mise](https://mise.jdx.dev/). Then run:

```sh
mise trust
mise install
mise run setup
mise run dev
```

Mixed builds need a native Rust toolchain. On Windows, install Git for Windows (for Bash), Visual Studio Build Tools with Desktop development with C++, the Windows SDK, and LLVM. On macOS, install Xcode and its command line tools. On Linux, follow [NSH installation](https://nsh.dev/docs/installation).

The first `mise run dev` on macOS compiles the desktop host at `opt-level = 3` and takes hours on an older Mac. Later starts reuse it.

If MSVC reports `D8050` or `LNK1104` for temporary files, create `.nsh/tmp/`. Set `TEMP` and `TMP` to that directory's absolute path in the ignored `mise.local.toml`, under `[env]`. Keep this machine-specific override out of Git.

## Commands

All project commands are in `.mise/tasks/`.

| Command | Action |
| --- | --- |
| `mise run dev` | Start the desktop app (`com.langnext.dev`, isolated from installed `com.langnext`) with TSX hot updates. |
| `mise run build` | Build the release bundle in `.nsh/out/`. |
| `mise run check` | Check Rust and TypeScript with NSH. |
| `mise run lint` | Run oxlint and Rust Clippy. |
| `mise run format` | Format source and configuration files. |
| `mise run format-check` | Check formatting without changes. |
| `mise run test` | Run Rust, node script, and headless NSH tests; pass test files or directories to narrow the NSH tests. |
| `mise run test-desktop` | Run the UI tests in desktop windows. |
| `mise run verify` | Run formatting, lint, type checks, tests, and build. |
| `mise run package -- --target windows` | Package the app for Windows. |
| `mise run package` | Package the app for the platform it runs on. |

The Windows package writes `.nsh/out/langnext-windows-portable-<version>.zip` and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`winget install JRSoftware.InnoSetup`), `.nsh/out/langnext-windows-setup-<version>.exe`, where `<version>` is `nsh.json`'s. The version stays in the name because a release page lists every release's assets side by side, so a bare `langnext-portable.zip` could not say which release it came from. With `"updater"` in `nsh.json` it also writes `.nsh/out/Langnext-<version>-windows-<arch>.zip`: `nsh update-manifest` reads that archive, and the release job points the manifest at the portable zip and publishes only that one. Without Inno Setup the installer is skipped with a warning; the app directory, the zip, and `.nsh/out/Langnext.iss` are still written. The installer is not code-signed, so Windows shows an unknown-publisher prompt.

The macOS package writes `.nsh/out/Langnext.app` and a disk image named `langnext-macos-<arch>-<version>.dmg` (the app plus an `Applications` link), ad hoc signed unless `--sign` names an identity. A macOS build belongs to the machine that made it, so Intel and Apple Silicon are two separate runs. See [macOS distribution](#macos-distribution).

The first NSH check or build generates editor types in `.nsh/`. Do not edit or commit that directory. Keep the NSH CLI and Rust crate versions aligned. pnpm provides development tools only. It is not the app runtime.

## macOS distribution

`mise run package -- --target macos` writes an ad hoc signed `.app` and its disk image, both built for the machine that ran it only. Intel and Apple Silicon need their own run: `nsh package` builds the runner on the host, and `ort` links the ONNX Runtime statically on Apple Silicon but loads a shared library on Intel (see [Local inference](#local-inference)). The release workflow does both on a matrix of `macos-15-intel` and `macos-15`, and attaches `langnext-macos-x86_64-<version>.dmg` and `langnext-macos-arm64-<version>.dmg` to the release.

Each run checks its own result: `node .mise/scripts/verify-macos-release.mjs --stage artifacts --arch x86_64` (or `--arch arm64`) confirms the executable's architecture, the signature, that an Intel build carries `libonnxruntime.dylib` while an arm64 build carries none, and that the app inside the disk image still verifies.

Distribution needs a Developer ID Application certificate in the login keychain, and the app is signed with it:

```sh
mise run package -- --target macos --sign "Developer ID Application: <Team Name> (<TEAM ID>)"
```

Notarization is a separate step, and it needs an Apple ID with an app-specific password. Store the credentials in the Keychain profile `langnext-notary` once:

```sh
xcrun notarytool store-credentials langnext-notary \
  --apple-id <Apple ID> --team-id <TEAM ID> --password <app-specific password>
```

Then submit the signed app, wait for the result, and staple the ticket:

```sh
ditto -c -k --keepParent .nsh/out/Langnext.app Langnext.zip
xcrun notarytool submit Langnext.zip --keychain-profile langnext-notary --wait
xcrun stapler staple .nsh/out/Langnext.app
```

Credentials never go into the repository: the Keychain profile holds them, and the identity is a command-line argument.

## Logging

App code logs through `createLogger` in `services/log.ts`. Native code logs through the `log` crate. A packaged build writes the kept lines to the app's rolling log and to the platform log. A development host prints them to the terminal.

- **File**: `logs/app.log` in the app data directory (`%APPDATA%\com.langnext\logs\app.log` on Windows for release builds, or `%APPDATA%\com.langnext.dev\logs\app.log` for `mise run dev`). It rolls over at 5 MiB and keeps three older files, `app.1.log` through `app.3.log`.
- **Levels**: **Settings → General → Log level** sets the lowest level that the app's TypeScript log calls write: **Error**, **Warning**, or **Info** (**Warning** by default). `debug` lines stay outside that setting. NSH keeps them only with `RUST_LOG=debug`, in a packaged build.
- **Native lines**: Rust lines follow NSH's own filter, not the setting. NSH uses `RUST_LOG` where it reads that variable. Otherwise a packaged build keeps `warn` and `error`.
- **Development**: `nsh run` (`mise run dev`) prints the kept lines to the terminal. The Windows development host caps its log at `info` and does not read `RUST_LOG`, so `debug` lines do not appear there.
- **Path**: `logFile()` (or `process.logFile`) returns the file path, or `null` where the lines go to the platform log only. **Settings → General → Logs → Open folder** opens the folder that holds the file.
- **Secrets**: never log API keys or credentials. Request and response bodies go only to `debug` lines. `services/http.ts` masks credentials in what it logs.

## Structure

- `App.tsx`: load settings and mount the application once.
- `src/app/`: application shell, navigation, and the system tray.
- `assets/logos/`: app icon assets. `icon.png` is the full-bleed tile for Windows and Linux, and `icon-macos.png` is the 824×824 inset squircle on a 1024×1024 transparent canvas for macOS. `icon.svg` is the glyph that the system tray draws.
- `src/components/`: styled controls built on NSH base components.
- `src/features/settings/`: appearance state and the settings screen.
- `src/services/`: the models.dev catalog client and the app's scoped logger.
- `theme.json`: semantic light and dark tokens from the design system.
- `ext/langnext-native/`: the app's Rust nshm. `src/lib.rs` registers native exports (`langnext-native`): the selection reader (UI Automation on Windows, the Accessibility API on macOS), screen capture (a Win32 surface on Windows, the app's own selection windows on macOS), the system fonts, the privacy grants macOS asks for, and the Windows cursor and Raw Input helpers.
- `ext/langnext-native/src/database/`: shared SQLite access and ordered schema migrations for `langnext.sqlite3` in the app data directory. Native features own their queries.
- `src/platform/`: cross-display popup placement helpers and a thin wrapper over `langnext-native`.

## Quick Translate notes

The floating panel is 420 by 360 points.

Global shortcuts are Carbon hot keys on macOS and your global shortcut service on Windows. Pointer anchoring is per display in physical pixels: Raw Input and monitor rectangles on Windows, the event tap and Core Graphics displays on macOS. Double-copy monitoring is Raw Input on Windows and a `CGEventTap` on macOS; the drag button adds pointer and drag samples to the same tap.

Local PaddleOCR and sentence alignment need ONNX Runtime. Windows and Apple Silicon Macs link the copy `ort` ships; an Intel Mac loads it at run time from `ORT_DYLIB_PATH`, the `libonnxruntime.dylib` beside the executable, or a Homebrew install. `mise run package` copies that library into `Contents/MacOS` and re-signs the bundle, so a packaged Intel build carries what it needs. When no library is found the app logs one warning and reports both features unavailable instead of failing at inference.

On Intel macOS the library comes from a pinned release asset, because neither `ort` nor Homebrew offers an x86_64 build: `mise run package` reads `ORT_DYLIB_PATH`, then the copy `mise run fetch-onnxruntime` caches under `.nsh/cache/onnxruntime/`, then a Homebrew install. The fetch downloads `https://github.com/pzyyll/langnext-app/releases/download/onnxruntime-x86_64-1.32.0/libonnxruntime.dylib` once and checks its size and SHA-256 (`d8d38c8a…`), so a CI job needs no Homebrew and no 16-minute source build. Publish a new build with `mise run publish-onnxruntime`, which verifies the local library and uploads it under that tag.

The same rule covers running the real-model tests: `cargo test --manifest-path ext/langnext-native/Cargo.toml --test paddle_ocr -- --ignored` with `LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR`, and `cargo test --manifest-path ext/langnext-native/Cargo.toml --lib -- --ignored` with `LANGNEXT_ALIGNMENT_MODEL_DIR`. On an Intel Mac, point `ORT_DYLIB_PATH` at the fetched copy (`.nsh/cache/onnxruntime/1.32.0/libonnxruntime.dylib`) or install the runtime (`brew install onnxruntime`); `fastembed` needs ONNX Runtime 1.24 or newer.

Quick Translate preferences stay in NSH `Storage` under `quickTranslate.preferences.v1`: `doubleCopyEnabled`, `autoTranslate`, `sourceLanguage`, `targetLanguage`, and ordered `{ id, presetId, templateId, collapsed }` cards. The app does not save pin state. Provider keys stay in NSH `Storage`. A DeepL preset references its key, which the app stores separately.

The app database keeps translation history. It is local and is not encrypted.

Wordbook does not migrate older settings.

## Language detection notes

There is no local detector.

- **Request shape**: AI detection uses one buffered request for each enabled AI detector, never a stream, and asks the model to skip reasoning. The answer is a single language ID. The free Google detector uses one form-encoded request, so the sample is not placed in a URL. Google Cloud detection sends one buffered JSON request with the key in the `x-goog-api-key` header. It calls the Cloud Translation v2 `detect` endpoint.
- **Language mapping**: a regional Google code keeps its base language (`zh-CN` becomes `zh`, `pt-BR` becomes `pt`). Legacy `iw` and `in` map to Hebrew and Indonesian. Any other language is reported as unsupported. It is not translated as a guess.
- **Privacy**: only settings, model IDs, and the stored API key are kept. The Google Cloud key is stored in its own storage entry, not in the detector record.

## Google Web translation notes

Google Web is an opt-in preset engine for the Demo build. It has no credential and no setup.

- **Request shape**: one form-encoded `POST` to `https://translate.googleapis.com/translate_a/t` with ordered `client=gtx`, `sl`, and `tl` parameters and `q` as the only form field. The original text is sent unchanged. `zh` maps to `zh-CN`; every other supported app language ID goes as-is.
- **Response shape**: a one-element JSON array whose entry is the translated string, newlines included. Any other shape is an unreadable response.
- **Transport**: `src/modules/google-web-translation/transport.ts` is shared with the free Google detector. Translation refuses redirects, keeps request and response bodies out of the log, and maps `403`, `429`, `413`, other `4xx`, and `5xx` to localized errors. It never retries.
- **Limits**: Google publishes no support, quota, or compatibility contract for the endpoint. A release check that finds a block or a changed response stops rollout; the code does not work around it.

## DeepLX translation notes

DeepLX is a preset engine for a DLX v1 server the user configures. The app neither bundles nor deploys DLX.

- **Endpoint**: a complete URL that ends in `/translate`; a mount prefix is allowed. HTTPS is required except for HTTP on `localhost`, `127.0.0.1`, or `[::1]`. Query strings, fragments, URL credentials, and the `/v1/translate` and `/v2/translate` compatibility routes are rejected. The saved form is `origin + path` without trailing slashes.
- **Request shape**: one JSON `POST` whose `text` is a single string, with `source_lang` and `target_lang` as DLX codes. `he` and `vi` are the two codes DLX adds to the DeepL maps. The optional server token travels only as `Authorization: Bearer <token>`.
- **Response shape**: numeric `code: 200` and a non-blank string `data`. Anything else is an unreadable response.
- **Limit**: 1,500 UTF-16 code units, matching DLX v1.3.1. The client rejects longer text; it never splits or truncates.
- **Transport and privacy**: `createJsonHttpClient` with `privatePayloads` keeps request and response bodies out of the log, does not read a failed answer to log it, and reports transport failures with generic copy. Redirects are refused. `401` asks the user to check the server token; `403` and `429` are access denied and rate limited. There is no retry or provider fallback.
- **Storage**: the preset record keeps the endpoint and a non-secret token reference in `presets.v1.items`; the token lives in `presets.v1.deeplxTokens.<ref>` like other preset secrets, which are not protected by the OS keychain.

## Portable configuration snapshot

`readConfiguration(reader, registry)` in `src/features/configuration/snapshot.ts` is the strict, read-only projection later local transfer and Drive sync consume. It is an on-demand API and contains private content (names, prompts, endpoints): never log it or publish it without consent. It is not a runtime store or a trusted import payload. A missing key means the owner's documented default; a present invalid value fails the whole read with a fixed `{ section, code }` issue and never returns a partial value, repairs storage or writes anything. Readers use only these exact keys — never a prefix scan, a credential key or a history read.

The root is exactly `{ version: 1, general, models, presets, channels, translation }`. Each owner below keeps its validators and local encoder and adds a field-by-field projection; a whole-record copy is never portable.

| Owner | Storage | Portable fields | Local exclusions |
| --- | --- | --- | --- |
| General | `settings.language`, `settings.appearance`, `settings.languageDetection.preferences.v1` | `language`, `appearance`, `nativeLanguage`, `preferredTranslationLanguage` | Resolved OS locale and theme state. |
| Models | `models.v2.providers`, `models.v2.items` | Providers ordered by `sortOrder` then ID with `id, presetId, displayName, defaultApi, baseUrl, enabled`; items in provider then model-ID order with `id, providerId, modelKey, origin, keepWhenUnused, enabled, displayNameOverride, apiOverride, capabilities, contextLimit, maxTokens, thinkingLevelsCustomized, customThinkingLevelMap` | Credential flags, credential references, `revision`, dates, remote display names, sync status and errors, built-in `reasoning`, `thinkingLevels`, `thinkingLevelMap`. |
| Presets | `presets.v1.items` | Ordered `id, name, enabled, engine`: AI keeps ordered `modelIds`, sorted sparse `thinkingLevelsByModelId`, ordered `templates` with `id, name, systemTemplate, userTemplate`, `defaultTemplateId`; DeepLX keeps its normalized `endpointUrl`; DeepL, Google Cloud and Google Web need only `kind` | `credentialRef`, DeepL `documentTranslationEnabled`, dates. |
| Channels | `integrations.detect.v1`, `integrations.ocr.v1`, `integrations.tts.v1`, `integrations.dictionary.v1` | Ordered `{ id, enabled, config }`: AI detection/OCR/dictionary model chain; Baidu OCR `operation`; Azure TTS `region`; Google Cloud TTS `preferences` (`voiceTier`, `voiceGender`, sorted `voiceOverrides`, `speakingRate`, `pitch`); the remaining known channels `{}`. Unconfigured choices are disabled with `config: null`. | `credentialRef`, `configured`, local-only `dictionary/local` and `ocr/paddle` (excluded before their payloads are inspected), installed revisions and paths. |
| Translation | `quickTranslate.preferences.v1`, `imageTranslation.preferences.v1`, `documentTranslation.preferences.v1` | Languages in each section; quick `autoTranslate`, `markdownEnabled`, ordered `{ id, presetId, templateId }` cards; image `presetId`; document `presetId`, `route` (`local`, `deepl` or `null`) | `doubleCopyEnabled`, card `collapsed`, `ocrId`, unknown fields. |

Reference rules: a model must name an existing provider; AI preset and configured AI channel model IDs are collected before any model filtering and a missing target is `broken_reference`; a preset's default template and every template ID must resolve inside that preset. Stale last-used choices are the only silent rewrite: cards whose preset is gone are dropped, a card template missing or not owned by the preset becomes `null`, and a stale image/document preset ID becomes `null`. The stored records are unchanged. `keepWhenUnused` is true for manual models and explicit edits, false for fresh discovery and absent legacy values read as true; a model is kept when manual, flagged, enabled or referenced.

Adding a portable field or channel: update its owner's validator and local encoder, add the field-by-field projection (fixed field order, dynamic keys sorted by code unit), extend that owner's strict test and `tests/features/configuration` isolation (`isolation.test.ts` adds markers for credentials, references, unknown fields, paths, history and sync errors), and register any new channel explicitly by capability and ID with its projection kind. Do not widen a reader to new storage keys or default an invalid present value. Cross-owner rules also need the snapshot and reference tests.

Quick Translate history (the `translation_history` tables) is never a configuration owner: cloud sync must not include it, and local backup includes it only when explicitly selected; its separate read API exists only for local history export and merge. Image/document history, dictionaries, Anki content, paths, files, logs and sync state are also outside the snapshot. Writer guards live in `src/framework/configuration-access.ts`: every logical portable save bumps the shared generation, a read that overlaps returns `busy`, successful saves emit `onConfigurationCommitted` once (owner plus credential-only flag, no values or IDs), and a failed save leaves its owner marked for review until a clean retry or an acknowledged reviewed capture.

Local backup and import use one plain `.json` `langnext.config` document; selecting credentials and/or Quick Translate history adds those optional validated arrays to the same file. There is no backup password (and password-sealed `.langnext` files are no longer produced or read): the export dialog keeps the plaintext-credentials warning, and import keeps the replacement preview, credential consent and history-merge confirmations. Local history file transfer remains separately encrypted with its own password.

## Google Drive configuration sync

Google Drive sync is optional and configuration-only. It never reads or publishes Quick Translate, image or document history, attachments, dictionaries, logs or device settings. The local recovery journal and the sync ledger are separate: `configuration-recovery.sqlite3` belongs to local import, undo and inbound sync activation; `configuration-sync.sqlite3` stores encrypted account-scoped sync state. The sync ledger is sealed with an independent OS key (`sync-ledger` purpose) and never stores provider credentials or an unsealed configuration.

### Build configuration

Set `LANGNEXT_GOOGLE_CLIENT_ID` and `LANGNEXT_GOOGLE_CLIENT_SECRET` in the `[env]` section of the ignored `mise.local.toml`. Use the same Google desktop OAuth client for both values. Rebuild the native app after a change. If either value is missing or blank, Connect is disabled. Local backup still works.

For Windows and macOS releases, set both names as GitHub Actions repository secrets. The package steps require both values. Do not commit credentials. Desktop binaries contain the two values, so do not use a web client secret.

The app requests only `https://www.googleapis.com/auth/drive.appdata`. It uses the system browser, a loopback listener on an OS-assigned `127.0.0.1` port, PKCE S256 and a five-minute limit. The app sends the client secret only to the Google token endpoint for code exchange and token refresh. Tests use an injected HTTP boundary.

### Files and boundaries

Each writer owns one marked `config-v1` file in the hidden app data folder. Its body is the plain JSON sync head documented in `src/features/sync/head.ts`: version 1, a random installation UUID writer, a positive integer vector clock, the credential-policy boolean and the strict portable configuration payload. There is one dataset per account and no sync password or end-to-end encryption: access is controlled by the signed-in Google account's Drive authorization. Clocks, not timestamps, order concurrent histories. Both branches remain in Drive until an explicit conflict choice publishes a new head that dominates the reviewed clocks. A missing known head, changed policy, incomplete listing, changed version, quota failure, invalid grant or locked ledger pauses sync and never becomes an empty dataset.

### Setup, activation and recovery

Connect Google Drive from Settings → Google Drive sync. On a new account, choose whether credentials are part of the dataset and press `Create sync dataset`; the first device fixes this policy. Joining an existing dataset validates the remote heads and requires accepting the dataset credential policy before saving a local ledger or reading local credentials; once a ledger exists the section opens directly in the Ready state. There is no sync password, unlock step or remembered sync key.

Manual `Sync now`, `Create first copy`, conflict choices and first-join actions all pass through the same capture, observation-version and policy authorization checks before reserving a file ID or uploading; upload intents persist the exact head text beforehand and uncertain uploads are resolved by reading the same owned file back (`recoverSyncUpload`), never blindly creating a second file. A downloaded replacement is staged through the configuration recovery journal (`origin: "sync"`) and applied only after a restart. On restart, `confirmStartedSyncReplacement` (via `confirmSyncReplacement`) verifies the local capture against the chosen digest and tracks `acknowledgedReceiptId` across journal release; subsequently `syncNow` preserves applied state while clearing stale `ready` conflict resolutions on remote or local drift without looping (while keeping `ready` intact when offline), and `recoverSyncUpload` clears committed `uploadIntent` and `ready` `pendingTransfer` atomically in a single ledger save. Stale prepared proposals on a startup error can be cancelled safely (`cancelPendingSyncReplacementForStartup`), while committed receipts survive interruptions and rollbacks cleanly.

Conflict choices compare only the undominated vector-clock frontier, carry the validated decision kind (`stage_remote`, `conflict`, or `first_use_existing`) across staging and confirmation, join reviewed clocks cleanly even on a bystander with zero local edits or a divergent first-join, and skip journal restore (without skipping the clock join) when local state already equals the chosen remote head.

With credential sync enabled, the encrypted local ledger stores hashed credential binding summaries (owner, destination and value hash; never a raw key); any new, modified, removed or unbaselined binding requires explicit review and approval on every publish path, including plain JSON credential removals matching storage reconstruction. With credentials off, sync collects only non-secret destination bindings (and requires review consent on credential removals) without reading local secrets, failing closed if storage collection fails.

Per-account engine mutations serialize FIFO via `withSyncAccountLock`. Background sync reloads the latest ledger inside the lock, pauses immediately (making zero uploads) on unexplained startup drift, file imports (`origin: "file"`), configuration undo (`origin: "undo"`), or failed partial saves (`configurationAccessState().reviewRequired`), pauses after key-only edits when credentials are enabled, and makes zero Drive or secret requests on key-only edits when credentials are off. Automatic sync preferences are scoped to the verified active account (`settings.sync.auto.account`) and cleared on disconnect. Toggling automatic sync off, disconnecting, switching accounts, unmounting manual UI views, or quitting propagates `AbortSignal` into Google Drive auth/provider HTTP requests, stops timers/listeners without discarding preserved `uploadIntent` records; manual reconciliation resumes a paused scheduler via `resumeAutomaticSync()` (`scheduler.resume()`). `Disconnect` removes local authorization and auto-sync preferences while keeping local configuration and Drive files intact (explicit Google revocation is separate and opt-in). Deleting Drive app data is a Google-side action and is not offered by the app.
## Release a version

In **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests**. The workflow uses the built-in token. A maintainer reviews and merges the PR.

1. Push Conventional Commits to `main`. Release Please opens or updates a release PR when it finds a releasable change. To run the same workflow from a terminal, use `gh workflow run release-please.yml --ref main`.
2. Review the proposed version in `package.json` and `nsh.json`. Read the release notes in `CHANGELOG.md`. Leave the PR open to collect more changes.
3. Merge the release PR to create the `vX.Y.Z` tag and GitHub Release. The same run then calls `.github/workflows/package-windows.yml`, which checks out that tag, packages on a Windows runner, cuts that version's section out of `CHANGELOG.md` for the update notes, signs `latest.json` (`latest.json.sig`) with the `NSH_UPDATE_SIGNING_KEY` Actions secret, verifies the signed manifest against the portable archive it names, and uploads `langnext-windows-portable-<version>.zip`, `langnext-windows-setup-<version>.exe`, `latest.json.sig`, and `latest.json` (last) to the release. The workflows do not publish to npm or change the NSH build number.

The signing key pair is generated once with `nsh keygen` and kept outside the repository: the private half is the `NSH_UPDATE_SIGNING_KEY` secret and only the public half is committed, as `nsh.json` `updater.publicKey`. Installed apps read the signed manifest at `https://github.com/pzyyll/langnext-app/releases/latest/download/latest.json` and download the portable archive its `platforms` entry names.

To package and attach the Windows artifacts again for an existing release, run `gh workflow run package-windows.yml --ref main -f tag=v0.1.1`. The job fails closed if the tag version mismatches `nsh.json`, `updater.publicKey` or `NSH_UPDATE_SIGNING_KEY` is missing, any expected artifact is missing, or the signed manifest does not match the portable archive. Uploading again leaves any other assets a release already carries in place; delete the ones the new manifest does not name by hand.

Release Please calls the packaging workflow directly. A separate `on: release` trigger would not fire, because a release created with the built-in `GITHUB_TOKEN` starts no workflow run.

The initial manifest records version `0.1.0`. The bootstrap commit marks the end of its history so the first release PR lists only newer changes.

The `main-protection` ruleset rejects force pushes and deletion of `main`. Direct pushes stay allowed.

## Checks before distribution

The bundle identifier is a development placeholder. Set it before distribution.

Headless tests do not verify native dragging, caption buttons, tooltips, or platform permissions. Check those in a desktop window before release. On Windows, `mise run test-desktop` also checks that the native cursor's monitor ID matches a display reported by NSH; on macOS the same command cannot yet link the native crate into the test bundle (see the parity plan).

macOS asks for Accessibility, Screen Recording and Input Monitoring in System Settings. **Settings → Shortcuts** lists all three with an `Allowed` or `Not allowed` badge; a missing one adds what it unlocks, **Open Settings** and **Check Again**. The grant belongs to the binary that runs it: `mise run dev` builds its own, so it needs its own entry, and a packaged `.app` needs another.

A grant is stored against the binary's exact code signature, and an ad hoc signature changes with every build. Rebuild the packaged app, or restart `mise run dev` after the host changes, and the old grant no longer matches: the app reports the permission as denied and offers the pane again. Approve it once more after the last build you test, not before it. A Developer ID signature does not have this problem because its designated requirement names the team, not a hash.

## License

See [License](license.md).
