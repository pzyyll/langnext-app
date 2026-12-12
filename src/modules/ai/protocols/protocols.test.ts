import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import { createJsonHttpClient } from "../runtime/http";
import type { FetchLike, HttpResponseLike } from "../../../services/http";
import { anthropicProtocol } from "./anthropic";
import { geminiProtocol } from "./gemini";
import { geminiV1BetaProtocol } from "./gemini-v1beta";
import { openAIChatProtocol } from "./openai-chat";
import { openAIResponsesProtocol } from "./openai-responses";
import type { ProtocolDefinition } from "../contracts/protocol";
import { createAiClient } from "../runtime/client";
import { createAiRegistry } from "../runtime/registry";

interface RequestLog {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body?: string;
  redirect?: string;
}

function jsonResponse(body: unknown): HttpResponseLike {
  return { ok: true, status: 200, json: async () => body };
}

function fixedFetch(body: unknown, log?: RequestLog[]): FetchLike {
  return async (url, init) => {
    log?.push({
      url,
      headers: init.headers,
      ...(init.method !== "GET" ? { method: init.method } : {}),
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(init.redirect !== undefined ? { redirect: init.redirect } : {}),
    });
    return jsonResponse(body);
  };
}

function responsesTextSse(text: string, log?: RequestLog[]): FetchLike {
  return async (url, init) => {
    log?.push({
      url,
      headers: init.headers,
      ...(init.method !== "GET" ? { method: init.method } : {}),
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(init.redirect !== undefined ? { redirect: init.redirect } : {}),
    });
    const newline = String.fromCharCode(10);
    const item = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text }],
    };
    const events = [
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: { id: "resp_1", status: "completed", output: [item] },
      },
    ];
    const raw = events
      .map(
        (event) =>
          `event: ${event.type}${newline}data: ${JSON.stringify(event)}${newline}${newline}`,
      )
      .join("");
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(raw));
          controller.close();
        },
      }),
    };
  };
}

function countingFetch(makeBody: (call: number) => unknown, log?: RequestLog[]): FetchLike {
  let calls = 0;
  return async (url, init) => {
    log?.push({ url, headers: init.headers });
    const body = makeBody(calls);
    calls += 1;
    return jsonResponse(body);
  };
}

test("ai protocol: Chat targets preserve a proxy prefix", () => {
  const connection = { baseUrl: "https://proxy.example.com/ai/v1/", credential: "sk-dummy" };

  const catalog = openAIChatProtocol.resolveTarget(connection, { kind: "catalog" });
  expect(catalog.method).toBe("GET");
  expect(catalog.url).toBe("https://proxy.example.com/ai/v1/models");
  expect(catalog.headers.Authorization).toBe("Bearer sk-dummy");

  const model = openAIChatProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "gpt-4.1",
  });
  expect(model.method).toBe("POST");
  expect(model.url).toBe("https://proxy.example.com/ai/v1/chat/completions");
  expect(model.headers.Authorization).toBe("Bearer sk-dummy");
  expect(model.headers["Content-Type"]).toBe("application/json");
});

test("ai protocol: Chat lists unique normalized models", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        data: [
          {
            id: "gpt-4.1",
            display_name: "GPT-4.1",
            context_window: 1_000_000,
            max_tokens: 32_768,
          },
          { id: "gpt-4.1", display_name: "Duplicate" },
          { id: "   " },
          { id: "gpt-4.1-mini" },
          { id: "broken-limits", context_window: -5, max_output_tokens: 0.5 },
        ],
      },
      log,
    ),
  });

  const models = await openAIChatProtocol.listModels(
    { baseUrl: "https://proxy.example.com/ai/v1", credential: "sk-dummy" },
    { http },
  );
  expect(log.map((request) => request.url)).toEqual(["https://proxy.example.com/ai/v1/models"]);

  expect(models).toEqual([
    {
      modelKey: "gpt-4.1",
      displayName: "GPT-4.1",
      contextLimit: 1_000_000,
      maxTokens: 32_768,
      capabilities: null,
    },
    {
      modelKey: "gpt-4.1-mini",
      displayName: null,
      contextLimit: null,
      maxTokens: null,
      capabilities: null,
    },
    {
      modelKey: "broken-limits",
      displayName: null,
      contextLimit: null,
      maxTokens: null,
      capabilities: null,
    },
  ]);
});

test("ai protocol: Responses uses its own model target", () => {
  const connection = { baseUrl: "https://gateway.example.com/ai/v1", credential: "sk-dummy" };

  const model = openAIResponsesProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "gpt-4.1",
  });
  expect(model.method).toBe("POST");
  expect(model.url).toBe("https://gateway.example.com/ai/v1/responses");
  expect(model.headers.Authorization).toBe("Bearer sk-dummy");

  const catalog = openAIResponsesProtocol.resolveTarget(connection, { kind: "catalog" });
  expect(catalog.method).toBe("GET");
  expect(catalog.url).toBe("https://gateway.example.com/ai/v1/models");
});

test("ai protocol: Messages paginates with after_id", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: countingFetch(
      (call) =>
        call === 0
          ? { data: [{ id: "claude-3-7" }], has_more: true, last_id: "claude-3-7" }
          : { data: [{ id: "claude-3-7" }, { id: "claude-sonnet-4" }], has_more: false },
      log,
    ),
  });

  const models = await anthropicProtocol.listModels(
    { baseUrl: "https://proxy.example.com/claude/v1", credential: "sk-ant-dummy" },
    { http },
  );

  expect(log).toHaveLength(2);
  expect(log[0]!.url).toBe("https://proxy.example.com/claude/v1/models");
  expect(log[0]!.headers["x-api-key"]).toBe("sk-ant-dummy");
  expect(log[0]!.headers["anthropic-version"]).toBe("2023-06-01");
  expect(log[1]!.url).toBe("https://proxy.example.com/claude/v1/models?after_id=claude-3-7");
  expect(models.map((model) => model.modelKey)).toEqual(["claude-3-7", "claude-sonnet-4"]);
});

test("ai protocol: Gemini paginates with pageToken", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: countingFetch(
      (call) =>
        call === 0
          ? {
              models: [
                {
                  name: "models/gemini-2.5-flash",
                  displayName: "Gemini 2.5 Flash",
                  inputTokenLimit: 1_048_576,
                  outputTokenLimit: 65_536,
                },
              ],
              nextPageToken: "page-2",
            }
          : {
              models: [{ name: "models/gemini-2.5-flash" }, { name: "models/gemini-2.5-pro" }],
            },
      log,
    ),
  });

  const models = await geminiProtocol.listModels(
    { baseUrl: "https://proxy.example.com/gemini/v1beta", credential: "AIza-dummy" },
    { http },
  );

  expect(log).toHaveLength(2);
  expect(log[0]!.url).toBe("https://proxy.example.com/gemini/v1beta/models?key=AIza-dummy");
  expect(log[1]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models?pageToken=page-2&key=AIza-dummy",
  );
  expect(models).toEqual([
    {
      modelKey: "gemini-2.5-flash",
      displayName: "Gemini 2.5 Flash",
      contextLimit: 1_048_576,
      maxTokens: 65_536,
      capabilities: null,
    },
    {
      modelKey: "gemini-2.5-pro",
      displayName: null,
      contextLimit: null,
      maxTokens: null,
      capabilities: null,
    },
  ]);
});

test("ai protocol: Gemini model targets encode the model ID", () => {
  const connection = { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" };

  const model = geminiV1BetaProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "models/gemini-2.5-flash",
  });
  expect(model.method).toBe("POST");
  expect(model.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-dummy",
  );

  const nested = geminiV1BetaProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "publishers/google/models/gemini-2.5-pro",
  });
  expect(nested.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/publishers%2Fgoogle%2Fmodels%2Fgemini-2.5-pro:generateContent?key=AIza-dummy",
  );
});

test("ai protocol: catalog pagination stops safely", async () => {
  const afterIdCalls: RequestLog[] = [];
  const repeatedAfterId = createJsonHttpClient({
    fetchImpl: countingFetch(
      () => ({ data: [{ id: "claude" }], has_more: true, last_id: "same-cursor" }),
      afterIdCalls,
    ),
  });
  await anthropicProtocol.listModels(
    { baseUrl: "https://proxy.example.com/claude", credential: "sk-ant-dummy" },
    { http: repeatedAfterId },
  );
  expect(afterIdCalls).toHaveLength(2);

  const capLog: RequestLog[] = [];
  const endlessAfterId = createJsonHttpClient({
    fetchImpl: countingFetch(
      (call) => ({
        data: [{ id: `model-${call}` }],
        has_more: true,
        last_id: `cursor-${call}`,
      }),
      capLog,
    ),
  });
  const cappedModels = await anthropicProtocol.listModels(
    { baseUrl: "https://proxy.example.com/claude", credential: "sk-ant-dummy" },
    { http: endlessAfterId },
  );
  expect(capLog).toHaveLength(10);
  expect(cappedModels).toHaveLength(10);

  const pageTokenCalls: RequestLog[] = [];
  const repeatedToken = createJsonHttpClient({
    fetchImpl: countingFetch(
      () => ({ models: [{ name: "models/gemini-2.5-flash" }], nextPageToken: "same-token" }),
      pageTokenCalls,
    ),
  });
  const deduped = await geminiProtocol.listModels(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    { http: repeatedToken },
  );
  expect(pageTokenCalls).toHaveLength(2);
  expect(deduped).toHaveLength(1);

  const endlessTokenCalls: RequestLog[] = [];
  const endlessToken = createJsonHttpClient({
    fetchImpl: countingFetch(
      (call) => ({ models: [{ name: `models/model-${call}` }], nextPageToken: `token-${call}` }),
      endlessTokenCalls,
    ),
  });
  const cappedTokenModels = await geminiProtocol.listModels(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    { http: endlessToken },
  );
  expect(endlessTokenCalls).toHaveLength(10);
  expect(cappedTokenModels).toHaveLength(10);
});

test("ai protocol: an empty valid catalog succeeds", async () => {
  const connection = { baseUrl: "https://proxy.example.com/v1", credential: "sk-dummy" };

  const chat = await openAIChatProtocol.listModels(connection, {
    http: createJsonHttpClient({ fetchImpl: fixedFetch({ data: [] }) }),
  });
  expect(chat).toEqual([]);

  const responses = await openAIResponsesProtocol.listModels(connection, {
    http: createJsonHttpClient({ fetchImpl: fixedFetch({ data: [] }) }),
  });
  expect(responses).toEqual([]);

  const messages = await anthropicProtocol.listModels(connection, {
    http: createJsonHttpClient({ fetchImpl: fixedFetch({ data: [] }) }),
  });
  expect(messages).toEqual([]);

  const gemini = await geminiProtocol.listModels(connection, {
    http: createJsonHttpClient({ fetchImpl: fixedFetch({ models: [] }) }),
  });
  expect(gemini).toEqual([]);

  const invalid = createJsonHttpClient({ fetchImpl: fixedFetch({}) });
  await expect(openAIChatProtocol.listModels(connection, { http: invalid })).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.missingModels"),
  });
  await expect(anthropicProtocol.listModels(connection, { http: invalid })).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.missingModels"),
  });
  await expect(geminiProtocol.listModels(connection, { http: invalid })).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.missingGeminiModels"),
  });
});

test("ai protocol: blank model IDs are rejected before any request", () => {
  for (const protocol of [
    openAIChatProtocol,
    openAIResponsesProtocol,
    anthropicProtocol,
    geminiProtocol,
  ]) {
    expect(() =>
      protocol.resolveTarget(
        { baseUrl: "https://proxy.example.com/v1", credential: "sk-dummy" },
        { kind: "model", modelId: "   " },
      ),
    ).toThrow(t("models.error.modelIdRequired"));
  }
});

test("ai protocol: existing /v1 and /v1beta roots stay normalized", () => {
  const messagesBase = { credential: "sk-ant-dummy" };
  for (const baseUrl of [
    "https://proxy.example.com/claude",
    "https://proxy.example.com/claude/v1",
  ]) {
    const target = anthropicProtocol.resolveTarget(
      { ...messagesBase, baseUrl },
      { kind: "model", modelId: "claude-sonnet-4" },
    );
    expect(target.url).toBe("https://proxy.example.com/claude/v1/messages");

    const catalog = anthropicProtocol.resolveTarget(
      { ...messagesBase, baseUrl },
      { kind: "catalog" },
    );
    expect(catalog.url).toBe("https://proxy.example.com/claude/v1/models");
  }

  for (const baseUrl of [
    "https://proxy.example.com/gemini",
    "https://proxy.example.com/gemini/v1",
    "https://proxy.example.com/gemini/v1beta",
  ]) {
    const target = geminiV1BetaProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-2.5-pro" },
    );
    expect(target.url).toBe(
      "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-pro:generateContent?key=AIza-dummy",
    );
  }

  for (const baseUrl of [
    "https://generativelanguage.googleapis.com",
    "https://generativelanguage.googleapis.com/v1",
    "https://generativelanguage.googleapis.com/v1beta",
  ]) {
    const target = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash" },
    );
    expect(target.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
  }
});

test("text generation: Chat Completions sends messages and returns Bonjour", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        choices: [{ message: { content: "Bonjour" } }],
      },
      log,
    ),
  });

  const text = await openAIChatProtocol.generateText!(
    { baseUrl: "https://proxy.example.com/ai/v1", credential: "sk-dummy" },
    {
      modelId: "gpt-4.1",
      system: "Translate to French",
      user: "Hello",
      temperature: null,
      maxOutputTokens: null,
    },
    { http },
  );

  expect(text).toBe("Bonjour");
  expect(log).toHaveLength(1);
  expect(log[0]!.method).toBe("POST");
  expect(log[0]!.url).toBe("https://proxy.example.com/ai/v1/chat/completions");
  expect(new Headers(log[0]!.headers as HeadersInit).get("authorization")).toBe("Bearer sk-dummy");
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gpt-4.1",
    messages: [
      { role: "system", content: "Translate to French" },
      { role: "user", content: "Hello" },
    ],
    stream: false,
  });
});

const legacyOptions = {
  structuredOutput: { name: "entry", schema: { type: "object" } },
};

test("text generation: Chat ignores legacy response format options", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch({ choices: [{ message: { content: "Bonjour" } }] }, log),
  });

  await openAIChatProtocol.generateText!(
    { baseUrl: "https://proxy.example.com/ai/v1", credential: "sk-dummy" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello", ...legacyOptions },
    { http },
  );

  expect("response_format" in JSON.parse(log[0]!.body!)).toBe(false);
});

test("text generation: Responses sends instructions and input and returns Bonjour", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        output: [
          { type: "reasoning", summary: [{ type: "summary_text", text: "Ignoring reasoning" }] },
          { type: "function_call", name: "lookup", arguments: "{}" },
          {
            type: "message",
            role: "assistant",
            content: [
              { type: "output_text", text: "Bon" },
              { type: "refusal", refusal: "no" },
              { type: "output_text", text: "jour" },
            ],
          },
        ],
      },
      log,
    ),
  });

  const text = await openAIResponsesProtocol.generateText!(
    { baseUrl: "https://gateway.example.com/ai/v1", credential: "sk-dummy" },
    {
      modelId: "gpt-4.1",
      system: "Translate to French",
      user: "Hello",
      temperature: 0.3,
      maxOutputTokens: 200,
    },
    { http },
  );

  expect(text).toBe("Bonjour");
  expect(log).toHaveLength(1);
  expect(log[0]!.method).toBe("POST");
  expect(log[0]!.url).toBe("https://gateway.example.com/ai/v1/responses");
  expect(new Headers(log[0]!.headers as HeadersInit).get("authorization")).toBe("Bearer sk-dummy");
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gpt-4.1",
    instructions: "Translate to French",
    input: "Hello",
    stream: false,
    temperature: 0.3,
    max_output_tokens: 200,
  });
});

test("text generation: Responses ignores legacy response format options", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      { output: [{ type: "message", content: [{ type: "output_text", text: "Bonjour" }] }] },
      log,
    ),
  });

  await openAIResponsesProtocol.generateText!(
    { baseUrl: "https://gateway.example.com/ai/v1", credential: "sk-dummy" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello", ...legacyOptions },
    { http },
  );

  expect("text" in JSON.parse(log[0]!.body!)).toBe(false);
});

test("text generation: Messages sends system, user, and default max_tokens 64000", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        content: [
          { type: "thinking", thinking: "Internal thinking" },
          { type: "tool_use", id: "tool_1", name: "dict", input: {} },
          { type: "text", text: "Bon" },
          { type: "text", text: "jour" },
        ],
      },
      log,
    ),
  });

  const text = await anthropicProtocol.generateText!(
    { baseUrl: "https://proxy.example.com/claude", credential: "sk-ant-dummy" },
    {
      modelId: "claude-sonnet-4",
      system: "Translate to French",
      user: "Hello",
      temperature: null,
      maxOutputTokens: null,
    },
    { http },
  );

  expect(text).toBe("Bonjour");
  expect(log).toHaveLength(1);
  expect(log[0]!.method).toBe("POST");
  expect(log[0]!.url).toBe("https://proxy.example.com/claude/v1/messages");
  expect(log[0]!.headers["x-api-key"]).toBe("sk-ant-dummy");
  expect(log[0]!.headers["anthropic-version"]).toBe("2023-06-01");
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "claude-sonnet-4",
    system: "Translate to French",
    messages: [{ role: "user", content: "Hello" }],
    max_tokens: 64_000,
    stream: false,
  });
});

test("text generation: Messages ignores legacy output format on 2023-06-01", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"found":false,"term":"x"}' }],
      },
      log,
    ),
  });

  const text = await anthropicProtocol.generateText!(
    { baseUrl: "https://proxy.example.com/claude", credential: "sk-ant-dummy" },
    {
      modelId: "claude-sonnet-4",
      system: "Lookup",
      user: "x",
      temperature: 0.2,
      ...legacyOptions,
    },
    { http },
  );

  expect(text).toBe('{"found":false,"term":"x"}');
  expect(log[0]!.headers["anthropic-version"]).toBe("2023-06-01");
  expect(log[0]!.headers["anthropic-beta"]).toBeUndefined();
  const body = JSON.parse(log[0]!.body!) as Record<string, unknown>;
  expect(body.temperature).toBe(0.2);
  expect(body.output_config).toBeUndefined();
});

test("Anthropic 2026-10-21: official root updates version across list, text, stream, and image and omits temperature", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        data: [{ id: "claude-sonnet-4" }],
        has_more: false,
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"found":false,"term":"x"}' }],
      },
      log,
    ),
  });
  const official = { baseUrl: "https://api.anthropic.com", credential: "sk-ant-dummy" };

  await anthropicProtocol.listModels(official, { http });
  expect(log[0]!.headers["anthropic-version"]).toBe("2026-10-21");

  await anthropicProtocol.generateText!(
    official,
    {
      modelId: "claude-sonnet-4",
      system: "Lookup",
      user: "x",
      temperature: 0.2,
    },
    { http },
  );
  expect(log[1]!.headers["anthropic-version"]).toBe("2026-10-21");
  const bufferedBody = JSON.parse(log[1]!.body!) as Record<string, unknown>;
  expect("temperature" in bufferedBody).toBe(false);
  expect(bufferedBody.output_config).toBeUndefined();

  await anthropicProtocol.generateTextFromImage!(
    official,
    { modelId: "claude-sonnet-4", system: "", user: "Read", image: PNG_IMAGE },
    { http },
  );
  expect(log[2]!.headers["anthropic-version"]).toBe("2026-10-21");

  const streamLog: RequestLog[] = [];
  const streamHttp = createJsonHttpClient({
    fetchImpl: sseFetch(
      ['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n'],
      streamLog,
    ),
  });
  await anthropicProtocol.streamText!(
    official,
    { modelId: "claude-sonnet-4", system: "Sys", user: "Hello", temperature: 0.3 },
    { http: streamHttp, onText: () => {} },
  );
  expect(streamLog[0]!.headers["anthropic-version"]).toBe("2026-10-21");
  expect("temperature" in JSON.parse(streamLog[0]!.body!)).toBe(false);
});

test("text generation: Gemini sends systemInstruction and contents and excludes thought/tool blocks", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: "hidden thought" },
                { functionCall: { name: "helper", args: {} } },
                { text: "Bon" },
                { text: "jour" },
              ],
            },
          },
        ],
      },
      log,
    ),
  });

  const text = await geminiV1BetaProtocol.generateText!(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    {
      modelId: "gemini-2.5-flash",
      system: "Translate to French",
      user: "Hello",
      temperature: null,
      maxOutputTokens: null,
    },
    { http },
  );

  expect(text).toBe("Bonjour");
  expect(log).toHaveLength(1);
  expect(log[0]!.method).toBe("POST");
  expect(log[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-dummy",
  );
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    systemInstruction: { parts: [{ text: "Translate to French" }] },
    contents: [{ role: "user", parts: [{ text: "Hello" }] }],
  });

  await geminiV1BetaProtocol.generateText!(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    {
      modelId: "gemini-2.5-flash",
      system: "",
      user: "Hello",
      temperature: 0.4,
      maxOutputTokens: 512,
    },
    { http },
  );
  expect(JSON.parse(log[1]!.body!)).toEqual({
    contents: [{ role: "user", parts: [{ text: "Hello" }] }],
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 512,
    },
  });
});

test("text generation: GenerateContent ignores legacy response format options", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: '{"found":false,"term":"x"}' }] },
          },
        ],
      },
      log,
    ),
  });

  const text = await geminiV1BetaProtocol.generateText!(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    {
      modelId: "gemini-2.5-flash",
      system: "Lookup",
      user: "x",
      temperature: 0.4,
      maxOutputTokens: 512,
      disableReasoning: true,
      ...legacyOptions,
    },
    { http },
  );

  expect(text).toBe('{"found":false,"term":"x"}');
  expect(log[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-dummy",
  );
  expect(JSON.parse(log[0]!.body!).generationConfig).toEqual({
    temperature: 0.4,
    maxOutputTokens: 512,
    thinkingConfig: { thinkingBudget: 0 },
  });
});

function sseFetch(events: readonly string[], log?: RequestLog[]): FetchLike {
  return async (url, init) => {
    log?.push({
      url,
      method: init.method,
      headers: init.headers,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(init.redirect !== undefined ? { redirect: init.redirect } : {}),
    });
    const encoder = new TextEncoder();
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of events) controller.enqueue(encoder.encode(event));
          controller.close();
        },
      }),
    };
  };
}

test("text streaming: Chat streams deltas and sends its reasoning-off field", async () => {
  const log: RequestLog[] = [];
  const partials: string[] = [];
  const http = createJsonHttpClient({
    fetchImpl: sseFetch(
      [
        'data: {"choices":[{"delta":{"content":"Bon"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"jour"}}]}\n\n',
        "data: [DONE]\n\n",
      ],
      log,
    ),
  });

  const text = await openAIChatProtocol.streamText!(
    { baseUrl: "https://proxy.example.com/ai/v1", credential: "sk-dummy" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello", disableReasoning: true },
    { http, onText: (next) => partials.push(next) },
  );

  expect(text).toBe("Bonjour");
  expect(partials).toEqual(["Bon", "Bonjour"]);
  expect(log[0]!.url).toBe("https://proxy.example.com/ai/v1/chat/completions");
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gpt-4.1",
    messages: [
      { role: "system", content: "Sys" },
      { role: "user", content: "Hello" },
    ],
    stream: true,
    reasoning_effort: "none",
  });
});

test("text streaming: Responses streams output_text deltas and sends its reasoning-off field", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: sseFetch(
      [
        'data: {"type":"response.reasoning_summary_text.delta","delta":"think"}\n\n',
        'data: {"type":"response.output_text.delta","delta":"Bon"}\n\n',
        'data: {"type":"response.output_text.delta","delta":"jour"}\n\n',
      ],
      log,
    ),
  });

  const text = await openAIResponsesProtocol.streamText!(
    { baseUrl: "https://gateway.example.com/ai/v1", credential: "sk-dummy" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello", disableReasoning: true },
    { http, onText: () => {} },
  );

  expect(text).toBe("Bonjour");
  expect(log[0]!.url).toBe("https://gateway.example.com/ai/v1/responses");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gpt-4.1",
    input: "Hello",
    instructions: "Sys",
    stream: true,
    reasoning: { effort: "none" },
  });
});

test("text streaming: Messages streams text deltas, ignores thinking, and disables thinking", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: sseFetch(
      [
        'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}\n\n',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Bon"}}\n\n',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"jour"}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ],
      log,
    ),
  });

  const text = await anthropicProtocol.streamText!(
    { baseUrl: "https://proxy.example.com/deepseek", credential: "sk-ds" },
    { modelId: "deepseek-chat", system: "Sys", user: "Hello", disableReasoning: true },
    { http, onText: () => {} },
  );

  expect(text).toBe("Bonjour");
  expect(log[0]!.url).toBe("https://proxy.example.com/deepseek/v1/messages");
  expect(JSON.parse(log[0]!.body!)).toMatchObject({
    model: "deepseek-chat",
    stream: true,
    thinking: { type: "disabled" },
  });
});

test("text streaming: Gemini streams candidate parts from the SSE endpoint with thinking off", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: sseFetch(
      [
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"hmm"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"Bon"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"jour"}]}}]}\n\n',
      ],
      log,
    ),
  });

  const text = await geminiV1BetaProtocol.streamText!(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    { modelId: "gemini-2.5-flash", system: "Sys", user: "Hello", disableReasoning: true },
    { http, onText: () => {} },
  );

  expect(text).toBe("Bonjour");
  expect(log[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=AIza-dummy",
  );
  expect(JSON.parse(log[0]!.body!)).toEqual({
    contents: [{ role: "user", parts: [{ text: "Hello" }] }],
    systemInstruction: { parts: [{ text: "Sys" }] },
    generationConfig: { thinkingConfig: { thinkingBudget: 0 } },
  });
});

test("text streaming: a buffered body from a gateway that ignores the stream flag is read once", async () => {
  const partials: string[] = [];
  const http = createJsonHttpClient({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => JSON.stringify({ choices: [{ message: { content: "Bonjour" } }] }),
    }),
  });

  const text = await openAIChatProtocol.streamText!(
    { baseUrl: "https://proxy.example.com/ai/v1", credential: "sk-dummy" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
    { http, onText: (next) => partials.push(next) },
  );

  expect(text).toBe("Bonjour");
  expect(partials).toEqual(["Bonjour"]);
});

test("text streaming: reports an interrupted provider stream as invalid_response", async () => {
  const http = createJsonHttpClient({
    fetchImpl: sseFetch([
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Bon"}}\n\n',
      'data: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}\n\n',
    ]),
  });

  await expect(
    anthropicProtocol.streamText!(
      { baseUrl: "https://proxy.example.com/v1", credential: "sk-dummy" },
      { modelId: "m-1", system: "s", user: "u" },
      { http, onText: () => {} },
    ),
  ).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.streamInterrupted"),
  });
});

test("text generation: rejects blank, refused, or blocked output without text", async () => {
  const connection = { baseUrl: "https://proxy.example.com/v1", credential: "sk-dummy" };
  const cases = [
    { protocol: openAIChatProtocol, body: { choices: [{ message: { content: "   " } }] } },
    {
      protocol: openAIChatProtocol,
      body: { choices: [{ message: { content: [{ type: "reasoning", text: "think" }] } }] },
    },
    { protocol: openAIResponsesProtocol, body: { output: [{ type: "reasoning", text: "think" }] } },
    { protocol: openAIResponsesProtocol, body: { output: [{ type: "message", content: [] }] } },
    { protocol: anthropicProtocol, body: { content: [{ type: "thinking", thinking: "think" }] } },
    { protocol: anthropicProtocol, body: { content: [{ type: "text", text: " \n " }] } },
    {
      protocol: geminiV1BetaProtocol,
      body: { candidates: [{ content: { parts: [{ thought: true, text: "x" }] } }] },
    },
    { protocol: geminiV1BetaProtocol, body: { candidates: [] } },
    {
      protocol: openAIChatProtocol,
      body: {
        choices: [{ message: { content: null, refusal: "Cannot answer" }, finish_reason: "stop" }],
      },
    },
    {
      protocol: openAIResponsesProtocol,
      body: {
        status: "completed",
        output: [{ type: "message", content: [{ type: "refusal", refusal: "Refused" }] }],
      },
    },
    { protocol: anthropicProtocol, body: { stop_reason: "refusal", content: [] } },
    { protocol: geminiV1BetaProtocol, body: { promptFeedback: { blockReason: "SAFETY" } } },
    { protocol: geminiV1BetaProtocol, body: { candidates: [{ finishReason: "SAFETY" }] } },
  ];

  for (const item of cases) {
    const http = createJsonHttpClient({ fetchImpl: fixedFetch(item.body) });
    await expect(
      item.protocol.generateText!(connection, { modelId: "m-1", system: "s", user: "u" }, { http }),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  }
});

const VALID_JSON_TEXT = '{"found":false,"term":"x"}';

test("text generation: Messages rejects truncated text", async () => {
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch({
      stop_reason: "max_tokens",
      content: [{ type: "text", text: "partial" }],
    }),
  });
  await expect(
    anthropicProtocol.generateText!(
      { baseUrl: "https://proxy.example.com/claude", credential: "sk-ant-dummy" },
      { modelId: "claude-sonnet-4", system: "Sys", user: "Hello" },
      { http },
    ),
  ).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.outputTruncated"),
  });
});

/** Smallest valid PNG payload; the protocols treat the bytes as opaque. */
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
const PNG_IMAGE = { mimeType: "image/png" as const, base64: PNG_BASE64 };
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;
const IMAGE_ANSWER = "first line\n第二行";

test("protocol image input: the client sends a PNG through the Responses adapter", async () => {
  const log: RequestLog[] = [];
  const registry = createAiRegistry();
  registry.registerProtocol(openAIResponsesProtocol);
  registry.registerProvider({
    id: "example:vision",
    labelKey: "models.preset.custom",
    allowedProtocolIds: ["openai-responses"],
    defaultProtocolId: "openai-responses",
    defaultBaseUrl: "https://gateway.example.com/ai/v1",
    catalogProviderId: null,
  });
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({ fetchImpl: responsesTextSse(IMAGE_ANSWER, log) }),
    fetchImpl: responsesTextSse(IMAGE_ANSWER, log),
  });

  const text = await client.generateTextFromImage(
    {
      providerTypeId: "example:vision",
      protocolId: "openai-responses",
      baseUrl: "https://gateway.example.com/ai/v1",
      credential: "sk-dummy",
    },
    {
      modelId: "gpt-4.1",
      system: "Transcribe.",
      user: "Read the text in this image.",
      image: PNG_IMAGE,
    },
  );

  expect(text).toBe(IMAGE_ANSWER);
  expect(log).toHaveLength(1);
  expect(log[0]!.method).toBe("POST");
  expect(log[0]!.url).toBe("https://gateway.example.com/ai/v1/responses");
  expect(new Headers(log[0]!.headers as HeadersInit).get("authorization")).toBe("Bearer sk-dummy");
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gpt-4.1",
    input: [
      { role: "system", content: "Transcribe." },
      {
        role: "user",
        content: [
          { type: "input_text", text: "Read the text in this image." },
          { type: "input_image", detail: "auto", image_url: PNG_DATA_URL },
        ],
      },
    ],
    stream: true,
    store: false,
    max_output_tokens: 8192,
  });
});

test("protocol image input: Chat sends a text part and an image_url part", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      { choices: [{ message: { content: "第一行" }, finish_reason: "stop" }] },
      log,
    ),
  });

  const text = await openAIChatProtocol.generateTextFromImage!(
    { baseUrl: "https://proxy.example.com/ai/v1", credential: "sk-dummy" },
    {
      modelId: "gpt-4.1",
      system: "Transcribe.",
      user: "Read the text in this image.",
      image: PNG_IMAGE,
    },
    { http },
  );

  expect(text).toBe("第一行");
  expect(log).toHaveLength(1);
  expect(log[0]!.url).toBe("https://proxy.example.com/ai/v1/chat/completions");
  expect(log[0]!.headers.Authorization).toBe("Bearer sk-dummy");
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gpt-4.1",
    messages: [
      { role: "system", content: "Transcribe." },
      {
        role: "user",
        content: [
          { type: "text", text: "Read the text in this image." },
          { type: "image_url", image_url: { url: PNG_DATA_URL } },
        ],
      },
    ],
    stream: false,
  });
});

test("protocol image input: Messages sends a base64 image block", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        stop_reason: "end_turn",
        content: [
          { type: "thinking", thinking: "hidden" },
          { type: "text", text: "第二行" },
        ],
      },
      log,
    ),
  });

  const text = await anthropicProtocol.generateTextFromImage!(
    { baseUrl: "https://proxy.example.com/claude", credential: "sk-ant-dummy" },
    {
      modelId: "claude-sonnet-4",
      system: "",
      user: "Read the text in this image.",
      image: PNG_IMAGE,
    },
    { http },
  );

  expect(text).toBe("第二行");
  expect(log).toHaveLength(1);
  expect(log[0]!.url).toBe("https://proxy.example.com/claude/v1/messages");
  expect(log[0]!.headers["x-api-key"]).toBe("sk-ant-dummy");
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "claude-sonnet-4",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Read the text in this image." },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: PNG_BASE64 },
          },
        ],
      },
    ],
    max_tokens: 64_000,
    stream: false,
  });
});

test("protocol image input: Gemini v1beta sends inlineData parts", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ thought: true, text: "hidden" }, { text: "第一行" }] },
          },
        ],
      },
      log,
    ),
  });

  const text = await geminiV1BetaProtocol.generateTextFromImage!(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    {
      modelId: "gemini-2.5-flash",
      system: "Transcribe.",
      user: "Read the text in this image.",
      image: PNG_IMAGE,
    },
    { http },
  );

  expect(text).toBe("第一行");
  expect(log).toHaveLength(1);
  expect(log[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-dummy",
  );
  expect(log[0]!.redirect).toBe("error");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    systemInstruction: { parts: [{ text: "Transcribe." }] },
    contents: [
      {
        role: "user",
        parts: [
          { text: "Read the text in this image." },
          { inlineData: { mimeType: "image/png", data: PNG_BASE64 } },
        ],
      },
    ],
  });
});

test("protocol image input: rejects a protocol without image support before any request", async () => {
  const log: RequestLog[] = [];
  const textOnlyProtocol: ProtocolDefinition = {
    id: "text-only",
    labelKey: "ai.protocol.openaiChat",
    resolveTarget: () => ({
      method: "POST",
      url: "https://text-only.test/generate",
      headers: {},
    }),
    listModels: async () => [],
    generateText: async () => "text",
  };
  const registry = createAiRegistry();
  registry.registerProtocol(textOnlyProtocol);
  registry.registerProvider({
    id: "example:text",
    labelKey: "models.preset.custom",
    allowedProtocolIds: ["text-only"],
    defaultProtocolId: "text-only",
    defaultBaseUrl: "https://text-only.test",
    catalogProviderId: null,
  });
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({ fetchImpl: fixedFetch({}, log) }),
  });

  await expect(
    client.generateTextFromImage(
      {
        providerTypeId: "example:text",
        protocolId: "text-only",
        baseUrl: "https://text-only.test",
        credential: null,
      },
      { modelId: "m-1", system: "", user: "u", image: PNG_IMAGE },
    ),
  ).rejects.toMatchObject({
    kind: "invalid_request",
    message: t("models.error.unsupportedProtocol"),
  });
  expect(log).toHaveLength(0);
});

test("protocol image input: rejects output the provider marks as truncated", async () => {
  const connection = {
    baseUrl: "https://proxy.example.com/v1",
    credential: "sk-dummy",
  };
  const request = { modelId: "m-1", system: "", user: "u", image: PNG_IMAGE };
  const cases = [
    {
      protocol: openAIChatProtocol,
      body: { choices: [{ message: { content: "partial" }, finish_reason: "length" }] },
    },
    {
      protocol: openAIResponsesProtocol,
      body: {
        status: "incomplete",
        output: [{ type: "message", content: [{ type: "output_text", text: "partial" }] }],
      },
    },
    {
      protocol: anthropicProtocol,
      body: {
        stop_reason: "max_tokens",
        content: [{ type: "text", text: "partial" }],
      },
    },
    {
      protocol: geminiV1BetaProtocol,
      body: {
        candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "partial" }] } }],
      },
    },
  ];

  for (const item of cases) {
    const http = createJsonHttpClient({ fetchImpl: fixedFetch(item.body) });
    await expect(
      item.protocol.generateTextFromImage!(connection, request, { http }),
    ).rejects.toMatchObject({
      kind: "invalid_response",
      message: t("protocol.error.outputTruncated"),
    });
  }
});

test("Gemini Interactions: always targets v1/interactions, whatever root the connection uses", () => {
  for (const baseUrl of [
    "https://generativelanguage.googleapis.com",
    "https://generativelanguage.googleapis.com/v1beta",
    "https://generativelanguage.googleapis.com/v1",
  ]) {
    const buffered = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "models/gemini-3.8-flash" },
    );
    expect(buffered.method).toBe("POST");
    expect(buffered.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(buffered.headers["x-goog-api-key"]).toBe("AIza-dummy");
    expect(buffered.headers["Api-Revision"]).toBe("2026-05-20");

    const catalog = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "catalog" },
    );
    expect(catalog.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models?key=AIza-dummy",
    );

    const streamed = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash", stream: true },
    );
    expect(streamed.method).toBe("POST");
    expect(streamed.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(streamed.headers.Accept).toBe("text/event-stream");
    expect(streamed.headers["x-goog-api-key"]).toBe("AIza-dummy");
    expect(streamed.headers["Api-Revision"]).toBe("2026-05-20");
  }

  // A relay keeps the same wire surface: the channel never falls back to generateContent.
  for (const baseUrl of [
    "https://proxy.example.com/gemini",
    "https://proxy.example.com/gemini/v1beta",
  ]) {
    const buffered = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash" },
    );
    expect(buffered.method).toBe("POST");
    expect(buffered.url).toBe("https://proxy.example.com/gemini/v1/interactions");
    expect(buffered.headers["x-goog-api-key"]).toBe("AIza-dummy");
    expect(buffered.headers["Api-Revision"]).toBe("2026-05-20");

    const streamed = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash", stream: true },
    );
    expect(streamed.url).toBe("https://proxy.example.com/gemini/v1/interactions");
    expect(streamed.headers.Accept).toBe("text/event-stream");
  }
});

test("Gemini v1beta: always targets generateContent, whatever root the connection uses", () => {
  const cases = [
    {
      baseUrl: "https://proxy.example.com/gemini",
      generate:
        "https://proxy.example.com/gemini/v1beta/models/gemini-3.8-flash:generateContent?key=AIza-dummy",
      stream:
        "https://proxy.example.com/gemini/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse&key=AIza-dummy",
    },
    {
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      generate:
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=AIza-dummy",
      stream:
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse&key=AIza-dummy",
    },
  ];

  for (const item of cases) {
    const connection = { baseUrl: item.baseUrl, credential: "AIza-dummy" };
    const buffered = geminiV1BetaProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: "gemini-3.8-flash",
    });
    expect(buffered.method).toBe("POST");
    expect(buffered.url).toBe(item.generate);

    const streamed = geminiV1BetaProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: "gemini-3.8-flash",
      stream: true,
    });
    expect(streamed.method).toBe("POST");
    expect(streamed.url).toBe(item.stream);
  }
});

test("Gemini Interactions buffered: sends Interactions body, maps thinking_level cleanly, extracts final model_output step, and checks status", async () => {
  const log: RequestLog[] = [];
  const okHttp = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        object: "interaction",
        status: "completed",
        steps: [
          {
            type: "thought",
            signature: "sig",
            summary: [{ type: "text", text: "ignore reasoning" }],
          },
          {
            type: "model_output",
            content: [{ type: "text", text: "intermediate draft" }],
          },
          { type: "google_search_call", id: "call-1" },
          {
            type: "model_output",
            content: [{ type: "text", text: '{"found":false,"term":"x"}' }],
          },
        ],
      },
      log,
    ),
  });

  const text = await geminiProtocol.generateText!(
    { baseUrl: "https://generativelanguage.googleapis.com/v1beta", credential: "AIza-dummy" },
    {
      modelId: "models/gemini-3.8-flash",
      system: "Lookup",
      user: "Define x",
      temperature: 0.2,
      maxOutputTokens: 256,
      disableReasoning: true,
      ...legacyOptions,
    },
    { http: okHttp },
  );

  expect(text).toBe('{"found":false,"term":"x"}');
  expect(log[0]!.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
  expect(log[0]!.headers["x-goog-api-key"]).toBe("AIza-dummy");
  expect(log[0]!.headers["Api-Revision"]).toBe("2026-05-20");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gemini-3.8-flash",
    input: "Define x",
    store: false,
    system_instruction: "Lookup",
    generation_config: {
      temperature: 0.2,
      max_output_tokens: 256,
      thinking_level: "low",
    },
  });

  await geminiProtocol.generateText!(
    { baseUrl: "https://generativelanguage.googleapis.com", credential: "AIza-dummy" },
    { modelId: "gemini-3.6-flash", system: "", user: "Hi", disableReasoning: true },
    { http: okHttp },
  );
  expect(JSON.parse(log[1]!.body!).generation_config).toEqual({ thinking_level: "minimal" });

  await geminiProtocol.generateText!(
    { baseUrl: "https://generativelanguage.googleapis.com", credential: "AIza-dummy" },
    { modelId: "gemma-4-31b-it", system: "", user: "Hi", disableReasoning: true },
    { http: okHttp },
  );
  const gemmaBody = JSON.parse(log[2]!.body!) as Record<string, unknown>;
  expect(gemmaBody.generation_config).toBeUndefined();
  expect(JSON.stringify(gemmaBody)).not.toContain("thinkingConfig");
  expect(JSON.stringify(gemmaBody)).not.toContain("thinkingBudget");

  const rejected = [
    {
      body: {
        status: "incomplete",
        steps: [{ type: "model_output", content: [{ type: "text", text: '{"found":false' }] }],
      },
      message: t("protocol.error.outputTruncated"),
    },
    {
      body: {
        status: "failed",
        steps: [{ type: "model_output", content: [{ type: "text", text: VALID_JSON_TEXT }] }],
      },
      message: t("protocol.error.unexpectedShape"),
    },
    {
      body: {
        status: "in_progress",
        steps: [{ type: "model_output", content: [{ type: "text", text: VALID_JSON_TEXT }] }],
      },
      message: t("protocol.error.unexpectedShape"),
    },
    {
      body: {
        status: "completed",
        errors: [{ code: "failed", message: "boom" }],
        steps: [{ type: "model_output", content: [{ type: "text", text: VALID_JSON_TEXT }] }],
      },
      message: t("protocol.error.unexpectedShape"),
    },
    {
      body: { status: "completed", steps: [{ type: "thought", signature: "sig" }] },
      message: t("protocol.error.missingGeneratedText"),
    },
  ];
  for (const item of rejected) {
    const http = createJsonHttpClient({ fetchImpl: fixedFetch(item.body) });
    await expect(
      geminiProtocol.generateText!(
        { baseUrl: "https://generativelanguage.googleapis.com", credential: "AIza-dummy" },
        { modelId: "gemini-3.8-flash", system: "s", user: "u" },
        { http },
      ),
    ).rejects.toMatchObject({ kind: "invalid_response", message: item.message });
  }
});

test("Gemini Interactions buffered: sends user_input image content with store=false and validates completed status", async () => {
  const log: RequestLog[] = [];
  const http = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        status: "completed",
        steps: [
          { type: "thought", signature: "sig" },
          { type: "model_output", content: [{ type: "text", text: "第一行" }] },
        ],
      },
      log,
    ),
  });

  const text = await geminiProtocol.generateTextFromImage!(
    { baseUrl: "https://generativelanguage.googleapis.com/v1beta", credential: "AIza-dummy" },
    {
      modelId: "gemini-3.8-flash",
      system: "Transcribe.",
      user: "Read the text in this image.",
      image: PNG_IMAGE,
    },
    { http },
  );

  expect(text).toBe("第一行");
  expect(log[0]!.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
  expect(log[0]!.headers["x-goog-api-key"]).toBe("AIza-dummy");
  expect(log[0]!.headers["Api-Revision"]).toBe("2026-05-20");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gemini-3.8-flash",
    system_instruction: "Transcribe.",
    input: [
      {
        type: "user_input",
        content: [
          { type: "text", text: "Read the text in this image." },
          { type: "image", data: PNG_BASE64, mime_type: "image/png" },
        ],
      },
    ],
    store: false,
  });

  const incompleteHttp = createJsonHttpClient({
    fetchImpl: fixedFetch({
      status: "incomplete",
      steps: [{ type: "model_output", content: [{ type: "text", text: "partial" }] }],
    }),
  });
  await expect(
    geminiProtocol.generateTextFromImage!(
      { baseUrl: "https://generativelanguage.googleapis.com", credential: "AIza-dummy" },
      { modelId: "gemini-3.8-flash", system: "", user: "u", image: PNG_IMAGE },
      { http: incompleteHttp },
    ),
  ).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.outputTruncated"),
  });
});

test("Gemini Interactions stream: streams model_output step deltas, ignores thought/tool steps, and handles buffered fallback", async () => {
  const log: RequestLog[] = [];
  const partials: string[] = [];
  const sseHttp = createJsonHttpClient({
    fetchImpl: sseFetch(
      [
        'event: interaction.created\ndata: {"event_type":"interaction.created","interaction":{"object":"interaction","model":"gemini-3.8-flash"}}\n\n',
        'event: step.start\ndata: {"index":0,"step":{"type":"thought"},"event_type":"step.start"}\n\n',
        'event: step.delta\ndata: {"index":0,"delta":{"type":"thought_signature","signature":"sig"},"event_type":"step.delta"}\n\n',
        'event: step.delta\ndata: {"index":0,"delta":{"type":"text","text":"internal note"},"event_type":"step.delta"}\n\n',
        'event: step.stop\ndata: {"index":0,"event_type":"step.stop"}\n\n',
        'event: step.start\ndata: {"index":1,"step":{"type":"google_search_call"},"event_type":"step.start"}\n\n',
        'event: step.delta\ndata: {"index":1,"delta":{"type":"text","text":"tool text"},"event_type":"step.delta"}\n\n',
        'event: step.stop\ndata: {"index":1,"event_type":"step.stop"}\n\n',
        'event: step.start\ndata: {"index":2,"step":{"type":"model_output","content":[{"type":"text","text":"Bon"}]},"event_type":"step.start"}\n\n',
        'event: step.delta\ndata: {"index":2,"delta":{"type":"text","text":"jour"},"event_type":"step.delta"}\n\n',
        'event: step.stop\ndata: {"index":2,"event_type":"step.stop"}\n\n',
        'event: interaction.completed\ndata: {"event_type":"interaction.completed","interaction":{"status":"completed","object":"interaction","model":"gemini-3.8-flash"}}\n\n',
        "event: done\ndata: [DONE]\n\n",
      ],
      log,
    ),
  });

  const text = await geminiProtocol.streamText!(
    { baseUrl: "https://generativelanguage.googleapis.com/v1beta", credential: "AIza-dummy" },
    {
      modelId: "gemini-3.8-flash",
      system: "Sys",
      user: "Hello",
      temperature: 0.3,
      maxOutputTokens: 200,
      disableReasoning: true,
    },
    { http: sseHttp, onText: (next) => partials.push(next) },
  );

  expect(text).toBe("Bonjour");
  expect(partials).toEqual(["Bon", "Bonjour"]);
  expect(log[0]!.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
  expect(log[0]!.headers.Accept).toBe("text/event-stream");
  expect(log[0]!.headers["x-goog-api-key"]).toBe("AIza-dummy");
  expect(log[0]!.headers["Api-Revision"]).toBe("2026-05-20");
  expect(JSON.parse(log[0]!.body!)).toEqual({
    model: "gemini-3.8-flash",
    input: "Hello",
    store: false,
    stream: true,
    system_instruction: "Sys",
    generation_config: {
      temperature: 0.3,
      max_output_tokens: 200,
      thinking_level: "low",
    },
  });

  const bufferedPartials: string[] = [];
  const bufferedHttp = createJsonHttpClient({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () =>
        JSON.stringify({
          object: "interaction",
          status: "completed",
          steps: [
            { type: "thought", signature: "sig" },
            { type: "model_output", content: [{ type: "text", text: "Salut" }] },
          ],
        }),
    }),
  });
  const bufferedText = await geminiProtocol.streamText!(
    { baseUrl: "https://generativelanguage.googleapis.com", credential: "AIza-dummy" },
    { modelId: "gemini-3.8-flash", system: "Sys", user: "Hello" },
    { http: bufferedHttp, onText: (next) => bufferedPartials.push(next) },
  );
  expect(bufferedText).toBe("Salut");
  expect(bufferedPartials).toEqual(["Salut"]);
});

test("Gemini Interactions stream: rejects error events, premature EOF, and non-completed interactions even after partial text", async () => {
  const cases = [
    {
      label: "error event after partial delta",
      fetchImpl: sseFetch([
        'data: {"index":0,"step":{"type":"model_output"},"event_type":"step.start"}\n\n',
        'data: {"index":0,"delta":{"type":"text","text":"Bon"},"event_type":"step.delta"}\n\n',
        'data: {"event_type":"error","error":{"code":"internal","message":"boom"}}\n\n',
      ]),
      message: t("protocol.error.streamInterrupted"),
    },
    {
      label: "premature EOF without interaction.completed",
      fetchImpl: sseFetch([
        'data: {"index":0,"step":{"type":"model_output"},"event_type":"step.start"}\n\n',
        'data: {"index":0,"delta":{"type":"text","text":"Bon"},"event_type":"step.delta"}\n\n',
        "data: [DONE]\n\n",
      ]),
      message: t("protocol.error.streamInterrupted"),
    },
    {
      label: "interaction.completed with incomplete status",
      fetchImpl: sseFetch([
        'data: {"index":0,"step":{"type":"model_output"},"event_type":"step.start"}\n\n',
        'data: {"index":0,"delta":{"type":"text","text":"Bon"},"event_type":"step.delta"}\n\n',
        'data: {"event_type":"interaction.completed","interaction":{"status":"incomplete"}}\n\n',
      ]),
      message: t("protocol.error.outputTruncated"),
    },
    {
      label: "interaction.completed with failed status",
      fetchImpl: sseFetch([
        'data: {"index":0,"step":{"type":"model_output"},"event_type":"step.start"}\n\n',
        'data: {"index":0,"delta":{"type":"text","text":"Bon"},"event_type":"step.delta"}\n\n',
        'data: {"event_type":"interaction.completed","interaction":{"status":"failed"}}\n\n',
      ]),
      message: t("protocol.error.unexpectedShape"),
    },
    {
      label: "buffered fallback with incomplete status",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () =>
          JSON.stringify({
            object: "interaction",
            status: "incomplete",
            steps: [{ type: "model_output", content: [{ type: "text", text: "partial" }] }],
          }),
      }),
      message: t("protocol.error.outputTruncated"),
    },
  ];

  for (const item of cases) {
    const http = createJsonHttpClient({ fetchImpl: item.fetchImpl });
    await expect(
      geminiProtocol.streamText!(
        { baseUrl: "https://generativelanguage.googleapis.com", credential: "AIza-dummy" },
        { modelId: "gemini-3.8-flash", system: "s", user: "u" },
        { http, onText: () => {} },
      ),
    ).rejects.toMatchObject({ kind: "invalid_response", message: item.message });
  }
});

test("text generation: logs post-200 rejection diagnostics at warn without response text and payload at debug", async () => {
  const warnCalls: unknown[][] = [];
  const debugCalls: unknown[][] = [];
  const origWarn = console.warn;
  const origDebug = console.debug;
  console.warn = (...args: unknown[]) => warnCalls.push(args);
  console.debug = (...args: unknown[]) => debugCalls.push(args);

  try {
    const thinkingTruncated = createJsonHttpClient({
      fetchImpl: fixedFetch({
        id: "msg_1",
        stop_reason: "max_tokens",
        content: [{ type: "thinking", thinking: "secret internal reasoning text" }],
      }),
    });

    await expect(
      anthropicProtocol.generateText!(
        { baseUrl: "https://api.deepseek.com/anthropic", credential: "sk-ds" },
        { modelId: "deepseek-v4-pro", system: "Sys", user: "User" },
        { http: thinkingTruncated },
      ),
    ).rejects.toMatchObject({
      kind: "invalid_response",
      message: t("protocol.error.outputTruncated"),
    });

    const protocolWarns = warnCalls.filter(
      (entry) => typeof entry[0] === "string" && entry[0].includes("[ai/protocol]"),
    );
    expect(protocolWarns).toHaveLength(1);
    expect(protocolWarns[0]![1]).toMatchObject({
      protocol: "anthropic",
      model: "deepseek-v4-pro",
      reason: "output_truncated",
      stopReason: "max_tokens",
      partTypes: ["thinking"],
    });
    expect(JSON.stringify(protocolWarns[0])).not.toContain("secret internal reasoning text");

    const protocolDebugs = debugCalls.filter(
      (entry) => typeof entry[0] === "string" && entry[0].includes("[ai/protocol]"),
    );
    expect(protocolDebugs).toHaveLength(1);
    expect(JSON.stringify(protocolDebugs[0])).toContain("secret internal reasoning text");
  } finally {
    console.warn = origWarn;
    console.debug = origDebug;
  }
});

test("protocol image input: forwards maxOutputTokens on Chat, Responses, Anthropic, and Gemini", async () => {
  const log: RequestLog[] = [];
  const chatHttp = createJsonHttpClient({
    fetchImpl: fixedFetch(
      { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] },
      log,
    ),
  });
  await openAIChatProtocol.generateTextFromImage!(
    { baseUrl: "https://proxy.example.com/v1", credential: "sk-1" },
    { modelId: "gpt-4.1", system: "", user: "OCR", image: PNG_IMAGE, maxOutputTokens: 8192 },
    { http: chatHttp },
  );
  expect(JSON.parse(log[0]!.body!).max_completion_tokens).toBe(8192);

  const responsesHttp = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
      },
      log,
    ),
  });
  await openAIResponsesProtocol.generateTextFromImage!(
    { baseUrl: "https://proxy.example.com/v1", credential: "sk-1" },
    { modelId: "gpt-4.1", system: "", user: "OCR", image: PNG_IMAGE, maxOutputTokens: 8192 },
    { http: responsesHttp },
  );
  expect(JSON.parse(log[1]!.body!).max_output_tokens).toBe(8192);

  const anthropicHttp = createJsonHttpClient({
    fetchImpl: fixedFetch(
      { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] },
      log,
    ),
  });
  await anthropicProtocol.generateTextFromImage!(
    { baseUrl: "https://proxy.example.com/claude", credential: "sk-ant" },
    {
      modelId: "claude-sonnet-4",
      system: "",
      user: "OCR",
      image: PNG_IMAGE,
      maxOutputTokens: 64_000,
    },
    { http: anthropicHttp },
  );
  expect(JSON.parse(log[2]!.body!).max_tokens).toBe(64_000);

  const geminiCompatHttp = createJsonHttpClient({
    fetchImpl: fixedFetch(
      { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "ok" }] } }] },
      log,
    ),
  });
  await geminiV1BetaProtocol.generateTextFromImage!(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-1" },
    {
      modelId: "gemini-2.5-flash",
      system: "",
      user: "OCR",
      image: PNG_IMAGE,
      maxOutputTokens: 65_536,
    },
    { http: geminiCompatHttp },
  );
  expect(JSON.parse(log[3]!.body!).generationConfig).toEqual({ maxOutputTokens: 65_536 });

  const geminiOfficialHttp = createJsonHttpClient({
    fetchImpl: fixedFetch(
      {
        object: "interaction",
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "ok" }] }],
      },
      log,
    ),
  });
  await geminiProtocol.generateTextFromImage!(
    { baseUrl: "https://generativelanguage.googleapis.com", credential: "AIza-1" },
    {
      modelId: "gemini-3.8-flash",
      system: "",
      user: "OCR",
      image: PNG_IMAGE,
      maxOutputTokens: 65_536,
    },
    { http: geminiOfficialHttp },
  );
  expect(JSON.parse(log[4]!.body!).generation_config).toEqual({ max_output_tokens: 65_536 });
});
