import { t } from "nsh/i18n";
import { describeDebugValue } from "../../../../services/http-log";
import { createLogger } from "../../../../services/log";
import { ProviderProtocolError } from "../../contracts/errors";

/** Custom API identifier for Gemini Interactions (API Key + `/v1/interactions`). */
export const GEMINI_INTERACTIONS_API = "gemini-interactions" as const;

const interactionsLog = createLogger("ai/gemini-interactions");

export interface RejectionDetails {
  protocol: string;
  model?: string;
  reason: string;
  stopReason?: unknown;
  finishReason?: unknown;
  status?: unknown;
  partTypes?: readonly string[];
}

/** Logs post-200 rejection metadata at `warn` and the masked payload at `debug`. */
export function logInteractionsRejection(details: RejectionDetails, payload?: unknown): void {
  interactionsLog.warn("Provider response rejected after HTTP 200", details);
  if (payload !== undefined) {
    interactionsLog.debug("Rejected provider response payload", {
      protocol: details.protocol,
      ...(details.model ? { model: details.model } : {}),
      reason: details.reason,
      body: describeDebugValue(payload),
    });
  }
}

/** Strips trailing `/v1` or `/v1beta` so `/v1/interactions` is appended once. */
export function interactionsRoot(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1beta$/, "")
    .replace(/\/v1$/, "");
}

/** Trims a model ID and removes any leading `models/` resource prefix. */
export function normalizeGeminiModelId(rawModelId: string): string {
  const trimmed = rawModelId.trim().replace(/^models\//, "");
  if (!trimmed) {
    throw new ProviderProtocolError("invalid_request", t("models.error.modelIdRequired"));
  }
  return trimmed;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Joins extracted text parts and rejects missing or whitespace-only output. */
export function requireGeneratedText(parts: readonly string[]): string {
  const combined = parts.join("");
  if (combined.trim().length === 0) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  return combined;
}

export function assignOptionalMaxTokens(
  target: Record<string, unknown>,
  field: string,
  value: number | null | undefined,
): void {
  if (value !== null && value !== undefined) {
    target[field] = value;
  }
}

/**
 * Rejects an answer the provider stopped early, so a caller never imports partial text as a
 * complete transcription.
 */
export function requireCompleteOutput(truncated: boolean): void {
  if (truncated) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.outputTruncated"));
  }
}
