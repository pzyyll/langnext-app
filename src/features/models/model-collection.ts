import type { Api } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { ProviderTypeId } from "../../modules/ai/contracts/channel";
import type {
  CapabilityFlags,
  DiscoveredRemoteModel,
  ModelFacts,
  ProviderModel,
  SyncModelsResult,
} from "../../modules/ai/contracts/model";
import type { ModelApiInitialization } from "../../modules/ai/contracts/provider";
import type { ThinkingLevelMap } from "../../modules/ai/runtime/thinking-levels";
import { aiRegistry } from "../../modules/ai/runtime/registry";

function defaultCapabilities(): CapabilityFlags {
  return { text: true, image: false, pdf: false, video: false };
}

export interface AddChannelModelInput {
  providerId: string;
  presetId: ProviderTypeId;
  modelKey: string;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  enabled: boolean;
  /** Catalog capability and token facts when the model is known to models.dev. */
  facts?: ModelFacts | null;
}

export interface UpdateChannelModelInput {
  id: string;
  presetId: ProviderTypeId;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  capabilities: CapabilityFlags;
  contextLimit: number | null;
  maxTokens: number | null;
  thinkingLevelsCustomized?: boolean;
  customThinkingLevelMap?: ThinkingLevelMap | null;
}

/** Creates a manual model entry enforcing channel-wide `providerId + modelKey` uniqueness. */
export function createManualProviderModel(
  existingChannelModels: readonly ProviderModel[],
  input: AddChannelModelInput,
  timestamp: string,
): ProviderModel {
  const modelKey = input.modelKey.trim();
  if (!modelKey) {
    throw new Error(t("models.error.modelIdRequired"));
  }
  if (input.apiOverride !== null && !aiRegistry.isApiSupported(input.presetId, input.apiOverride)) {
    throw new Error(t("models.error.unsupportedProtocol"));
  }
  if (existingChannelModels.some((m) => m.modelKey === modelKey)) {
    throw new Error(t("models.error.modelDuplicate", { key: modelKey }));
  }

  return {
    id: crypto.randomUUID(),
    providerId: input.providerId,
    modelKey,
    origin: "manual",
    syncStatus: "active",
    enabled: input.enabled,
    keepWhenUnused: true,
    displayName: null,
    modelType: input.modelType ?? input.facts?.modelType,
    displayNameOverride: input.displayNameOverride?.trim() || null,
    apiOverride: input.apiOverride,
    capabilities: input.facts?.capabilities ?? defaultCapabilities(),
    contextLimit: input.facts?.contextLimit ?? null,
    maxTokens: input.facts?.maxTokens ?? null,
    reasoning: input.facts?.reasoning ?? false,
    thinkingLevels: input.facts?.thinkingLevels ?? [],
    thinkingLevelMap: input.facts?.thinkingLevelMap ?? null,
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
    lastSeenAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function applyModelConfigUpdate(
  models: readonly ProviderModel[],
  input: UpdateChannelModelInput,
  timestamp: string,
): { updated: ProviderModel; nextModels: ProviderModel[] } {
  const target = models.find((m) => m.id === input.id);
  if (!target) {
    throw new Error(t("models.error.modelGone"));
  }
  if (input.apiOverride !== null && !aiRegistry.isApiSupported(input.presetId, input.apiOverride)) {
    throw new Error(t("models.error.unsupportedProtocol"));
  }

  const updated: ProviderModel = {
    ...target,
    keepWhenUnused: true,
    modelType: input.modelType ?? target.modelType,
    displayNameOverride: input.displayNameOverride?.trim() || null,
    apiOverride: input.apiOverride,
    capabilities: input.capabilities,
    contextLimit: input.contextLimit,
    maxTokens: input.maxTokens,
    ...(input.thinkingLevelsCustomized !== undefined
      ? { thinkingLevelsCustomized: input.thinkingLevelsCustomized }
      : {}),
    ...(input.customThinkingLevelMap !== undefined
      ? { customThinkingLevelMap: input.customThinkingLevelMap }
      : {}),
    updatedAt: timestamp,
  };

  return {
    updated,
    nextModels: models.map((m) => (m.id === input.id ? updated : m)),
  };
}

/**
 * Merges a fetched remote catalog into a channel's models keyed solely by
 * `channelId + modelKey`, preserving user configuration and local identity.
 */
export function mergeDiscoveredCatalog(params: {
  existingChannelModels: readonly ProviderModel[];
  providerId: string;
  discovered: readonly DiscoveredRemoteModel[];
  modelApiInitialization?: ModelApiInitialization;
  timestamp: string;
}): { models: ProviderModel[]; summary: SyncModelsResult } {
  const {
    existingChannelModels,
    providerId,
    discovered,
    modelApiInitialization = "inherit",
    timestamp,
  } = params;
  const existingByKey = new Map<string, ProviderModel>();
  for (const model of existingChannelModels) {
    if (!existingByKey.has(model.modelKey)) {
      existingByKey.set(model.modelKey, model);
    }
  }

  const seenKeys = new Set<string>();
  const merged: ProviderModel[] = [];
  let addedCount = 0;
  let updatedCount = 0;

  for (const remote of discovered) {
    if (seenKeys.has(remote.modelKey)) continue;
    seenKeys.add(remote.modelKey);

    const prev = existingByKey.get(remote.modelKey);
    if (prev) {
      updatedCount += 1;
      merged.push({
        ...prev,
        modelType: prev.modelType ?? remote.modelType,
        keepWhenUnused: prev.keepWhenUnused ?? true,
        displayName: remote.displayName ?? prev.displayName,
        syncStatus: "active",
        lastSeenAt: timestamp,
        updatedAt: timestamp,
      });
    } else {
      addedCount += 1;
      merged.push({
        id: crypto.randomUUID(),
        providerId,
        modelKey: remote.modelKey,
        modelType: remote.modelType,
        origin: "remote",
        syncStatus: "active",
        enabled: false,
        keepWhenUnused: false,
        displayName: remote.displayName,
        displayNameOverride: null,
        apiOverride: modelApiInitialization === "native" ? (remote.nativeApi ?? null) : null,
        capabilities: remote.capabilities,
        contextLimit: remote.contextLimit,
        maxTokens: remote.maxTokens,
        reasoning: remote.reasoning,
        thinkingLevels: remote.thinkingLevels,
        thinkingLevelMap: remote.thinkingLevelMap,
        thinkingLevelsCustomized: false,
        customThinkingLevelMap: null,
        lastSeenAt: timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
  }

  let missingCount = 0;
  for (const prev of existingChannelModels) {
    if (seenKeys.has(prev.modelKey)) continue;
    if (prev.origin === "manual") {
      merged.push(prev);
    } else {
      missingCount += 1;
      merged.push({
        ...prev,
        syncStatus: "missing",
        updatedAt: timestamp,
      });
    }
  }

  return {
    models: merged,
    summary: {
      discoveredCount: discovered.length,
      addedCount,
      updatedCount,
      missingCount,
    },
  };
}
