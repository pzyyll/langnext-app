import type { AnyModel } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import type { FetchLike, HttpResponseLike } from "../../../../src/services/http";
import { createJsonHttpClient } from "../../../../src/modules/ai/runtime/http";
import { isExecutableApi } from "../../../../src/modules/ai/runtime/pi-model";
import {
  anthropicCatalogTarget,
  discoverAnthropicModels,
} from "../../../../src/modules/ai/discovery/anthropic";
import {
  discoverBuiltinModels,
  findBuiltinModelFacts,
} from "../../../../src/modules/ai/discovery/builtin";
import {
  discoverGoogleModels,
  googleCatalogTarget,
} from "../../../../src/modules/ai/discovery/google";
import {
  discoverOpenAIModels,
  openAICatalogTarget,
} from "../../../../src/modules/ai/discovery/openai";

interface RequestLog {
  url: string;
  headers: Record<string, string>;
}

function jsonResponse(body: unknown): HttpResponseLike {
  return { ok: true, status: 200, json: async () => body };
}

function fixedFetch(body: unknown, log?: RequestLog[]): FetchLike {
  return async (url, init) => {
    log?.push({ url, headers: init.headers });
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

test("discovery: OpenAI catalog preserves prefix and lists unique normalized models", async () => {
  const connection = { baseUrl: "https://proxy.example.com/ai/v1/", credential: "sk-dummy" };
  const target = openAICatalogTarget(connection);
  expect(target.method).toBe("GET");
  expect(target.url).toBe("https://proxy.example.com/ai/v1/models");
  expect(target.headers.Authorization).toBe("Bearer sk-dummy");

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

  const models = await discoverOpenAIModels(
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

test("discovery: Anthropic catalog normalizes /v1 roots and paginates with after_id", async () => {
  for (const baseUrl of [
    "https://proxy.example.com/claude",
    "https://proxy.example.com/claude/v1",
  ]) {
    expect(anthropicCatalogTarget({ baseUrl, credential: "sk-ant-dummy" }).url).toBe(
      "https://proxy.example.com/claude/v1/models",
    );
  }
  expect(
    anthropicCatalogTarget({ baseUrl: "https://api.anthropic.com", credential: "sk-ant" }).headers[
      "anthropic-version"
    ],
  ).toBe("2026-10-21");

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

  const models = await discoverAnthropicModels(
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

test("discovery: Google catalog normalizes roots and paginates with pageToken", async () => {
  for (const baseUrl of [
    "https://generativelanguage.googleapis.com",
    "https://generativelanguage.googleapis.com/v1beta",
    "https://generativelanguage.googleapis.com/v1",
  ]) {
    expect(googleCatalogTarget({ baseUrl, credential: "AIza-dummy" }).url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models?key=AIza-dummy",
    );
  }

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

  const models = await discoverGoogleModels(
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

test("discovery: remote pagination stops safely and rejects invalid wrappers", async () => {
  const afterIdCalls: RequestLog[] = [];
  const repeatedAfterId = createJsonHttpClient({
    fetchImpl: countingFetch(
      () => ({ data: [{ id: "claude" }], has_more: true, last_id: "same-cursor" }),
      afterIdCalls,
    ),
  });
  await discoverAnthropicModels(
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
  const cappedModels = await discoverAnthropicModels(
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
  const deduped = await discoverGoogleModels(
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
  const cappedTokenModels = await discoverGoogleModels(
    { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" },
    { http: endlessToken },
  );
  expect(endlessTokenCalls).toHaveLength(10);
  expect(cappedTokenModels).toHaveLength(10);

  const connection = { baseUrl: "https://proxy.example.com/v1", credential: "sk-dummy" };
  expect(
    await discoverOpenAIModels(connection, {
      http: createJsonHttpClient({ fetchImpl: fixedFetch({ data: [] }) }),
    }),
  ).toEqual([]);
  expect(
    await discoverAnthropicModels(connection, {
      http: createJsonHttpClient({ fetchImpl: fixedFetch({ data: [] }) }),
    }),
  ).toEqual([]);
  expect(
    await discoverGoogleModels(connection, {
      http: createJsonHttpClient({ fetchImpl: fixedFetch({ models: [] }) }),
    }),
  ).toEqual([]);

  const invalid = createJsonHttpClient({ fetchImpl: fixedFetch({}) });
  await expect(discoverOpenAIModels(connection, { http: invalid })).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.missingModels"),
  });
  await expect(discoverAnthropicModels(connection, { http: invalid })).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.missingModels"),
  });
  await expect(discoverGoogleModels(connection, { http: invalid })).rejects.toMatchObject({
    kind: "invalid_response",
    message: t("protocol.error.missingGeminiModels"),
  });
});

test("discovery: builtin keeps only supported executable chat models", () => {
  const catalog: AnyModel[] = [
    {
      id: "chat-ok",
      name: "Chat OK",
      api: "openai-completions",
      provider: "example:go",
      baseUrl: "https://example.test/openai/v1",
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 16_384,
      reasoning: true,
    },
    {
      id: "chat-ok",
      name: "Duplicate ID",
      api: "openai-completions",
      provider: "example:go",
      baseUrl: "https://example.test/openai/v1",
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 64_000,
      maxTokens: 4_096,
      reasoning: false,
    },
    {
      id: "disallowed-api",
      name: "Google Disallowed",
      api: "google-generative-ai",
      provider: "example:go",
      baseUrl: "https://example.test/google/v1beta",
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 64_000,
      maxTokens: 4_096,
      reasoning: false,
    },
    {
      id: "unintegrated-api",
      name: "Bedrock Chat",
      api: "bedrock-converse-stream",
      provider: "example:go",
      baseUrl: "https://example.test",
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 64_000,
      maxTokens: 4_096,
      reasoning: false,
    },
    {
      id: "classifier-model",
      type: "classifier",
      name: "Classifier",
      api: "typesafe-system-one",
      provider: "example:go",
      baseUrl: "https://example.test",
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 8_192,
    },
    {
      id: "image-model",
      type: "image",
      name: "Image Gen",
      api: "openai-images",
      provider: "example:go",
      baseUrl: "https://example.test",
      input: ["text"],
      output: ["image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
  ];

  const supportedApis = ["openai-completions", "anthropic-messages"] as const;
  const result = discoverBuiltinModels({
    models: catalog,
    supportedApis: [...supportedApis],
    isExecutableApi,
  });

  expect(result.records).toEqual([
    {
      modelKey: "chat-ok",
      displayName: "Chat OK",
      contextLimit: 128_000,
      maxTokens: 16_384,
      capabilities: { text: true, image: true, pdf: false, video: false },
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
      thinkingLevelMap: null,
    },
  ]);
  expect(
    findBuiltinModelFacts(catalog, "classifier-model", [...supportedApis], isExecutableApi),
  ).toBeNull();
  expect(findBuiltinModelFacts(catalog, "chat-ok", [...supportedApis], isExecutableApi)).toEqual({
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 128_000,
    maxTokens: 16_384,
    reasoning: true,
    thinkingLevels: ["off", "minimal", "low", "medium", "high"],
    thinkingLevelMap: null,
  });
});
