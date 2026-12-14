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
import type { ProviderTypeId } from "../contracts/channel";
import type { ProviderModel } from "../contracts/model";
import type { ProviderDefinition } from "../contracts/provider";
import { GEMINI_INTERACTIONS_API } from "../apis/gemini-interactions/shared";
import { officialTargetApiCompat, resolveOfficialPiModelForRules } from "./pi-providers";
import { aiRegistry, type AiRegistry } from "./registry";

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

/** Asks Pi which levels a reasoning toggle and map can express, in Pi's order. */
function piSupportedLevels(
  reasoning: boolean,
  thinkingLevelMap: ThinkingLevelMap | null,
): ModelThinkingLevel[] {
  if (!reasoning) return [];
  const candidate = {
    reasoning,
    thinkingLevelMap: thinkingLevelMap ?? undefined,
  } as unknown as Model<Api>;
  return getSupportedThinkingLevels(candidate);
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

/** Custom rows that can express a mapping; `xhigh`/`max` need an explicit value. */
function customTableLevels(map: ThinkingLevelMap): ModelThinkingLevel[] {
  return MODEL_THINKING_LEVELS.filter((level) => {
    const value = map[level];
    if (typeof value !== "string") return false;
    if (level === "xhigh" || level === "max") return value.trim().length > 0;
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

export type ThinkingBudgetsOverride = Partial<
  Record<"minimal" | "low" | "medium" | "high", number>
>;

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

export interface ThinkingLevelRuleContext {
  api: Api;
  providerTypeId?: ProviderTypeId;
  baseUrl?: string | null;
  modelId: string;
  compat?: Record<string, unknown> | null;
  registry?: Pick<AiRegistry, "getProvider">;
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

function resolveEffectiveBaseUrl(context: ThinkingLevelRuleContext): string {
  const raw = context.baseUrl?.trim();
  if (raw) return raw;
  if (!context.providerTypeId) return "";
  try {
    return (
      (context.registry ?? aiRegistry).getProvider(context.providerTypeId).defaultBaseUrl ?? ""
    );
  } catch {
    return "";
  }
}

function ruleProvider(context: ThinkingLevelRuleContext): ProviderDefinition | undefined {
  if (!context.providerTypeId) return undefined;
  try {
    return (context.registry ?? aiRegistry).getProvider(context.providerTypeId);
  } catch {
    return undefined;
  }
}

/** The official catalog constrains wire values, not the user's choice of local level names. */
function officialRuleModel(
  context: ThinkingLevelRuleContext,
  baseUrl: string,
  provider: ProviderDefinition | undefined,
) {
  if (!provider || !baseUrl) return undefined;
  return resolveOfficialPiModelForRules({
    provider,
    api: context.api,
    baseUrl,
    modelId: context.modelId.trim(),
  });
}

/** Caller-resolved compat wins; otherwise merge the official catalog and verified additions. */
function ruleCompat(
  context: ThinkingLevelRuleContext,
  provider: ProviderDefinition | undefined,
  baseUrl: string,
  model: Model<Api> | undefined,
): Record<string, unknown> | undefined {
  const base = model?.compat as Record<string, unknown> | undefined;
  const addition = officialTargetApiCompat({
    provider,
    api: context.api,
    baseUrl,
    modelId: context.modelId,
    compat: base ?? null,
  });
  return context.compat ?? (addition ? { ...base, ...addition } : base);
}

function resolveOpenAICompatibleRule(
  context: ThinkingLevelRuleContext,
  level: ModelThinkingLevel,
  effectiveBaseUrl: string,
  compat: Record<string, unknown> | undefined,
): ThinkingValueRule {
  const provider = context.providerTypeId ?? "";
  const url = effectiveBaseUrl.toLowerCase();
  const isZai =
    provider === "zai" ||
    provider === "zai-coding-cn" ||
    url.includes("api.z.ai") ||
    url.includes("open.bigmodel.cn");
  const isTogether =
    provider === "together" || url.includes("api.together.ai") || url.includes("api.together.xyz");
  const isMoonshot =
    provider === "moonshotai" || provider === "moonshotai-cn" || url.includes("api.moonshot.");
  const isOpenRouter = provider === "openrouter" || url.includes("openrouter.ai");
  const isCloudflareAiGateway = url.includes("gateway.ai.cloudflare.com");
  const isNvidia = provider === "nvidia" || url.includes("integrate.api.nvidia.com");
  const isAntLing = provider === "ant-ling" || url.includes("api.ant-ling.com");
  const isDeepSeek = provider === "deepseek" || url.includes("deepseek.com");
  const isGrok = provider === "xai" || url.includes("api.x.ai");
  const isOpenAI = provider === "openai" && url.includes("api.openai.com");

  const supportsReasoningEffort =
    typeof compat?.supportsReasoningEffort === "boolean"
      ? compat.supportsReasoningEffort
      : !isGrok &&
        !isZai &&
        !isMoonshot &&
        !isTogether &&
        !isCloudflareAiGateway &&
        !isNvidia &&
        !isAntLing;

  const detectedFormat =
    isDeepSeek || isAntLing
      ? "deepseek"
      : isZai
        ? "zai"
        : isTogether
          ? "together"
          : isOpenRouter
            ? "openrouter"
            : "openai";
  const rawFormat =
    typeof compat?.thinkingFormat === "string" ? compat.thinkingFormat : detectedFormat;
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
    thinkingFormat === "qwen-chat-template"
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
  if (thinkingFormat === "openrouter" || thinkingFormat === "string-thinking") {
    return { kind: "open-string", allowNative: true };
  }
  if (!supportsReasoningEffort) {
    return { kind: "unsupported" };
  }
  if (isOpenAI) {
    return level === "off"
      ? { kind: "enum", values: ["none"], allowNative: true }
      : { kind: "enum", values: OPENAI_EFFORT_VALUES, allowNative: true };
  }
  return { kind: "open-string", allowNative: true };
}

/**
 * Resolves what values a protocol and model can express for a standard level,
 * matching the installed `@earendil-works/pi-ai` 1.10.0 adapters and Gemini Interactions v1 schema.
 */
export function resolveThinkingValueRule(
  context: ThinkingLevelRuleContext,
  level: ModelThinkingLevel,
): ThinkingValueRule {
  const effectiveBaseUrl = resolveEffectiveBaseUrl(context);
  const provider = ruleProvider(context);
  const model = officialRuleModel(context, effectiveBaseUrl, provider);
  const compat = ruleCompat(context, provider, effectiveBaseUrl, model);
  const rule = protocolThinkingRule(context, level, effectiveBaseUrl, compat);
  if (!model || !model.reasoning) return rule;
  if (level === "off") {
    // Gemini 2.5 Pro requires a positive budget, unlike the Flash models.
    if (model.thinkingLevelMap?.off === null || model.id === "gemini-2.5-pro") {
      return { kind: "unsupported" };
    }
    return rule;
  }
  // DeepSeek accepts compatibility aliases beyond Pi's selectable levels.
  if (rule.kind !== "enum" || !model.thinkingLevelMap || model.provider === "deepseek") {
    return rule;
  }
  const supported = getSupportedThinkingLevels(model);
  const targets = new Set(supported.map((key) => model.thinkingLevelMap?.[key] ?? key));
  return {
    ...rule,
    values: rule.values.filter((value) => targets.has(value)),
    allowNative: rule.allowNative && supported.includes(level),
  };
}

function protocolThinkingRule(
  context: ThinkingLevelRuleContext,
  level: ModelThinkingLevel,
  effectiveBaseUrl: string,
  compat: Record<string, unknown> | undefined,
): ThinkingValueRule {
  if (context.api === "openai-responses") {
    return level === "off"
      ? { kind: "enum", values: ["none"], allowNative: true }
      : { kind: "enum", values: OPENAI_EFFORT_VALUES, allowNative: true };
  }
  if (context.api === "openai-completions") {
    return resolveOpenAICompatibleRule(context, level, effectiveBaseUrl, compat);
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
    if (usesGoogleThinkingLevel(context.modelId)) {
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

export function selectableThinkingLevels(
  model: ProviderModel,
  context: ThinkingLevelRuleContext,
): ModelThinkingLevel[] {
  const facts = effectiveThinkingFacts(model);
  return facts.thinkingLevels.filter(
    (level) =>
      validateThinkingLevelEntry(context, { level, value: facts.thinkingLevelMap?.[level] }) ===
      null,
  );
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
    const candidate = rule.caseInsensitive ? raw.toLowerCase() : raw;
    if (!rule.values.includes(candidate)) {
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
