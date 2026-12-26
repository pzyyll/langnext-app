import type { Api, ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";

export interface CapabilityFlags {
  text: boolean;
  image: boolean;
  pdf: boolean;
  video: boolean;
}

/** Per-model capability overrides; `null` explicitly clears a flag. */
export interface CapabilityOverrides {
  text?: boolean | null;
  image?: boolean | null;
  pdf?: boolean | null;
  video?: boolean | null;
}

/** Capabilities and token limits resolved from the models.dev catalog. */
export interface ModelFacts {
  modelType?: ProviderModel["modelType"];
  capabilities: CapabilityFlags;
  contextLimit: number | null;
  maxTokens: number | null;
  reasoning: boolean;
  thinkingLevels: readonly ModelThinkingLevel[];
  thinkingLevelMap: ThinkingLevelMap | null;
}

export type ProviderModelOrigin = "remote" | "manual";
export type ProviderModelSyncStatus = "active" | "missing";

/** Persisted model record under a provider channel. */
export interface ProviderModel {
  /** Explicit classification; otherwise infer from the provider model ID. */
  modelType?: "generation" | "embedding";
  id: string;
  providerId: string;
  modelKey: string;
  origin: ProviderModelOrigin;
  syncStatus: ProviderModelSyncStatus;
  enabled: boolean;
  /** Whether an otherwise unused saved model stays in the portable configuration. */
  keepWhenUnused?: boolean;
  displayName: string | null;
  displayNameOverride: string | null;
  apiOverride: Api | null;
  capabilities: CapabilityFlags;
  contextLimit: number | null;
  maxTokens: number | null;
  /** Pi snapshot at initialization; user edits replace the effective values below. */
  reasoning: boolean;
  thinkingLevels: readonly ModelThinkingLevel[];
  thinkingLevelMap: ThinkingLevelMap | null;
  /** When false, the built-in levels and map above are used. */
  thinkingLevelsCustomized: boolean;
  /** null means no custom table has ever been initialized. */
  customThinkingLevelMap: ThinkingLevelMap | null;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Raw catalog record returned by a protocol module. Capabilities stay nullable
 * because no listing endpoint reports them; enrichment fills them later.
 */
export interface RemoteModelRecord {
  modelKey: string;
  displayName: string | null;
  contextLimit: number | null;
  maxTokens: number | null;
  capabilities: CapabilityFlags | null;
  reasoning?: boolean | null;
  thinkingLevels?: readonly ModelThinkingLevel[] | null;
  thinkingLevelMap?: ThinkingLevelMap | null;
}

/** Normalized remote model returned by the AI client after metadata enrichment. */
export interface DiscoveredRemoteModel {
  modelType?: ProviderModel["modelType"];
  modelKey: string;
  displayName: string | null;
  contextLimit: number | null;
  maxTokens: number | null;
  capabilities: CapabilityFlags;
  reasoning: boolean;
  thinkingLevels: readonly ModelThinkingLevel[];
  thinkingLevelMap: ThinkingLevelMap | null;
  /** Native Pi API recorded when the provider initializes per-model APIs. */
  nativeApi?: Api | null;
}

/** Summary of merging a fetched remote catalog into a channel's model collection. */
export interface SyncModelsResult {
  discoveredCount: number;
  addedCount: number;
  updatedCount: number;
  missingCount: number;
}
