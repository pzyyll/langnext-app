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
  createOpenAiErrorClassifier,
  decodeOpenAICatalogPage,
  dedupeRemoteModels,
  resolveOpenAICatalogTarget,
  withBearer,
} from "../openai-common";
import {
  assignOptionalMaxTokens,
  imageDataUrl,
  isPlainObject,
  logProtocolRejection,
  normalizeRequestRoot,
  parseEventPayload,
  requireCompleteOutput,
  requireGeneratedText,
  requireModelId,
  requireValidNativeStatus,
} from "../shared";

const RESPONSES_ERROR_SPEC = {
  reasoningParams: ["reasoning", "reasoning.effort", "reasoning_effort"],
  reasoningPattern: /\breasoning(?:\.effort|_effort)?\b/i,
  formatParams: ["text.format", "text"],
  formatPattern: /\b(?:text\.format|json_schema|structured\s+outputs?)\b/i,
} as const;

/** Collects `output_text` parts, ignoring reasoning, refusals, and tool items. */
function responsesTextParts(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.output)) return [];
  const parts: string[] = [];
  for (const item of payload.output) {
    if (!isPlainObject(item) || item.type !== "message" || !Array.isArray(item.content)) {
      continue;
    }
    for (const part of item.content) {
      if (isPlainObject(part) && part.type === "output_text" && typeof part.text === "string") {
        parts.push(part.text);
      }
    }
  }
  return parts;
}

function responsesOutputTypes(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.output)) return [];
  return payload.output.map((item) =>
    isPlainObject(item) && typeof item.type === "string" ? item.type : "unknown",
  );
}

function extractResponsesText(
  payload: Record<string, unknown>,
  model: string,
  options: { rejectIncomplete?: boolean; strictNativeStatus?: boolean } = {},
): string {
  const partTypes = responsesOutputTypes(payload);
  const meta = { protocol: "openai-responses", model, status: payload.status, partTypes };
  if (options.rejectIncomplete && payload.status === "incomplete") {
    logProtocolRejection({ ...meta, reason: "output_truncated" }, payload);
    requireCompleteOutput(true);
  }
  if (options.strictNativeStatus && payload.status !== "completed") {
    logProtocolRejection({ ...meta, reason: "non_completed_status" }, payload);
    requireValidNativeStatus(false);
  }
  if (!Array.isArray(payload.output)) {
    logProtocolRejection({ ...meta, reason: "missing_output" }, payload);
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  if (options.strictNativeStatus && hasResponsesRefusal(payload)) {
    logProtocolRejection({ ...meta, reason: "model_refusal" }, payload);
    requireValidNativeStatus(false);
  }
  const parts = responsesTextParts(payload);
  if (parts.join("").trim().length === 0) {
    logProtocolRejection({ ...meta, reason: "missing_generated_text" }, payload);
  }
  return requireGeneratedText(parts);
}

function hasResponsesRefusal(payload: Record<string, unknown>): boolean {
  if (!Array.isArray(payload.output)) return false;
  for (const item of payload.output) {
    if (!isPlainObject(item) || item.type !== "message" || !Array.isArray(item.content)) {
      continue;
    }
    for (const part of item.content) {
      if (isPlainObject(part) && part.type === "refusal") {
        return true;
      }
    }
  }
  return false;
}

/** Builds the Responses request body; `stream` selects the delivery mode. */
function responsesBody(
  request: BufferedTextGenerationRequest,
  stream: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: requireModelId({ kind: "model", modelId: request.modelId }),
    input: request.user,
    stream,
  };
  if (request.system.trim().length > 0) {
    body.instructions = request.system;
  }
  if (request.temperature !== null && request.temperature !== undefined) {
    body.temperature = request.temperature;
  }
  assignOptionalMaxTokens(body, "max_output_tokens", request.maxOutputTokens);
  if (request.disableReasoning) {
    body.reasoning = { effort: "none" };
  }
  if (!stream && request.structuredOutput) {
    body.text = {
      format: {
        type: "json_schema",
        name: request.structuredOutput.name,
        schema: request.structuredOutput.schema,
        strict: true,
      },
    };
  }
  return body;
}

/** Builds the Responses body for one buffered image; the user input carries text and PNG content. */
function responsesImageBody(request: ImageTextGenerationRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: requireModelId({ kind: "model", modelId: request.modelId }),
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: request.user },
          { type: "input_image", image_url: imageDataUrl(request.image) },
        ],
      },
    ],
    stream: false,
  };
  if (request.system.trim().length > 0) {
    body.instructions = request.system;
  }
  assignOptionalMaxTokens(body, "max_output_tokens", request.maxOutputTokens);
  return body;
}

/**
 * OpenAI Responses wire API. It shares catalog decoding and Bearer
 * authentication with Chat Completions but owns its model endpoint.
 */
export const openAIResponsesProtocol: ProtocolDefinition = {
  id: "openai-responses",
  labelKey: "ai.protocol.openaiResponses",

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      return resolveOpenAICatalogTarget(connection, operation);
    }
    requireModelId(operation);
    return {
      method: "POST",
      url: `${normalizeRequestRoot(connection.baseUrl)}/responses`,
      headers: withBearer(
        { Accept: "application/json", "Content-Type": "application/json" },
        connection.credential,
      ),
    };
  },

  async listModels(connection: ProtocolConnection, context: ProtocolContext) {
    const target = resolveOpenAICatalogTarget(connection, { kind: "catalog" });
    const payload = await context.http.getJson(target, {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
    });
    return dedupeRemoteModels(decodeOpenAICatalogPage(payload));
  },

  async generateText(
    connection: ProtocolConnection,
    request: BufferedTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = openAIResponsesProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, responsesBody(request, false), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
      classifyErrorResponse: createOpenAiErrorClassifier(request, RESPONSES_ERROR_SPEC),
    });
    return extractResponsesText(payload, request.modelId, {
      rejectIncomplete: Boolean(request.structuredOutput),
      strictNativeStatus: Boolean(request.structuredOutput),
    });
  },

  async generateTextFromImage(
    connection: ProtocolConnection,
    request: ImageTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string> {
    const target = openAIResponsesProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, responsesImageBody(request), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
    });
    return extractResponsesText(payload, request.modelId, { rejectIncomplete: true });
  },

  async streamText(
    connection: ProtocolConnection,
    request: TextGenerationRequest,
    context: StreamContext,
  ): Promise<string> {
    const target = openAIResponsesProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
      stream: true,
    });
    let text = "";
    await context.http.postEventStream(target, responsesBody(request, true), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
      onEvent: (data) => {
        const payload = parseEventPayload(data);
        if (!payload) return;
        let part = "";
        if (payload.type === "response.output_text.delta" && typeof payload.delta === "string") {
          part = payload.delta;
        } else if (payload.type === "response.failed" || payload.type === "error") {
          throw new ProviderProtocolError(
            "invalid_response",
            t("protocol.error.streamInterrupted"),
          );
        } else if (Array.isArray(payload.output)) {
          // A gateway that ignored the stream flag sends the complete response at once.
          part = responsesTextParts(payload).join("");
        }
        if (part.length === 0) return;
        text += part;
        context.onText(text);
      },
    });
    return requireGeneratedText([text]);
  },
};
