# Implementation Plan: Built-in Feature Modules

**Goal:** Make Wordbook optional at build time. Removing its entry from the built-in module list must remove its startup work, settings section, and Quick Translate actions, even if storage contains an enabled Anki target.

**Inputs:** The [feature architecture analysis](../analysis/2026-11-26-feature-plugin-architecture.md) provides historical context. This plan uses the current startup, settings, and Quick Translate code as its baseline.

**Assumptions:** Modules ship with the application. The first module is Wordbook, and Anki remains its only destination. A user can turn off Anki without removing the settings needed to turn it on again.

**Architecture:** Assemble one explicit list of trusted modules at startup. Pass the same result through `AppShell` to Settings and Quick Translate. Keep `src/framework/integrations/` for protocols, providers, and capability channels: an OCR channel is not an application feature module.

**Tech stack:** TypeScript, NSH TSX, the existing NSH test runner, and mise. No new dependency or Rust change is required.

## File map

| File | Change |
| --- | --- |
| `src/app/feature-modules.ts` | Create the `FeatureModule` contract and the pure `assembleFeatureModules()` function. |
| `src/app/builtin-features.ts` | Create the production module list. Include Wordbook here, not in individual consumers. |
| `src/features/wordbook/module.ts` | Create the Wordbook definition. Connect the existing store, settings component, and Anki client. |
| `App.tsx` | Replace the direct Wordbook load with a load of the assembled modules. |
| `src/app/shell.tsx` | Pass settings sections and the optional Wordbook service to their consumers. |
| `src/features/settings/page.tsx` | Build navigation and content from the same section list. Protect unsaved changes in the active section. |
| `src/app/quick-translate.tsx` | Use the optional service instead of importing the Wordbook store and Anki client. |
| `src/app/feature-modules.test.ts` | Create tests for assembly, validation, and loading. |
| `src/features/settings/settings.test.tsx` | Extend navigation and unsaved-change coverage. |
| `src/app/quick-translate.test.tsx` | Cover both collection actions when Wordbook is absent. |
| `App.test.tsx` | Cover startup and navigation with an empty list and saved Anki settings. |

## Interfaces under test

- **Assembly and startup:** A module has a stable `id`, an optional `load()`, at most one settings section, and an optional Wordbook service. Assembly accepts a read-only list. It returns the ordered modules, settings sections, and optional service. Assembly does not read storage or run a loader.
- **Settings:** A section uses its module ID. It supplies a translated title key, a component, and the discard-dialog text keys when it supports drafts. The host supplies `compact` and `onDirtyChange`. Append sections to Integrations in list order; keep core sections where they are.
- **Quick Translate:** Adapt the service to the existing `ankiEnabled`, `currentAnkiBinding`, and `addToAnki` session callbacks. The service owns binding validation and credential access. No service means no action, not an action that fails when pressed.

## Implementation sequence

Follow the `/tdd` red-green loop for each new behavior. Run the command for that step before and after its change. The new test must first fail for the stated reason and then pass. Keep existing regression tests green.

### 1. Assemble modules and load their state

- **Red:** In `src/app/feature-modules.test.ts`, verify that an empty list loads nothing and a valid module loads once per startup. A duplicate ID, a section ID that conflicts with a core section, or two Wordbook services must fail before any loader runs. A rejected loader must reach the startup caller.
- **Green:** Add the contract, assembly function, production list, and Wordbook definition. In `App.tsx`, validate the list inside the existing startup error boundary before invoking loaders. Replace only `wordbookSettingsStore.load()` in the parallel startup work. Preserve the existing `StartupError` path for rejected loads. Loading Wordbook must not connect to Anki.
- **Check:** `mise run test-file -- src/app/feature-modules.test.ts`

### 2. Render settings from the assembled list

- **Red:** Open Settings with an empty list. OCR and TTS must remain visible, but Wordbook must not appear. Keep the existing production-list test: Wordbook appears after Text-to-Speech, and opening it makes no Anki request.
- **Green:** Pass sections through `AppShell`. Remove the fixed Wordbook ID, navigation entry, and content branch from `src/features/settings/page.tsx`. Register the existing `WordbookSection` in the module definition. Keep `settings-nav-wordbook`, existing locale keys, and the form behavior. Do not copy the form into the host.
- **Check:** `mise run test-file -- src/features/settings/settings.test.tsx`

### 3. Preserve both routes out of an unsaved draft

- **Red:** Use the existing test `wordbook page: asks before leaving unsaved Anki choices` as the baseline. Cover both switching sections and leaving Settings for another page. Cancel must retain the draft. Discard must navigate once without saving. A clean section must not prompt.
- **Green:** Replace the Wordbook-specific dirty flag and pending navigation with state for the active module section. Both navigation paths use the same decision. The host owns the dialog and clears the state when the section closes; the module supplies its text keys. Reuse the existing dismiss and confirm behavior.
- **Check:** `mise run test-file -- src/features/settings/settings.test.tsx`

### 4. Remove the direct Anki dependency from Quick Translate

- **Red:** Seed a valid, enabled Anki target but omit the module. Open the translation result and the dictionary drawer. Neither surface may offer collection or send an Anki request. Keep the existing enabled, disabled, success, and failure cases for the production list.
- **Green:** Move the three callback implementations into `src/features/wordbook/module.ts`. Pass the optional service to the window. Preserve reactive reads of the enabled flag and binding; do not take a startup snapshot. Read the API key only inside a module operation that needs it. Never place the key in the list, assembly result, or logs.
- **Check:** `mise run test-file -- src/app/quick-translate.test.tsx`

### 5. Verify removal at the application boundary

- **Red:** In `App.test.tsx`, use the production startup path with an empty module list and a saved enabled target. Observe storage reads, not just the final contents: the app must open, omit Wordbook from Settings, and never read `settings.wordbook.anki.v1`.
- **Green:** Supply the list at the application entry boundary so the test can replace only that input. Do not add a production switch or a second startup path. Restore the production list in a separate test run: the saved target must work without migration or another setup step.
- **Check:** `mise run test-file -- App.test.tsx`

## Release acceptance

| Wordbook state | Read settings at startup | Settings entry | Quick Translate collection |
| --- | --- | --- | --- |
| Not in the list, saved enabled target present | No | Hidden | Hidden; no Anki request |
| In the list, disabled by the user | Yes | Visible; can enable | Hidden |
| In the list, enabled with a valid target | Yes | Visible | Available; submit only on user action |

Run `mise run verify` after implementation. Formatting, lint, type checks, tests, and the build must pass. Keep existing storage keys and credentials intact when a build omits Wordbook. Do not add third-party installation, runtime unloading, permissions, a general command bus, or a toolbar extension API in this change.
