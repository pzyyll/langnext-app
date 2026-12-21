# Implementation Plan

**Goal:** Add a Dictionary API dictionary channel that looks up English words on Open Dictionary, uses v2 by default, and lets the user switch to v3 in settings.

**Inputs:** Request to add a Dictionary API channel, default to Open Dictionary v2, switch to v3 with a dropdown, and show the entry in quick translate. Prototypes: `docs/drafts/prototypes/dictionary-api-settings.html` and `docs/drafts/prototypes/dictionary-api-entry.html`.

**Assumptions:**

- The channel id is `dictionary-api`. The host is fixed at `https://api.opendictionary.dev`. There is no API key and no custom URL field.
- The saved config is `{ api: "v2" | "v3" }`. The default is `v2`. The control saves immediately (`settingsSave: "automatic"`).
- Definitions stay in English. This channel does not translate glosses into `explanationLanguage`, and it does not send the context sentence.
- v3 calls `GET /api/v3/entries/en/{word}` only. It does not call `/api/v3/translations`.
- The quick-translate card keeps the current `DictionaryEntry` layout. v3 adds only etymology, accent labels on phonetics, inflected forms, and antonyms. Rhymes, homophones, Wikipedia links, sense tags, quotations, and audio-file playback stay out.
- A successful entry always shows the attribution `Wiktionary · CC BY-SA 4.0`.
- Several v3 etymology groups become one entry. The mapper keeps the first etymology and fills senses, forms, and relations up to the caps below.
- A term that contains Han, Hiragana, Katakana, or Hangul, or a `sourceLanguage` other than `en`, `en-US`, or `en-GB`, fails as `unsupported` before any request. `auto` and a missing source language still request.
- The request path uses a lower-case term and a straight apostrophe. `don’t` is requested as `don't`.
- Caps: 4 phonetics, 6 senses, 6 forms, 8 synonyms, 8 antonyms, and 400 characters of etymology.

**Architecture:** The channel is another `dictionary` capability next to `ai` and `local`. Settings store only the API version. `execute` sends one GET through `createHttpFetch({ scope: "dictionary/dictionary-api" })`, maps the JSON into `DictionaryEntry`, and throws `DictionaryChannelError` on failure. Quick translate already renders that entry. The lookup cache key already includes the channel config, so v2 and v3 do not share a cached entry. `lookup.ts` does not change.

**Tech Stack:** Existing NSH channel collection, `Select`, `FormField`, `DictionaryEntryView`, `createHttpFetch`, `locales/en.yml`, `locales/zh-CN.yml`.

---

## File Map

- Create: `src/integrations/dictionary/channels/dictionary-api.tsx` — config, request, mapping, settings, and the channel definition.
- Create: `tests/integrations/dictionary/dictionary-api.test.ts` — config, request, and mapping tests.
- Create: `tests/integrations/dictionary/__tests__/dictionary-api-settings-app.tsx` — settings harness.
- Create: `tests/integrations/dictionary/dictionary-api-settings.test.tsx` — settings interaction test.
- Create: `tests/features/quick-translate/__tests__/dictionary-entry-app.tsx` — entry harness.
- Create: `tests/features/quick-translate/dictionary-entry.test.tsx` — entry rendering test.
- Modify: `src/integrations/dictionary/index.ts` — export and register the channel.
- Modify: `src/integrations/dictionary/types.ts` — optional `etymology`, `antonyms`, and `attribution` on `DictionaryEntry`.
- Modify: `src/features/quick-translate/dictionary-entry.tsx` — render those three fields when present.
- Modify: `src/features/dictionary/anki-format.ts` — append `attribution` when present.
- Modify: `locales/en.yml` — new keys.
- Modify: `locales/zh-CN.yml` — the same keys.

## Seams

- **Seam:** `dictionaryApiChannel.config`, `describe`, and `failureKey` — the saved API version and the failure copy.
- **Seam:** `dictionaryApiChannel.execute` — the HTTP lookup and the `DictionaryLookupResult` it returns.
- **Seam:** `dictionaryApiChannel.Settings` — the API dropdown and the draft it writes.
- **Seam:** `DictionaryEntryView` — etymology, antonyms, and attribution appear only when the entry has them.
- **Seam:** `formatDictionaryAnkiNote` — an entry with `attribution` includes that line; an entry without it does not gain one.

## Tasks

### Task 1: Register the channel and its config

**Seam:** `dictionaryApiChannel.config`, `describe`, and `failureKey`

**Outcome:** The registry exposes `dictionary-api`. Its default API is v2. A stored v3 value parses. Any other value parses as null. The list description names the selected API. `unsupported` uses the English-only message.

**Files:**

- Create: `src/integrations/dictionary/channels/dictionary-api.tsx`
- Modify: `src/integrations/dictionary/index.ts`
- Modify: `locales/en.yml`
- Modify: `locales/zh-CN.yml`
- Test: `tests/integrations/dictionary/dictionary-api.test.ts`

**Steps:**

- [ ] **Red:** Write failing tests for these results:
  - `config.defaults()` returns `{ api: "v2" }`.
  - `config.parse({ api: "v2" })` and `config.parse({ api: "v3" })` return that value.
  - `config.parse({ api: "v1" })`, `config.parse({})`, and `config.parse(null)` return null.
  - `describe` returns the v2 label for the default and the v3 label when `api` is `v3`.
  - `failureKey("unsupported")` is `dictionary.error.englishOnly`.
  - `failureKey("network")` is `dictionary.error.network`.
  - `failureKey("mystery")` is null.
  - `credential` is null, `settingsSave` is `"automatic"`, `dictionaryExecution` is `"on_demand"`, and `dictionaryChannelDefinitions` contains id `dictionary-api`.
- [ ] **Green:** Add the definition with `id: "dictionary-api"`, `labelKey: "settings.dictionary.api.title"`, icon `assets/icons/mdi--book-open-variant-outline.svg`, and `readiness` that returns `{ ready: true }` without a network call. Register it in `dictionaryChannelDefinitions`. Add the locale keys below. `execute` may throw `unknown` until Task 2.

**Locale keys:**

- `settings.dictionary.api.title`: `Dictionary API` / `Dictionary API`
- `settings.dictionary.api.version`: `API` / `API`
- `settings.dictionary.api.v2`: `Open Dictionary v2` / `Open Dictionary v2`
- `settings.dictionary.api.v3`: `Open Dictionary v3` / `Open Dictionary v3`
- `settings.dictionary.api.disclosure`: `Looks up English words only. Definitions stay in English and come from Wiktionary. No API key. The next lookup uses the selected API.` / `只查询英文单词。释义保持英文，来自 Wiktionary。不需要 API Key。下次查词使用所选 API。`
- `dictionary.error.englishOnly`: `This dictionary lists English words only.` / `此词典只收录英文单词。`

**Validation:**

- Run (red): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the test fails because `dictionaryApiChannel` is not exported.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the Task 1 tests pass.

### Task 2: Look up a word with v2

**Seam:** `dictionaryApiChannel.execute`

**Outcome:** A v2 binding requests the v2 entry URL and returns a `DictionaryEntry`. A miss, a limit, and a transport failure use the existing failure values.

**Files:**

- Modify: `src/integrations/dictionary/channels/dictionary-api.tsx`
- Test: `tests/integrations/dictionary/dictionary-api.test.ts`

**Steps:**

- [ ] **Red:** Add failing `execute` tests. Pass a host whose `fetchImpl` records the URL, method, and headers. Use binding config `{ api: "v2" }` and input `{ term: "Hello", explanationLanguage: "zh-CN", sourceLanguage: "en" }`.
  - The request is `GET https://api.opendictionary.dev/api/v2/entries/en/hello`.
  - The `User-Agent` header is `Langnext Dictionary API`.
  - The URL does not contain the context sentence when the input has one.
  - A 200 body shaped like the Open Dictionary v2 `hello` example returns `kind: "entry"` with term `hello`, at least one phonetic, an interjection sense whose gloss is the greeting definition, synonym `hi`, and `attribution` `Wiktionary · CC BY-SA 4.0`.
  - A 404 whose `text()` rejects still returns `{ kind: "not_found", term: "hello" }`.
  - Status 429 throws `DictionaryChannelError` `rate_limit`.
  - Status 500 throws `network`.
  - A thrown `TypeError` throws `network`.
  - Status 200 with `{ "unexpected": true }` throws `invalid_response`.
  - An already aborted `input.signal` throws `cancelled` and does not call `fetchImpl`.
- [ ] **Green:** Implement the v2 request and mapper.
  - Call `createHttpFetch({ scope: "dictionary/dictionary-api" })`. Do not call `fetch` directly.
  - Read the body only when `response.ok` is true.
  - Use the first array object. Map `phonetics[].text` to `ipa` and leave `label` empty. Map each `meanings[]` item to one sense: `partOfSpeech`, glosses from `definitions[].definition`, and `example` from the first definition that has one. Collect meaning and definition synonyms and antonyms. Map `origin` to `etymology` when it is non-empty.
  - Apply the caps in Assumptions. Cut etymology on a character boundary and append `…`.
  - Return `not_found` when the mapped entry has no senses.
  - Honor `input.timeoutMs` with `AbortSignal.timeout`. If that signal aborts and the caller signal did not, throw `timeout`.

**Validation:**

- Run (red): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the new v2 tests fail because `execute` does not request the URL.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: Task 1 and Task 2 tests pass.

### Task 3: Look up a word with v3 and reject non-English input

**Seam:** `dictionaryApiChannel.execute`

**Outcome:** v3 returns the richer entry. A non-English term or source language never leaves the machine.

**Files:**

- Modify: `src/integrations/dictionary/types.ts`
- Modify: `src/integrations/dictionary/channels/dictionary-api.tsx`
- Test: `tests/integrations/dictionary/dictionary-api.test.ts`

**Steps:**

- [ ] **Red:** Add failing tests:
  - Config `{ api: "v3" }` requests `GET https://api.opendictionary.dev/api/v3/entries/en/hello` and no URL contains `/translations/`.
  - The v3 `hello` fixture returns etymology text that starts `First attested in 1826`, phonetic label `US` for `/hɛˈloʊ/`, form label containing `UK` and value `hullo`, synonym `ciao`, and antonym `goodbye`.
  - Input term `don’t` requests `/api/v2/entries/en/don't`.
  - Term `你好` with `sourceLanguage: "auto"` throws `unsupported` and does not call `fetchImpl`.
  - Term `hello` with `sourceLanguage: "zh-CN"` throws `unsupported` and does not call `fetchImpl`.
  - Term `hello` with `sourceLanguage: "en-GB"` still requests v2.
  - A v3 payload with eight senses returns six senses.
- [ ] **Green:** Add optional `etymology?: string`, `antonyms?: string[]`, and `attribution?: string` to `DictionaryEntry`. Implement the v3 mapper and the rejection rules in Assumptions.
  - Read `entries[].pronunciations[]`. Prefer `ipa`. Use the first accent as `label`.
  - Read `entries[].partsOfSpeech[]`. One sense per sense object. Use `examples` whose `type` is `example`; ignore `quotation`.
  - Read `forms[].form` and join `forms[].tags` into the form label.
  - Read `relations.synonyms` and `relations.antonyms` as word strings.
  - Use the first non-empty `etymology`.
  - Replace U+2019 and U+2018 with `'` and lower-case the path term after `normalizeLookupTerm` has already run. This channel still normalizes so a direct `execute` call is safe.

**Validation:**

- Run (red): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the v3 and rejection tests fail.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: all tests in that file pass.

### Task 4: Switch the API from settings

**Seam:** `dictionaryApiChannel.Settings`

**Outcome:** The dictionary detail shows one API dropdown. v2 is selected by default. Choosing v3 updates the draft. The hint states the English-only limit. There is no Save button on this channel because the host saves an automatic, credential-free patch.

**Files:**

- Modify: `src/integrations/dictionary/channels/dictionary-api.tsx`
- Create: `tests/integrations/dictionary/__tests__/dictionary-api-settings-app.tsx`
- Test: `tests/integrations/dictionary/dictionary-api-settings.test.tsx`

**Steps:**

- [ ] **Red:** Add a harness that renders `dictionaryApiChannel.Settings` with config `{ api: "v2" }` and writes the latest `onChange` value into a text node `draft:<api>`. The test opens the harness, checks that the trigger shows `Open Dictionary v2` and the disclosure is visible, chooses `Open Dictionary v3`, and expects `draft:v3`.
- [ ] **Green:** Render `FormField` with label `settings.dictionary.api.version` and hint `settings.dictionary.api.disclosure`. Render the app `Select` (`variant="default"`, `size="md"`) with testID `settings-dictionary-api-version` and the two version items. `onChange` calls `props.onChange({ api })` only for `v2` or `v3`.

**Motion inventory:**

| Change | Motion | Reduced motion |
|---|---|---|
| API trigger hover | Background wash, `motion.navigationFeedback` (150ms, ease-out) | Instant |
| API trigger press | `motion.pressScale` | No scale |
| API menu opens | Existing select popup: fade and rise 4pt, `motion.popupEnter` | Instant, no rise |
| API menu closes | Existing popup leave | Instant |
| Selected option check | Check icon appears with the existing selected row; no extra motion | Instant |
| Page enter | Existing settings `motion.pageEnter` | Instant |
| Glyph, layout drag, loading, live playback | None. The choice is one value and the page is already loaded. | None |

**Validation:**

- Run (red): `mise run test -- tests/integrations/dictionary/dictionary-api-settings.test.tsx`
- Expected: the test fails because the trigger and disclosure are absent.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api-settings.test.tsx`
- Expected: the test passes.

### Task 5: Show the extra entry fields

**Seam:** `DictionaryEntryView` and `formatDictionaryAnkiNote`

**Outcome:** Quick translate shows etymology, antonyms, and attribution when the entry has them, and keeps today's layout when it does not. An Anki note includes the attribution line only when the entry has one.

**Files:**

- Modify: `src/features/quick-translate/dictionary-entry.tsx`
- Modify: `src/features/dictionary/anki-format.ts`
- Modify: `locales/en.yml`
- Modify: `locales/zh-CN.yml`
- Create: `tests/features/quick-translate/__tests__/dictionary-entry-app.tsx`
- Test: `tests/features/quick-translate/dictionary-entry.test.tsx`
- Test: `tests/integrations/dictionary/dictionary-api.test.ts`

**Steps:**

- [ ] **Red:** Add a harness with two `DictionaryEntryView` instances. One entry has etymology, one antonym, and attribution. The other has only term, one phonetic, and one sense. The test expects `dictionary-rich-etymology`, `dictionary-rich-antonyms`, and `dictionary-rich-attribution` on the first, and expects those three ids to be absent on `dictionary-plain`. Add a `formatDictionaryAnkiNote` assertion in `dictionary-api.test.ts`: the translated text ends with `Wiktionary · CC BY-SA 4.0` when `attribution` is set, and a fixture without that field does not contain `Wiktionary`.
- [ ] **Green:** Render the blocks with the existing type scale. Do not add a card around them.
  - Etymology: testID `${testIdPrefix}-etymology`, label `dictionary.etymology`, then the text, placed after phonetics and before the context block. `text-xs text-muted-foreground`.
  - Antonyms: testID `${testIdPrefix}-antonyms`, the same chip row as synonyms, label `dictionary.antonyms`. A pressable chip calls `onLookupSynonym` with that word. A non-pressable chip is text.
  - Attribution: testID `${testIdPrefix}-attribution`, after synonyms, `text-xs text-muted-foreground`. The text is the entry value, not a second translation.
  - Locale: `dictionary.etymology` = `Etymology` / `词源`; `dictionary.antonyms` = `Antonyms` / `反义词`.
  - In `formatDictionaryAnkiNote`, push `entry.attribution` as the last translated line when it is non-empty.
- [ ] Do not render a play button for Wikimedia audio. The drawer speaker stays the existing TTS control.

**Motion inventory:**

| Change | Motion | Reduced motion |
|---|---|---|
| Entry content arrives | Existing drawer body. No new entrance. | Instant |
| Synonym or antonym chip hover and press | Existing `Button` `secondary` `xs` | Instant, no scale |
| Phonetic, gloss, etymology, attribution text | No motion. The text is static content. | None |
| Loading, not found, and error | Existing drawer skeleton, copy, and Retry button. This task does not change them. | Existing |

**Validation:**

- Run (red): `mise run test -- tests/features/quick-translate/dictionary-entry.test.tsx`
- Expected: the test fails because the new testIDs are absent.
- Run (green): `mise run test -- tests/features/quick-translate/dictionary-entry.test.tsx`
- Expected: the test passes.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the Anki attribution assertion passes.

## Final Validation

- Run: `mise run lint-ui`
- Expected: oxlint reports no new errors.
- Run: `mise run check`
- Expected: NSH type check passes.
- Run: `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts tests/integrations/dictionary/dictionary-api-settings.test.tsx tests/features/quick-translate/dictionary-entry.test.tsx`
- Expected: all three test files pass.
- Visual check of the two prototypes against the running settings detail and quick-translate drawer is still required after implementation. These tests do not verify light and dark layout.

## Failure Behavior

- Non-English term or source language — `DictionaryChannelError("unsupported")`, no request. The drawer shows `dictionary.error.englishOnly`. The lookup chain continues to the next enabled dictionary.
- Unknown word, HTTP 404 — `{ kind: "not_found" }`. The body is not parsed. The drawer shows `dictionary.notFound`.
- HTTP 429 — `rate_limit`. The chain continues.
- Timeout, HTTP 500, or a thrown network error — `timeout` or `network`. The chain continues.
- HTTP 200 that is not the expected entry shape, or an entry with no senses — `invalid_response` for a bad body, `not_found` for an entry with no senses.
- Caller abort — `cancelled`. It is not cached.
- A later API-version change — the existing cache key includes the config JSON, so the next lookup does not reuse the other version.

## Privacy and Security

- The channel sends the normalized English term only. It does not send the context sentence, the explanation language, or a credential.
- The term is part of the URL. `createHttpFetch` records that URL in the normal request log. Do not add an info log of the glosses, etymology, or response body. The transport already logs a read body at debug.
- There is no key to store. `credential` stays null.

## Rollout Notes

- Adding the channel from Dictionary settings saves the v2 default and enables it on first save. That is the existing collection policy (`enableOnFirstSave`).
- Old saved data does not contain this channel. No migration is required.
- The prototypes in `docs/drafts/prototypes/` are review artifacts. Do not stage or commit them.
- Ship no release marker for this change.

## Risks and Mitigations

- Users can expect Chinese glosses because the AI dictionary writes them. The settings hint states that these definitions stay in English.
- Open Dictionary is a new static host. Any `rate_limit`, `timeout`, or `network` failure already falls through to the next enabled dictionary.
- A 404 body is HTML. The mapper checks the status before it reads or parses the body.
- CC BY-SA 4.0 requires credit. The entry and the Anki note show `Wiktionary · CC BY-SA 4.0` when this channel produced the entry.

## Open Questions

None.

## Out of Scope

- `dictionaryapi.dev` as a second host, or a user-entered base URL.
- The translations route, audio-file playback, rhymes, homophones, and Wikipedia links.
- Translating Wiktionary glosses into the explanation language.
- Changes to channel order, the lookup cache, or the quick-translate drawer chrome.
