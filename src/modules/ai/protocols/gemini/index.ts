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
import { normalizePositiveInt } from "../openai-common";
import {
  classifyInvalidRequestError,
  hasUnsupportedDiagnostic,
  isPlainObject,
  normalizeCredential,
  normalizeRequestRoot,
  parseEventPayload,
  requireCompleteOutput,
  requireGeneratedText,
  requireModelId,
  requireValidNativeStatus,
} from "../shared";

/** Catalog pages fetched at most, so a broken page token cannot loop forever. */
export const GEMINI_MAX_CATALOG_PAGES = 10;

/** Strips one trailing `/v1` or `/v1beta` so the version segment is added once. */
function geminiRoot(baseUrl: string): string {
  return normalizeRequestRoot(baseUrl)
    .replace(/\/v1beta$/, "")
    .replace(/\/v1$/, "");
}

function catalogTarget(
  connection: ProtocolConnection,
  pageToken: string | null,
): ResolvedRequestTarget {
  const query = new URLSearchParams();
  if (pageToken) query.set("pageToken", pageToken);
  const path = `${geminiRoot(connection.baseUrl)}/v1beta/models`;
  const token = normalizeCredential(connection.credential);
  if (token) query.set("key", token);
  const qs = query.toString();
  return {
    method: "GET",
    url: qs.length > 0 ? `${path}?${qs}` : path,
    headers: { Accept: "application/json" },
  };
}

function decodeGeminiPage(payload: Record<string, unknown>): {
  models: RemoteModelRecord[];
  nextPageToken: string | null;
} {
  if (!Array.isArray(payload.models)) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeminiModels"));
  }

  const models: RemoteModelRecord[] = [];
  for (const raw of payload.models) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const rawName = typeof item.name === "string" ? item.name.trim() : "";
    const modelKey = rawName.replace(/^models\//, "");
    if (!modelKey) continue;
    const displayName =
      typeof item.displayName === "string" && item.displayName.trim()
        ? item.displayName.trim()
        : null;
    models.push({
      modelKey,
      displayName,
      contextLimit: normalizePositiveInt(item.inputTokenLimit),
      maxTokens: normalizePositiveInt(item.outputTokenLimit),
      capabilities: null,
    });
  }

  const nextPageToken =
    typeof payload.nextPageToken === "string" && payload.nextPageToken.trim()
      ? payload.nextPageToken.trim()
      : null;

  return { models, nextPageToken };
}

/** Collects answer text parts from a Gemini candidate, excluding thought and tool parts. */
function geminiTextParts(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.candidates) || payload.candidates.length === 0) return [];
  const firstCandidate = payload.candidates[0];
  if (
    !isPlainObject(firstCandidate) ||
    !isPlainObject(firstCandidate.content) ||
    !Array.isArray(firstCandidate.content.parts)
  ) {
    return [];
  }
  const parts: string[] = [];
  for (const part of firstCandidate.content.parts) {
    if (
      isPlainObject(part) &&
      part.thought !== true &&
      !("functionCall" in part) &&
      !("functionResponse" in part) &&
      !("executableCode" in part) &&
      !("codeExecutionResult" in part) &&
      typeof part.text === "string"
    ) {
      parts.push(part.text);
    }
  }
  return parts;
}

function classifyGeminiError(
  status: number,
  body: unknown,
  request: BufferedTextGenerationRequest,
): ProviderProtocolError | null {
  return classifyInvalidRequestError(status, body, {
    allowReasoningUnsupported: Boolean(request.disableReasoning),
    allowStructuredOutputUnsupported: Boolean(request.structuredOutput),
    matchesReasoningUnsupported: ({ message }) =>
      /\b(?:thinking_?budget|thinking_?config|thinking_?level|thinking)\b/i.test(message) &&
      (hasUnsupportedDiagnostic(message) ||
        /\bonly\s+works\s+in\s+thinking\s+mode\b/i.test(message) ||
        /\bbudget\s+0\s+is\s+invalid\b/i.test(message)),
    matchesStructuredOutputUnsupported: ({ message }) =>
      /\b(?:response_?format|response_?mime_?type|structured\s+outputs?|controlled\s+generation|json\s+mode|application\/json)\b/i.test(
        message,
      ) && hasUnsupportedDiagnostic(message),
  });
}

function requireNativeGeminiCompletion(payload: Record<string, unknown>): void {
  if (
    isPlainObject(payload.promptFeedback) &&
    typeof payload.promptFeedback.blockReason === "string" &&
    payload.promptFeedback.blockReason.trim().length > 0
  ) {
    requireValidNativeStatus(false);
  }
  if (!Array.isArray(payload.candidates) || payload.candidates.length === 0) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  const firstCandidate = payload.candidates[0];
  requireCompleteOutput(
    isPlainObject(firstCandidate) && firstCandidate.finishReason === "MAX_TOKENS",
  );
  requireValidNativeStatus(isPlainObject(firstCandidate) && firstCandidate.finishReason === "STOP");
}

/** Builds the Gemini request body; `stream` only changes how the caller reads it. */
function geminiBody(
  request: BufferedTextGenerationRequest,
  stream: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: request.user }] }],
  };
  if (request.system.trim().length > 0) {
    body.systemInstruction = { parts: [{ text: request.system }] };
  }
  const generationConfig: Record<string, unknown> = {};
  if (request.temperature !== null && request.temperature !== undefined) {
    generationConfig.temperature = request.temperature;
  }
  if (request.maxOutputTokens !== null && request.maxOutputTokens !== undefined) {
    generationConfig.maxOutputTokens = request.maxOutputTokens;
  }
  if (request.disableReasoning) {
    // Models that cannot turn thinking off reject this budget; the client retries without it.
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  if (!stream && request.structuredOutput) {
    generationConfig.responseFormat = {
      text: {
        mimeType: "APPLICATION_JSON",
        schema: request.structuredOutput.schema,
      },
    };
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }
  return body;
}

/** Builds the Gemini body for one buffered image; the image part follows the instruction text. */
function geminiImageBody(request: ImageTextGenerationRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contents: [
      {
        role: "user",
        parts: [
          { text: request.user },
          { inlineData: { mimeType: request.image.mimeType, data: request.image.base64 } },
        ],
      },
    ],
  };
  if (request.system.trim().length > 0) {
    body.systemInstruction = { parts: [{ text: request.system }] };
  }
  return body;
}

/** Gemini API wire protocol, including page-token pagination and encoded model IDs. */
export const geminiProtocol: ProtocolDefinition = {
  id: "gemini",
  labelKey: "ai.protocol.gemini",

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      const query = new URLSearchParams(operation.queryExtras ?? {});
      const path = `${geminiRoot(connection.baseUrl)}/v1beta/models`;
      const token = normalizeCredential(connection.credential);
      if (token) query.set("key", token);
      const qs = query.toString();
      return {
        method: "GET",
        url: qs.length > 0 ? `${path}?${qs}` : path,
        headers: { Accept: "application/json" },
      };
    }

    const modelId = requireModelId(operation).replace(/^models\//, "");
    const stream = operation.stream === true;
    const query = new URLSearchParams();
    if (stream) query.set("alt", "sse");
    const token = normalizeCredential(connection.credential);
    if (token) query.set("key", token);
    const qs = query.toString();
    const method = stream ? "streamGenerateContent" : "generateContent";
    const path = `${geminiRoot(connection.baseUrl)}/v1beta/models/${encodeURIComponent(modelId)}:${method}`;
    return {
      method: "POST",
      url: qs.length > 0 ? `${path}?${qs}` : path,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    };
  },

  async listModels(connection: ProtocolConnection, context: ProtocolContext) {
    const unique = new Map<string, RemoteModelRecord>();
    let pageToken: string | null = null;
    for (let page = 0; page < GEMINI_MAX_CATALOG_PAGES; page++) {
      const target = catalogTarget(connection, pageToken);
      const payload = await context.http.getJson(target, {
        signal: context.signal,
        timeoutMs: context.timeoutMs,
      });
      const parsed = decodeGeminiPage(payload);
      for (const record of parsed.models) {
        if (!unique.has(record.modelKey)) {
          unique.set(record.modelKey, record);
        }
      }
      if (!parsed.nextPageToken || parsed.nextPageToken === pageToken) break;
      pageToken = parsed.nextPageToken;
    }
    return Array.from(unique.values());
  },

  async generateText(
    connection: ProtocolConnection,
    request: BufferedTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = geminiProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, geminiBody(request, false), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
      classifyErrorResponse: (status, body) => classifyGeminiError(status, body, request),
    });
    if (request.structuredOutput) {
      requireNativeGeminiCompletion(payload);
    }
    if (!Array.isArray(payload.candidates)) {
      throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
    }
    return requireGeneratedText(geminiTextParts(payload));
  },

  async generateTextFromImage(
    connection: ProtocolConnection,
    request: ImageTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = geminiProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, geminiImageBody(request), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
    });
    if (!Array.isArray(payload.candidates)) {
      throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
    }
    const firstCandidate = payload.candidates[0];
    requireCompleteOutput(
      isPlainObject(firstCandidate) && firstCandidate.finishReason === "MAX_TOKENS",
    );
    return requireGeneratedText(geminiTextParts(payload));
  },

  async streamText(
    connection: ProtocolConnection,
    request: TextGenerationRequest,
    context: StreamContext,
  ): Promise<string> {
    const target = geminiProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
      stream: true,
    });
    let text = "";
    await context.http.postEventStream(target, geminiBody(request, true), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
      onEvent: (data) => {
        const payload = parseEventPayload(data);
        if (!payload) return;
        const part = geminiTextParts(payload).join("");
        if (part.length === 0) return;
        text += part;
        context.onText(text);
      },
    });
    return requireGeneratedText([text]);
  },
};
