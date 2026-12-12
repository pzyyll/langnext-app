import type { AssistantMessageEventStream, Model } from "@earendil-works/pi-ai";
import type {
  Api,
  SimpleStreamOptions,
  StreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import {
  stream as responsesStream,
  streamSimple as responsesStreamSimple,
} from "@earendil-works/pi-ai/api/openai-responses";
import {
  stream as anthropicStream,
  streamSimple as anthropicStreamSimple,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  stream as googleStream,
  streamSimple as googleStreamSimple,
} from "@earendil-works/pi-ai/api/google-generative-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { DEEPSEEK_MODELS } from "@earendil-works/pi-ai/providers/deepseek.models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { t } from "nsh/i18n";
import type { FetchLike } from "../../../services/http";
import { GEMINI_INTERACTIONS_API, geminiInteractionsApi } from "../protocols/gemini/pi-api";
import { ProviderProtocolError } from "../contracts/errors";
import { requireModelId } from "../protocols/shared";
import type { AiClientInput, AiClientCallOptions } from "./client";
import { createPiFetch, type PiFetchOptions } from "./pi-fetch";
import { installStructuredClone } from "./quickjs";
import { aiRegistry, type AiRegistry } from "./registry";
import { resolveOperation, unsupportedProtocol } from "./route";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 8_192;

export interface PiModelOptions extends AiClientInput, AiClientCallOptions {
  modelId: string;
  displayName?: string | null;
  contextWindow?: number;
  maxTokens?: number;
  fetchImpl?: FetchLike;
  onSend?: () => void;
  onError?: (error: ProviderProtocolError) => void;
  wrapFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
}

// Capture the transport failure per stream. Pi may include provider diagnostics in error events.
function protectedStream(
  options: PiFetchOptions,
  start: (policy: {
    fetch: typeof globalThis.fetch;
    maxRetries: number;
  }) => AssistantMessageEventStream,
): AssistantMessageEventStream {
  let failure: ProviderProtocolError | undefined;
  const transport = createPiFetch({
    ...options,
    onError(error) {
      failure = error;
      options.onError?.(error);
    },
  });
  const wrapped = options.wrapFetch ? options.wrapFetch(transport) : transport;
  const source = start({ fetch: wrapped, maxRetries: 0 });
  const events = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of source) {
      if (event.type === "error") {
        if (!failure) {
          failure =
            event.reason === "aborted"
              ? new ProviderProtocolError("cancelled", t("protocol.error.cancelled"))
              : new ProviderProtocolError("invalid_response", t("protocol.error.unexpectedShape"));
          options.onError?.(failure);
        }
        event.error.errorMessage = failure.message;
      }
      events.push(event);
    }
    events.end();
  })();
  return events;
}

/** Each route owns its provider and transport, even when two channels share an id in Pi. */
function googleBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return /\/v1beta$/i.test(trimmed) ? trimmed : `${trimmed}/v1beta`;
}

function stripAnthropicBeta(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    if (typeof input !== "string") return fetch(input, init);
    return fetch(input.replace(/\?beta=true$/, ""), init);
  };
}

export function resolvePiModel(options: PiModelOptions, registry: AiRegistry = aiRegistry) {
  installStructuredClone();
  const operation = { kind: "model", modelId: options.modelId } as const;
  const id = requireModelId(operation);
  const { connection, protocol, provider } = resolveOperation(registry, options, operation);
  const binding =
    protocol.id === "openai-compatible"
      ? {
          api: "openai-completions" as const,
          stream: chatStream as (
            model: Model<Api>,
            context: TranscriptContext,
            options?: StreamOptions,
          ) => AssistantMessageEventStream,
          streamSimple: chatStreamSimple as (
            model: Model<Api>,
            context: TranscriptContext,
            options?: SimpleStreamOptions,
          ) => AssistantMessageEventStream,
        }
      : protocol.id === "openai-responses"
        ? {
            api: "openai-responses" as const,
            stream: responsesStream as (
              model: Model<Api>,
              context: TranscriptContext,
              options?: StreamOptions,
            ) => AssistantMessageEventStream,
            streamSimple: responsesStreamSimple as (
              model: Model<Api>,
              context: TranscriptContext,
              options?: SimpleStreamOptions,
            ) => AssistantMessageEventStream,
          }
        : protocol.id === "anthropic"
          ? {
              api: "anthropic-messages" as const,
              stream: anthropicStream as (
                model: Model<Api>,
                context: TranscriptContext,
                options?: StreamOptions,
              ) => AssistantMessageEventStream,
              streamSimple: anthropicStreamSimple as (
                model: Model<Api>,
                context: TranscriptContext,
                options?: SimpleStreamOptions,
              ) => AssistantMessageEventStream,
            }
          : protocol.id === "gemini"
            ? {
                api: GEMINI_INTERACTIONS_API as "gemini-interactions",
                ...geminiInteractionsApi(),
              }
            : protocol.id === "gemini-v1beta"
              ? {
                  api: "google-generative-ai" as const,
                  stream: googleStream as (
                    model: Model<Api>,
                    context: TranscriptContext,
                    options?: StreamOptions,
                  ) => AssistantMessageEventStream,
                  streamSimple: googleStreamSimple as (
                    model: Model<Api>,
                    context: TranscriptContext,
                    options?: SimpleStreamOptions,
                  ) => AssistantMessageEventStream,
                }
              : null;
  if (!binding) throw unsupportedProtocol();
  const { baseUrl, credential } = connection;
  if (!credential) throw new ProviderProtocolError("auth", t("protocol.error.keyRequired"));
  const known =
    binding.api === "openai-completions" &&
    provider.id === "deepseek" &&
    baseUrl === provider.defaultBaseUrl
      ? Object.values(DEEPSEEK_MODELS).find((entry) => entry.id === id)
      : undefined;
  const contextWindow = options.contextWindow ?? known?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const maxTokens = options.maxTokens ?? known?.maxTokens ?? DEFAULT_MAX_TOKENS;
  const effectiveContextWindow =
    binding.api === "anthropic-messages" && options.maxTokens !== undefined
      ? Math.max(contextWindow, maxTokens + DEFAULT_CONTEXT_WINDOW)
      : contextWindow;
  const model: Model<Api> = {
    ...known,
    api: binding.api,
    id,
    name: options.displayName ?? known?.name ?? id,
    provider: provider.id,
    baseUrl: binding.api === "google-generative-ai" ? googleBaseUrl(baseUrl) : baseUrl,
    input: known?.input ?? ["text", "image"],
    reasoning: known?.reasoning ?? false,
    cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: effectiveContextWindow,
    maxTokens,
    headers:
      binding.api === "anthropic-messages" &&
      provider.id === "anthropic" &&
      baseUrl === provider.defaultBaseUrl
        ? { "anthropic-version": "2026-10-21" }
        : undefined,
  };
  const transport: PiFetchOptions = {
    baseUrl,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    privatePayloads: options.privatePayloads,
    fetchImpl: options.fetchImpl,
    onSend: options.onSend,
    onError: options.onError,
    wrapFetch: (fetch) => {
      const base = binding.api === "anthropic-messages" ? stripAnthropicBeta(fetch) : fetch;
      return options.wrapFetch ? options.wrapFetch(base) : base;
    },
  };
  const models = createModels();
  models.setProvider(
    createProvider<Api>({
      id: model.provider,
      baseUrl: model.baseUrl,
      models: [model],
      auth: {
        apiKey: {
          name: "Langnext",
          resolve: async () => ({ auth: { apiKey: credential }, source: "configured" }),
        },
      },
      api: {
        stream: (_selected, context, settings) =>
          protectedStream(transport, (policy) =>
            binding.stream(model, context, { ...settings, ...policy }),
          ),
        streamSimple: (_selected, context, settings) =>
          protectedStream(transport, (policy) =>
            binding.streamSimple(model, context, { ...settings, ...policy }),
          ),
      },
    }),
  );
  return { models, model, providerId: model.provider };
}
