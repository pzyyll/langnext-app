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

Mixed builds need a native Rust toolchain. On Windows, install Git for Windows (for Bash), Visual Studio Build Tools with Desktop development with C++, the Windows SDK, and LLVM. On macOS and Linux, make the file tasks executable with `chmod +x .mise/tasks/*` after checkout. See [NSH installation](https://nsh.dev/docs/installation).

If MSVC reports `D8050` or `LNK1104` for temporary files, create `.nsh/tmp/`. Set `TEMP` and `TMP` to that directory's absolute path in the ignored `mise.local.toml`, under `[env]`. Keep this machine-specific override out of Git.

## Commands

All project commands are in `.mise/tasks/`.

| Command | Action |
| --- | --- |
| `mise run dev` | Start the desktop app with TSX hot updates. |
| `mise run build` | Build the release bundle in `.nsh/out/`. |
| `mise run check` | Check Rust and TypeScript with NSH. |
| `mise run lint` | Run oxlint and Rust Clippy. |
| `mise run format` | Format source and configuration files. |
| `mise run format-check` | Check formatting without changes. |
| `mise run test` | Run Rust tests and headless NSH tests. |
| `mise run test-desktop` | Run the UI tests in desktop windows. |
| `mise run verify` | Run formatting, lint, type checks, tests, and build. |
| `mise run package -- --target windows` | Package the app for Windows. |

The Windows package writes `.nsh/out/langnext-portable.zip` and, with [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`winget install JRSoftware.InnoSetup`), `.nsh/out/langnext-setup.exe`. Without Inno Setup the installer is skipped with a warning; the app directory, the zip, and `.nsh/out/Langnext.iss` are still written. The installer is not code-signed, so Windows shows an unknown-publisher prompt.

The first NSH check or build generates editor types in `.nsh/`. Do not edit or commit that directory. Keep the NSH CLI and Rust crate versions aligned. pnpm provides development tools only. It is not the app runtime.

## Logging

App code logs through `createLogger` in `services/log.ts`. Native code logs through the `log` crate. A packaged build writes the kept lines to the app's rolling log and to the platform log. A development host prints them to the terminal.

- **File**: `logs/app.log` in the app data directory (`%APPDATA%\com.langnext\logs\app.log` on Windows). It rolls over at 5 MiB and keeps three older files, `app.1.log` through `app.3.log`.
- **Levels**: **Settings → General → Log level** sets the lowest level that the app's TypeScript log calls write: **Error**, **Warning**, or **Info** (**Warning** by default). `debug` lines stay outside that setting. NSH keeps them only with `RUST_LOG=debug`, in a packaged build.
- **Native lines**: Rust lines follow NSH's own filter, not the setting. NSH uses `RUST_LOG` where it reads that variable. Otherwise a packaged build keeps `warn` and `error`.
- **Development**: `nsh run` (`mise run dev`) prints the kept lines to the terminal. The Windows development host caps its log at `info` and does not read `RUST_LOG`, so `debug` lines do not appear there.
- **Path**: `logFile()` (or `process.logFile`) returns the file path, or `null` where the lines go to the platform log only. **Settings → General → Logs → Open folder** opens the folder that holds the file.
- **Secrets**: never log API keys or credentials. Request and response bodies go only to `debug` lines. `services/http.ts` masks credentials in what it logs.

## Structure

- `App.tsx`: load settings and mount the application once.
- `src/app/`: application shell, navigation, and the system tray.
- `assets/logos/`: app icon assets. `icon.png` is the tile that NSH packages. `icon.svg` is the glyph that the system tray draws.
- `src/components/`: styled controls built on NSH base components.
- `src/features/settings/`: appearance state and the settings screen.
- `src/services/`: the models.dev catalog client and the app's scoped logger.
- `theme.json`: semantic light and dark tokens from the design system.
- `ext/langnext-native/`: the app's Rust nshm. `src/lib.rs` registers native exports (`langnext-native`) for Windows cursor monitor anchor lookup and Raw Input double-copy detection.
- `ext/langnext-native/src/database/`: shared SQLite access and ordered schema migrations for `langnext.sqlite3` in the app data directory. Native features own their queries.
- `src/platform/`: cross-display popup placement helpers and a thin wrapper over `langnext-native`.

## Quick Translate notes

The floating panel is 420 by 360 points.

Global shortcut registration, mixed-DPI physical cursor anchor placement, and Raw Input (`RIDEV_INPUTSINK`, keyboard only) double-copy monitoring target Windows.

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

## Release a version

In **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests**. The workflow uses the built-in token. A maintainer reviews and merges the PR.

1. Push Conventional Commits to `main`. Release Please opens or updates a release PR when it finds a releasable change. To run the same workflow from a terminal, use `gh workflow run release-please.yml --ref main`.
2. Review the proposed version in `package.json` and `nsh.json`. Read the release notes in `CHANGELOG.md`. Leave the PR open to collect more changes.
3. Merge the release PR to create the `vX.Y.Z` tag and GitHub Release. The same run then calls `.github/workflows/package-windows.yml`, which checks out that tag, packages on a Windows runner, signs `latest.json` (`latest.json.sig`) with the `NSH_UPDATE_SIGNING_KEY` Actions secret, verifies the manifest against the versioned `Langnext-<version>-windows-<arch>.zip` archive, and uploads `langnext-portable.zip`, `langnext-setup.exe`, the update archive, `latest.json.sig`, and `latest.json` (last) to the release. The workflows do not publish to npm or change the NSH build number.

To package and attach the Windows artifacts again for an existing release, run `gh workflow run package-windows.yml --ref main -f tag=v0.1.1`. The job fails closed if the tag version mismatches `nsh.json`, `updater.publicKey` or `NSH_UPDATE_SIGNING_KEY` is missing, any expected artifact is missing, or the signed manifest does not match the archive.

Release Please calls the packaging workflow directly. A separate `on: release` trigger would not fire, because a release created with the built-in `GITHUB_TOKEN` starts no workflow run.

The initial manifest records version `0.1.0`. The bootstrap commit marks the end of its history so the first release PR lists only newer changes.

The `main-protection` ruleset rejects force pushes and deletion of `main`. Direct pushes stay allowed.

## Checks before distribution

The bundle identifier is a development placeholder. Set it before distribution.

Headless tests do not verify native dragging, caption buttons, tooltips, or platform permissions. Check those in a desktop window before release. On Windows, `mise run test-desktop` also checks that the native cursor's monitor ID matches a display reported by NSH.

## License

See [License](license.md).
