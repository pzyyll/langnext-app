import type { Api, ModelThinkingLevel, Provider, ThinkingLevelMap } from "@earendil-works/pi-ai";
import type { TranslationKey } from "nsh/i18n";
import type { ProviderTypeId } from "./channel";
import type { ProviderDiscoveryStrategy } from "./discovery";
import type { RequestOperation } from "./generation";

/** Input for an optional provider root-path policy. It receives no credential. */
export interface ProviderBaseUrlInput {
  baseUrl: string;
  api: Api;
  operation: RequestOperation;
}

/** How newly discovered or manually added models initialize `apiOverride`. */
export type ModelApiInitialization = "inherit" | "native";

/** Input for a verified target-API compatibility addition. It receives no credential. */
export interface TargetApiCompatInput {
  modelId: string;
  api: Api;
  /** Compat declared by the same-API catalog model, when the factory lists one. */
  compat: Readonly<Record<string, unknown>> | null;
}

/** A partial Pi compat addition for one target API; never a level list or request code. */
export type TargetApiCompat = Readonly<Record<string, unknown>>;

/** Verified official-root wire values that Pi compat cannot express. */
export interface OfficialThinkingValues {
  /** Values a positive standard level may map to on the official wire. */
  positiveValues: readonly string[];
  /** The value that closes reasoning; omitted when closing is unconfirmed. */
  off?: string;
}

/** Read-only reasoning summary of one same-ID entry in the provider's Pi catalog snapshot. */
export interface OfficialThinkingCatalogEntry {
  readonly api: Api;
  readonly reasoning: boolean;
  readonly supportedLevels: readonly ModelThinkingLevel[];
  readonly thinkingLevelMap: Readonly<ThinkingLevelMap> | null;
}

/** Input for official-root thinking values. It receives no credential. */
export interface OfficialThinkingValuesInput {
  modelId: string;
  api: Api;
  /** Compat declared by the same-API catalog model, when the factory lists one. */
  compat: Readonly<Record<string, unknown>> | null;
  /** Read-only reasoning info for same-ID entries in the resolved catalog snapshot. */
  catalogModels: readonly OfficialThinkingCatalogEntry[];
}

/**
 * Plain policy for one provider type. It owns no component, Store, Storage, or
 * credential access, and its optional root resolver may change the path only.
 */
export interface ProviderDefinition {
  id: ProviderTypeId;
  labelKey: TranslationKey;
  supportedApis: readonly Api[];
  defaultApi: Api;
  defaultBaseUrl: string | null;
  /** Catalog discovery strategy; defaults to remote discovery selected by `api`. */
  discovery?: ProviderDiscoveryStrategy;
  /** Lazy Pi provider factory associated directly with this definition. */
  createPiProvider?: () => Provider;
  /**
   * Optional explicit wire APIs implemented by `createPiProvider`.
   * Defaults to the chat APIs exposed by `createPiProvider().getModels()`.
   */
  piApis?: readonly Api[];
  /** Whether `createPiProvider` reads `options.sessionId` for outbound provider session headers. */
  usesProviderSession?: boolean;
  /** Outbound session header owned exclusively by this provider's official Pi factory. */
  managedSessionHeader?: string;
  /** How newly created models initialize `apiOverride`; defaults to `inherit`. */
  modelApiInitialization?: ModelApiInitialization;
  /** Optional check for official root variants; defaults to exact `defaultBaseUrl` root match. */
  isOfficialBaseUrl?: (baseUrl: string) => boolean;
  /**
   * Optional verified Pi compat additions for a target API. It runs only after the full
   * official root and API match, and returns compat fields rather than level lists.
   */
  resolveTargetApiCompat?: (input: TargetApiCompatInput) => TargetApiCompat | null;
  /**
   * Optional verified official-root thinking values that Pi compat cannot express. It runs
   * only after the full configured root matches the provider official root policy.
   */
  resolveOfficialThinkingValues?: (
    input: OfficialThinkingValuesInput,
  ) => OfficialThinkingValues | null;
  /** models.dev provider ID, or `null` for model-ID-only lookup. */
  catalogProviderId: string | null;
  resolveBaseUrl?: (input: ProviderBaseUrlInput) => string;
}
