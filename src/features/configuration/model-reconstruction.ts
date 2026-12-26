import type { ProviderChannel } from "../../modules/ai/contracts/channel";
import type { ProviderModel } from "../../modules/ai/contracts/model";
import { credentialDestinationMatches } from "./credentials";
import { collectReferencedModelIds } from "./references";
import type { ConfigurationV1 } from "./snapshot";

export interface LocalModelRecords {
  providers: readonly ProviderChannel[];
  models: readonly ProviderModel[];
}

export interface ReconstructedModelRecords {
  providers: ProviderChannel[];
  models: ProviderModel[];
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Rebuilds local provider and model records from the approved portable configuration.
 * Metadata, trust and discovered facts survive only for the same destination/model key;
 * fresh records start active with no fabricated discovery time. Unused omitted inventory is
 * retained only when stage A would have omitted it and neither its ID nor its model key
 * collides with an approved record.
 */
export function reconstructModelRecords(
  previous: ConfigurationV1,
  next: ConfigurationV1,
  local: LocalModelRecords,
  now: string = new Date().toISOString(),
): ReconstructedModelRecords {
  const localProviders = new Map(local.providers.map((provider) => [provider.id, provider]));
  const localModels = new Map(local.models.map((model) => [model.id, model]));
  const providerOrder = new Map(
    next.models.providers.map((provider, index) => [provider.id, index]),
  );

  const sameDestination = new Map<string, boolean>();
  for (const provider of next.models.providers) {
    sameDestination.set(
      provider.id,
      credentialDestinationMatches(previous, next, {
        kind: "provider",
        id: provider.id,
        key: "",
      }),
    );
  }

  const providers: ProviderChannel[] = next.models.providers.map((provider, index) => {
    const existing = localProviders.get(provider.id);
    const unchanged = sameDestination.get(provider.id) === true;
    return {
      id: provider.id,
      presetId: provider.presetId,
      displayName: provider.displayName,
      defaultApi: provider.defaultApi,
      baseUrl: provider.baseUrl,
      hasCredential: unchanged && existing?.hasCredential === true,
      enabled: provider.enabled,
      sortOrder: index,
      revision: existing?.revision ?? 0,
      insecureHttpConfirmedAt: unchanged ? (existing?.insecureHttpConfirmedAt ?? null) : null,
      modelsLastSyncedAt: unchanged ? (existing?.modelsLastSyncedAt ?? null) : null,
      modelsLastSyncError: unchanged ? (existing?.modelsLastSyncError ?? null) : null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  });

  const referenced = collectReferencedModelIds(next.presets, next.channels);
  const nextModelIds = new Set(next.models.items.map((item) => item.id));
  const nextModelTargets = new Set(
    next.models.items.map((item) => `${item.providerId}\u0000${item.modelKey}`),
  );
  const nextModels: ProviderModel[] = next.models.items.map((model) => {
    const existing = localModels.get(model.id);
    const unchanged =
      existing !== undefined &&
      sameDestination.get(model.providerId) === true &&
      existing.providerId === model.providerId &&
      existing.modelKey === model.modelKey;
    return {
      id: model.id,
      providerId: model.providerId,
      modelType: model.modelType,
      modelKey: model.modelKey,
      origin: model.origin,
      syncStatus: unchanged ? existing.syncStatus : "active",
      enabled: model.enabled,
      keepWhenUnused: model.keepWhenUnused,
      displayName: unchanged ? existing.displayName : null,
      displayNameOverride: model.displayNameOverride,
      apiOverride: model.apiOverride,
      capabilities: { ...model.capabilities },
      contextLimit: model.contextLimit,
      maxTokens: model.maxTokens,
      reasoning: unchanged ? existing.reasoning : false,
      thinkingLevels: unchanged ? [...existing.thinkingLevels] : [],
      thinkingLevelMap: unchanged ? existing.thinkingLevelMap : null,
      thinkingLevelsCustomized: model.thinkingLevelsCustomized,
      customThinkingLevelMap: model.customThinkingLevelMap,
      lastSeenAt: unchanged ? existing.lastSeenAt : null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  });

  // Carry only unused inventory that stage A would drop anyway and that cannot mask an
  // approved record with the same ID or the same provider/model key.
  const retained: ProviderModel[] = [];
  for (const existing of local.models) {
    if (nextModelIds.has(existing.id)) continue;
    if (nextModelTargets.has(`${existing.providerId}\u0000${existing.modelKey}`)) continue;
    if (
      existing.origin === "manual" ||
      existing.keepWhenUnused === true ||
      existing.enabled ||
      referenced.has(existing.id)
    ) {
      continue;
    }
    retained.push({ ...existing });
  }

  const models = [...nextModels, ...retained].sort((left, right) => {
    const leftOrder = providerOrder.get(left.providerId) ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = providerOrder.get(right.providerId) ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder || compareCodeUnits(left.id, right.id);
  });
  return { providers, models };
}
