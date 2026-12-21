# Implementation Plan

**Goal:** Add DeepSeek and Doubao Seed TTS 3.0 as text-to-speech channels beside Google Cloud and Azure.

**Inputs:** The request to connect DeepSeek and Doubao TTS, the official DeepSeek TTS guide (`POST /v1/tools/tts`), and the Volcengine Seed TTS 3.0 HTTP streaming reference.

**Assumptions:**

- New channels are appended after Google Cloud and Azure, so a saved priority list does not change.
- Doubao uses only Seed TTS 3.0 HTTP streaming. WebSocket, voice clone, and voice design stay out.
- Doubao always sends `language_code: "auto"` and MP3 at 24 kHz / 64 kbps. Dialect codes are not mapped.
- The saved Doubao voice id defaults to `multi_female_tuanzi_v3_uranus_bigtts`. A valid id is one path segment: `[A-Za-z0-9][A-Za-z0-9_-]{0,127}`.
- DeepSeek voices are only `stella` and `tide`, default `stella`. Supported app languages are `zh`, `en`, `ar`, `id`, `ja`, `ko`, `ms`, `th`, and `vi`.
- DeepSeek audio is WAV. Playback learns WAV. Existing MP3 channels stay MP3. An omitted container means MP3.
- DeepSeek rejects text over 10,000 billing characters (a Han character counts as 2). Doubao rejects text over 10,000 Unicode scalar values.
- Each new request times out after 60 seconds. DeepSeek keeps at most 96 MB. Doubao keeps at most 20 MB.
- There is no base-URL override. Hosts stay `api.deepseek.com` and `voice.cn-beijing.volces.com`.

**Architecture:** Each vendor client is the only network seam. A channel definition validates saved config, prepares text and voice, and calls that client through `createHttpFetch`. Quick Translate and the settings sample play the returned bytes. DeepSeek sets `container: "wav"`. Doubao returns concatenated MP3 chunks from the JSONL stream.

**Tech Stack:** Existing NSH channel definitions, `createHttpFetch`, locale keys, and `nsh/test`.

---

## File Map

- Create: `src/integrations/tts/vendor/read-response-body.ts` — bounded body read and abort race shared by the two new clients.
- Create: `src/integrations/tts/vendor/deepseek-tts.ts` — DeepSeek speech client.
- Create: `src/integrations/tts/vendor/doubao-tts.ts` — Doubao Seed TTS 3.0 client.
- Create: `src/integrations/tts/channels/deepseek.tsx` — DeepSeek channel definition and settings.
- Create: `src/integrations/tts/channels/doubao.tsx` — Doubao channel definition and settings.
- Create: `tests/integrations/tts/vendor/deepseek-tts.test.ts` — DeepSeek client behavior.
- Create: `tests/integrations/tts/vendor/doubao-tts.test.ts` — Doubao client behavior.
- Modify: `src/integrations/tts/types.ts` — channel ids, `invalid_voice`, optional audio container.
- Modify: `src/integrations/tts/index.ts` — export and register both definitions last.
- Modify: `src/features/tts/playback.ts` — WAV file names and playback.
- Modify: `src/framework/integrations/contracts.ts` — `playWav` on the sample host.
- Modify: `src/features/settings/capability-host-services.ts` — wire `playWav`.
- Modify: `src/integrations/tts/channels/sample-preview.tsx` — play WAV samples.
- Modify: `src/features/quick-translate/speech.ts` — play the returned container.
- Modify: `locales/en.yml` and `locales/zh-CN.yml` — channel copy.
- Modify: `tests/integrations/tts/channels/channels.test.ts` — order, prepare, and execute.
- Modify: `tests/features/tts/playback.test.ts` — WAV names still match cleanup.
- Modify: `tests/features/tts/settings.test.ts` — available channel list.

## Seams

- **Seam:** `createDeepSeekTtsClient().synthesize` — request shape, billing limit, status mapping, and that the key never leaves the header.
- **Seam:** `createDoubaoTtsClient().synthesize` — JSONL audio assembly, voice-id checks, and status mapping.
- **Seam:** `ttsPlaybackMedia` and `TTS_PLAYBACK_FILE_NAME` — WAV versus MP3 names and MIME types.
- **Seam:** `deepseekTtsDefinition` and `doubaoTtsDefinition` — config parse, prepare refusals, and execute through the host fetch.

## Out of scope

- OpenAI Realtime or `/v1/audio/speech`.
- Doubao WebSocket, voice clone, voice design, and SSML.
- DeepSeek WebSocket streaming.
- A base-URL setting.
- Changing Google or Azure request behavior.

## Tasks

### Task 1: DeepSeek speech client

**Seam:** `createDeepSeekTtsClient().synthesize`

**Outcome:** A DeepSeek call posts JSON to `/v1/tools/tts` and returns the WAV bytes, or a stable failure, without sending the key in the URL.

**Files:**

- Create: `src/integrations/tts/vendor/read-response-body.ts`
- Create: `src/integrations/tts/vendor/deepseek-tts.ts`
- Test: `tests/integrations/tts/vendor/deepseek-tts.test.ts`

**Steps:**

- [ ] **Red:** Assert the happy-path POST, billing-character refusal, blank text, unknown voice, 401/429/400, and cancellation.
- [ ] **Green:** Implement the client. Han characters count as 2. Other scalar values count as 1. `logLabel` is `POST /v1/tools/tts`.

**Validation:**

- Run (red): `mise run test -- tests/integrations/tts/vendor/deepseek-tts.test.ts`
- Expected: the test file fails because the module does not exist.
- Run (green): `mise run test -- tests/integrations/tts/vendor/deepseek-tts.test.ts`
- Expected: the new tests pass.

### Task 2: Doubao speech client

**Seam:** `createDoubaoTtsClient().synthesize`

**Outcome:** A Doubao call posts Seed TTS 3.0 JSON and concatenates `audio` events into one MP3 buffer.

**Files:**

- Create: `src/integrations/tts/vendor/doubao-tts.ts`
- Test: `tests/integrations/tts/vendor/doubao-tts.test.ts`

**Steps:**

- [ ] **Red:** Assert the URL, body, concatenated audio, illegal voice ids, text length, a missing `final` event, and 401/429.
- [ ] **Green:** Implement the client. Require `TTS_STREAM_FINAL_REASON_CLOSED`. `logLabel` hides the voice id and the text.

**Validation:**

- Run (red): `mise run test -- tests/integrations/tts/vendor/doubao-tts.test.ts`
- Expected: the test file fails because the module does not exist.
- Run (green): `mise run test -- tests/integrations/tts/vendor/doubao-tts.test.ts`
- Expected: the new tests pass.

### Task 3: WAV playback

**Seam:** `ttsPlaybackMedia` and `TTS_PLAYBACK_FILE_NAME`

**Outcome:** A WAV result is named and typed as WAV. MP3 cleanup behavior stays.

**Files:**

- Modify: `src/features/tts/playback.ts`
- Modify: `src/framework/integrations/contracts.ts`
- Modify: `src/features/settings/capability-host-services.ts`
- Modify: `src/integrations/tts/channels/sample-preview.tsx`
- Modify: `src/features/quick-translate/speech.ts`
- Modify: `src/integrations/tts/types.ts`
- Test: `tests/features/tts/playback.test.ts`

**Steps:**

- [ ] **Red:** Expect a generated `.wav` name to match the cleanup pattern, and `ttsPlaybackMedia("wav")` to return `audio/wav`.
- [ ] **Green:** Accept `.wav`, add `playWavBytes`, and play `container: "wav"` from Quick Translate and the sample button.

**Validation:**

- Run (red): `mise run test -- tests/features/tts/playback.test.ts`
- Expected: the new WAV assertions fail.
- Run (green): `mise run test -- tests/features/tts/playback.test.ts`
- Expected: playback tests pass.

### Task 4: Channel definitions

**Seam:** `deepseekTtsDefinition` and `doubaoTtsDefinition`

**Outcome:** Both channels appear after Azure, save a voice plus an API key, and refuse unsupported DeepSeek languages or over-long text before fetch.

**Files:**

- Create: `src/integrations/tts/channels/deepseek.tsx`
- Create: `src/integrations/tts/channels/doubao.tsx`
- Modify: `src/integrations/tts/index.ts`
- Modify: `src/integrations/tts/types.ts`
- Modify: `locales/en.yml`
- Modify: `locales/zh-CN.yml`
- Modify: `tests/integrations/tts/channels/channels.test.ts`
- Modify: `tests/features/tts/settings.test.ts`

**Steps:**

- [ ] **Red:** Expect the definition order to end with `deepseek` then `doubao`, and expect prepare to refuse an unsupported DeepSeek language and an illegal Doubao voice id.
- [ ] **Green:** Add the definitions, copy, and settings forms. Icons: `assets/icons/deepseek.svg` and `assets/icons/mdi--tts.svg`.

**Validation:**

- Run (green): `mise run test -- tests/integrations/tts/channels/channels.test.ts tests/features/tts/settings.test.ts`
- Expected: both files pass.
- Run: `mise run lint-ui` and `mise run check`
- Expected: both succeed.

## Final Validation

- Run: `mise run test -- tests/integrations/tts tests/features/tts`
- Expected: TTS vendor, channel, playback, and settings tests pass.

## Failure Behavior

- Blank text, over-long text, an unknown DeepSeek voice, or an illegal Doubao voice id fails before fetch.
- HTTP 401 and 403 are `auth`. HTTP 429 is `rate_limited`. HTTP 504 and an aborted timer are `timeout`. Other HTTP errors are `rejected`.
- A Doubao stream without `TTS_STREAM_FINAL_REASON_CLOSED`, or with an `error` event, is `malformed` or `rejected` and returns no audio.
- Provider response text is not shown and is not part of the result.

## Privacy and Security

- The API key is sent only as `Authorization` or `X-Api-Key`.
- `logLabel` replaces the URL and suppresses the request body, so spoken text and voice ids stay out of the info log.
- Voice ids cannot contain `/`, `?`, or spaces, so they cannot change the request path.

## Rollout Notes

- Existing saved channel order is unchanged. The new channels appear in the add list.
- A Doubao account must be allowed to use the saved 3.0 voice id.

## Risks and Mitigations

- DeepSeek WAV can be large — the client stops at 96 MB and returns `malformed`.
- Doubao `auto` may pick an unexpected dialect — the user can change the voice id; dialect codes stay out until a catalog exists.
- Playback of WAV depends on the device player — a player error still uses the existing playback failure message.

## Open Questions

None.
