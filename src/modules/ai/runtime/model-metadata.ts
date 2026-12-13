import type { CatalogIndex } from "../../../services/models-dev/catalog";
import type {
  CapabilityFlags,
  DiscoveredRemoteModel,
  ModelFacts,
  RemoteModelRecord,
} from "../contracts/model";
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

/**
 * Turns raw protocol records into complete discovery results. Catalog
 * capabilities win when known; a model the catalog does not describe keeps text
 * only rather than guessing from its name. The endpoint's own token limits win
 * because it describes the deployment.
 */
export function enrichDiscoveredModels(
  records: readonly RemoteModelRecord[],
  index: CatalogIndex | null,
  catalogProviderId: string | null,
): DiscoveredRemoteModel[] {
  return records.map((record) => {
    const facts = index?.lookup(record.modelKey, catalogProviderId) ?? null;
    const official = officialModelFacts(catalogProviderId, record.modelKey);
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
): ModelFacts | null {
  const facts = index?.lookup(modelKey, catalogProviderId) ?? null;
  const official = officialModelFacts(catalogProviderId, modelKey);
  if (!facts && !official) return null;
  return {
    capabilities: official?.capabilities ?? capabilityFacts(facts!),
    contextLimit: official?.contextLimit ?? facts!.contextLimit,
    maxTokens: official?.maxTokens ?? facts!.maxTokens,
    reasoning: official?.reasoning ?? false,
    thinkingLevels: official?.thinkingLevels ?? [],
    thinkingLevelMap: official?.thinkingLevelMap ?? null,
  };
}
