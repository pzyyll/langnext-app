// ABOUTME: One ordered chain of saved AI models shared by capability channels and presets.
// ABOUTME: Resolves each model in turn, skips unavailable ones, and retries only transient failures.
import { t, type TranslationKey } from "nsh/i18n";
import { ProviderProtocolError } from "../../modules/ai/contracts/errors";
import { runChain, type ChainStepOutcome } from "./chain";
import type {
  ChannelDescribeHost,
  ConfigSchema,
  HostServices,
  ModelPurpose,
  ResolvedModelRoute,
  ValidationResult,
} from "./contracts";

/** Ordered saved-model ids: the first is the primary, the rest are fallbacks. */
export interface AiModelChainConfig {
  modelIds: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses the ordered model list every AI capability channel stores. */
export const aiModelChainConfig: ConfigSchema<AiModelChainConfig> = {
  parse: (raw) => {
    if (!isPlainObject(raw)) return null;
    if (!Array.isArray(raw.modelIds)) return null;
    if (!raw.modelIds.every((id): id is string => typeof id === "string")) return null;
    return { modelIds: raw.modelIds };
  },
  defaults: () => ({ modelIds: [] }),
};

/** Trimmed, non-empty saved model ids in chain order. */
export function aiModelChainIds(config: AiModelChainConfig): string[] {
  return config.modelIds.map((id) => id.trim()).filter((id) => id.length > 0);
}

export type AiModelRoute = Extract<ResolvedModelRoute, { ok: true }>;

/** A model request failure as the chain sees it. */
export type AiModelFailure =
  | "auth"
  | "rate_limit"
  | "timeout"
  | "network"
  | "unsupported"
  | "invalid_response"
  | "unknown";

/** What one model chain produced. */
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
    protocol: route.connection.protocolId,
    model: route.modelKey,
    failure,
  };
  if (error instanceof ProviderProtocolError) {
    host.log.warn("AI model request failed", {
      ...context,
      kind: error.kind,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.reason !== undefined ? { reason: error.reason } : {}),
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
  run: (route: AiModelRoute) => Promise<T>;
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
        return { kind: "done", value: await run(resolved) };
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
