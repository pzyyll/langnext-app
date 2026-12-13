import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import { createJsonHttpClient } from "../runtime/http";
import type { FetchLike, HttpResponseLike } from "../../../services/http";
import { anthropicProtocol } from "./anthropic";
import { geminiProtocol } from "./gemini";
import { geminiV1BetaProtocol } from "./gemini-v1beta";
import { openAIChatProtocol } from "./openai-chat";
import { openAIResponsesProtocol } from "./openai-responses";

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
