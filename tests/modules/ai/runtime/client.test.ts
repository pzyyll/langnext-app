import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import { expect, open, test } from "nsh/test";
import { anthropicProvider } from "../../../../src/modules/ai/providers/anthropic/definition";
import { customProvider } from "../../../../src/modules/ai/providers/custom/definition";
import { deepseekProvider } from "../../../../src/modules/ai/providers/deepseek/definition";
import { geminiProvider } from "../../../../src/modules/ai/providers/gemini/definition";
import { openaiProvider } from "../../../../src/modules/ai/providers/openai/definition";
import { opencodeGoProvider } from "../../../../src/modules/ai/providers/opencode-go/definition";
import {
  createCatalog,
  type CatalogDeps,
  type CatalogIndex,
  type DownloadedCatalog,
} from "../../../../src/services/models-dev/catalog";
import { ProviderProtocolError } from "../../../../src/modules/ai/contracts/errors";
import { createAiClient, type AiClientInput } from "../../../../src/modules/ai/runtime/client";
import { createJsonHttpClient } from "../../../../src/modules/ai/runtime/http";
import type { FetchLike, HttpResponseLike } from "../../../../src/services/http";
import { createAiRegistry } from "../../../../src/modules/ai/runtime/registry";

function withContentType(response: HttpResponseLike): HttpResponseLike {
  if (response.headers) return response;
  const contentType = response.body ? "text/event-stream" : "application/json";
  return {
    ...response,
    headers: {
      get(name: string) {
        return name.toLowerCase() === "content-type" ? contentType : null;
      },
    },
  };
}

interface Harness {
  client: ReturnType<typeof createAiClient>;
  requests: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    redirect?: string;
  }>;
}

function createHarness(
  fetchImpl?: FetchLike,
  options: { privateFetchImpl?: FetchLike } = {},
): Harness {
  const requests: Harness["requests"] = [];
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "example:provider",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://example.test/v1",
    catalogProviderId: null,
  });

  const capture: FetchLike = async (url, init) => {
    requests.push({
      url,
      method: init.method,
      headers: init.headers,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(init.redirect !== undefined ? { redirect: init.redirect } : {}),
    });
    if (fetchImpl) return withContentType(await fetchImpl(url, init));
    return withContentType({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "model-a" }] }),
    });
  };

  return {
    client: createAiClient({
      registry,
      http: createJsonHttpClient({ fetchImpl: capture }),
      privateHttp: createJsonHttpClient({
        fetchImpl: options.privateFetchImpl ?? capture,
      }),
      fetchImpl: capture,
      privateFetchImpl: options.privateFetchImpl ?? capture,
    }),
    requests,
  };
}

function input(overrides: Partial<AiClientInput> = {}): AiClientInput {
  return {
    providerTypeId: "example:provider",
    api: "openai-completions",
    baseUrl: "https://proxy.example.com/ai/v1/",
    credential: "sk-dummy",
    ...overrides,
  };
}

async function expectClientError(
  run: () => Promise<unknown>,
  expected: { kind: string; message: string; status?: number },
): Promise<void> {
  let caught: unknown = null;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({
    name: "ProviderProtocolError",
    kind: expected.kind,
    message: expected.message,
    ...(expected.status === undefined ? {} : { status: expected.status }),
  });
}

test("ai client: testConnection uses the configured root and the provider default", async () => {
  const harness = createHarness();

  await expect(harness.client.testConnection(input())).resolves.toEqual({ modelCount: 1 });
  expect(harness.requests).toEqual([
    {
      url: "https://proxy.example.com/ai/v1/models",
      method: "GET",
      headers: { Accept: "application/json", Authorization: "Bearer sk-dummy" },
    },
  ]);

  await harness.client.testConnection(input({ baseUrl: null }));
  expect(harness.requests[1]).toEqual({
    url: "https://example.test/v1/models",
    method: "GET",
    headers: { Accept: "application/json", Authorization: "Bearer sk-dummy" },
  });
});

test("ai client: routes model requests through the selected wire API", async () => {
  const harness = createHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: "OK" } }] }),
  }));
  const text = await harness.client.generateText(input(), {
    modelId: "gpt-4.1",
    system: "Sys",
    user: "Hi",
  });

  expect(text).toBe("OK");
  expect(harness.requests).toHaveLength(1);
  expect(harness.requests[0]!.method).toBe("POST");
  expect(harness.requests[0]!.url).toBe("https://proxy.example.com/ai/v1/chat/completions");
  expect(new Headers(harness.requests[0]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-dummy",
  );
});

test("ai client: rejects a protocol the provider does not allow", async () => {
  const harness = createHarness();
  await expectClientError(
    () => harness.client.testConnection(input({ api: "anthropic-messages" })),
    {
      kind: "invalid_request",
      message: t("models.error.unsupportedProtocol"),
    },
  );
  expect(harness.requests).toEqual([]);
});

test("ai client: requires a root when the provider has no default", async () => {
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "example:custom",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: null,
    catalogProviderId: null,
  });
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }),
    }),
  });

  await expectClientError(
    () => client.testConnection(input({ providerTypeId: "example:custom", baseUrl: "   " })),
    { kind: "invalid_request", message: t("models.error.baseUrlRequired") },
  );
});

test("ai client: reports HTTP authentication failures", async () => {
  const harness = createHarness(async () => ({ ok: false, status: 401, json: async () => ({}) }));
  await expectClientError(() => harness.client.testConnection(input()), {
    kind: "auth",
    message: t("protocol.error.auth", { status: 401 }),
    status: 401,
  });

  const forbidden = createHarness(async () => ({ ok: false, status: 403, json: async () => ({}) }));
  await expectClientError(() => forbidden.client.testConnection(input()), {
    kind: "auth",
    message: t("protocol.error.auth", { status: 403 }),
    status: 403,
  });
});

test("ai client: reports rate limiting and server failures", async () => {
  const limited = createHarness(async () => ({ ok: false, status: 429, json: async () => ({}) }));
  await expectClientError(() => limited.client.testConnection(input()), {
    kind: "rate_limited",
    message: t("protocol.error.rateLimited", { status: 429 }),
    status: 429,
  });

  const broken = createHarness(async () => ({ ok: false, status: 500, json: async () => ({}) }));
  await expectClientError(() => broken.client.testConnection(input()), {
    kind: "server",
    message: t("protocol.error.server", { status: 500 }),
    status: 500,
  });

  const rejected = createHarness(async () => ({ ok: false, status: 418, json: async () => ({}) }));
  await expectClientError(() => rejected.client.testConnection(input()), {
    kind: "invalid_request",
    message: t("protocol.error.rejected", { status: 418 }),
    status: 418,
  });
});

test("ai client: rejects an unreadable body and an unexpected shape", async () => {
  const unreadable = createHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new Error("not json");
    },
  }));
  await expectClientError(() => unreadable.client.testConnection(input()), {
    kind: "invalid_response",
    message: t("protocol.error.unreadable"),
  });

  const wrongShape = createHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => [],
  }));
  await expectClientError(() => wrongShape.client.testConnection(input()), {
    kind: "invalid_response",
    message: t("protocol.error.unexpectedShape"),
  });
});

test("ai client: reports network failures", async () => {
  const harness = createHarness(async () => {
    throw new Error("offline");
  });
  await expectClientError(() => harness.client.testConnection(input()), {
    kind: "network",
    message: t("protocol.error.network", { detail: "offline" }),
  });
});

test("ai client: times out a pending request", async () => {
  const harness = createHarness(
    (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  await expectClientError(() => harness.client.testConnection(input(), { timeoutMs: 5 }), {
    kind: "timeout",
    message: t("protocol.error.timeout"),
  });
});

test("ai client: cancels an external request", async () => {
  const harness = createHarness();
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await expectClientError(
    () => harness.client.testConnection(input(), { signal: alreadyAborted.signal }),
    { kind: "cancelled", message: t("protocol.error.cancelled") },
  );
  expect(harness.requests).toEqual([]);

  const pending = createHarness(
    (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  );
  const controller = new AbortController();
  const call = pending.client.testConnection(input(), { signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 1));
  controller.abort();
  await expectClientError(() => call, {
    kind: "cancelled",
    message: t("protocol.error.cancelled"),
  });
});
function registerBuiltIns(registry: ReturnType<typeof createAiRegistry>): void {
  registry.registerProvider(openaiProvider);
  registry.registerProvider(geminiProvider);
  registry.registerProvider(anthropicProvider);
  registry.registerProvider(deepseekProvider);
  registry.registerProvider(opencodeGoProvider);
  registry.registerProvider(customProvider);
}

function createBuiltInHarness(
  fetchImpl?: FetchLike,
  loadCatalog?: () => Promise<CatalogIndex | null>,
): Harness {
  const requests: Harness["requests"] = [];
  const registry = createAiRegistry();
  registerBuiltIns(registry);
  const capture: FetchLike = async (url, init) => {
    requests.push({
      url,
      method: init.method,
      headers: init.headers,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(init.redirect !== undefined ? { redirect: init.redirect } : {}),
    });
    if (fetchImpl) return withContentType(await fetchImpl(url, init));
    return withContentType({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "model-a" }] }),
    });
  };
  return {
    client: createAiClient({
      registry,
      http: createJsonHttpClient({ fetchImpl: capture }),
      loadCatalog,
      fetchImpl: capture,
    }),
    requests,
  };
}

test("ai client: DeepSeek catalog stays shared with Messages selected", async () => {
  const harness = createBuiltInHarness();

  const result = await harness.client.testConnection({
    providerTypeId: "deepseek",
    api: "anthropic-messages",
    baseUrl: "https://proxy.example.com/deepseek",
    credential: "sk-ds-dummy",
  });

  expect(result).toEqual({ modelCount: 1 });
  expect(harness.requests).toEqual([
    {
      url: "https://proxy.example.com/deepseek/models",
      method: "GET",
      headers: { Accept: "application/json", Authorization: "Bearer sk-ds-dummy" },
    },
  ]);
});

test("ai client: DeepSeek Messages preserves its proxy origin", async () => {
  const harness = createBuiltInHarness(async () => anthropicSse("Bonjour"));

  const urls = [
    "https://proxy.example.com/deepseek",
    "https://proxy.example.com/deepseek/v1",
    "https://proxy.example.com/deepseek/anthropic",
    "https://proxy.example.com/deepseek/anthropic/v1",
  ];
  for (const [index, baseUrl] of urls.entries()) {
    const text = await harness.client.generateText(
      {
        providerTypeId: "deepseek",
        api: "anthropic-messages",
        baseUrl,
        credential: "sk-ds-dummy",
      },
      { modelId: "deepseek-chat", system: "Sys", user: "Hi" },
    );
    expect(text).toBe("Bonjour");
    const request = harness.requests[index]!;
    expect(request.url).toBe("https://proxy.example.com/deepseek/anthropic/v1/messages");
    const headers = new Headers(request.headers as HeadersInit);
    expect(headers.get("x-api-key")).toBe("sk-ds-dummy");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
  }
});

test("ai client: provider policy sets defaults, fixed choices, and real roots", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (url.endsWith("/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "model-a" }] }) };
    }
    if (url.includes("/responses")) return responsesSse("Bonjour");
    if (url.includes("/interactions")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Bonjour" }] }],
        }),
      };
    }
    if (url.includes(":streamGenerateContent")) return geminiSse("Bonjour");
    return anthropicSse("Bonjour");
  });
  const registry = createAiRegistry();
  registerBuiltIns(registry);

  expect(registry.getProvider("openai").defaultApi).toBe("openai-responses");
  expect(registry.getProvider("gemini").supportedApis).toEqual([
    "gemini-interactions",
    "google-generative-ai",
  ]);
  expect(registry.getProvider("anthropic").supportedApis).toEqual(["anthropic-messages"]);
  expect(registry.getProvider("custom").defaultBaseUrl).toBeNull();
  expect(registry.getProvider("custom").supportedApis).toEqual([
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "gemini-interactions",
    "google-generative-ai",
  ]);
  expect(registry.getProvider("gemini").catalogProviderId).toBe("google");

  await harness.client.generateText(
    { providerTypeId: "openai", api: "openai-responses", baseUrl: null, credential: "sk" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[0]!.url).toBe("https://api.openai.com/v1/responses");

  await harness.client.generateText(
    {
      providerTypeId: "gemini",
      api: "gemini-interactions",
      baseUrl: null,
      credential: "AIza",
    },
    { modelId: "gemini-3.8-flash", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[1]!.url).toBe(
    "https://generativelanguage.googleapis.com/v1/interactions",
  );
  const interactionsHeaders = new Headers(harness.requests[1]!.headers as HeadersInit);
  expect(interactionsHeaders.get("x-goog-api-key")).toBe("AIza");
  expect(interactionsHeaders.get("api-revision")).toBe("2026-05-20");

  await harness.client.generateText(
    {
      providerTypeId: "gemini",
      api: "gemini-interactions",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza",
    },
    { modelId: "gemini-3.8-flash", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[2]!.url).toBe("https://proxy.example.com/gemini/v1/interactions");

  await harness.client.generateText(
    {
      providerTypeId: "gemini",
      api: "google-generative-ai",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza",
    },
    { modelId: "gemini-2.5-flash", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[3]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
  );
  expect(new Headers(harness.requests[3]!.headers as HeadersInit).get("x-goog-api-key")).toBe(
    "AIza",
  );

  await harness.client.generateText(
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
    },
    { modelId: "claude-sonnet-4", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[4]!.url).toBe("https://api.anthropic.com/v1/messages");
  expect(new Headers(harness.requests[4]!.headers as HeadersInit).get("anthropic-version")).toBe(
    "2026-10-21",
  );

  await harness.client.testConnection({
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ant",
  });
  expect(harness.requests[5]!.url).toBe("https://api.anthropic.com/v1/models");
  expect(new Headers(harness.requests[5]!.headers as HeadersInit).get("anthropic-version")).toBe(
    "2026-10-21",
  );
});

test("ai client: a disallowed protocol rejects even for fixed-catalog discovery", async () => {
  const harness = createBuiltInHarness();
  await expectClientError(
    () =>
      harness.client.testConnection({
        providerTypeId: "deepseek",
        api: "gemini-interactions",
        baseUrl: "https://proxy.example.com/deepseek",
        credential: "sk-ds-dummy",
      }),
    { kind: "invalid_request", message: t("models.error.unsupportedProtocol") },
  );
  expect(harness.requests).toEqual([]);
});

test("ai client: Custom has no default root", async () => {
  const harness = createBuiltInHarness();
  await expectClientError(
    () =>
      harness.client.testConnection({
        providerTypeId: "custom",
        api: "openai-completions",
        baseUrl: "  ",
        credential: "sk",
      }),
    { kind: "invalid_request", message: t("models.error.baseUrlRequired") },
  );
  expect(harness.requests).toEqual([]);
});

test("ai client: provider root policy cannot switch the configured origin", async () => {
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "example:redirect",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://example.test/v1",
    catalogProviderId: null,
    resolveBaseUrl: () => "https://elsewhere.example.com/v1",
  });
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }),
    }),
  });

  await expectClientError(
    () =>
      client.testConnection({
        providerTypeId: "example:redirect",
        api: "openai-completions",
        baseUrl: "https://proxy.example.com/v1",
        credential: "sk",
      }),
    { kind: "invalid_request", message: t("ai.error.providerOriginChanged") },
  );
});
const DAY_MS = 24 * 60 * 60 * 1000;

function catalogBoundary(
  options: {
    body?: Record<string, unknown>;
    fail?: boolean;
    downloaded?: DownloadedCatalog | null;
    snapshot?: Record<string, unknown>;
  } = {},
): () => Promise<CatalogIndex | null> {
  const deps: Partial<CatalogDeps> = {
    now: () => 1_000_000,
    readDownloadedCatalog: async () => options.downloaded ?? null,
    writeDownloadedCatalog: async () => {},
    fetchCatalog: async () => {
      if (options.fail) throw new Error("offline");
      return JSON.stringify(options.body ?? {});
    },
    readBundledCatalog: async () => JSON.stringify(options.snapshot ?? {}),
  };
  const catalog = createCatalog(deps);
  return () => catalog.load();
}

/** A bundled snapshot entry that differs from the heuristic it replaced. */
const GEMINI_SNAPSHOT = {
  "google/gemini-2.5-flash": {
    modalities: { input: ["text", "image"] },
    limit: { context: 262_144, output: 32_768 },
  },
};

const GEMINI_CATALOG = {
  "google/gemini-2.5-flash": {
    modalities: { input: ["text", "image", "pdf", "video"] },
    limit: { context: 1_048_576, output: 65_536 },
  },
  "other/gemini-2.5-flash": {
    modalities: { input: ["text"] },
    limit: { context: 8_000, output: 1_000 },
  },
};

const geminiDiscoveryInput: AiClientInput = {
  providerTypeId: "gemini",
  api: "gemini-interactions",
  baseUrl: "https://proxy.example.com/gemini",
  credential: "AIza-dummy",
};

function geminiListing(fetchImpl?: FetchLike): FetchLike {
  return (
    fetchImpl ??
    (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "models/gemini-2.5-flash" }] }),
    }))
  );
}

test("ai client: discovery uses the provider catalog mapping", async () => {
  const harness = createBuiltInHarness(
    geminiListing(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        models: [{ name: "models/gemini-2.5-flash", inputTokenLimit: 500_000 }],
      }),
    })),
    catalogBoundary({ body: GEMINI_CATALOG }),
  );

  const models = await harness.client.discoverModels(geminiDiscoveryInput);

  expect(harness.requests[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models?key=AIza-dummy",
  );
  expect(models).toEqual([
    {
      modelKey: "gemini-2.5-flash",
      displayName: null,
      // The endpoint reports the deployment limit; the catalog fills what it omits.
      contextLimit: 1_048_576,
      maxTokens: 65_536,
      capabilities: { text: true, image: true, pdf: false, video: false },
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
      thinkingLevelMap: null,
    },
  ]);
});

test("ai client: discovery falls back when the catalog is unavailable", async () => {
  const offline = createBuiltInHarness(
    geminiListing(),
    catalogBoundary({ fail: true, snapshot: GEMINI_SNAPSHOT }),
  );
  const offlineModels = await offline.client.discoverModels(geminiDiscoveryInput);
  expect(offlineModels).toEqual([
    {
      modelKey: "gemini-2.5-flash",
      displayName: null,
      // The bundled snapshot answers when the network and the download do not.
      contextLimit: 1_048_576,
      maxTokens: 65_536,
      capabilities: { text: true, image: true, pdf: false, video: false },
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
      thinkingLevelMap: null,
    },
  ]);

  const staleDownload: DownloadedCatalog = {
    fetchedAt: 1_000_000 - DAY_MS,
    body: JSON.stringify({
      "google/gemini-2.5-flash": {
        modalities: { input: ["text", "image", "pdf"] },
        limit: { context: 1_048_576, output: 65_536 },
      },
    }),
  };
  const stale = createBuiltInHarness(
    geminiListing(),
    catalogBoundary({ fail: true, downloaded: staleDownload }),
  );
  const staleModels = await stale.client.discoverModels(geminiDiscoveryInput);
  expect(staleModels).toEqual([
    {
      modelKey: "gemini-2.5-flash",
      displayName: null,
      contextLimit: 1_048_576,
      maxTokens: 65_536,
      capabilities: { text: true, image: true, pdf: false, video: false },
      reasoning: true,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
      thinkingLevelMap: null,
    },
  ]);
});

test("ai client: a model the catalog does not describe keeps text only", async () => {
  const harness = createBuiltInHarness(
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "models/claude-3-5-unknown" }] }),
    }),
    catalogBoundary({ fail: true }),
  );

  const models = await harness.client.discoverModels(geminiDiscoveryInput);
  expect(models).toEqual([
    {
      modelKey: "claude-3-5-unknown",
      displayName: null,
      contextLimit: null,
      maxTokens: null,
      capabilities: { text: true, image: false, pdf: false, video: false },
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  ]);
});

test("ai client: a manual model resolves best-effort catalog facts", async () => {
  const harness = createBuiltInHarness(undefined, catalogBoundary({ body: GEMINI_CATALOG }));

  expect(
    await harness.client.resolveModelFacts({
      providerTypeId: "gemini",
      modelKey: "gemini-2.5-flash",
    }),
  ).toEqual({
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 1_048_576,
    maxTokens: 65_536,
    reasoning: true,
    thinkingLevels: ["off", "minimal", "low", "medium", "high"],
    thinkingLevelMap: null,
  });

  expect(
    await harness.client.resolveModelFacts({ providerTypeId: "gemini", modelKey: "unknown-model" }),
  ).toBeNull();
});

test("ai client: cancellation after metadata prevents a result", async () => {
  let release: () => void = () => {};
  const pendingCatalog = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  const harness = createBuiltInHarness(
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "models/unknown-model" }] }),
    }),
    () => pendingCatalog,
  );

  const controller = new AbortController();
  const call = harness.client.discoverModels(geminiDiscoveryInput, {
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 1));
  controller.abort();
  release();

  await expect(call).rejects.toMatchObject({
    kind: "cancelled",
    message: t("protocol.error.cancelled"),
  });
});

test("provider routing: OpenAI Chat Completions catalog and model targets preserve prefix", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (url.endsWith("/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "gpt-4.1" }] }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "Bonjour" } }] }),
    };
  });

  await harness.client.discoverModels({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: "https://proxy.example.com/openai/v1/",
    credential: "sk-dummy",
  });
  expect(harness.requests[0]!.method).toBe("GET");
  expect(harness.requests[0]!.url).toBe("https://proxy.example.com/openai/v1/models");
  expect(new Headers(harness.requests[0]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-dummy",
  );

  await harness.client.generateText(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: "https://proxy.example.com/openai/v1",
      credential: "sk-dummy",
    },
    { modelId: "gpt-4.1", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[1]!.method).toBe("POST");
  expect(harness.requests[1]!.url).toBe("https://proxy.example.com/openai/v1/chat/completions");
  expect(new Headers(harness.requests[1]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-dummy",
  );
});

test("provider routing: OpenAI Responses catalog and model targets preserve prefix", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (url.endsWith("/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "gpt-4.1" }] }) };
    }
    return responsesSse("Bonjour");
  });

  await harness.client.discoverModels({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk-dummy",
  });
  expect(harness.requests[0]!.method).toBe("GET");
  expect(harness.requests[0]!.url).toBe("https://api.openai.com/v1/models");
  expect(new Headers(harness.requests[0]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-dummy",
  );

  await harness.client.generateText(
    {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: "https://gateway.example.com/ai/v1",
      credential: "sk-dummy",
    },
    { modelId: "gpt-4.1", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[1]!.method).toBe("POST");
  expect(harness.requests[1]!.url).toBe("https://gateway.example.com/ai/v1/responses");
  expect(new Headers(harness.requests[1]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-dummy",
  );
});

test("provider routing: Anthropic Messages catalog and model targets preserve prefix", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (url.endsWith("/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: "claude-sonnet-4-20250514" }] }),
      };
    }
    return anthropicSse("Bonjour");
  });

  await harness.client.discoverModels({
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: "https://proxy.example.com/claude/v1",
    credential: "sk-ant-dummy",
  });
  expect(harness.requests[0]!.method).toBe("GET");
  expect(harness.requests[0]!.url).toBe("https://proxy.example.com/claude/v1/models");
  const catalogHeaders = new Headers(harness.requests[0]!.headers as HeadersInit);
  expect(catalogHeaders.get("x-api-key")).toBe("sk-ant-dummy");
  expect(catalogHeaders.get("anthropic-version")).toBe("2023-06-01");

  for (const [index, baseUrl] of [
    "https://proxy.example.com/claude",
    "https://proxy.example.com/claude/v1",
  ].entries()) {
    await harness.client.generateText(
      {
        providerTypeId: "anthropic",
        api: "anthropic-messages",
        baseUrl,
        credential: "sk-ant-dummy",
      },
      { modelId: "claude-sonnet-4-20250514", system: "Sys", user: "Hi" },
    );
    const request = harness.requests[1 + index]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://proxy.example.com/claude/v1/messages");
    const headers = new Headers(request.headers as HeadersInit);
    expect(headers.get("x-api-key")).toBe("sk-ant-dummy");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
  }
});

test("provider routing: Gemini catalog and GenerateContent targets preserve prefix", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (url.includes("/v1beta/models?")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ models: [{ name: "models/gemini-2.5-flash" }] }),
      };
    }
    return geminiSse("Bonjour");
  });

  await harness.client.discoverModels({
    providerTypeId: "gemini",
    api: "gemini-interactions",
    baseUrl: "https://proxy.example.com/gemini/v1beta",
    credential: "AIza-dummy",
  });
  expect(harness.requests[0]!.method).toBe("GET");
  expect(harness.requests[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models?key=AIza-dummy",
  );

  for (const [index, baseUrl] of [
    "https://proxy.example.com/gemini",
    "https://proxy.example.com/gemini/v1beta",
  ].entries()) {
    await harness.client.generateText(
      {
        providerTypeId: "custom",
        api: "google-generative-ai",
        baseUrl,
        credential: "AIza-dummy",
      },
      { modelId: "gemini-2.5-flash", system: "Sys", user: "Hi" },
    );
    expect(harness.requests[1 + index]!.method).toBe("POST");
    expect(harness.requests[1 + index]!.url).toBe(
      "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    expect(
      new Headers(harness.requests[1 + index]!.headers as HeadersInit).get("x-goog-api-key"),
    ).toBe("AIza-dummy");
  }
});

test("provider routing: DeepSeek shares GET /models and routes Messages to /anthropic/v1/messages", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (url.endsWith("/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "deepseek-chat" }] }) };
    }
    if (url.includes("/responses")) return responsesSse("Bonjour");
    return anthropicSse("Bonjour");
  });

  await harness.client.testConnection({
    providerTypeId: "deepseek",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ds-dummy",
  });
  expect(harness.requests[0]!.method).toBe("GET");
  expect(harness.requests[0]!.url).toBe("https://api.deepseek.com/models");
  expect(new Headers(harness.requests[0]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-ds-dummy",
  );

  await harness.client.generateText(
    {
      providerTypeId: "deepseek",
      api: "anthropic-messages",
      baseUrl: "https://proxy.example.com/deepseek",
      credential: "sk-ds-dummy",
    },
    { modelId: "deepseek-chat", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[1]!.method).toBe("POST");
  expect(harness.requests[1]!.url).toBe("https://proxy.example.com/deepseek/anthropic/v1/messages");
  const messagesHeaders = new Headers(harness.requests[1]!.headers as HeadersInit);
  expect(messagesHeaders.get("x-api-key")).toBe("sk-ds-dummy");
  expect(messagesHeaders.get("anthropic-version")).toBe("2023-06-01");

  await harness.client.generateText(
    {
      providerTypeId: "deepseek",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk-ds-dummy",
    },
    { modelId: "deepseek-reasoner", system: "Sys", user: "Hi" },
  );
  expect(harness.requests[2]!.method).toBe("POST");
  expect(harness.requests[2]!.url).toBe("https://api.deepseek.com/responses");
  expect(new Headers(harness.requests[2]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-ds-dummy",
  );
});

test("provider routing: Custom without base URL and blank model IDs reject before any HTTP request", async () => {
  const harness = createBuiltInHarness();

  await expectClientError(
    () =>
      harness.client.discoverModels({
        providerTypeId: "custom",
        api: "openai-completions",
        baseUrl: "   ",
        credential: "sk-dummy",
      }),
    { kind: "invalid_request", message: t("models.error.baseUrlRequired") },
  );
  await expectClientError(
    () =>
      harness.client.generateText(
        {
          providerTypeId: "custom",
          api: "openai-completions",
          baseUrl: "   ",
          credential: "sk-dummy",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hi" },
      ),
    { kind: "invalid_request", message: t("models.error.baseUrlRequired") },
  );

  for (const api of [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "gemini-interactions",
    "google-generative-ai",
  ] as const) {
    await expectClientError(
      () =>
        harness.client.generateText(
          {
            providerTypeId: "custom",
            api,
            baseUrl: "https://proxy.example.com/v1",
            credential: "sk-dummy",
          },
          { modelId: "   ", system: "Sys", user: "Hi" },
        ),
      { kind: "invalid_request", message: t("models.error.modelIdRequired") },
    );
  }
  expect(harness.requests).toEqual([]);
});

test("discovery: one remote strategy serves multiple generation APIs and never falls back to builtin on failure", async () => {
  const dsHarness = createBuiltInHarness(async (url) => {
    if (url.endsWith("/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: "deepseek-chat" }] }),
      };
    }
    return anthropicSse("Bonjour");
  });

  const dsModels = await dsHarness.client.discoverModels({
    providerTypeId: "deepseek",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ds",
  });
  expect(dsModels.map((m) => m.modelKey)).toEqual(["deepseek-chat"]);
  const dsText = await dsHarness.client.generateText(
    {
      providerTypeId: "deepseek",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ds",
    },
    { modelId: "deepseek-chat", system: "Sys", user: "Hi" },
  );
  expect(dsText).toBe("Bonjour");
  expect(dsHarness.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
    "GET https://api.deepseek.com/models",
    "POST https://api.deepseek.com/anthropic/v1/messages",
  ]);

  const customHarness = createBuiltInHarness(async (url) => {
    if (url.includes("/v1beta/models")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "models/gem" }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "custom-a" }] }) };
  });
  await customHarness.client.discoverModels({
    providerTypeId: "custom",
    api: "openai-responses",
    baseUrl: "https://relay.example.test/v1",
    credential: "sk",
  });
  await customHarness.client.discoverModels({
    providerTypeId: "custom",
    api: "anthropic-messages",
    baseUrl: "https://relay.example.test",
    credential: "sk-ant",
  });
  await customHarness.client.discoverModels({
    providerTypeId: "custom",
    api: "gemini-interactions",
    baseUrl: "https://relay.example.test",
    credential: "AIza",
  });
  expect(customHarness.requests.map((r) => r.url)).toEqual([
    "https://relay.example.test/v1/models",
    "https://relay.example.test/v1/models",
    "https://relay.example.test/v1beta/models?key=AIza",
  ]);

  const failingOpenAI = createBuiltInHarness(async () => ({
    ok: false,
    status: 500,
    json: async () => ({ error: "down" }),
  }));
  await expectClientError(
    () =>
      failingOpenAI.client.discoverModels({
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: null,
        credential: "sk",
      }),
    { kind: "server", message: t("protocol.error.server", { status: 500 }) },
  );
});

test("discovery: builtin catalog mode returns chat models with zero HTTP and rejects testConnection", async () => {
  const requests: string[] = [];
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "example:builtin",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions", "anthropic-messages"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://builtin.example.test/go",
    catalogProviderId: null,
    discovery: {
      kind: "builtin",
      getModels: () => [
        {
          id: "builtin-chat",
          name: "Builtin Chat",
          api: "openai-completions",
          provider: "example:builtin",
          baseUrl: "https://builtin.example.test/go/openai/v1",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 64_000,
          maxTokens: 4_096,
          reasoning: false,
        },
        {
          id: "builtin-claude",
          name: "Builtin Claude",
          api: "anthropic-messages",
          provider: "example:builtin",
          baseUrl: "https://builtin.example.test/go/anthropic",
          input: ["text", "image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 200_000,
          maxTokens: 8_192,
          reasoning: true,
        },
        {
          id: "unsupported-api-chat",
          name: "Excluded Api",
          api: "openai-responses",
          provider: "example:builtin",
          baseUrl: "https://builtin.example.test/go/openai/v1",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 64_000,
          maxTokens: 4_096,
          reasoning: false,
        },
        {
          id: "unintegrated-bedrock-chat",
          name: "Bedrock Chat",
          api: "bedrock-converse-stream",
          provider: "example:builtin",
          baseUrl: "https://builtin.example.test",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 64_000,
          maxTokens: 4_096,
          reasoning: false,
        },
        {
          id: "builtin-classifier",
          type: "classifier",
          name: "Classifier",
          api: "typesafe-system-one",
          provider: "example:builtin",
          baseUrl: "https://builtin.example.test",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 8_192,
        },
        {
          id: "builtin-image",
          type: "image",
          name: "Image Gen",
          api: "openai-images",
          provider: "example:builtin",
          baseUrl: "https://builtin.example.test",
          input: ["text"],
          output: ["image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    },
  });

  const fetchImpl: FetchLike = async (url) => {
    requests.push(url);
    throw new Error(`unexpected request: ${url}`);
  };
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({ fetchImpl }),
    fetchImpl,
  });

  const discovered = await client.discoverModels({
    providerTypeId: "example:builtin",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-dummy",
  });
  expect(requests).toEqual([]);
  expect(discovered.map((m) => m.modelKey)).toEqual(["builtin-chat", "builtin-claude"]);
  expect(discovered[0]).toMatchObject({
    modelKey: "builtin-chat",
    displayName: "Builtin Chat",
    contextLimit: 64_000,
    maxTokens: 4_096,
    capabilities: { text: true, image: false, pdf: false, video: false },
    reasoning: false,
  });
  expect(discovered[1]).toMatchObject({
    modelKey: "builtin-claude",
    displayName: "Builtin Claude",
    contextLimit: 200_000,
    maxTokens: 8_192,
    capabilities: { text: true, image: true, pdf: false, video: false },
    reasoning: true,
  });

  await expectClientError(
    () =>
      client.testConnection({
        providerTypeId: "example:builtin",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk-dummy",
      }),
    { kind: "invalid_request", message: t("models.error.builtinTestUnsupported") },
  );
  expect(requests).toEqual([]);
});

test("text generation: Chat Completions returns Bonjour from model endpoint", async () => {
  const harness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: "Bonjour" } }],
    }),
  }));

  const text = await harness.client.generateText(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: "https://proxy.example.com/openai/v1",
      credential: "sk-dummy",
    },
    {
      modelId: "gpt-4.1",
      system: "Translate to French",
      user: "Hello",
      temperature: 0.2,
      maxOutputTokens: 256,
    },
  );

  expect(text).toBe("Bonjour");
  expect(harness.requests).toHaveLength(1);
  expect(harness.requests[0]!.method).toBe("POST");
  expect(harness.requests[0]!.url).toBe("https://proxy.example.com/openai/v1/chat/completions");
  expect(JSON.parse(harness.requests[0]!.body!)).toEqual({
    model: "gpt-4.1",
    messages: [
      { role: "system", content: "Translate to French" },
      { role: "user", content: "Hello" },
    ],
    stream: true,
    stream_options: { include_usage: true },
    store: false,
    temperature: 0.2,
    max_completion_tokens: 256,
  });
});

function responsesSse(text: string): HttpResponseLike {
  const item = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    status: "completed",
    phase: "final_answer",
    content: [{ type: "output_text", text }],
  };
  const events = [
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    },
    { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id: "resp_1",
        status: "completed",
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ];
  return rawResponsesSse(events);
}

function rawResponsesSse(events: Array<Record<string, unknown>>): HttpResponseLike {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        const newline = String.fromCharCode(10);
        const raw = events
          .map(
            (event) =>
              `event: ${event.type}${newline}data: ${JSON.stringify(event)}${newline}${newline}`,
          )
          .join("");
        controller.enqueue(new TextEncoder().encode(raw));
        controller.close();
      },
    }),
    json: async () => ({}),
  };
}

function anthropicSse(text: string): HttpResponseLike {
  return rawResponsesSse([
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "deepseek-chat",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]);
}

function geminiSse(text: string): HttpResponseLike {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: sseBody([
      JSON.stringify({
        candidates: [{ content: { parts: [{ text }], role: "model" }, index: 0 }],
      }),
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: "" }], role: "model" },
            finishReason: "STOP",
            index: 0,
          },
        ],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      }),
    ]),
  };
}
test("text generation: preserves provider root policy, credential header, and model API override across all protocols", async () => {
  const responses: Array<Record<string, unknown> | null> = [
    null,
    { content: [{ type: "text", text: "Bonjour" }] },
    {
      status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text: "Bonjour" }] }],
    },
  ];
  let index = 0;
  const harness = createBuiltInHarness(async () => {
    const body = responses[index];
    index += 1;
    if (body === null) return responsesSse("Bonjour");
    if (index === 2) return anthropicSse("Bonjour");
    return { ok: true, status: 200, json: async () => body ?? {} };
  });

  let openaiResp = "";
  try {
    openaiResp = await harness.client.generateText(
      {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: null,
        credential: "sk-oai",
      },
      { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
    );
  } catch (error) {
    throw new Error(`${String(error)} body=${JSON.stringify(harness.requests[0]?.body)}`);
  }
  expect(openaiResp).toBe("Bonjour");
  expect(harness.requests[0]!.url).toBe("https://api.openai.com/v1/responses");
  expect(new Headers(harness.requests[0]!.headers as HeadersInit).get("authorization")).toBe(
    "Bearer sk-oai",
  );

  const deepseekMessages = await harness.client.generateText(
    {
      providerTypeId: "deepseek",
      api: "anthropic-messages",
      baseUrl: "https://proxy.example.com/deepseek",
      credential: "sk-ds",
    },
    { modelId: "deepseek-chat", system: "Sys", user: "Hello", maxOutputTokens: 500 },
  );
  expect(deepseekMessages).toBe("Bonjour");
  expect(harness.requests[1]!.url).toBe("https://proxy.example.com/deepseek/anthropic/v1/messages");
  expect(new Headers(harness.requests[1]!.headers as HeadersInit).get("x-api-key")).toBe("sk-ds");
  expect(JSON.parse(harness.requests[1]!.body!)).toMatchObject({ max_tokens: 500 });

  const geminiText = await harness.client.generateText(
    {
      providerTypeId: "gemini",
      api: "gemini-interactions",
      baseUrl: null,
      credential: "AIza-gem",
    },
    { modelId: "gemini-2.5-flash", system: "Sys", user: "Hello" },
  );
  expect(geminiText).toBe("Bonjour");
  expect(harness.requests[2]!.url).toBe(
    "https://generativelanguage.googleapis.com/v1/interactions",
  );
  const geminiHeaders = new Headers(harness.requests[2]!.headers as HeadersInit);
  expect(geminiHeaders.get("x-goog-api-key")).toBe("AIza-gem");
  expect(geminiHeaders.get("api-revision")).toBe("2026-05-20");
});

test("text generation: keeps abort and timeout active through slow response parsing", async () => {
  const slowAbort = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: () => new Promise(() => {}),
  }));
  const controller = new AbortController();
  const abortedCall = slowAbort.client.generateText(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk",
    },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
    { signal: controller.signal },
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  controller.abort();
  await expectClientError(() => abortedCall, {
    kind: "cancelled",
    message: t("protocol.error.cancelled"),
  });

  const slowTimeout = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: () => new Promise(() => {}),
  }));
  await expectClientError(
    () =>
      slowTimeout.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
        { timeoutMs: 10 },
      ),
    {
      kind: "timeout",
      message: t("protocol.error.timeout"),
    },
  );
});

test("text generation: surfaces JSON rejection, HTTP 401, and HTTP 429 without leaking URLs or tokens", async () => {
  const unreadable = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new Error("bad json");
    },
  }));
  await expectClientError(
    () =>
      unreadable.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk-secret",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
      ),
    { kind: "invalid_response", message: t("protocol.error.unreadable") },
  );

  const authFail = createBuiltInHarness(async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: { message: "bad token sk-secret-token" } }),
  }));
  await expectClientError(
    () =>
      authFail.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk-secret-token",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
      ),
    { kind: "auth", message: t("protocol.error.auth", { status: 401 }), status: 401 },
  );

  const rateLimited = createBuiltInHarness(async () => ({
    ok: false,
    status: 429,
    json: async () => ({ error: { message: "slow down" } }),
  }));
  await expectClientError(
    () =>
      rateLimited.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
      ),
    {
      kind: "rate_limited",
      message: t("protocol.error.rateLimited", { status: 429 }),
      status: 429,
    },
  );

  const leakingNetwork = createBuiltInHarness(async () => {
    throw new Error(
      "connect failed for https://proxy.example.com/gemini/v1beta/models/gemini:generateContent?key=AIza-super-secret",
    );
  });
  let caught: unknown = null;
  try {
    await leakingNetwork.client.generateText(
      {
        providerTypeId: "custom",
        api: "google-generative-ai",
        baseUrl: "https://proxy.example.com/gemini",
        credential: "AIza-super-secret",
      },
      { modelId: "gemini-2.5-flash", system: "Sys", user: "Hello" },
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ kind: "network" });
  const msg = (caught as Error).message;
  expect(msg).not.toContain("AIza-super-secret");
  expect(msg).not.toContain("https://proxy.example.com");
});

test("text generation: NSH runtime rejects redirects on POST requests", async () => {
  const app = await open("./__tests__/redirect-app.tsx", {
    platform: "windows",
    network: {
      "POST http://127.0.0.1:41234/v1/chat/completions": {
        status: 302,
        headers: {
          location: "http://127.0.0.1:41234/redirect-target",
        },
      },
      "POST http://127.0.0.1:41234/redirect-target": {
        status: 200,
        body: { choices: [{ message: { content: "Redirected" } }] },
      },
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(app.texts()[0]).toBe("rejected");
  expect(app.requests().map((request) => request.url)).toEqual([
    "http://127.0.0.1:41234/v1/chat/completions",
  ]);
});

test("text generation: Anthropic image requests use Pi", async () => {
  const harness = createBuiltInHarness(async () => anthropicSse("A cat"));
  const text = await harness.client.generateTextFromImage(
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
      },
    },
    {
      modelId: "claude-sonnet-4",
      system: "Sys",
      user: "What is this?",
      image: { mimeType: "image/png", base64: "aGVsbG8=" },
    },
  );
  expect(text).toBe("A cat");
  expect(harness.requests).toHaveLength(1);
  const body = JSON.parse(harness.requests[0]!.body!) as {
    messages: Array<{ content: unknown }>;
  };
  expect(body.messages[0]!.content).toEqual([
    { type: "text", text: "What is this?" },
    {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" },
      cache_control: { type: "ephemeral" },
    },
  ]);
});
test("text generation: Gemini v1beta image requests use Pi", async () => {
  const harness = createBuiltInHarness(async () => geminiSse("A cat"));
  const text = await harness.client.generateTextFromImage(
    {
      providerTypeId: "custom",
      api: "google-generative-ai",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
      },
    },
    {
      modelId: "gemini-2.5-flash",
      system: "Sys",
      user: "What is this?",
      image: { mimeType: "image/png", base64: "aGVsbG8=" },
    },
  );
  expect(text).toBe("A cat");
  const body = JSON.parse(harness.requests[0]!.body!) as {
    contents: Array<{ parts: unknown[] }>;
  };
  expect(body.contents[0]!.parts).toEqual([
    { text: "What is this?" },
    { inlineData: { mimeType: "image/png", data: "aGVsbG8=" } },
  ]);
});
test("text generation: Chat image requests use Pi and the injected fetch", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "A cat" } }] }),
    };
  });

  const text = await harness.client.generateTextFromImage(
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
      },
    },
    {
      modelId: "gpt-4.1",
      system: "",
      user: "What is this?",
      image: { mimeType: "image/png", base64: "aGVsbG8=" },
    },
  );

  expect(text).toBe("A cat");
  expect(harness.requests).toHaveLength(1);
  expect(bodies[0]!.messages).toEqual([
    {
      role: "user",
      content: [
        { type: "text", text: "What is this?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } },
      ],
    },
  ]);
});
test("text generation: image requests forward supported thinkingLevel through Pi", async () => {
  const harness = createBuiltInHarness(async () => responsesSse("A cat"));
  const text = await harness.client.generateTextFromImage(
    {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk-openai",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: true,
        thinkingLevels: ["off", "low", "high"],
        thinkingLevelMap: null,
      },
    },
    {
      modelId: "gpt-4.1",
      system: "Sys",
      user: "What is this?",
      thinkingLevel: "high",
      image: { mimeType: "image/png", base64: "aGVsbG8=" },
    },
  );
  expect(text).toBe("A cat");
  const body = JSON.parse(harness.requests[0]!.body!) as Record<string, unknown>;
  expect(body.reasoning).toMatchObject({ effort: "high" });
});
test("text generation: a Responses refusal is rejected", async () => {
  const refusal = createBuiltInHarness(async () =>
    rawResponsesSse([
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "msg_1", type: "message", role: "assistant", content: [] },
      },
      { type: "response.refusal.delta", output_index: 0, content_index: 0, delta: "Cannot answer" },
      {
        type: "response.output_item.done",
        output_index: 0,
        item: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          content: [{ type: "refusal", refusal: "Cannot answer" }],
        },
      },
      { type: "response.completed", response: { id: "resp_1", status: "completed", output: [] } },
    ]),
  );
  await expectClientError(
    () =>
      refusal.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-responses",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "", user: "Hello" },
      ),
    { kind: "invalid_response", message: t("protocol.error.outputTruncated") },
  );
});

test("text generation: an incomplete Responses reply is rejected", async () => {
  const incomplete = createBuiltInHarness(async () =>
    rawResponsesSse([
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "msg_1", type: "message", role: "assistant", content: [] },
      },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "Par" },
      {
        type: "response.incomplete",
        response: {
          id: "resp_1",
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [
            {
              id: "msg_1",
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "Par" }],
            },
          ],
        },
      },
    ]),
  );
  await expectClientError(
    () =>
      incomplete.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-responses",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "", user: "Hello" },
      ),
    { kind: "invalid_response", message: t("protocol.error.outputTruncated") },
  );
});
test("text generation: a Responses stream without a terminal event is rejected", async () => {
  const harness = createBuiltInHarness(async () =>
    rawResponsesSse([
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "msg_1", type: "message", role: "assistant", content: [] },
      },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "Par" },
    ]),
  );
  await expectClientError(
    () =>
      harness.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-responses",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "", user: "Hello" },
      ),
    { kind: "invalid_response", message: t("protocol.error.unexpectedShape") },
  );
});
function sseBody(payloads: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const payload of payloads) {
        controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      }
      controller.close();
    },
  });
}

test("text streaming: the client forwards deltas without reasoning controls", async () => {
  const harness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    body: sseBody([
      '{"id":"1","object":"chat.completion.chunk","created":1,"model":"gpt-4.1","choices":[{"index":0,"delta":{"role":"assistant","content":"Bon"},"finish_reason":null}]}',
      '{"id":"1","object":"chat.completion.chunk","created":1,"model":"gpt-4.1","choices":[{"index":0,"delta":{"content":"jour"},"finish_reason":"stop"}]}',
      '{"id":"1","object":"chat.completion.chunk","created":1,"model":"gpt-4.1","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
      "[DONE]",
    ]),
  }));

  const partials: string[] = [];
  const text = await harness.client.streamText(
    { providerTypeId: "openai", api: "openai-completions", baseUrl: null, credential: "sk" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
    { onText: (next) => partials.push(next) },
  );

  expect(text).toBe("Bonjour");
  expect(partials).toEqual(["Bon", "Bonjour"]);
  expect(harness.requests[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
  const body = JSON.parse(harness.requests[0]!.body!) as Record<string, unknown>;
  expect(body.stream).toBe(true);
  expect(body.reasoning_effort).toBeUndefined();
  expect(body.reasoning).toBeUndefined();
  expect(body.thinking).toBeUndefined();
  expect(body.enable_thinking).toBeUndefined();
});

test("text generation: an ordinary invalid request is sent exactly once", async () => {
  const harness = createBuiltInHarness(async () =>
    errorResponse(400, { error: { message: "bad field" } }),
  );

  await expectClientError(
    () =>
      harness.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
      ),
    { kind: "invalid_request", message: t("protocol.error.rejected", { status: 400 }) },
  );
  expect(harness.requests).toHaveLength(1);
});

test("text streaming: does not retry an invalid request after delivering text", async () => {
  const harness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    body: sseBody(['{"choices":[{"delta":{"content":"Bon"}}]}', "[DONE]"]),
  }));
  const partials: string[] = [];
  await expectClientError(
    () =>
      harness.client.streamText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
        {
          onText: (text) => {
            partials.push(text);
            throw new ProviderProtocolError("invalid_request", "rejected");
          },
        },
      ),
    { kind: "invalid_request", message: "rejected" },
  );
  expect(partials).toEqual(["Bon"]);
  expect(harness.requests).toHaveLength(1);
});

test("text streaming: the timeout measures inactivity between chunks", async () => {
  const harness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({ start() {} }),
  }));

  await expectClientError(
    () =>
      harness.client.streamText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
        { timeoutMs: 10, onText: () => {} },
      ),
    { kind: "timeout", message: t("protocol.error.timeout") },
  );
});

function errorResponse(status: number, body: unknown): HttpResponseLike {
  const raw = JSON.stringify(body);
  return {
    ok: false,
    status,
    json: async () => body,
    text: async () => raw,
  };
}

test("text generation: no route sends reasoning controls", async () => {
  const cases = [
    {
      name: "Chat",
      input: {
        providerTypeId: "openai",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk",
      } as AiClientInput,
      modelId: "gpt-4.1",
      response: () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
      }),
    },
    {
      name: "DeepSeek Chat",
      input: {
        providerTypeId: "deepseek",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk",
      } as AiClientInput,
      modelId: "deepseek-chat",
      response: () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
      }),
    },
    {
      name: "Responses",
      input: {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: null,
        credential: "sk",
      } as AiClientInput,
      modelId: "gpt-4.1",
      response: () => responsesSse("ok"),
    },
    {
      name: "Anthropic Messages",
      input: {
        providerTypeId: "anthropic",
        api: "anthropic-messages",
        baseUrl: null,
        credential: "sk",
      } as AiClientInput,
      modelId: "claude-haiku",
      response: () => anthropicSse("ok"),
    },
    {
      name: "Gemini GenerateContent",
      input: {
        providerTypeId: "gemini",
        api: "google-generative-ai",
        baseUrl: null,
        credential: "AIza",
      } as AiClientInput,
      modelId: "gemini-2.5-flash",
      response: () => geminiSse("ok"),
    },
    {
      name: "Gemini Interactions",
      input: {
        providerTypeId: "gemini",
        api: "gemini-interactions",
        baseUrl: null,
        credential: "AIza",
      } as AiClientInput,
      modelId: "gemini-3.8-flash",
      response: () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "ok" }] }],
        }),
      }),
    },
  ];

  for (const item of cases) {
    const harness = createBuiltInHarness(async () => item.response());
    await harness.client.generateText(item.input, {
      modelId: item.modelId,
      system: "Sys",
      user: "Hi",
    });
    expect(harness.requests).toHaveLength(1);
    const body = JSON.parse(harness.requests[0]!.body!) as Record<string, any>;
    if (item.name.includes("Chat")) {
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.reasoning).toBeUndefined();
      expect(body.thinking).toBeUndefined();
      expect(body.enable_thinking).toBeUndefined();
    } else if (item.name === "Responses") {
      expect(body.reasoning).toBeUndefined();
    } else if (item.name === "Anthropic Messages") {
      expect(body.thinking).toBeUndefined();
      expect(body.output_config).toBeUndefined();
    } else if (item.name === "Gemini GenerateContent") {
      expect(body.generationConfig?.thinkingConfig).toBeUndefined();
    } else {
      const config = body.generation_config as Record<string, unknown> | undefined;
      expect(config?.thinking_level).toBeUndefined();
      expect(config?.thinking_budget).toBeUndefined();
      expect(config?.thinking_config).toBeUndefined();
    }
  }
});

test("text generation: cancellation prevents any retry", async () => {
  const controller = new AbortController();
  const harness = createBuiltInHarness(async () => {
    controller.abort();
    return errorResponse(400, { error: { message: "bad field" } });
  });
  await expectClientError(
    () =>
      harness.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Lookup", user: "x" },
        { signal: controller.signal },
      ),
    { kind: "cancelled", message: t("protocol.error.cancelled") },
  );
  expect(harness.requests).toHaveLength(1);
});

test("Anthropic 2026-10-21: official root omits temperature while DeepSeek Messages and custom root keep 2023-06-01 and temperature", async () => {
  const officialHarness = createBuiltInHarness(async () =>
    anthropicSse('{"found":false,"term":"x"}'),
  );
  await officialHarness.client.generateText(
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
    },
    {
      modelId: "claude-sonnet-4",
      system: "Lookup",
      user: "x",
      temperature: 0.4,
    },
  );
  expect(
    new Headers(officialHarness.requests[0]!.headers as HeadersInit).get("anthropic-version"),
  ).toBe("2026-10-21");
  const officialBody = JSON.parse(officialHarness.requests[0]!.body!) as Record<string, unknown>;
  expect("temperature" in officialBody).toBe(false);
  expect(officialBody.output_config).toBeUndefined();

  const gatewayHarness = createBuiltInHarness(async () => anthropicSse("ok"));
  await gatewayHarness.client.generateText(
    {
      providerTypeId: "deepseek",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ds",
    },
    { modelId: "deepseek-chat", system: "Sys", user: "Hello", temperature: 0.4 },
  );
  await gatewayHarness.client.generateText(
    {
      providerTypeId: "custom",
      api: "anthropic-messages",
      baseUrl: "https://proxy.example.com/claude",
      credential: "sk-custom",
    },
    { modelId: "claude-sonnet-4", system: "Sys", user: "Hello", temperature: 0.4 },
  );

  expect(
    new Headers(gatewayHarness.requests[0]!.headers as HeadersInit).get("anthropic-version"),
  ).toBe("2023-06-01");
  expect(JSON.parse(gatewayHarness.requests[0]!.body!).temperature).toBe(0.4);
  expect(
    new Headers(gatewayHarness.requests[1]!.headers as HeadersInit).get("anthropic-version"),
  ).toBe("2023-06-01");
  expect(JSON.parse(gatewayHarness.requests[1]!.body!).temperature).toBe(0.4);
});

test("Gemini Interactions stream: routes official streaming to /v1/interactions while preserving custom gateway SSE", async () => {
  const encoder = new TextEncoder();
  const sseBody = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of [
        'event: step.start\ndata: {"index":0,"step":{"type":"thought"},"event_type":"step.start"}\n\n',
        'event: step.delta\ndata: {"index":0,"delta":{"type":"thought_signature","signature":"s"},"event_type":"step.delta"}\n\n',
        'event: step.start\ndata: {"index":1,"step":{"type":"model_output"},"event_type":"step.start"}\n\n',
        'event: step.delta\ndata: {"index":1,"delta":{"type":"text","text":"Hello"},"event_type":"step.delta"}\n\n',
        'event: interaction.completed\ndata: {"event_type":"interaction.completed","interaction":{"status":"completed"}}\n\n',
      ]) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  const officialHarness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: sseBody,
  }));
  const partials: string[] = [];
  const text = await officialHarness.client.streamText(
    {
      providerTypeId: "gemini",
      api: "gemini-interactions",
      baseUrl: null,
      credential: "AIza-gem",
    },
    { modelId: "gemini-3.8-flash", system: "Sys", user: "Hi" },
    { onText: (next) => partials.push(next) },
  );
  expect(text).toBe("Hello");
  expect(partials).toEqual(["Hello"]);
  expect(officialHarness.requests[0]!.url).toBe(
    "https://generativelanguage.googleapis.com/v1/interactions",
  );
  const officialHeaders = new Headers(officialHarness.requests[0]!.headers as HeadersInit);
  expect(officialHeaders.get("x-goog-api-key")).toBe("AIza-gem");
  expect(officialHeaders.get("api-revision")).toBe("2026-05-20");
  expect(JSON.parse(officialHarness.requests[0]!.body!)).toEqual({
    model: "gemini-3.8-flash",
    input: "Hi",
    store: false,
    stream: true,
    system_instruction: "Sys",
  });

  const gatewayStream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of [
        'data: {"candidates":[{"content":{"parts":[{"text":"Hola"}],"role":"model"},"index":0}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":""}],"role":"model"},"finishReason":"STOP","index":0}],"usageMetadata":{"promptTokenCount":1,"candidatesTokenCount":1,"totalTokenCount":2}}\n\n',
      ]) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  const gatewayHarness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: gatewayStream,
  }));
  const gatewayText = await gatewayHarness.client.streamText(
    {
      providerTypeId: "custom",
      api: "google-generative-ai",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza-gw",
    },
    { modelId: "gemini-2.5-flash", system: "Sys", user: "Hi" },
    { onText: () => {} },
  );
  expect(gatewayText).toBe("Hola");
  expect(gatewayHarness.requests[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
  );
  expect(
    new Headers(gatewayHarness.requests[0]!.headers as HeadersInit).get("x-goog-api-key"),
  ).toBe("AIza-gw");
});

test("ai client: a private-payload call keeps its content on the private transport", async () => {
  const publicRequests: string[] = [];
  const privateRequests: string[] = [];
  const answer =
    (target: string[]): FetchLike =>
    async (url) => {
      target.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({ choices: [{ message: { content: "private answer" } }] }),
      };
    };
  const harness = createHarness(answer(publicRequests), {
    privateFetchImpl: answer(privateRequests),
  });

  const text = await harness.client.generateText(
    input(),
    { modelId: "model-a", system: "Translate", user: "Sentinel 4711" },
    { privatePayloads: true },
  );
  expect(text).toBe("private answer");
  expect(publicRequests).toEqual([]);
  expect(privateRequests).toHaveLength(1);

  await harness.client.generateText(input(), {
    modelId: "model-a",
    system: "Translate",
    user: "Ordinary",
  });
  expect(publicRequests).toHaveLength(1);
  expect(privateRequests).toHaveLength(1);
});

test("ai client: official Pi facts fill discovery fields the catalog does not describe", async () => {
  const harness = createBuiltInHarness(
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "gpt-4.1" }] }),
    }),
    async () => null,
  );
  const models = await harness.client.discoverModels({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk",
  });
  expect(models).toEqual([
    {
      modelKey: "gpt-4.1",
      displayName: null,
      contextLimit: 1_047_576,
      maxTokens: 32_768,
      capabilities: { text: true, image: true, pdf: false, video: false },
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  ]);
});
test("text generation: truncated replies are rejected on every supported wire", async () => {
  const cases = [
    {
      name: "Chat",
      input: {
        providerTypeId: "openai",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk",
      } as AiClientInput,
      modelId: "gpt-4.1",
      response: () => ({
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream" },
        json: async () => ({}),
        body: sseBody([
          JSON.stringify({ choices: [{ delta: { content: "Par" }, finish_reason: "length" }] }),
          "[DONE]",
        ]),
      }),
    },
    {
      name: "Anthropic",
      input: {
        providerTypeId: "anthropic",
        api: "anthropic-messages",
        baseUrl: null,
        credential: "sk",
      } as AiClientInput,
      modelId: "claude-haiku",
      response: () =>
        rawResponsesSse([
          {
            type: "message_start",
            message: {
              id: "m",
              type: "message",
              role: "assistant",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Par" } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "max_tokens", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ]),
    },
    {
      name: "Gemini",
      input: {
        providerTypeId: "gemini",
        api: "google-generative-ai",
        baseUrl: null,
        credential: "AIza",
      } as AiClientInput,
      modelId: "gemini-2.5-flash",
      response: () => ({
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream" },
        json: async () => ({}),
        body: sseBody([
          JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: "Par" }], role: "model" },
                finishReason: "MAX_TOKENS",
                index: 0,
              },
            ],
          }),
        ]),
      }),
    },
  ];

  for (const item of cases) {
    const harness = createBuiltInHarness(async () => item.response());
    await expectClientError(
      () =>
        harness.client.generateText(item.input, {
          modelId: item.modelId,
          system: "Sys",
          user: "Hi",
        }),
      { kind: "invalid_response", message: t("protocol.error.outputTruncated") },
    );
  }
});

test("text generation: a buffered Responses incomplete reply is rejected", async () => {
  const harness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => ({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "Par" }],
        },
      ],
    }),
  }));
  await expectClientError(
    () =>
      harness.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-responses",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hi" },
      ),
    { kind: "invalid_response", message: t("protocol.error.outputTruncated") },
  );
});

test("text generation: a buffered Responses refusal is rejected", async () => {
  const harness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => ({
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "refusal", refusal: "Cannot answer" }],
        },
      ],
    }),
  }));
  await expectClientError(
    () =>
      harness.client.generateText(
        {
          providerTypeId: "openai",
          api: "openai-responses",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hi" },
      ),
    { kind: "invalid_response", message: t("protocol.error.outputTruncated") },
  );
});

test("ai client: Pi facts lead discovery and manual resolution for the same DeepSeek ID", async () => {
  const catalog = catalogBoundary({
    body: {
      "deepseek/deepseek-v4-pro": {
        modalities: { input: ["text"] },
        limit: { context: 111_111, output: 2_222 },
      },
      "deepseek/remote-only": {
        modalities: { input: ["text", "image"] },
        limit: { context: 111_111, output: 2_222 },
      },
    },
  });
  const harness = createBuiltInHarness(
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "deepseek-v4-pro" }, { id: "remote-only" }] }),
    }),
    catalog,
  );
  const models = await harness.client.discoverModels({
    providerTypeId: "deepseek",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk",
  });
  expect(models.map((model) => model.modelKey)).toEqual(["deepseek-v4-pro", "remote-only"]);
  expect(models[0]).toMatchObject({
    contextLimit: 1_000_000,
    maxTokens: 384_000,
    reasoning: true,
    thinkingLevels: ["off", "high", "max"],
  });
  expect(models[1]).toMatchObject({
    contextLimit: 111_111,
    maxTokens: 2_222,
    reasoning: false,
    thinkingLevels: [],
  });

  const facts = await harness.client.resolveModelFacts({
    providerTypeId: "deepseek",
    modelKey: "deepseek-v4-pro",
  });
  expect(facts).toMatchObject({
    contextLimit: 1_000_000,
    maxTokens: 384_000,
    reasoning: true,
    thinkingLevels: ["off", "high", "max"],
  });
});

test("ai client: a custom gateway with an official name keeps catalog facts", async () => {
  const harness = createBuiltInHarness(
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: "deepseek-v4-pro" }] }),
    }),
    catalogBoundary({
      body: {
        "deepseek/deepseek-v4-pro": {
          modalities: { input: ["text"] },
          limit: { context: 111_111, output: 2_222 },
        },
      },
    }),
  );
  const models = await harness.client.discoverModels({
    providerTypeId: "custom",
    api: "openai-completions",
    baseUrl: "https://gateway.example.test/v1",
    credential: "sk",
  });
  expect(models[0]).toMatchObject({
    contextLimit: 111_111,
    maxTokens: 2_222,
    reasoning: false,
    thinkingLevels: [],
  });
});

test("text generation: official Anthropic delegates the saved effective max_tokens", async () => {
  const requests: Array<{ body: Record<string, unknown>; headers: Headers }> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    requests.push({
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      headers: new Headers(init.headers as HeadersInit),
    });
    return anthropicSse("ok");
  });
  const input = {
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ant",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 12_000,
      maxTokens: 512,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  } as const;

  const text = await harness.client.generateText(input, {
    modelId: "claude-haiku-4-5",
    system: "Sys",
    user: "Hi",
  });
  expect(text).toBe("ok");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.body.max_tokens).toBe(512);
  expect(requests[0]!.headers.get("anthropic-version")).toBe("2026-10-21");
  expect(requests[0]!.body.thinking).toBeUndefined();
  expect(requests[0]!.body.output_config).toBeUndefined();

  const explicit = createBuiltInHarness(async (_url, init) => {
    requests.push({
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      headers: new Headers(init.headers as HeadersInit),
    });
    return anthropicSse("ok");
  });
  await explicit.client.generateText(input, {
    modelId: "claude-haiku-4-5",
    system: "Sys",
    user: "Hi",
    maxOutputTokens: 128,
  });
  expect(requests.at(-1)!.body.max_tokens).toBe(128);

  const baseline = createBuiltInHarness(async (_url, init) => {
    requests.push({
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      headers: new Headers(init.headers as HeadersInit),
    });
    return anthropicSse("ok");
  });
  await baseline.client.generateText(
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
    },
    { modelId: "claude-haiku-4-5", system: "Sys", user: "Hi" },
  );
  expect(requests.at(-1)!.body.max_tokens).toBe(64_000);

  const custom = createBuiltInHarness(async (_url, init) => {
    requests.push({
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      headers: new Headers(init.headers as HeadersInit),
    });
    return anthropicSse("ok");
  });
  await custom.client.generateText(
    {
      providerTypeId: "custom",
      api: "anthropic-messages",
      baseUrl: "https://proxy.example.com/anthropic",
      credential: "sk-custom",
      modelFacts: input.modelFacts,
    },
    { modelId: "custom-model", system: "Sys", user: "Hi" },
  );
  expect(requests.at(-1)!.body.max_tokens).toBe(512);
});

test("DeepSeek Messages: official flash sends adaptive effort instead of a budget", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (String(url).endsWith("/messages")) return anthropicSse("ok");
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: sseBody([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    };
  });
  const facts = await harness.client.resolveModelFacts({
    providerTypeId: "deepseek",
    modelKey: "deepseek-flash",
  });
  expect(facts).toMatchObject({
    reasoning: true,
    thinkingLevels: ["off", "low", "high", "max"],
  });
  const input: AiClientInput = {
    providerTypeId: "deepseek",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ds",
    modelFacts: facts!,
  };
  const sequence: Array<ModelThinkingLevel | undefined> = [
    undefined,
    "low",
    "high",
    "max",
    "off",
    undefined,
  ];
  for (const level of sequence) {
    await harness.client.generateText(input, {
      modelId: "deepseek-flash",
      system: "Sys",
      user: "Hi",
      ...(level === undefined ? {} : { thinkingLevel: level }),
    });
  }
  expect(harness.requests).toHaveLength(sequence.length);
  expect(
    harness.requests.every(
      (request) => request.url === "https://api.deepseek.com/anthropic/v1/messages",
    ),
  ).toBe(true);
  const bodies = harness.requests.map(
    (request) => JSON.parse(String(request.body)) as Record<string, unknown>,
  );
  for (const body of bodies) {
    const thinking = body.thinking as Record<string, unknown> | undefined;
    expect(thinking?.budget_tokens).toBeUndefined();
  }
  expect(bodies[0]!.thinking).toBeUndefined();
  expect(bodies[0]!.output_config).toBeUndefined();
  expect(bodies[1]!.thinking).toMatchObject({ type: "adaptive" });
  expect(bodies[1]!.output_config).toEqual({ effort: "low" });
  expect(bodies[2]!.output_config).toEqual({ effort: "high" });
  expect(bodies[3]!.output_config).toEqual({ effort: "max" });
  expect(bodies[4]!.thinking).toEqual({ type: "disabled" });
  expect(bodies[4]!.output_config).toBeUndefined();
  expect(bodies[5]!.thinking).toBeUndefined();
  expect(bodies[5]!.output_config).toBeUndefined();

  // A custom row maps medium to high without bypassing the adaptive effort path.
  await harness.client.generateText(
    {
      ...input,
      modelFacts: {
        ...facts!,
        reasoning: true,
        thinkingLevels: ["medium"],
        thinkingLevelMap: { medium: "high" },
      },
    },
    { modelId: "deepseek-flash", system: "Sys", user: "Hi", thinkingLevel: "medium" },
  );
  const mapped = JSON.parse(String(harness.requests.at(-1)!.body)) as Record<string, unknown>;
  expect(mapped.thinking).toMatchObject({ type: "adaptive" });
  expect(mapped.output_config).toEqual({ effort: "high" });

  // Switching back to Chat keeps DeepSeek is reasoning_effort.
  await harness.client.generateText(
    {
      providerTypeId: "deepseek",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-ds",
      modelFacts: facts!,
    },
    { modelId: "deepseek-flash", system: "Sys", user: "Hi", thinkingLevel: "high" },
  );
  const chat = JSON.parse(String(harness.requests.at(-1)!.body)) as Record<string, unknown>;
  expect(chat.reasoning_effort).toBe("high");
});

test("DeepSeek Messages: a third-party root or non-official path keeps the budget rule", async () => {
  const facts = await createBuiltInHarness().client.resolveModelFacts({
    providerTypeId: "deepseek",
    modelKey: "deepseek-flash",
  });
  for (const baseUrl of [
    "https://gateway.example.test/deepseek",
    "https://api.deepseek.com/custom-proxy",
  ]) {
    const harness = createBuiltInHarness(async () => {
      throw new Error("must not send HTTP");
    });
    let caught: unknown = null;
    try {
      await harness.client.generateText(
        {
          providerTypeId: "deepseek",
          api: "anthropic-messages",
          baseUrl,
          credential: "sk-ds",
          modelFacts: facts!,
        },
        { modelId: "deepseek-flash", system: "Sys", user: "Hi", thinkingLevel: "high" },
      );
    } catch (error) {
      caught = error;
    }
    expect({ baseUrl, caught, count: harness.requests.length }).toMatchObject({
      baseUrl,
      caught: { name: "ProviderProtocolError", kind: "invalid_request" },
      count: 0,
    });
  }
});

test("OpenCode Go Messages: deepseek-v4.1-flash converts effort and keeps its session header", async () => {
  const harness = createBuiltInHarness(async (url) => {
    if (String(url).endsWith("/messages")) return anthropicSse("Go 译文");
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: sseBody([
        JSON.stringify({ choices: [{ delta: { content: "Go 译文" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    };
  });
  const facts = await harness.client.resolveModelFacts({
    providerTypeId: "opencode-go",
    modelKey: "deepseek-v4.1-flash",
  });
  expect(facts).toMatchObject({
    reasoning: true,
    thinkingLevels: ["low", "high", "max"],
  });
  const input: AiClientInput = {
    providerTypeId: "opencode-go",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-go",
    modelFacts: facts!,
  };
  for (const level of ["low", "high", "max"] as const) {
    const text = await harness.client.generateText(input, {
      modelId: "deepseek-v4.1-flash",
      system: "Sys",
      user: "Hi",
      thinkingLevel: level,
    });
    expect(text).toBe("Go 译文");
  }
  expect(harness.requests).toHaveLength(3);
  for (const [index, level] of (["low", "high", "max"] as const).entries()) {
    const request = harness.requests[index]!;
    expect(request.url).toBe("https://opencode.ai/inference/go/anthropic/v1/messages");
    const headers = new Headers(request.headers as HeadersInit);
    const session = headers.get("x-opencode-session");
    expect(typeof session === "string" && session.trim().length > 0).toBe(true);
    const body = JSON.parse(request.body!) as Record<string, unknown>;
    expect(body.model).toBe("deepseek-v4.1-flash");
    expect(body.thinking).toMatchObject({ type: "adaptive" });
    expect((body.thinking as Record<string, unknown>).budget_tokens).toBeUndefined();
    expect(body.output_config).toEqual({ effort: level });
  }

  // Default sends no reasoning control at all.
  await harness.client.generateText(input, {
    modelId: "deepseek-v4.1-flash",
    system: "Sys",
    user: "Hi",
  });
  const defaultBody = JSON.parse(harness.requests[3]!.body!) as Record<string, unknown>;
  expect(defaultBody.thinking).toBeUndefined();
  expect(defaultBody.output_config).toBeUndefined();

  // The built-in off:null offers no off control, so an explicit off is rejected before HTTP.
  const beforeOff = harness.requests.length;
  await expectClientError(
    () =>
      harness.client.generateText(input, {
        modelId: "deepseek-v4.1-flash",
        system: "Sys",
        user: "Hi",
        thinkingLevel: "off",
      }),
    {
      kind: "invalid_request",
      message: t("models.error.thinkingLevelUnsupported", { level: "off" }),
    },
  );
  expect(harness.requests).toHaveLength(beforeOff);

  // Switching back to Chat restores the native mapping.
  await harness.client.generateText(
    {
      providerTypeId: "opencode-go",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-go",
      modelFacts: facts!,
    },
    { modelId: "deepseek-v4.1-flash", system: "Sys", user: "Hi", thinkingLevel: "high" },
  );
  const chatBody = JSON.parse(harness.requests.at(-1)!.body!) as Record<string, unknown>;
  expect(chatBody.reasoning_effort).toBe("high");

  // A custom gateway keeps the budget rule and never forwards the official session header.
  const relay = createBuiltInHarness(async () => {
    throw new Error("must not send HTTP");
  });
  await expectClientError(
    () =>
      relay.client.generateText(
        {
          providerTypeId: "opencode-go",
          api: "anthropic-messages",
          baseUrl: "https://relay.example.test/go",
          credential: "sk-go",
          modelFacts: facts!,
        },
        { modelId: "deepseek-v4.1-flash", system: "Sys", user: "Hi", thinkingLevel: "high" },
      ),
    {
      kind: "invalid_request",
      message: t("models.error.thinkingLevelBudgetInvalid", { min: 1024 }),
    },
  );
  expect(relay.requests).toEqual([]);
});

test("text generation: DeepSeek keeps compatibility aliases beyond Pi's selectable levels", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: sseBody([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    };
  });
  await harness.client.generateText(
    {
      providerTypeId: "deepseek",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-ds",
      modelFacts: {
        capabilities: { text: true, image: false, pdf: false, video: false },
        contextLimit: 1_000_000,
        maxTokens: 1_024,
        reasoning: true,
        thinkingLevels: ["medium"],
        thinkingLevelMap: { medium: "medium" },
      },
    },
    { modelId: "deepseek-v4-pro", system: "Sys", user: "Hi", thinkingLevel: "medium" },
  );
  expect(harness.requests).toHaveLength(1);
  expect(bodies[0]!.reasoning_effort).toBe("medium");
});

test("text generation: a third-party unlisted model sends its custom mapped value", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: sseBody([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    };
  });
  await harness.client.generateText(
    {
      providerTypeId: "custom",
      api: "openai-completions",
      baseUrl: "https://relay.example.test/v1",
      credential: "sk-relay",
      modelFacts: {
        capabilities: { text: true, image: false, pdf: false, video: false },
        contextLimit: 64_000,
        maxTokens: 1_024,
        reasoning: true,
        thinkingLevels: ["medium"],
        thinkingLevelMap: { medium: "vendor_fast" },
      },
    },
    { modelId: "mystery-reasoner", system: "Sys", user: "Hi", thinkingLevel: "medium" },
  );
  expect(harness.requests).toHaveLength(1);
  expect(bodies[0]!.reasoning_effort).toBe("vendor_fast");
});

test("text generation: Default, explicit custom level and off produce independent DeepSeek payloads", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: sseBody([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    };
  });
  const input = {
    providerTypeId: "deepseek",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk",
    modelFacts: {
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 512,
      reasoning: true,
      thinkingLevels: ["off", "medium", "high", "max"],
      thinkingLevelMap: { medium: "high", high: "high", max: "max" },
    },
  } as const;
  for (const thinkingLevel of [undefined, "medium", "off", undefined] as const) {
    await harness.client.generateText(input, {
      modelId: "deepseek-v4-pro",
      system: "Sys",
      user: "Hi",
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  }
  expect(bodies).toHaveLength(4);
  expect(bodies[0]!.reasoning_effort).toBeUndefined();
  expect(bodies[0]!.thinking).toBeUndefined();
  expect(bodies[1]!.reasoning_effort).toBe("high");
  expect(bodies[1]!.thinking).toMatchObject({ type: "enabled" });
  expect(bodies[2]!.reasoning_effort).toBeUndefined();
  expect(bodies[2]!.thinking).toMatchObject({ type: "disabled" });
  expect(bodies[3]!.reasoning_effort).toBeUndefined();
  expect(bodies[3]!.thinking).toBeUndefined();
  expect(bodies.map((body) => body.max_tokens)).toEqual([512, 512, 512, 512]);
});

test("text generation: Responses maps explicit levels and keeps Default empty", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return responsesSse("ok");
  });
  const input = {
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 512,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "none", high: "high" },
    },
  } as const;
  for (const thinkingLevel of ["high", "off", undefined] as const) {
    await harness.client.generateText(input, {
      modelId: "gpt-4.1",
      system: "Sys",
      user: "Hi",
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  }
  expect(bodies).toHaveLength(3);
  expect(bodies[0]!.reasoning).toMatchObject({ effort: "high" });
  expect(bodies[1]!.reasoning).toMatchObject({ effort: "none" });
  expect(bodies[2]!.reasoning).toBeUndefined();
});

test("text generation: Anthropic maps explicit levels and off independently", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return anthropicSse("ok");
  });
  const input = {
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 200_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "disabled", high: "8192" },
    },
  } as const;
  for (const thinkingLevel of ["high", "off", undefined] as const) {
    await harness.client.generateText(input, {
      modelId: "claude-haiku-4-5",
      system: "Sys",
      user: "Hi",
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  }
  expect(bodies).toHaveLength(3);
  expect(bodies[0]!.thinking).toMatchObject({ type: "enabled", budget_tokens: 8192 });
  expect(bodies[1]!.thinking).toEqual({ type: "disabled" });
  expect(bodies[2]!.thinking).toBeUndefined();
});

test("text generation: Gemini GenerateContent maps explicit levels and off", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return geminiSse("ok");
  });
  const input = {
    providerTypeId: "gemini",
    api: "google-generative-ai",
    baseUrl: null,
    credential: "AIza",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "0", high: "8192" },
    },
  } as const;
  for (const thinkingLevel of ["high", "off", undefined] as const) {
    await harness.client.generateText(input, {
      modelId: "gemini-2.5-flash",
      system: "Sys",
      user: "Hi",
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  }
  expect(bodies).toHaveLength(3);
  expect((bodies[0]!.generationConfig as Record<string, unknown>).thinkingConfig).toMatchObject({
    thinkingBudget: 8192,
  });
  expect((bodies[1]!.generationConfig as Record<string, unknown>).thinkingConfig).toMatchObject({
    thinkingBudget: 0,
  });
  expect((bodies[2]!.generationConfig as Record<string, unknown>).thinkingConfig).toBeUndefined();
});

test("text generation: Gemini Interactions carries explicit levels and omits fabricated off budget", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "ok" }] }],
      }),
    };
  });
  const input = {
    providerTypeId: "gemini",
    api: "gemini-interactions",
    baseUrl: null,
    credential: "AIza",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 512,
      reasoning: true,
      thinkingLevels: ["high"],
      thinkingLevelMap: { high: "high" },
    },
  } as const;
  for (const thinkingLevel of ["high", undefined] as const) {
    await harness.client.generateText(input, {
      modelId: "gemini-3.8-flash",
      system: "Sys",
      user: "Hi",
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  }
  expect(bodies).toHaveLength(2);
  expect((bodies[0]!.generation_config as Record<string, unknown>).thinking_level).toBe("high");
  expect(
    (bodies[1]!.generation_config as Record<string, unknown> | undefined)?.thinking_level,
  ).toBeUndefined();
  expect(
    (bodies[1]!.generation_config as Record<string, unknown> | undefined)?.thinking_budget,
  ).toBeUndefined();
});

test("text generation: Gemini Interactions delivers non-identity thinking mappings", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "ok" }] }],
      }),
    };
  });

  const makeInput = (mapped: string): AiClientInput => ({
    providerTypeId: "gemini",
    api: "gemini-interactions",
    baseUrl: null,
    credential: "AIza-gem",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 8_192,
      reasoning: true,
      thinkingLevels: ["medium"],
      thinkingLevelMap: { medium: mapped },
    },
  });

  await harness.client.generateText(makeInput("high"), {
    modelId: "gemini-3.8-flash",
    system: "Sys",
    user: "Hi",
    thinkingLevel: "medium",
  });
  await harness.client.generateText(makeInput("low"), {
    modelId: "gemini-3.8-flash",
    system: "Sys",
    user: "Hi",
    thinkingLevel: "medium",
  });

  expect(bodies).toHaveLength(2);
  expect((bodies[0]!.generation_config as Record<string, unknown>).thinking_level).toBe("high");
  expect((bodies[1]!.generation_config as Record<string, unknown>).thinking_level).toBe("low");
});

test("text generation: non-identity thinking mappings reach every protocol payload", async () => {
  const captured: Array<{ protocol: string; body: Record<string, unknown> }> = [];
  const runCase = async (
    protocol: string,
    inputConfig: AiClientInput,
    modelId: string,
    response: () => HttpResponseLike,
  ) => {
    const harness = createBuiltInHarness(async (_url, init) => {
      captured.push({
        protocol,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      return response();
    });
    const text = await harness.client.generateText(inputConfig, {
      modelId,
      system: "Sys",
      user: "Hi",
      thinkingLevel: "medium",
    });
    expect(text).toBe("ok");
  };

  const chatResponse = () => ({
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: sseBody([
      JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]),
  });

  const makeFacts = (mapped: string, maxTokens = 16_384) => ({
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 200_000,
    maxTokens,
    reasoning: true,
    thinkingLevels: ["medium"] as const,
    thinkingLevelMap: { medium: mapped },
  });

  // 1. Plain OpenAI Chat (non-DeepSeek)
  await runCase(
    "openai-chat-high",
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk",
      modelFacts: makeFacts("high"),
    },
    "gpt-5.2",
    chatResponse,
  );
  await runCase(
    "openai-chat-low",
    {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk",
      modelFacts: makeFacts("low"),
    },
    "gpt-5.2",
    chatResponse,
  );

  // 2. DeepSeek Chat (enabled flag + mapped reasoning_effort)
  await runCase(
    "deepseek-chat-high",
    {
      providerTypeId: "deepseek",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk",
      modelFacts: makeFacts("high"),
    },
    "deepseek-v4-pro",
    chatResponse,
  );
  await runCase(
    "deepseek-chat-low",
    {
      providerTypeId: "deepseek",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk",
      modelFacts: makeFacts("low"),
    },
    "deepseek-v4-pro",
    chatResponse,
  );

  // 3. OpenAI Responses
  await runCase(
    "openai-responses-high",
    {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk",
      modelFacts: makeFacts("high"),
    },
    "gpt-5.2",
    () => responsesSse("ok"),
  );
  await runCase(
    "openai-responses-low",
    {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk",
      modelFacts: makeFacts("low"),
    },
    "gpt-5.2",
    () => responsesSse("ok"),
  );

  // 4a. Anthropic Messages adaptive (claude-opus-4-6)
  await runCase(
    "anthropic-adaptive-high",
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
      modelFacts: makeFacts("high"),
    },
    "claude-opus-4-6",
    () => anthropicSse("ok"),
  );
  await runCase(
    "anthropic-adaptive-low",
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
      modelFacts: makeFacts("low"),
    },
    "claude-opus-4-6",
    () => anthropicSse("ok"),
  );

  // 4b. Anthropic Messages budget (claude-haiku-4-5)
  await runCase(
    "anthropic-budget-4096",
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
      modelFacts: makeFacts("4096"),
    },
    "claude-haiku-4-5",
    () => anthropicSse("ok"),
  );
  await runCase(
    "anthropic-budget-2048",
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
      modelFacts: makeFacts("2048"),
    },
    "claude-haiku-4-5",
    () => anthropicSse("ok"),
  );

  // 5a. Gemini GenerateContent level-based (gemini-3.8-flash)
  await runCase(
    "google-generative-ai-level-high",
    {
      providerTypeId: "gemini",
      api: "google-generative-ai",
      baseUrl: null,
      credential: "AIza",
      modelFacts: makeFacts("high"),
    },
    "gemini-3.8-flash",
    () => geminiSse("ok"),
  );
  await runCase(
    "google-generative-ai-level-low",
    {
      providerTypeId: "gemini",
      api: "google-generative-ai",
      baseUrl: null,
      credential: "AIza",
      modelFacts: makeFacts("low"),
    },
    "gemini-3.8-flash",
    () => geminiSse("ok"),
  );

  // 5b. Gemini GenerateContent budget-based (gemini-2.5-flash)
  await runCase(
    "google-generative-ai-budget-4096",
    {
      providerTypeId: "gemini",
      api: "google-generative-ai",
      baseUrl: null,
      credential: "AIza",
      modelFacts: makeFacts("4096"),
    },
    "gemini-2.5-flash",
    () => geminiSse("ok"),
  );
  await runCase(
    "google-generative-ai-budget-2048",
    {
      providerTypeId: "gemini",
      api: "google-generative-ai",
      baseUrl: null,
      credential: "AIza",
      modelFacts: makeFacts("2048"),
    },
    "gemini-2.5-flash",
    () => geminiSse("ok"),
  );

  const byProtocol = Object.fromEntries(captured.map((entry) => [entry.protocol, entry.body]));
  expect(byProtocol["openai-chat-high"]!.reasoning_effort).toBe("high");
  expect(byProtocol["openai-chat-high"]!.thinking).toBeUndefined();
  expect(byProtocol["openai-chat-low"]!.reasoning_effort).toBe("low");

  expect(byProtocol["deepseek-chat-high"]!.thinking).toMatchObject({ type: "enabled" });
  expect(byProtocol["deepseek-chat-high"]!.reasoning_effort).toBe("high");
  expect(byProtocol["deepseek-chat-low"]!.thinking).toMatchObject({ type: "enabled" });
  expect(byProtocol["deepseek-chat-low"]!.reasoning_effort).toBe("low");

  expect(byProtocol["openai-responses-high"]!.reasoning).toMatchObject({ effort: "high" });
  expect(byProtocol["openai-responses-low"]!.reasoning).toMatchObject({ effort: "low" });

  expect(byProtocol["anthropic-adaptive-high"]!.thinking).toMatchObject({ type: "adaptive" });
  expect(byProtocol["anthropic-adaptive-high"]!.output_config).toMatchObject({ effort: "high" });
  expect(byProtocol["anthropic-adaptive-low"]!.output_config).toMatchObject({ effort: "low" });

  expect(byProtocol["anthropic-budget-4096"]!.thinking).toMatchObject({
    type: "enabled",
    budget_tokens: 4096,
  });
  expect(byProtocol["anthropic-budget-2048"]!.thinking).toMatchObject({
    type: "enabled",
    budget_tokens: 2048,
  });

  expect(
    (
      (byProtocol["google-generative-ai-level-high"]!.generationConfig as Record<string, unknown>)
        .thinkingConfig as Record<string, unknown>
    ).thinkingLevel,
  ).toBe("HIGH");
  expect(
    (
      (byProtocol["google-generative-ai-level-low"]!.generationConfig as Record<string, unknown>)
        .thinkingConfig as Record<string, unknown>
    ).thinkingLevel,
  ).toBe("LOW");

  expect(
    (
      (byProtocol["google-generative-ai-budget-4096"]!.generationConfig as Record<string, unknown>)
        .thinkingConfig as Record<string, unknown>
    ).thinkingBudget,
  ).toBe(4096);
  expect(
    (
      (byProtocol["google-generative-ai-budget-2048"]!.generationConfig as Record<string, unknown>)
        .thinkingConfig as Record<string, unknown>
    ).thinkingBudget,
  ).toBe(2048);
});

test("Gemma 4: Google accepts native and mapped levels from the uppercase Pi catalog", async () => {
  for (const modelId of ["gemma-4-26b-a4b-it", "gemma-4-31b-it"]) {
    const { client, requests } = createBuiltInHarness(async () => geminiSse("ok"));
    const input: AiClientInput = {
      providerTypeId: "gemini",
      api: "google-generative-ai",
      baseUrl: null,
      credential: "AIza",
      modelFacts: {
        capabilities: { text: true, image: false, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: true,
        thinkingLevels: ["minimal", "low", "medium", "high"],
        thinkingLevelMap: { low: "HiGh", medium: "MEDIUM" },
      },
    };
    const request = { modelId, system: "Sys", user: "Hi" };
    for (const thinkingLevel of ["minimal", "high", "low"] as const) {
      await client.generateText(input, { ...request, thinkingLevel });
    }
    let error: unknown;
    try {
      await client.generateText(input, { ...request, thinkingLevel: "medium" });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ kind: "invalid_request" });
    const levels = requests.map(({ body }) => {
      const payload = JSON.parse(body!) as {
        generationConfig: { thinkingConfig: { thinkingLevel: string } };
      };
      return payload.generationConfig.thinkingConfig.thinkingLevel;
    });
    expect(levels).toEqual(["MINIMAL", "HIGH", "HIGH"]);
  }
});

test("OpenAI Chat: the official root constrains effort and closes with none", async () => {
  const chatResponse = () => ({
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: sseBody([
      JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]),
  });
  const baseFacts = {
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 200_000,
    maxTokens: 16_384,
    reasoning: true,
  };
  const input = (modelFacts: AiClientInput["modelFacts"]): AiClientInput => ({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk",
    modelFacts,
  });

  // The audit counterexamples and a positive mapping to none stay off the wire.
  const invalidCases = [
    {
      label: "off -> high",
      level: "off" as const,
      facts: { ...baseFacts, thinkingLevels: ["off"] as const, thinkingLevelMap: { off: "high" } },
    },
    {
      label: "high -> bogus",
      level: "high" as const,
      facts: {
        ...baseFacts,
        thinkingLevels: ["high"] as const,
        thinkingLevelMap: { high: "bogus" },
      },
    },
    {
      label: "medium -> none",
      level: "medium" as const,
      facts: {
        ...baseFacts,
        thinkingLevels: ["medium"] as const,
        thinkingLevelMap: { medium: "none" },
      },
    },
  ];
  for (const item of invalidCases) {
    const harness = createBuiltInHarness(async () => {
      throw new Error("must not send HTTP");
    });
    let caught: unknown = null;
    try {
      await harness.client.generateText(input(item.facts), {
        modelId: "gpt-5.2",
        system: "Sys",
        user: "Hi",
        thinkingLevel: item.level,
      });
    } catch (error) {
      caught = error;
    }
    expect({ label: item.label, caught, count: harness.requests.length }).toMatchObject({
      label: item.label,
      caught: { name: "ProviderProtocolError", kind: "invalid_request" },
      count: 0,
    });
  }

  // Native off closes with none; a non-identity mapping still sends its target value.
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return chatResponse();
  });
  const nativeFacts = {
    ...baseFacts,
    thinkingLevels: ["off", "medium"] as const,
    thinkingLevelMap: { medium: "high" },
  };
  for (const level of [undefined, "medium", "off", undefined] as const) {
    await harness.client.generateText(input(nativeFacts), {
      modelId: "gpt-5.2",
      system: "Sys",
      user: "Hi",
      ...(level ? { thinkingLevel: level } : {}),
    });
  }
  expect(bodies).toHaveLength(4);
  expect(bodies[0]!.reasoning_effort).toBeUndefined();
  expect(bodies[0]!.thinking).toBeUndefined();
  expect(bodies[1]!.reasoning_effort).toBe("high");
  expect(bodies[2]!.reasoning_effort).toBe("none");
  expect(bodies[2]!.thinking).toBeUndefined();
  expect(bodies[3]!.reasoning_effort).toBeUndefined();

  // A third-party gateway or a non-official path on the official host keeps custom values.
  for (const route of [
    { providerTypeId: "custom" as const, baseUrl: "https://relay.example.test/v1" },
    { providerTypeId: "openai" as const, baseUrl: "https://api.openai.com/custom-proxy" },
  ]) {
    const relayBodies: Array<Record<string, unknown>> = [];
    const relay = createBuiltInHarness(async (_url, init) => {
      relayBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return chatResponse();
    });
    await relay.client.generateText(
      {
        ...input({
          ...baseFacts,
          thinkingLevels: ["medium"],
          thinkingLevelMap: { medium: "vendor_fast" },
        }),
        ...route,
      },
      { modelId: "gpt-5.2", system: "Sys", user: "Hi", thinkingLevel: "medium" },
    );
    expect({ route: route.baseUrl, effort: relayBodies[0]!.reasoning_effort }).toEqual({
      route: route.baseUrl,
      effort: "vendor_fast",
    });
  }
});

test("OpenAI Chat: model-specific official rules enforce positive values, explicit off basis, and non-reasoning models", async () => {
  const chatResponse = () => ({
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: sseBody([
      JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]),
  });
  const baseFacts = {
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 200_000,
    maxTokens: 16_384,
    reasoning: true,
  };
  const makeInput = (
    modelFacts: AiClientInput["modelFacts"],
    overrides: Partial<AiClientInput> = {},
  ): AiClientInput => ({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk",
    modelFacts,
    ...overrides,
  });

  // Negative cases: every input contains valid saved facts for the tested level; none may send HTTP.
  const invalidCases: Array<{
    label: string;
    modelId: string;
    level: ModelThinkingLevel;
    facts: AiClientInput["modelFacts"];
  }> = [
    {
      label: "gpt-5 explicit off -> none",
      modelId: "gpt-5",
      level: "off",
      facts: {
        ...baseFacts,
        thinkingLevels: ["off", "high"],
        thinkingLevelMap: { off: "none", high: "high" },
      },
    },
    {
      label: "gpt-5.2 high -> max",
      modelId: "gpt-5.2",
      level: "high",
      facts: { ...baseFacts, thinkingLevels: ["high"], thinkingLevelMap: { high: "max" } },
    },
    {
      label: "gpt-5 native off",
      modelId: "gpt-5",
      level: "off",
      facts: { ...baseFacts, thinkingLevels: ["off", "high"], thinkingLevelMap: { high: "high" } },
    },
    {
      label: "gpt-5 high -> xhigh",
      modelId: "gpt-5",
      level: "high",
      facts: { ...baseFacts, thinkingLevels: ["high"], thinkingLevelMap: { high: "xhigh" } },
    },
    {
      label: "gpt-5 high -> max",
      modelId: "gpt-5",
      level: "high",
      facts: { ...baseFacts, thinkingLevels: ["high"], thinkingLevelMap: { high: "max" } },
    },
    {
      label: "gpt-5.2 native minimal",
      modelId: "gpt-5.2",
      level: "minimal",
      facts: {
        ...baseFacts,
        thinkingLevels: ["minimal", "high"],
        thinkingLevelMap: { high: "high" },
      },
    },
    {
      label: "unlisted native off",
      modelId: "gpt-unlisted-chat",
      level: "off",
      facts: { ...baseFacts, thinkingLevels: ["off", "high"], thinkingLevelMap: { high: "high" } },
    },
    {
      label: "unlisted explicit off -> none",
      modelId: "gpt-unlisted-chat",
      level: "off",
      facts: {
        ...baseFacts,
        thinkingLevels: ["off", "high"],
        thinkingLevelMap: { off: "none", high: "high" },
      },
    },
    {
      label: "unlisted high -> bogus",
      modelId: "gpt-unlisted-chat",
      level: "high",
      facts: { ...baseFacts, thinkingLevels: ["high"], thinkingLevelMap: { high: "bogus" } },
    },
    {
      label: "gpt-4o (reasoning: false in catalog) off -> none",
      modelId: "gpt-4o",
      level: "off",
      facts: {
        ...baseFacts,
        thinkingLevels: ["off", "high"],
        thinkingLevelMap: { off: "none", high: "high" },
      },
    },
    {
      label: "gpt-4o (reasoning: false in catalog) high -> high",
      modelId: "gpt-4o",
      level: "high",
      facts: {
        ...baseFacts,
        thinkingLevels: ["off", "high"],
        thinkingLevelMap: { off: "none", high: "high" },
      },
    },
    {
      label: "gpt-5.2 explicit exclusion off: null cannot be bypassed",
      modelId: "gpt-5.2",
      level: "off",
      facts: {
        ...baseFacts,
        thinkingLevels: ["medium"],
        thinkingLevelMap: { off: null, medium: "high" },
      },
    },
  ];

  const results: Array<{ label: string; kind: string | null; count: number }> = [];
  for (const item of invalidCases) {
    const harness = createBuiltInHarness(async () => chatResponse());
    let kind: string | null = null;
    try {
      await harness.client.generateText(makeInput(item.facts), {
        modelId: item.modelId,
        system: "Sys",
        user: "Hi",
        thinkingLevel: item.level,
      });
    } catch (error) {
      kind =
        error instanceof ProviderProtocolError
          ? error.kind
          : error instanceof Error
            ? error.name
            : String(error);
    }
    results.push({ label: item.label, kind, count: harness.requests.length });
  }
  expect(results).toEqual(
    invalidCases.map((item) => ({
      label: item.label,
      kind: "invalid_request",
      count: 0,
    })),
  );

  // Positive official cases: local row names may map to valid target values, and Chat stays on /v1/chat/completions.
  const sent: Array<{ url: string; effort: unknown; thinking: unknown }> = [];
  const positiveHarness = createBuiltInHarness(async (url, init) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sent.push({ url, effort: body.reasoning_effort, thinking: body.thinking });
    return chatResponse();
  });

  // gpt-5.2: minimal -> high and high -> xhigh work even though local row name "minimal" is not a target effort.
  await positiveHarness.client.generateText(
    makeInput({
      ...baseFacts,
      thinkingLevels: ["minimal", "high"],
      thinkingLevelMap: { minimal: "high", high: "xhigh" },
    }),
    { modelId: "gpt-5.2", system: "Sys", user: "Hi", thinkingLevel: "minimal" },
  );
  await positiveHarness.client.generateText(
    makeInput({
      ...baseFacts,
      thinkingLevels: ["minimal", "high"],
      thinkingLevelMap: { minimal: "high", high: "xhigh" },
    }),
    { modelId: "gpt-5.2", system: "Sys", user: "Hi", thinkingLevel: "high" },
  );

  // gpt-5: Default omits reasoning fields, native minimal sends minimal, medium -> high sends high.
  const gpt5Facts = {
    ...baseFacts,
    thinkingLevels: ["minimal", "medium"] as const,
    thinkingLevelMap: { medium: "high" },
  };
  for (const level of [undefined, "minimal", "medium"] as const) {
    await positiveHarness.client.generateText(makeInput(gpt5Facts), {
      modelId: "gpt-5",
      system: "Sys",
      user: "Hi",
      ...(level ? { thinkingLevel: level } : {}),
    });
  }

  // Unlisted official model keeps positive enum check (medium -> high allowed).
  await positiveHarness.client.generateText(
    makeInput({
      ...baseFacts,
      thinkingLevels: ["medium"],
      thinkingLevelMap: { medium: "high" },
    }),
    { modelId: "gpt-unlisted-chat", system: "Sys", user: "Hi", thinkingLevel: "medium" },
  );

  expect(sent).toEqual([
    { url: "https://api.openai.com/v1/chat/completions", effort: "high", thinking: undefined },
    { url: "https://api.openai.com/v1/chat/completions", effort: "xhigh", thinking: undefined },
    { url: "https://api.openai.com/v1/chat/completions", effort: undefined, thinking: undefined },
    { url: "https://api.openai.com/v1/chat/completions", effort: "minimal", thinking: undefined },
    { url: "https://api.openai.com/v1/chat/completions", effort: "high", thinking: undefined },
    { url: "https://api.openai.com/v1/chat/completions", effort: "high", thinking: undefined },
  ]);

  // Non-official paths retain custom mappings (including off -> none on gpt-5).
  const customSent: Array<{ url: string; effort: unknown }> = [];
  for (const route of [
    { providerTypeId: "custom" as const, baseUrl: "https://relay.example.test/v1" },
    { providerTypeId: "openai" as const, baseUrl: "https://api.openai.com/custom-proxy" },
  ]) {
    const relay = createBuiltInHarness(async (url, init) => {
      customSent.push({
        url,
        effort: (JSON.parse(String(init.body)) as Record<string, unknown>).reasoning_effort,
      });
      return chatResponse();
    });
    await relay.client.generateText(
      makeInput(
        {
          ...baseFacts,
          thinkingLevels: ["off", "medium"],
          thinkingLevelMap: { off: "none", medium: "vendor_fast" },
        },
        route,
      ),
      { modelId: "gpt-5", system: "Sys", user: "Hi", thinkingLevel: "off" },
    );
    await relay.client.generateText(
      makeInput(
        {
          ...baseFacts,
          thinkingLevels: ["off", "medium"],
          thinkingLevelMap: { off: "none", medium: "vendor_fast" },
        },
        route,
      ),
      { modelId: "gpt-5", system: "Sys", user: "Hi", thinkingLevel: "medium" },
    );
  }
  expect(customSent).toEqual([
    { url: "https://relay.example.test/v1/chat/completions", effort: "none" },
    { url: "https://relay.example.test/v1/chat/completions", effort: "vendor_fast" },
    { url: "https://api.openai.com/custom-proxy/chat/completions", effort: "none" },
    { url: "https://api.openai.com/custom-proxy/chat/completions", effort: "vendor_fast" },
  ]);

  // streamText shares the exact same validation and outbound Chat request path.
  const streamBlocked = createBuiltInHarness(async () => chatResponse());
  let streamErrorKind: string | null = null;
  try {
    await streamBlocked.client.streamText(
      makeInput({
        ...baseFacts,
        thinkingLevels: ["off", "high"],
        thinkingLevelMap: { off: "none", high: "high" },
      }),
      { modelId: "gpt-5", system: "Sys", user: "Hi", thinkingLevel: "off" },
      { onText: () => {} },
    );
  } catch (error) {
    streamErrorKind = error instanceof ProviderProtocolError ? error.kind : null;
  }
  expect(streamErrorKind).toBe("invalid_request");
  expect(streamBlocked.requests).toHaveLength(0);

  const streamSent: Array<{ url: string; effort: unknown }> = [];
  const streamAllowed = createBuiltInHarness(async (url, init) => {
    streamSent.push({
      url,
      effort: (JSON.parse(String(init.body)) as Record<string, unknown>).reasoning_effort,
    });
    return chatResponse();
  });
  let streamed = "";
  const streamTextResult = await streamAllowed.client.streamText(
    makeInput({
      ...baseFacts,
      thinkingLevels: ["medium"],
      thinkingLevelMap: { medium: "high" },
    }),
    { modelId: "gpt-5.2", system: "Sys", user: "Hi", thinkingLevel: "medium" },
    {
      onText: (text) => {
        streamed = text;
      },
    },
  );
  expect(streamTextResult).toBe("ok");
  expect(streamed).toBe("ok");
  expect(streamSent).toEqual([
    { url: "https://api.openai.com/v1/chat/completions", effort: "high" },
  ]);
});

test("text generation: Default -> explicit -> off -> Default separates plain OpenAI Chat, DeepSeek Chat, Responses, Anthropic, and Gemini 2.5", async () => {
  const sequence = [undefined, "medium", "off", undefined] as const;

  // 1. Plain OpenAI Chat with explicit off -> none: must NOT emit DeepSeek's thinking={type:"disabled"}.
  const chatBodies: Array<Record<string, unknown>> = [];
  const chatHarness = createBuiltInHarness(async (_url, init) => {
    chatBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: sseBody([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    };
  });
  const chatInput: AiClientInput = {
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 200_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { off: "none", medium: "high" },
    },
  };
  for (const level of sequence) {
    await chatHarness.client.generateText(chatInput, {
      modelId: "gpt-5.2",
      system: "Sys",
      user: "Hi",
      ...(level ? { thinkingLevel: level } : {}),
    });
  }
  expect(chatBodies).toHaveLength(4);
  expect(chatBodies[0]!.reasoning_effort).toBeUndefined();
  expect(chatBodies[0]!.thinking).toBeUndefined();
  expect(chatBodies[1]!.reasoning_effort).toBe("high");
  expect(chatBodies[1]!.thinking).toBeUndefined();
  expect(chatBodies[2]!.reasoning_effort).toBe("none");
  expect(chatBodies[2]!.thinking).toBeUndefined();
  expect(chatBodies[3]!.reasoning_effort).toBeUndefined();
  expect(chatBodies[3]!.thinking).toBeUndefined();

  // Plain OpenAI Chat with native off closes explicitly with none.
  await chatHarness.client.generateText(
    {
      ...chatInput,
      modelFacts: {
        ...chatInput.modelFacts!,
        thinkingLevelMap: { medium: "high" },
      },
    },
    { modelId: "gpt-5.2", system: "Sys", user: "Hi", thinkingLevel: "off" },
  );
  expect(chatBodies[4]!.reasoning_effort).toBe("none");
  expect(chatBodies[4]!.thinking).toBeUndefined();

  // 2. DeepSeek Chat across the same sequence keeps DeepSeek's enabled/disabled toggle.
  const dsBodies: Array<Record<string, unknown>> = [];
  const dsHarness = createBuiltInHarness(async (_url, init) => {
    dsBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      body: sseBody([
        JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    };
  });
  const dsInput: AiClientInput = {
    providerTypeId: "deepseek",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk",
    modelFacts: {
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { medium: "high" },
    },
  };
  for (const level of sequence) {
    await dsHarness.client.generateText(dsInput, {
      modelId: "deepseek-v4-pro",
      system: "Sys",
      user: "Hi",
      ...(level ? { thinkingLevel: level } : {}),
    });
  }
  expect(dsBodies).toHaveLength(4);
  expect(dsBodies[0]!.thinking).toBeUndefined();
  expect(dsBodies[0]!.reasoning_effort).toBeUndefined();
  expect(dsBodies[1]!.thinking).toEqual({ type: "enabled" });
  expect(dsBodies[1]!.reasoning_effort).toBe("high");
  expect(dsBodies[2]!.thinking).toEqual({ type: "disabled" });
  expect(dsBodies[2]!.reasoning_effort).toBeUndefined();
  expect(dsBodies[3]!.thinking).toBeUndefined();
  expect(dsBodies[3]!.reasoning_effort).toBeUndefined();

  // 3. OpenAI Responses across the same sequence.
  const respBodies: Array<Record<string, unknown>> = [];
  const respHarness = createBuiltInHarness(async (_url, init) => {
    respBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return responsesSse("ok");
  });
  const respInput: AiClientInput = {
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 400_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { off: "none", medium: "high" },
    },
  };
  for (const level of sequence) {
    await respHarness.client.generateText(respInput, {
      modelId: "gpt-5.2",
      system: "Sys",
      user: "Hi",
      ...(level ? { thinkingLevel: level } : {}),
    });
  }
  expect(respBodies).toHaveLength(4);
  expect(respBodies[0]!.reasoning).toBeUndefined();
  expect(respBodies[1]!.reasoning).toMatchObject({ effort: "high" });
  expect(respBodies[2]!.reasoning).toMatchObject({ effort: "none" });
  expect(respBodies[3]!.reasoning).toBeUndefined();

  // 4. Anthropic Messages budget model: Default omits thinking; off sends Pi's { type: "disabled" }.
  const antBodies: Array<Record<string, unknown>> = [];
  const antHarness = createBuiltInHarness(async (_url, init) => {
    antBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return anthropicSse("ok");
  });
  const antInput: AiClientInput = {
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ant",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 200_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { medium: "2048" },
    },
  };
  for (const level of sequence) {
    await antHarness.client.generateText(antInput, {
      modelId: "claude-haiku-4-5",
      system: "Sys",
      user: "Hi",
      ...(level ? { thinkingLevel: level } : {}),
    });
  }
  expect(antBodies).toHaveLength(4);
  expect(antBodies[0]!.thinking).toBeUndefined();
  expect(antBodies[1]!.thinking).toMatchObject({ type: "enabled", budget_tokens: 2048 });
  expect(antBodies[2]!.thinking).toEqual({ type: "disabled" });
  expect(antBodies[3]!.thinking).toBeUndefined();

  // 5. Gemini 2.5 GenerateContent across the same sequence.
  const gemBodies: Array<Record<string, unknown>> = [];
  const gemHarness = createBuiltInHarness(async (_url, init) => {
    gemBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return geminiSse("ok");
  });
  const gemInput: AiClientInput = {
    providerTypeId: "gemini",
    api: "google-generative-ai",
    baseUrl: null,
    credential: "AIza",
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 16_384,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { medium: "2048" },
    },
  };
  for (const level of sequence) {
    await gemHarness.client.generateText(gemInput, {
      modelId: "gemini-2.5-flash",
      system: "Sys",
      user: "Hi",
      ...(level ? { thinkingLevel: level } : {}),
    });
  }
  expect(gemBodies).toHaveLength(4);
  expect(
    (gemBodies[0]!.generationConfig as Record<string, unknown>).thinkingConfig,
  ).toBeUndefined();
  expect((gemBodies[1]!.generationConfig as Record<string, unknown>).thinkingConfig).toMatchObject({
    thinkingBudget: 2048,
  });
  expect((gemBodies[2]!.generationConfig as Record<string, unknown>).thinkingConfig).toMatchObject({
    thinkingBudget: 0,
  });
  expect(
    (gemBodies[3]!.generationConfig as Record<string, unknown>).thinkingConfig,
  ).toBeUndefined();
});

test("text generation: rejects unexpressible thinking mappings before any HTTP request", async () => {
  const invalidCases: Array<{
    label: string;
    input: AiClientInput;
    modelId: string;
    thinkingLevel: "off" | "medium";
  }> = [
    {
      label: "Responses bogus enum",
      input: {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: null,
        credential: "sk",
        modelFacts: {
          capabilities: { text: true, image: true, pdf: false, video: false },
          contextLimit: 200_000,
          maxTokens: 16_384,
          reasoning: true,
          thinkingLevels: ["medium"],
          thinkingLevelMap: { medium: "bogus" },
        },
      },
      modelId: "gpt-5.2",
      thinkingLevel: "medium",
    },
    {
      label: "Anthropic budget non-numeric",
      input: {
        providerTypeId: "anthropic",
        api: "anthropic-messages",
        baseUrl: null,
        credential: "sk-ant",
        modelFacts: {
          capabilities: { text: true, image: true, pdf: false, video: false },
          contextLimit: 200_000,
          maxTokens: 16_384,
          reasoning: true,
          thinkingLevels: ["medium"],
          thinkingLevelMap: { medium: "high" },
        },
      },
      modelId: "claude-haiku-4-5",
      thinkingLevel: "medium",
    },
    {
      label: "DeepSeek fixed-toggle off invalid",
      input: {
        providerTypeId: "deepseek",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk-ds",
        modelFacts: {
          capabilities: { text: true, image: false, pdf: false, video: false },
          contextLimit: 1_000_000,
          maxTokens: 16_384,
          reasoning: true,
          thinkingLevels: ["off"],
          thinkingLevelMap: { off: "bogus" },
        },
      },
      modelId: "deepseek-v4-pro",
      thinkingLevel: "off",
    },
    {
      label: "Gemini Interactions off unsupported",
      input: {
        providerTypeId: "gemini",
        api: "gemini-interactions",
        baseUrl: null,
        credential: "AIza",
        modelFacts: {
          capabilities: { text: true, image: true, pdf: false, video: false },
          contextLimit: 1_000_000,
          maxTokens: 16_384,
          reasoning: true,
          thinkingLevels: ["off", "high"],
          thinkingLevelMap: { high: "high" },
        },
      },
      modelId: "gemini-3.8-flash",
      thinkingLevel: "off",
    },
    {
      label: "Gemini Interactions bogus enum",
      input: {
        providerTypeId: "gemini",
        api: "gemini-interactions",
        baseUrl: null,
        credential: "AIza",
        modelFacts: {
          capabilities: { text: true, image: true, pdf: false, video: false },
          contextLimit: 1_000_000,
          maxTokens: 16_384,
          reasoning: true,
          thinkingLevels: ["medium"],
          thinkingLevelMap: { medium: "bogus" },
        },
      },
      modelId: "gemini-3.8-flash",
      thinkingLevel: "medium",
    },
    {
      label: "Gemini v1beta level-based off unsupported",
      input: {
        providerTypeId: "gemini",
        api: "google-generative-ai",
        baseUrl: null,
        credential: "AIza",
        modelFacts: {
          capabilities: { text: true, image: true, pdf: false, video: false },
          contextLimit: 1_000_000,
          maxTokens: 16_384,
          reasoning: true,
          thinkingLevels: ["off", "high"],
          thinkingLevelMap: { high: "high" },
        },
      },
      modelId: "gemini-3.8-flash",
      thinkingLevel: "off",
    },
    {
      label: "Gemini 2.5 budget non-numeric",
      input: {
        providerTypeId: "gemini",
        api: "google-generative-ai",
        baseUrl: null,
        credential: "AIza",
        modelFacts: {
          capabilities: { text: true, image: true, pdf: false, video: false },
          contextLimit: 1_000_000,
          maxTokens: 16_384,
          reasoning: true,
          thinkingLevels: ["medium"],
          thinkingLevelMap: { medium: "high" },
        },
      },
      modelId: "gemini-2.5-flash",
      thinkingLevel: "medium",
    },
  ];

  for (const api of ["gemini-interactions", "google-generative-ai"] as const) {
    invalidCases.push({
      label: `${api}: Pro cannot map medium to minimal`,
      input: {
        providerTypeId: "gemini",
        api,
        baseUrl: null,
        credential: "AIza",
        modelFacts: {
          capabilities: { text: true, image: true, pdf: false, video: false },
          contextLimit: null,
          maxTokens: null,
          reasoning: true,
          thinkingLevels: ["medium"],
          thinkingLevelMap: { medium: "minimal" },
        },
      },
      modelId: "gemini-3.1-pro-preview",
      thinkingLevel: "medium",
    });
  }
  invalidCases.push({
    label: "Gemini 2.5 Pro cannot disable thinking",
    input: {
      providerTypeId: "gemini",
      api: "google-generative-ai",
      baseUrl: null,
      credential: "AIza",
    },
    modelId: "gemini-2.5-pro",
    thinkingLevel: "off",
  });

  for (const item of invalidCases) {
    const harness = createBuiltInHarness(async () => {
      throw new Error(`${item.label}: must not send HTTP request`);
    });
    let caught: unknown = null;
    try {
      await harness.client.generateText(item.input, {
        modelId: item.modelId,
        system: "Sys",
        user: "Hi",
        thinkingLevel: item.thinkingLevel,
      });
    } catch (error) {
      caught = error;
    }
    expect({ label: item.label, error: caught }).toMatchObject({
      label: item.label,
      error: {
        name: "ProviderProtocolError",
        kind: "invalid_request",
      },
    });
    expect({ label: item.label, count: harness.requests.length }).toEqual({
      label: item.label,
      count: 0,
    });
  }
});

test("text generation: official Anthropic with saved null limits sends technical fallback max_tokens 8192", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const harness = createBuiltInHarness(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return anthropicSse("ok");
  });
  const text = await harness.client.generateText(
    {
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
      },
    },
    { modelId: "claude-haiku-4-5", system: "Sys", user: "Hi" },
  );
  expect(text).toBe("ok");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]!.max_tokens).toBe(8_192);
});

test("text streaming: accepts native Pi Api values across all five generation paths and rejects unintegrated google-interactions", async () => {
  const routes = [
    {
      name: "openai-completions",
      input: {
        providerTypeId: "openai",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk-chat",
      } as AiClientInput,
      modelId: "gpt-4.1",
      expectedUrl: "https://api.openai.com/v1/chat/completions",
      expectedAuthHeader: "authorization",
      expectedAuthValue: "Bearer sk-chat",
      assertBody: (body: Record<string, unknown>) => {
        expect(body.model).toBe("gpt-4.1");
        expect(body.stream).toBe(true);
        expect(body.messages).toEqual([
          { role: "system", content: "Sys" },
          { role: "user", content: "Hi" },
        ]);
      },
      response: () => ({
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream" },
        json: async () => ({}),
        body: sseBody([
          JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
          "[DONE]",
        ]),
      }),
    },
    {
      name: "openai-responses",
      input: {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: null,
        credential: "sk-resp",
      } as AiClientInput,
      modelId: "gpt-4.1",
      expectedUrl: "https://api.openai.com/v1/responses",
      expectedAuthHeader: "authorization",
      expectedAuthValue: "Bearer sk-resp",
      assertBody: (body: Record<string, unknown>) => {
        expect(body.model).toBe("gpt-4.1");
        expect(body.stream).toBe(true);
      },
      response: () => responsesSse("ok"),
    },
    {
      name: "anthropic-messages",
      input: {
        providerTypeId: "anthropic",
        api: "anthropic-messages",
        baseUrl: null,
        credential: "sk-ant",
      } as AiClientInput,
      modelId: "claude-haiku-4-5",
      expectedUrl: "https://api.anthropic.com/v1/messages",
      expectedAuthHeader: "x-api-key",
      expectedAuthValue: "sk-ant",
      assertBody: (body: Record<string, unknown>) => {
        expect(body.model).toBe("claude-haiku-4-5");
        expect(body.stream).toBe(true);
      },
      response: () => anthropicSse("ok"),
    },
    {
      name: "google-generative-ai",
      input: {
        providerTypeId: "gemini",
        api: "google-generative-ai",
        baseUrl: null,
        credential: "AIza-gen",
      } as AiClientInput,
      modelId: "gemini-2.5-flash",
      expectedUrl:
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
      expectedAuthHeader: "x-goog-api-key",
      expectedAuthValue: "AIza-gen",
      assertBody: (body: Record<string, unknown>) => {
        expect(Array.isArray(body.contents)).toBe(true);
      },
      response: () => geminiSse("ok"),
    },
    {
      name: "gemini-interactions",
      input: {
        providerTypeId: "gemini",
        api: "gemini-interactions",
        baseUrl: null,
        credential: "AIza-int",
      } as AiClientInput,
      modelId: "gemini-3.8-flash",
      expectedUrl: "https://generativelanguage.googleapis.com/v1/interactions",
      expectedAuthHeader: "x-goog-api-key",
      expectedAuthValue: "AIza-int",
      assertBody: (body: Record<string, unknown>) => {
        expect(body.model).toBe("gemini-3.8-flash");
        expect(body.stream).toBe(true);
        expect(body.input).toBe("Hi");
      },
      response: () =>
        rawResponsesSse(
          [
            { type: "step.start", index: 0, step: { type: "model_output" } },
            { type: "step.delta", index: 0, delta: { type: "text", text: "ok" } },
            {
              type: "interaction.completed",
              interaction: {
                status: "completed",
                steps: [{ type: "model_output", content: [{ type: "text", text: "ok" }] }],
              },
            },
          ].map((event) => ({ ...event, event_type: event.type })),
        ),
    },
  ];

  for (const route of routes) {
    const harness = createBuiltInHarness(async () => route.response());
    const partials: string[] = [];
    const text = await harness.client.streamText(
      route.input,
      { modelId: route.modelId, system: "Sys", user: "Hi" },
      { onText: (next) => partials.push(next) },
    );
    expect({ route: route.name, text }).toEqual({ route: route.name, text: "ok" });
    expect({ route: route.name, finalPartial: partials.at(-1) }).toEqual({
      route: route.name,
      finalPartial: "ok",
    });
    expect(partials.length).toBeGreaterThanOrEqual(1);
    expect({ route: route.name, count: harness.requests.length }).toEqual({
      route: route.name,
      count: 1,
    });
    expect(harness.requests[0]!.url).toBe(route.expectedUrl);
    expect(
      new Headers(harness.requests[0]!.headers as HeadersInit).get(route.expectedAuthHeader),
    ).toBe(route.expectedAuthValue);
    route.assertBody(JSON.parse(harness.requests[0]!.body!) as Record<string, unknown>);
  }

  const unintegrated = createBuiltInHarness(async () => {
    throw new Error("must not send HTTP request for google-interactions");
  });
  await expectClientError(
    () =>
      unintegrated.client.generateText(
        {
          providerTypeId: "custom",
          api: "google-interactions",
          baseUrl: "https://proxy.example.com/gemini",
          credential: "AIza-oauth",
        },
        { modelId: "gemini-3.8-flash", system: "Sys", user: "Hi" },
      ),
    { kind: "invalid_request", message: t("models.error.unsupportedProtocol") },
  );
  expect(unintegrated.requests).toEqual([]);
});

test("OpenCode Go: production provider sends all four APIs, overrides, manual model, and custom root with accurate URLs, headers, and session boundary", async () => {
  const officialHarness = createBuiltInHarness(async (url) => {
    if (url.includes("/responses")) return responsesSse("Go Responses OK");
    if (url.includes("/messages")) return anthropicSse("Go Messages OK");
    if (url.includes(":streamGenerateContent")) return geminiSse("Go Google OK");
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "Go Chat OK" } }] }),
    };
  });

  // Builtin catalog works with zero HTTP and testConnection refuses offline check.
  const catalog = await officialHarness.client.discoverModels({
    providerTypeId: "opencode-go",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-go-prod",
  });
  expect(catalog.some((m) => m.modelKey === "deepseek-v4.1-flash")).toBe(true);
  expect(catalog.some((m) => m.modelKey === "grok-4.7")).toBe(true);
  expect(catalog.some((m) => m.modelKey === "minimax-m3")).toBe(true);
  expect(catalog.some((m) => m.modelKey === "gemini-4-argon")).toBe(true);
  expect(officialHarness.requests).toEqual([]);
  await expectClientError(
    () =>
      officialHarness.client.testConnection({
        providerTypeId: "opencode-go",
        api: "openai-completions",
        baseUrl: null,
        credential: "sk-go-prod",
      }),
    { kind: "invalid_request", message: t("models.error.builtinTestUnsupported") },
  );

  // Blank key rejects before any HTTP call.
  await expectClientError(
    () =>
      officialHarness.client.generateText(
        {
          providerTypeId: "opencode-go",
          api: "openai-completions",
          baseUrl: null,
          credential: "   ",
        },
        { modelId: "deepseek-v4.1-flash", system: "Sys", user: "Hi" },
      ),
    { kind: "auth", message: t("protocol.error.keyRequired") },
  );
  expect(officialHarness.requests).toEqual([]);

  const officialCases = [
    {
      api: "openai-completions" as const,
      modelId: "deepseek-v4.1-flash",
      expectedUrl: "https://opencode.ai/inference/go/openai/v1/chat/completions",
      authHeader: "authorization",
      authValue: "Bearer sk-go-prod",
      expectedText: "Go Chat OK",
      assertBody: (body: Record<string, unknown>) => {
        expect(body.model).toBe("deepseek-v4.1-flash");
        expect(body.max_tokens).toBe(384_000);
      },
    },
    {
      api: "openai-responses" as const,
      modelId: "grok-4.7",
      expectedUrl: "https://opencode.ai/inference/go/openai/v1/responses",
      authHeader: "authorization",
      authValue: "Bearer sk-go-prod",
      expectedText: "Go Responses OK",
      assertBody: (body: Record<string, unknown>) => {
        expect(body.model).toBe("grok-4.7");
        // Pi Responses clamps default max_output_tokens to model.contextWindow (500,000) minus prompt budget.
        expect(typeof body.max_output_tokens).toBe("number");
        expect(body.max_output_tokens as number).toBeGreaterThan(400_000);
        expect(body.max_output_tokens as number).toBeLessThanOrEqual(500_000);
      },
    },
    {
      api: "anthropic-messages" as const,
      modelId: "minimax-m3",
      expectedUrl: "https://opencode.ai/inference/go/anthropic/v1/messages",
      authHeader: "x-api-key",
      authValue: "sk-go-prod",
      expectedText: "Go Messages OK",
      assertBody: (body: Record<string, unknown>) => {
        expect(body.model).toBe("minimax-m3");
        expect(body.max_tokens).toBe(131_072);
      },
    },
    {
      api: "google-generative-ai" as const,
      modelId: "gemini-4-argon",
      expectedUrl:
        "https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse",
      authHeader: "x-goog-api-key",
      authValue: "sk-go-prod",
      expectedText: "Go Google OK",
      assertBody: (body: Record<string, unknown>) => {
        expect(
          (body.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens,
        ).toBe(65_536);
      },
    },
  ];

  for (const [index, entry] of officialCases.entries()) {
    const text = await officialHarness.client.generateText(
      {
        providerTypeId: "opencode-go",
        api: entry.api,
        baseUrl: null,
        credential: "sk-go-prod",
      },
      { modelId: entry.modelId, system: "Sys", user: "Hi" },
    );
    expect(text).toBe(entry.expectedText);
    const req = officialHarness.requests[index]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe(entry.expectedUrl);
    const headers = new Headers(req.headers as HeadersInit);
    expect(headers.get(entry.authHeader)).toBe(entry.authValue);
    const session = headers.get("x-opencode-session");
    expect(typeof session === "string" && session.trim().length > 0).toBe(true);
    entry.assertBody(JSON.parse(req.body!) as Record<string, unknown>);
  }

  // Explicit API override on deepseek-v4.1-flash (natively openai-completions -> anthropic-messages)
  const overrideText = await officialHarness.client.generateText(
    {
      providerTypeId: "opencode-go",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-go-prod",
      modelFacts: {
        capabilities: { text: true, image: false, pdf: false, video: false },
        contextLimit: 100_000,
        maxTokens: 2_048,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
      },
    },
    { modelId: "deepseek-v4.1-flash", system: "Sys", user: "Hi" },
    { sessionId: "sess-go-override" },
  );
  expect(overrideText).toBe("Go Messages OK");
  const overrideReq = officialHarness.requests[4]!;
  expect(overrideReq.url).toBe("https://opencode.ai/inference/go/anthropic/v1/messages");
  const overrideHeaders = new Headers(overrideReq.headers as HeadersInit);
  expect(overrideHeaders.get("x-api-key")).toBe("sk-go-prod");
  expect(overrideHeaders.get("x-opencode-session")).toBe("sess-go-override");
  const overrideBody = JSON.parse(overrideReq.body!) as Record<string, unknown>;
  expect(overrideBody.model).toBe("deepseek-v4.1-flash");
  expect(overrideBody.max_tokens).toBe(2_048);
  expect(overrideBody.store).toBeUndefined();

  // Unknown manual model on official Go root still enters Go Pi factory and receives session header.
  const manualText = await officialHarness.client.generateText(
    {
      providerTypeId: "opencode-go",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk-go-prod",
    },
    { modelId: "manual-custom-go", system: "Sys", user: "Hi" },
    { sessionId: "sess-go-manual" },
  );
  expect(manualText).toBe("Go Responses OK");
  const manualReq = officialHarness.requests[5]!;
  expect(manualReq.url).toBe("https://opencode.ai/inference/go/openai/v1/responses");
  const manualHeaders = new Headers(manualReq.headers as HeadersInit);
  expect(manualHeaders.get("authorization")).toBe("Bearer sk-go-prod");
  expect(manualHeaders.get("x-opencode-session")).toBe("sess-go-manual");

  // Custom non-official root appends API path once, keeps direct Pi binding, and omits x-opencode-session.
  const relayHarness = createBuiltInHarness(async (url) => {
    if (url.includes("/responses")) return responsesSse("Relay Responses OK");
    if (url.includes("/messages")) return anthropicSse("Relay Messages OK");
    if (url.includes(":streamGenerateContent")) return geminiSse("Relay Google OK");
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "Relay Chat OK" } }] }),
    };
  });
  const relayCases = [
    {
      api: "openai-completions" as const,
      modelId: "deepseek-v4.1-flash",
      baseUrl: "https://relay.example.test/go",
      expectedUrl: "https://relay.example.test/go/openai/v1/chat/completions",
      expectedText: "Relay Chat OK",
    },
    {
      api: "openai-completions" as const,
      modelId: "deepseek-v4.1-flash",
      baseUrl: "https://relay.example.test/go/openai/v1",
      expectedUrl: "https://relay.example.test/go/openai/v1/chat/completions",
      expectedText: "Relay Chat OK",
    },
    {
      api: "openai-responses" as const,
      modelId: "grok-4.7",
      baseUrl: "https://relay.example.test/go",
      expectedUrl: "https://relay.example.test/go/openai/v1/responses",
      expectedText: "Relay Responses OK",
    },
    {
      api: "anthropic-messages" as const,
      modelId: "minimax-m3",
      baseUrl: "https://relay.example.test/go/anthropic",
      expectedUrl: "https://relay.example.test/go/anthropic/v1/messages",
      expectedText: "Relay Messages OK",
    },
    {
      api: "google-generative-ai" as const,
      modelId: "gemini-4-argon",
      baseUrl: "https://relay.example.test/go",
      expectedUrl:
        "https://relay.example.test/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse",
      expectedText: "Relay Google OK",
    },
  ];
  for (const [index, entry] of relayCases.entries()) {
    const text = await relayHarness.client.generateText(
      {
        providerTypeId: "opencode-go",
        api: entry.api,
        baseUrl: entry.baseUrl,
        credential: "sk-go-relay",
      },
      { modelId: entry.modelId, system: "Sys", user: "Hi" },
      { sessionId: "sess-never-relay" },
    );
    expect(text).toBe(entry.expectedText);
    const req = relayHarness.requests[index]!;
    expect(req.url).toBe(entry.expectedUrl);
    expect(new Headers(req.headers as HeadersInit).get("x-opencode-session")).toBeNull();
  }
});
