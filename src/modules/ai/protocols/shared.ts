import { t } from "nsh/i18n";
import { describeDebugValue } from "../../../services/http-log";
import { createLogger } from "../../../services/log";
import { ProviderProtocolError } from "../contracts/errors";
import type { ImageInput, RequestOperation } from "../contracts/protocol";

const protocolLog = createLogger("ai/protocol");

export interface ProtocolRejectionDetails {
  protocol: string;
  model?: string;
  reason: string;
  stopReason?: unknown;
  finishReason?: unknown;
  status?: unknown;
  partTypes?: readonly string[];
}

/** Logs post-200 rejection metadata at `warn` and the masked payload at `debug`. */
export function logProtocolRejection(details: ProtocolRejectionDetails, payload?: unknown): void {
  protocolLog.warn("Provider response rejected after HTTP 200", details);
  if (payload !== undefined) {
    protocolLog.debug("Rejected provider response payload", {
      protocol: details.protocol,
      ...(details.model ? { model: details.model } : {}),
      reason: details.reason,
      body: describeDebugValue(payload),
    });
  }
}

export function normalizeRequestRoot(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/** Returns the trimmed model ID of a model operation, rejecting a blank one. */
export function requireModelId(operation: RequestOperation): string {
  const modelId = operation.kind === "model" ? operation.modelId.trim() : "";
  if (!modelId) {
    throw new ProviderProtocolError("invalid_request", t("models.error.modelIdRequired"));
  }
  return modelId;
}

/** Trims a transient credential, treating a blank value as absent. */
export function normalizeCredential(credential: string | null | undefined): string | null {
  const token = credential?.trim();
  return token ? token : null;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses one server-sent event payload. Returns null for `[DONE]` and for payloads that are
 * not JSON objects, so protocol keepalives do not become errors.
 */
export function parseEventPayload(data: string): Record<string, unknown> | null {
  if (data === "[DONE]") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  return isPlainObject(parsed) ? parsed : null;
}

/** Joins extracted text parts and rejects missing or whitespace-only output. */
export function requireGeneratedText(parts: readonly string[]): string {
  const combined = parts.join("");
  if (combined.trim().length === 0) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  return combined;
}

export function imageDataUrl(image: ImageInput): string {
  return `data:${image.mimeType};base64,${image.base64}`;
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
