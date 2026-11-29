import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../../contracts/errors";
import type { RemoteModelRecord } from "../../contracts/model";
import type {
  BufferedTextGenerationRequest,
  ImageTextGenerationRequest,
  ProtocolConnection,
  ProtocolContext,
  ProtocolDefinition,
  RequestOperation,
  ResolvedRequestTarget,
  StreamContext,
  TextGenerationRequest,
} from "../../contracts/protocol";
import { decodeOpenAICatalogPage } from "../openai-common";
import {
  classifyInvalidRequestError,
  hasUnsupportedDiagnostic,
  isPlainObject,
  logProtocolRejection,
  normalizeCredential,
  normalizeRequestRoot,
  parseEventPayload,
  requireCompleteOutput,
  requireGeneratedText,
  requireModelId,
  requireValidNativeStatus,
} from "../shared";

/** Anthropic API version sent with gateway and compatible Messages requests. */
export const ANTHROPIC_API_VERSION = "2023-06-01";
/** Current Anthropic API version sent to the official first-party root. */
export const ANTHROPIC_OFFICIAL_API_VERSION = "2026-10-21";
const ANTHROPIC_OFFICIAL_ORIGIN = "https://api.anthropic.com";
/** Catalog pages fetched at most, so a broken cursor cannot loop forever. */
export const ANTHROPIC_MAX_CATALOG_PAGES = 10;
/** Fallback `max_tokens` sent when neither the channel model nor the request sets a limit. */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 64_000;

function resolvedAnthropicMaxTokens(maxOutputTokens: number | null | undefined): number {
  return maxOutputTokens !== null && maxOutputTokens !== undefined
    ? maxOutputTokens
    : ANTHROPIC_DEFAULT_MAX_TOKENS;
}

/** Strips one trailing `/v1` so the standard version segment is added once. */
function anthropicRoot(baseUrl: string): string {
  return normalizeRequestRoot(baseUrl).replace(/\/v1$/, "");
}

function isOfficialAnthropicRoot(baseUrl: string): boolean {
  try {
    const parsed = new URL(anthropicRoot(baseUrl));
    return parsed.origin === ANTHROPIC_OFFICIAL_ORIGIN && parsed.pathname === "/";
  } catch {
    return false;
  }
}

/** Collects `text` blocks, ignoring `thinking` and tool blocks. */
function anthropicTextParts(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.content)) return [];
  const parts: string[] = [];
  for (const block of payload.content) {
    if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts;
}

function classifyAnthropicError(
  status: number,
  body: unknown,
  request: BufferedTextGenerationRequest,
): ProviderProtocolError | null {
  return classifyInvalidRequestError(status, body, {
    allowReasoningUnsupported: Boolean(request.disableReasoning),
    allowStructuredOutputUnsupported: Boolean(request.structuredOutput),
    matchesReasoningUnsupported: ({ message }) =>
      /\bthinking\b/i.test(message) &&
      (hasUnsupportedDiagnostic(message) || /\bcannot\s+be\s+disabled\b/i.test(message)),
    matchesStructuredOutputUnsupported: ({ message }) =>
      /\b(?:output_config(?:\.format)?|structured\s+outputs?)\b/i.test(message) &&
      hasUnsupportedDiagnostic(message),
  });
}

function anthropicBlockTypes(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.content)) return [];
  return payload.content.map((block) =>
    isPlainObject(block) && typeof block.type === "string" ? block.type : "unknown",
  );
}

function extractAnthropicText(
  payload: Record<string, unknown>,
  model: string,
  options: { rejectMaxTokens: boolean; strictNativeStatus: boolean },
): string {
  const partTypes = anthropicBlockTypes(payload);
  const meta = {
    protocol: "anthropic",
    model,
    stopReason: payload.stop_reason,
    partTypes,
  };
  if (options.rejectMaxTokens && payload.stop_reason === "max_tokens") {
    logProtocolRejection({ ...meta, reason: "output_truncated" }, payload);
    requireCompleteOutput(true);
  }
  if (options.strictNativeStatus && payload.stop_reason !== "end_turn") {
    logProtocolRejection({ ...meta, reason: "unexpected_stop_reason" }, payload);
    requireValidNativeStatus(false);
  }
  const parts = anthropicTextParts(payload);
  if (parts.join("").trim().length === 0) {
    logProtocolRejection({ ...meta, reason: "missing_generated_text" }, payload);
  }
  return requireGeneratedText(parts);
}

/** Builds the Messages request body; `stream` selects the delivery mode. */
function anthropicBody(
  request: BufferedTextGenerationRequest,
  stream: boolean,
  officialRoot: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: requireModelId({ kind: "model", modelId: request.modelId }),
    messages: [{ role: "user", content: request.user }],
    max_tokens: resolvedAnthropicMaxTokens(request.maxOutputTokens),
    stream,
  };
  if (request.system.trim().length > 0) {
    body.system = request.system;
  }
  if (!officialRoot && request.temperature !== null && request.temperature !== undefined) {
    body.temperature = request.temperature;
  }
  if (request.disableReasoning) {
    // Extended thinking is opt-in, but disabled states keep the intent explicit.
    body.thinking = { type: "disabled" };
  }
  if (!stream && request.structuredOutput) {
    body.output_config = {
      format: {
        type: "json_schema",
        schema: request.structuredOutput.schema,
      },
    };
  }
  return body;
}

/** Builds the Messages body for one buffered image; the image block follows the instruction text. */
function anthropicImageBody(request: ImageTextGenerationRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: requireModelId({ kind: "model", modelId: request.modelId }),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: request.user },
          {
            type: "image",
            source: {
              type: "base64",
              media_type: request.image.mimeType,
              data: request.image.base64,
            },
          },
        ],
      },
    ],
    max_tokens: resolvedAnthropicMaxTokens(request.maxOutputTokens),
    stream: false,
  };
  if (request.system.trim().length > 0) {
    body.system = request.system;
  }
  return body;
}

function anthropicHeaders(connection: ProtocolConnection): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "anthropic-version": isOfficialAnthropicRoot(connection.baseUrl)
      ? ANTHROPIC_OFFICIAL_API_VERSION
      : ANTHROPIC_API_VERSION,
  };
  const token = normalizeCredential(connection.credential);
  if (token) {
    headers["x-api-key"] = token;
  }
  return headers;
}

function catalogTarget(
  connection: ProtocolConnection,
  queryExtras?: Record<string, string>,
): ResolvedRequestTarget {
  const query = new URLSearchParams(queryExtras ?? {});
  const path = `${anthropicRoot(connection.baseUrl)}/v1/models`;
  const qs = query.toString();
  return {
    method: "GET",
    url: qs.length > 0 ? `${path}?${qs}` : path,
    headers: anthropicHeaders(connection),
  };
}

function cursorFrom(payload: Record<string, unknown>): {
  hasMore: boolean;
  lastId: string | null;
} {
  const hasMore = payload.has_more === true;
  const lastId = typeof payload.last_id === "string" ? payload.last_id.trim() : "";
  return { hasMore, lastId: lastId || null };
}

/**
 * Anthropic Messages wire API. Its model list uses the OpenAI-style
 * `{ data: [...] }` envelope, but pagination and authentication stay here.
 */
export const anthropicProtocol: ProtocolDefinition = {
  id: "anthropic",
  labelKey: "ai.protocol.anthropic",

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      return catalogTarget(connection, operation.queryExtras);
    }
    requireModelId(operation);
    return {
      method: "POST",
      url: `${anthropicRoot(connection.baseUrl)}/v1/messages`,
      headers: {
        ...anthropicHeaders(connection),
        "Content-Type": "application/json",
      },
    };
  },

  async listModels(connection: ProtocolConnection, context: ProtocolContext) {
    const unique = new Map<string, RemoteModelRecord>();
    let afterId: string | null = null;
    for (let page = 0; page < ANTHROPIC_MAX_CATALOG_PAGES; page++) {
      const target = catalogTarget(connection, afterId ? { after_id: afterId } : undefined);
      const payload = await context.http.getJson(target, {
        signal: context.signal,
        timeoutMs: context.timeoutMs,
      });
      for (const record of decodeOpenAICatalogPage(payload)) {
        if (!unique.has(record.modelKey)) {
          unique.set(record.modelKey, record);
        }
      }
      const { hasMore, lastId } = cursorFrom(payload);
      if (!hasMore || !lastId || lastId === afterId) break;
      afterId = lastId;
    }
    return Array.from(unique.values());
  },

  async generateText(
    connection: ProtocolConnection,
    request: BufferedTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = anthropicProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(
      target,
      anthropicBody(request, false, isOfficialAnthropicRoot(connection.baseUrl)),
      {
        signal: context.signal,
        timeoutMs: context.timeoutMs,
        redirect: "error",
        classifyErrorResponse: (status, body) => classifyAnthropicError(status, body, request),
      },
    );
    return extractAnthropicText(payload, request.modelId, {
      rejectMaxTokens: true,
      strictNativeStatus: Boolean(request.structuredOutput),
    });
  },

  async generateTextFromImage(
    connection: ProtocolConnection,
    request: ImageTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = anthropicProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, anthropicImageBody(request), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
    });
    return extractAnthropicText(payload, request.modelId, {
      rejectMaxTokens: true,
      strictNativeStatus: false,
    });
  },

  async streamText(
    connection: ProtocolConnection,
    request: TextGenerationRequest,
    context: StreamContext,
  ): Promise<string> {
    const target = anthropicProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
      stream: true,
    });
    let text = "";
    await context.http.postEventStream(
      target,
      anthropicBody(request, true, isOfficialAnthropicRoot(connection.baseUrl)),
      {
        signal: context.signal,
        timeoutMs: context.timeoutMs,
        redirect: "error",
        onEvent: (data) => {
          const payload = parseEventPayload(data);
          if (!payload) return;
          let part = "";
          if (payload.type === "error") {
            throw new ProviderProtocolError(
              "invalid_response",
              t("protocol.error.streamInterrupted"),
            );
          }
          if (payload.type === "content_block_delta" && isPlainObject(payload.delta)) {
            const delta = payload.delta;
            if (delta.type === "text_delta" && typeof delta.text === "string") {
              part = delta.text;
            }
          } else if (Array.isArray(payload.content)) {
            // A gateway that ignored the stream flag sends the complete message at once.
            part = anthropicTextParts(payload).join("");
          }
          if (part.length === 0) return;
          text += part;
          context.onText(text);
        },
      },
    );
    return requireGeneratedText([text]);
  },
};
