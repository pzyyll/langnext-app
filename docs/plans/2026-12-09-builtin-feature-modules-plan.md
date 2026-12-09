# Implementation Plan: Wordbook Destinations in Integrations

**Goal:** Register Anki as a destination of the `wordbook` capability. Settings and Quick Translate must use the same integration registry. Removing the Anki registration must remove only Anki, not another registered destination.

**Baseline:** This revision supersedes the separate `FeatureModule` design. That design is already in the code: `App.tsx` passes `builtinFeatureModules` to startup, and `src/features/wordbook/module.ts` exports an Anki-specific service. This is a migration of working software, not a second plugin system to build alongside it. See the [original architecture analysis](../analysis/2026-11-26-feature-plugin-architecture.md) for context.

**Scope:** TypeScript and NSH TSX. Anki remains the only production destination. Keep the existing setup, collection actions, and storage behavior. Do not add a second destination, third-party loading, a generic page registry, or a Rust dependency.

## Ownership and contracts

| Boundary | Decision |
| --- | --- |
| Identity and discovery | Add `wordbook` to `CapabilityId`. Register `(wordbook, anki)` through `initializeIntegrations()` and `registerCapability()`. Use `capabilities("wordbook")` to discover destinations and `findCapability("wordbook", id)` to resolve one. Do not add a registry axis or a second list of installed features. |
| Settings | The application owns the Wordbook navigation entry, layout, and leave guard. A registered channel supplies its editor through `CapabilityChannelDefinition.Settings`. Anki owns connection checks, profile, deck, note type, field mapping, and key handling. Opening Settings does not contact Anki. |
| Selection | Registration makes a destination configurable, not active. Resolve the explicitly configured, enabled destination by ID. For the existing Anki binding, its saved target and enabled flag represent selection of `anki`. Never pick the first registered or first ready channel as a substitute. |
| Collection | Both Quick Translate surfaces pass source and translated text to a Wordbook service. The service resolves one binding and invokes that channel only. The session can check that the entry and destination are still current without receiving an `AnkiTarget`. The Anki adapter maps domain input to the existing client and returns a domain result. |
| Persistence | Retain `settings.wordbook.anki.v1` and its credential references for this change. Adapt the existing Anki store at the channel boundary; do not require the host to parse its record. Use registry definitions to determine which binding to load, never saved keys to discover installed destinations. Do not change other capabilities' stores. |

A collection action is a **write**, not a search. Do not use `runChain`, retry a submission automatically, or fall back to another destination. A timeout after submission means that the outcome is unknown, not that no note was created. The guarantee is **at most one submission per user action**, not exactly-once delivery. Read-only preflight calls do not count as submissions.

## Implementation sequence

Use the `/tdd` red-green loop in each step. Run the listed command before and after the change. The new test must fail for the stated behavior and then pass. Preserve existing regressions when moving tests to a new boundary.

### 1. Register the Anki destination

- **Test:** Extend `src/integrations/integrations.test.ts`. The production registry must resolve `findCapability("wordbook", "anki")`. A registry without that registration must not resolve it. Registering the same capability and ID twice must fail through the existing duplicate check.
- **Implement:** Update `src/framework/integrations/contracts.ts` and the allowed capability IDs in `src/framework/integrations/registry.ts`. Add `src/integrations/wordbook/index.ts` and `src/integrations/wordbook/channels/anki.tsx`. Register the definition from `src/app/integrations-setup.ts` before existing diagnostics run. Reuse the generic channel contract for metadata, configuration, credentials, readiness, execution, and the editor. Registration must not read storage or contact Anki.
- **Check:** `mise run test-file -- src/integrations/integrations.test.ts`

### 2. Dispatch collection to one selected destination

- **Test:** Create `src/features/wordbook/collect.test.ts`. Use two test-only channel definitions and select the second by ID. Assert one submission to that channel and none to the first. Repeat with an unregistered selection, a disabled binding, a binding changed during preflight, and an unconfirmed write. Verify zero submissions for an invalid or stale selection and no second submission after an unconfirmed result.
- **Implement:** Add the domain input and result types in `src/integrations/wordbook/types.ts` and the dispatcher in `src/features/wordbook/collect.ts`. Check readiness for the selected binding only. Capture its identity at the start and check it again before submission. Adapt `src/features/wordbook/settings.ts` at the Anki boundary. The channel uses `src/features/wordbook/anki-client.ts` for preflight and submission; preserve its `isCurrent` check. Map failures to domain outcomes or localized errors in the adapter. No Anki target, failure enum, or API key crosses into Quick Translate.
- **Check:** `mise run test-file -- src/features/wordbook/collect.test.ts`

### 3. Let Settings host the capability, not the vendor

- **Test:** Extend `src/features/settings/settings.test.tsx`. With no registered destinations, Wordbook is absent but OCR and TTS remain. With Anki registered but disabled, Wordbook appears after TTS and users can configure and enable it. With only a test destination registered, the Wordbook section still exists and does not render the Anki form. Keep tests for connection, save, masked credentials, cancellation, and discard on both section and page changes.
- **Implement:** In `src/features/settings/page.tsx`, show one Wordbook section when the registry has at least one Wordbook channel. Render the registered editor, not a hard-coded Anki component. Adapt the existing form in `src/features/settings/wordbook-section.tsx` as the Anki channel editor; retain its explicit connection check and save behavior. Keep compact layout, dirty-state reporting, and navigation confirmation at the page boundary. Do not expose channel priority or a fallback chain. Keep user-facing strings in `locales/en.yml` and `locales/zh-CN.yml`.
- **Check:** `mise run test-file -- src/features/settings/settings.test.tsx`

### 4. Switch both Quick Translate actions

- **Test:** Extend `src/app/quick-translate.test.tsx`. Cover the translation result and the dictionary drawer. A saved Anki target without a registered Anki definition enables neither action. A valid selected destination receives the current text once. Keep coverage for repeated presses while pending, changed entries, duplicate notes, and uncertain outcomes. A late response must not mark a different entry as collected.
- **Implement:** Replace `ankiEnabled`, `currentAnkiBinding`, and `addToAnki` in `src/app/quick-translate.tsx` and `src/features/quick-translate/session.ts` with the Wordbook availability and collection interface from step 2. Keep the session's in-flight and stale-entry guards. Update the collection control in `src/features/quick-translate/anki-control.tsx` and its callers in `popup.tsx`, `dictionary-drawer.tsx`, and `dictionary-full-entry.tsx` in the same directory. Display the selected destination's localized name where needed; do not label every destination Anki. A missing or disabled selection hides the action without reading a credential.
- **Check:** `mise run test-file -- src/app/quick-translate.test.tsx`

### 5. Cut over startup and retire the parallel module list

- **Test:** Update `App.test.tsx` and `src/app/__tests__/app-without-wordbook.tsx`. Use the real startup path with the usual integrations except the Anki registration. Seed a valid, enabled Anki record. Observe storage calls: startup must not read or delete that record or its credential. Restore registration and verify the saved configuration works without a new connection check. Keep the existing startup error path for invalid registrations or rejected loads.
- **Implement:** In `App.tsx` and `src/app/startup.tsx`, initialize integrations once before loading destination state. Pass the registration input to the test entry instead of using `startApp([])` to override feature modules. Load only registered destinations. Keep other startup work parallel. Update `src/app/shell.tsx`, `src/app/__tests__/quick-translate-harness.tsx`, and `src/features/settings/__tests__/double-copy-settings-harness.tsx` to use the same registry-backed behavior. Do not introduce a production toggle for tests.
- **Retire:** After all consumers use integrations, remove `src/app/builtin-features.ts`, `src/app/feature-modules.ts`, and `src/features/wordbook/module.ts`. Replace `src/app/feature-modules.test.ts` with the registry, host, and startup coverage above. Remove only unused feature-module locale keys. Keep the existing Anki client and its protocol tests.
- **Check:** `mise run test-file -- App.test.tsx`

## Release acceptance

| Registry and configuration | Settings | Quick Translate and storage |
| --- | --- | --- |
| No destinations; saved enabled Anki target | No Wordbook entry | No collection action, Anki storage read, or Anki request. Leave saved data intact. |
| Another destination only; stale Anki selection | Wordbook remains; no Anki editor | No implicit selection, Anki reads, or fallback write. |
| Anki registered, disabled or unconfigured | Wordbook remains configurable | No collection action. Opening Settings makes no Anki request. |
| Anki registered, enabled, valid target | Existing target and field choices remain usable | Both surfaces can submit to the selected binding. No automatic retry or second destination on failure. |

Run `mise run verify` after the code migration. Formatting, lint, type checks, tests, and build must pass. Confirm that the integration registry is the only source of destination registrations and that Quick Translate imports no Anki client types. Never log credentials; keep network calls on the existing HTTP transport. Do not expand this change into a general feature lifecycle framework.
