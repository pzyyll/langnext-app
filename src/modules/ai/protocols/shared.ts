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
  blockReason?: unknown;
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

/** Trims a resolved connection root and any trailing slashes it still carries. */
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

/** Type guard for non-array JSON objects. */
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

/** Builds the `data:` URL a provider accepts for one buffered image part. */
export function imageDataUrl(image: ImageInput): string {
  return `data:${image.mimeType};base64,${image.base64}`;
}

/** Assigns an explicit output-token cap on `target[field]` when provided. */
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

/** Rejects a native structured response when the provider marks it refused, blocked, or incomplete. */
export function requireValidNativeStatus(valid: boolean): void {
  if (!valid) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.unexpectedShape"));
  }
}

export interface ErrorBodyFields {
  code: string;
  param: string;
  type: string;
  message: string;
}

export interface InvalidRequestRules {
  allowReasoningUnsupported: boolean;
  allowStructuredOutputUnsupported: boolean;
  matchesReasoningUnsupported: (fields: ErrorBodyFields) => boolean;
  matchesStructuredOutputUnsupported: (fields: ErrorBodyFields) => boolean;
}

const UNSUPPORTED_DIAGNOSTIC_RE =
  /\b(?:not\s+supported|unsupported|does\s+not\s+support|unknown\s+parameter|unknown\s+name|unknown\s+field|cannot\s+find\s+field|unrecognized|extra\s+inputs\s+are\s+not\s+permitted|is\s+not\s+enabled)\b/i;

const INVALID_SCHEMA_DIAGNOSTIC_RE =
  /\binvalid\s+(?:json\s+)?schema\b|\bschema\b[^.]*\b(?:invalid|too\s+complex|too\s+deep|too\s+many|exceeds|must\s+have|missing|required|unsupported)\b|\bunsupported\s+(?:json\s+schema\s+)?keyword\b|\.schema\b/i;

/** Returns true when a provider message explicitly says a parameter or feature is unsupported. */
export function hasUnsupportedDiagnostic(message: string): boolean {
  return UNSUPPORTED_DIAGNOSTIC_RE.test(message);
}

function readErrorFields(body: unknown): ErrorBodyFields | null {
  if (!isPlainObject(body)) return null;
  const source = isPlainObject(body.error) ? body.error : body;
  const code = typeof source.code === "string" ? source.code.trim().toLowerCase() : "";
  const param = typeof source.param === "string" ? source.param.trim().toLowerCase() : "";
  const type = typeof source.type === "string" ? source.type.trim().toLowerCase() : "";
  const message = typeof source.message === "string" ? source.message.trim() : "";
  if (!code && !param && !type && !message) return null;
  return { code, param, type, message };
}

/**
 * Classifies explicit 400/422 rejections of reasoning or structured-output support without
 * exposing raw provider text in the returned error.
 */
export function classifyInvalidRequestError(
  status: number,
  body: unknown,
  rules: InvalidRequestRules,
): ProviderProtocolError | null {
  if (status !== 400 && status !== 422) return null;
  const fields = readErrorFields(body);
  if (!fields) return null;

  if (rules.allowReasoningUnsupported && rules.matchesReasoningUnsupported(fields)) {
    return new ProviderProtocolError(
      "invalid_request",
      t("protocol.error.reasoningUnsupported"),
      status,
      "reasoning_unsupported",
    );
  }

  if (
    rules.allowStructuredOutputUnsupported &&
    !INVALID_SCHEMA_DIAGNOSTIC_RE.test(fields.message) &&
    rules.matchesStructuredOutputUnsupported(fields)
  ) {
    return new ProviderProtocolError(
      "invalid_request",
      t("protocol.error.structuredOutputUnsupported"),
      status,
      "structured_output_unsupported",
    );
  }

  return null;
}
