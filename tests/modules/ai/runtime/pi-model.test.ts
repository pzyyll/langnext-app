import {
  getSupportedThinkingLevels,
  type Api,
  type StreamOptions,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  stream as anthropicStream,
  streamSimple as anthropicStreamSimple,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import { googleProvider as createGooglePiProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider as createOpenAIPiProvider } from "@earendil-works/pi-ai/providers/openai";
import { createProvider } from "@earendil-works/pi-ai/models";
import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import type { FetchLike } from "../../../../src/services/http";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { geminiProvider } from "../../../../src/modules/ai/providers/gemini/definition";
import { openaiProvider } from "../../../../src/modules/ai/providers/openai/definition";
import { createAiRegistry } from "../../../../src/modules/ai/runtime/registry";
import { resolvePiModel, resolveThinkingModel } from "../../../../src/modules/ai/runtime/pi-model";
import type { ModelFacts } from "../../../../src/modules/ai/contracts/model";

initializeAiModules();

test("Pi isolates credentials and roots for two channels with the same manual Chat model", async () => {
  const calls: string[] = [];
  const routes = ["one", "two"].map((id) =>
    resolvePiModel({
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: `https://proxy.test/${id}/v1/`,
      credential: `key-${id}`,
      modelId: "manual",
      fetchImpl: async (url, init) => {
        calls.push(`${url} ${new Headers(init.headers).get("authorization")}`);
        return new Response(
          'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    }),
  );
  const results = await Promise.all(
    routes.reverse().map(({ models, model }) => {
      expect(model.api).toBe("openai-completions");
      expect(JSON.stringify(model).includes("key-")).toBe(false);
      return models
        .streamSimple(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] })
        .result();
    }),
  );
  expect(results.map((message) => message.stopReason)).toEqual(["stop", "stop"]);
  expect(calls.sort()).toEqual([
    "https://proxy.test/one/v1/chat/completions Bearer key-one",
    "https://proxy.test/two/v1/chat/completions Bearer key-two",
  ]);
});

test("Pi requires a configured key even for local Chat gateways", () => {
  expect(() =>
    resolvePiModel({
      providerTypeId: "custom",
      api: "openai-completions",
      baseUrl: "http://localhost:11434/v1",
      credential: "  ",
      modelId: "local",
    }),
  ).toThrow(t("protocol.error.keyRequired"));
});

test("Pi keeps the explicit model limit and official DeepSeek Chat compatibility", () => {
  const { model } = resolvePiModel({
    providerTypeId: "deepseek",
    api: "openai-completions",
    baseUrl: null,
    credential: "key",
    modelId: "deepseek-flash",
    maxTokens: 4096,
  });
  expect(model.maxTokens).toBe(4096);
  expect((model.compat as { maxTokensField?: string } | undefined)?.maxTokensField).toBe(
    "max_tokens",
  );
  expect(model.provider).toBe("deepseek");
});

test("Pi hides private server diagnostics in successful HTTP streams", async () => {
  const { model, models } = resolvePiModel({
    providerTypeId: "custom",
    api: "openai-completions",
    baseUrl: "https://proxy.test/v1",
    credential: "key",
    modelId: "manual",
    privatePayloads: true,
    fetchImpl: async () =>
      new Response('data: {"error":{"message":"secret-diagnostic"}}\n\n', {
        headers: { "content-type": "text/event-stream" },
      }),
  });
  const message = await models
    .streamSimple(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] })
    .result();
  expect(message.stopReason).toBe("error");
  expect(message.errorMessage).toBe(t("protocol.error.unexpectedShape"));
});

test("Pi retains the HTTP category without passing remote error text to the caller", async () => {
  const errors: string[] = [];
  const { model, models } = resolvePiModel({
    providerTypeId: "custom",
    api: "openai-completions",
    baseUrl: "https://proxy.test/v1",
    credential: "key",
    modelId: "manual",
    privatePayloads: true,
    onError: (error) => errors.push(error.kind),
    fetchImpl: async () => new Response("secret-diagnostic", { status: 401 }),
  });
  const message = await models
    .stream(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] })
    .result();
  expect(errors).toEqual(["auth"]);
  expect(message.errorMessage).toBe(t("protocol.error.auth", { status: 401 }));
});
function sseResponse(payloads: readonly string[]): Response {
  return new Response(payloads.map((payload) => `data: ${payload}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function responsesSseResponse(): Response {
  const item = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "ok" }],
  };
  return new Response(
    [
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "ok" },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: { id: "resp_1", status: "completed", output: [item] },
      },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function anthropicSseResponse(): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
function googleSseResponse(): Response {
  return sseResponse([
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: "ok" }], role: "model" }, index: 0 }],
    }),
    JSON.stringify({
      candidates: [
        { content: { parts: [{ text: "" }], role: "model" }, finishReason: "STOP", index: 0 },
      ],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    }),
  ]);
}

test("Pi delegates to official Providers with their real model facts", async () => {
  const cases = [
    {
      name: "OpenAI Responses",
      input: {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: null,
        credential: "sk-openai",
      } as const,
      modelId: "gpt-4.1",
      provider: "openai",
      api: "openai-responses",
      contextWindow: 1_047_576,
      maxTokens: 32_768,
      inputModalities: ["text", "image"],
      host: "https://api.openai.com/v1/responses",
      response: responsesSseResponse,
    },
    {
      name: "DeepSeek Chat",
      input: {
        providerTypeId: "deepseek",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk-deepseek",
      } as const,
      modelId: "deepseek-v4-pro",
      provider: "deepseek",
      api: "openai-completions",
      contextWindow: 1_000_000,
      maxTokens: 384_000,
      inputModalities: ["text"],
      host: "https://api.deepseek.com/chat/completions",
      response: () =>
        sseResponse([
          JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
          "[DONE]",
        ]),
    },
    {
      name: "Anthropic Messages",
      input: {
        providerTypeId: "anthropic",
        api: "anthropic-messages",
        baseUrl: null,
        credential: "sk-anthropic",
      } as const,
      modelId: "claude-haiku-4-5",
      provider: "anthropic",
      api: "anthropic-messages",
      contextWindow: 200_000,
      maxTokens: 64_000,
      inputModalities: ["text", "image"],
      host: "https://api.anthropic.com/v1/messages",
      response: anthropicSseResponse,
    },
    {
      name: "Google GenerateContent",
      input: {
        providerTypeId: "gemini",
        api: "google-generative-ai",
        baseUrl: null,
        credential: "AIza-google",
      } as const,
      modelId: "gemini-2.5-flash",
      provider: "google",
      api: "google-generative-ai",
      contextWindow: 1_048_576,
      maxTokens: 65_536,
      inputModalities: ["text", "image"],
      host: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent",
      response: googleSseResponse,
    },
  ];

  for (const item of cases) {
    const requests: Array<{ url: string; headers: Headers }> = [];
    const { model, models } = resolvePiModel({
      ...item.input,
      modelId: item.modelId,
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), headers: new Headers(init.headers) });
        return item.response();
      },
    });
    expect(model.provider).toBe(item.provider);
    expect(model.api).toBe(item.api);
    expect(model.contextWindow).toBe(item.contextWindow);
    expect(model.maxTokens).toBe(item.maxTokens);
    expect(model.input).toEqual(item.inputModalities);
    const message = await models
      .streamSimple(model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
      .result();
    if (message.stopReason !== "stop") {
      throw new Error(`${item.name}: ${message.stopReason} ${message.errorMessage ?? ""}`);
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url.startsWith(item.host)).toBe(true);
    expect(JSON.stringify(model)).not.toContain(item.input.credential);
  }
});

test("Pi keeps a same-name gateway on its own root and preserves credential isolation", async () => {
  const calls: string[] = [];
  const { model, models } = resolvePiModel({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: "https://relay.example.test/v1",
    credential: "relay-secret",
    modelId: "gpt-4.1",
    fetchImpl: async (url, init) => {
      calls.push(`${url} ${new Headers(init.headers).get("authorization")}`);
      return responsesSseResponse();
    },
  });
  await models
    .streamSimple(model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
    .result();
  expect(calls).toEqual(["https://relay.example.test/v1/responses Bearer relay-secret"]);
});
test("Pi does not treat a custom path on the official host as the official root", async () => {
  const calls: string[] = [];
  const { model, models } = resolvePiModel({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: "https://api.openai.com/custom-proxy",
    credential: "proxy-secret",
    modelId: "gpt-4.1",
    fetchImpl: async (url, init) => {
      calls.push(`${url} ${new Headers(init.headers).get("authorization")}`);
      return responsesSseResponse();
    },
  });
  await models
    .streamSimple(model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
    .result();
  expect(calls).toEqual(["https://api.openai.com/custom-proxy/responses Bearer proxy-secret"]);
});
test("Pi isolates credentials and model limits when alternating two channels of the same provider", async () => {
  const calls: Array<{ url: string; auth: string | null; maxTokens: unknown }> = [];
  const captureFetch: FetchLike = async (url, init) => {
    calls.push({
      url,
      auth: new Headers(init.headers).get("authorization"),
      maxTokens: JSON.parse(String(init.body)).max_output_tokens,
    });
    return responsesSseResponse();
  };
  const chA = resolvePiModel({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk-chan-a",
    modelId: "gpt-4.1",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_047_576,
      maxTokens: 256,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
    fetchImpl: captureFetch,
  });
  const chB = resolvePiModel({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: "https://gateway.example.test/v1",
    credential: "sk-chan-b",
    modelId: "gpt-4.1",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 500_000,
      maxTokens: 1_024,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
    fetchImpl: captureFetch,
  });
  for (const route of [chA, chB, chA]) {
    await route.models
      .streamSimple(route.model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
      .result();
  }
  expect(calls).toEqual([
    { url: "https://api.openai.com/v1/responses", auth: "Bearer sk-chan-a", maxTokens: 256 },
    { url: "https://gateway.example.test/v1/responses", auth: "Bearer sk-chan-b", maxTokens: 1024 },
    { url: "https://api.openai.com/v1/responses", auth: "Bearer sk-chan-a", maxTokens: 256 },
  ]);
});
test("Pi isolates saved thinking maps for two same-name models under concurrency", async () => {
  const calls: Array<{ auth: string | null; effort: unknown }> = [];
  const make = (mapped: string, credential: string) =>
    resolvePiModel({
      providerTypeId: "deepseek",
      api: "openai-completions",
      baseUrl: null,
      credential,
      modelId: "deepseek-flash",
      modelFacts: {
        capabilities: { text: true, image: false, pdf: false, video: false },
        contextLimit: null,
        maxTokens: 1_024,
        reasoning: true,
        thinkingLevels: ["high"],
        thinkingLevelMap: { high: mapped },
      },
      fetchImpl: async (_url, init) => {
        calls.push({
          auth: new Headers(init.headers).get("authorization"),
          effort: (JSON.parse(String(init.body)) as Record<string, unknown>).reasoning_effort,
        });
        return sseResponse([
          JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
          "[DONE]",
        ]);
      },
    });
  const first = make("high", "sk-first");
  const second = make("low", "sk-second");
  await Promise.all(
    [second, first].map(({ models, model }) =>
      models
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "Hi", timestamp: 1 }] },
          { reasoning: "high" },
        )
        .result(),
    ),
  );
  expect(calls.sort((a, b) => String(a.auth).localeCompare(String(b.auth)))).toEqual([
    { auth: "Bearer sk-first", effort: "high" },
    { auth: "Bearer sk-second", effort: "low" },
  ]);
});

test("Pi keeps two official channels with the same model isolated under concurrency", async () => {
  const calls: string[] = [];
  const make = (credential: string) =>
    resolvePiModel({
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: null,
      credential,
      modelId: "gpt-4.1",
      fetchImpl: async (url, init) => {
        calls.push(`${url} ${new Headers(init.headers).get("authorization")}`);
        return responsesSseResponse();
      },
    });
  const first = make("sk-first");
  const second = make("sk-second");
  const results = await Promise.all(
    [second, first].map(({ models, model }) =>
      models
        .streamSimple(model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
        .result(),
    ),
  );
  expect(results.map((message) => message.stopReason)).toEqual(["stop", "stop"]);
  expect(calls.sort()).toEqual([
    "https://api.openai.com/v1/responses Bearer sk-first",
    "https://api.openai.com/v1/responses Bearer sk-second",
  ]);
});

test("Pi official Anthropic stream uses the saved effective max_tokens", async () => {
  const requests: Array<{ body: Record<string, unknown> }> = [];
  const { model, models } = resolvePiModel({
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ant",
    modelId: "claude-haiku-4-5",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 12_000,
      maxTokens: 512,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
    fetchImpl: async (_url, init) => {
      requests.push({ body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return anthropicSseResponse();
    },
  });
  const message = await models
    .stream(model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
    .result();
  expect(message.stopReason).toBe("stop");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.body.max_tokens).toBe(512);
});

test("Pi separates thinkingMode default from explicit off in payload policy", async () => {
  const defaultBodies: Array<Record<string, unknown>> = [];
  const offBodies: Array<Record<string, unknown>> = [];

  const makeRoute = (thinkingMode: "default" | "off", sink: Array<Record<string, unknown>>) =>
    resolvePiModel({
      providerTypeId: "deepseek",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-ds",
      modelId: "deepseek-v4-pro",
      thinkingMode,
      modelFacts: {
        capabilities: { text: true, image: false, pdf: false, video: false },
        contextLimit: 1_000_000,
        maxTokens: 1_024,
        reasoning: true,
        thinkingLevels: ["off", "high"],
        thinkingLevelMap: { high: "high" },
      },
      fetchImpl: async (_url, init) => {
        sink.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return sseResponse([
          JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
          "[DONE]",
        ]);
      },
    });

  const defaultRoute = makeRoute("default", defaultBodies);
  await defaultRoute.models
    .streamSimple(defaultRoute.model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
    .result();
  expect(defaultBodies[0]!.thinking).toBeUndefined();

  const offRoute = makeRoute("off", offBodies);
  await offRoute.models
    .streamSimple(offRoute.model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
    .result();
  expect(offBodies[0]!.thinking).toEqual({ type: "disabled" });
});

test("Pi: support for multi-API factories, explicit overrides, unknown manual models, direct fallback, and full official root checks", async () => {
  const withSessionHeader = <
    TStream extends (model: never, context: never, options?: StreamOptions) => unknown,
    TSimple extends (model: never, context: never, options?: SimpleStreamOptions) => unknown,
  >(
    streamFn: TStream,
    simpleFn: TSimple,
  ) => ({
    stream: (model: never, context: never, options?: StreamOptions) =>
      streamFn(
        model,
        context,
        options?.sessionId
          ? { ...options, headers: { ...options.headers, "x-opencode-session": options.sessionId } }
          : options,
      ),
    streamSimple: (model: never, context: never, options?: SimpleStreamOptions) =>
      simpleFn(
        model,
        context,
        options?.sessionId
          ? { ...options, headers: { ...options.headers, "x-opencode-session": options.sessionId } }
          : options,
      ),
  });

  const OFFICIAL_ROOT = "https://multi.example.test/hub";
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "example:multi-factory",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions", "anthropic-messages", "openai-responses"],
    defaultApi: "openai-completions",
    defaultBaseUrl: OFFICIAL_ROOT,
    catalogProviderId: null,
    piApis: ["openai-completions", "anthropic-messages"],
    usesProviderSession: true,
    resolveBaseUrl({ baseUrl, api, operation }) {
      if (operation.kind !== "model") return baseUrl;
      const root = baseUrl
        .replace(/\/+$/, "")
        .replace(/\/openai(?:\/v1)?$/, "")
        .replace(/\/anthropic(?:\/v1)?$/, "");
      return api === "anthropic-messages" ? `${root}/anthropic` : `${root}/openai/v1`;
    },
    createPiProvider: () =>
      createProvider<Api>({
        id: "example:multi-factory",
        models: [
          {
            id: "native-chat",
            name: "Native Chat",
            api: "openai-completions",
            provider: "example:multi-factory",
            baseUrl: `${OFFICIAL_ROOT}/openai/v1`,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 64_000,
            maxTokens: 4_096,
            reasoning: false,
            compat: { maxTokensField: "max_tokens", supportsStore: false },
            headers: { "x-chat-compat": "chat-only" },
          },
          {
            id: "native-claude",
            name: "Native Claude",
            api: "anthropic-messages",
            provider: "example:multi-factory",
            baseUrl: `${OFFICIAL_ROOT}/anthropic`,
            input: ["text", "image"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 200_000,
            maxTokens: 8_192,
            reasoning: false,
            headers: { "x-claude-compat": "claude-only" },
          },
        ],
        auth: {},
        api: {
          "openai-completions": withSessionHeader(
            chatStream as never,
            chatStreamSimple as never,
          ) as never,
          "anthropic-messages": withSessionHeader(
            anthropicStream as never,
            anthropicStreamSimple as never,
          ) as never,
        },
      }),
  });

  const captured: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
  const respond = (url: string, init: { headers: HeadersInit; body?: unknown }) => {
    captured.push({
      url,
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>,
    });
    if (url.endsWith("/messages")) return anthropicSseResponse();
    if (url.endsWith("/responses")) return responsesSseResponse();
    return sseResponse([
      JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]);
  };

  // 1. Native Chat and Native Claude on same channel enter their respective factory bindings.
  for (const [modelId, api] of [
    ["native-chat", "openai-completions"],
    ["native-claude", "anthropic-messages"],
  ] as const) {
    const resolved = resolvePiModel(
      {
        providerTypeId: "example:multi-factory",
        api,
        baseUrl: null,
        credential: "sk-multi",
        modelId,
        sessionId: "sess-same-channel",
        fetchImpl: async (url, init) => respond(url, init),
      },
      registry,
    );
    await resolved.models
      .streamSimple(resolved.model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
      .result();
  }
  expect(captured[0]!.url).toBe(`${OFFICIAL_ROOT}/openai/v1/chat/completions`);
  expect(captured[0]!.headers.get("x-opencode-session")).toBe("sess-same-channel");
  expect(captured[0]!.headers.get("x-chat-compat")).toBe("chat-only");
  expect(captured[0]!.headers.get("x-claude-compat")).toBeNull();
  expect(captured[0]!.body.max_tokens).toBe(4_096);

  expect(captured[1]!.url).toBe(`${OFFICIAL_ROOT}/anthropic/v1/messages`);
  expect(captured[1]!.headers.get("x-opencode-session")).toBe("sess-same-channel");
  expect(captured[1]!.headers.get("x-claude-compat")).toBe("claude-only");
  expect(captured[1]!.headers.get("x-chat-compat")).toBeNull();

  // 2. Explicit API override on catalog model: enters factory, uses saved API path, never copies Chat path/headers/compat!
  const overridden = resolvePiModel(
    {
      providerTypeId: "example:multi-factory",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-multi",
      modelId: "native-chat",
      maxTokens: 777,
      sessionId: "sess-override",
      fetchImpl: async (url, init) => respond(url, init),
    },
    registry,
  );
  expect(overridden.model.compat).toBeUndefined();
  await overridden.models
    .streamSimple(overridden.model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
    .result();
  expect(captured[2]!.url).toBe(`${OFFICIAL_ROOT}/anthropic/v1/messages`);
  expect(captured[2]!.headers.get("x-opencode-session")).toBe("sess-override");
  expect(captured[2]!.headers.get("x-chat-compat")).toBeNull();
  expect(captured[2]!.body.max_tokens).toBe(777);

  // 3. Unknown manual model on official root enters factory using channel URL policy.
  const manual = resolvePiModel(
    {
      providerTypeId: "example:multi-factory",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-multi",
      modelId: "manual-unknown-model",
      sessionId: "sess-manual",
      fetchImpl: async (url, init) => respond(url, init),
    },
    registry,
  );
  await manual.models
    .stream(manual.model, { messages: [{ role: "user", content: "Hi", timestamp: 1 }] })
    .result();
  expect(captured[3]!.url).toBe(`${OFFICIAL_ROOT}/anthropic/v1/messages`);
  expect(captured[3]!.headers.get("x-opencode-session")).toBe("sess-manual");

  // 4. Factory omits openai-responses: runs directly via apiBinding without session header or retry on failure.
  let responseAttempts = 0;
  const unsupportedByFactory = resolvePiModel(
    {
      providerTypeId: "example:multi-factory",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk-multi",
      modelId: "native-chat",
      sessionId: "sess-must-not-go-header",
      fetchImpl: async (url, init) => {
        responseAttempts += 1;
        return respond(url, init);
      },
    },
    registry,
  );
  await unsupportedByFactory.models
    .streamSimple(unsupportedByFactory.model, {
      messages: [{ role: "user", content: "Hi", timestamp: 1 }],
    })
    .result();
  expect(responseAttempts).toBe(1);
  expect(captured[4]!.url).toBe(`${OFFICIAL_ROOT}/openai/v1/responses`);
  expect(captured[4]!.headers.get("x-opencode-session")).toBeNull();

  const failingResponses = resolvePiModel(
    {
      providerTypeId: "example:multi-factory",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk-multi",
      modelId: "native-chat",
      fetchImpl: async () => {
        responseAttempts += 1;
        return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      },
    },
    registry,
  );
  const failed = await failingResponses.models
    .streamSimple(failingResponses.model, {
      messages: [{ role: "user", content: "Hi", timestamp: 1 }],
    })
    .result();
  expect(failed.stopReason).toBe("error");
  expect(responseAttempts).toBe(2);

  // 5. Same host but custom path is NOT treated as official root: preserves prefix & never adds session header.
  const customPathSameHost = resolvePiModel(
    {
      providerTypeId: "example:multi-factory",
      api: "openai-completions",
      baseUrl: "https://multi.example.test/custom-gateway",
      credential: "sk-multi",
      modelId: "native-chat",
      sessionId: "sess-never-sent",
      fetchImpl: async (url, init) => respond(url, init),
    },
    registry,
  );
  await customPathSameHost.models
    .streamSimple(customPathSameHost.model, {
      messages: [{ role: "user", content: "Hi", timestamp: 1 }],
    })
    .result();
  expect(captured[5]!.url).toBe(
    "https://multi.example.test/custom-gateway/openai/v1/chat/completions",
  );
  expect(captured[5]!.headers.get("x-opencode-session")).toBeNull();
});

test("Pi uses technical fallbacks and limits saved levels when modelFacts leave the map null", () => {
  const { model: antModel } = resolvePiModel({
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ant",
    modelId: "claude-haiku-4-5",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: null,
      maxTokens: null,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  });
  expect(antModel.contextWindow).toBe(128_000);
  expect(antModel.maxTokens).toBe(8_192);
  expect(antModel.provider).toBe("anthropic");
  expect(antModel.headers?.["anthropic-version"]).toBe("2026-10-21");

  const { model: dsModel } = resolvePiModel({
    providerTypeId: "deepseek",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-ds",
    modelId: "deepseek-v4-pro",
    modelFacts: {
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: null,
      maxTokens: null,
      reasoning: true,
      thinkingLevels: ["low"],
      thinkingLevelMap: null,
    },
  });
  expect(dsModel.contextWindow).toBe(128_000);
  expect(dsModel.maxTokens).toBe(8_192);
  expect(getSupportedThinkingLevels(dsModel)).toEqual(["low"]);
  expect(dsModel.thinkingLevelMap).toEqual({
    off: null,
    minimal: null,
    medium: null,
    high: null,
    xhigh: null,
    max: null,
  });
});

test("Pi adds verified adaptive effort only on the official DeepSeek Messages root", () => {
  const facts: ModelFacts = {
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 1_000_000,
    maxTokens: 384_000,
    reasoning: true,
    thinkingLevels: ["off", "low", "high", "max"],
    thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
  };
  const messages = resolvePiModel({
    providerTypeId: "deepseek",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ds",
    modelId: "deepseek-flash",
    modelFacts: facts,
  });
  expect(messages.model.baseUrl).toBe("https://api.deepseek.com/anthropic");
  expect((messages.model.compat as Record<string, unknown>).forceAdaptiveThinking).toBe(true);
  expect(getSupportedThinkingLevels(messages.model)).toEqual(["off", "low", "high", "max"]);

  const chat = resolvePiModel({
    providerTypeId: "deepseek",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-ds",
    modelId: "deepseek-flash",
    modelFacts: facts,
  });
  const chatCompat = chat.model.compat as Record<string, unknown>;
  expect(chatCompat.thinkingFormat).toBe("deepseek");
  expect(chatCompat.forceAdaptiveThinking).toBeUndefined();

  const custom = resolvePiModel({
    providerTypeId: "deepseek",
    api: "anthropic-messages",
    baseUrl: "https://relay.example.test/v1",
    credential: "sk-ds",
    modelId: "deepseek-flash",
    modelFacts: facts,
  });
  expect(custom.model.compat).toBeUndefined();

  const otherModel = resolvePiModel({
    providerTypeId: "deepseek",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ds",
    modelId: "deepseek-chat",
  });
  expect(
    (otherModel.model.compat as Record<string, unknown> | undefined)?.forceAdaptiveThinking,
  ).toBeUndefined();
});

test("Pi resolves executable levels and row errors on the same effective model", () => {
  const interactions = resolveThinkingModel({
    providerTypeId: "gemini",
    api: "gemini-interactions",
    baseUrl: null,
    modelId: "gemini-3.8-flash",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 8_192,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "none", high: "high" },
    },
  });
  expect(interactions.levels).toEqual(["high"]);

  const pro = resolveThinkingModel({
    providerTypeId: "gemini",
    api: "gemini-interactions",
    baseUrl: null,
    modelId: "gemini-3.1-pro-preview",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 8_192,
      reasoning: true,
      thinkingLevels: ["low", "medium"],
      thinkingLevelMap: { low: "minimal", medium: "high" },
    },
  });
  expect(pro.levels).toEqual(["medium"]);
  expect(typeof pro.levelErrors.low).toBe("string");
});

test("Pi managedSessionHeader strips externally injected session headers on custom roots and sibling channels while keeping caller objects and official factory headers intact", async () => {
  const OFFICIAL_ROOT = "https://managed.example.test/api";
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "example:managed-session",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: OFFICIAL_ROOT,
    catalogProviderId: null,
    usesProviderSession: true,
    managedSessionHeader: "x-example-session",
    createPiProvider: () =>
      createProvider<Api>({
        id: "example:managed-session",
        models: [
          {
            id: "managed-chat",
            name: "Managed Chat",
            api: "openai-completions",
            provider: "example:managed-session",
            baseUrl: `${OFFICIAL_ROOT}/v1`,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 64_000,
            maxTokens: 4_096,
            reasoning: false,
          },
        ],
        auth: {},
        api: {
          "openai-completions": {
            stream: (model, context, options) => {
              const incoming = new Headers(options?.headers as HeadersInit | undefined);
              if (!options?.sessionId || incoming.has("x-example-session")) {
                return chatStream(model as never, context, options);
              }
              return chatStream(model as never, context, {
                ...options,
                headers: { ...options?.headers, "x-example-session": options.sessionId },
              });
            },
            streamSimple: (model, context, options) => {
              const incoming = new Headers(options?.headers as HeadersInit | undefined);
              if (!options?.sessionId || incoming.has("x-example-session")) {
                return chatStreamSimple(model as never, context, options);
              }
              return chatStreamSimple(model as never, context, {
                ...options,
                headers: { ...options?.headers, "x-example-session": options.sessionId },
              });
            },
          },
        },
      }),
  });
  registry.registerProvider({
    id: "example:ordinary",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://ordinary.example.test/v1",
    catalogProviderId: null,
  });

  const captured: Headers[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    captured.push(new Headers(init.headers));
    return sseResponse([
      JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]);
  };

  const callerHeaders = {
    "X-Example-Session": "spoofed-session",
    "X-Caller-Trace": "keep-trace",
  };
  const messages = [{ role: "user" as const, content: "Hi", timestamp: 1 }];

  // 1. Custom non-official root strips managed header in both stream and streamSimple without mutating callerHeaders.
  const customRoute = resolvePiModel(
    {
      providerTypeId: "example:managed-session",
      api: "openai-completions",
      baseUrl: "https://custom-managed.example.test/proxy",
      credential: "sk-managed",
      modelId: "managed-chat",
      sessionId: "task-should-not-forward",
      fetchImpl,
    },
    registry,
  );
  await customRoute.models
    .stream(customRoute.model, { messages }, { headers: callerHeaders })
    .result();
  await customRoute.models
    .streamSimple(customRoute.model, { messages }, { headers: callerHeaders })
    .result();

  expect(callerHeaders).toEqual({
    "X-Example-Session": "spoofed-session",
    "X-Caller-Trace": "keep-trace",
  });
  expect(captured[0]!.get("x-example-session")).toBeNull();
  expect(captured[0]!.get("x-caller-trace")).toBe("keep-trace");
  expect(captured[1]!.get("x-example-session")).toBeNull();
  expect(captured[1]!.get("x-caller-trace")).toBe("keep-trace");

  // 2. Official root strips external spoof so its Pi factory sets the authoritative task session ID.
  const officialRoute = resolvePiModel(
    {
      providerTypeId: "example:managed-session",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-managed",
      modelId: "managed-chat",
      sessionId: "official-task-session",
      fetchImpl,
    },
    registry,
  );
  await officialRoute.models
    .stream(officialRoute.model, { messages }, { headers: callerHeaders })
    .result();
  await officialRoute.models
    .streamSimple(officialRoute.model, { messages }, { headers: callerHeaders })
    .result();
  expect(captured[2]!.get("x-example-session")).toBe("official-task-session");
  expect(captured[2]!.get("x-caller-trace")).toBe("keep-trace");
  expect(captured[3]!.get("x-example-session")).toBe("official-task-session");
  expect(captured[3]!.get("x-caller-trace")).toBe("keep-trace");

  // 3. Another channel in the same registry also strips managedSessionHeader names declared by peer providers.
  const ordinaryRoute = resolvePiModel(
    {
      providerTypeId: "example:ordinary",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-ordinary",
      modelId: "ordinary-chat",
      fetchImpl,
    },
    registry,
  );
  await ordinaryRoute.models
    .streamSimple(ordinaryRoute.model, { messages }, { headers: callerHeaders })
    .result();
  expect(captured[4]!.get("x-example-session")).toBeNull();
  expect(captured[4]!.get("x-caller-trace")).toBe("keep-trace");
});

test("Pi restricts an unlisted model to the saved custom rows it may express", async () => {
  const modelFacts: ModelFacts = {
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: null,
    maxTokens: null,
    reasoning: true,
    thinkingLevels: ["medium"],
    thinkingLevelMap: { medium: "high" },
  };
  const requests: Array<Record<string, unknown>> = [];
  const { model, models } = resolvePiModel({
    providerTypeId: "custom",
    api: "openai-completions",
    baseUrl: "https://relay.example.test/v1",
    credential: "relay-secret",
    modelId: "manual-unlisted",
    modelFacts,
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return sseResponse([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]);
    },
  });
  expect(getSupportedThinkingLevels(model)).toEqual(["medium"]);
  await models
    .streamSimple(
      model,
      { messages: [{ role: "user", content: "Hi", timestamp: 1 }] },
      {
        reasoning: "medium",
      },
    )
    .result();
  expect(requests).toHaveLength(1);
  expect(requests[0]!.reasoning_effort).toBe("high");
});

test("Pi reads the official catalog at most once per resolveThinkingModel call and skips custom roots", () => {
  let openAiCalls = 0;
  let googleCalls = 0;
  let multiNoPiApisCalls = 0;
  let multiPiApisCalls = 0;

  const registry = createAiRegistry();
  registry.registerProvider({
    ...openaiProvider,
    createPiProvider: () => {
      const inner = createOpenAIPiProvider();
      return {
        ...inner,
        getModels: () => {
          openAiCalls += 1;
          return inner.getModels();
        },
      };
    },
  });
  registry.registerProvider({
    ...geminiProvider,
    createPiProvider: () => {
      const inner = createGooglePiProvider();
      return {
        ...inner,
        getModels: () => {
          googleCalls += 1;
          return inner.getModels();
        },
      };
    },
  });

  const multiRoot = "https://multi-snapshot.example.test/hub";
  const multiModels = [
    {
      id: "native-chat",
      name: "Native Chat",
      api: "openai-completions" as const,
      provider: "example:multi-no-pi-apis",
      baseUrl: `${multiRoot}/v1`,
      input: ["text" as const],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 64_000,
      maxTokens: 4_096,
      reasoning: false,
    },
    {
      id: "native-claude",
      name: "Native Claude",
      api: "anthropic-messages" as const,
      provider: "example:multi-no-pi-apis",
      baseUrl: `${multiRoot}/anthropic`,
      input: ["text" as const],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 8_192,
      reasoning: false,
    },
  ];
  const multiBindings = {
    "openai-completions": { stream: chatStream as never, streamSimple: chatStreamSimple as never },
    "anthropic-messages": {
      stream: anthropicStream as never,
      streamSimple: anthropicStreamSimple as never,
    },
  };
  registry.registerProvider({
    id: "example:multi-no-pi-apis",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions", "anthropic-messages", "openai-responses"],
    defaultApi: "openai-completions",
    defaultBaseUrl: multiRoot,
    catalogProviderId: null,
    createPiProvider: () => {
      const inner = createProvider<Api>({
        id: "example:multi-no-pi-apis",
        models: multiModels,
        auth: {},
        api: multiBindings as never,
      });
      return {
        ...inner,
        getModels: () => {
          multiNoPiApisCalls += 1;
          return inner.getModels();
        },
      };
    },
  });
  registry.registerProvider({
    id: "example:multi-with-pi-apis",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions", "anthropic-messages"],
    defaultApi: "openai-completions",
    defaultBaseUrl: multiRoot,
    catalogProviderId: null,
    piApis: ["openai-completions"],
    createPiProvider: () => {
      const inner = createProvider<Api>({
        id: "example:multi-with-pi-apis",
        models: multiModels.map((entry) => ({ ...entry, provider: "example:multi-with-pi-apis" })),
        auth: {},
        api: multiBindings as never,
      });
      return {
        ...inner,
        getModels: () => {
          multiPiApisCalls += 1;
          return inner.getModels();
        },
      };
    },
  });

  const gpt52Facts: ModelFacts = {
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 400_000,
    maxTokens: 128_000,
    reasoning: true,
    thinkingLevels: ["off", "low", "medium", "high", "xhigh"],
    thinkingLevelMap: { off: "none", low: "low", medium: "medium", high: "high", xhigh: "xhigh" },
  };
  const geminiFacts: ModelFacts = {
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 1_000_000,
    maxTokens: 8_192,
    reasoning: true,
    thinkingLevels: ["low", "medium"],
    thinkingLevelMap: { low: "minimal", medium: "high" },
  };

  // Reset counters after registration and modelFacts setup.
  openAiCalls = 0;
  googleCalls = 0;
  multiNoPiApisCalls = 0;
  multiPiApisCalls = 0;

  const officialChat = resolveThinkingModel(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      modelId: "gpt-5.2",
      modelFacts: gpt52Facts,
    },
    registry,
  );
  const officialChatCalls = openAiCalls;

  openAiCalls = 0;
  const officialResponses = resolveThinkingModel(
    {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: null,
      modelId: "gpt-5.2",
      modelFacts: gpt52Facts,
    },
    registry,
  );
  const officialResponsesCalls = openAiCalls;

  openAiCalls = 0;
  const customProxyChat = resolveThinkingModel(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: "https://api.openai.com/custom-proxy",
      modelId: "gpt-5.2",
      modelFacts: gpt52Facts,
    },
    registry,
  );
  const customProxyResponses = resolveThinkingModel(
    {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: "https://api.openai.com/custom-proxy",
      modelId: "gpt-5.2",
      modelFacts: gpt52Facts,
    },
    registry,
  );
  const customProxyCalls = openAiCalls;

  expect({
    officialChatCalls,
    officialResponsesCalls,
    customProxyCalls,
  }).toEqual({
    officialChatCalls: 1,
    officialResponsesCalls: 1,
    customProxyCalls: 0,
  });

  // Official Chat stays on Chat and never inherits the Responses factory binding.
  expect(officialChat.model.api).toBe("openai-completions");
  expect(officialChat.model.baseUrl).toBe("https://api.openai.com/v1");
  expect(officialChat.official).toBeNull();

  // Official Responses enters the Responses factory with the exact Responses catalog entry.
  expect(officialResponses.model.api).toBe("openai-responses");
  expect(officialResponses.model.baseUrl).toBe("https://api.openai.com/v1");
  expect(officialResponses.official).not.toBeNull();
  expect(officialResponses.official?.model?.api).toBe("openai-responses");

  // Custom proxy path under the official host never reads the official catalog or factory.
  expect(customProxyChat.model.api).toBe("openai-completions");
  expect(customProxyChat.model.baseUrl).toBe("https://api.openai.com/custom-proxy");
  expect(customProxyChat.official).toBeNull();
  expect(customProxyResponses.model.api).toBe("openai-responses");
  expect(customProxyResponses.model.baseUrl).toBe("https://api.openai.com/custom-proxy");
  expect(customProxyResponses.official).toBeNull();

  // Not a cross-call global cache: a second resolution on the same model still reads once.
  openAiCalls = 0;
  const secondChat = resolveThinkingModel(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      modelId: "gpt-5.2",
      modelFacts: gpt52Facts,
    },
    registry,
  );
  expect(openAiCalls).toBe(1);
  expect(secondChat.model.api).toBe("openai-completions");
  expect(secondChat.official).toBeNull();

  // Manual/unknown models on the official root read once and preserve factory vs direct binding.
  openAiCalls = 0;
  const manualResponses = resolveThinkingModel(
    {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: null,
      modelId: "manual-unlisted",
    },
    registry,
  );
  expect(openAiCalls).toBe(1);
  expect(manualResponses.model.api).toBe("openai-responses");
  expect(manualResponses.model.baseUrl).toBe("https://api.openai.com/v1");
  expect(manualResponses.official).not.toBeNull();
  expect(manualResponses.official?.model).toBeNull();

  openAiCalls = 0;
  const manualChat = resolveThinkingModel(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      modelId: "manual-unlisted",
    },
    registry,
  );
  expect(openAiCalls).toBe(1);
  expect(manualChat.model.api).toBe("openai-completions");
  expect(manualChat.model.baseUrl).toBe("https://api.openai.com/v1");
  expect(manualChat.official).toBeNull();

  // Multi-API factory without piApis checks the full channel catalog snapshot even for a manual ID.
  const multiManual = resolveThinkingModel(
    {
      providerTypeId: "example:multi-no-pi-apis",
      api: "anthropic-messages",
      baseUrl: null,
      modelId: "manual-multi",
    },
    registry,
  );
  expect(multiNoPiApisCalls).toBe(1);
  expect(multiManual.model.api).toBe("anthropic-messages");
  expect(multiManual.model.baseUrl).toBe(multiRoot);
  expect(multiManual.official).not.toBeNull();
  expect(multiManual.official?.model).toBeNull();

  // Explicit piApis overrides the catalog when deciding whether the factory owns an API.
  const multiOverridden = resolveThinkingModel(
    {
      providerTypeId: "example:multi-with-pi-apis",
      api: "anthropic-messages",
      baseUrl: null,
      modelId: "native-claude",
    },
    registry,
  );
  expect(multiPiApisCalls).toBeLessThanOrEqual(1);
  expect(multiOverridden.model.api).toBe("anthropic-messages");
  expect(multiOverridden.official).toBeNull();

  // Gemini Interactions keeps its read-only GenerateContent catalog constraint with one read.
  const geminiInteractions = resolveThinkingModel(
    {
      providerTypeId: "gemini",
      api: "gemini-interactions",
      baseUrl: null,
      modelId: "gemini-3.1-pro-preview",
      modelFacts: geminiFacts,
    },
    registry,
  );
  expect(googleCalls).toBe(1);
  expect(geminiInteractions.model.api).toBe("gemini-interactions");
  expect(geminiInteractions.model.baseUrl).toBe("https://generativelanguage.googleapis.com");
  expect(geminiInteractions.official).toBeNull();
  expect(geminiInteractions.levels).toEqual(["medium"]);
  expect(typeof geminiInteractions.levelErrors.low).toBe("string");
});

test("Pi official OpenAI Chat requires explicit off -> none basis and never copies cross-API wire fields", () => {
  // chat-latest has thinkingLevelMap: undefined in Pi 1.10.0 (no explicit off -> none basis).
  const chatLatestNative = resolveThinkingModel({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: null,
    modelId: "chat-latest",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 128_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "low", "high"],
      thinkingLevelMap: { low: "low", high: "high" },
    },
  });
  expect(chatLatestNative.levels).toEqual(["low", "high"]);
  expect(typeof chatLatestNative.levelErrors.off).toBe("string");
  expect(chatLatestNative.model.thinkingLevelMap?.off).toBeNull();

  const chatLatestExplicitOff = resolveThinkingModel({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: null,
    modelId: "chat-latest",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 128_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "low"],
      thinkingLevelMap: { off: "none", low: "low" },
    },
  });
  expect(chatLatestExplicitOff.levels).toEqual(["low"]);
  expect(typeof chatLatestExplicitOff.levelErrors.off).toBe("string");

  // gpt-5.2 borrows constraints without copying Responses compat, factory binding, or URL.
  const gpt52Chat = resolveThinkingModel({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: null,
    modelId: "gpt-5.2",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 400_000,
      maxTokens: 128_000,
      reasoning: true,
      thinkingLevels: ["off", "minimal", "medium", "high", "xhigh"],
      thinkingLevelMap: { minimal: "high", medium: "high", high: "max", xhigh: "xhigh" },
    },
  });
  expect(gpt52Chat.official).toBeNull();
  expect(gpt52Chat.model.api).toBe("openai-completions");
  expect(gpt52Chat.model.compat).toBeUndefined();
  expect(gpt52Chat.levels).toEqual(["off", "minimal", "medium", "xhigh"]);
  expect(gpt52Chat.model.thinkingLevelMap).toEqual({
    off: "none",
    minimal: "high",
    low: null,
    medium: "high",
    high: null,
    xhigh: "xhigh",
    max: null,
  });
  expect(typeof gpt52Chat.levelErrors.high).toBe("string");

  // Catalog non-reasoning model (gpt-4o) exposes no levels even when user facts set reasoning=true.
  const gpt4oChat = resolveThinkingModel({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: null,
    modelId: "gpt-4o",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 128_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "none", high: "high" },
    },
  });
  expect(gpt4oChat.levels).toEqual([]);
  expect(typeof gpt4oChat.levelErrors.off).toBe("string");
  expect(typeof gpt4oChat.levelErrors.high).toBe("string");
});
