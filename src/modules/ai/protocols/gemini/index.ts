import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../../contracts/errors";
import type {
  ImageTextGenerationRequest,
  ProtocolConnection,
  ProtocolContext,
  ProtocolDefinition,
  RequestOperation,
  ResolvedRequestTarget,
  TextGenerationRequest,
} from "../../contracts/protocol";
import {
  assignOptionalMaxTokens,
  isPlainObject,
  logProtocolRejection,
  normalizeCredential,
  requireCompleteOutput,
  requireGeneratedText,
  requireModelId,
} from "../shared";
import {
  GEMINI_INTERACTIONS_API,
  geminiCatalogTarget,
  geminiRoot,
  listGeminiModels,
  normalizeGeminiModelId,
} from "./shared";

/** Current Gemini Interactions API revision pinned for `steps`-based payloads. */
export const GEMINI_INTERACTIONS_API_REVISION = "2026-05-20";

function invalidInteraction(): ProviderProtocolError {
  return new ProviderProtocolError("invalid_response", t("protocol.error.unexpectedShape"));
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
        protocol: GEMINI_INTERACTIONS_API,
        model,
        status: payload.status,
        partTypes,
        reason: "interaction_errors",
      },
      payload,
    );
    throw invalidInteraction();
  }
  if (payload.status === "incomplete") {
    logProtocolRejection(
      {
        protocol: GEMINI_INTERACTIONS_API,
        model,
        status: payload.status,
        partTypes,
        reason: "output_truncated",
      },
      payload,
    );
    requireCompleteOutput(true);
  }
  if (payload.status !== "completed") {
    logProtocolRejection(
      {
        protocol: GEMINI_INTERACTIONS_API,
        model,
        status: payload.status,
        partTypes,
        reason: "non_completed_status",
      },
      payload,
    );
    throw invalidInteraction();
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

export function extractCompletedInteractionText(
  payload: Record<string, unknown>,
  model?: string,
): string {
  requireCompletedInteraction(payload, model);
  if (!Array.isArray(payload.steps)) {
    logProtocolRejection(
      {
        protocol: GEMINI_INTERACTIONS_API,
        model,
        status: payload.status,
        reason: "missing_steps",
      },
      payload,
    );
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  const parts = interactionModelOutputParts(payload);
  if (parts.join("").trim().length === 0) {
    logProtocolRejection(
      {
        protocol: GEMINI_INTERACTIONS_API,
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
    thinkingLevel?: TextGenerationRequest["thinkingLevel"];
  },
  thinkingLevelValue?: string,
): Record<string, unknown> | undefined {
  const config: Record<string, unknown> = {};
  if (request.temperature !== null && request.temperature !== undefined) {
    config.temperature = request.temperature;
  }
  assignOptionalMaxTokens(config, "max_output_tokens", request.maxOutputTokens);
  if (thinkingLevelValue) config.thinking_level = thinkingLevelValue;
  else if (request.thinkingLevel) config.thinking_level = request.thinkingLevel;
  return Object.keys(config).length > 0 ? config : undefined;
}

export function geminiInteractionsBody(
  request: TextGenerationRequest,
  stream: boolean,
  thinkingLevelValue?: string,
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
  const generationConfig = interactionsGenerationConfig(request, thinkingLevelValue);
  if (generationConfig) {
    body.generation_config = generationConfig;
  }
  return body;
}

export function geminiInteractionsImageBody(
  request: ImageTextGenerationRequest,
  thinkingLevelValue?: string,
): Record<string, unknown> {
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
  const generationConfig = interactionsGenerationConfig(request, thinkingLevelValue);
  if (generationConfig) {
    body.generation_config = generationConfig;
  }
  return body;
}

/**
 * Gemini API wire protocol. It always targets the Interactions API, whatever root the
 * connection uses: a relay must forward that API, and the legacy `generateContent` surface
 * lives in the separate `google-generative-ai` protocol.
 */
export const geminiProtocol: ProtocolDefinition = {
  id: GEMINI_INTERACTIONS_API,
  labelKey: "ai.protocol.gemini",
  capabilities: { text: true, image: true },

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
};
