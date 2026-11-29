import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../../contracts/errors";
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
import {
  assignOptionalMaxTokens,
  isPlainObject,
  logProtocolRejection,
  normalizeCredential,
  parseEventPayload,
  requireCompleteOutput,
  requireGeneratedText,
  requireModelId,
  requireValidNativeStatus,
} from "../shared";
import {
  classifyGeminiError,
  geminiCatalogTarget,
  geminiRoot,
  listGeminiModels,
} from "../gemini/shared";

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

function extractGeminiCandidateText(
  payload: Record<string, unknown>,
  model: string,
  options: { rejectMaxTokens?: boolean; strictNativeStatus?: boolean } = {},
): string {
  const blockReason =
    isPlainObject(payload.promptFeedback) &&
    typeof payload.promptFeedback.blockReason === "string" &&
    payload.promptFeedback.blockReason.trim().length > 0
      ? payload.promptFeedback.blockReason
      : undefined;
  if (options.strictNativeStatus && blockReason) {
    logProtocolRejection(
      { protocol: "gemini-v1beta", model, blockReason, reason: "prompt_blocked" },
      payload,
    );
    requireValidNativeStatus(false);
  }
  if (!Array.isArray(payload.candidates) || payload.candidates.length === 0) {
    logProtocolRejection(
      { protocol: "gemini-v1beta", model, reason: "missing_candidates" },
      payload,
    );
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  const firstCandidate = payload.candidates[0];
  const finishReason = isPlainObject(firstCandidate) ? firstCandidate.finishReason : undefined;
  if (options.rejectMaxTokens && finishReason === "MAX_TOKENS") {
    logProtocolRejection(
      { protocol: "gemini-v1beta", model, finishReason, reason: "output_truncated" },
      payload,
    );
    requireCompleteOutput(true);
  }
  if (options.strictNativeStatus && finishReason !== "STOP") {
    logProtocolRejection(
      { protocol: "gemini-v1beta", model, finishReason, reason: "unexpected_finish_reason" },
      payload,
    );
    requireValidNativeStatus(false);
  }
  const parts = geminiTextParts(payload);
  if (parts.join("").trim().length === 0) {
    logProtocolRejection(
      { protocol: "gemini-v1beta", model, finishReason, reason: "missing_generated_text" },
      payload,
    );
  }
  return requireGeneratedText(parts);
}

/** Builds the legacy `generateContent` body; `stream` only changes how the caller reads it. */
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
  assignOptionalMaxTokens(generationConfig, "maxOutputTokens", request.maxOutputTokens);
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

/** Builds the legacy body for one buffered image; the image part follows the instruction text. */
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
  const generationConfig: Record<string, unknown> = {};
  assignOptionalMaxTokens(generationConfig, "maxOutputTokens", request.maxOutputTokens);
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }
  return body;
}

/**
 * Legacy Gemini `generateContent` wire protocol on `v1beta`. It exists for relays and
 * compatible gateways that do not implement the Interactions API.
 */
export const geminiV1BetaProtocol: ProtocolDefinition = {
  id: "gemini-v1beta",
  labelKey: "ai.protocol.geminiV1Beta",

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      return geminiCatalogTarget(connection, operation.queryExtras ?? {});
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
    return listGeminiModels(connection, context);
  },

  async generateText(
    connection: ProtocolConnection,
    request: BufferedTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = geminiV1BetaProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, geminiBody(request, false), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
      classifyErrorResponse: (status, body) => classifyGeminiError(status, body, request),
    });
    return extractGeminiCandidateText(payload, request.modelId, {
      rejectMaxTokens: Boolean(request.structuredOutput),
      strictNativeStatus: Boolean(request.structuredOutput),
    });
  },

  async generateTextFromImage(
    connection: ProtocolConnection,
    request: ImageTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = geminiV1BetaProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, geminiImageBody(request), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
    });
    return extractGeminiCandidateText(payload, request.modelId, { rejectMaxTokens: true });
  },

  async streamText(
    connection: ProtocolConnection,
    request: TextGenerationRequest,
    context: StreamContext,
  ): Promise<string> {
    const target = geminiV1BetaProtocol.resolveTarget(connection, {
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
