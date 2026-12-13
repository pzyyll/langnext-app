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

function geminiMajorVersion(modelId: string): number | undefined {
  const match = modelId.toLowerCase().match(/gemini(?:-live)?-(\d+)/);
  if (!match) return undefined;
  return Number.parseInt(match[1]!, 10);
}

/** Matches Pi's `usesGoogleThinkingLevel`: level-based Gemini 3/4 & Gemma 4 vs 2.5 token budgets. */
export function usesGoogleThinkingLevel(modelId: string): boolean {
  const id = modelId.toLowerCase();
  return (
    /gemini-3(?:\.\d+)?-(?:pro|flash)/.test(id) ||
    (geminiMajorVersion(id) ?? 0) >= 4 ||
    id === "gemini-flash-latest" ||
    id === "gemini-flash-lite-latest" ||
    /gemma-?4/.test(id)
  );
}

export function isBudgetBasedThinkingModel(model: {
  api: string;
  id: string;
  compat?: { forceAdaptiveThinking?: boolean } | null;
}): boolean {
  if (model.api === "anthropic-messages") {
    return model.compat?.forceAdaptiveThinking !== true;
  }
  if (model.api === "google-generative-ai") {
    return !usesGoogleThinkingLevel(model.id);
  }
  return false;
}

export type ThinkingBudgetsOverride = Partial<Record<"minimal" | "low" | "medium" | "high", number>>;

/** Extracts numeric token budget overrides for budget-based Anthropic and Gemini 2.5 models. */
export function resolveThinkingBudgetOverride(
  model: {
    api: string;
    id: string;
    compat?: { forceAdaptiveThinking?: boolean } | null;
    thinkingLevelMap?: ThinkingLevelMap | null;
  },
  thinkingLevel: ModelThinkingLevel | undefined,
): ThinkingBudgetsOverride | undefined {
  if (!thinkingLevel || thinkingLevel === "off" || !isBudgetBasedThinkingModel(model)) {
    return undefined;
  }
  const mapped = model.thinkingLevelMap?.[thinkingLevel];
  if (typeof mapped !== "string") return undefined;
  const trimmed = mapped.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
  const budget = Number(trimmed);
  if (!Number.isSafeInteger(budget) || budget <= 0) return undefined;
  const key = thinkingLevel === "xhigh" || thinkingLevel === "max" ? "high" : thinkingLevel;
  return { [key]: budget };
}
