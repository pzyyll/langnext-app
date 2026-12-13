import { createProvider } from "@earendil-works/pi-ai/models";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import { t, type TranslationKey } from "nsh/i18n";
import { expect, test } from "nsh/test";
import type { FetchLike } from "../../../services/http";
import type { ProtocolDefinition } from "../contracts/protocol";
import type { ProviderDefinition } from "../contracts/provider";
import { openAIChatProtocol } from "../protocols/openai-chat";
import { createAiClient } from "./client";
import { createJsonHttpClient } from "./http";
import { createAiRegistry } from "./registry";

function exampleProtocol(id = "example:protocol"): ProtocolDefinition {
  return {
    id,
    labelKey: "ai.protocol.example" as TranslationKey,
    resolveTarget: () => ({
      method: "GET",
      url: "https://example.test/v1/models",
      headers: { Accept: "application/json" },
    }),
    listModels: async () => [],
  };
}

function exampleProvider(overrides: Partial<ProviderDefinition> = {}): ProviderDefinition {
  return {
    id: "example:provider",
    labelKey: "models.preset.custom",
    supportedApis: ["example:protocol"],
    defaultApi: "example:protocol",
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

test("ai registry: accepts an external protocol and provider ID", () => {
  const registry = createAiRegistry();
  const protocol = exampleProtocol();
  const provider = exampleProvider();

  registry.registerProtocol(protocol);
  registry.registerProvider(provider);

  expect(registry.getProtocol("example:protocol")).toBe(protocol);
  expect(registry.getProvider("example:provider")).toEqual(provider);
  expect(registry.getProvider("example:provider").defaultApi).toBe("example:protocol");
  expect(registry.listProtocols()).toEqual([protocol]);
  expect(registry.listProviders()).toEqual([provider]);
  expect(registry.isApiSupported("example:provider", "example:protocol")).toBe(true);
  expect(registry.isApiSupported("example:provider", "openai-completions")).toBe(false);
});

test("ai registry: lists definitions in registration order", () => {
  const registry = createAiRegistry();
  registry.registerProtocol(exampleProtocol("example:first"));
  registry.registerProtocol(exampleProtocol("example:second"));
  registry.registerProvider(
    exampleProvider({
      id: "example:one",
      supportedApis: ["example:first"],
      defaultApi: "example:first",
    }),
  );
  registry.registerProvider(
    exampleProvider({
      id: "example:two",
      supportedApis: ["example:second"],
      defaultApi: "example:second",
    }),
  );

  expect(registry.listProtocols().map((item) => item.id)).toEqual([
    "example:first",
    "example:second",
  ]);
  expect(registry.listProviders().map((item) => item.id)).toEqual(["example:one", "example:two"]);
});

test("ai registry: rejects empty module IDs", () => {
  const registry = createAiRegistry();

  expectInvalidRequest(
    () => registry.registerProtocol(exampleProtocol("")),
    t("ai.error.unknownProtocol", { id: "" }),
  );
  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider({ id: "   " })),
    t("ai.error.invalidProvider", { id: "   " }),
  );
  expect(registry.listProtocols()).toEqual([]);
  expect(registry.listProviders()).toEqual([]);
});

test("ai registry: rejects duplicate protocol and provider IDs", () => {
  const registry = createAiRegistry();
  registry.registerProtocol(exampleProtocol());
  expectInvalidRequest(
    () => registry.registerProtocol(exampleProtocol()),
    t("ai.error.duplicateModule", { id: "example:protocol" }),
  );

  registry.registerProvider(exampleProvider());
  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider()),
    t("ai.error.duplicateModule", { id: "example:provider" }),
  );
});

test("ai registry: unknown lookups fail explicitly", () => {
  const registry = createAiRegistry();
  registry.registerProtocol(exampleProtocol());
  registry.registerProvider(exampleProvider());

  expectInvalidRequest(
    () => registry.getProtocol("example:missing"),
    t("ai.error.unknownProtocol", { id: "example:missing" }),
  );
  expectInvalidRequest(
    () => registry.getProvider("example:missing"),
    t("ai.error.unknownProvider", { id: "example:missing" }),
  );
  expectInvalidRequest(
    () => registry.isApiSupported("example:missing", "example:protocol"),
    t("ai.error.unknownProvider", { id: "example:missing" }),
  );
});

test("ai registry: rejects unknown protocol references", () => {
  const registry = createAiRegistry();
  registry.registerProtocol(exampleProtocol());

  expectInvalidRequest(
    () =>
      registry.registerProvider(
        exampleProvider({ supportedApis: ["example:protocol", "example:missing"] }),
      ),
    t("ai.error.unknownProtocol", { id: "example:missing" }),
  );
});

test("ai registry: rejects an invalid default protocol and an empty allowlist", () => {
  const registry = createAiRegistry();
  registry.registerProtocol(exampleProtocol());
  registry.registerProtocol(exampleProtocol("example:other"));

  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider({ defaultApi: "example:other" })),
    t("ai.error.invalidProvider", { id: "example:provider" }),
  );
  expectInvalidRequest(
    () => registry.registerProvider(exampleProvider({ supportedApis: [] })),
    t("ai.error.invalidProvider", { id: "example:provider" }),
  );
  expectInvalidRequest(
    () =>
      registry.registerProvider(
        exampleProvider({ supportedApis: ["example:protocol", "bedrock-converse-stream"] }),
      ),
    t("ai.error.unknownProtocol", { id: "bedrock-converse-stream" }),
  );
});

test("ai registry: isolated provider with createPiProvider lazily discovers and sends without editing pi-providers", async () => {
  const registry = createAiRegistry();
  registry.registerProtocol(openAIChatProtocol);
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
