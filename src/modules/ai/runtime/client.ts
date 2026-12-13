import type { Api } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { FetchLike } from "../../../services/http";
import { loadCatalog, type CatalogIndex } from "../../../services/models-dev/catalog";
import type { ProviderTypeId } from "../contracts/channel";
import type { DiscoveryContext, RemoteDiscoveryFn } from "../contracts/discovery";
import { ProviderProtocolError } from "../contracts/errors";
import type { DiscoveredRemoteModel, ModelFacts } from "../contracts/model";
import type {
  ImageTextGenerationRequest,
  JsonHttpClient,
  ResolvedRequestTarget,
  RequestOperation,
  TextGenerationRequest,
} from "../contracts/protocol";
import { anthropicCatalogTarget, discoverAnthropicModels } from "../discovery/anthropic";
import { discoverBuiltinModels, findBuiltinModelFacts } from "../discovery/builtin";
import { discoverGoogleModels, googleCatalogTarget } from "../discovery/google";
import { discoverOpenAIModels, openAICatalogTarget } from "../discovery/openai";
import { GEMINI_INTERACTIONS_API } from "../protocols/gemini/shared";
import { resolveOperation, unsupportedProtocol } from "./route";
import { createJsonHttpClient, jsonHttp } from "./http";
import { enrichDiscoveredModels, lookupModelFacts } from "./model-metadata";
import { aiRegistry, type AiRegistry } from "./registry";
import { createPiChatGeneration } from "./pi-generation";
import { isExecutableApi } from "./pi-model";
import { officialModelCatalog, officialModelFacts } from "./pi-providers";

export interface AiClientInput {
  providerTypeId: ProviderTypeId;
  api: Api;
  baseUrl: string | null;
  credential: string | null;
  /** Effective saved facts for this call; the resolver uses them before any catalog fallback. */
  modelFacts?: ModelFacts;
}

export interface AiClientCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Keeps this call's request, response, and streamed text out of the log. */
  privatePayloads?: boolean;
}

/** Streaming call options; `onText` receives the complete text generated so far. */
export interface AiClientStreamOptions extends AiClientCallOptions {
  onText: (text: string) => void;
}

export interface AiClientOptions {
  registry: AiRegistry;
  http: JsonHttpClient;
  /** The transport a `privatePayloads` call uses; built over the real fetch when absent. */
  privateHttp?: JsonHttpClient;
  /** Best-effort models.dev boundary; injected in isolated tests. */
  loadCatalog?: () => Promise<CatalogIndex | null>;
  /** Standard Fetch boundary for migrated protocols; injected in isolated tests. */
  fetchImpl?: FetchLike;
  /** Transport for private-payload calls; falls back to `fetchImpl`. */
  privateFetchImpl?: FetchLike;
  /** Keeps migrated requests and responses out of the log. */
  privatePayloads?: boolean;
}

export interface AiClient {
  resolveRequestTarget(input: AiClientInput, operation: RequestOperation): ResolvedRequestTarget;
  testConnection(
    input: AiClientInput,
    options?: AiClientCallOptions,
  ): Promise<{ modelCount: number }>;
  discoverModels(
    input: AiClientInput,
    options?: AiClientCallOptions,
  ): Promise<DiscoveredRemoteModel[]>;
  resolveModelFacts(input: {
    providerTypeId: ProviderTypeId;
    modelKey: string;
  }): Promise<ModelFacts | null>;
  generateText(
    input: AiClientInput,
    request: TextGenerationRequest,
    options?: AiClientCallOptions,
  ): Promise<string>;
  /**
   * Sends one buffered image and resolves with the answer text. A protocol that cannot read
   * images is rejected before any request.
   */
  generateTextFromImage(
    input: AiClientInput,
    request: ImageTextGenerationRequest,
    options?: AiClientCallOptions,
  ): Promise<string>;
  /** Streams one generation, reports progress through `options.onText`, and resolves with the full text. */
  streamText(
    input: AiClientInput,
    request: TextGenerationRequest,
    options: AiClientStreamOptions,
  ): Promise<string>;
}

function cancelledError(): ProviderProtocolError {
  return new ProviderProtocolError("cancelled", t("protocol.error.cancelled"));
}

function remoteDiscoveryForApi(api: Api): RemoteDiscoveryFn {
  if (api === "openai-completions" || api === "openai-responses") {
    return discoverOpenAIModels;
  }
  if (api === "anthropic-messages") {
    return discoverAnthropicModels;
  }
  if (api === "google-generative-ai" || api === GEMINI_INTERACTIONS_API) {
    return discoverGoogleModels;
  }
  throw unsupportedProtocol();
}

function catalogTargetForRemote(
  discover: RemoteDiscoveryFn,
  connection: { baseUrl: string; credential: string | null },
  extras?: Record<string, string>,
): ResolvedRequestTarget {
  if (discover === discoverAnthropicModels) {
    return anthropicCatalogTarget(connection, extras);
  }
  if (discover === discoverGoogleModels) {
    return googleCatalogTarget(connection, extras);
  }
  return openAICatalogTarget(connection, extras);
}

export function createAiClient(options: AiClientOptions): AiClient {
  const { registry, http } = options;
  const privateHttp = options.privateHttp ?? createJsonHttpClient({ privatePayloads: true });
  const piChat = createPiChatGeneration({
    registry,
    fetchImpl: options.fetchImpl,
    privateFetchImpl: options.privateFetchImpl,
    privatePayloads: options.privatePayloads,
  });

  function callContext(callOptions: AiClientCallOptions): DiscoveryContext {
    return {
      http: callOptions.privatePayloads === true ? privateHttp : http,
      signal: callOptions.signal,
      timeoutMs: callOptions.timeoutMs,
    };
  }

  async function loadCatalogSafely(): Promise<CatalogIndex | null> {
    if (!options.loadCatalog) return null;
    try {
      return await options.loadCatalog();
    } catch {
      return null;
    }
  }

  return {
    resolveRequestTarget(input, operation) {
      const resolved = resolveOperation(registry, input, operation);
      if (resolved.operation.kind === "catalog") {
        if (resolved.provider.discovery?.kind === "builtin") {
          throw new ProviderProtocolError(
            "invalid_request",
            t("models.error.builtinTestUnsupported"),
          );
        }
        const discover = resolved.provider.discovery?.discover ?? remoteDiscoveryForApi(input.api);
        return catalogTargetForRemote(
          discover,
          resolved.connection,
          resolved.operation.queryExtras,
        );
      }
      return resolved.protocol.resolveTarget(resolved.connection, resolved.operation);
    },

    async testConnection(input, callOptions = {}) {
      const resolved = resolveOperation(registry, input, { kind: "catalog" });
      if (resolved.provider.discovery?.kind === "builtin") {
        throw new ProviderProtocolError(
          "invalid_request",
          t("models.error.builtinTestUnsupported"),
        );
      }
      const discover = resolved.provider.discovery?.discover ?? remoteDiscoveryForApi(input.api);
      const models = await discover(resolved.connection, callContext(callOptions));
      return { modelCount: models.length };
    },

    async discoverModels(input, callOptions = {}) {
      const resolved = resolveOperation(registry, input, { kind: "catalog" });
      if (resolved.provider.discovery?.kind === "builtin") {
        const rawModels = resolved.provider.discovery.getModels
          ? resolved.provider.discovery.getModels()
          : officialModelCatalog(resolved.provider.id);
        const { records, factsByKey } = discoverBuiltinModels({
          models: rawModels,
          supportedApis: resolved.provider.supportedApis,
          isExecutableApi,
        });
        if (callOptions.signal?.aborted) throw cancelledError();
        const needsCatalog =
          Boolean(resolved.provider.catalogProviderId) &&
          records.some((record) => record.contextLimit === null || record.maxTokens === null);
        const index = needsCatalog ? await loadCatalogSafely() : null;
        if (callOptions.signal?.aborted) throw cancelledError();
        return enrichDiscoveredModels(
          records,
          index,
          resolved.provider.catalogProviderId,
          factsByKey,
        );
      }

      const discover = resolved.provider.discovery?.discover ?? remoteDiscoveryForApi(input.api);
      const records = await discover(resolved.connection, callContext(callOptions));
      if (callOptions.signal?.aborted) throw cancelledError();
      const needsCatalog = records.some(
        (record) =>
          officialModelFacts(resolved.provider.catalogProviderId, record.modelKey) === null,
      );
      const index = needsCatalog ? await loadCatalogSafely() : null;
      if (callOptions.signal?.aborted) throw cancelledError();
      return enrichDiscoveredModels(records, index, resolved.provider.catalogProviderId);
    },

    async resolveModelFacts(input) {
      const provider = registry.getProvider(input.providerTypeId);
      if (provider.discovery?.kind === "builtin") {
        const rawModels = provider.discovery.getModels
          ? provider.discovery.getModels()
          : officialModelCatalog(provider.id);
        const official = findBuiltinModelFacts(
          rawModels,
          input.modelKey,
          provider.supportedApis,
          isExecutableApi,
        );
        const needsCatalog =
          official === null || official.contextLimit === null || official.maxTokens === null;
        const index = needsCatalog && provider.catalogProviderId ? await loadCatalogSafely() : null;
        return lookupModelFacts(index, input.modelKey, provider.catalogProviderId, official);
      }

      const official = officialModelFacts(provider.catalogProviderId, input.modelKey);
      const index = official ? null : await loadCatalogSafely();
      return lookupModelFacts(index, input.modelKey, provider.catalogProviderId);
    },

    async generateText(input, request, callOptions = {}) {
      const resolved = resolveOperation(registry, input, {
        kind: "model",
        modelId: request.modelId,
      });
      if (resolved.protocol.capabilities?.text === false) {
        throw unsupportedProtocol();
      }
      if (callOptions.signal?.aborted) {
        throw cancelledError();
      }
      return piChat.generateText(
        {
          ...input,
          baseUrl: resolved.connection.baseUrl,
          credential: resolved.connection.credential,
        },
        request,
        callOptions,
      );
    },

    async generateTextFromImage(input, request, callOptions = {}) {
      const resolved = resolveOperation(registry, input, {
        kind: "model",
        modelId: request.modelId,
      });
      if (resolved.protocol.capabilities?.image === false) {
        throw unsupportedProtocol();
      }
      return piChat.generateTextFromImage(
        {
          ...input,
          baseUrl: resolved.connection.baseUrl,
          credential: resolved.connection.credential,
        },
        request,
        callOptions,
      );
    },

    async streamText(input, request, callOptions) {
      const resolved = resolveOperation(registry, input, {
        kind: "model",
        modelId: request.modelId,
      });
      return piChat.streamText(
        {
          ...input,
          baseUrl: resolved.connection.baseUrl,
          credential: resolved.connection.credential,
        },
        request,
        callOptions,
      );
    },
  };
}

/** The production client: built-in registry, real HTTP, and the models.dev catalog. */
export const aiClient = createAiClient({
  registry: aiRegistry,
  http: jsonHttp,
  loadCatalog,
});

/** Document-private generation: the same registry and protocols with a redacted HTTP boundary. */
export const privateAiClient = createAiClient({
  registry: aiRegistry,
  http: createJsonHttpClient({ privatePayloads: true, logLabel: "POST /chat/completions" }),
  loadCatalog,
  privatePayloads: true,
});
