import { Storage } from "nsh";
import {
  parseChannelCollection,
  serializeChannelCollection,
  type StoredChannel,
} from "../../framework/integrations/channel-collection";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../dictionary/store";
import { DETECT_COLLECTION_STORAGE_KEY } from "../language-detection/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../ocr/store";
import { PRESETS_STORAGE_KEY, parsePresetEnvelope } from "../presets/persistence";

export interface ModelReferenceWrite {
  key: string;
  next: string;
}

export interface DeletedModelReferencePlan {
  /** Names of AI presets that would be left with zero models if deletion proceeded. */
  blockingPresets: string[];
  writes: ModelReferenceWrite[];
  reloadPresets: boolean;
  reloadCapabilities: Array<"detect" | "ocr" | "dictionary">;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pruneChainConfig(
  raw: Record<string, unknown>,
  removedModelIds: ReadonlySet<string>,
): { changed: boolean; empty: boolean; next: Record<string, unknown> } {
  if (!Array.isArray(raw.modelIds)) {
    return { changed: false, empty: false, next: raw };
  }
  const nextModelIds = raw.modelIds.filter(
    (id): id is string => typeof id === "string" && !removedModelIds.has(id),
  );
  const modelIdsChanged = nextModelIds.length !== raw.modelIds.length;
  const rawThinking = raw.thinkingLevelsByModelId;
  let thinkingChanged = false;
  let nextThinking: Record<string, unknown> | undefined;
  if (isPlainObject(rawThinking)) {
    const allowed = new Set(nextModelIds);
    nextThinking = {};
    for (const [modelId, level] of Object.entries(rawThinking)) {
      if (allowed.has(modelId)) {
        nextThinking[modelId] = level;
      } else {
        thinkingChanged = true;
      }
    }
    if (Object.keys(nextThinking).length === 0) {
      nextThinking = undefined;
    }
  }
  if (!modelIdsChanged && !thinkingChanged) {
    return { changed: false, empty: nextModelIds.length === 0, next: raw };
  }
  const rest = { ...raw };
  delete rest.thinkingLevelsByModelId;
  const next: Record<string, unknown> = {
    ...rest,
    modelIds: nextModelIds,
    ...(nextThinking === undefined ? {} : { thinkingLevelsByModelId: nextThinking }),
  };
  return { changed: true, empty: nextModelIds.length === 0, next };
}

const AI_CHANNEL_STORES: ReadonlyArray<{
  capability: "detect" | "ocr" | "dictionary";
  key: string;
}> = [
  { capability: "detect", key: DETECT_COLLECTION_STORAGE_KEY },
  { capability: "ocr", key: OCR_CHANNELS_STORAGE_KEY },
  { capability: "dictionary", key: DICTIONARY_CHANNELS_STORAGE_KEY },
];

/**
 * Computes preset and AI capability-channel updates before deleting models, so deletions
 * never leave dangling model references and AI presets never end up with an empty chain.
 */
export async function planDeletedModelReferenceCleanup(
  removedModelIds: ReadonlySet<string>,
  now: string,
): Promise<DeletedModelReferencePlan> {
  const plan: DeletedModelReferencePlan = {
    blockingPresets: [],
    writes: [],
    reloadPresets: false,
    reloadCapabilities: [],
  };
  if (removedModelIds.size === 0) return plan;

  const rawPresets = await Storage.getItem(PRESETS_STORAGE_KEY);
  if (rawPresets !== null) {
    const envelope = parsePresetEnvelope(rawPresets);
    if (envelope.ok) {
      let presetsChanged = false;
      const nextItems = envelope.items.map((item) => {
        if (!isPlainObject(item) || !isPlainObject(item.engine) || item.engine.kind !== "ai") {
          return item;
        }
        const pruned = pruneChainConfig(item.engine, removedModelIds);
        if (!pruned.changed) return item;
        if (pruned.empty) {
          const name =
            typeof item.name === "string" && item.name.trim().length > 0
              ? item.name.trim()
              : typeof item.id === "string"
                ? item.id
                : "AI";
          plan.blockingPresets.push(name);
          return item;
        }
        presetsChanged = true;
        return {
          ...item,
          updatedAt: now,
          engine: pruned.next,
        };
      });
      if (presetsChanged) {
        plan.reloadPresets = true;
        plan.writes.push({
          key: PRESETS_STORAGE_KEY,
          next: JSON.stringify({ version: 1, items: nextItems }),
        });
      }
    }
  }

  for (const entry of AI_CHANNEL_STORES) {
    const raw = await Storage.getItem(entry.key);
    if (raw === null) continue;
    const parsed = parseChannelCollection(raw);
    if (!parsed.ok) continue;
    const ai = parsed.record.channels["ai"];
    if (ai === undefined || !ai.configured || !isPlainObject(ai.config)) continue;
    const pruned = pruneChainConfig(ai.config, removedModelIds);
    if (!pruned.changed) continue;
    const updatedChannel: StoredChannel = pruned.empty
      ? {
          enabled: false,
          configured: false,
          config: { modelIds: [] },
          credentialRef: ai.credentialRef,
        }
      : {
          ...ai,
          config: pruned.next,
        };
    plan.reloadCapabilities.push(entry.capability);
    plan.writes.push({
      key: entry.key,
      next: serializeChannelCollection({
        version: parsed.record.version,
        order: parsed.record.order,
        channels: {
          ...parsed.record.channels,
          ai: updatedChannel,
        },
      }),
    });
  }

  return plan;
}
