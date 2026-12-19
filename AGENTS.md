# AGENTS.md

Langnext is a desktop app built with [Native Shell (NSH)](https://nsh.dev/llms.txt). Use mise tasks in `.mise/tasks/`.

## Project scope

Implement the requested behavior in full. During the demo stage, assume that changes can break compatibility with old data and formats. This does not authorize a major release.

Save new documents in `docs/` and implementation plans in `docs/plans/` unless the user specifies another path. Reserve `DESIGN.md` for Stitch (`stitch upload design DESIGN.md`).

Save design prototypes in `drafts/prototypes/`, not in `docs/`. Do not stage or commit them.

## UI

- Use [Material Design Icons](https://icon-sets.iconify.design/mdi/).
- Let titles, headings, and control labels explain the interface. Remove redundant subtitles, taglines, and option descriptions. Add text only when scope, consequences, or recovery options affect a decision.
- Use `t()` from `nsh/i18n` for all user-visible text, including placeholders, accessibility labels, and errors. Add each key to both `locales/en.yml` and `locales/zh-CN.yml`.
- Keep language selection in `src/features/settings/language.ts`. Persist the choice in `settings.language`. Use `system` to follow the user's language or `en` and `zh-CN` to override it.

### Styling

- Style controls and layout with `class` and Tailwind utilities first (`w-full`, `p-8`, `gap-7`, `text-sm`).
- Use `style` only for values computed at run time: platform metrics (`titleBar()`), theme colors (`token()`), or animation. Say why in a comment when you do.
- Use the nearest Tailwind scale value (`p-4`, `max-w-4xl`). If an exact pixel value is necessary, define it in `theme.json` and reuse it.

## Logging and HTTP

- In TypeScript, use `const log = createLogger("<area>/<module>")` from `src/services/log.ts`. Only that module can call `console.*`.
- In Rust, use the `log` crate. NSH writes both logs to `logs/app.log` in the app data directory.
- Never log credentials or API keys, even at debug level. Log request and response bodies, selected text, and translations only at debug level.
- Route every network call through `createHttpFetch({ scope })` in `src/services/http.ts`. Only that module can call `fetch`. Inject test doubles through `fetchImpl`.
- The transport logs requests, status, failures, and response bodies as callers read them. It masks credential fields and URL parameters.

## Commands

Use `mise run <task>`. See `.mise/tasks/` for the full list.

- `dev` starts the app with TSX hot updates. `test-desktop` runs UI tests in desktop windows.
- `format` formats files. `lint` runs oxlint and Clippy. `check` checks Rust and TypeScript with NSH.
- `icons` renders PNGs from SVGs. `catalog` refreshes the bundled models.dev snapshot.
- `build` creates the release bundle in `.nsh/out/`. Use `package -- --target windows` for Windows.

On Windows, use `bash`, `sed`, `grep`, and `tr` from the same MSYS installation. A mismatch can drop backslashes and silently break pattern matching. This machine pins `MISE_BASH_PATH` in `mise.local.toml`.

## Verification

Choose checks by impact, not by commit. Use the smallest set that covers all changes. Repeat a passed check only if a later edit affects its result.

- Prose or plain text only: run `mise run format-check` and stop.
- UI copy or locales: run `mise run format-check` and `mise run check`. Test affected behavior if labels or keys changed.
- Local TS or TSX changes: run `mise run lint-ui`, `mise run check`, and `mise run test -- <file-or-directory>...` for the affected area. NSH also runs Cargo tests.
- Local Rust changes: run `mise run format-check`, `mise run lint-native`, and `mise run test-native -- <filter>`. Confirm that the filter ran the intended tests. Omit the filter to run all native tests.
- Task or script changes: check syntax and exercise the affected commands. Run the relevant script tests.
- Shared code, cross-module changes, or unclear impact: run `mise run verify-fast` (format, lint, and type checks), then `mise run test`.
- Dictionary validator inputs: also run `node .mise/scripts/generate-dictionary-validator.mjs --check`.

Reserve `mise run verify` for build, dependency, or packaging changes, release preparation, or an explicit request. It includes the validator check, `verify-fast`, tests, and a release build. Report checks run and material coverage gaps.

## Commits

- After each completed task that changes files, commit only that task's changes locally. Push only on explicit request.
- Use Conventional Commits (`<type>[scope]: <description>`). Commit minor, patch, and release-neutral changes without asking.
- Get explicit approval before declaring a major release in any form, including a `!` marker or a `BREAKING CHANGE` footer.
