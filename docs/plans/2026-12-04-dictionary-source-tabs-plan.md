# Implementation Plan: Dictionary Source Tabs

**Goal:** Compare local, AI, and future online dictionary results for the same query in the existing Quick Translate drawer.

**Inputs:** The approved dictionary comparison proposal and the current lookup and drawer behavior at `45cf96a`. [The lookup chain](../../src/features/dictionary/lookup.ts#L247) stops on the first channel hit. [The local adapter](../../src/integrations/dictionary/channels/local.tsx#L1098) can return several books from one channel. [The drawer](../../src/features/quick-translate/dictionary-drawer.tsx#L540) only shows tabs for entries that already exist.

**Assumptions:** A configured, enabled online dictionary gets one tab. The AI model list remains one dictionary, including its fallback models. Local books keep the current hit-only display and their current relative order. Compare sources in one drawer; do not add a split comparison view, a new provider, or download settings.

**Architecture:** The dictionary feature lists eligible channels from the existing registry and looks up one channel at a time. The Quick Translate session owns the active query, selected source, and independent result states. The drawer reuses its tab strip and renders the selected source as local HTML or a structured entry.

**Tech Stack:** TSX, NSH 0.8.0, Rust, the existing AI model chain and MDX runtime, and mise.

---

## Behavior Contract

| Event | Expected result |
| --- | --- |
| Type, submit, or deliver a short source query | Any dictionary preview uses local books only. Show the lookup action for an eligible lexical query when at least one dictionary is enabled and configured, even when the preview has no hit. Show phonetics only if a preview entry supplies them. |
| Open the drawer to look up a word | Run or reuse the matching local lookup. Show the first local hit by default even if an online tab is positioned before it. Show each enabled, configured online source as a tab without waiting for a result. If the user selects a tab before the local lookup finishes, keep that selection. |
| No local hit, or no enabled local channel | On explicit lookup, select and query the first ready online source in settings order. Skip an unready source without making a network call. After a source starts, its miss or error does not start another online request. If none is ready, show the unavailable state on the first online tab. |
| Select an online tab | Start its first lookup if needed. Switching away and back keeps pending or finished work for this query. A late answer updates only its own tab. |
| Start a lookup after settings change | Use the current channel order for tab positions. Keep local hits contiguous and in existing book order. Disabled or removed sources do not join a new lookup and must not start a request from a stale tab. Use source IDs to keep selection when local hits arrive. |
| Follow a link inside an MDX entry | Search local books only. Keep existing issuing-book preference, anchor and scroll behavior. Leave the current entry in place on a miss. |
| Go back, change query, or close the drawer | Back restores the previous query, selected source, and completed results without replaying them. Cancel obsolete work. Reject late responses from other queries. |

Keep the current single-source presentation: a source label instead of a tab strip. Show a strip when two or more sources can be selected, including online sources not yet queried. With local-only settings and no hit, keep the current empty or error view.

## File Map

| Path | Change |
| --- | --- |
| `ext/langnext-native/src/dictionary/mod.rs`, `ext/langnext-native/src/dictionary/tests.rs` | Return and test a stable local book ID distinct from the current record reference. |
| `src/platform/dictionary-native.ts`, `src/integrations/dictionary/types.ts`, `src/integrations/dictionary/channels/local.tsx`, `src/integrations/dictionary/channels/local.test.ts` | Carry source metadata through the native bridge and local adapter. Leave the AI response schema unchanged. |
| `src/features/dictionary/lookup.ts`, `src/features/dictionary/dictionary.test.ts`, `src/integrations/dictionary/index.ts`, `src/integrations/dictionary/channels/ai.tsx` | Expose the ordered channel list and per-channel lookup. Apply per-channel cache and request rules. Keep AI model fallback and add the settings disclosure. |
| `src/features/quick-translate/session.ts`, `src/features/quick-translate/dictionary-drawer.tsx`, `src/features/quick-translate/dictionary-source-tabs.tsx`, `src/features/quick-translate/popup.tsx`, `src/features/quick-translate/speech.ts`, `src/app/quick-translate.tsx` | Own source state, render the selected result, open the drawer without a preview hit, and use the selected entry for drawer actions. |
| `src/features/quick-translate/popup.test.tsx`, `src/features/quick-translate/__tests__/popup-harness.tsx`, `src/features/quick-translate/dictionary-source-tabs.test.tsx`, `src/features/quick-translate/__tests__/dictionary-source-tabs-app.tsx`, `src/features/quick-translate/dictionary-source-tabs-drawer.test.tsx`, `src/features/quick-translate/__tests__/dictionary-multi-drawer-app.tsx` | Test lookup policy, tab selection and overflow, and actions through the public UI. Update existing harnesses and any other `DockedDictionaryDrawer` fixtures that use the changed state contract. |
| `.mise/tests/dictionary-mdx-parity.test.ts`, `src/features/quick-translate/__tests__/dictionary-mdx-parity-app.tsx` | Keep the real MDX link and scroll checks on the new drawer contract. |
| `src/features/settings/settings.test.tsx`, `locales/en.yml`, `locales/zh-CN.yml`, `DESIGN.md`, `README.md` | Test settings copy, localize source labels and states, update the motion inventory, and document how comparison works. |

## Test Seams

- **Native lookup:** `DictionaryNative.lookupLocal` and `lookupInDictionary` (via the native test entry points). Observe source IDs and rendering references in the returned hits.
- **Channel lookup:** The new `listDictionaryChannels(options?)` and `lookupDictionaryChannel(channelId, request, options?)` exports in `lookup.ts`. Observe selected-source results and requests at the existing injection boundary.
- **Quick Translate drawer:** Open, select, retry, navigate, speak, or save through the public UI. Observe visible entries, focus, and requests to the configured service or Anki test endpoint.
- **Dictionary settings:** Open the AI dictionary settings and inspect the localized label and disclosure before saving.

Confirm the seams before writing tests. For each task, add one behavior test, run the listed command and record the expected assertion failure, then make the smallest change and run the same command. Repeat for the additional cases in that task. Use the current behavior behind a new signature if needed to reach the assertion. A setup or compilation error is not a valid Red result.

## Tasks

### 1. Give Each Local Book a Stable ID

**Seam:** Native lookup. **Files:** `ext/langnext-native/src/dictionary/{mod,tests}.rs`, `src/platform/dictionary-native.ts`, `src/integrations/dictionary/{types.ts,channels/local.tsx,channels/local.test.ts}`.

- [ ] **Red:** Import two copies of the same MDX under different paths. Query both, reverse their order, and query again. Expect the same two distinct source IDs, in the new order. Add a case for a link lookup within one book: it returns the same source ID as the initial result.
- [ ] **Green:** Add `sourceId` and source title to the lookup hit metadata. Derive an opaque process-scoped ID from the canonical MDX path with one process-wide keyed hasher. Use the same ID for direct, indexed, and in-book lookup. Do not reuse the expiring `fullEntry.dictionary` token; do not change its validation or return the path as the ID. Map source metadata separately from the HTML reference so a structured fallback still has a source name.

**Red/Green:** `mise exec -- cargo test --manifest-path ext/langnext-native/Cargo.toml dictionary_tab_source_identity`. Red: identity changes between lookups or collides for the two copies. Green: each book keeps its own ID and its HTML reference still resolves.

### 2. Query One Channel at a Time

**Seam:** Channel lookup. **Files:** `src/features/dictionary/{lookup.ts,dictionary.test.ts}`, `src/integrations/dictionary/{index.ts,channels/ai.tsx,channels/local.tsx}`.

- [ ] **Red:** With local and AI enabled and able to find the same word, request AI alone. Expect the AI entry and no local execution. Add the reciprocal case and verify that disabled or unconfigured channels do not execute.
- [ ] **Green:** List current enabled, configured channels in collection order with an ID, localized label key, and a dictionary-specific execution policy. Mark MDX as on-device and AI as on-demand. An online definition uses the same descriptor and execution contract; the drawer does not branch on an `ai` ID. Reuse readiness, credential handling, and `createTextHostModels`. Return `entry`, `not_found`, `unavailable` (readiness failed before execution), or a classified `error` (execution failed) for the requested channel. Report cancellation separately and never display it as an error. Leave `runAiModelChain` unchanged. Keep the old lookup export only until both callers switch in tasks 3–4.
- [ ] **Cache and cancellation cases:** Key the bounded in-memory cache and in-flight work by channel, normalized case-preserving query, languages, context, and effective configuration. For AI, include changes to the saved model route, not just the model ID list. Use non-secret binding or configuration revisions to invalidate cached results. Do not cache completed local results, errors, or cancellations. Share identical pending work; abort the underlying request when its last caller leaves. Reuse the existing cancellation and transport paths. Test a second request while the first is pending, a saved model change with the same model ID, a local file replacement, and cancellation by one or all callers.

**Red/Green:** `mise exec -- nsh test src/features/dictionary/dictionary.test.ts --filter "dictionary compare:"`. Red: the wrong channel runs, or a follow-up request violates the cache or cancellation rule under test. Green: only the requested source runs and results follow the stated rules.

### 3. Compare Sources in the Drawer

**Seam:** Quick Translate drawer. **Files:** `src/features/quick-translate/{session.ts,dictionary-drawer.tsx,dictionary-source-tabs.tsx,popup.test.tsx,dictionary-source-tabs.test.tsx,dictionary-source-tabs-drawer.test.tsx}`, the corresponding harnesses in the file map, `src/app/quick-translate.tsx`, `locales/{en,zh-CN}.yml`, `DESIGN.md`.

- [ ] **Red:** Open an explicit selection lookup with two local hits and a delayed AI response. Expect the two local tabs and the AI tab, immediate local content, and zero AI calls. Select AI, switch back while it loads, then resolve it. Expect one request, unchanged selection, and the AI definition when selected again.
- [ ] **Green:** Give each query frame an ID, `selectedSourceId`, and ordered source records. Use explicit `idle`, `loading`, `entry`, `not_found`, and `error` states. Start the local lookup once and expand its ordered hits into book tabs. Use stable source IDs for Tabs, the switcher and the selected panel. Treat online tabs as independent records. After no local hit, query online sources in settings order until the first one starts. Advance only on `unavailable` before execution, not on a miss or an execution error. Reuse localized failure keys and make Retry specific to the current failed source. Ignore results if their query ID or request revision is obsolete.
- [ ] **Rendering cases:** Show sanitized local HTML on the supported path. On WebView failure or unavailability, show that same book's structured entry. Render AI through `DictionaryEntryView`, with the same selection and drill-down behavior as other structured entries. Keep tab scrolling, keyboard focus, and the quick switcher. Update the drawer motion inventory before editing the view. Add cases for AI-first settings order, disabled AI, online-only lookup, offline and miss states, a new query before AI completes, and a second registered online test channel with its own label. Verify that retrying AI does not rerun local lookup.

**Red/Green:** `mise exec -- nsh test src/features/quick-translate/popup.test.tsx --filter "dictionary compare: drawer"`. Red: an enabled source cannot be selected, it runs too soon, or its result changes another tab. Green: the selected source owns the view and each result stays isolated.

### 4. Keep the Preview Local and the Lookup Action Available

**Seam:** Quick Translate drawer, opened from the source toolbar. **Files:** `src/features/quick-translate/{session.ts,popup.tsx,popup.test.tsx}`, `src/features/quick-translate/__tests__/popup-harness.tsx`, `src/features/dictionary/{lookup.ts,dictionary.test.ts}`.

- [ ] **Red:** With only AI configured, type a lexical query and submit the translation. Expect zero dictionary network calls and a visible lookup action. Open it and expect one AI lookup and a result. Add the delivery and local-miss cases. Count only dictionary requests, not translation requests.
- [ ] **Green:** Use only the on-device channel for inline preview. Show the lookup action independently of preview results; keep the existing lexical, history, and toolbar status guards. Open the same drawer path as explicit selection. Reuse a current local result or pending request only when the term, languages, context, and local configuration match. Do not substitute a returned lemma for the original query sent to another source. Remove the old top-level first-hit chain after both callers switch. Update old tests that require AI prefetch or first-hit fallback; retain the internal AI model-fallback and phonetic coverage.

**Red/Green:** `mise exec -- nsh test src/features/quick-translate/popup.test.tsx --filter "dictionary compare: preview"`. Red: the action is missing without a preview hit or there is an early dictionary request. Green: explicit lookup works without automatic online lookup.

### 5. Bind Actions and Back to the Visible Source

**Seam:** Quick Translate drawer. **Files:** `src/features/quick-translate/{session.ts,dictionary-drawer.tsx,speech.ts,popup.test.tsx}`, `src/features/quick-translate/__tests__/popup-harness.tsx`, `src/app/quick-translate.tsx`.

- [ ] **Red:** Give local and AI different definitions and resolved headwords. Select the AI tab and save to Anki. Expect the AI definition in the outgoing note. Repeat in separate cases for the spoken headword, promotion into the source field, and Back after drill-down. Test a note completion after switching tabs: feedback stays with the entry that was submitted.
- [ ] **Green:** Resolve the visible entry and its source ID from the session frame. Send this entry to Anki, speech, and promotion. Do not offer speaking or saving on an empty or loading tab. Keep action state keyed to query and source. Restore the stored selected source and completed results on Back. If a restored online tab was pending when it left, do not replay its request without activation or Retry.
- [ ] **Local link case:** Keep MDX links on the local-only lookup path even when an AI tab is enabled. Deduplicate local link hits by source ID, not by title. Preserve the issuing book, anchor and scroll restoration. Verify that following a link produces zero dictionary network requests and that Back returns to the exact prior source.

**Red/Green:** `mise exec -- nsh test src/features/quick-translate/popup.test.tsx --filter "dictionary compare: actions"`. Red: an action sends the first result instead of the visible result, or Back loses the source. Green: every action targets the visible entry, and Back restores it without another lookup. Check native link navigation with the desktop command below.

### 6. Explain the New Settings Behavior

**Seam:** Dictionary settings. **Files:** `src/integrations/dictionary/channels/ai.tsx`, `src/features/settings/settings.test.tsx`, `locales/{en,zh-CN}.yml`, `DESIGN.md`, `README.md`.

- [ ] **Red:** Open the AI dictionary settings before saving. Expect the label `AI Dictionary` and copy that states that online lookup sends the word and, when present, the surrounding sentence to the configured model service. Keep the existing model-fallback save and reopen assertion.
- [ ] **Green:** Use `AI Dictionary` / `AI 词典` in settings and in the drawer. Replace the dictionary-specific channel fallback hint with the tab order rule. Do not change priority hints for other capabilities. Add the disclosure in the AI configuration view, before first save can enable the channel. Localize all new labels, statuses and accessibility names. Update the README and design notes to describe local preview and comparison.

**Red/Green:** `mise exec -- nsh test src/features/settings/settings.test.tsx --filter "dictionary settings:"`. Red: the label or disclosure is absent. Green: the settings show the new rule and the saved model order still works.

## Final Validation

- [ ] `mise run verify` — formatting, lint, types, Rust and headless tests, and the release build pass.
- [ ] `mise exec -- nsh test src/features/quick-translate/popup.test.tsx --target windows --filter "dictionary compare:"` — compare, retry, reopen, and use the toolbar in a native window.
- [ ] `mise exec -- nsh test .mise/tests/dictionary-mdx-parity.test.ts --target windows` — existing HTML, links, and scroll behavior pass with the real WebView.
- [ ] Check in a Windows window in light and dark modes, at the drawer's minimum width. Use the keyboard and switcher to reach the AI tab when it overflows. Verify focus, loading and error rendering, the selected panel, and reduced motion. Record any checks that cannot run and why.

## Failure Behavior

- A miss, timeout, authentication failure, or removed model affects only its source. A miss is not an error; an unavailable source is not a miss. Offer Retry for transient errors and tell the user to check settings for configuration or authentication failures.
- A local HTML render failure falls back to that book's summary. A late local or online response cannot replace the active query or select a different tab.

## Privacy and Security

- The dictionary preview and embedded MDX links never send a dictionary network request. Translation and language detection keep their separate behavior.
- The AI adapter sends the term and, when present, the selected text's surrounding sentence to the configured model service. Do not send a source document or any local dictionary data. A future online source gets only the fields it needs.
- Keep online results in memory only. Do not put credentials, local paths, or raw text into source IDs, log metadata, or persistent cache keys. Keep requests on the shared HTTP boundary. Keep online responses on the structured rendering path, not in the local WebView.

## Rollout Notes

Reuse the current dictionary settings and book order. No storage migration, dependency upgrade, native permission change, or new provider is required.

## Risks and Mitigations

- Delayed sources can reorder or steal selection if the UI uses result positions. Use stable source IDs and settings order; do not sort by completion time.
- One online tab can still wait for its model fallback chain. Keep this wait inside the tab and leave local content usable.
- Windows WebView behavior differs from headless tests. Keep the real desktop checks for link navigation, scrolling, and local summary fallback.

**Open Questions:** None. This plan uses on-demand comparison. It does not preload every online source when the drawer opens.
