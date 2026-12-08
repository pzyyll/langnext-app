# In-app update implementation plan

**Goal:** From the app icon menu, a Windows user can check for a newer Langnext release, download it, and restart into it without opening a browser or running Setup.

**Scope:** Manual checks on the stable channel. Cover the default per-user installation and a portable copy in a writable directory. Do not add startup checks, a scheduler, delta packages, or a new platform release job. An installation in a read-only location cannot meet the in-app replacement guarantee; do not request elevation or count manual download as success.

## Design decision

Use `promptForUpdate` from `nsh/updater`, not a new TSX dialog or a Rust updater. The project pins NSH 0.8.0 in `mise.toml`. Its generated `.nsh/types/nsh/updater.d.ts` describes a native interactive flow: check, show version and notes, ask before download, report progress, then offer restart or installation on quit. A manual check reports no update and failure. The promise resolves when the prompt appears, **not** when installation succeeds. Do not use that promise as an installation result. The built-in prompt may offer an external link when it cannot install. This is a fallback, not the normal path.

The app owns the menu label; NSH owns the update UI and transport. Do not add another HTTP request through `src/services/http.ts`, a second version comparison, or application code to replace running files. Validate host prompt language and keyboard behavior on Windows. The `locale` option selects release notes; it is not proof that all native prompt labels follow an app-language override.

## 1. Wire the manual command

**Seam:** The visible app icon menu and its update action.

- Extend `App.test.tsx` first. Open the menu and check that “Check for Updates…” precedes “About”. Select it; the menu must close and About must stay closed. Escape without selection must not start a check. Keep the existing About tests. Run `mise run test`: the new case must fail before the menu change and pass after it. Test the native prompt itself with the packaged app in step 3, not a fake production mode.
- In `src/components/app-menu.tsx`, replace `aboutPending` with a pending action (`about`, `update`, or none). Set it on selection; consume and clear it in `Menu.onClose` **before** dispatch. Keep the existing About dialog. For update, call `promptForUpdate({ quiet: false, locale })` once. Read `language()` from `src/features/settings/language.ts` at selection time. Omit `locale` for `system`; pass the selected language otherwise.
- Add `app.menu.checkForUpdates` to `locales/en.yml` and `locales/zh-CN.yml`: “Check for Updates…” and “检查更新…”. Use `t()` for both label and accessibility name. Do not trigger the updater when the app starts or the menu is dismissed.

## 2. Produce a signed Windows update

**Seam:** A release tag produces a verifiable manifest that points to an actual archive from that tag.

- Keep Release Please as the version owner: `release-please-config.json` already updates `nsh.json`. In a clean workspace, run `mise run package -- --target windows` and check for a versioned Windows update archive. The existing release job checks only `langnext-portable.zip` and `langnext-setup.exe`; these alone must fail the new release acceptance check.
- After maintainer approval, generate a dedicated signing key outside the worktree with `nsh keygen`. Put **only the public key contents** in `nsh.json` under `updater.publicKey`, alongside `updater.github: "pzyyll/langnext-app"`. Give only the signing step access to a protected Actions secret (proposed name: `NSH_UPDATE_SIGNING_KEY`). Do not commit, print, or upload the private key. Use a temporary file and remove it on step exit. Use a separate key for test packages.
- Keep the two existing downloads and the NSH-generated `<name>-<version>-windows-<arch>.zip` under its original name. Inspect `.mise/tasks/package`; change it only if it loses or renames the update archive. Do not pass the generic portable ZIP to `update-manifest`.
- Extend the package job in `.github/workflows/package-windows.yml`, which both a release and a manual run call with the tag. Build from the release tag in both automatic and manual runs. Check that the tag version equals `nsh.json.version` and that exactly one expected Windows update archive exists. Run `nsh update-manifest "$archive" --entry . --key "$keyfile" --base-url "https://github.com/pzyyll/langnext-app/releases/download/$TAG" --out .nsh/out`. Require nonempty `latest.json` and `latest.json.sig`; check version, asset URL, size and SHA-256 against the archive before upload. Fail closed on a missing key or mismatch. Do not silently publish an unsigned substitute.
- Upload the archive before exposing its manifest; upload `latest.json` last. Keep retries tied to the same tag and the same build artifacts. The current workflow creates the GitHub Release before packaging: a client may temporarily see a check failure. Verify recovery after assets are present; do not report that failure as “up to date”. Confirm the release assets are readable without a GitHub token from a client machine.

## 3. Verify a real upgrade before rollout

**Seam:** After explicit confirmation, the running process restarts and About shows the newer version.

1. Run `mise run verify` and `mise run test-desktop`. Check keyboard selection, menu order, dismissal, and About in English and Chinese. Headless tests and `nsh run` cannot establish that a binary update works.
2. In a disposable Windows user profile, build two packages, A and B, with the same application ID, a test public key, and an isolated test feed; B has a higher semantic version. Serve a signed manifest and archive for B. Do not publish a production release for this test. Install A with Setup. Create a recognizable language setting, select **Check for Updates…**, and decline once. A must stay running. Repeat, accept download, inspect progress, then choose install and restart. Require one running B, the same setting, and B's version in About. A second check must say there is no newer version. Repeat with portable A extracted to a writable directory.
3. Test the native install-on-quit option: no restart on selection; the next launch after a normal quit runs B. Test an offline check, an invalid signature and a modified archive: no installation, A still starts, and the user can check again after recovery. Test a read-only copy separately: it must not claim a successful in-app upgrade. Inspect native feedback, including English and Chinese, and record any host limitation before release.
4. Roll out in two releases. The first updater-enabled release must be installed by the existing distribution route. Only installations that already contain the menu, source and trusted public key can upgrade in-app to the next release. Key provisioning and production publication require separate approval.

**Reference:** [NSH 0.8.0 app updates](https://github.com/longbridge/nsh/blob/v0.8.0/website/docs/app-updates.md). Local checks: `mise exec -- nsh --version`, `mise exec -- nsh update-manifest --help`, and `.nsh/types/nsh/updater.d.ts`.
