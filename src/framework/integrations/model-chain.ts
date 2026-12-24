import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { t, type TranslationKey } from "nsh/i18n";
import { ProviderProtocolError } from "../../modules/ai/contracts/errors";
import {
  isModelThinkingLevel,
  resolveRequestThinkingLevel,
} from "../../modules/ai/runtime/thinking-levels";
import { runChain, type ChainStepOutcome } from "./chain";
import type {
  ChannelDescribeHost,
  ChannelPortability,
  ConfigSchema,
  HostServices,
  ModelPurpose,
  ModelThinkingLevelStatus,
  ResolvedModelRoute,
  ValidationResult,
} from "./contracts";

/** Ordered saved-model ids and sparse per-model thinking levels: index 0 is primary, rest are fallbacks. */
export interface AiModelChainConfig {
  modelIds: string[];
  thinkingLevelsByModelId?: Record<string, ModelThinkingLevel>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export type StrictAiModelChainResult =
  | { ok: true; value: AiModelChainConfig }
  | { ok: false; code: "malformed" };

/**
 * Strict chain validation for configuration capture. Unlike the forgiving local parser,
 * duplicate model ids, blank ids and orphan thinking-level entries fail the whole chain.
 */
export function parseStrictAiModelChain(raw: unknown): StrictAiModelChainResult {
  if (!isPlainObject(raw)) return { ok: false, code: "malformed" };
  const rawModelIds = raw.modelIds;
  if (!Array.isArray(rawModelIds) || rawModelIds.length === 0) {
    return { ok: false, code: "malformed" };
  }
  const modelIds: string[] = [];
  const seen = new Set<string>();
  for (const id of rawModelIds) {
    if (typeof id !== "string" || id.trim().length === 0 || id.trim() !== id) {
      return { ok: false, code: "malformed" };
    }
    if (seen.has(id)) return { ok: false, code: "malformed" };
    seen.add(id);
    modelIds.push(id);
  }
  const rawThinking = raw.thinkingLevelsByModelId;
  if (rawThinking === undefined) return { ok: true, value: { modelIds } };
  if (!isPlainObject(rawThinking)) return { ok: false, code: "malformed" };
  const thinkingLevelsByModelId: Record<string, ModelThinkingLevel> = {};
  for (const modelId of Object.keys(rawThinking).sort(compareCodeUnits)) {
    if (!seen.has(modelId)) return { ok: false, code: "malformed" };
    const level = rawThinking[modelId];
    if (typeof level !== "string" || !isModelThinkingLevel(level)) {
      return { ok: false, code: "malformed" };
    }
    thinkingLevelsByModelId[modelId] = level;
  }
  return Object.keys(thinkingLevelsByModelId).length > 0
    ? { ok: true, value: { modelIds, thinkingLevelsByModelId } }
    : { ok: true, value: { modelIds } };
}

/** Strict backup/sync projection shared by every AI model-chain capability channel. */
export const aiModelChainPortability: ChannelPortability<AiModelChainConfig> = {
  kind: "portable",
  project: (_config, raw) => {
    const chain = parseStrictAiModelChain(raw);
    return chain.ok ? chain.value : null;
  },
};

/** Parses the ordered model list and optional thinking levels every AI capability channel stores. */
export const aiModelChainConfig: ConfigSchema<AiModelChainConfig> = {
  parse: (raw) => {
    if (!isPlainObject(raw)) return null;
    if (!Array.isArray(raw.modelIds)) return null;
    if (!raw.modelIds.every((id): id is string => typeof id === "string")) return null;
    const rawThinking = raw.thinkingLevelsByModelId;
    if (rawThinking === undefined) {
      return { modelIds: raw.modelIds };
    }
    if (!isPlainObject(rawThinking)) return null;
    const validIds = new Set(aiModelChainIds({ modelIds: raw.modelIds }));
    const thinkingLevelsByModelId: Record<string, ModelThinkingLevel> = {};
    for (const [modelId, level] of Object.entries(rawThinking)) {
      if (modelId.trim().length === 0) return null;
      if (typeof level !== "string" || !isModelThinkingLevel(level)) return null;
      if (validIds.has(modelId)) {
        thinkingLevelsByModelId[modelId] = level;
      }
    }
    return Object.keys(thinkingLevelsByModelId).length > 0
      ? { modelIds: raw.modelIds, thinkingLevelsByModelId }
      : { modelIds: raw.modelIds };
  },
  defaults: () => ({ modelIds: [] }),
};

export function aiModelChainIds(config: AiModelChainConfig): string[] {
  return config.modelIds.map((id) => id.trim()).filter((id) => id.length > 0);
}

/** Drops orphan, invalid, or known-stale thinking levels before persisting a draft. */
export function sanitizeAiModelChainForSave(
  config: AiModelChainConfig,
  resolveModelThinkingLevels?: (modelId: string) => ModelThinkingLevelStatus,
): AiModelChainConfig {
  if (!config.thinkingLevelsByModelId) return config;
  const cleaned: Record<string, ModelThinkingLevel> = {};
  for (const modelId of aiModelChainIds(config)) {
    const level = config.thinkingLevelsByModelId[modelId];
    if (level === undefined || !isModelThinkingLevel(level)) continue;
    if (resolveModelThinkingLevels) {
      const info = resolveModelThinkingLevels(modelId);
      if (info.known && !info.levels.includes(level)) continue;
    }
    cleaned[modelId] = level;
  }
  return Object.keys(cleaned).length > 0
    ? { modelIds: config.modelIds, thinkingLevelsByModelId: cleaned }
    : { modelIds: config.modelIds };
}

export type AiModelRoute = Extract<ResolvedModelRoute, { ok: true }>;

export type AiModelRunRoute = AiModelRoute & { thinkingLevel?: ModelThinkingLevel };

/** Resolves a saved model's configured thinking level against its runtime facts. */
export function resolveAiModelThinkingLevel(
  config: AiModelChainConfig,
  route: AiModelRoute,
): ModelThinkingLevel | undefined {
  const selected = config.thinkingLevelsByModelId?.[route.modelId];
  const facts = route.facts ?? route.connection.facts;
  return selected && facts ? resolveRequestThinkingLevel(selected, facts) : undefined;
}

export type AiModelFailure =
  | "auth"
  | "rate_limit"
  | "timeout"
  | "network"
  | "unsupported"
  | "invalid_response"
  | "unknown";

export type AiModelChainOutcome<T> =
  | { kind: "done"; value: T }
  | { kind: "cancelled" }
  | { kind: "unavailable"; reason: string | null }
  | { kind: "failed"; failure: AiModelFailure };

/** Transient failures another model may not repeat; mirrors the translation preset's retry policy. */
const RETRYABLE_FAILURES = new Set<AiModelFailure>(["rate_limit", "timeout", "network"]);

function classifyFailure(error: unknown): AiModelFailure | "cancelled" {
  if (!(error instanceof ProviderProtocolError)) return "unknown";
  switch (error.kind) {
    case "auth":
      return "auth";
    case "rate_limited":
      return "rate_limit";
    case "timeout":
      return "timeout";
    case "cancelled":
      return "cancelled";
    case "invalid_response":
      return "invalid_response";
    case "network":
    case "server":
      return "network";
    case "invalid_request":
      return "unsupported";
    default:
      return "unknown";
  }
}

function logFailure(
  host: HostServices,
  route: AiModelRoute,
  failure: AiModelFailure,
  error: unknown,
): void {
  const context = {
    provider: route.connection.providerTypeId,
    protocol: route.connection.api,
    model: route.modelKey,
    failure,
  };
  if (error instanceof ProviderProtocolError) {
    host.log.warn("AI model request failed", {
      ...context,
      kind: error.kind,
      ...(error.status !== undefined ? { status: error.status } : {}),
      detail: error.message,
    });
    return;
  }
  host.log.warn("AI model request failed with unexpected error", context, error);
}

/** Summary of the primary model, with the unconfigured copy a capability chooses. */
export function describeAiModelChain(
  config: AiModelChainConfig,
  resolveModelBinding: ChannelDescribeHost["resolveModelBinding"],
  purpose: ModelPurpose,
  notConfiguredKey: TranslationKey,
): string {
  const modelId = (config.modelIds[0] ?? "").trim();
  if (modelId.length === 0) return t(notConfiguredKey);
  const resolved = resolveModelBinding?.(modelId, purpose);
  if (resolved === undefined) return modelId;
  return resolved.ok ? resolved.label : (resolved.label ?? t("presets.model.unavailableLabel"));
}

/** A blank primary model blocks Save with the capability's existing message. */
export function validateAiModelChain(
  config: AiModelChainConfig,
  blankKey: TranslationKey,
): ValidationResult {
  return (config.modelIds[0] ?? "").trim().length > 0 ? { ok: true } : { ok: false, key: blankKey };
}

/** Save is available when every listed model resolves and none is blank. */
export function isAiModelChainSavable(
  config: AiModelChainConfig,
  resolveModelBinding: ChannelDescribeHost["resolveModelBinding"],
  purpose: ModelPurpose,
): boolean {
  const modelIds = config.modelIds.map((id) => id.trim());
  const primary = modelIds[0];
  if (primary === undefined || primary.length === 0) return false;
  return modelIds.every(
    (modelId) => modelId.length > 0 && resolveModelBinding?.(modelId, purpose)?.ok === true,
  );
}

/** Whether at least one listed model resolves now, with the first reason when none does. */
export async function probeAiModelChain(
  modelIds: readonly string[],
  host: HostServices,
  purpose: ModelPurpose,
): Promise<{ ready: true } | { ready: false; reason: string | null }> {
  let firstReason: string | null = null;
  for (const modelId of modelIds) {
    const resolved = await host.models.resolveSaved(modelId, purpose);
    if (resolved.ok) return { ready: true };
    firstReason ??= resolved.reason;
  }
  return { ready: false, reason: firstReason };
}

/**
 * Runs `run` over the saved models in order until one answers. A model that no
 * longer resolves is skipped; a cancelled or non-transient failure stops the chain.
 */
export async function runAiModelChain<T>(options: {
  config: AiModelChainConfig;
  host: HostServices;
  purpose: ModelPurpose;
  signal?: AbortSignal;
  run: (route: AiModelRunRoute) => Promise<T>;
}): Promise<AiModelChainOutcome<T>> {
  const { config, host, purpose, signal, run } = options;
  let firstUnavailable: string | null = null;

  const outcome = await runChain(
    aiModelChainIds(config),
    async (modelId): Promise<ChainStepOutcome<T, AiModelFailure>> => {
      const resolved = await host.models.resolveSaved(modelId, purpose);
      if (!resolved.ok) {
        host.log.warn("AI model unavailable", { modelId, reason: resolved.reason });
        firstUnavailable ??= resolved.reason;
        return { kind: "unavailable", reason: "unknown" };
      }
      if (signal?.aborted) return { kind: "cancelled" };
      try {
        const thinkingLevel = resolveAiModelThinkingLevel(config, resolved);
        return {
          kind: "done",
          value: await run({
            ...resolved,
            ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
          }),
        };
      } catch (error) {
        if (signal?.aborted) return { kind: "cancelled" };
        const failure = classifyFailure(error);
        if (failure === "cancelled") return { kind: "cancelled" };
        logFailure(host, resolved, failure, error);
        return { kind: "failed", failure };
      }
    },
    { continueOn: (failure) => RETRYABLE_FAILURES.has(failure) },
    signal,
  );

  switch (outcome.kind) {
    case "done":
      return { kind: "done", value: outcome.value };
    case "cancelled":
      return { kind: "cancelled" };
    case "unavailable":
      return { kind: "unavailable", reason: firstUnavailable };
    case "failed":
      return { kind: "failed", failure: outcome.failure };
  }
}
