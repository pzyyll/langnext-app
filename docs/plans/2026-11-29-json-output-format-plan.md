# Implementation Plan

**Goal:** Send every text capability request on each provider's current stable API version, and constrain the dictionary lookup with the provider's native JSON Output Format instead of a prompt-only contract.

**Inputs:** Mr. Julian's instruction to move all AI protocols onto the latest provider API versions and adopt native JSON output; the four provider documents researched on 2026-11-29 (see [Provider API Reference](#provider-api-reference)); the existing transport stack (`src/modules/ai/`), the capability host (`src/framework/integrations/`), and the AI dictionary channel (`src/integrations/dictionary/`).

**Assumptions:**

- Google serves `POST /v1/interactions`; every official REST sample still prints `/v1beta/interactions` while the version table marks the Interactions API GA in `v1`. Task 6 starts by proving which path answers with a live request, and the path lives in one constant so the flip is a one-line change.
- `Api-Revision: 2026-05-20` is required or meaningful for the Interactions API. Official samples always send it, but no fetched page explains it; send it as a named constant and drop it only if a live call rejects it.
- Anthropic accepts `output_config` on `anthropic-version: 2026-10-21`, as its own structured-output sample does.
- `output_config` may accompany `stream: true`; the dictionary path is non-streaming, so the streaming combination is not exercised by this plan.
- DeepSeek's Anthropic-compatible endpoint (`https://api.deepseek.com/anthropic`) and user-configured OpenAI-compatible roots may reject `output_config`/`response_format` or the new version header. The client fallback in Task 8 covers rejection; the prompt stays the fallback contract.
- The app has no per-model structured-output flag (`CapabilityFlags` carries only text/image/pdf/video, and the models.dev snapshot carries only `tool_call`/`reasoning`/`temperature`/`attachment`), so the hint is attempted optimistically and remembered per model after a rejection.
- The dictionary schema uses one all-required, non-nullable shape; absence is encoded as an empty string or empty array. The existing parser already reads empty values as absent (`src/integrations/dictionary/types.ts:208`, `src/integrations/dictionary/types.ts:233`).
- Gemini's `generateContent` is documented as legacy but fully supported; this plan still migrates the text path to the Interactions API because that is the current interface. The Models catalog is a different endpoint and stays on `v1beta` here (see Out of Scope).

**Architecture:** A protocol-agnostic `StructuredOutputRequest` travels from a capability channel through `HostTextRequest`, then `TextGenerationRequest`, and each of the four protocol adapters maps it onto that provider's own field. The AI client retries once without the hint when a provider rejects it with `invalid_request`, then remembers the rejection per provider, protocol, base URL, and model so later calls skip the doomed attempt. The dictionary channel supplies one shared `DICTIONARY_ENTRY_SCHEMA`; the tolerant parser stays, because every provider can still violate its own schema on truncation or refusal.

**Tech Stack:** NSH 0.7.0, TypeScript and TSX, the existing AI client and protocol registry, `nsh test`, mise. No new runtime dependency.

---

## Provider API Reference

Researched 2026-11-29 from primary sources only. Field names below are copied verbatim from the documents cited in each row.

| Provider | Current version knob | Structured-output field |
| --- | --- | --- |
| OpenAI Chat Completions | No request version header; `openai-version` is a response header | `response_format: { type: "json_schema", json_schema: { name, description?, schema, strict? } }` |
| OpenAI Responses | Same | `text: { format: { type: "json_schema", name, schema, description?, strict? } }` (no `json_schema` wrapper) |
| Anthropic Messages | `anthropic-version: 2026-10-21` | `output_config: { format: { type: "json_schema", schema } }` |
| Gemini | `v1` (GA) with `Api-Revision`, or `generateContent` on `v1beta` | Interactions: `response_format: { type: "text", mime_type: "application/json", schema }` |

### OpenAI

Chat Completions parameter, verbatim from the reference:

```text
response_format: optional ResponseFormatText or ResponseFormatJSONSchema or ResponseFormatJSONObject
  Setting to { "type": "json_schema", "json_schema": {...} } enables Structured Outputs
  ResponseFormatJSONSchema object { json_schema, type }
    json_schema: object { name, description, schema, strict }
      name: string  (a-z, A-Z, 0-9, underscores and dashes, max length 64)
      schema: optional map[unknown]
      strict: optional boolean or null (default: false)
```

Responses API parameter, verbatim:

```text
text: optional object { format }
  format: ResponseFormatText or ResponseFormatTextJSONSchemaConfig
    ResponseFormatTextJSONSchemaConfig object { name, schema, type, 2 more }
      name, schema (required), type: "json_schema", description?, strict?
```

`strict` requirements, verbatim: every object needs `additionalProperties: false`; every property must appear in `required`; supported types are string, number, boolean, integer, object, array, enum, and `anyOf`; `allOf`, `not`, `dependentRequired`, `dependentSchemas`, `if`/`then`/`else` are unsupported; the root must be an object and not `anyOf`; limits are 5000 properties, 10 nesting levels, 120,000 characters.

Model gate, verbatim: `json_schema` is "only supported with the `gpt-4o-mini`, `gpt-4o-mini-2024-07-18`, and `gpt-4o-2024-08-06` model snapshots and later"; the older `json_object` mode works on "`gpt-3.5-turbo`, `gpt-4-*`, `gpt-4o-*`, and compatible GPT-5 models" and the API errors when the string `JSON` does not appear somewhere in the context.

Truncation: Chat reports `finish_reason: "length"`; Responses reports `status: "incomplete"` with `incomplete_details.reason` of `max_output_tokens` or `content_filter`.

Sources: [Chat Completions create](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [Responses create](https://developers.openai.com/api/reference/resources/responses/methods/create), [Structured outputs guide](https://platform.openai.com/docs/guides/structured-outputs).

### Anthropic

Request field, verbatim from the structured-output sample:

```json
{ "model": "claude-opus-5-5", "max_tokens": 1024, "messages": [...],
  "output_config": { "format": { "type": "json_schema", "schema": { "type": "object", "properties": {...}, "required": [...], "additionalProperties": false } } } }
```

Status: `featureMetadata.status: stable`; the migration page states beta headers are no longer required and `output_format` moved to `output_config.format`.

Version history: `2026-10-21` is the newest, and it removes sampling parameters - "a request that sends `temperature`, `top_p`, or `top_k` returns a 400 error, even at the parameter's default value". Version `2023-06-01` is the one this repository sends today.

Schema limits: `additionalProperties` must be `false` and every key must be listed; at most 24 optional parameters and 16 union-type parameters per request; first use of a schema pays grammar-compilation latency, cached 24 hours; changing `output_config.format` invalidates the prompt cache; an injected system prompt adds input tokens.

Invalid output paths, verbatim: `stop_reason: "max_tokens"` ("the output might be incomplete and not match your schema") and `stop_reason: "refusal"` (HTTP 200, billed, may not match the schema).

Model gate: `supportedModels` lists the 5.x families and 4.5-4.8 generations; older models are absent.

Sources: [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [API versioning](https://platform.claude.com/docs/en/api/versioning), [Migrating to 2026-10-21](https://platform.claude.com/docs/en/api/migration-2026-10-21).

### Gemini

The Interactions API is "Generally Available and the recommended interface for all new projects" as of June 2026, and `generateContent` is "now considered legacy" while remaining "fully supported".

Non-streaming request, verbatim:

```bash
curl -X POST "https://generativelanguage.googleapis.com/v1beta/interactions" \
  -H "x-goog-api-key: $GEMINI_API_KEY" -H 'Content-Type: application/json' \
  -H "Api-Revision: 2026-05-20" \
  -d '{ "model": "gemini-4-hydrogen", "input": "...",
        "response_format": { "type": "text", "mime_type": "application/json", "schema": { ... } } }'
```

Non-streaming response, verbatim:

```json
{ "id": "v1_ChdpQUFvYXI...", "status": "completed",
  "usage": { "total_tokens": 197, "total_input_tokens": 8, "total_output_tokens": 12 },
  "created": "2026-06-09T12:01:25Z",
  "steps": [ { "type": "thought", "signature": "..." },
             { "type": "model_output", "content": [ { "type": "text", "text": "..." } ] } ],
  "object": "interaction", "model": "gemini-4-hydrogen" }
```

Streaming: `POST /interactions?alt=sse` with `"stream": true`; events are `interaction.created`, `step.start`, `step.delta`, `step.stop`, and every `data:` payload repeats the name as `event_type`. Text arrives as `{"index":1,"delta":{"text":"AI ","type":"text"},"event_type":"step.delta"}`. The transport already strips `event:` lines and hands only `data:` JSON to `onEvent` (`src/modules/ai/runtime/http.ts:286`).

Truncation: `status` becomes `"incomplete"` and the output may be truncated or empty.

Data retention: interactions are stored server-side by default (`store=true`, paid tier 55 days, free tier 1 day); `store=false` opts out and is incompatible with background execution.

Version status: `Structured Output` is `Supported` in both `v1` and `v1beta`; "The latest SDKs default to `v1`" from the November 2026 releases.

Unenforced schema keywords: `minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`, `contains`, `minContains`, `maxContains` are stripped and ignored; `minItems` and `maxItems` are enforced.

Sources: [Interactions API](https://ai.google.dev/gemini-api/docs/interactions), [Migrating to the Interactions API](https://ai.google.dev/gemini-api/docs/migrate-to-interactions), [Getting started (REST)](https://ai.google.dev/gemini-api/docs/get-started?lang=rest), [Structured output](https://ai.google.dev/gemini-api/docs/structured-output), [API versions](https://ai.google.dev/gemini-api/docs/api-versions), [generateContent reference](https://ai.google.dev/api/generate-content).

---

## File Map

### Create

- `src/modules/ai/contracts/json-schema.ts` - `JsonSchema` and `StructuredOutputRequest` types shared by capabilities and protocols.
- `src/integrations/dictionary/schema.ts` - `DICTIONARY_ENTRY_SCHEMA` and `DICTIONARY_RESPONSE_FORMAT` (the one schema all four providers receive).
- `src/features/models/host-models.test.ts` - forwarding test for `createTextHostModels`.
- `src/integrations/dictionary/schema.test.ts` - portability invariants of the dictionary schema.

### Modify

- `src/modules/ai/contracts/protocol.ts` - add `structuredOutput?: StructuredOutputRequest` to `TextGenerationRequest`.
- `src/modules/ai/protocols/openai-chat/index.ts` - map the hint onto `response_format`.
- `src/modules/ai/protocols/openai-responses/index.ts` - map the hint onto `text.format`.
- `src/modules/ai/protocols/anthropic/index.ts` - bump `ANTHROPIC_API_VERSION`, stop sending sampling parameters, map the hint onto `output_config`.
- `src/modules/ai/protocols/gemini/index.ts` - replace `generateContent` with the Interactions API end to end (target, headers, body, decode, stream, image, truncation).
- `src/modules/ai/runtime/client.ts` - generalize the reasoning fallback into a hint-dropping retry with a per-model memo.
- `src/framework/integrations/contracts.ts` - `HostTextRequest.structuredOutput`.
- `src/features/models/host-models.ts` - forward `structuredOutput`.
- `src/integrations/dictionary/channels/ai.tsx` - pass `DICTIONARY_RESPONSE_FORMAT`.
- `src/integrations/dictionary/types.ts` - rewrite the prompt for the all-required shape.

### Test

- `src/modules/ai/protocols/protocols.test.ts` - request bodies per adapter, Anthropic version header, Gemini target and decode.
- `src/modules/ai/runtime/client.test.ts` - hint rejection, retry, memo, existing `anthropic-version` assertions.
- `src/features/models/models.test.tsx` - `anthropic-version` assertion at line 360.
- `src/integrations/dictionary/channels/channels.test.ts` - the channel sends the schema.
- `src/features/dictionary/dictionary.test.ts` - prompt assertions.

---

## Seams

1. **Seam: `DICTIONARY_ENTRY_SCHEMA`** (`src/integrations/dictionary/schema.ts`) - the schema is portable: every object closes `additionalProperties`, every property is required, no provider-specific keyword appears.
2. **Seam: each protocol's request body** (`protocols.test.ts` request log) - one provider field per adapter, verbatim from its document.
3. **Seam: `aiClient.generateText` / `streamText`** (`client.test.ts`) - a rejected hint costs one retry, then the memo prevents a second doomed attempt.
4. **Seam: `createTextHostModels().generateText`** (`host-models.test.ts`) - the capability host forwards every request field unchanged.
5. **Seam: `aiDictionaryChannel.execute`** (`channels.test.ts`) - the channel sends the shared schema and still parses entries and `not_found`.

---

## Tasks

### Task 1: Define the structured-output contract and the dictionary schema

**Seam:** `DICTIONARY_ENTRY_SCHEMA` in `src/integrations/dictionary/schema.ts`.

**Outcome:** One schema object satisfies every provider's portability rules, and the shared request type exists for later tasks.

**Files:**

- Create: `src/modules/ai/contracts/json-schema.ts`
- Create: `src/integrations/dictionary/schema.ts`
- Create: `src/integrations/dictionary/schema.test.ts`
- Modify: `src/modules/ai/contracts/protocol.ts`

**Steps:**

- [ ] **Red:** Add `dictionary schema:` tests in `schema.test.ts` asserting: the root `required` array lists exactly `found`, `term`, `phonetics`, `senses`, `forms`, `synonyms`, `contextSenseSummary`, `contextNote`; every object node in the document sets `additionalProperties: false` and lists all of its `properties` keys in `required`; every array node declares `items`; the document contains none of `anyOf`, `allOf`, `oneOf`, `$ref`, `$defs`, `minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`, `contains`, `if`, `then`, `else`; every leaf `type` is one of `string`, `boolean`, `array`.
- [ ] **Green:** Write `DICTIONARY_ENTRY_SCHEMA` as the single all-required shape, `DICTIONARY_RESPONSE_FORMAT` as `{ name: "dictionary_entry", schema: DICTIONARY_ENTRY_SCHEMA, strict: true }`, and the two types in `json-schema.ts`.
- [ ] Add `structuredOutput?: StructuredOutputRequest` to `TextGenerationRequest`.

**Validation:**

- Run (red): `nsh test src/integrations/dictionary/schema.test.ts`
- Expected: failure naming the first violated invariant.
- Run (green): `nsh test src/integrations/dictionary/schema.test.ts`
- Expected: all tests pass.

### Task 2: Chat Completions sends `response_format`

**Seam:** `openAIChatProtocol.generateText` request body.

**Outcome:** A request carrying `structuredOutput` produces the documented `response_format` object.

**Files:**

- Modify: `src/modules/ai/protocols/openai-chat/index.ts`
- Test: `src/modules/ai/protocols/protocols.test.ts`

**Steps:**

- [ ] **Red:** Add `text generation: Chat Completions sends a strict json_schema response_format` asserting `JSON.parse(log[0].body).response_format` equals `{ type: "json_schema", json_schema: { name: "dictionary_entry", schema: {...}, strict: true } }`, and a companion case asserting the key is absent when `structuredOutput` is undefined.
- [ ] **Green:** Extend `chatBody` with the mapping.

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts --filter "response_format"`
- Expected: `response_format` is `undefined`.
- Run (green): `nsh test src/modules/ai/protocols/protocols.test.ts --filter "response_format"`
- Expected: passes.

### Task 3: Responses sends `text.format`

**Seam:** `openAIResponsesProtocol.generateText` request body.

**Outcome:** The same hint produces the Responses shape, without the `json_schema` wrapper.

**Files:**

- Modify: `src/modules/ai/protocols/openai-responses/index.ts`
- Test: `src/modules/ai/protocols/protocols.test.ts`

**Steps:**

- [ ] **Red:** Add `text generation: Responses sends a strict text.format` asserting `body.text` equals `{ format: { type: "json_schema", name, schema, strict: true } }`.
- [ ] **Green:** Extend `responsesBody`.

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts --filter "text.format"`
- Expected: `body.text` is `undefined`.
- Run (green): same command; expected: passes.

### Task 4: Anthropic moves to API version 2026-10-21 and stops sending sampling parameters

**Seam:** `anthropicProtocol` request target and body.

**Outcome:** Every Anthropic request carries the current version header and never sends `temperature`, `top_p`, or `top_k`.

**Files:**

- Modify: `src/modules/ai/protocols/anthropic/index.ts`
- Test: `src/modules/ai/protocols/protocols.test.ts`, `src/modules/ai/runtime/client.test.ts`, `src/features/models/models.test.tsx`

**Steps:**

- [ ] **Red:** Change the seven literal `"2023-06-01"` assertions to `"2026-10-21"` (protocols.test.ts:156 and :506, client.test.ts:351, :717, :731, :794, models.test.tsx:360) and add `text generation: Anthropic drops sampling parameters` passing `temperature: 0.3` and asserting the body has no `temperature` key.
- [ ] **Green:** Set `ANTHROPIC_API_VERSION = "2026-10-21"` and delete the `temperature` branch from `anthropicBody`.
- [ ] Leave `TextGenerationRequest.temperature` in place: Chat Completions, Responses, and the Gemini `generation_config` still use it, and quick translate sets it (`src/features/quick-translate/translate.ts:478`).

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts`
- Expected: `text generation: Messages sends system, user, and default max_tokens 1024` fails on the version header, and the new sampling test fails on a stray `temperature` key.
- Run (green): `nsh test src/modules/ai/protocols/protocols.test.ts` then `nsh test src/modules/ai/runtime/client.test.ts` then `nsh test src/features/models/models.test.tsx`
- Expected: all pass.

### Task 5: Anthropic sends `output_config.format`

**Seam:** `anthropicProtocol.generateText` request body.

**Outcome:** The hint produces Anthropic's documented field, with no `name` and no `strict`.

**Files:**

- Modify: `src/modules/ai/protocols/anthropic/index.ts`
- Test: `src/modules/ai/protocols/protocols.test.ts`

**Steps:**

- [ ] **Red:** Add `text generation: Anthropic sends output_config.format` asserting `body.output_config` equals `{ format: { type: "json_schema", schema } }`.
- [ ] **Green:** Extend `anthropicBody`.

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts --filter "output_config"`
- Expected: `output_config` is `undefined`.
- Run (green): same command; expected: passes.

### Task 6: Gemini moves to the Interactions API

**Seam:** `geminiProtocol.resolveTarget`, `generateText`, `generateTextFromImage`.

**Outcome:** Gemini text and image requests post to the Interactions endpoint with the documented headers and body, decode `model_output` steps, honour `store:false`, and reject `incomplete` answers.

**Files:**

- Modify: `src/modules/ai/protocols/gemini/index.ts`
- Test: `src/modules/ai/protocols/protocols.test.ts`

**Steps:**

- [ ] **Red:** Replace the `v1beta` expectations at protocols.test.ts:221-231 and the Gemini loop at protocols.test.ts:368-380 with `gemini interactions: resolveTarget posts to the interactions endpoint`, asserting the URL ends with `/v1/interactions` (no `?key=`) for all three root forms, and both headers `x-goog-api-key: AIza-dummy` and `Api-Revision: 2026-05-20`.
- [ ] **Green:** Add the constants `GEMINI_API_VERSION = "v1"` and `GEMINI_API_REVISION = "2026-05-20"`, move the key from the query string to the header, and point model operations at `${geminiRoot(baseUrl)}/${GEMINI_API_VERSION}/interactions`.
- [ ] **Red:** Add `gemini interactions: generateText decodes the model_output step`, feeding the documented response with a `thought` step first and asserting the text, plus `gemini interactions: an incomplete answer is rejected`, feeding `status: "incomplete"` and expecting `invalid_response`.
- [ ] **Green:** Build the body as `{ model, input, system_instruction?, generation_config?, response_format?, store: false }` and decode the last `model_output` step's `content` entries whose `type` is `text`.
- [ ] **Red:** Add `gemini interactions: an image request carries the image input part` asserting the body input array holds `{ type: "image", mime_type, data }` followed by the text part.
- [ ] **Green:** Implement `generateTextFromImage` on the same body builder.
- [ ] Update the three existing Gemini tests that assert the legacy wire format: `text generation: Gemini sends systemInstruction and contents and excludes thought/tool blocks` (protocols.test.ts:517), `protocol image input: Gemini sends inlineData parts` (protocols.test.ts:966), and the pagination test at protocols.test.ts:161 if the catalog target changes.
- [ ] Verify the route with a live request before merging: `curl -X POST "https://generativelanguage.googleapis.com/v1/interactions" -H "x-goog-api-key: $GEMINI_API_KEY" -H "Api-Revision: 2026-05-20" -H "Content-Type: application/json" -d '{"model":"<a model in the catalog>","input":"ping"}'`. If `v1` returns 404, set `GEMINI_API_VERSION = "v1beta"` and record why in the commit message.

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts`
- Expected: the new Interaction tests fail against the legacy `:generateContent` request.
- Run (green): `nsh test src/modules/ai/protocols/protocols.test.ts`
- Expected: passes.

### Task 7: Gemini streams Interactions events

**Seam:** `geminiProtocol.streamText`.

**Outcome:** Quick translate keeps streaming from Gemini using the new event payloads.

**Files:**

- Modify: `src/modules/ai/protocols/gemini/index.ts`
- Test: `src/modules/ai/protocols/protocols.test.ts`

**Steps:**

- [ ] **Red:** Replace `text streaming: Gemini streams candidate parts from the SSE endpoint with thinking off` (protocols.test.ts:703) with `gemini interactions: streamText forwards text deltas`, feeding `event_type: "step.delta"` payloads that carry `delta.type === "text"`, expecting the accumulated text, and a case asserting a `thought` delta contributes nothing.
- [ ] **Green:** Post to `${...}/interactions?alt=sse` with `stream: true`, and accumulate only `delta.type === "text"`.

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts`
- Expected: no text received from the new event payloads.
- Run (green): same command; expected: passes.

### Task 8: The client drops and remembers a rejected structured-output hint

**Seam:** `aiClient.generateText` over a stub HTTP boundary.

**Outcome:** A provider that rejects the hint still answers, and later calls for the same provider, protocol, base URL, and model skip the hint instead of paying a second round trip.

**Files:**

- Modify: `src/modules/ai/runtime/client.ts`
- Test: `src/modules/ai/runtime/client.test.ts`

**Steps:**

- [ ] **Red:** Add `text generation: a rejected structured-output hint is retried without it` (first response 400, second 200; expect two requests, the second without `response_format`), and `text generation: a remembered rejection skips the hint` (three calls, expect one request on the third).
- [ ] **Green:** Replace `runWithReasoningFallback` with `runWithOptionalHints`, which builds the list of present hints in a fixed order (`structuredOutput`, then `disableReasoning`), retries on `invalid_request` while nothing was delivered, and records a structured-output rejection in a module-level `Set` keyed by `providerTypeId:protocolId:baseUrl:modelId`.
- [ ] Keep the two existing reasoning-retry tests passing unchanged.

**Validation:**

- Run (red): `nsh test src/modules/ai/runtime/client.test.ts --filter "structured-output hint"`
- Expected: one request, error surfaced.
- Run (green): `nsh test src/modules/ai/runtime/client.test.ts --filter "hint"`
- Expected: passes, including the two reasoning-retry tests.

### Task 9: The capability host forwards the hint

**Seam:** `createTextHostModels().generateText`.

**Outcome:** A capability can reach the protocols with the new field.

**Files:**

- Modify: `src/framework/integrations/contracts.ts`
- Modify: `src/features/models/host-models.ts`
- Create: `src/features/models/host-models.test.ts`

**Steps:**

- [ ] **Red:** Add `host models: generateText forwards the structured output request` capturing the request passed to the injected generator and asserting it equals the input request, including `structuredOutput`.
- [ ] **Green:** Add `structuredOutput?: StructuredOutputRequest` to `HostTextRequest` (type-only import from `../../modules/ai/contracts/json-schema`, matching the precedent in `src/framework/integrations/registry.ts:4`) and forward it in `host-models.ts`.

**Validation:**

- Run (red): `nsh test src/features/models/host-models.test.ts`
- Expected: `structuredOutput` is dropped.
- Run (green): same command; expected: passes.

### Task 10: The dictionary channel sends the schema and the prompt matches it

**Seam:** `aiDictionaryChannel.execute` and `buildDictionaryPrompt`.

**Outcome:** The dictionary request carries `DICTIONARY_RESPONSE_FORMAT`, the prompt states the all-required rule instead of repeating a JSON skeleton, and every existing parser case still passes.

**Files:**

- Modify: `src/integrations/dictionary/channels/ai.tsx`
- Modify: `src/integrations/dictionary/types.ts`
- Test: `src/integrations/dictionary/channels/channels.test.ts`, `src/features/dictionary/dictionary.test.ts`

**Steps:**

- [ ] **Red:** Extend the recorded call type in `channels.test.ts:113` with `structuredOutput` and assert `calls[0].structuredOutput` deep-equals `DICTIONARY_RESPONSE_FORMAT`.
- [ ] **Green:** Pass `structuredOutput: DICTIONARY_RESPONSE_FORMAT` in the `generateText` request at `src/integrations/dictionary/channels/ai.tsx:172`.
- [ ] **Red:** Update the prompt test at `dictionary.test.ts:106-128` to assert the system message names every response key once, states that every key must be present, and contains no code fence.
- [ ] **Green:** Rewrite `buildDictionaryPrompt`: keep the role, the JSON-only rule (the word "JSON" also satisfies OpenAI's `json_object` requirement if a dialect downgrade is added later), the language rules, the untrusted-data rule, and the `found:false` rule; replace the literal object skeleton with a flat key list plus "always include every key; use an empty string or an empty array when a value is unknown"; mention `contextSenseSummary` and `contextNote` only when a context sentence exists.
- [ ] Keep `parseDictionaryResponse` unchanged; confirm the `not_found` branch still accepts a partial object (`src/integrations/dictionary/types.ts:306`).

**Validation:**

- Run (red): `nsh test src/integrations/dictionary/channels/channels.test.ts --filter "structured prompt"`
- Expected: `structuredOutput` is `undefined`.
- Run (green): `nsh test src/integrations/dictionary/channels/channels.test.ts` and `nsh test src/features/dictionary/dictionary.test.ts`
- Expected: both pass.

### Task 11: Reject truncated text on the remaining generateText paths

**Seam:** each protocol's `generateText`.

**Outcome:** A truncated answer becomes `invalid_response` instead of a silently unparsable JSON string.

**Files:**

- Modify: `src/modules/ai/protocols/openai-chat/index.ts`, `src/modules/ai/protocols/openai-responses/index.ts`, `src/modules/ai/protocols/anthropic/index.ts`
- Test: `src/modules/ai/protocols/protocols.test.ts`

**Steps:**

- [ ] **Red:** Add `text generation: a truncated answer is rejected for every protocol` feeding a truncated response (`finish_reason: "length"`, `status: "incomplete"`, `stop_reason: "max_tokens"`) and expecting `invalid_response`; the existing truncation test at protocols.test.ts:1058-1099 only covers `generateTextFromImage`.
- [ ] **Green:** Call `requireCompleteOutput` in each `generateText`, mirroring the image path (chat:177, responses:162, anthropic:215).

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts --filter "truncated answer"`
- Expected: text returned instead of an error.
- Run (green): same command; expected: passes.

---

## Out of Scope

- **Gemini Models catalog** - `catalogTarget` keeps `v1beta` and the `key` query parameter. Listing semantics differ between versions and could hide preview models; the text path is what carries user data and JSON output.
- **Per-dialect downgrade ladders** - one generic drop is shipped instead of `json_schema` then `json_object` then prompt-only. Tracked in Open Questions with DeepSeek as the motivating case.
- **Anthropic temperature UI** - the adapter stops sending the parameter; the preset control stays as it is.
- **Gemini `thinkingLevel`** - the adapter keeps `thinkingBudget: 0`; the existing 400 fallback drops it (`runWithOptionalHints`), so Gemini 3+ keeps working without a new field.

## Final Validation

- Run: `mise run format`
- Expected: no source diff beyond formatting.
- Run: `mise run verify`
- Expected: format check, oxlint, Clippy, type checks, Rust and headless tests, and the release build all pass.

## Failure Behavior

- Provider rejects the hint with 400 - the client retries once without it; the dictionary falls back to prompt-only parsing and still answers.
- Provider rejects the hint again after both attempts - the error surfaces as `DictionaryChannelError("unsupported")` and the dictionary chain moves to the next channel (`src/features/dictionary/lookup.ts:193`).
- Provider ignores the hint and returns prose - the tolerant parser still extracts the object or reports `invalid_response`.
- Provider truncates a structured answer - the adapter throws `invalid_response`, which the channel maps to a failure instead of a half-parsed entry.
- Gemini `v1/interactions` returns 404 - the constant flips to `v1beta`, no other code changes.
- Cancellation still wins: every new check runs after the existing `signal.aborted` guards, so a user-facing cancel maps to `cancelled`.

## Privacy and Security

- Gemini interactions set `store: false`; the default `store: true` would retain user text server-side for 55 days on the paid tier.
- No new logging: request and response bodies stay on `debug` lines behind the existing transport (`privatePayloads`), and the API key moves from the query string into a header, which the existing sanitizer already masks.
- The schema contains no user data; only the term, the context sentence, and the explanation language leave the device.

## Rollout Notes

- No stored-data migration: model records, presets, and credentials keep their shapes.
- Commit after each task with a Conventional Commit message; a task that changes the Anthropic version or the Gemini endpoint is `feat(ai)` and not a breaking release marker.
- Users on Anthropic models lose the temperature setting silently; that is Anthropic's removal, not a regression to hide in the UI.

## Risks and Mitigations

- **Gemini route unverified** - every official REST sample prints `/v1beta/interactions` while the version table says `v1` is GA; Task 6 proves the path with a live call before merge.
- **Third-party Anthropic-compatible endpoints** - DeepSeek's shim may reject the new version header or `output_config`; the fallback plus prompt-only path keeps it working, and the failure stays visible in logs.
- **Extra round trip on unsupported models** - the memo makes the cost pay once per model per session.
- **Anthropic default `max_tokens` of 1024** - a rich entry can truncate; the new truncation checks turn that into a visible failure instead of a bad parse.
- **OpenAI strict mode rejects the model** - only `gpt-4o-mini`/`gpt-4o-2024-08-06` and later accept `json_schema`; the fallback covers older models.
- **Gemini schema rejection** - overly complex schemas return `400 INVALID_ARGUMENT`; the dictionary schema is shallow and closed, and Task 1 pins that shape.

## Open Questions

- Should quick translate presets hide the temperature field when the bound model uses the Anthropic protocol? The plan drops the parameter at the adapter; the UI still offers a control that no longer does anything for those models.
- Is the Gemini Interactions migration in scope for this change, or would Mr. Julian rather land Tasks 1-5 and 8-11 first and treat Task 6-7 as a follow-up? The two are independent seams.
- Should a later plan add a downgrade ladder (`json_schema` to `json_object` to prompt-only, and Gemini schema to mime-only) instead of the single drop? DeepSeek is the concrete case: it supports `json_object` but may reject `json_schema`.