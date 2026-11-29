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
  normalizeGeminiModelId,
} from "./shared";

/** Current Gemini Interactions API revision pinned for `steps`-based payloads. */
export const GEMINI_INTERACTIONS_API_REVISION = "2026-05-20";

const INTERACTION_MINIMAL_THINKING_PATTERNS = [
  /^gemini-3\.6-flash(?:-|$)/,
  /^gemini-3\.5-flash-lite(?:-|$)/,
  /^gemini-3\.1-flash-lite(?:-|$)/,
  /^gemini-3-flash(?:-|$)/,
  /^gemini-robotics-er-2(?:-|$)/,
];

const INTERACTION_LOW_THINKING_PATTERNS = [
  /^gemini-2\.5-(?:flash|pro|flash-lite)(?:-|$)/,
  /^gemini-3(?:\.\d+)?-(?:flash|pro)(?:-|$)/,
  /^gemini-4-(?:argon|carbon|hydrogen|neon)(?:-|$)/,
];

const INTERACTION_UNSUPPORTED_THINKING_SUFFIX_RE = /(?:^|-)(?:tts|live|image)(?:-|$)/;

/** Maps `disableReasoning` onto the lowest documented `thinking_level` each model accepts. */
function interactionThinkingLevel(modelId: string): "minimal" | "low" | undefined {
  const normalized = modelId
    .trim()
    .replace(/^models\//, "")
    .toLowerCase();
  if (!normalized) return undefined;
  if (INTERACTION_MINIMAL_THINKING_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return "minimal";
  }
  if (INTERACTION_UNSUPPORTED_THINKING_SUFFIX_RE.test(normalized)) {
    return undefined;
  }
  if (INTERACTION_LOW_THINKING_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return "low";
  }
  return undefined;
}

function geminiStepTypes(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.steps)) return [];
  return payload.steps.map((step) =>
    isPlainObject(step) && typeof step.type === "string" ? step.type : "unknown",
  );
}

function requireCompletedInteraction(payload: Record<string, unknown>, model?: string): void {
  const partTypes = geminiStepTypes(payload);
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    logProtocolRejection(
      {
        protocol: "gemini",
        model,
        status: payload.status,
        partTypes,
        reason: "interaction_errors",
      },
      payload,
    );
    requireValidNativeStatus(false);
  }
  if (payload.status === "incomplete") {
    logProtocolRejection(
      { protocol: "gemini", model, status: payload.status, partTypes, reason: "output_truncated" },
      payload,
    );
    requireCompleteOutput(true);
  }
  if (payload.status !== "completed") {
    logProtocolRejection(
      {
        protocol: "gemini",
        model,
        status: payload.status,
        partTypes,
        reason: "non_completed_status",
      },
      payload,
    );
    requireValidNativeStatus(false);
  }
}

function interactionStepTextParts(step: Record<string, unknown>): string[] {
  if (!Array.isArray(step.content)) return [];
  const parts: string[] = [];
  for (const block of step.content) {
    if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts;
}

/** Collects text blocks only from the final `model_output` step of an Interaction response. */
function interactionModelOutputParts(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.steps)) return [];
  let finalOutputStep: Record<string, unknown> | null = null;
  for (const step of payload.steps) {
    if (isPlainObject(step) && step.type === "model_output") {
      finalOutputStep = step;
    }
  }
  return finalOutputStep ? interactionStepTextParts(finalOutputStep) : [];
}

function extractCompletedInteractionText(payload: Record<string, unknown>, model?: string): string {
  requireCompletedInteraction(payload, model);
  if (!Array.isArray(payload.steps)) {
    logProtocolRejection(
      { protocol: "gemini", model, status: payload.status, reason: "missing_steps" },
      payload,
    );
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  const parts = interactionModelOutputParts(payload);
  if (parts.join("").trim().length === 0) {
    logProtocolRejection(
      {
        protocol: "gemini",
        model,
        status: payload.status,
        partTypes: geminiStepTypes(payload),
        reason: "missing_generated_text",
      },
      payload,
    );
  }
  return requireGeneratedText(parts);
}

function interactionsGenerationConfig(
  request: {
    temperature?: number | null;
    maxOutputTokens?: number | null;
    disableReasoning?: boolean;
  },
  modelId: string,
): Record<string, unknown> | undefined {
  const config: Record<string, unknown> = {};
  if (request.temperature !== null && request.temperature !== undefined) {
    config.temperature = request.temperature;
  }
  assignOptionalMaxTokens(config, "max_output_tokens", request.maxOutputTokens);
  if (request.disableReasoning) {
    const level = interactionThinkingLevel(modelId);
    if (level) {
      config.thinking_level = level;
    }
  }
  return Object.keys(config).length > 0 ? config : undefined;
}

function geminiInteractionsBody(
  request: BufferedTextGenerationRequest,
  stream: boolean,
): Record<string, unknown> {
  const modelId = normalizeGeminiModelId(request.modelId);
  const body: Record<string, unknown> = {
    model: modelId,
    input: request.user,
    store: false,
  };
  if (stream) {
    body.stream = true;
  }
  if (request.system.trim().length > 0) {
    body.system_instruction = request.system;
  }
  const generationConfig = interactionsGenerationConfig(request, modelId);
  if (generationConfig) {
    body.generation_config = generationConfig;
  }
  if (!stream && request.structuredOutput) {
    body.response_format = {
      type: "text",
      mime_type: "application/json",
      schema: request.structuredOutput.schema,
    };
  }
  return body;
}

function geminiInteractionsImageBody(request: ImageTextGenerationRequest): Record<string, unknown> {
  const modelId = normalizeGeminiModelId(request.modelId);
  const body: Record<string, unknown> = {
    model: modelId,
    input: [
      {
        type: "user_input",
        content: [
          { type: "text", text: request.user },
          {
            type: "image",
            data: request.image.base64,
            mime_type: request.image.mimeType,
          },
        ],
      },
    ],
    store: false,
  };
  if (request.system.trim().length > 0) {
    body.system_instruction = request.system;
  }
  const generationConfig = interactionsGenerationConfig(request, modelId);
  if (generationConfig) {
    body.generation_config = generationConfig;
  }
  return body;
}

/** Streams text from the Interactions SSE route and requires `interaction.completed`. */
async function streamInteractionsText(
  target: ResolvedRequestTarget,
  request: TextGenerationRequest,
  context: StreamContext,
): Promise<string> {
  const modelOutputSteps = new Set<number>();
  let sawCompleted = false;
  let text = "";

  const appendText = (chunk: string) => {
    if (chunk.length === 0) return;
    text += chunk;
    context.onText(text);
  };

  await context.http.postEventStream(target, geminiInteractionsBody(request, true), {
    signal: context.signal,
    timeoutMs: context.timeoutMs,
    redirect: "error",
    onEvent: (data) => {
      const payload = parseEventPayload(data);
      if (!payload) return;

      const eventType = typeof payload.event_type === "string" ? payload.event_type : null;
      if (!eventType) {
        if (payload.type === "error" || isPlainObject(payload.error)) {
          throw new ProviderProtocolError(
            "invalid_response",
            t("protocol.error.streamInterrupted"),
          );
        }
        // A gateway or server returning a complete buffered Interaction still enforces status checks.
        if (
          payload.object === "interaction" ||
          Array.isArray(payload.steps) ||
          typeof payload.status === "string"
        ) {
          appendText(extractCompletedInteractionText(payload, request.modelId));
          sawCompleted = true;
        }
        return;
      }

      if (eventType === "error") {
        logProtocolRejection(
          { protocol: "gemini", model: request.modelId, reason: "stream_error_event" },
          payload,
        );
        throw new ProviderProtocolError("invalid_response", t("protocol.error.streamInterrupted"));
      }
      if (eventType === "step.start" && isPlainObject(payload.step)) {
        const index = typeof payload.index === "number" ? payload.index : null;
        if (payload.step.type === "model_output") {
          if (index !== null) modelOutputSteps.add(index);
          appendText(interactionStepTextParts(payload.step).join(""));
        } else if (index !== null) {
          modelOutputSteps.delete(index);
        }
        return;
      }
      if (eventType === "step.stop" && typeof payload.index === "number") {
        modelOutputSteps.delete(payload.index);
        return;
      }
      if (
        eventType === "step.delta" &&
        typeof payload.index === "number" &&
        modelOutputSteps.has(payload.index) &&
        isPlainObject(payload.delta) &&
        payload.delta.type === "text" &&
        typeof payload.delta.text === "string"
      ) {
        appendText(payload.delta.text);
        return;
      }
      if (eventType === "interaction.completed") {
        if (!isPlainObject(payload.interaction)) {
          requireValidNativeStatus(false);
          return;
        }
        requireCompletedInteraction(payload.interaction, request.modelId);
        if (text.length === 0 && Array.isArray(payload.interaction.steps)) {
          appendText(interactionModelOutputParts(payload.interaction).join(""));
        }
        sawCompleted = true;
      }
    },
  });

  if (!sawCompleted) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.streamInterrupted"));
  }
  return requireGeneratedText([text]);
}

/**
 * Gemini API wire protocol. It always targets the Interactions API, whatever root the
 * connection uses: a relay must forward that API, and the legacy `generateContent` surface
 * lives in the separate `gemini-v1beta` protocol.
 */
export const geminiProtocol: ProtocolDefinition = {
  id: "gemini",
  labelKey: "ai.protocol.gemini",

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      return geminiCatalogTarget(connection, operation.queryExtras ?? {});
    }

    requireModelId(operation);
    const stream = operation.stream === true;
    const headers: Record<string, string> = {
      Accept: stream ? "text/event-stream" : "application/json",
      "Content-Type": "application/json",
      "Api-Revision": GEMINI_INTERACTIONS_API_REVISION,
    };
    const token = normalizeCredential(connection.credential);
    if (token) {
      headers["x-goog-api-key"] = token;
    }
    return {
      method: "POST",
      url: `${geminiRoot(connection.baseUrl)}/v1/interactions`,
      headers,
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
    const target = geminiProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const payload = await context.http.postJson(target, geminiInteractionsBody(request, false), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
      classifyErrorResponse: (status, body) => classifyGeminiError(status, body, request),
    });
    return extractCompletedInteractionText(payload, request.modelId);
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
    const payload = await context.http.postJson(target, geminiInteractionsImageBody(request), {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
    });
    return extractCompletedInteractionText(payload, request.modelId);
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
    return streamInteractionsText(target, request, context);
  },
};
