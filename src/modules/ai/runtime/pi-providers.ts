import {
  getSupportedThinkingLevels,
  isModelType,
  type AnyModel,
  type Api,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import { GEMINI_INTERACTIONS_API } from "../apis/gemini-interactions/shared";
import type { ModelFacts } from "../contracts/model";
import type {
  OfficialThinkingValues,
  ProviderDefinition,
  TargetApiCompat,
} from "../contracts/provider";
import { normalizeDiscoveryRoot, normalizePositiveInt } from "../discovery/shared";
import { isExecutableApi } from "./executable-apis";

export interface OfficialPiMatch {
  readonly provider: Provider;
  /** Exact catalog model when `(model.id, model.api)` matches; `null` for overrides or manual models. */
  readonly model: Model<Api> | null;
}

// Per-definition lazy Pi provider cache: isolated across definitions, never holds credentials.
const cachedProviders = new WeakMap<ProviderDefinition, Provider>();

function normalizedRoot(value: string): string {
  const trimmed = normalizeDiscoveryRoot(value);
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${path}${parsed.search}${parsed.hash}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

/** Returns the cached Pi provider for a definition, lazily creating it once on first use. */
export function getPiProvider(provider: ProviderDefinition | null | undefined): Provider | null {
  if (!provider?.createPiProvider) return null;
  let instance = cachedProviders.get(provider);
  if (!instance) {
    instance = provider.createPiProvider();
    cachedProviders.set(provider, instance);
  }
  return instance;
}

/** Checks full normalized root URL compatibility against the provider's official root policy. */
export function isOfficialRoot(provider: ProviderDefinition, baseUrl: string): boolean {
  if (!provider.defaultBaseUrl) return false;
  if (provider.isOfficialBaseUrl) return provider.isOfficialBaseUrl(baseUrl);
  return normalizedRoot(baseUrl) === normalizedRoot(provider.defaultBaseUrl);
}

/**
 * Verified target-API compatibility for an official root. Custom roots and paths never
 * inherit an official factory's compat additions.
 */
export function officialTargetApiCompat(input: {
  provider: ProviderDefinition | null | undefined;
  api: Api;
  baseUrl: string | null | undefined;
  modelId: string;
  compat?: Readonly<Record<string, unknown>> | null;
}): TargetApiCompat | null {
  const baseUrl = input.baseUrl?.trim();
  if (!input.provider?.resolveTargetApiCompat || !baseUrl) return null;
  if (!isOfficialRoot(input.provider, baseUrl)) return null;
  return input.provider.resolveTargetApiCompat({
    modelId: input.modelId.trim(),
    api: input.api,
    compat: input.compat ?? null,
  });
}

/**
 * Verified official-root wire values for the selected API. It runs only after the full
 * configured root matches, so custom roots never inherit official constraints.
 */
export function officialThinkingValues(input: {
  provider: ProviderDefinition | null | undefined;
  api: Api;
  baseUrl: string | null | undefined;
  modelId: string;
  compat?: Readonly<Record<string, unknown>> | null;
}): OfficialThinkingValues | null {
  const baseUrl = input.baseUrl?.trim();
  if (!input.provider?.resolveOfficialThinkingValues || !baseUrl) return null;
  if (!isOfficialRoot(input.provider, baseUrl)) return null;
  return input.provider.resolveOfficialThinkingValues({
    modelId: input.modelId.trim(),
    api: input.api,
    compat: input.compat ?? null,
  });
}

/** Returns supported, executable chat models exposed by the definition's Pi factory. */
export function officialPiChatModels(
  provider: ProviderDefinition | null | undefined,
): readonly Model<Api>[] {
  const instance = getPiProvider(provider);
  if (!instance || !provider) return [];
  return instance
    .getModels()
    .filter(
      (entry): entry is Model<Api> =>
        isModelType(entry, "chat") &&
        provider.supportedApis.includes(entry.api) &&
        isExecutableApi(entry.api),
    );
}

/** Returns whether this provider's Pi factory implements generation for `api`. */
export function supportsPiFactoryApi(provider: ProviderDefinition, api: Api): boolean {
  if (!provider.createPiProvider) return false;
  if (provider.piApis !== undefined) return provider.piApis.includes(api);
  return officialPiChatModels(provider).some((entry) => entry.api === api);
}

/** Converts one Pi catalog chat model into normalized Langnext `ModelFacts`. */
export function factsFromPiModel(model: Model<Api>): ModelFacts {
  const input = new Set(model.input);
  return {
    capabilities: {
      text: input.has("text"),
      image: input.has("image"),
      pdf: false,
      video: false,
    },
    contextLimit: normalizePositiveInt(model.contextWindow),
    maxTokens: normalizePositiveInt(model.maxTokens),
    reasoning: model.reasoning,
    thinkingLevels: model.reasoning ? getSupportedThinkingLevels(model) : [],
    thinkingLevelMap: model.thinkingLevelMap ? { ...model.thinkingLevelMap } : null,
  };
}

/**
 * Returns the official Pi factory when the channel targets an official root and the factory
 * implements the selected `api`. An exact catalog match supplies verified model defaults, while
 * explicit API overrides and unknown manual models still enter the factory with `model: null` so
 * another API's path, headers, and `compat` are never copied across wires.
 */
export function resolveOfficialPiProvider(input: {
  provider: ProviderDefinition;
  api: Api;
  baseUrl: string;
  modelId: string;
}): OfficialPiMatch | null {
  if (!isOfficialRoot(input.provider, input.baseUrl)) return null;
  if (!supportsPiFactoryApi(input.provider, input.api)) return null;
  const instance = getPiProvider(input.provider);
  if (!instance) return null;
  const model =
    officialPiChatModels(input.provider).find(
      (entry) => entry.id === input.modelId && entry.api === input.api,
    ) ?? null;
  return { provider: instance, model };
}

/** Looks up the official Pi model entry for thinking-level constraint inspection on an official root. */
export function resolveOfficialPiModelForRules(input: {
  provider: ProviderDefinition | undefined;
  api: Api;
  baseUrl: string;
  modelId: string;
}): Model<Api> | undefined {
  const { provider, api, baseUrl, modelId } = input;
  if (!provider || !baseUrl || !isOfficialRoot(provider, baseUrl)) return undefined;
  const candidates = officialPiChatModels(provider).filter((entry) => entry.id === modelId);
  const exact = candidates.find((entry) => entry.api === api);
  if (exact) return exact;
  return api === GEMINI_INTERACTIONS_API ? candidates[0] : undefined;
}

/** Official Pi facts for selection/discovery matched directly against the provider's Pi factory. */
export function officialModelFacts(
  provider: ProviderDefinition | null | undefined,
  modelId: string,
): ModelFacts | null {
  if (!provider) return null;
  const trimmed = modelId.trim();
  if (!trimmed) return null;
  const candidates = officialPiChatModels(provider).filter((entry) => entry.id.trim() === trimmed);
  const match = candidates.find((entry) => entry.api === provider.defaultApi) ?? candidates[0];
  return match ? factsFromPiModel(match) : null;
}

/** Returns the preferred native Pi API for a model listed by the provider's Pi factory. */
export function officialModelNativeApi(
  provider: ProviderDefinition | null | undefined,
  modelId: string,
): Api | null {
  if (!provider) return null;
  const trimmed = modelId.trim();
  if (!trimmed) return null;
  const match = officialPiChatModels(provider).find((entry) => entry.id.trim() === trimmed);
  return match ? match.api : null;
}

/** Raw bundled catalog returned by a provider's Pi factory. */
export function officialModelCatalog(
  provider: ProviderDefinition | null | undefined,
): readonly AnyModel[] {
  return getPiProvider(provider)?.getModels() ?? [];
}
