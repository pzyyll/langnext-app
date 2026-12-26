import type { Api } from "@earendil-works/pi-ai";
import type { CredentialUpdate, ProviderTypeId } from "../../modules/ai/contracts/channel";
import type { CapabilityFlags, ModelFacts, ProviderModel } from "../../modules/ai/contracts/model";
import type { ThinkingLevelMap } from "../../modules/ai/runtime/thinking-levels";

export type ModelsEnabledFilter = "all" | "enabled" | "disabled" | "generation" | "embedding";

export interface PersistedDraftScopes {
  channel: boolean;
  credential: boolean;
  models: boolean;
}

export interface SaveChannelDraftInput {
  id: string;
  presetId: ProviderTypeId;
  displayName: string;
  defaultApi: Api;
  baseUrl: string | null;
  credential: string | null;
  enabled: boolean;
  allowInsecureHttp: boolean;
  models?: ProviderModel[];
  modelsLastSyncedAt?: string | null;
  modelsLastSyncError?: string | null;
  persistedScopes?: Partial<PersistedDraftScopes>;
  clearStaleCredential?: boolean;
}

export interface UpdateChannelInput {
  id: string;
  expectedRevision: number;
  displayName: string;
  defaultApi: Api;
  baseUrl: string | null;
  credentialUpdate: CredentialUpdate;
  enabled: boolean;
  allowInsecureHttp: boolean;
}

export interface CreateManualModelInput {
  providerId: string;
  modelKey: string;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  enabled: boolean;
  facts?: ModelFacts | null;
}

export interface UpdateModelConfigInput {
  id: string;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  capabilities: CapabilityFlags;
  contextLimit: number | null;
  maxTokens: number | null;
  thinkingLevelsCustomized?: boolean;
  customThinkingLevelMap?: ThinkingLevelMap | null;
}
