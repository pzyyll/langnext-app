import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import type { CatalogIndex } from "../../../services/models-dev/catalog";
import type {
  CapabilityFlags,
  DiscoveredRemoteModel,
  ModelFacts,
  RemoteModelRecord,
} from "../contracts/model";
import { normalizePositiveInt } from "../discovery/shared";
import { officialModelFacts } from "./pi-providers";

/**
 * Catalog facts assumed for a model the bundled snapshot does not list. The
 * snapshot ships with the app, so this covers only names it does not know.
 */
const UNDESCRIBED_FACTS = {
  text: true,
  image: false,
  pdf: false,
  video: false,
} as const;

function capabilityFacts(facts: CapabilityFlags): CapabilityFlags {
  return {
    text: facts.text,
    image: facts.image,
    pdf: facts.pdf,
    video: facts.video,
  };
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
 * Turns raw remote or builtin discovery records into complete discovery results.
 * Channel-matched Pi facts lead when known; missing fields fall back to
 * `models.dev`, and an undescribed model stays text-only rather than guessing.
 */
export function enrichDiscoveredModels(
  records: readonly RemoteModelRecord[],
  index: CatalogIndex | null,
  catalogProviderId: string | null,
  officialFactsByKey?: ReadonlyMap<string, ModelFacts>,
): DiscoveredRemoteModel[] {
  return records.map((record) => {
    const facts = index?.lookup(record.modelKey, catalogProviderId) ?? null;
    const official =
      officialFactsByKey?.get(record.modelKey) ??
      officialModelFacts(catalogProviderId, record.modelKey);
    return {
      modelKey: record.modelKey,
      displayName: record.displayName,
      contextLimit: official?.contextLimit ?? facts?.contextLimit ?? record.contextLimit ?? null,
      maxTokens: official?.maxTokens ?? facts?.maxTokens ?? record.maxTokens ?? null,
      capabilities:
        official?.capabilities ??
        capabilityFacts(facts ?? record.capabilities ?? UNDESCRIBED_FACTS),
      reasoning: official?.reasoning ?? record.reasoning ?? false,
      thinkingLevels: official?.thinkingLevels ?? record.thinkingLevels ?? [],
      thinkingLevelMap: official?.thinkingLevelMap ?? record.thinkingLevelMap ?? null,
    };
  });
}

/** Reads best-effort catalog facts for one model key when a model is added by hand. */
export function lookupModelFacts(
  index: CatalogIndex | null,
  modelKey: string,
  catalogProviderId: string | null,
  officialOverride: ModelFacts | null = null,
): ModelFacts | null {
  const facts = index?.lookup(modelKey, catalogProviderId) ?? null;
  const official = officialOverride ?? officialModelFacts(catalogProviderId, modelKey);
  if (!facts && !official) return null;
  return {
    capabilities: official?.capabilities ?? capabilityFacts(facts!),
    contextLimit: official?.contextLimit ?? facts?.contextLimit ?? null,
    maxTokens: official?.maxTokens ?? facts?.maxTokens ?? null,
    reasoning: official?.reasoning ?? false,
    thinkingLevels: official?.thinkingLevels ?? [],
    thinkingLevelMap: official?.thinkingLevelMap ?? null,
  };
}
