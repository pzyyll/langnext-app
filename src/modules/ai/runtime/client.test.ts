import { t } from "nsh/i18n";
import { expect, open, test } from "nsh/test";
import { anthropicProtocol } from "../protocols/anthropic";
import { geminiProtocol } from "../protocols/gemini";
import { geminiV1BetaProtocol } from "../protocols/gemini-v1beta";
import { openAIChatProtocol } from "../protocols/openai-chat";
import { openAIResponsesProtocol } from "../protocols/openai-responses";
import { anthropicProvider } from "../providers/anthropic/definition";
import { customProvider } from "../providers/custom/definition";
import { deepseekProvider } from "../providers/deepseek/definition";
import { geminiProvider } from "../providers/gemini/definition";
import { openaiProvider } from "../providers/openai/definition";
import {
  createCatalog,
  type CatalogDeps,
  type CatalogIndex,
  type DownloadedCatalog,
} from "../../../services/models-dev/catalog";
import type { StructuredOutputRequest } from "../contracts/json-schema";
import { createAiClient, type AiClientInput } from "./client";
import { createJsonHttpClient } from "./http";
import type { FetchLike, HttpResponseLike } from "../../../services/http";
import { createAiRegistry } from "./registry";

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
  registry.registerProtocol(openAIChatProtocol);
  registry.registerProvider({
    id: "example:provider",
    labelKey: "models.preset.custom",
    allowedProtocolIds: ["openai-compatible"],
    defaultProtocolId: "openai-compatible",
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
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "model-a" }] }) };
  };

  return {
    client: createAiClient({
      registry,
      http: createJsonHttpClient({ fetchImpl: fetchImpl ?? capture }),
      privateHttp: createJsonHttpClient({
        fetchImpl: options.privateFetchImpl ?? fetchImpl ?? capture,
      }),
    }),
    requests,
  };
}

function input(overrides: Partial<AiClientInput> = {}): AiClientInput {
  return {
    providerTypeId: "example:provider",
    protocolId: "openai-compatible",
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

test("ai client: resolves a model target through the selected protocol", () => {
  const harness = createHarness();
  const target = harness.client.resolveRequestTarget(input(), {
    kind: "model",
    modelId: "gpt-4.1",
  });

  expect(target.method).toBe("POST");
  expect(target.url).toBe("https://proxy.example.com/ai/v1/chat/completions");
  expect(target.headers.Authorization).toBe("Bearer sk-dummy");
});

test("ai client: rejects a protocol the provider does not allow", async () => {
  const harness = createHarness();
  await expectClientError(() => harness.client.testConnection(input({ protocolId: "anthropic" })), {
    kind: "invalid_request",
    message: t("models.error.unsupportedProtocol"),
  });
  expect(harness.requests).toEqual([]);
});

test("ai client: requires a root when the provider has no default", async () => {
  const registry = createAiRegistry();
  registry.registerProtocol(openAIChatProtocol);
  registry.registerProvider({
    id: "example:custom",
    labelKey: "models.preset.custom",
    allowedProtocolIds: ["openai-compatible"],
    defaultProtocolId: "openai-compatible",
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
  registry.registerProtocol(openAIChatProtocol);
  registry.registerProtocol(openAIResponsesProtocol);
  registry.registerProtocol(anthropicProtocol);
  registry.registerProtocol(geminiProtocol);
  registry.registerProtocol(geminiV1BetaProtocol);
  registry.registerProvider(openaiProvider);
  registry.registerProvider(geminiProvider);
  registry.registerProvider(anthropicProvider);
  registry.registerProvider(deepseekProvider);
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
    if (fetchImpl) return fetchImpl(url, init);
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "model-a" }] }) };
  };
  return {
    client: createAiClient({
      registry,
      http: createJsonHttpClient({ fetchImpl: capture }),
      loadCatalog,
    }),
    requests,
  };
}

test("ai client: DeepSeek catalog stays shared with Messages selected", async () => {
  const harness = createBuiltInHarness();

  const result = await harness.client.testConnection({
    providerTypeId: "deepseek",
    protocolId: "anthropic",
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

test("ai client: DeepSeek Messages preserves its proxy origin", () => {
  const harness = createBuiltInHarness();

  for (const baseUrl of [
    "https://proxy.example.com/deepseek",
    "https://proxy.example.com/deepseek/v1",
    "https://proxy.example.com/deepseek/anthropic",
    "https://proxy.example.com/deepseek/anthropic/v1",
  ]) {
    const target = harness.client.resolveRequestTarget(
      {
        providerTypeId: "deepseek",
        protocolId: "anthropic",
        baseUrl,
        credential: "sk-ds-dummy",
      },
      { kind: "model", modelId: "deepseek-chat" },
    );
    expect(target.url).toBe("https://proxy.example.com/deepseek/anthropic/v1/messages");
    expect(target.headers["x-api-key"]).toBe("sk-ds-dummy");
    expect(target.headers["anthropic-version"]).toBe("2023-06-01");
  }
});

test("ai client: provider policy sets defaults, fixed choices, and real roots", () => {
  const harness = createBuiltInHarness();
  const registry = createAiRegistry();
  registerBuiltIns(registry);

  expect(registry.getProvider("openai").defaultProtocolId).toBe("openai-responses");
  expect(registry.getProvider("gemini").allowedProtocolIds).toEqual(["gemini", "gemini-v1beta"]);
  expect(registry.getProvider("anthropic").allowedProtocolIds).toEqual(["anthropic"]);
  expect(registry.getProvider("custom").defaultBaseUrl).toBeNull();
  expect(registry.getProvider("custom").allowedProtocolIds).toEqual([
    "openai-compatible",
    "openai-responses",
    "anthropic",
    "gemini",
    "gemini-v1beta",
  ]);
  expect(registry.getProvider("gemini").catalogProviderId).toBe("google");

  const openaiModel = harness.client.resolveRequestTarget(
    { providerTypeId: "openai", protocolId: "openai-responses", baseUrl: null, credential: "sk" },
    { kind: "model", modelId: "gpt-4.1" },
  );
  expect(openaiModel.url).toBe("https://api.openai.com/v1/responses");

  const geminiModel = harness.client.resolveRequestTarget(
    { providerTypeId: "gemini", protocolId: "gemini", baseUrl: null, credential: "AIza" },
    { kind: "model", modelId: "gemini-3.8-flash" },
  );
  expect(geminiModel.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
  expect(geminiModel.headers["x-goog-api-key"]).toBe("AIza");
  expect(geminiModel.headers["Api-Revision"]).toBe("2026-05-20");

  const geminiRelayModel = harness.client.resolveRequestTarget(
    {
      providerTypeId: "gemini",
      protocolId: "gemini",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza",
    },
    { kind: "model", modelId: "gemini-3.8-flash" },
  );
  expect(geminiRelayModel.url).toBe("https://proxy.example.com/gemini/v1/interactions");

  const geminiV1BetaModel = harness.client.resolveRequestTarget(
    {
      providerTypeId: "gemini",
      protocolId: "gemini-v1beta",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza",
    },
    { kind: "model", modelId: "gemini-2.5-flash" },
  );
  expect(geminiV1BetaModel.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=AIza",
  );

  const anthropicModel = harness.client.resolveRequestTarget(
    { providerTypeId: "anthropic", protocolId: "anthropic", baseUrl: null, credential: "sk-ant" },
    { kind: "model", modelId: "claude-sonnet-4" },
  );
  expect(anthropicModel.url).toBe("https://api.anthropic.com/v1/messages");
  expect(anthropicModel.headers["anthropic-version"]).toBe("2026-10-21");

  const anthropicCatalog = harness.client.resolveRequestTarget(
    { providerTypeId: "anthropic", protocolId: "anthropic", baseUrl: null, credential: "sk-ant" },
    { kind: "catalog" },
  );
  expect(anthropicCatalog.url).toBe("https://api.anthropic.com/v1/models");
  expect(anthropicCatalog.headers["anthropic-version"]).toBe("2026-10-21");
});

test("ai client: a disallowed protocol rejects even for fixed-catalog discovery", async () => {
  const harness = createBuiltInHarness();
  await expectClientError(
    () =>
      harness.client.testConnection({
        providerTypeId: "deepseek",
        protocolId: "gemini",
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
        protocolId: "openai-compatible",
        baseUrl: "  ",
        credential: "sk",
      }),
    { kind: "invalid_request", message: t("models.error.baseUrlRequired") },
  );
  expect(harness.requests).toEqual([]);
});

test("ai client: provider root policy cannot switch the configured origin", async () => {
  const registry = createAiRegistry();
  registry.registerProtocol(openAIChatProtocol);
  registry.registerProvider({
    id: "example:redirect",
    labelKey: "models.preset.custom",
    allowedProtocolIds: ["openai-compatible"],
    defaultProtocolId: "openai-compatible",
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
        protocolId: "openai-compatible",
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
  protocolId: "gemini",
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
      contextLimit: 500_000,
      maxTokens: 65_536,
      capabilities: { text: true, image: true, pdf: true, video: true },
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
      contextLimit: 262_144,
      maxTokens: 32_768,
      capabilities: { text: true, image: true, pdf: false, video: false },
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
      capabilities: { text: true, image: true, pdf: true, video: false },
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
    capabilities: { text: true, image: true, pdf: true, video: true },
    contextLimit: 1_048_576,
    maxTokens: 65_536,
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
  const harness = createBuiltInHarness(geminiListing(), () => pendingCatalog);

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

test("provider routing: OpenAI Chat Completions catalog and model targets preserve prefix", () => {
  const harness = createBuiltInHarness();

  const catalog = harness.client.resolveRequestTarget(
    {
      providerTypeId: "openai",
      protocolId: "openai-compatible",
      baseUrl: "https://proxy.example.com/openai/v1/",
      credential: "sk-dummy",
    },
    { kind: "catalog" },
  );
  expect(catalog.method).toBe("GET");
  expect(catalog.url).toBe("https://proxy.example.com/openai/v1/models");
  expect(catalog.headers.Authorization).toBe("Bearer sk-dummy");

  const model = harness.client.resolveRequestTarget(
    {
      providerTypeId: "openai",
      protocolId: "openai-compatible",
      baseUrl: "https://proxy.example.com/openai/v1",
      credential: "sk-dummy",
    },
    { kind: "model", modelId: "gpt-4.1" },
  );
  expect(model.method).toBe("POST");
  expect(model.url).toBe("https://proxy.example.com/openai/v1/chat/completions");
  expect(model.headers.Authorization).toBe("Bearer sk-dummy");
});

test("provider routing: OpenAI Responses catalog and model targets preserve prefix", () => {
  const harness = createBuiltInHarness();

  const catalog = harness.client.resolveRequestTarget(
    {
      providerTypeId: "openai",
      protocolId: "openai-responses",
      baseUrl: null,
      credential: "sk-dummy",
    },
    { kind: "catalog" },
  );
  expect(catalog.method).toBe("GET");
  expect(catalog.url).toBe("https://api.openai.com/v1/models");
  expect(catalog.headers.Authorization).toBe("Bearer sk-dummy");

  const model = harness.client.resolveRequestTarget(
    {
      providerTypeId: "openai",
      protocolId: "openai-responses",
      baseUrl: "https://gateway.example.com/ai/v1",
      credential: "sk-dummy",
    },
    { kind: "model", modelId: "gpt-4.1" },
  );
  expect(model.method).toBe("POST");
  expect(model.url).toBe("https://gateway.example.com/ai/v1/responses");
  expect(model.headers.Authorization).toBe("Bearer sk-dummy");
});

test("provider routing: Anthropic Messages catalog and model targets preserve prefix", () => {
  const harness = createBuiltInHarness();

  const catalog = harness.client.resolveRequestTarget(
    {
      providerTypeId: "anthropic",
      protocolId: "anthropic",
      baseUrl: "https://proxy.example.com/claude/v1",
      credential: "sk-ant-dummy",
    },
    { kind: "catalog", queryExtras: { after_id: "claude-3-7" } },
  );
  expect(catalog.method).toBe("GET");
  expect(catalog.url).toBe("https://proxy.example.com/claude/v1/models?after_id=claude-3-7");
  expect(catalog.headers["x-api-key"]).toBe("sk-ant-dummy");
  expect(catalog.headers["anthropic-version"]).toBe("2023-06-01");

  const model = harness.client.resolveRequestTarget(
    {
      providerTypeId: "anthropic",
      protocolId: "anthropic",
      baseUrl: "https://proxy.example.com/claude",
      credential: "sk-ant-dummy",
    },
    { kind: "model", modelId: "claude-sonnet-4-20250514" },
  );
  expect(model.method).toBe("POST");
  expect(model.url).toBe("https://proxy.example.com/claude/v1/messages");
  expect(model.headers["x-api-key"]).toBe("sk-ant-dummy");
  expect(model.headers["anthropic-version"]).toBe("2023-06-01");
});

test("provider routing: Gemini API catalog and model targets preserve prefix", () => {
  const harness = createBuiltInHarness();

  const catalog = harness.client.resolveRequestTarget(
    {
      providerTypeId: "gemini",
      protocolId: "gemini",
      baseUrl: "https://proxy.example.com/gemini/v1beta",
      credential: "AIza-dummy",
    },
    { kind: "catalog", queryExtras: { pageToken: "next-page" } },
  );
  expect(catalog.method).toBe("GET");
  expect(catalog.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models?pageToken=next-page&key=AIza-dummy",
  );

  const model = harness.client.resolveRequestTarget(
    {
      providerTypeId: "custom",
      protocolId: "gemini-v1beta",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza-dummy",
    },
    { kind: "model", modelId: "gemini-2.5-flash" },
  );
  expect(model.method).toBe("POST");
  expect(model.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-dummy",
  );
});

test("provider routing: DeepSeek shares GET /models and routes Messages to /anthropic/v1/messages", () => {
  const harness = createBuiltInHarness();

  const catalogWithMessages = harness.client.resolveRequestTarget(
    {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: null,
      credential: "sk-ds-dummy",
    },
    { kind: "catalog" },
  );
  expect(catalogWithMessages.method).toBe("GET");
  expect(catalogWithMessages.url).toBe("https://api.deepseek.com/models");
  expect(catalogWithMessages.headers.Authorization).toBe("Bearer sk-ds-dummy");

  const messagesTarget = harness.client.resolveRequestTarget(
    {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: "https://proxy.example.com/deepseek",
      credential: "sk-ds-dummy",
    },
    { kind: "model", modelId: "deepseek-chat" },
  );
  expect(messagesTarget.method).toBe("POST");
  expect(messagesTarget.url).toBe("https://proxy.example.com/deepseek/anthropic/v1/messages");
  expect(messagesTarget.headers["x-api-key"]).toBe("sk-ds-dummy");
  expect(messagesTarget.headers["anthropic-version"]).toBe("2023-06-01");

  const responsesTarget = harness.client.resolveRequestTarget(
    {
      providerTypeId: "deepseek",
      protocolId: "openai-responses",
      baseUrl: null,
      credential: "sk-ds-dummy",
    },
    { kind: "model", modelId: "deepseek-reasoner" },
  );
  expect(responsesTarget.method).toBe("POST");
  expect(responsesTarget.url).toBe("https://api.deepseek.com/responses");
  expect(responsesTarget.headers.Authorization).toBe("Bearer sk-ds-dummy");
});

test("provider routing: Custom without base URL rejects instead of falling back", () => {
  const harness = createBuiltInHarness();

  expect(() =>
    harness.client.resolveRequestTarget(
      {
        providerTypeId: "custom",
        protocolId: "openai-compatible",
        baseUrl: "   ",
        credential: "sk-dummy",
      },
      { kind: "catalog" },
    ),
  ).toThrow("Base URL is required");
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
      protocolId: "openai-compatible",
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
    stream: false,
    temperature: 0.2,
    max_completion_tokens: 256,
  });
});

test("text generation: preserves provider root policy, credential header, and model API override across all protocols", async () => {
  const responses: Array<Record<string, unknown>> = [
    { output: [{ type: "message", content: [{ type: "output_text", text: "Bonjour" }] }] },
    { content: [{ type: "text", text: "Bonjour" }] },
    {
      status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text: "Bonjour" }] }],
    },
  ];
  let index = 0;
  const harness = createBuiltInHarness(async () => {
    const body = responses[index] ?? {};
    index += 1;
    return { ok: true, status: 200, json: async () => body };
  });

  const openaiResp = await harness.client.generateText(
    {
      providerTypeId: "openai",
      protocolId: "openai-responses",
      baseUrl: null,
      credential: "sk-oai",
    },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
  );
  expect(openaiResp).toBe("Bonjour");
  expect(harness.requests[0]!.url).toBe("https://api.openai.com/v1/responses");
  expect(harness.requests[0]!.headers.Authorization).toBe("Bearer sk-oai");

  const deepseekMessages = await harness.client.generateText(
    {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: "https://proxy.example.com/deepseek",
      credential: "sk-ds",
    },
    { modelId: "deepseek-chat", system: "Sys", user: "Hello", maxOutputTokens: 500 },
  );
  expect(deepseekMessages).toBe("Bonjour");
  expect(harness.requests[1]!.url).toBe("https://proxy.example.com/deepseek/anthropic/v1/messages");
  expect(harness.requests[1]!.headers["x-api-key"]).toBe("sk-ds");
  expect(JSON.parse(harness.requests[1]!.body!)).toMatchObject({ max_tokens: 500 });

  const geminiText = await harness.client.generateText(
    {
      providerTypeId: "gemini",
      protocolId: "gemini",
      baseUrl: null,
      credential: "AIza-gem",
    },
    { modelId: "gemini-2.5-flash", system: "Sys", user: "Hello" },
  );
  expect(geminiText).toBe("Bonjour");
  expect(harness.requests[2]!.url).toBe(
    "https://generativelanguage.googleapis.com/v1/interactions",
  );
  expect(harness.requests[2]!.headers["x-goog-api-key"]).toBe("AIza-gem");
  expect(harness.requests[2]!.headers["Api-Revision"]).toBe("2026-05-20");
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
      protocolId: "openai-compatible",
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
          protocolId: "openai-compatible",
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
          protocolId: "openai-compatible",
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
          protocolId: "openai-compatible",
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
          protocolId: "openai-compatible",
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
        protocolId: "gemini-v1beta",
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

test("text streaming: the client forwards deltas and resolves with the full text", async () => {
  const harness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    body: sseBody([
      '{"choices":[{"delta":{"content":"Bon"}}]}',
      '{"choices":[{"delta":{"content":"jour"}}]}',
      "[DONE]",
    ]),
  }));

  const partials: string[] = [];
  const text = await harness.client.streamText(
    { providerTypeId: "openai", protocolId: "openai-compatible", baseUrl: null, credential: "sk" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello", disableReasoning: true },
    { onText: (next) => partials.push(next) },
  );

  expect(text).toBe("Bonjour");
  expect(partials).toEqual(["Bon", "Bonjour"]);
  expect(harness.requests[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
  expect(JSON.parse(harness.requests[0]!.body!)).toMatchObject({
    stream: true,
    reasoning_effort: "none",
  });
});

test("text streaming: a rejected reasoning hint is retried once without it", async () => {
  let calls = 0;
  const harness = createBuiltInHarness(async () => {
    calls += 1;
    if (calls === 1) {
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: { message: "Unsupported parameter: reasoning_effort" } }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => JSON.stringify({ choices: [{ message: { content: "Bonjour" } }] }),
    };
  });

  const text = await harness.client.streamText(
    { providerTypeId: "openai", protocolId: "openai-compatible", baseUrl: null, credential: "sk" },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello", disableReasoning: true },
    { onText: () => {} },
  );

  expect(text).toBe("Bonjour");
  expect(harness.requests).toHaveLength(2);
  expect(JSON.parse(harness.requests[0]!.body!)).toMatchObject({ reasoning_effort: "none" });
  const retried = JSON.parse(harness.requests[1]!.body!) as Record<string, unknown>;
  expect(retried.reasoning_effort).toBeUndefined();
});

test("text generation: a rejected reasoning hint is retried once without it", async () => {
  let calls = 0;
  const harness = createBuiltInHarness(async () => {
    calls += 1;
    if (calls === 1) {
      return { ok: false, status: 400, json: async () => ({ error: { message: "bad field" } }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: "text", text: "FR" }] }),
    };
  });

  const text = await harness.client.generateText(
    { providerTypeId: "anthropic", protocolId: "anthropic", baseUrl: null, credential: "sk" },
    { modelId: "claude-haiku", system: "Detect", user: "Bonjour", disableReasoning: true },
  );

  expect(text).toBe("FR");
  expect(harness.requests).toHaveLength(2);
  expect(JSON.parse(harness.requests[0]!.body!)).toMatchObject({
    thinking: { type: "disabled" },
  });
  const retried = JSON.parse(harness.requests[1]!.body!) as Record<string, unknown>;
  expect(retried.thinking).toBeUndefined();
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
          protocolId: "openai-compatible",
          baseUrl: null,
          credential: "sk",
        },
        { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
        { timeoutMs: 10, onText: () => {} },
      ),
    { kind: "timeout", message: t("protocol.error.timeout") },
  );
});

const NATIVE_SCHEMA_REQUEST: StructuredOutputRequest = {
  name: "dictionary_entry",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["found", "term"],
    properties: {
      found: { type: "boolean" },
      term: { type: "string" },
    },
  },
};

function errorResponse(status: number, body: unknown): HttpResponseLike {
  const raw = JSON.stringify(body);
  return {
    ok: false,
    status,
    json: async () => body,
    text: async () => raw,
  };
}

test("native text rejection: classifies explicit format rejections across adapters without retry or raw detail leak", async () => {
  const cases = [
    {
      label: "openai chat",
      conn: {
        providerTypeId: "openai",
        protocolId: "openai-compatible",
        baseUrl: null,
        credential: "sk-secret",
      } satisfies AiClientInput,
      modelId: "gpt-4-turbo",
      errorBody: {
        error: {
          message:
            "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model. secret-leak",
          type: "invalid_request_error",
          param: "response_format",
          code: "unsupported_parameter",
        },
      },
      assertFormat: (body: Record<string, unknown>) => {
        expect(body.response_format).toBeDefined();
      },
    },
    {
      label: "openai responses",
      conn: {
        providerTypeId: "openai",
        protocolId: "openai-responses",
        baseUrl: null,
        credential: "sk-secret",
      } satisfies AiClientInput,
      modelId: "gpt-4-turbo",
      errorBody: {
        error: {
          message:
            "Invalid parameter: 'text.format' of type 'json_schema' is not supported with this model. secret-leak",
          type: "invalid_request_error",
          param: "text.format",
          code: "unsupported_parameter",
        },
      },
      assertFormat: (body: Record<string, unknown>) => {
        expect(body.text).toBeDefined();
      },
    },
    {
      label: "anthropic",
      conn: {
        providerTypeId: "anthropic",
        protocolId: "anthropic",
        baseUrl: null,
        credential: "sk-ant",
      } satisfies AiClientInput,
      modelId: "claude-3-5-haiku",
      errorBody: {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "output_config.format: Extra inputs are not permitted secret-leak",
        },
      },
      assertFormat: (body: Record<string, unknown>) => {
        expect(body.output_config).toBeDefined();
      },
    },
    {
      label: "gemini official interactions",
      conn: {
        providerTypeId: "gemini",
        protocolId: "gemini",
        baseUrl: null,
        credential: "AIza-gem",
      } satisfies AiClientInput,
      modelId: "gemini-3.8-flash",
      errorBody: {
        error: {
          code: "invalid_request",
          message: "Structured outputs are not supported for 'response_format'. secret-leak",
        },
      },
      assertFormat: (body: Record<string, unknown>) => {
        expect(body.response_format).toBeDefined();
      },
    },
    {
      label: "gemini gateway generateContent",
      conn: {
        providerTypeId: "custom",
        protocolId: "gemini-v1beta",
        baseUrl: "https://proxy.example.com/gemini",
        credential: "AIza-gem",
      } satisfies AiClientInput,
      modelId: "gemini-2.0-flash-lite",
      errorBody: {
        error: {
          code: 400,
          message:
            "Unknown name \"responseFormat\" at 'generation_config': Cannot find field. secret-leak",
          status: "INVALID_ARGUMENT",
        },
      },
      assertFormat: (body: Record<string, unknown>) => {
        expect(
          (body.generationConfig as Record<string, unknown> | undefined)?.responseFormat,
        ).toBeDefined();
      },
    },
  ];

  for (const item of cases) {
    const harness = createBuiltInHarness(async () => errorResponse(400, item.errorBody));
    let caught: unknown = null;
    try {
      await harness.client.generateText(item.conn, {
        modelId: item.modelId,
        system: "Lookup",
        user: "x",
        disableReasoning: true,
        structuredOutput: NATIVE_SCHEMA_REQUEST,
      });
    } catch (error) {
      caught = error;
    }

    expect(harness.requests).toHaveLength(1);
    item.assertFormat(JSON.parse(harness.requests[0]!.body!) as Record<string, unknown>);
    expect(caught).toMatchObject({
      name: "ProviderProtocolError",
      kind: "invalid_request",
      status: 400,
      reason: "structured_output_unsupported",
      message: t("protocol.error.structuredOutputUnsupported"),
    });
    expect((caught as Error).message).not.toContain("secret-leak");
  }
});

test("native text rejection: retries once without reasoning hint on explicit reasoning rejection while preserving schema", async () => {
  const cases = [
    {
      conn: {
        providerTypeId: "openai",
        protocolId: "openai-compatible",
        baseUrl: null,
        credential: "sk",
      } satisfies AiClientInput,
      modelId: "m-1",
      errorBody: {
        error: {
          message: "Unsupported parameter: 'reasoning_effort' is not supported with this model.",
          param: "reasoning_effort",
          code: "unsupported_parameter",
        },
      },
      reasoningKey: "reasoning_effort",
      formatKey: "response_format",
      okBody: {
        choices: [{ message: { content: '{"found":false,"term":"x"}' }, finish_reason: "stop" }],
      },
    },
    {
      conn: {
        providerTypeId: "openai",
        protocolId: "openai-responses",
        baseUrl: null,
        credential: "sk",
      } satisfies AiClientInput,
      modelId: "m-1",
      errorBody: {
        error: {
          message: "Unsupported value: 'reasoning.effort' does not support 'none' with this model.",
          param: "reasoning.effort",
          code: "unsupported_value",
        },
      },
      reasoningKey: "reasoning",
      formatKey: "text",
      okBody: {
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: '{"found":false,"term":"x"}' }],
          },
        ],
      },
    },
    {
      conn: {
        providerTypeId: "anthropic",
        protocolId: "anthropic",
        baseUrl: null,
        credential: "sk-ant",
      } satisfies AiClientInput,
      modelId: "m-1",
      errorBody: {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "thinking: Extra inputs are not permitted",
        },
      },
      reasoningKey: "thinking",
      formatKey: "output_config",
      okBody: {
        stop_reason: "end_turn",
        content: [{ type: "text", text: '{"found":false,"term":"x"}' }],
      },
    },
    {
      conn: {
        providerTypeId: "gemini",
        protocolId: "gemini",
        baseUrl: null,
        credential: "AIza",
      } satisfies AiClientInput,
      modelId: "gemini-3.8-flash",
      errorBody: {
        error: {
          code: "invalid_request",
          message: "Thinking level THINKING_LEVEL_LOW is not supported for this model.",
        },
      },
      reasoningKey: "thinking_level",
      formatKey: "response_format",
      okBody: {
        status: "completed",
        steps: [
          { type: "model_output", content: [{ type: "text", text: '{"found":false,"term":"x"}' }] },
        ],
      },
    },
    {
      conn: {
        providerTypeId: "custom",
        protocolId: "gemini-v1beta",
        baseUrl: "https://proxy.example.com/gemini",
        credential: "AIza",
      } satisfies AiClientInput,
      modelId: "gemini-2.5-flash",
      errorBody: {
        error: {
          code: 400,
          message: "Budget 0 is invalid. This model only works in thinking mode.",
          status: "INVALID_ARGUMENT",
        },
      },
      reasoningKey: "thinkingConfig",
      formatKey: "responseFormat",
      okBody: {
        candidates: [
          { finishReason: "STOP", content: { parts: [{ text: '{"found":false,"term":"x"}' }] } },
        ],
      },
    },
  ];

  for (const item of cases) {
    let calls = 0;
    const harness = createBuiltInHarness(async () => {
      calls += 1;
      if (calls === 1) return errorResponse(400, item.errorBody);
      return { ok: true, status: 200, json: async () => item.okBody };
    });

    const text = await harness.client.generateText(item.conn, {
      modelId: item.modelId,
      system: "Lookup",
      user: "x",
      disableReasoning: true,
      structuredOutput: NATIVE_SCHEMA_REQUEST,
    });

    expect(text).toBe('{"found":false,"term":"x"}');
    expect(harness.requests).toHaveLength(2);
    const first = JSON.parse(harness.requests[0]!.body!) as Record<string, unknown>;
    const second = JSON.parse(harness.requests[1]!.body!) as Record<string, unknown>;
    if (item.conn.protocolId === "gemini") {
      expect((first.generation_config as Record<string, unknown>)[item.reasoningKey]).toBe("low");
      expect(first[item.formatKey]).toBeDefined();
      expect(second.generation_config).toBeUndefined();
      expect(second[item.formatKey]).toEqual({
        type: "text",
        mime_type: "application/json",
        schema: NATIVE_SCHEMA_REQUEST.schema,
      });
    } else if (item.conn.protocolId === "gemini-v1beta") {
      expect((first.generationConfig as Record<string, unknown>)[item.reasoningKey]).toBeDefined();
      expect((first.generationConfig as Record<string, unknown>)[item.formatKey]).toBeDefined();
      expect(
        (second.generationConfig as Record<string, unknown>)[item.reasoningKey],
      ).toBeUndefined();
      expect((second.generationConfig as Record<string, unknown>)[item.formatKey]).toEqual({
        text: { mimeType: "APPLICATION_JSON", schema: NATIVE_SCHEMA_REQUEST.schema },
      });
    } else {
      expect(first[item.reasoningKey]).toBeDefined();
      expect(first[item.formatKey]).toBeDefined();
      expect(second[item.reasoningKey]).toBeUndefined();
      expect(second[item.formatKey]).toEqual(first[item.formatKey]);
    }
  }
});

test("native text rejection: preserves invalid schema, unclassified 400, 404, auth, rate limit, and cancellation without retry", async () => {
  const nonRetryCases = [
    {
      label: "invalid schema",
      status: 400,
      body: {
        error: {
          message:
            "Invalid schema for response_format 'dictionary_entry': In context=(), 'required' must include all keys.",
          param: "response_format",
          code: "invalid_json_schema",
        },
      },
      kind: "invalid_request",
    },
    {
      label: "anthropic invalid schema keyword",
      status: 400,
      body: {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "output_config.format.schema.minLength: Extra inputs are not permitted",
        },
      },
      kind: "invalid_request",
    },
    {
      label: "generic 400",
      status: 400,
      body: { error: { message: "bad request" } },
      kind: "invalid_request",
    },
    {
      label: "404 model not found",
      status: 404,
      body: { error: { message: "The model does not exist" } },
      kind: "invalid_request",
    },
    {
      label: "auth 401",
      status: 401,
      body: { error: { message: "Incorrect API key" } },
      kind: "auth",
    },
    {
      label: "rate limit 429",
      status: 429,
      body: { error: { message: "Rate limit exceeded" } },
      kind: "rate_limited",
    },
  ];

  for (const item of nonRetryCases) {
    const harness = createBuiltInHarness(async () => errorResponse(item.status, item.body));
    let caught: unknown = null;
    try {
      await harness.client.generateText(
        {
          providerTypeId: "openai",
          protocolId: "openai-compatible",
          baseUrl: null,
          credential: "sk",
        },
        {
          modelId: "gpt-4.1",
          system: "Lookup",
          user: "x",
          disableReasoning: true,
          structuredOutput: NATIVE_SCHEMA_REQUEST,
        },
      );
    } catch (error) {
      caught = error;
    }

    expect(harness.requests).toHaveLength(1);
    expect(JSON.parse(harness.requests[0]!.body!).response_format).toBeDefined();
    expect(caught).toMatchObject({
      name: "ProviderProtocolError",
      kind: item.kind,
      status: item.status,
    });
    expect((caught as { reason?: unknown }).reason).toBeUndefined();
  }

  const controller = new AbortController();
  const cancelBeforeRetry = createBuiltInHarness(async () => {
    controller.abort();
    return errorResponse(400, {
      error: {
        message: "Unsupported parameter: 'reasoning_effort' is not supported with this model.",
        param: "reasoning_effort",
        code: "unsupported_parameter",
      },
    });
  });

  await expectClientError(
    () =>
      cancelBeforeRetry.client.generateText(
        {
          providerTypeId: "openai",
          protocolId: "openai-compatible",
          baseUrl: null,
          credential: "sk",
        },
        {
          modelId: "gpt-4.1",
          system: "Lookup",
          user: "x",
          disableReasoning: true,
          structuredOutput: NATIVE_SCHEMA_REQUEST,
        },
        { signal: controller.signal },
      ),
    { kind: "cancelled", message: t("protocol.error.cancelled") },
  );
  expect(cancelBeforeRetry.requests).toHaveLength(1);
});

test("native text rejection: preflights official DeepSeek routes without sending a request, while allowing custom roots", async () => {
  const officialRoutes: AiClientInput[] = [
    {
      providerTypeId: "deepseek",
      protocolId: "openai-compatible",
      baseUrl: null,
      credential: "sk-ds",
    },
    {
      providerTypeId: "deepseek",
      protocolId: "openai-compatible",
      baseUrl: "https://api.deepseek.com/v1",
      credential: "sk-ds",
    },
    {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: null,
      credential: "sk-ds",
    },
  ];

  for (const conn of officialRoutes) {
    const harness = createBuiltInHarness();
    let caught: unknown = null;
    try {
      await harness.client.generateText(conn, {
        modelId: "deepseek-chat",
        system: "Lookup",
        user: "x",
        structuredOutput: NATIVE_SCHEMA_REQUEST,
      });
    } catch (error) {
      caught = error;
    }

    expect(harness.requests).toHaveLength(0);
    expect(caught).toMatchObject({
      name: "ProviderProtocolError",
      kind: "invalid_request",
      reason: "structured_output_unsupported",
      message: t("protocol.error.structuredOutputUnsupported"),
    });
    expect((caught as { status?: unknown }).status).toBeUndefined();
  }

  const customRootChat = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: '{"found":false,"term":"x"}' }, finish_reason: "stop" }],
    }),
  }));
  const chatText = await customRootChat.client.generateText(
    {
      providerTypeId: "deepseek",
      protocolId: "openai-compatible",
      baseUrl: "https://proxy.example.com/deepseek/v1",
      credential: "sk-ds",
    },
    {
      modelId: "deepseek-chat",
      system: "Lookup",
      user: "x",
      structuredOutput: NATIVE_SCHEMA_REQUEST,
    },
  );
  expect(chatText).toBe('{"found":false,"term":"x"}');
  expect(customRootChat.requests).toHaveLength(1);
  expect(JSON.parse(customRootChat.requests[0]!.body!).response_format).toEqual({
    type: "json_schema",
    json_schema: { name: "dictionary_entry", schema: NATIVE_SCHEMA_REQUEST.schema, strict: true },
  });

  const customRootMessages = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      stop_reason: "end_turn",
      content: [{ type: "text", text: '{"found":false,"term":"x"}' }],
    }),
  }));
  const messagesText = await customRootMessages.client.generateText(
    {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: "https://proxy.example.com/deepseek",
      credential: "sk-ds",
    },
    {
      modelId: "deepseek-chat",
      system: "Lookup",
      user: "x",
      structuredOutput: NATIVE_SCHEMA_REQUEST,
    },
  );
  expect(messagesText).toBe('{"found":false,"term":"x"}');
  expect(customRootMessages.requests).toHaveLength(1);
  expect(JSON.parse(customRootMessages.requests[0]!.body!).output_config).toEqual({
    format: { type: "json_schema", schema: NATIVE_SCHEMA_REQUEST.schema },
  });
});

test("Anthropic 2026-10-21: official root omits temperature while DeepSeek Messages and custom root keep 2023-06-01 and temperature", async () => {
  const officialHarness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      stop_reason: "end_turn",
      content: [{ type: "text", text: '{"found":false,"term":"x"}' }],
    }),
  }));
  await officialHarness.client.generateText(
    { providerTypeId: "anthropic", protocolId: "anthropic", baseUrl: null, credential: "sk-ant" },
    {
      modelId: "claude-sonnet-4",
      system: "Lookup",
      user: "x",
      temperature: 0.4,
      structuredOutput: NATIVE_SCHEMA_REQUEST,
    },
  );
  expect(officialHarness.requests[0]!.headers["anthropic-version"]).toBe("2026-10-21");
  const officialBody = JSON.parse(officialHarness.requests[0]!.body!) as Record<string, unknown>;
  expect("temperature" in officialBody).toBe(false);
  expect(officialBody.output_config).toBeDefined();

  const gatewayHarness = createBuiltInHarness(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ content: [{ type: "text", text: "ok" }] }),
  }));
  await gatewayHarness.client.generateText(
    {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: null,
      credential: "sk-ds",
    },
    { modelId: "deepseek-chat", system: "Sys", user: "Hello", temperature: 0.4 },
  );
  await gatewayHarness.client.generateText(
    {
      providerTypeId: "custom",
      protocolId: "anthropic",
      baseUrl: "https://proxy.example.com/claude",
      credential: "sk-custom",
    },
    { modelId: "claude-sonnet-4", system: "Sys", user: "Hello", temperature: 0.4 },
  );

  expect(gatewayHarness.requests[0]!.headers["anthropic-version"]).toBe("2023-06-01");
  expect(JSON.parse(gatewayHarness.requests[0]!.body!).temperature).toBe(0.4);
  expect(gatewayHarness.requests[1]!.headers["anthropic-version"]).toBe("2023-06-01");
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
    { providerTypeId: "gemini", protocolId: "gemini", baseUrl: null, credential: "AIza-gem" },
    { modelId: "gemini-3.8-flash", system: "Sys", user: "Hi", disableReasoning: true },
    { onText: (next) => partials.push(next) },
  );
  expect(text).toBe("Hello");
  expect(partials).toEqual(["Hello"]);
  expect(officialHarness.requests[0]!.url).toBe(
    "https://generativelanguage.googleapis.com/v1/interactions",
  );
  expect(officialHarness.requests[0]!.headers["x-goog-api-key"]).toBe("AIza-gem");
  expect(officialHarness.requests[0]!.headers["Api-Revision"]).toBe("2026-05-20");
  expect(JSON.parse(officialHarness.requests[0]!.body!)).toEqual({
    model: "gemini-3.8-flash",
    input: "Hi",
    store: false,
    stream: true,
    system_instruction: "Sys",
    generation_config: { thinking_level: "low" },
  });

  const gatewayStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"Hola"}]}}]}\n\n'),
      );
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
      protocolId: "gemini-v1beta",
      baseUrl: "https://proxy.example.com/gemini",
      credential: "AIza-gw",
    },
    { modelId: "gemini-2.5-flash", system: "Sys", user: "Hi" },
    { onText: () => {} },
  );
  expect(gatewayText).toBe("Hola");
  expect(gatewayHarness.requests[0]!.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=AIza-gw",
  );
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
