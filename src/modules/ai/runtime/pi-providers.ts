import {
  getSupportedThinkingLevels,
  isModelType,
  type AnyModel,
  type Api,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import type { ModelFacts } from "../contracts/model";
import type { ProviderDefinition } from "../contracts/provider";
import { normalizeDiscoveryRoot, normalizePositiveInt } from "../discovery/shared";
import { isExecutableApi } from "./executable-apis";

export interface OfficialPiMatch {
  readonly provider: Provider;
  readonly model: Model<Api>;
}

// Per-definition lazy Pi provider cache: isolated across definitions, never holds credentials.
const cachedProviders = new WeakMap<ProviderDefinition, Provider>();

function normalizedRoot(value: string): string {
  return normalizeDiscoveryRoot(value).toLowerCase();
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

/** Returns the official Pi factory and matching model when provider, api, and root all match. */
export function resolveOfficialPiProvider(input: {
  provider: ProviderDefinition;
  api: Api;
  baseUrl: string;
  modelId: string;
}): OfficialPiMatch | null {
  if (!isOfficialRoot(input.provider, input.baseUrl)) return null;
  const instance = getPiProvider(input.provider);
  if (!instance) return null;
  const model = officialPiChatModels(input.provider).find(
    (entry) => entry.id === input.modelId && entry.api === input.api,
  );
  return model ? { provider: instance, model } : null;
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
  return candidates.find((entry) => entry.api === api) ?? candidates[0];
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
