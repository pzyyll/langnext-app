import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { ProviderTypeId } from "../contracts/channel";
import type { ModelFacts } from "../contracts/model";
import type { ProtocolId } from "../contracts/protocol";

export interface OfficialPiMatch {
  readonly provider: Provider;
  readonly model: Model<Api>;
}

interface OfficialRoute {
  readonly providerTypeId: ProviderTypeId;
  readonly protocolId: ProtocolId;
  readonly api: Api;
  readonly baseUrl: string;
  readonly makeProvider: () => Provider;
}

const ROUTES: readonly OfficialRoute[] = [
  {
    providerTypeId: "openai",
    protocolId: "openai-responses",
    api: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    makeProvider: openaiProvider,
  },
  {
    providerTypeId: "deepseek",
    protocolId: "openai-completions",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    makeProvider: deepseekProvider,
  },
  {
    providerTypeId: "anthropic",
    protocolId: "anthropic-messages",
    api: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    makeProvider: anthropicProvider,
  },
  {
    providerTypeId: "gemini",
    protocolId: "google-generative-ai",
    api: "google-generative-ai",
    baseUrl: "https://generativelanguage.googleapis.com",
    makeProvider: googleProvider,
  },
];

const providers = new Map<ProviderTypeId, Provider>();

function providerFor(route: OfficialRoute): Provider {
  let provider = providers.get(route.providerTypeId);
  if (!provider) {
    provider = route.makeProvider();
    providers.set(route.providerTypeId, provider);
  }
  return provider;
}

function normalizedRoot(value: string): string {
  return value.trim().replace(/\/+$/, "").toLowerCase();
}

function isOfficialRoot(route: OfficialRoute, baseUrl: string): boolean {
  const actual = normalizedRoot(baseUrl);
  const expected = normalizedRoot(route.baseUrl);
  if (actual === expected) return true;
  return route.providerTypeId === "gemini" && actual === `${expected}/v1beta`;
}

/** Returns the official Provider only when provider, protocol, root and model API all match. */
export function resolveOfficialPiProvider(input: {
  providerTypeId: ProviderTypeId;
  protocolId: ProtocolId;
  baseUrl: string;
  modelId: string;
}): OfficialPiMatch | null {
  const route = ROUTES.find(
    (entry) =>
      entry.providerTypeId === input.providerTypeId &&
      entry.protocolId === input.protocolId &&
      isOfficialRoot(entry, input.baseUrl),
  );
  if (!route) return null;
  const model = providerFor(route)
    .getModels()
    .find((entry) => entry.id === input.modelId && entry.api === route.api);
  if (!model) return null;
  return { provider: providerFor(route), model };
}

function factsFromModel(model: Model<Api>): ModelFacts {
  const input = new Set(model.input);
  return {
    capabilities: {
      text: input.has("text"),
      image: input.has("image"),
      pdf: false,
      video: false,
    },
    contextLimit: model.contextWindow,
    maxTokens: model.maxTokens,
    reasoning: model.reasoning,
    thinkingLevels: model.reasoning ? getSupportedThinkingLevels(model) : [],
    thinkingLevelMap: model.thinkingLevelMap ? { ...model.thinkingLevelMap } : null,
  };
}

/** Official Pi facts used by selection and discovery when the remote/catalog data lacks a field. */
export function officialModelFacts(
  catalogProviderId: string | null,
  modelId: string,
): ModelFacts | null {
  const providerTypeId = catalogProviderId === "google" ? "gemini" : catalogProviderId;
  const route = ROUTES.find((entry) => entry.providerTypeId === providerTypeId);
  if (!route) return null;
  const model = providerFor(route)
    .getModels()
    .find((entry) => entry.id === modelId);
  return model ? factsFromModel(model) : null;
}

export function officialModelCatalog(providerTypeId: ProviderTypeId): readonly Model<Api>[] {
  const route = ROUTES.find((entry) => entry.providerTypeId === providerTypeId);
  return route ? providerFor(route).getModels() : [];
}
