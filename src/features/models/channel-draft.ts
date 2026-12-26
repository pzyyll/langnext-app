import type { Api } from "@earendil-works/pi-ai";
import { signal } from "nsh";
import { t } from "nsh/i18n";
import type { ProviderTypeId } from "../../modules/ai/contracts/channel";
import type {
  CapabilityFlags,
  DiscoveredRemoteModel,
  ModelFacts,
  ProviderModel,
  SyncModelsResult,
} from "../../modules/ai/contracts/model";
import { aiRegistry } from "../../modules/ai/runtime/registry";
import type { ThinkingLevelMap } from "../../modules/ai/runtime/thinking-levels";
import { isInsecureHttpConfirmed, resolveConfirmedInsecureUrl } from "./connection";
import {
  applyModelConfigUpdate,
  createManualProviderModel,
  mergeDiscoveredCatalog,
} from "./model-collection";
import type { PersistedDraftScopes } from "./types";

export interface AddModelDraftInput {
  modelKey: string;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  enabled: boolean;
  /** Catalog capability and token facts when the model is known to models.dev. */
  facts?: ModelFacts | null;
}

export interface UpdateModelDraftInput {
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

/** Page-owned transient state for creating a new provider channel before first save. */
export interface ChannelDraft {
  readonly id: string;
  readonly presetId: ProviderTypeId;
  displayName: () => string;
  setDisplayName: (value: string) => void;
  defaultApi: () => Api;
  setDefaultApi: (value: Api) => void;
  baseUrl: () => string;
  setBaseUrl: (value: string) => void;
  credential: () => string;
  setCredential: (value: string) => void;
  allowInsecureHttp: () => boolean;
  setAllowInsecureHttp: (value: boolean) => void;
  enabled: () => boolean;
  setEnabled: (value: boolean) => void;
  models: () => ProviderModel[];
  modelsLastSyncedAt: () => string | null;
  modelsLastSyncError: () => string | null;
  setSyncError: (message: string | null) => void;
  applyDiscoveredModels: (discovered: DiscoveredRemoteModel[]) => SyncModelsResult;
  addManualModel: (input: AddModelDraftInput) => ProviderModel;
  updateModel: (input: UpdateModelDraftInput) => ProviderModel;
  setModelEnabled: (modelId: string, enabled: boolean) => void;
  deleteModels: (modelIds: string[]) => number;
  persistedScopes: () => PersistedDraftScopes;
  hadPersistedCredential: () => boolean;
  markPersistedScopes: (scopes: Partial<PersistedDraftScopes>) => void;
  dispose: () => void;
}

export function createChannelDraft(presetId: ProviderTypeId): ChannelDraft {
  const provider = aiRegistry.getProvider(presetId);
  const id = crypto.randomUUID();
  let disposed = false;
  let hadCredentialWrite = false;
  const persisted = signal<PersistedDraftScopes>({
    channel: false,
    credential: false,
    models: false,
  });
  const displayName = signal(t(provider.labelKey));
  const defaultApi = signal<Api>(provider.defaultApi);
  const baseUrl = signal(provider.defaultBaseUrl ?? "");
  const credential = signal("");
  const confirmedInsecureUrl = signal<string | null>(null);
  const enabled = signal(true);
  const models = signal<ProviderModel[]>([]);
  const modelsLastSyncedAt = signal<string | null>(null);
  const modelsLastSyncError = signal<string | null>(null);

  return {
    id,
    presetId,
    displayName: () => displayName(),
    setDisplayName: (value) => displayName.set(value),
    defaultApi: () => defaultApi(),
    setDefaultApi: (value) => defaultApi.set(value),
    baseUrl: () => baseUrl(),
    setBaseUrl: (value) => {
      baseUrl.set(value);
      if (!isInsecureHttpConfirmed(value, confirmedInsecureUrl())) {
        confirmedInsecureUrl.set(null);
      }
    },
    credential: () => credential(),
    setCredential: (value) => {
      credential.set(value);
      if (persisted().credential) {
        persisted.set({ ...persisted(), credential: false });
      }
    },
    allowInsecureHttp: () => isInsecureHttpConfirmed(baseUrl(), confirmedInsecureUrl()),
    setAllowInsecureHttp: (value) => {
      confirmedInsecureUrl.set(resolveConfirmedInsecureUrl(baseUrl(), value));
    },
    enabled: () => enabled(),
    setEnabled: (value) => enabled.set(value),
    models: () => models(),
    modelsLastSyncedAt: () => modelsLastSyncedAt(),
    modelsLastSyncError: () => modelsLastSyncError(),
    setSyncError: (message) => {
      if (disposed) return;
      modelsLastSyncError.set(message);
    },
    applyDiscoveredModels: (discovered) => {
      if (disposed) {
        return { discoveredCount: 0, addedCount: 0, updatedCount: 0, missingCount: 0 };
      }
      const timestamp = new Date().toISOString();
      const result = mergeDiscoveredCatalog({
        existingChannelModels: models(),
        providerId: id,
        discovered,
        modelApiInitialization: provider.modelApiInitialization,
        timestamp,
      });
      models.set(result.models);
      modelsLastSyncedAt.set(timestamp);
      modelsLastSyncError.set(null);
      return result.summary;
    },
    addManualModel: (input) => {
      const created = createManualProviderModel(
        models(),
        {
          providerId: id,
          presetId,
          modelKey: input.modelKey,
          modelType: input.modelType,
          displayNameOverride: input.displayNameOverride,
          apiOverride: input.apiOverride,
          enabled: input.enabled,
          facts: input.facts ?? null,
        },
        new Date().toISOString(),
      );
      models.set([...models(), created]);
      return created;
    },
    updateModel: (input) => {
      const { updated, nextModels } = applyModelConfigUpdate(
        models(),
        {
          id: input.id,
          presetId,
          modelType: input.modelType,
          displayNameOverride: input.displayNameOverride,
          apiOverride: input.apiOverride,
          capabilities: input.capabilities,
          contextLimit: input.contextLimit,
          maxTokens: input.maxTokens,
          thinkingLevelsCustomized: input.thinkingLevelsCustomized,
          customThinkingLevelMap: input.customThinkingLevelMap,
        },
        new Date().toISOString(),
      );
      models.set(nextModels);
      return updated;
    },
    setModelEnabled: (modelId, nextEnabled) => {
      const timestamp = new Date().toISOString();
      models.set(
        models().map((m) =>
          m.id === modelId ? { ...m, enabled: nextEnabled, updatedAt: timestamp } : m,
        ),
      );
    },
    deleteModels: (modelIds) => {
      const idSet = new Set(modelIds);
      const prev = models();
      const next = prev.filter((m) => !idSet.has(m.id));
      models.set(next);
      return prev.length - next.length;
    },
    persistedScopes: () => persisted(),
    hadPersistedCredential: () => hadCredentialWrite,
    markPersistedScopes: (scopes) => {
      if (disposed) return;
      if (scopes.credential) {
        hadCredentialWrite = true;
      } else if (scopes.credential === false) {
        hadCredentialWrite = false;
      }
      persisted.set({ ...persisted(), ...scopes });
    },
    dispose: () => {
      disposed = true;
    },
  };
}
