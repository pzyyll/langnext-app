import { t } from "nsh/i18n";
import type { FetchLike } from "../../../services/http";
import { loadCatalog, type CatalogIndex } from "../../../services/models-dev/catalog";
import type { ProviderTypeId } from "../contracts/channel";
import { ProviderProtocolError } from "../contracts/errors";
import type { DiscoveredRemoteModel, ModelFacts } from "../contracts/model";
import type {
  ImageTextGenerationRequest,
  JsonHttpClient,
  ProtocolContext,
  ProtocolId,
  ResolvedRequestTarget,
  RequestOperation,
  TextGenerationRequest,
} from "../contracts/protocol";
import { resolveOperation, unsupportedProtocol } from "./route";
import { createJsonHttpClient, jsonHttp } from "./http";
import { enrichDiscoveredModels, lookupModelFacts } from "./model-metadata";
import { aiRegistry, type AiRegistry } from "./registry";
import { createPiChatGeneration } from "./pi-generation";

export interface AiClientInput {
  providerTypeId: ProviderTypeId;
  protocolId: ProtocolId;
  baseUrl: string | null;
  credential: string | null;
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

/**
 * Runs one generation. When the provider rejects the reasoning hint before any text arrived,
 * retries once without that hint.
 */
async function runWithReasoningFallback(
  request: TextGenerationRequest,
  run: (request: TextGenerationRequest) => Promise<string>,
  delivered: () => boolean,
  signal?: AbortSignal,
): Promise<string> {
  try {
    return await run(request);
  } catch (error) {
    const reasoningRejected =
      error instanceof ProviderProtocolError && error.kind === "invalid_request";
    const retryable = request.disableReasoning === true && reasoningRejected && !delivered();
    if (!retryable) throw error;
    if (signal?.aborted) throw cancelledError();
    return run({ ...request, disableReasoning: false });
  }
}

export function createAiClient(options: AiClientOptions): AiClient {
  function usesPiProtocol(protocolId: string): boolean {
    return (
      protocolId === "openai-compatible" ||
      protocolId === "openai-responses" ||
      protocolId === "anthropic" ||
      protocolId === "gemini-v1beta"
    );
  }
  const { registry, http } = options;
  const privateHttp = options.privateHttp ?? createJsonHttpClient({ privatePayloads: true });
  const piChat = createPiChatGeneration({
    registry,
    fetchImpl: options.fetchImpl,
    privateFetchImpl: options.privateFetchImpl,
    privatePayloads: options.privatePayloads,
  });

  function callContext(callOptions: AiClientCallOptions): ProtocolContext {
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
      return resolved.protocol.resolveTarget(resolved.connection, resolved.operation);
    },

    async testConnection(input, callOptions = {}) {
      const resolved = resolveOperation(registry, input, { kind: "catalog" });
      const models = await resolved.protocol.listModels(
        resolved.connection,
        callContext(callOptions),
      );
      return { modelCount: models.length };
    },

    async discoverModels(input, callOptions = {}) {
      const resolved = resolveOperation(registry, input, { kind: "catalog" });
      // Start the catalog lookup and the listing together so neither waits.
      const catalogPromise = loadCatalogSafely();
      const records = await resolved.protocol.listModels(
        resolved.connection,
        callContext(callOptions),
      );
      if (callOptions.signal?.aborted) throw cancelledError();
      const index = await catalogPromise;
      if (callOptions.signal?.aborted) throw cancelledError();
      return enrichDiscoveredModels(records, index, resolved.provider.catalogProviderId);
    },

    async resolveModelFacts(input) {
      const provider = registry.getProvider(input.providerTypeId);
      const index = await loadCatalogSafely();
      return lookupModelFacts(index, input.modelKey, provider.catalogProviderId);
    },

    async generateText(input, request, callOptions = {}) {
      const resolved = resolveOperation(registry, input, {
        kind: "model",
        modelId: request.modelId,
      });
      if (!resolved.protocol.generateText) {
        throw unsupportedProtocol();
      }
      if (callOptions.signal?.aborted) {
        throw cancelledError();
      }
      if (usesPiProtocol(resolved.protocol.id)) {
        const connection = {
          ...input,
          baseUrl: resolved.connection.baseUrl,
          credential: resolved.connection.credential,
        };
        return runWithReasoningFallback(
          request,
          (next) => piChat.generateText(connection, next, callOptions),
          () => false,
          callOptions.signal,
        );
      }
      return runWithReasoningFallback(
        request,
        (next) =>
          resolved.protocol.generateText!(resolved.connection, next, callContext(callOptions)),
        () => false,
        callOptions.signal,
      );
    },

    async generateTextFromImage(input, request, callOptions = {}) {
      const resolved = resolveOperation(registry, input, {
        kind: "model",
        modelId: request.modelId,
      });
      if (!resolved.protocol.generateTextFromImage) {
        throw unsupportedProtocol();
      }
      if (usesPiProtocol(resolved.protocol.id)) {
        return piChat.generateTextFromImage(
          {
            ...input,
            baseUrl: resolved.connection.baseUrl,
            credential: resolved.connection.credential,
          },
          request,
          callOptions,
        );
      }
      return resolved.protocol.generateTextFromImage(
        resolved.connection,
        request,
        callContext(callOptions),
      );
    },

    async streamText(input, request, callOptions) {
      const resolved = resolveOperation(registry, input, {
        kind: "model",
        modelId: request.modelId,
      });
      if (!resolved.protocol.streamText) {
        throw unsupportedProtocol();
      }
      let delivered = false;
      if (usesPiProtocol(resolved.protocol.id)) {
        return runWithReasoningFallback(
          request,
          (next) =>
            piChat.streamText(
              {
                ...input,
                baseUrl: resolved.connection.baseUrl,
                credential: resolved.connection.credential,
              },
              next,
              {
                ...callOptions,
                onText: (text) => {
                  delivered = true;
                  callOptions.onText(text);
                },
              },
            ),
          () => delivered,
          callOptions.signal,
        );
      }
      return runWithReasoningFallback(
        request,
        (next) =>
          resolved.protocol.streamText!(resolved.connection, next, {
            ...callContext(callOptions),
            onText: (text) => {
              delivered = true;
              callOptions.onText(text);
            },
          }),
        () => delivered,
        callOptions.signal,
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
