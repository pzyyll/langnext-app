import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { FetchLike } from "../../services/http";
import { ProviderProtocolError } from "../ai/contracts/errors";
import type { ProviderTypeId } from "../ai/contracts/channel";
import type { ModelFacts } from "../ai/contracts/model";
import { GEMINI_INTERACTIONS_API } from "../ai/apis/gemini-interactions/shared";
import { resolvePiModel } from "../ai/runtime/pi-model";
import { installStructuredClone } from "../ai/runtime/quickjs";

export interface CreateAgentModelOptions {
  providerTypeId: ProviderTypeId;
  api: Api;
  baseUrl: string | null;
  credential: string | null;
  modelId: string;
  displayName?: string | null;
  temperature?: number | null;
  contextWindow?: number;
  maxTokens?: number;
  modelFacts?: ModelFacts;
  /** Opaque task session ID forwarded only to factories that declare session support. */
  sessionId?: string | null;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  onSend?: () => void | Promise<void>;
  onError?: (error: ProviderProtocolError) => void;
}

export interface AgentModel {
  readonly models: Models;
  readonly model: Model<Api>;
  readonly providerId: string;
}

export function createAgentModel(options: CreateAgentModelOptions): AgentModel {
  installStructuredClone();
  if (options.api === GEMINI_INTERACTIONS_API) {
    throw new ProviderProtocolError("invalid_request", t("models.error.unsupportedProtocol"));
  }
  const { models, model } = resolvePiModel({
    providerTypeId: options.providerTypeId,
    api: options.api,
    baseUrl: options.baseUrl,
    credential: options.credential,
    modelId: options.modelId,
    displayName: options.displayName,
    ...(options.modelFacts
      ? { modelFacts: options.modelFacts }
      : {
          ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
          ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        }),
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    sessionMode: "preserve-caller",
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    onSend: options.onSend,
    onError: options.onError,
    privatePayloads: true,
  });
  return { models, model, providerId: model.provider };
}
