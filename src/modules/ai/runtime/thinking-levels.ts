import {
  getSupportedThinkingLevels,
  type Api,
  type Model,
  type ModelThinkingLevel,
  type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import {
  MODEL_THINKING_LEVELS,
  THINKING_LEVELS,
} from "@earendil-works/pi-ai/providers/model-schema";
import { t } from "nsh/i18n";
import type { ProviderModel } from "../contracts/model";
import type { OfficialThinkingValues } from "../contracts/provider";
import { GEMINI_INTERACTIONS_API } from "../apis/gemini-interactions/shared";
import { usesGoogleThinkingLevel as piUsesGoogleThinkingLevel } from "@earendil-works/pi-ai/api/google-shared";

export { MODEL_THINKING_LEVELS, THINKING_LEVELS };
export type { ThinkingLevelMap };

export function thinkingLevelLabel(level: ModelThinkingLevel): string {
  return level;
}

export function isThinkingLevelToken(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value);
}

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

/** A complete, typed Pi model used only to ask Pi about a saved configuration. */
function thinkingScratchModel(
  reasoning: boolean,
  thinkingLevelMap: ThinkingLevelMap | null,
): Model<"openai-completions"> {
  return {
    id: "thinking-preview",
    name: "Thinking Preview",
    api: "openai-completions",
    provider: "langnext",
    baseUrl: "",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 0,
    maxTokens: 0,
    reasoning,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
  };
}

/** Asks Pi which levels a reasoning toggle and map can express, in Pi's order. */
function piSupportedLevels(
  reasoning: boolean,
  thinkingLevelMap: ThinkingLevelMap | null,
): ModelThinkingLevel[] {
  if (!reasoning) return [];
  return getSupportedThinkingLevels(thinkingScratchModel(reasoning, thinkingLevelMap));
}

/**
 * A temporary Pi map that names every unselected level. Pi treats an omitted entry as a
 * supported level, so only an explicit `null` keeps a removed row from coming back.
 */
export function completeThinkingLevelMap(
  levels: readonly ModelThinkingLevel[],
  values: ThinkingLevelMap | null | undefined,
): ThinkingLevelMap {
  const selected = new Set(levels);
  const map: ThinkingLevelMap = {};
  for (const level of MODEL_THINKING_LEVELS) {
    const mapped = values?.[level];
    if (!selected.has(level)) {
      map[level] = null;
    } else if (typeof mapped === "string" && mapped.trim().length > 0) {
      // An empty saved value means native conversion; Pi must not receive an empty string.
      map[level] = mapped.trim();
    }
  }
  return map;
}

/** Extended levels only exist when the saved row names an explicit target value. */
export function requiresExplicitThinkingValue(level: ModelThinkingLevel): boolean {
  return level === "xhigh" || level === "max";
}

/** Custom rows that can express a mapping; `xhigh`/`max` need an explicit value. */
function customTableLevels(map: ThinkingLevelMap): ModelThinkingLevel[] {
  return MODEL_THINKING_LEVELS.filter((level) => {
    const value = map[level];
    if (typeof value !== "string") return false;
    if (requiresExplicitThinkingValue(level)) return value.trim().length > 0;
    return true;
  });
}

/** Effective levels: custom table fully replaces the built-in snapshot when enabled. */
export function effectiveThinkingLevels(
  model: Pick<
    ProviderModel,
    | "reasoning"
    | "thinkingLevels"
    | "thinkingLevelMap"
    | "thinkingLevelsCustomized"
    | "customThinkingLevelMap"
  >,
): ModelThinkingLevel[] {
  return effectiveThinkingFacts(model).thinkingLevels;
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
  const customMap = model.customThinkingLevelMap ?? null;
  if (model.thinkingLevelsCustomized && customMap !== null) {
    const selected = customTableLevels(customMap);
    if (selected.length === 0) {
      return { reasoning: false, thinkingLevels: [], thinkingLevelMap: null };
    }
    const thinkingLevelMap = completeThinkingLevelMap(selected, customMap);
    return {
      reasoning: true,
      thinkingLevels: piSupportedLevels(true, thinkingLevelMap),
      thinkingLevelMap,
    };
  }
  if (!model.reasoning) {
    return { reasoning: false, thinkingLevels: [], thinkingLevelMap: null };
  }
  const savedMap = model.thinkingLevelMap ?? null;
  const supported = piSupportedLevels(true, savedMap);
  const thinkingLevels = normalizeThinkingLevels(model.thinkingLevels).filter((level) =>
    supported.includes(level),
  );
  if (thinkingLevels.length === 0) {
    return { reasoning: true, thinkingLevels: [], thinkingLevelMap: null };
  }
  return {
    reasoning: true,
    thinkingLevels,
    thinkingLevelMap: completeThinkingLevelMap(thinkingLevels, savedMap),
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

/** A complete, typed Google model for catalog-free ID checks. */
export function googleThinkingScratchModel(id: string): Model<"google-generative-ai"> {
  return {
    id,
    name: id,
    api: "google-generative-ai",
    provider: "langnext",
    baseUrl: "",
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 0,
    maxTokens: 0,
    reasoning: true,
  };
}

/** Pi owns Google level-vs-budget detection; pass the real effective model. */
export function usesGoogleThinkingLevel(model: Model<Api>): boolean {
  if (model.api !== "google-generative-ai") return false;
  return piUsesGoogleThinkingLevel(model as Model<"google-generative-ai">);
}

export function isBudgetBasedThinkingModel(model: Model<Api>): boolean {
  if (model.api === "anthropic-messages") {
    return (
      (model.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking !==
      true
    );
  }
  if (model.api === "google-generative-ai") {
    return !usesGoogleThinkingLevel(model);
  }
  return false;
}

export type ThinkingBudgetsOverride = Partial<
  Record<"minimal" | "low" | "medium" | "high", number>
>;

/** Extracts numeric token budget overrides for budget-based Anthropic and Gemini 2.5 models. */
export function resolveThinkingBudgetOverride(
  model: Model<Api>,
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

/**
 * Resolved facts about one effective model. `pi-model` fills this once; this module only
 * normalizes mappings and validates input, so it never imports the registry or a catalog.
 */
export interface ThinkingLevelRuleContext {
  api: Api;
  modelId: string;
  /** Merged Pi compat of the effective model, including verified channel additions. */
  compat?: Record<string, unknown> | null;
  /** Verified official-root wire values from the channel definition. */
  officialValues?: OfficialThinkingValues | null;
  /** Positive values the known official catalog model can express. */
  targetValues?: readonly string[] | null;
  /** Pi levels the known official catalog model supports. */
  supportedLevels?: readonly ModelThinkingLevel[] | null;
  /** The known target model cannot close reasoning at all. */
  offUnsupported?: boolean;
  /** Google models that use thinking levels instead of token budgets. */
  googleUsesLevels?: boolean;
}

export type ThinkingValueRule =
  | { kind: "enum"; values: readonly string[]; caseInsensitive?: boolean; allowNative: boolean }
  | { kind: "open-string"; allowNative: boolean }
  | { kind: "budget"; min: number; zeroForOff?: boolean; allowNative: boolean }
  | { kind: "fixed-toggle"; acceptedValues: readonly string[]; allowNative: boolean }
  | { kind: "unsupported" };

const OPENAI_EFFORT_VALUES = THINKING_LEVELS;
const ANTHROPIC_ADAPTIVE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const GOOGLE_LEVEL_VALUES = ["minimal", "low", "medium", "high", "xhigh"] as const;

/**
 * Maps the effective model's declared Pi compatibility to accepted wire values. Langnext no
 * longer guesses vendors from URLs: `thinkingFormat` and `supportsReasoningEffort` come from Pi.
 */
function resolveOpenAICompatibleRule(
  level: ModelThinkingLevel,
  compat: Record<string, unknown> | undefined,
  officialValues: OfficialThinkingValues | null,
): ThinkingValueRule {
  // The official Chat root accepts only verified positive efforts and confirmed close values.
  if (officialValues) {
    if (level === "off") {
      return officialValues.off
        ? { kind: "enum", values: [officialValues.off], allowNative: true }
        : { kind: "unsupported" };
    }
    if (officialValues.positiveValues.length === 0) {
      return { kind: "unsupported" };
    }
    return { kind: "enum", values: officialValues.positiveValues, allowNative: true };
  }
  const supportsReasoningEffort =
    typeof compat?.supportsReasoningEffort === "boolean" ? compat.supportsReasoningEffort : true;
  const rawFormat = typeof compat?.thinkingFormat === "string" ? compat.thinkingFormat : "openai";
  const thinkingFormat = rawFormat === "ant-ling" ? "deepseek" : rawFormat;

  if (thinkingFormat === "deepseek") {
    if (level === "off") {
      return { kind: "fixed-toggle", acceptedValues: ["disabled"], allowNative: true };
    }
    return supportsReasoningEffort
      ? { kind: "enum", values: OPENAI_EFFORT_VALUES, allowNative: true }
      : { kind: "fixed-toggle", acceptedValues: ["enabled"], allowNative: true };
  }
  if (thinkingFormat === "zai") {
    if (level === "off") {
      return { kind: "fixed-toggle", acceptedValues: ["disabled"], allowNative: true };
    }
    return supportsReasoningEffort
      ? { kind: "open-string", allowNative: true }
      : { kind: "fixed-toggle", acceptedValues: ["enabled"], allowNative: true };
  }
  if (
    thinkingFormat === "together" ||
    thinkingFormat === "qwen" ||
    thinkingFormat === "qwen-chat-template" ||
    thinkingFormat === "chat-template"
  ) {
    if (level === "off") {
      return {
        kind: "fixed-toggle",
        acceptedValues: ["false", "disabled", "off"],
        allowNative: true,
      };
    }
    return supportsReasoningEffort && thinkingFormat === "qwen"
      ? { kind: "open-string", allowNative: true }
      : {
          kind: "fixed-toggle",
          acceptedValues: ["true", "enabled", "on"],
          allowNative: true,
        };
  }
  if (
    thinkingFormat === "openrouter" ||
    thinkingFormat === "string-thinking" ||
    thinkingFormat === "baseten"
  ) {
    return { kind: "open-string", allowNative: true };
  }
  return supportsReasoningEffort
    ? { kind: "open-string", allowNative: true }
    : { kind: "unsupported" };
}

function includesEnumValue(
  values: readonly string[],
  target: string,
  caseInsensitive = false,
): boolean {
  if (!caseInsensitive) return values.includes(target);
  const normalized = target.toLowerCase();
  return values.some((value) => value.toLowerCase() === normalized);
}

/** What wire value omitting a mapping sends for a positive enum level. */
function nativeEnumTarget(context: ThinkingLevelRuleContext, level: ModelThinkingLevel): string {
  if (
    context.api === "anthropic-messages" &&
    context.compat?.forceAdaptiveThinking === true &&
    level === "minimal"
  ) {
    return "low";
  }
  return level;
}

/**
 * Resolves what values a protocol and resolved model can express for a standard level,
 * matching the installed `@earendil-works/pi-ai` 1.10.0 adapters and Gemini Interactions v1 schema.
 */
export function resolveThinkingValueRule(
  context: ThinkingLevelRuleContext,
  level: ModelThinkingLevel,
): ThinkingValueRule {
  const rule = protocolThinkingRule(context, level);
  if (level === "off") {
    // The resolved catalog knows models that cannot disable reasoning at all.
    return context.offUnsupported ? { kind: "unsupported" } : rule;
  }
  if (rule.kind !== "enum") return rule;
  // DeepSeek accepts compatibility aliases beyond the catalog's mapped targets.
  const aliasesAllowed =
    (context.compat as { thinkingFormat?: unknown } | undefined)?.thinkingFormat === "deepseek";
  const targets = aliasesAllowed ? null : context.targetValues;
  const values = targets
    ? rule.values.filter((value) => includesEnumValue(targets, value, rule.caseInsensitive))
    : rule.values;
  if (values.length === 0) {
    return { kind: "unsupported" };
  }
  const supported = !aliasesAllowed ? context.supportedLevels : null;
  const nativeTarget = nativeEnumTarget(context, level);
  const nativeMatchesValues = includesEnumValue(values, nativeTarget, rule.caseInsensitive);
  return {
    ...rule,
    values,
    allowNative:
      rule.allowNative && nativeMatchesValues && (supported ? supported.includes(level) : true),
  };
}

function protocolThinkingRule(
  context: ThinkingLevelRuleContext,
  level: ModelThinkingLevel,
): ThinkingValueRule {
  const compat = context.compat ?? undefined;
  if (context.api === "openai-responses") {
    return level === "off"
      ? { kind: "enum", values: ["none"], allowNative: true }
      : { kind: "enum", values: OPENAI_EFFORT_VALUES, allowNative: true };
  }
  if (context.api === "openai-completions") {
    return resolveOpenAICompatibleRule(level, compat, context.officialValues ?? null);
  }
  if (context.api === "anthropic-messages") {
    if (level === "off") {
      return { kind: "fixed-toggle", acceptedValues: ["disabled"], allowNative: true };
    }
    if (compat?.forceAdaptiveThinking === true) {
      return { kind: "enum", values: ANTHROPIC_ADAPTIVE_EFFORTS, allowNative: true };
    }
    return { kind: "budget", min: 1024, allowNative: true };
  }
  if (context.api === "google-generative-ai") {
    if (context.googleUsesLevels === true) {
      return level === "off"
        ? { kind: "unsupported" }
        : {
            kind: "enum",
            values: GOOGLE_LEVEL_VALUES,
            caseInsensitive: true,
            allowNative: level !== "max",
          };
    }
    return level === "off"
      ? { kind: "budget", min: 0, zeroForOff: true, allowNative: true }
      : { kind: "budget", min: 1, allowNative: true };
  }
  if (context.api === GEMINI_INTERACTIONS_API) {
    return level === "off"
      ? { kind: "unsupported" }
      : {
          kind: "enum",
          values: GOOGLE_LEVEL_VALUES,
          caseInsensitive: true,
          allowNative: level !== "max",
        };
  }
  return { kind: "unsupported" };
}

export function validateThinkingLevelEntry(
  context: ThinkingLevelRuleContext,
  input: {
    level: ModelThinkingLevel;
    value: string | null | undefined;
    native?: boolean;
  },
): string | null {
  const rule = resolveThinkingValueRule(context, input.level);
  if (rule.kind === "unsupported" || input.value === null) {
    return t("models.error.thinkingLevelUnsupported", {
      level: thinkingLevelLabel(input.level),
    });
  }
  const raw = (input.value ?? "").trim();
  if (raw === "") {
    // Extended levels cannot be expressed natively; only an explicit mapping is valid.
    if (requiresExplicitThinkingValue(input.level)) {
      return t("models.error.thinkingLevelValueRequired");
    }
    if (input.native === false || !rule.allowNative) {
      return t("models.error.thinkingLevelValueRequired");
    }
    return null;
  }
  if (!isThinkingLevelToken(raw)) {
    return t("models.error.thinkingLevelValueInvalid");
  }
  if (rule.kind === "open-string") {
    return null;
  }
  if (rule.kind === "enum") {
    if (!includesEnumValue(rule.values, raw, rule.caseInsensitive)) {
      return t("models.error.thinkingLevelValueNotAllowed", {
        allowed: rule.values.join(", "),
      });
    }
    return null;
  }
  if (rule.kind === "fixed-toggle") {
    if (!rule.acceptedValues.includes(raw.toLowerCase())) {
      return t("models.error.thinkingLevelFixedToggleInvalid", {
        allowed: rule.acceptedValues.join(", "),
      });
    }
    return null;
  }
  if (rule.zeroForOff) {
    return raw === "0" ? null : t("models.error.thinkingLevelBudgetOffInvalid");
  }
  if (!/^\d+$/.test(raw)) {
    return t("models.error.thinkingLevelBudgetInvalid", { min: rule.min });
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < rule.min) {
    return t("models.error.thinkingLevelBudgetInvalid", { min: rule.min });
  }
  return null;
}
