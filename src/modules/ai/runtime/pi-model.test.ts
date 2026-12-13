import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import type { FetchLike } from "../../../services/http";
import { initializeAiModules } from "../../../app/ai-setup";
import { resolvePiModel } from "./pi-model";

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

test("Pi uses technical fallbacks and omits catalog thinkingLevelMap when saved modelFacts leave them null", () => {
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
  expect(dsModel.thinkingLevelMap).toBeUndefined();
});
