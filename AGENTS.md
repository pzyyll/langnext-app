# AGENTS.md

Langnext is a desktop application built with:

- UI Framework `NSH`: Native Shell is a Rust-first native UI framework: build one app for iOS, Android, macOS, Windows, Linux and the web, with each platform’s own UI and interaction.
- mise toolchain

## Harness

- **Project is currently in the Demo stage, so there’s no need to consider compatibility with old data or formats when iterating on requirements. Assume all updates are breaking changes by default; just focus on fully implementing the requirements.**

## Documentation

Unless the user specifies another path, save new documents under `docs/` and implementation plans under `docs/plans/`.

## UI/UX

- Icons: [Material Design Icons](https://icon-sets.iconify.design/mdi/)

### Interface copy

- Keep the interface bare: page titles, section headings and control labels carry the meaning. Add a line only when it changes a decision (scope, consequence, or recovery); remove subtitles, taglines and option descriptions that only explain what the heading or label already makes obvious.

### Localization

- Every string the user reads comes from `t()` in `nsh/i18n`, never from a literal in a component: labels, placeholders, accessibility labels and error messages. Add the key to both `locales/en.yml` and `locales/zh-CN.yml`.
- `features/settings/language.ts` owns the interface language: `system` follows the user's language, `en` and `zh-CN` override it, and the choice persists under `settings.language`.

### Styling

- Style controls and layout with `class` and Tailwind utilities first (`w-full`, `p-8`, `gap-7`, `text-sm`).
- Use `style` only for values computed at run time: platform metrics (`titleBar()`), theme colors (`token()`), or animation. Say why in a comment when you do.
- Avoid concrete pixel numbers (`16`, `824`, `max-w-[824px]`). Take the nearest scale step (`p-4`, `max-w-4xl`) before inventing an arbitrary value; if a number is genuinely required, define it in the design system (`theme.json`) and reuse it.

### Design system

- `DESIGN.md` is the Stitch design file uploaded with `stitch upload design DESIGN.md`, not a feature design document.

## Logging

- Log through `createLogger` from `services/log.ts`: `const log = createLogger("<area>/<module>")`, then `log.warn("Could not ...", error)`. Do not call `console.*` outside that module.
- Native code logs through the `log` crate (`log::warn!`, `log::debug!`). NSH writes both kinds to `logs/app.log` in the app data directory.
- Never log API keys or credentials. Request and response bodies, selected text, and translated text go only to `debug` lines.

## HTTP

- Every network call goes through `services/http.ts`: `createHttpFetch({ scope })` wraps the fetch boundary, logs the call, and hands back the response. Do not call `fetch` outside that module; pass a test double through `fetchImpl` instead.
- The transport logs the request, the status, and the failure itself; the response body reaches the log once the caller reads it. Credential fields and URL parameters are masked.

## Commands

All project commands are in `.mise/tasks/`.

| Command                                | Action                                               |
| -------------------------------------- | ---------------------------------------------------- |
| `mise run dev`                         | Start the desktop app with TSX hot updates.          |
| `mise run build`                       | Build the release bundle in `.nsh/out/`.             |
| `mise run check`                       | Check Rust and TypeScript with NSH.                  |
| `mise run lint`                        | Run oxlint and Rust Clippy.                          |
| `mise run format`                      | Format source and configuration files.               |
| `mise run format-check`                | Check formatting without changes.                    |
| `mise run icons`                       | Render app icon PNGs from their SVG sources.         |
| `mise run catalog`                     | Refresh the models.dev snapshot the app ships.       |
| `mise run test`                        | Run Rust tests and headless NSH tests.               |
| `mise run test-file -- <path>`         | Run only the given test files.                       |
| `mise run test-desktop`                | Run the UI tests in desktop windows.                 |
| `mise run verify`                      | Run formatting, lint, type checks, tests, and build. |
| `mise run package -- --target windows` | Package the app for Windows.                         |

### Verification

Choose checks by impact, not by commit. Use the smallest set that covers all changes. Repeat a passed check only if a later edit affects its result.

- Prose or plain text only: run `mise run format-check` and stop.
- UI copy or locales: run `mise run format-check` and `mise run check`. Test affected behavior if labels or keys changed.
- Local TS or TSX changes: run `mise run lint-ui`, `mise run check`, and `mise run test-file -- <file-or-directory>` for the affected area. NSH also runs Cargo tests.
- Local Rust changes: run `mise run format-check`, `mise run lint-native`, and `mise run test-native -- <filter>`. Confirm that the filter ran the intended tests. Omit the filter to run all native tests.
- Task or script changes: check syntax and exercise the affected commands. Run the relevant script tests.
- Shared code, cross-module changes, or unclear impact: run `mise run verify-fast` (format, lint, and type checks), then `mise run test`.
- Dictionary validator inputs: also run `node .mise/scripts/generate-dictionary-validator.mjs --check`.

Reserve `mise run verify` for build, dependency, or packaging changes, release preparation, or an explicit request. It includes the validator check, `verify-fast`, tests, and a release build. Report checks run and material coverage gaps.

File tasks run under the `bash` mise picks, and on Windows that shell must come from the same MSYS installation as the `sed`, `grep` and `tr` on `PATH`: when the two differ, backslashes in task arguments are dropped and `sed -n 's/a\.b/X/p'` silently matches nothing. `mise.local.toml` pins `MISE_BASH_PATH` for this machine.

## Commits

- After each completed task that changed files, commit the task's changes; leave every commit local and push only when the user explicitly asks.
- Write Conventional Commit messages (`<type>[scope]: <description>`). Only a major release needs the user's approval before you commit: a `!` breaking marker, a `BREAKING CHANGE` footer, or any other message that declares a major version. Wait for the answer; never choose a major-version message on your own.
- Minor and patch releases (`feat`, `fix`, `perf`) and release-neutral types (`docs`, `test`, `chore`, `refactor`, `style`, `ci`, `build`) commit without asking.

## Referencs

- `NSH` Docs: `https://nsh.dev/llms.txt`
