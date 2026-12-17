import { createProvider } from "@earendil-works/pi-ai/models";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import type { FetchLike } from "../../../../src/services/http";
import type { ProviderDefinition } from "../../../../src/modules/ai/contracts/provider";
import { createAiClient } from "../../../../src/modules/ai/runtime/client";
import {
  EXECUTABLE_APIS,
  getApiCapabilities,
  isExecutableApi,
} from "../../../../src/modules/ai/runtime/executable-apis";
import { createJsonHttpClient } from "../../../../src/modules/ai/runtime/http";
import { createAiRegistry } from "../../../../src/modules/ai/runtime/registry";

function exampleProvider(overrides: Partial<ProviderDefinition> = {}): ProviderDefinition {
  return {
    id: "example:provider",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://example.test/v1",
    catalogProviderId: null,
    ...overrides,
  };
}

function expectInvalidRequest(run: () => void, message: string): void {
  let caught: unknown = null;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({
    name: "ProviderProtocolError",
    kind: "invalid_request",
    message,
  });
}

test("ai registry: accepts providers referencing integrated Pi APIs", () => {
  const registry = createAiRegistry();
  const provider = exampleProvider({
    supportedApis: [...EXECUTABLE_APIS],
    defaultApi: "gemini-interactions",
  });

  registry.registerProvider(provider);

  expect(registry.getProvider("example:provider")).toEqual(provider);
  expect(registry.getProvider("example:provider").defaultApi).toBe("gemini-interactions");
  expect(registry.listProviders()).toEqual([provider]);
  expect(registry.isApiSupported("example:provider", "openai-completions")).toBe(true);
  expect(registry.isApiSupported("example:provider", "gemini-interactions")).toBe(true);
  expect(registry.isApiSupported("example:provider", "bedrock-converse-stream")).toBe(false);
});

test("ai registry: lists providers in registration order", () => {
  const registry = createAiRegistry();
  registry.registerProvider(
    exampleProvider({
      id: "example:one",
      supportedApis: ["openai-completions"],
      defaultApi: "openai-completions",
    }),
  );
  registry.registerProvider(
    exampleProvider({
      id: "example:two",
      supportedApis: ["openai-responses"],
      defaultApi: "openai-responses",
    }),
  );

  expect(registry.listProviders().map((item) => item.id)).toEqual(["example:one", "example:two"]);
});

test("ai registry: rejects empty module IDs", () => {
  const registry = createAiRegistry();

  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider({ id: "   " })),
    t("ai.error.invalidProvider", { id: "   " }),
  );
  expect(registry.listProviders()).toEqual([]);
});

test("ai registry: rejects duplicate provider IDs", () => {
  const registry = createAiRegistry();

  registry.registerProvider(exampleProvider());
  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider()),
    t("ai.error.duplicateModule", { id: "example:provider" }),
  );
});

test("ai registry: unknown lookups fail explicitly", () => {
  const registry = createAiRegistry();
  registry.registerProvider(exampleProvider());

  expectInvalidRequest(
    () => registry.getProvider("example:missing"),
    t("ai.error.unknownProvider", { id: "example:missing" }),
  );
  expectInvalidRequest(
    () => registry.isApiSupported("example:missing", "openai-completions"),
    t("ai.error.unknownProvider", { id: "example:missing" }),
  );
});

test("ai registry: rejects unintegrated Pi API references", () => {
  const registry = createAiRegistry();

  for (const api of [
    "bedrock-converse-stream",
    "google-vertex",
    "google-interactions",
    "example:missing",
  ]) {
    expectInvalidRequest(
      () =>
        registry.registerProvider(exampleProvider({ supportedApis: ["openai-completions", api] })),
      t("ai.error.unknownProtocol", { id: api }),
    );
  }

  for (const protoKey of ["constructor", "toString", "__proto__"]) {
    expect(getApiCapabilities(protoKey as never)).toBeNull();
    expect(isExecutableApi(protoKey as never)).toBe(false);
    const id = `example:proto-${protoKey}`;
    expectInvalidRequest(
      () =>
        registry.registerProvider(
          exampleProvider({
            id,
            supportedApis: [protoKey as never],
            defaultApi: protoKey as never,
          }),
        ),
      t("ai.error.unknownProtocol", { id: protoKey }),
    );
    expectInvalidRequest(() => registry.getProvider(id), t("ai.error.unknownProvider", { id }));
  }
  expect(registry.listProviders()).toEqual([]);
});

test("ai registry: rejects an invalid default API and an empty allowlist", () => {
  const registry = createAiRegistry();

  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider({ defaultApi: "openai-responses" })),
    t("ai.error.invalidProvider", { id: "example:provider" }),
  );
  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider({ supportedApis: [] })),
    t("ai.error.invalidProvider", { id: "example:provider" }),
  );
  expectInvalidRequest(
    () =>
      registry.registerProvider(
        exampleProvider({ supportedApis: ["openai-completions", "bedrock-converse-stream"] }),
      ),
    t("ai.error.unknownProtocol", { id: "bedrock-converse-stream" }),
  );
});

test("ai registry: isolated provider with createPiProvider lazily discovers and sends without editing pi-providers", async () => {
  const registry = createAiRegistry();
  let factoryCalls = 0;

  registry.registerProvider({
    id: "example:isolated-pi",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://isolated.example.test/v1",
    catalogProviderId: null,
    discovery: { kind: "builtin" },
    createPiProvider: () => {
      factoryCalls += 1;
      return createProvider({
        id: "example:isolated-pi",
        baseUrl: "https://isolated.example.test/v1",
        models: [
          {
            id: "iso-fast",
            name: "Isolated Fast",
            api: "openai-completions",
            provider: "example:isolated-pi",
            baseUrl: "https://isolated.example.test/v1",
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 99_000,
            maxTokens: 4_096,
            reasoning: false,
          },
        ],
        auth: {},
        api: {
          "openai-completions": {
            stream: chatStream,
            streamSimple: chatStreamSimple,
          },
        },
      });
    },
  });

  // Registration itself never instantiates the Pi provider factory.
  expect(factoryCalls).toBe(0);

  const calls: Array<{ url: string; auth: string | null }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, auth: new Headers(init.headers as HeadersInit).get("authorization") });
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"Iso OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  };
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({ fetchImpl }),
    fetchImpl,
  });

  const discovered = await client.discoverModels({
    providerTypeId: "example:isolated-pi",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-iso",
  });
  expect(factoryCalls).toBe(1);
  expect(calls).toEqual([]);
  expect(discovered.map((m) => m.modelKey)).toEqual(["iso-fast"]);
  expect(discovered[0]?.contextLimit).toBe(99_000);

  const text = await client.generateText(
    {
      providerTypeId: "example:isolated-pi",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-iso",
    },
    { modelId: "iso-fast", system: "Sys", user: "Hi" },
  );
  expect(text).toBe("Iso OK");
  expect(factoryCalls).toBe(1);
  expect(calls).toEqual([
    { url: "https://isolated.example.test/v1/chat/completions", auth: "Bearer sk-iso" },
  ]);
});
