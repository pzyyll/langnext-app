import type {
  Api,
  AssistantMessageEventStream,
  Model,
  Models,
  SimpleStreamOptions,
  StreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { t } from "nsh/i18n";
import type { FetchLike } from "../../services/http";
import { ProviderProtocolError } from "../ai/contracts/errors";
import type { ProviderTypeId } from "../ai/contracts/channel";
import type { ProtocolId } from "../ai/contracts/protocol";
import {
  AGENT_CHAT_PROTOCOL,
  AgentChatAssembler,
  agentChatBody,
  isPlainObject,
} from "../ai/protocols/openai-chat/agent";
import { privateAiClient, type AiClient, type AiClientInput } from "../ai/runtime/client";
import { createJsonHttpClient } from "../ai/runtime/http";
import { requireModelId } from "../ai/protocols/shared";
import { installStructuredClone } from "../ai/runtime/quickjs";

/** pi-ai provider id the document agent registers; it is not one of the app's channels. */
export const AGENT_PROVIDER_ID = "langnext";

/** Fixed model limits for the memory-mode document agent. */
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 8_192;

export interface CreateAgentModelOptions {
  /** The configured app channel that resolves the endpoint and credential. */
  providerTypeId: ProviderTypeId;
  /** Wire protocol; only the OpenAI chat completions shape is supported. */
  protocolId: ProtocolId;
  baseUrl: string | null;
  /** Read by the caller before this call; it never enters the model description or the session. */
  credential: string | null;
  modelId: string;
  displayName?: string | null;
  temperature?: number | null;
  maxOutputTokens?: number | null;
  contextWindow?: number;
  maxTokens?: number;
  /** Idle timeout between streamed events. */
  timeoutMs?: number;
  /** Replaces the network boundary; it is never called while constructing the model. */
  fetchImpl?: FetchLike;
  /** Target resolver; defaults to the app's private AI client. */
  client?: Pick<AiClient, "resolveRequestTarget">;
  /** Called once before each outbound model request, for call counting without payloads. */
  onSend?: () => void;
}

export interface AgentModel {
  /** The pi-ai collection holding exactly this model. */
  readonly models: Models;
  readonly model: Model<Api>;
  readonly providerId: string;
}

function failureOf(error: unknown): { reason: "aborted" | "error"; message: string } {
  if (error instanceof ProviderProtocolError) {
    return {
      reason: error.kind === "cancelled" ? "aborted" : "error",
      // Category messages are translated and never carry a payload, endpoint, or credential.
      message: error.message,
    };
  }
  return { reason: "error", message: t("protocol.error.networkDefault") };
}

/**
 * Registers the app's selected model as a pi-ai provider whose requests reach the existing
 * private HTTP boundary. Tool calls and results keep their provider ids across turns.
 */
export function createAgentModel(options: CreateAgentModelOptions): AgentModel {
  installStructuredClone();
  if (options.protocolId !== AGENT_CHAT_PROTOCOL) {
    throw new ProviderProtocolError("invalid_request", t("models.error.unsupportedProtocol"));
  }
  const modelId = requireModelId({ kind: "model", modelId: options.modelId });
  const client = options.client ?? privateAiClient;
  const http = createJsonHttpClient({
    fetchImpl: options.fetchImpl,
    logScope: "agent/http",
    privatePayloads: true,
    logLabel: "POST /chat/completions",
  });
  const input: AiClientInput = {
    providerTypeId: options.providerTypeId,
    protocolId: options.protocolId,
    baseUrl: options.baseUrl,
    credential: options.credential,
  };

  const model: Model<Api> = {
    id: modelId,
    name: options.displayName ?? modelId,
    api: AGENT_CHAT_PROTOCOL,
    provider: AGENT_PROVIDER_ID,
    baseUrl: options.baseUrl ?? "",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: options.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
  };

  const streamChat = (
    chatModel: Model<Api>,
    transcript: TranscriptContext,
    streamOptions?: StreamOptions | SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    const stream = createAssistantMessageEventStream();
    const assembler = new AgentChatAssembler({
      api: chatModel.api,
      provider: chatModel.provider,
      modelId: chatModel.id,
    });
    stream.push(assembler.start());
    void (async () => {
      try {
        if (streamOptions?.signal?.aborted) {
          stream.push(assembler.fail("aborted", t("protocol.error.cancelled")));
          return;
        }
        const target = client.resolveRequestTarget(input, {
          kind: "model",
          modelId: chatModel.id,
        });
        const body = agentChatBody({
          modelId: chatModel.id,
          messages: transcript.messages,
          temperature: streamOptions?.temperature ?? options.temperature ?? null,
          maxOutputTokens: streamOptions?.maxTokens ?? options.maxOutputTokens ?? null,
          samplingParams: streamOptions?.samplingParams ?? null,
        });
        const replaced = await streamOptions?.onPayload?.(body, chatModel);
        const payload = isPlainObject(replaced) ? replaced : body;
        options.onSend?.();
        await http.postEventStream(target, payload, {
          signal: streamOptions?.signal,
          timeoutMs: options.timeoutMs,
          redirect: "error",
          onEvent: (data) => {
            for (const event of assembler.push(data)) stream.push(event);
          },
        });
        for (const event of assembler.finish()) stream.push(event);
      } catch (error) {
        const failure = failureOf(error);
        stream.push(assembler.fail(failure.reason, failure.message));
      } finally {
        stream.end();
      }
    })();
    return stream;
  };

  const provider = createProvider({
    id: AGENT_PROVIDER_ID,
    name: "Langnext document agent",
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    models: [model],
    auth: {
      apiKey: {
        name: "Langnext model",
        resolve: async () => ({ auth: { apiKey: options.credential ?? "" }, source: "configured" }),
      },
    },
    api: {
      stream: streamChat,
      streamSimple: (chatModel, transcript, streamOptions) =>
        streamChat(chatModel, transcript, streamOptions),
    },
  });
  const models = createModels();
  models.setProvider(provider);
  return { models, model, providerId: AGENT_PROVIDER_ID };
}
