import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { FetchLike } from "../../services/http";
import { ProviderProtocolError } from "../ai/contracts/errors";
import type { ProviderTypeId } from "../ai/contracts/channel";
import type { ProtocolId } from "../ai/contracts/protocol";
import { resolvePiModel } from "../ai/runtime/pi-model";
import { installStructuredClone } from "../ai/runtime/quickjs";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 8_192;

export interface CreateAgentModelOptions {
  providerTypeId: ProviderTypeId;
  protocolId: ProtocolId;
  baseUrl: string | null;
  credential: string | null;
  modelId: string;
  displayName?: string | null;
  temperature?: number | null;
  maxOutputTokens?: number | null;
  contextWindow?: number;
  maxTokens?: number;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  onSend?: () => void;
  onError?: (error: ProviderProtocolError) => void;
}

export interface AgentModel {
  readonly models: Models;
  readonly model: Model<Api>;
  readonly providerId: string;
}

export function createAgentModel(options: CreateAgentModelOptions): AgentModel {
  installStructuredClone();
  if (options.protocolId === "gemini") {
    throw new ProviderProtocolError("invalid_request", t("models.error.unsupportedProtocol"));
  }
  const { models, model } = resolvePiModel({
    providerTypeId: options.providerTypeId,
    protocolId: options.protocolId,
    baseUrl: options.baseUrl,
    credential: options.credential,
    modelId: options.modelId,
    displayName: options.displayName,
    contextWindow: options.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: options.maxTokens ?? options.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    onSend: options.onSend,
    onError: options.onError,
    privatePayloads: true,
  });
  return { models, model, providerId: model.provider };
}
