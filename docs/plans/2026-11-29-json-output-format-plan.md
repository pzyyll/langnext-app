# Implementation Plan

**Goal:** Use each provider's native JSON Schema output for AI dictionary lookups. Use the dictionary's prompt-based parser only when the selected endpoint or model does not support that format. Update provider API versions in a separate phase.

**Inputs:** Mr. Julian's requirements for native schema output, prompt fallback on unsupported routes, and current provider API versions; the [provider references](#provider-api-reference); the existing AI client, capability host, and dictionary channel.

**Assumptions:**

- Phase A uses the current endpoints and version headers. Phase B moves first-party endpoints to current stable APIs without changing the dictionary contract. An API migration is not a prerequisite for Phase A.
- Support depends on the endpoint, protocol, and model. An OpenAI-compatible protocol does not imply OpenAI feature support. The app does not have a reliable structured-output capability flag for all models.
- The dictionary uses one closed schema. All fields are required. Use empty strings or empty arrays for absent data. JSON syntax alone, including provider JSON mode, does not satisfy this schema contract.

**Architecture:** The dictionary channel passes a schema through the capability host to the buffered AI client. The protocol adapter sends the provider's native format and checks the response status before it returns text. The dictionary validates the whole native response against the same schema. Only a classified unsupported-format error lets the channel issue a prompt-only request and use the tolerant parser.

**Tech Stack:** NSH 0.7.0, TypeScript, `nsh test`, mise, and Ajv as a development-only validator generator. The app does not load Ajv at runtime.

---

## Provider API Reference

The following request fields and version details come from the provider references checked on 2026-11-29.

| Endpoint | Phase A: native schema field | Phase B |
| --- | --- | --- |
| OpenAI Chat Completions | `response_format: { type: "json_schema", json_schema: { name, schema, strict: true } }` | No request version header. |
| OpenAI Responses | `text: { format: { type: "json_schema", name, schema, strict: true } }` | No request version header. |
| Anthropic Messages | `output_config: { format: { type: "json_schema", schema } }` on `2023-06-01` | Use `2026-10-21` on the official endpoint; omit sampling parameters there. |
| Gemini `generateContent` | `generationConfig.responseFormat: { text: { mimeType: "APPLICATION_JSON", schema } }` on the existing `v1beta` route | Move the official route to Interactions after the REST check. The format becomes `response_format: { type: "text", mime_type: "application/json", schema }`. |
| DeepSeek Chat Completions and Anthropic-compatible Messages | No documented native response-schema support. Use the prompt fallback on the known official routes. | Keep DeepSeek's own protocol rules. |

### OpenAI

Use `strict: true`. The root must be an object. Set `additionalProperties: false` on every object and list every property in `required`. Check model support before the live test. The older `json_object` setting is not a substitute for `json_schema`.

Completion checks: Chat exposes `message.refusal` and reports `finish_reason: "length"` or `"content_filter"`. Responses exposes content items with `type: "refusal"` and reports `status: "incomplete"` for token or filter limits. Check these fields before returning text.

Sources: [Chat Completions create](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [Responses create](https://developers.openai.com/api/reference/resources/responses/methods/create), [Structured outputs guide](https://platform.openai.com/docs/guides/structured-outputs).

### Anthropic

Use `output_config.format` without a beta header. The older `output_format` field is deprecated.

The official Python SDK v0.86.0 sends [`anthropic-version: 2023-06-01`](https://github.com/anthropics/anthropic-sdk-python/blob/v0.86.0/src/anthropic/_client.py) and exposes [`output_config.format`](https://github.com/anthropics/anthropic-sdk-python/blob/v0.86.0/src/anthropic/types/output_config_param.py). Test Phase A on that header. The newer `2026-10-21` version removes `temperature`, `top_p`, and `top_k`; handle this in Phase B.

Close all objects with `additionalProperties: false`. The first request with a new schema can take longer because the server compiles it. A response with `stop_reason: "max_tokens"` or `"refusal"` can return HTTP 200 without meeting the schema.

Sources: [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [API versioning](https://platform.claude.com/docs/en/api/versioning), [Migrating to 2026-10-21](https://platform.claude.com/docs/en/api/migration-2026-10-21).

### Gemini

The existing `generateContent` route accepts JSON Schema without an endpoint migration. The [structured-output guide](https://ai.google.dev/gemini-api/docs/generate-content/structured-output.md) names `responseFormat.text.schema` for REST. The [REST reference](https://aistudio.google.com/api-reference/generate-content/generate-content.md) lists the enum value `APPLICATION_JSON` for `responseFormat.text.mimeType`. Use these fields, not MIME-only output or the older OpenAPI `responseSchema` dialect. Check the raw REST request with a supported model.

The [version table](https://ai.google.dev/gemini-api/docs/api-versions.md) lists Interactions in `v1`, but the [create reference](https://aistudio.google.com/api-reference/interactions-api/create-interaction.md) and [REST examples](https://ai.google.dev/gemini-api/docs/get-started.md?lang=rest) still show `v1beta` and the examples send `Api-Revision: 2026-05-20`. Check the actual route and revision before changing the adapter. Interactions returns answer text in `model_output` steps. The [streaming reference](https://ai.google.dev/gemini-api/docs/interactions/streaming.md) shows text deltas, terminal status, and error events. Set `store: false` for stateless requests.

### DeepSeek and compatible gateways

DeepSeek [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion) documents `text` and `json_object`, not `json_schema`. Its [Anthropic-compatible API](https://api-docs.deepseek.com/guides/anthropic_api) ignores `anthropic-version` and supports only `effort` in `output_config`. Do not send either schema field on these known routes. Do not apply this rule to custom roots. A custom gateway can ignore a field and return HTTP 200; neither a 200 nor a shape match proves that the gateway applied a server-side constraint.

---

## File Map

| Files | Responsibility |
| --- | --- |
| `src/modules/ai/contracts/json-schema.ts` (new), `src/modules/ai/contracts/protocol.ts` | Define the shared schema request and the buffered text request. |
| `src/integrations/dictionary/schema.ts` (new), `src/integrations/dictionary/schema.test.ts` (new) | Define the dictionary schema and test its portable shape. |
| `src/modules/ai/protocols/{openai-chat,openai-responses,anthropic,gemini}/index.ts`, `src/modules/ai/protocols/protocols.test.ts` | Map the provider request fields. Reject incomplete or refused native responses. |
| `src/modules/ai/contracts/{errors,protocol,provider}.ts`, `src/modules/ai/runtime/{http,client}.ts`, `src/modules/ai/providers/deepseek/definition.ts`, `src/modules/ai/runtime/client.test.ts`, `locales/{en,zh-CN}.yml` | Classify explicit format and reasoning rejections; identify the known unsupported routes. |
| `src/framework/integrations/contracts.ts`, `src/features/models/host-models.ts`, `src/features/models/host-models.test.ts` (new), `src/features/dictionary/lookup.ts` | Carry the schema through the buffered host call and its injected generator. |
| `src/integrations/dictionary/types.ts`, `src/integrations/dictionary/channels/ai.tsx`, `src/integrations/dictionary/channels/channels.test.ts`, `src/features/dictionary/dictionary.test.ts` | Use separate native and fallback prompts and parsers. Test both paths through the dictionary. |
| `package.json`, `pnpm-lock.yaml`, `.mise/scripts/generate-dictionary-validator.mjs` (new), `.mise/tasks/verify`, `src/integrations/dictionary/schema-validator.js`, `src/integrations/dictionary/schema-validator.d.ts` (new) | Generate and check the runtime validator from the request schema. |
| `src/features/models/models.test.tsx`, `src/modules/ai/{protocols/protocols,runtime/client}.test.ts` | Test the first-party API migrations and retained gateway behavior. |

## Seams

1. Dictionary schema export and native parser: portable shape, strict validation, and dictionary business rules.
2. Each adapter's buffered `generateText` at the HTTP boundary: exact request fields and completion checks.
3. `aiClient.generateText` at the HTTP boundary: classified errors, limited reasoning retry, and no schema downgrade inside the client.
4. `createTextHostModels().generateText`: schema and options reach the injected client call.
5. `aiDictionaryChannel.execute` and `lookupWord`: native result, prompt fallback, and next-channel behavior.
6. `resolveTarget`, model listing, image generation, and `streamText`: Phase B regression tests for the endpoint migration.

## Tasks

Use the TDD skill. Run each focused test before the change and again after it. For each listed case, add the test and its implementation before moving to the next case.

## Phase A: Native dictionary output on existing APIs

### Task 1: Define the structured-output contract and the dictionary schema

**Seam:** `DICTIONARY_ENTRY_SCHEMA` in `src/integrations/dictionary/schema.ts`.

**Outcome:** The shared request type and the portable dictionary schema are available to all buffered adapters.

**Files:**

- Create: `src/modules/ai/contracts/json-schema.ts`
- Create: `src/integrations/dictionary/schema.ts`
- Create: `src/integrations/dictionary/schema.test.ts`
- Modify: `src/modules/ai/contracts/protocol.ts`, `src/modules/ai/runtime/client.ts`

**Steps:**

- [ ] **Red:** Assert that the root has exactly these required fields: `found` (boolean), `term` (string), `phonetics`, `senses`, `forms`, `synonyms` (arrays), `contextSenseSummary` and `contextNote` (strings). Assert the nested shape: `phonetics[]` has string `label` and `ipa`; `senses[]` has string `partOfSpeech`, `example`, and `exampleTranslation`, plus string array `glosses`; `forms[]` has string `label` and `value`; `synonyms[]` contains strings. Check that every object is closed and requires all its properties.
- [ ] **Green:** Export `DICTIONARY_ENTRY_SCHEMA` and `DICTIONARY_RESPONSE_FORMAT` (`name: "dictionary_entry"` and the schema). Close all objects with `additionalProperties: false`, require all properties, and declare `items` for every array. Use only object, array, string, and boolean types. Do not duplicate the dictionary schema in a provider adapter.
- [ ] Define `JsonSchema` as a read-only JSON object and `StructuredOutputRequest` with `name: string` and `schema: JsonSchema`. Add `BufferedTextGenerationRequest extends TextGenerationRequest` with an optional `structuredOutput`. Use the buffered type in `ProtocolDefinition.generateText` and `AiClient.generateText`. Streaming and image request types do not change. Adapters that expose a `strict` switch must set it to `true` when a schema is present.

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
- [ ] **Green:** Add the mapping to the buffered request. Do not add the field on ordinary text, stream, or image requests.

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

- [ ] **Red:** Add `text generation: Responses sends a strict text.format` asserting `body.text` equals `{ format: { type: "json_schema", name, schema, strict: true } }`. Assert it is absent on an ordinary request.
- [ ] **Green:** Add the mapping to the buffered request only.

**Validation:**

- Run (red): `nsh test src/modules/ai/protocols/protocols.test.ts --filter "text.format"`
- Expected: `body.text` is `undefined`.
- Run (green): same command; expected: passes.

### Task 4: Anthropic sends `output_config.format` on the existing API

**Seam:** `anthropicProtocol.generateText` at the HTTP boundary.

**Files:** `src/modules/ai/protocols/anthropic/index.ts`, `src/modules/ai/protocols/protocols.test.ts`.

- [ ] **Red:** Add `Anthropic native schema` tests. Assert `body.output_config` equals `{ format: { type: "json_schema", schema } }` when requested and is absent on an ordinary call. Assert that the version remains `2023-06-01`.
- [ ] **Green:** Send `output_config.format` on buffered requests with a schema. Do not send `name`, `strict`, or a beta header. Do not change sampling in this task.

**Validation:** Run `nsh test src/modules/ai/protocols/protocols.test.ts --filter "Anthropic native schema"` before and after the change. Expect the missing field to fail first, then all selected tests to pass.

### Task 5: Gemini `generateContent` sends `generationConfig.responseFormat`

**Seam:** `geminiProtocol.generateText` at the HTTP boundary.

**Files:** `src/modules/ai/protocols/gemini/index.ts`, `src/modules/ai/protocols/protocols.test.ts`.

- [ ] **Red:** Add `Gemini native schema` tests. Assert the existing `:generateContent` URL and `generationConfig.responseFormat.text` equal `{ mimeType: "APPLICATION_JSON", schema }` when requested. Assert the new field is absent on an ordinary call.
- [ ] **Green:** Add the format to the existing generation config without replacing other options. Do not change the catalog, image path, SSE endpoint, or authentication in this task.

**Validation:** Run `nsh test src/modules/ai/protocols/protocols.test.ts --filter "Gemini native schema"` before and after the change. Expect the missing field to fail first, then all selected tests to pass.

### Task 6: Reject unusable native responses before parsing

**Seam:** Each adapter's buffered `generateText`.

**Files:** `src/modules/ai/protocols/{openai-chat,openai-responses,anthropic,gemini}/index.ts`, `src/modules/ai/protocols/protocols.test.ts`.

- [ ] **Red:** Add `native response status` test cases for the failure markers below. Include valid-looking JSON text in refusal and truncation fixtures. Expect `invalid_response`, not a result. Add a normal completed response for each adapter.
- [ ] **Green:** For requests with a schema, check provider completion before extracting the text. Reuse `requireCompleteOutput` for truncation and the existing localized error copy. Keep ordinary text behavior unchanged.

| Adapter | Check before returning native response text |
| --- | --- |
| Chat Completions | Require `finish_reason: "stop"` and answer text. Reject a nonempty `message.refusal` even when the finish reason is `stop`. |
| Responses | Require `status: "completed"` and answer text. Reject any refusal item in an output message. |
| Anthropic | Require `stop_reason: "end_turn"` and answer text. Reject `max_tokens`, `refusal`, and unexpected nonterminal output. |
| Gemini | Require a candidate with `finishReason: "STOP"` and answer text. Reject any blocked prompt, `MAX_TOKENS`, or safety stop. |

**Validation:** Run `nsh test src/modules/ai/protocols/protocols.test.ts --filter "native response status"`. The failed responses return text or lack a status check before the change. All selected tests pass after the change.

### Task 7: Classify unsupported format errors without dropping the schema

**Seam:** `aiClient.generateText` at the HTTP boundary.

**Files:** `src/modules/ai/contracts/{errors,protocol,provider}.ts`, `src/modules/ai/runtime/{http,client}.ts`, the four protocol adapters, `src/modules/ai/providers/deepseek/definition.ts`, `src/modules/ai/runtime/client.test.ts`, `locales/{en,zh-CN}.yml`.

- [ ] **Red:** Add `native text rejection` tests for an explicit format rejection, an explicit reasoning rejection, an invalid schema, an unrelated or unclassified 400, and a 404. Also cover auth, rate limits, cancellation, and a known unsupported DeepSeek route versus a custom root. Assert request count and format on each request.
- [ ] **Green:** Keep `ProviderProtocolError.kind` and status. Add a typed invalid-request reason: `structured_output_unsupported` or `reasoning_unsupported`. Allow buffered `postJson` calls to pass a provider-specific classifier through `JsonHttpOptions`. Reuse the existing bounded error-body read in `runtime/http.ts`; retain the client-level classifier for existing callers and the default status mapping. Do not attach raw provider details to the returned error.
- [ ] Classify only a verified provider error code or diagnostic that explicitly says the endpoint or model does not support the requested format or reasoning option. Pin each recognized case with a sanitized fixture. A bad schema, generic 400, 404, or unknown response is not evidence of missing support.
- [ ] Add an optional provider policy that takes the resolved protocol ID and target URL. For DeepSeek, match only its documented first-party Chat Completions and Anthropic-compatible Messages routes, not every custom base URL with the DeepSeek preset. Return `structured_output_unsupported` for a schema request on those routes before sending it. Use a localized message for this preflight error, with no HTTP status. Leave unverified routes eligible for a native attempt.
- [ ] If a request with a schema gets `reasoning_unsupported` while `disableReasoning` is set, retry once without that hint, preserving the full schema. Otherwise surface the error. Check cancellation before a retry. Keep the current reasoning fallback unchanged for ordinary text and streaming. Defer a learned capability cache; a known unsupported route already avoids an extra call.

**Validation:** Run `nsh test src/modules/ai/runtime/client.test.ts` before and after the change. Expect the new classification and request-count cases to fail first. After the change, they and the existing reasoning tests pass.

### Task 8: Forward the schema through the capability host

**Seam:** `createTextHostModels().generateText`.

**Files:** `src/framework/integrations/contracts.ts`, `src/features/models/host-models.ts`, `src/features/models/host-models.test.ts` (new), `src/features/dictionary/lookup.ts`.

- [ ] **Red:** Add `host models: buffered schema forwarding`. Inject a generator and assert it receives the schema, model ID, messages, reasoning hint, signal, and timeout.
- [ ] **Green:** Add `structuredOutput?: StructuredOutputRequest` to `HostTextRequest`. Forward it in `host-models.ts` and use `BufferedTextGenerationRequest` for the injected generator types in the host and dictionary lookup. Keep the return type `Promise<string>`.

**Validation:** Run `nsh test src/features/models/host-models.test.ts` before and after the change. The schema is missing before the change; the request and options match after the change.

### Task 9: Validate the whole dictionary response against the request schema

**Seam:** The native dictionary parser.

**Files:** `src/integrations/dictionary/types.ts`, `src/features/dictionary/dictionary.test.ts`, `package.json`, `pnpm-lock.yaml`, `.mise/scripts/generate-dictionary-validator.mjs` (new), `.mise/tasks/verify`, `src/integrations/dictionary/schema-validator.js`, `src/integrations/dictionary/schema-validator.d.ts` (new).

- [ ] **Red:** Add `native dictionary parser` tests for a complete entry, a complete `found:false` result, and an entry without context. Reject a fence or prose around otherwise valid JSON, a missing root or nested property, a wrong type, and an extra root or nested property. Reject `found:true` with no usable sense, a blank `term`, nonempty entry fields on `found:false`, and populated context fields without a context sentence.
- [ ] **Green:** Generate a standalone ESM validator from `DICTIONARY_ENTRY_SCHEMA` using [Ajv standalone](https://ajv.js.org/standalone.html). Add Ajv 8.20.0, the [verified stable release](https://registry.npmjs.org/ajv/latest), as a dev dependency with `pnpm add -D ajv@8.20.0`. Use `code: { source: true, esm: true }` and commit the generated `schema-validator.js` with a declaration exposing `(value: unknown) => boolean`. Do not coerce values, insert defaults, or remove properties. The generated module for this schema must have no bare imports, `require`, or dynamic code compilation. NSH does not load bare npm packages and its test runtime disables `new Function`.
- [ ] Add `node .mise/scripts/generate-dictionary-validator.mjs` to regenerate the artifact and a `--check` mode to compare the formatted output without writing it. Run the check from `mise run verify`. Treat a change to the schema without a matching validator as a check failure.
- [ ] In `parseNativeDictionaryResponse(rawText, input)`, apply `JSON.parse` to the full text, run the generated validator, then enforce the dictionary business rules from the tests. On `found:false`, require all arrays and context strings to be empty. With no context sentence, require empty context strings. Share entry normalization with the existing tolerant parser. Do not use JSON extraction on the native path.

**Validation:** Run `nsh test src/features/dictionary/dictionary.test.ts --filter "native dictionary parser"` before and after the change. The strict parser is missing before the change; the selected cases pass in hardened NSH after the change. Run `node .mise/scripts/generate-dictionary-validator.mjs --check` and `mise run build`.

### Task 10: Use native output first and fall back to the prompt only on unsupported routes

**Seam:** `aiDictionaryChannel.execute` and `lookupWord`.

**Files:** `src/integrations/dictionary/channels/ai.tsx`, `src/integrations/dictionary/types.ts`, `src/integrations/dictionary/channels/channels.test.ts`, `src/features/dictionary/dictionary.test.ts`.

- [ ] **Red:** At the channel seam, assert that the first call sends the shared schema and that native output is parsed strictly. On `structured_output_unsupported`, assert one prompt-only call and accept a legacy fenced entry or partial `found:false` result. For refusal, truncation, invalid native output, unrelated 400, or cancellation, assert that no prompt-only call occurs.
- [ ] **Green:** Send `DICTIONARY_RESPONSE_FORMAT` on the first call. The native prompt gives lexical rules, explanation language, and empty-value conventions. For an unknown term, instruct the model to echo the input term, set `found: false`, and leave the other fields empty. Do not reproduce the schema in the prompt. Use the strict parser on success. On the typed unsupported error, check cancellation and issue one prompt-only call with the existing self-contained prompt and tolerant parser. Omit both the schema and the optional reasoning hint from that call. Do not replay any other failure or parse a failed native response with the tolerant parser.
- [ ] **Red:** Add `dictionary lookup: native output` cases through `lookupWord`. Use the real host, client, registry, and HTTP transport with an injected `fetchImpl`. Assert that a supported route sends the native wire field and completes in one call. Assert that a known unsupported route sends only the prompt request. For an explicit provider rejection of native support, assert two requests: the first with the native field and the second without it. Invalid native output must advance to the next dictionary channel without a prompt-only retry. Test with a fresh lookup or clear the dictionary cache between scenarios.
- [ ] **Green:** Keep the existing channel chain and failure mapping. A valid `not_found` in either mode remains a result, not a channel error.

**Validation:** Run `nsh test src/integrations/dictionary/channels/channels.test.ts` and `nsh test src/features/dictionary/dictionary.test.ts --filter "native output"` before and after the change. Expect missing schema or wrong fallback behavior before the change and all selected tests to pass after it.

## Phase B: Update first-party API versions

Phase A can ship independently. OpenAI has no request version header to update. Keep custom gateways on their current wire behavior unless the gateway documents and passes the new contract.

### Task 11: Move the official Claude API to `2026-10-21`

**Seam:** Anthropic request targets and bodies for model listing, text, stream, and image.

**Files:** `src/modules/ai/protocols/anthropic/index.ts`, `src/modules/ai/protocols/protocols.test.ts`, `src/modules/ai/runtime/client.test.ts`, `src/features/models/models.test.tsx`.

- [ ] **Red:** Assert `anthropic-version: 2026-10-21` for the official Claude API, including the native case from Task 4. An official text request with explicit temperature must omit it. Keep fixtures for DeepSeek Messages and a custom adapter root on their existing version and sampling behavior.
- [ ] **Green:** Apply the current header and omit unsupported sampling keys on the official root. Retain `TextGenerationRequest.temperature` for other endpoints. Recheck native output with the new version and note that official Claude routes no longer honor the preset temperature. Do not change the preset UI in this plan.

**Validation:** Run `nsh test src/modules/ai/protocols/protocols.test.ts`, `nsh test src/modules/ai/runtime/client.test.ts`, and `nsh test src/features/models/models.test.tsx` before and after the change. Expect failures on the new official header and sampling conditions, then all three suites to pass.

### Task 12: Verify and migrate official Gemini buffered calls to Interactions

**Seam:** `geminiProtocol.resolveTarget`, `generateText`, and `generateTextFromImage`.

**Files:** `src/modules/ai/protocols/gemini/index.ts`, `src/modules/ai/protocols/protocols.test.ts`, `src/modules/ai/runtime/client.test.ts`.

- [ ] With approval to run live requests, check `POST /v1/interactions` on the official host first. Use a documented supported model and a synthetic structured request with `store: false`. Check `Api-Revision: 2026-05-20` against the official example. Do not assume a 404 proves that the route is absent: isolate the model, path, and revision using the same model and payload on the documented `v1beta` route. Record the verified route and revision. If only the beta route works, keep the existing adapter until the beta exception is approved.
- [ ] **Red:** Add `Gemini Interactions buffered` tests for the verified path, `x-goog-api-key` in the header only, `store: false`, system/input fields, the native `response_format`, and inline image input. Assert that only text from the final `model_output` step is returned and that an incomplete, failed, or nonterminal interaction is rejected. Keep a custom-gateway `generateContent` fixture with the Task 5 schema field, and keep the Models catalog fixture.
- [ ] **Green:** Use Interactions for official buffered requests only. Use the documented `generation_config` names, including `max_output_tokens`. For a model with a documented low-thinking setting, use `thinking_level` for that intent; otherwise omit the hint. Do not send `thinkingBudget` to Interactions. Keep gateway and catalog targets unchanged.

**Validation:** Run `nsh test src/modules/ai/protocols/protocols.test.ts` and `nsh test src/modules/ai/runtime/client.test.ts` before and after the change. The new official wire fixtures fail against `generateContent`, then both suites pass. Record the structured live result, not a prompt-only ping.

### Task 13: Migrate official Gemini text streaming to Interactions

**Seam:** `geminiProtocol.streamText`.

**Files:** `src/modules/ai/protocols/gemini/index.ts`, `src/modules/ai/protocols/protocols.test.ts`, `src/modules/ai/runtime/client.test.ts`.

- [ ] **Red:** Add `Gemini Interactions stream` cases for answer text in `step.start` and `step.delta`, thought and tool events, normal terminal completion, a terminal error after a text delta, and EOF without terminal completion. Keep the custom-gateway SSE fixture.
- [ ] **Green:** Use the verified official path with `?alt=sse`, `stream: true`, and `store: false`. Use step indexes to emit accumulated answer text only from model output. Confirm `interaction.completed` with status `completed` before returning success. Reject an error event or premature EOF even if some text arrived. If the HTTP transport receives a complete buffered response instead, apply the same status and text checks as the buffered adapter. Keep custom gateway streaming unchanged.

**Validation:** Run `nsh test src/modules/ai/protocols/protocols.test.ts` and `nsh test src/modules/ai/runtime/client.test.ts` before and after the change. Expect the new event fixtures to fail first, then both suites to pass. Do not merge the Gemini migration until both Gemini tasks pass.

## Final Validation

- Run `mise run verify` after Phase A and again after Phase B. Expect the generated-validator check, formatting, lint, type checks, tests, and build to pass.
- Before declaring native support, record a live result for each first-party route below. Select a specific model from the provider's documented supported list. Record endpoint, version or revision, model ID, and outcome. Run one schema-only probe with a required field and a single allowed value specified only in the request schema, not the prompt. Then send the real dictionary schema and test a complete entry and a complete `not_found`. One JSON-shaped answer from an unverified proxy does not certify server-side enforcement. Do not report a live check as passed if credentials or approval are missing.
- Run all deterministic tests without live credentials. A passing HTTP fixture proves what the app sends and how it handles the response, not what a provider enforces.

| Route | Expected outcome |
| --- | --- |
| Official OpenAI Chat Completions | Native schema, strict mode. |
| Official OpenAI Responses | Native schema, strict mode. |
| Official Anthropic Messages | Native schema on the Phase A header; confirm again on the Phase B header. |
| Official Gemini | Native schema on `generateContent`; confirm again on the verified Interactions route if Phase B ships. |
| Official DeepSeek Chat Completions and Anthropic-compatible Messages | Prompt fallback without sending an unsupported schema request. Cover this with HTTP fixtures. |
| Custom compatible route | Native attempt unless the route is known unsupported. Prompt fallback only after an explicit support rejection. Verify only the routes claimed to support native output. |

## Failure Behavior

| Condition | Result |
| --- | --- |
| The route is known not to support the format, or the provider explicitly reports it as unsupported | Send one prompt-only request, then use the tolerant parser on that response. |
| Explicit reasoning rejection on a native request | Remove only the reasoning hint and retry once with the schema. |
| Invalid schema, unknown 400 or 404, or auth, rate limit, timeout, or server error | Preserve the normal error. Do not infer that the model lacks schema support. |
| Refusal, content block, truncation, or invalid native response | Report `invalid_response`. The dictionary chain can try the next channel. Do not retry with the prompt. |
| Cancellation | Return `cancelled`. Do not submit another request or try another channel. |

## Privacy and Security

- Use synthetic input for live checks. Obtain approval before requests that can spend money. Do not record credentials or raw payloads in the verification record.
- Use the existing HTTP service and masking. Production AI transport does not set `privatePayloads`; request and response bodies can appear at debug level. Do not add new payload logs. Keep normalized error reasons free of provider text and credentials.
- Set `store: false` on all new Interactions requests, including live checks. Do not change the retention settings of other endpoints in this plan.

## Rollout and Scope

- No stored-data migration. Commit completed tasks locally with Conventional Commits.
- Exclude a learned support cache, JSON-mode downgrade, streamed or image schema output, Gemini Models catalog migration, and changes to temperature controls. These are not prerequisites for native dictionary output.
- The only Phase B decision left open is whether to use a verified beta Interactions route if stable REST is not available. Phase A does not wait for that decision.
