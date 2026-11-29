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
  assignOptionalMaxTokens,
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

/** Catalog pages fetched at most, so a broken page token cannot loop forever. */
export const GEMINI_MAX_CATALOG_PAGES = 10;
/** Current Gemini Interactions API revision pinned for `steps`-based payloads. */
export const GEMINI_INTERACTIONS_API_REVISION = "2026-05-20";
const GEMINI_OFFICIAL_ORIGIN = "https://generativelanguage.googleapis.com";

/** Strips one trailing `/v1` or `/v1beta` so the version segment is added once. */
function geminiRoot(baseUrl: string): string {
  return normalizeRequestRoot(baseUrl)
    .replace(/\/v1beta$/, "")
    .replace(/\/v1$/, "");
}

function isOfficialGeminiRoot(baseUrl: string): boolean {
  try {
    const parsed = new URL(geminiRoot(baseUrl));
    return parsed.origin === GEMINI_OFFICIAL_ORIGIN && parsed.pathname === "/";
  } catch {
    return false;
  }
}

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

function geminiStepTypes(payload: Record<string, unknown>): string[] {
  if (!Array.isArray(payload.steps)) return [];
  return payload.steps.map((step) =>
    isPlainObject(step) && typeof step.type === "string" ? step.type : "unknown",
  );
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
      { protocol: "gemini", model, blockReason, reason: "prompt_blocked" },
      payload,
    );
    requireValidNativeStatus(false);
  }
  if (!Array.isArray(payload.candidates) || payload.candidates.length === 0) {
    logProtocolRejection({ protocol: "gemini", model, reason: "missing_candidates" }, payload);
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
  }
  const firstCandidate = payload.candidates[0];
  const finishReason = isPlainObject(firstCandidate) ? firstCandidate.finishReason : undefined;
  if (options.rejectMaxTokens && finishReason === "MAX_TOKENS") {
    logProtocolRejection(
      { protocol: "gemini", model, finishReason, reason: "output_truncated" },
      payload,
    );
    requireCompleteOutput(true);
  }
  if (options.strictNativeStatus && finishReason !== "STOP") {
    logProtocolRejection(
      { protocol: "gemini", model, finishReason, reason: "unexpected_finish_reason" },
      payload,
    );
    requireValidNativeStatus(false);
  }
  const parts = geminiTextParts(payload);
  if (parts.join("").trim().length === 0) {
    logProtocolRejection(
      { protocol: "gemini", model, finishReason, reason: "missing_generated_text" },
      payload,
    );
  }
  return requireGeneratedText(parts);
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

function normalizeGeminiModelId(rawModelId: string): string {
  return requireModelId({ kind: "model", modelId: rawModelId }).replace(/^models\//, "");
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

/** Streams text from the official Interactions SSE route and requires `interaction.completed`. */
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
  const generationConfig: Record<string, unknown> = {};
  assignOptionalMaxTokens(generationConfig, "maxOutputTokens", request.maxOutputTokens);
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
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
    const token = normalizeCredential(connection.credential);
    if (isOfficialGeminiRoot(connection.baseUrl)) {
      const headers: Record<string, string> = {
        Accept: stream ? "text/event-stream" : "application/json",
        "Content-Type": "application/json",
        "Api-Revision": GEMINI_INTERACTIONS_API_REVISION,
      };
      if (token) {
        headers["x-goog-api-key"] = token;
      }
      return {
        method: "POST",
        url: `${geminiRoot(connection.baseUrl)}/v1/interactions`,
        headers,
      };
    }

    const query = new URLSearchParams();
    if (stream) query.set("alt", "sse");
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
    const official = isOfficialGeminiRoot(connection.baseUrl);
    const target = geminiProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const requestBody = official
      ? geminiInteractionsBody(request, false)
      : geminiBody(request, false);
    const payload = await context.http.postJson(target, requestBody, {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
      classifyErrorResponse: (status, body) => classifyGeminiError(status, body, request),
    });
    if (official) {
      return extractCompletedInteractionText(payload, request.modelId);
    }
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
    const official = isOfficialGeminiRoot(connection.baseUrl);
    const target = geminiProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: request.modelId,
    });
    const requestBody = official ? geminiInteractionsImageBody(request) : geminiImageBody(request);
    const payload = await context.http.postJson(target, requestBody, {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
      redirect: "error",
    });
    if (official) {
      return extractCompletedInteractionText(payload, request.modelId);
    }
    return extractGeminiCandidateText(payload, request.modelId, { rejectMaxTokens: true });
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
    if (isOfficialGeminiRoot(connection.baseUrl)) {
      return streamInteractionsText(target, request, context);
    }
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
