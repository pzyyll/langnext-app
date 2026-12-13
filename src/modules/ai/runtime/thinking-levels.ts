import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ProviderModel } from "../contracts/model";

export const MODEL_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export type ThinkingLevelMap = Partial<Record<ModelThinkingLevel, string | null>>;

export function isModelThinkingLevel(value: string): value is ModelThinkingLevel {
  return (MODEL_THINKING_LEVELS as readonly string[]).includes(value);
}

export function normalizeThinkingLevels(
  values: readonly string[] | null | undefined,
): ModelThinkingLevel[] {
  if (!values) return [];
  const selected = new Set(values.filter(isModelThinkingLevel));
  return MODEL_THINKING_LEVELS.filter((level) => selected.has(level));
}

export function normalizeThinkingLevelMap(value: unknown): ThinkingLevelMap | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const map: ThinkingLevelMap = {};
  for (const level of MODEL_THINKING_LEVELS) {
    const entry = (value as Record<string, unknown>)[level];
    if (entry === null) map[level] = null;
    else if (typeof entry === "string") map[level] = entry.trim();
  }
  return map;
}

/** Effective levels: custom table fully replaces the built-in snapshot when enabled. */
export function effectiveThinkingLevels(
  model: Pick<
    ProviderModel,
    "reasoning" | "thinkingLevels" | "thinkingLevelsCustomized" | "customThinkingLevelMap"
  >,
): ModelThinkingLevel[] {
  return effectiveThinkingFacts({ ...model, thinkingLevelMap: null }).thinkingLevels;
}

export function effectiveThinkingLevelMap(
  model: Pick<
    ProviderModel,
    | "reasoning"
    | "thinkingLevels"
    | "thinkingLevelMap"
    | "thinkingLevelsCustomized"
    | "customThinkingLevelMap"
  >,
): ThinkingLevelMap | null {
  return effectiveThinkingFacts(model).thinkingLevelMap;
}

export function effectiveThinkingFacts(
  model: Pick<
    ProviderModel,
    | "reasoning"
    | "thinkingLevels"
    | "thinkingLevelMap"
    | "thinkingLevelsCustomized"
    | "customThinkingLevelMap"
  >,
): {
  reasoning: boolean;
  thinkingLevels: ModelThinkingLevel[];
  thinkingLevelMap: ThinkingLevelMap | null;
} {
  if (model.thinkingLevelsCustomized && model.customThinkingLevelMap !== null) {
    const thinkingLevels = MODEL_THINKING_LEVELS.filter(
      (level) =>
        model.customThinkingLevelMap?.[level] !== undefined &&
        model.customThinkingLevelMap[level] !== null,
    );
    if (thinkingLevels.length === 0) {
      return { reasoning: false, thinkingLevels: [], thinkingLevelMap: null };
    }
    const thinkingLevelMap: ThinkingLevelMap = {};
    for (const level of MODEL_THINKING_LEVELS) {
      const value = model.customThinkingLevelMap[level];
      if (value === null) {
        thinkingLevelMap[level] = null;
      } else if (typeof value === "string") {
        const trimmed = value.trim();
        if (trimmed !== "") thinkingLevelMap[level] = trimmed;
      }
    }
    return {
      reasoning: true,
      thinkingLevels,
      thinkingLevelMap,
    };
  }
  if (!model.reasoning) {
    return { reasoning: false, thinkingLevels: [], thinkingLevelMap: null };
  }
  return {
    reasoning: true,
    thinkingLevels: normalizeThinkingLevels(model.thinkingLevels),
    thinkingLevelMap: model.thinkingLevelMap ? { ...model.thinkingLevelMap } : null,
  };
}
/** A saved preset selection only applies when the model currently supports it. */
export function resolveRequestThinkingLevel(
  selected: string | null | undefined,
  facts: { thinkingLevels: readonly ModelThinkingLevel[] },
): ModelThinkingLevel | undefined {
  if (!selected || !isModelThinkingLevel(selected)) return undefined;
  return facts.thinkingLevels.includes(selected) ? selected : undefined;
}
