# Implementation Plan

**Goal:** Add a Dictionary API dictionary channel that looks up English words on Open Dictionary, uses v2 by default, and lets the user switch to v3 in settings.

**Inputs:** Request to add a Dictionary API channel. The API dropdown defaults to Dictionary API v2, which speaks the dictionaryapi.dev response, and can switch to Open Dictionary v3. The base URL is editable and defaults to `https://api.opendictionary.dev`; `https://api.dictionaryapi.dev` is the other documented v2 origin. The v3 result must keep every field the v3 entry and translations routes return. Prototypes: `docs/drafts/prototypes/dictionary-api-settings.html` and `docs/drafts/prototypes/dictionary-api-entry.html`.

**Assumptions:**

- The channel id is `dictionary-api`. There is no API key. The saved config is `{ api: "v2" | "v3", baseUrl: string }`.
- `api` defaults to `v2`. Its label is `Dictionary API v2`. `v3` is labeled `Open Dictionary v3` because that route is not part of dictionaryapi.dev.
- `baseUrl` defaults to `https://api.opendictionary.dev`. It is an HTTP or HTTPS origin with no user info, path, query, or fragment. A trailing slash is removed before save. `https://api.dictionaryapi.dev` is valid for v2. The field does not accept a full entry path.
- The API dropdown saves immediately. The base URL saves on blur when the value is valid. An invalid value shows `settings.dictionary.api.error.baseUrl` and does not replace the saved origin.
- Definitions stay in English. This channel does not translate glosses into `explanationLanguage`, and it does not send the context sentence.
- v2 maps onto the existing `DictionaryEntry` card, and the card shows every field that route returns: word, every phonetic (text, audio, source, and license), every meaning and definition, each definition's example, every synonym and antonym, origin, the entry license, and source URLs. Each object in the response array is its own entry. Nothing in a v2 payload is capped or left only in memory.
- Both versions play the dictionary's own recording. The drawer header speaker stays the app TTS control and does not play these files. Empty `audio` strings add no control.
- v3 keeps the full documents from `GET /api/v3/entries/en/{word}` and `GET /api/v3/translations/en/{word}`. The drawer renders that document. It does not merge etymologies, drop relation kinds, or cap lists.
- An empty array or an omitted optional field is not shown. That is absence, not a limit.
- A term that contains Han, Hiragana, Katakana, or Hangul, or a `sourceLanguage` other than `en`, `en-US`, or `en-GB`, fails as `unsupported` before any request. `auto` and a missing source language still request.
- The request path uses a lower-case term and a straight apostrophe. `don’t` is requested as `don't`.
- The Anki note stays a short projection: term, phonetics, senses, and the dictionary license line. It does not copy every derived word or translation.

**Architecture:** The channel is another `dictionary` capability next to `ai` and `local`. Settings store the API version and the base origin. v2 `execute` sends one GET to `{baseUrl}/api/v2/entries/en/{word}` and returns a `DictionaryEntry`. v3 `execute` sends `{baseUrl}/api/v3/entries/en/{word}` and `{baseUrl}/api/v3/translations/en/{word}`, stores the parsed documents on `DictionaryEntry.apiDocument`, and also fills the summary fields the toolbar and Anki note already read. The drawer renders `DictionaryApiEntryView` when `apiDocument` is present, and the existing `DictionaryEntryView` otherwise. The lookup cache key already includes the channel config, so a base URL or version change does not reuse the previous entry. `lookup.ts` does not change.

**Tech Stack:** Existing NSH channel collection, `Select`, `FormField`, `DictionaryEntryView`, `List`, `createDictionaryAudio`, `createHttpFetch`, `locales/en.yml`, `locales/zh-CN.yml`.

---

## File Map

- Create: `src/integrations/dictionary/channels/dictionary-api.tsx` — config, requests, mapping, settings, and the channel definition.
- Create: `src/integrations/dictionary/api-document.ts` — the v3 document types and parser.
- Create: `src/features/quick-translate/dictionary-api-entry.tsx` — the full v3 entry view.
- Create: `tests/integrations/dictionary/dictionary-api.test.ts` — config, request, and mapping tests.
- Create: `tests/integrations/dictionary/__tests__/dictionary-api-settings-app.tsx` — settings harness.
- Create: `tests/integrations/dictionary/dictionary-api-settings.test.tsx` — settings interaction test.
- Create: `tests/features/quick-translate/__tests__/dictionary-api-entry-app.tsx` — full-entry harness.
- Create: `tests/features/quick-translate/dictionary-api-entry.test.tsx` — full-entry rendering test.
- Modify: `src/integrations/dictionary/index.ts` — export and register the channel.
- Modify: `src/integrations/dictionary/types.ts` — optional `audioUrl` on `DictionaryPhonetic`, and optional `apiDocument` on `DictionaryEntry`.
- Modify: `src/features/quick-translate/dictionary-entry.tsx` — play a v2 phonetic when it has `audioUrl`.
- Modify: `src/features/quick-translate/dictionary-drawer.tsx` — render the full view when `apiDocument` is present.
- Modify: `src/features/dictionary/anki-format.ts` — append the dictionary license line when present.
- Modify: `locales/en.yml` — new keys.
- Modify: `locales/zh-CN.yml` — the same keys.

## Seams

- **Seam:** `dictionaryApiChannel.config`, `describe`, and `failureKey` — the saved API version and the failure copy.
- **Seam:** `dictionaryApiChannel.execute` — the HTTP lookup and the `DictionaryLookupResult` it returns.
- **Seam:** `dictionaryApiChannel.Settings` — the API dropdown and the draft it writes.
- **Seam:** `DictionaryApiEntryView` — every present v3 field is visible, and an empty section is absent.
- **Seam:** `formatDictionaryAnkiNote` — the short note includes the license line and does not include the translations list.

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
  - `config.defaults()` returns `{ api: "v2", baseUrl: "https://api.opendictionary.dev" }`.
  - `config.parse({ api: "v2", baseUrl: "https://api.opendictionary.dev/" })` returns the default origin with no trailing slash.
  - `config.parse({ api: "v3", baseUrl: "https://api.dictionaryapi.dev" })` returns that pair.
  - `config.parse({ api: "v2" })` fills the default origin.
  - `config.parse({ api: "v1" })`, `config.parse({ api: "v2", baseUrl: "https://api.dictionaryapi.dev/api/v2/entries/en" })`, `config.parse({ api: "v2", baseUrl: "file:///tmp" })`, `config.parse({})`, and `config.parse(null)` return null.
  - `describe` returns `Dictionary API v2` for the default. It returns `Dictionary API v2 · api.dictionaryapi.dev` when that host is saved. It returns `Open Dictionary v3` when `api` is `v3` and the origin is the default.
  - `failureKey("unsupported")` is `dictionary.error.englishOnly`.
  - `failureKey("network")` is `dictionary.error.network`.
  - `failureKey("mystery")` is null.
  - `credential` is null, `settingsSave` is `"automatic"`, `dictionaryExecution` is `"on_demand"`, and `dictionaryChannelDefinitions` contains id `dictionary-api`.
- [ ] **Green:** Add the definition with `id: "dictionary-api"`, `labelKey: "settings.dictionary.api.title"`, icon `assets/icons/mdi--book-open-variant-outline.svg`, and `readiness` that returns `{ ready: true }` without a network call. Register it in `dictionaryChannelDefinitions`. Add the locale keys below. `execute` may throw `unknown` until Task 2.

**Locale keys:**

- `settings.dictionary.api.title`: `Dictionary API` / `Dictionary API`
- `settings.dictionary.api.version`: `API` / `API`
- `settings.dictionary.api.v2`: `Dictionary API v2` / `Dictionary API v2`
- `settings.dictionary.api.v3`: `Open Dictionary v3` / `Open Dictionary v3`
- `settings.dictionary.api.baseUrl`: `Base URL` / `Base URL`
- `settings.dictionary.api.disclosure`: `Dictionary API v2 uses the dictionaryapi.dev response. The default base URL also serves it, and https://api.dictionaryapi.dev works too. Open Dictionary v3 is only provided by https://api.opendictionary.dev.` / `Dictionary API v2 使用 dictionaryapi.dev 的返回格式。默认 Base URL 可用，也可填 https://api.dictionaryapi.dev。Open Dictionary v3 仅由 https://api.opendictionary.dev 提供。`
- `settings.dictionary.api.error.baseUrl`: `Enter an HTTP or HTTPS origin, such as https://api.opendictionary.dev.` / `请输入 HTTP 或 HTTPS 源，例如 https://api.opendictionary.dev。`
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
- Modify: `src/integrations/dictionary/types.ts`
- Test: `tests/integrations/dictionary/dictionary-api.test.ts`

**Steps:**

- [ ] **Red:** Add failing `execute` tests. Pass a host whose `fetchImpl` records the URL, method, and headers. Use binding config `{ api: "v2" }` and input `{ term: "Hello", explanationLanguage: "zh-CN", sourceLanguage: "en" }`.
  - The default config requests `GET https://api.opendictionary.dev/api/v2/entries/en/hello`.
  - Config `{ api: "v2", baseUrl: "https://api.dictionaryapi.dev" }` requests `GET https://api.dictionaryapi.dev/api/v2/entries/en/hello`.
  - The `User-Agent` header is `Langnext Dictionary API`.
  - The URL does not contain the context sentence when the input has one.
  - A 200 body shaped like the Open Dictionary v2 `hello` example returns `kind: "entry"` with term `hello`, at least one phonetic, an interjection sense whose gloss is the greeting definition, synonym `hi`, and license name `CC BY-SA 4.0`. A phonetic whose `audio` is a Wikimedia URL keeps that URL on `audioUrl` and keeps `sourceUrl` and `license` when present. A phonetic with `audio: ""` has no `audioUrl`.
  - A 200 array of two objects returns both through `entries`. The second object's word and first gloss are present.
  - A 404 whose `text()` rejects still returns `{ kind: "not_found", term: "hello" }`.
  - Status 429 throws `DictionaryChannelError` `rate_limit`.
  - Status 500 throws `network`.
  - A thrown `TypeError` throws `network`.
  - Status 200 with `{ "unexpected": true }` throws `invalid_response`.
  - An already aborted `input.signal` throws `cancelled` and does not call `fetchImpl`.
- [ ] **Green:** Implement the v2 request and mapper.
  - Call `createHttpFetch({ scope: "dictionary/dictionary-api" })`. Do not call `fetch` directly.
  - Read the body only when `response.ok` is true.
  - Map every object in the array. The first becomes `entry`. The full list is `entries` when it has more than one object. Map every `phonetics[].text` to `ipa`. Copy a non-empty `phonetics[].audio` to `audioUrl`, and copy `sourceUrl` and `license` when present. Map every definition to its own sense, with that definition's example. Collect every synonym and antonym from the meaning and its definitions.
  - Map `origin` to `etymology` when it is non-empty. Keep `license` and `sourceUrls` on the entry.
  - Return `not_found` only when no object has a sense.
  - Honor `input.timeoutMs` with `AbortSignal.timeout`. If that signal aborts and the caller signal did not, throw `timeout`.
  - Do not cap the v2 arrays. v2 responses are small.

**Validation:**

- Run (red): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the new v2 tests fail because `execute` does not request the URL.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: Task 1 and Task 2 tests pass.

### Task 3: Keep the full v3 document

**Seam:** `dictionaryApiChannel.execute`

**Outcome:** v3 returns every etymology, pronunciation, audio record, rhyme, homophone, hyphenation, Wikipedia title, part of speech, form, sense, example, quotation, relation, and translation the two routes return. A non-English term or source language never leaves the machine.

**Files:**

- Create: `src/integrations/dictionary/api-document.ts`
- Modify: `src/integrations/dictionary/types.ts`
- Modify: `src/integrations/dictionary/channels/dictionary-api.tsx`
- Test: `tests/integrations/dictionary/dictionary-api.test.ts`

**Steps:**

- [ ] **Red:** Add failing tests:
  - Config `{ api: "v3", baseUrl: "https://api.opendictionary.dev" }` requests both `GET https://api.opendictionary.dev/api/v3/entries/en/hello` and `GET https://api.opendictionary.dev/api/v3/translations/en/hello`.
  - A fixture with two `entries`, two pronunciations (`ipa` and `enpr`), one audio object, rhymes, homophones, hyphenation, Wikipedia titles, two parts of speech, forms with tags, a sense with tags, topics, qualifier, one `example`, one `quotation` with `reference` and `translation`, `parentDefinitions`, `formOf`, and relations `synonyms`, `antonyms`, `hypernyms`, `hyponyms`, `meronyms`, `holonyms`, `troponyms`, `coordinateTerms`, `related`, and `derived` is copied onto `entry.apiDocument` without losing a word.
  - The translations fixture, including `roman`, `tags`, and `note`, is copied in full. A list of 30 translations stays 30.
  - The summary `DictionaryEntry` still has the term, the first IPA pronunciations, the sense glosses, and the license name, so the toolbar and Anki note have data.
  - Entries HTTP 200 and translations HTTP 404 still return the entry. `apiDocument.translations` is empty.
  - Entries HTTP 404 returns `not_found` and does not require the translations body.
  - Input term `don’t` requests `/api/v3/entries/en/don't` when the binding is v3.
  - Term `你好` with `sourceLanguage: "auto"` throws `unsupported` and does not call `fetchImpl`.
  - Term `hello` with `sourceLanguage: "zh-CN"` throws `unsupported` and does not call `fetchImpl`.
  - Term `hello` with `sourceLanguage: "en-GB"` still requests the selected route.
- [ ] **Green:** Add `DictionaryApiDocument` in `api-document.ts` and `apiDocument?: DictionaryApiDocument` on `DictionaryEntry`. Parse only the documented fields:
  - Entry: `word`, `etymologyNumber`, `etymology`, `pronunciations` (`ipa`, `enpr`, `accents`, `tags`, `note`), `audio` (`file`, `mp3Url`, `oggUrl`, `accents`, `tags`, `sourceUrl`, `license`, `author`), `rhymes`, `homophones`, `hyphenation`, `wikipedia`.
  - Part of speech: `partOfSpeech`, `headword`, `forms` (`form`, `tags`), `relations`, `senses`.
  - Sense: `definition`, `parentDefinitions`, `tags`, `topics`, `qualifier`, `examples` (`text`, `type`, `reference`, `translation`), `relations`, `formOf` (`word`, `sense`), `altOf` (`word`, `sense`).
  - Relation item: `word`, `tags`, `sense`. Kinds: `synonyms`, `antonyms`, `hypernyms`, `hyponyms`, `meronyms`, `holonyms`, `troponyms`, `coordinateTerms`, `related`, `derived`.
  - Translation: `word`, `partOfSpeech`, `language`, `languageCode`, `translation`, `sense`, `roman`, `tags`, `note`.
  - Document: `license`, `sourceUrls`.
  - Keep every etymology group, in order. Do not cap strings or arrays.
  - Replace U+2019 and U+2018 with `'` and lower-case the path term. This channel still normalizes so a direct `execute` call is safe.
  - Request entries and translations together. Abort both from `input.signal` and `input.timeoutMs`.

**Validation:**

- Run (red): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the v3 tests fail because the document is missing.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: all tests in that file pass.

### Task 4: Switch the API from settings

**Seam:** `dictionaryApiChannel.Settings`

**Outcome:** The dictionary detail shows the API dropdown and a Base URL field. Dictionary API v2 and `https://api.opendictionary.dev` are selected by default. Choosing Open Dictionary v3 updates the draft. Blurring a valid origin updates `baseUrl`. An invalid origin shows the field error and leaves the saved origin unchanged. There is no Save button.

**Files:**

- Modify: `src/integrations/dictionary/channels/dictionary-api.tsx`
- Create: `tests/integrations/dictionary/__tests__/dictionary-api-settings-app.tsx`
- Test: `tests/integrations/dictionary/dictionary-api-settings.test.tsx`

**Steps:**

- [ ] **Red:** Add a harness that renders `dictionaryApiChannel.Settings` with the default config and writes the latest `onChange` value into `draft:<api>|<baseUrl>`. The test checks that the trigger shows `Dictionary API v2`, the base field shows `https://api.opendictionary.dev`, and the disclosure is visible. Choosing `Open Dictionary v3` expects `draft:v3|https://api.opendictionary.dev`. Blurring `https://api.dictionaryapi.dev/` expects `draft:v3|https://api.dictionaryapi.dev`. Blurring `https://api.dictionaryapi.dev/api/v2/entries/en` shows the base URL error and does not change the draft.
- [ ] **Green:** Render two `FormField`s. The API field uses the app `Select` (`variant="default"`, `size="md"`, testID `settings-dictionary-api-version`) with `Dictionary API v2` and `Open Dictionary v3`. The base field uses `Input` (testID `settings-dictionary-api-base-url`) and commits the normalized origin on blur. The disclosure is the API field hint. `onChange` receives the whole config.

**Motion inventory:**

| Change | Motion | Reduced motion |
|---|---|---|
| API trigger hover | Background wash, `motion.navigationFeedback` (150ms, ease-out) | Instant |
| API trigger press | `motion.pressScale` | No scale |
| API menu opens | Existing select popup: fade and rise 4pt, `motion.popupEnter` | Instant, no rise |
| API menu closes | Existing popup leave | Instant |
| Selected option check | Check icon appears with the existing selected row; no extra motion | Instant |
| Page enter | Existing settings `motion.pageEnter` | Instant |
| Base URL focus | Existing input focus ring. No other motion. | Instant |
| Invalid base URL | Error text appears under the field. No motion. | None |
| Glyph, layout drag, loading, live playback | None. The page is already loaded. | None |

**Validation:**

- Run (red): `mise run test -- tests/integrations/dictionary/dictionary-api-settings.test.tsx`
- Expected: the test fails because the trigger and disclosure are absent.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api-settings.test.tsx`
- Expected: the test passes.

### Task 5: Show the full v3 entry in quick translate

**Seam:** `DictionaryApiEntryView` and `formatDictionaryAnkiNote`

**Outcome:** When the entry has `apiDocument`, the drawer shows the full document and does not use the summary card. v2 and the other channels keep `DictionaryEntryView`. The Anki note stays short and includes the license line.

**Files:**

- Create: `src/features/quick-translate/dictionary-api-entry.tsx`
- Modify: `src/features/quick-translate/dictionary-entry.tsx`
- Modify: `src/features/quick-translate/dictionary-drawer.tsx`
- Modify: `src/features/dictionary/anki-format.ts`
- Modify: `locales/en.yml`
- Modify: `locales/zh-CN.yml`
- Create: `tests/features/quick-translate/__tests__/dictionary-api-entry-app.tsx`
- Test: `tests/features/quick-translate/dictionary-api-entry.test.tsx`
- Test: `tests/integrations/dictionary/dictionary-api.test.ts`

**Steps:**

- [ ] **Red:** Add a harness that renders `DictionaryApiEntryView` with a document that has two etymologies and one of every documented field, plus a second view whose optional sections are empty. The test expects the populated view to show both etymology numbers, both pronunciation spellings, the audio author and license, rhyme, homophone, hyphenation, Wikipedia title, headword, form and its tags, sense tags, topics, qualifier, parent definition, example, quotation reference, every relation kind, and every translation, including roman text. The empty view does not show those section labels. Pressing the audio control calls `onPlayAudio` with the `mp3Url`. Pressing a relation word calls `onLookup`. The same harness renders `DictionaryEntryView` twice. The populated entry shows etymology, every phonetic, a play control for `audioUrl`, that clip's license, every sense and its example, synonyms, antonyms, the entry license, and each source URL. The plain entry has none of those blocks and no play control. Pressing the play control calls `onPlayAudio` with the URL. Pressing a source URL calls `onOpenUrl`. Add a `formatDictionaryAnkiNote` assertion: the note ends with the license name and does not contain a translation from `apiDocument`.
- [ ] **Green:** Match the entry prototype. In the wide preview, use equal panes with 24 pt insets. Respect the actual drawer width in the app. Use a plain background and separate sections with hairlines.
  - Place v2 pronunciations and recording controls in one tinted strip. For each v3 etymology, use one tinted panel with three rows: number and origin, pronunciations and recording credits, then rhymes, homophones, hyphenation and Wikipedia links. Separate nonempty rows with inset rules.
  - Align the part-of-speech badge left and forms right on one line. Wrap forms below on narrow screens. Give each definition the full width. Group its examples in one tinted block with aligned quote icons. Separate a real citation from its quotation with a rule. Never invent a reference or move an example to another sense.
  - Align relation labels in a common column. Wrap chips in the value column. Put translations in a bordered two-column list with row dividers. Keep pronunciation, usage and notes beside each translation. Let long text wrap. Put attribution below the last rule.
  - Add optional `audioUrl`, `audioSourceUrl`, and `audioLicense` on `DictionaryPhonetic`, plus optional `etymology`, `antonyms`, `licenseName`, and `sourceUrls` on `DictionaryEntry`. `DictionaryEntryView` shows each of those only when it has a value: etymology, every phonetic, a play button when `audioUrl` is set, the clip license, every sense and its example, synonyms, antonyms, the entry license, and source URLs. A press on play calls `onPlayAudio`. A press on a source URL calls `onOpenUrl`. The v2 and v3 drawers share one playback path: fetch the URL through `createHttpFetch` and play the bytes with `createDictionaryAudio`.
  - Pronunciations list every `ipa` and `enpr` with accents and tags. The drawer header speaker stays the TTS control.
  - Each audio object is a play button labeled with its accent. The row also shows author and license name. `onPlayAudio` receives the clip. The drawer fetches `mp3Url` through `createHttpFetch` and plays the bytes with `createDictionaryAudio`. A failure uses `dictionary.fullEntry.audioFailed`.
  - Show rhymes, homophones, hyphenation, and Wikipedia titles when their arrays are non-empty.
  - For each part of speech, show `headword`, then every form as label (tags) plus value. Show every sense: qualifier, tags, topics, definition, parent definitions, then each example. A `quotation` shows its reference under the text. Show `formOf` and `altOf` as lookup words.
  - Relation groups use one label per kind and one lookup chip per word. A long group is a `List`, not a slice. The chip press calls the existing drawer drill-down.
  - Translations are one `List` grouped by `language`. Each row shows the translation, `roman` when present, part of speech, sense, tags, and note. Do not limit the language count.
  - The license name and each `sourceUrls` value close the document. Source URLs open with `openUrl`.
  - Section labels: `dictionary.etymology`, `dictionary.api.pronunciation`, `dictionary.api.audio`, `dictionary.api.rhymes`, `dictionary.api.homophones`, `dictionary.api.hyphenation`, `dictionary.api.wikipedia`, `dictionary.forms`, `dictionary.api.quotation`, `dictionary.api.translations`, and one key per relation kind under `dictionary.api.relation.*`. English labels stay the usual dictionary words (`Etymology`, `Rhymes`, `Translations`). Chinese uses `词源`, `发音`, `录音`, `押韵`, `同音词`, `分节`, `维基百科`, `引文`, `译文`, and the usual relation names (`近义词`, `反义词`, `上位词`, `下位词`, `部分词`, `整体词`, `方式词`, `并列词`, `相关词`, `派生词`).
- [ ] In `dictionary-drawer.tsx`, when the visible entry has `apiDocument`, render `DictionaryApiEntryView` instead of `DictionaryEntryView`. Leave the header, back, promote, and close controls unchanged.

**Motion inventory:**

| Change | Motion | Reduced motion |
|---|---|---|
| Document arrives | Existing drawer body. No new entrance. | Instant |
| Audio play and stop | Existing speaker glyph swap, `motion` base 150ms | Instant swap |
| Relation chip and translation row hover or press | Existing `Button` `secondary` `xs` | Instant, no scale |
| Long relation or translation list | `List` scroll. No row entrance. | None |
| Section text | No motion. | None |
| Loading, not found, and error | Existing drawer skeleton, copy, and Retry button. | Existing |

**Validation:**

- Run (red): `mise run test -- tests/features/quick-translate/dictionary-api-entry.test.tsx`
- Expected: the test fails because the full sections are absent.
- Run (green): `mise run test -- tests/features/quick-translate/dictionary-api-entry.test.tsx`
- Expected: the test passes.
- Run (green): `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts`
- Expected: the Anki assertion passes.

## Final Validation

- Run: `mise run lint-ui`
- Expected: oxlint reports no new errors.
- Run: `mise run check`
- Expected: NSH type check passes.
- Run: `mise run test -- tests/integrations/dictionary/dictionary-api.test.ts tests/integrations/dictionary/dictionary-api-settings.test.tsx tests/features/quick-translate/dictionary-api-entry.test.tsx`
- Expected: all three test files pass.
- Visual check of the two prototypes against the running settings detail and quick-translate drawer is still required after implementation. These tests do not verify light and dark layout.

## Failure Behavior

- Non-English term or source language — `DictionaryChannelError("unsupported")`, no request. The drawer shows `dictionary.error.englishOnly`. The lookup chain continues to the next enabled dictionary.
- Unknown word, entries HTTP 404 — `{ kind: "not_found" }`. The body is not parsed. The drawer shows `dictionary.notFound`.
- Entries HTTP 200 and translations HTTP 404 — the entry document is shown and the translations section is absent.
- HTTP 429 — `rate_limit`. The chain continues.
- Timeout, HTTP 500, or a thrown network error on the entries request — `timeout` or `network`. The chain continues.
- Entries HTTP 200 that is not the documented object — `invalid_response`.
- Caller abort — `cancelled`. It is not cached.
- Audio clip fetch or playback failure — the entry stays visible and the drawer shows `dictionary.fullEntry.audioFailed`.
- A later API-version change — the existing cache key includes the config JSON, so the next lookup does not reuse the other version.

## Privacy and Security

- The channel sends the normalized English term only, to the saved origin. It does not send the context sentence, the explanation language, or a credential.
- The term is part of the URL. `createHttpFetch` records that URL in the normal request log. Do not add an info log of the glosses, etymology, translations, or response body. The transport already logs a read body at debug.
- Audio bytes are fetched from the `mp3Url` in the response. Do not log the clip.
- There is no key to store. `credential` stays null.

## Rollout Notes

- Adding the channel from Dictionary settings saves the v2 default and enables it on first save. That is the existing collection policy (`enableOnFirstSave`).
- Old saved data does not contain this channel. No migration is required.
- The prototypes in `docs/drafts/prototypes/` are review artifacts. Do not stage or commit them.
- Ship no release marker for this change.

## Risks and Mitigations

- Users can expect Chinese glosses because the AI dictionary writes them. The settings hint states that these definitions stay in English.
- A v3 word such as `bank` has hundreds of derived terms and `hello` has hundreds of translations. The drawer uses `List` for those groups so the full set scrolls instead of being cut off.
- Open Dictionary is a new static host. Any `rate_limit`, `timeout`, or `network` failure on the entries request already falls through to the next enabled dictionary.
- A 404 body is HTML. The mapper checks the status before it reads or parses the body.
- CC BY-SA 4.0 applies to the entry, and each audio clip has its own license. The document shows both. The Anki note shows the dictionary license line only.

## Open Questions

None.

## Out of Scope

- An API key field, or a base URL that includes a path.
- Translating Wiktionary glosses into the explanation language.
- Copying the full v3 document into the Anki note.
- Changes to channel order, the lookup cache, or the quick-translate drawer header.
