import { isModelType, type AnyModel, type Api, type Model } from "@earendil-works/pi-ai";
import type { ModelFacts, RemoteModelRecord } from "../contracts/model";
import { factsFromPiModel } from "../runtime/pi-providers";

export interface BuiltinCatalogResult {
  records: RemoteModelRecord[];
  factsByKey: Map<string, ModelFacts>;
  nativeApisByKey: Map<string, Api>;
}

/**
 * Extracts chat models from a Pi provider catalog (`isModelType(entry, "chat")`),
 * keeping only models whose `api` is allowed by the channel definition and
 * executable in this build.
 */
export function discoverBuiltinModels(params: {
  models: readonly AnyModel[];
  supportedApis: readonly Api[];
  isExecutableApi: (api: Api) => boolean;
}): BuiltinCatalogResult {
  const records: RemoteModelRecord[] = [];
  const factsByKey = new Map<string, ModelFacts>();
  const nativeApisByKey = new Map<string, Api>();
  const seenKeys = new Set<string>();

  for (const entry of params.models) {
    if (!isModelType(entry, "chat")) continue;
    const chatModel = entry as Model<Api>;
    const modelKey = chatModel.id.trim();
    if (!modelKey) continue;
    if (!params.supportedApis.includes(chatModel.api) || !params.isExecutableApi(chatModel.api)) {
      continue;
    }
    const facts = factsFromPiModel(chatModel);
    if (!factsByKey.has(modelKey)) {
      factsByKey.set(modelKey, facts);
    }
    if (!nativeApisByKey.has(modelKey)) {
      nativeApisByKey.set(modelKey, chatModel.api);
    }
    if (seenKeys.has(modelKey)) continue;
    seenKeys.add(modelKey);
    const displayName = chatModel.name?.trim() || null;
    records.push({
      modelKey,
      displayName: displayName && displayName !== modelKey ? displayName : null,
      contextLimit: facts.contextLimit,
      maxTokens: facts.maxTokens,
      capabilities: facts.capabilities,
      reasoning: facts.reasoning,
      thinkingLevels: facts.thinkingLevels,
      thinkingLevelMap: facts.thinkingLevelMap,
    });
  }

  return { records, factsByKey, nativeApisByKey };
}

/** Finds chat-model facts inside a bundled catalog matching an ID cleanly. */
export function findBuiltinModelFacts(
  models: readonly AnyModel[],
  modelKey: string,
  supportedApis?: readonly Api[],
  isExecutableApi?: (api: Api) => boolean,
): ModelFacts | null {
  const key = modelKey.trim();
  if (!key) return null;
  for (const entry of models) {
    if (!isModelType(entry, "chat")) continue;
    const chatModel = entry as Model<Api>;
    if (chatModel.id.trim() !== key) continue;
    if (supportedApis && !supportedApis.includes(chatModel.api)) continue;
    if (isExecutableApi && !isExecutableApi(chatModel.api)) continue;
    return factsFromPiModel(chatModel);
  }
  return null;
}
