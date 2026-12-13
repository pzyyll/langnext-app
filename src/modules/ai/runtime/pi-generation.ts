import type { Api, AssistantMessage, Message, Model, ThinkingLevel } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { FetchLike } from "../../../services/http";
import { ProviderProtocolError } from "../contracts/errors";
import type { ImageTextGenerationRequest, TextGenerationRequest } from "../contracts/generation";
import type { AiClientCallOptions, AiClientInput } from "./client";
import { resolvePiModel } from "./pi-model";
import type { AiRegistry } from "./registry";
import {
  resolveThinkingBudgetOverride,
  usesGoogleThinkingLevel,
  validateThinkingLevelEntry,
  type ThinkingLevelMap,
} from "./thinking-levels";

export interface PiChatGenerationOptions {
  registry: AiRegistry;
  fetchImpl?: FetchLike;
  privateFetchImpl?: FetchLike;
  privatePayloads?: boolean;
  onSend?: () => void;
}

interface PiChatCallOptions extends AiClientCallOptions {
  onText?: (text: string) => void;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contentText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const part of content) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
      parts.push(part.text);
    }
  }
  return parts.length > 0 ? parts.join("") : null;
}

function chatTextFromJson(payload: unknown): string | null {
  if (!isRecord(payload) || !Array.isArray(payload.choices)) return null;
  const first = payload.choices[0];
  if (!isRecord(first) || !isRecord(first.message)) return null;
  return contentText(first.message.content);
}

function chatJsonAsSse(payload: JsonRecord, text: string): string {
  const first = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
  const finishReason =
    isRecord(first) && typeof first.finish_reason === "string" ? first.finish_reason : "stop";
  const chunk = {
    id: typeof payload.id === "string" ? payload.id : "chatcmpl-compat",
    object: "chat.completion.chunk",
    created: typeof payload.created === "number" ? payload.created : Math.floor(Date.now() / 1000),
    model: typeof payload.model === "string" ? payload.model : "",
    choices: [
      { index: 0, delta: { role: "assistant", content: text }, finish_reason: finishReason },
    ],
  };
  return "data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n";
}

function outputText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (!isRecord(part)) continue;
    if ((part.type === "output_text" || part.type === "text") && typeof part.text === "string") {
      parts.push(part.text);
    } else if (part.type === "refusal" && typeof part.refusal === "string") {
      parts.push(part.refusal);
    }
  }
  return parts.join("");
}

function responsesJsonAsSse(payload: JsonRecord): string | null {
  if (!Array.isArray(payload.output)) return null;
  const events: JsonRecord[] = [];
  for (let index = 0; index < payload.output.length; index += 1) {
    const item = payload.output[index];
    if (!isRecord(item)) continue;
    if (item.type === "message") {
      events.push({
        type: "response.output_item.added",
        output_index: index,
        item: { ...item, status: "in_progress", content: [] },
      });
      const text = outputText(item.content);
      if (text.length > 0) {
        events.push({
          type: "response.output_text.delta",
          output_index: index,
          content_index: 0,
          delta: text,
        });
      }
      events.push({ type: "response.output_item.done", output_index: index, item });
      continue;
    }
    if (item.type === "function_call") {
      events.push({
        type: "response.output_item.added",
        output_index: index,
        item: { ...item, arguments: "" },
      });
      if (typeof item.arguments === "string" && item.arguments.length > 0) {
        events.push({
          type: "response.function_call_arguments.delta",
          output_index: index,
          delta: item.arguments,
        });
      }
      events.push({ type: "response.output_item.done", output_index: index, item });
      continue;
    }
    events.push({ type: "response.output_item.done", output_index: index, item });
  }
  events.push({
    type: payload.status === "incomplete" ? "response.incomplete" : "response.completed",
    response: {
      ...payload,
      status: typeof payload.status === "string" ? payload.status : "completed",
    },
  });
  return events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join("");
}

function anthropicJsonAsSse(payload: JsonRecord): string | null {
  if (!Array.isArray(payload.content)) return null;
  const events: JsonRecord[] = [
    {
      type: "message_start",
      message: {
        id: "msg_compat",
        type: "message",
        role: "assistant",
        model: "",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    },
  ];
  payload.content.forEach((block, index) => {
    if (!isRecord(block)) return;
    if (block.type === "text" && typeof block.text === "string") {
      events.push({
        type: "content_block_start",
        index,
        content_block: { type: "text", text: "" },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "text_delta", text: block.text },
      });
      events.push({ type: "content_block_stop", index });
    }
  });
  events.push({
    type: "message_delta",
    delta: {
      stop_reason: typeof payload.stop_reason === "string" ? payload.stop_reason : "end_turn",
      stop_sequence: null,
    },
    usage: { output_tokens: 0 },
  });
  events.push({ type: "message_stop" });
  return events
    .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
    .join("");
}

function geminiJsonAsSse(payload: JsonRecord): string | null {
  if (!Array.isArray(payload.candidates)) return null;
  return "data: " + JSON.stringify(payload) + "\n\n";
}
function chatJsonCompatibilityFetch(transport: typeof globalThis.fetch): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await transport(input, init);
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    const textual =
      contentType.includes("application/json") ||
      contentType.startsWith("text/plain") ||
      contentType === "";
    if (!textual) return response;
    const raw = await response.text();
    if (raw.trimStart().startsWith("data:")) {
      return new Response(raw, { status: response.status, headers: response.headers });
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return new Response(raw, { status: response.status, headers: response.headers });
    }
    const text = chatTextFromJson(payload);
    const record = isRecord(payload) ? payload : null;
    const sse =
      text !== null
        ? chatJsonAsSse(record ?? {}, text)
        : record
          ? (responsesJsonAsSse(record) ?? anthropicJsonAsSse(record) ?? geminiJsonAsSse(record))
          : null;
    if (sse === null) {
      return new Response(raw, { status: response.status, headers: response.headers });
    }
    return new Response(sse, {
      status: response.status,
      headers: { "content-type": "text/event-stream" },
    });
  };
}

function messageText(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
}

function isRefusalEvent(event: unknown): boolean {
  if (!isRecord(event)) return false;
  if (event.type === "response.refusal.delta") return true;
  if (event.type !== "response.output_item.done" || !isRecord(event.item)) return false;
  const content = event.item.content;
  return (
    Array.isArray(content) && content.some((part) => isRecord(part) && part.type === "refusal")
  );
}

function modelForPiSimpleStream(model: Model<Api>): Model<Api> {
  if (
    model.api !== "google-generative-ai" ||
    usesGoogleThinkingLevel(model.id) ||
    !model.thinkingLevelMap
  ) {
    return model;
  }
  let changed = false;
  const sanitized: ThinkingLevelMap = {};
  for (const [level, value] of Object.entries(model.thinkingLevelMap)) {
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      changed = true;
      if (level === "xhigh" || level === "max") {
        sanitized[level] = "high";
      }
    } else {
      sanitized[level as keyof ThinkingLevelMap] = value;
    }
  }
  return changed ? { ...model, thinkingLevelMap: sanitized } : model;
}

function chatMessages(request: {
  system: string;
  user: string;
  image?: ImageTextGenerationRequest["image"];
}): Message[] {
  const messages: Message[] = [];
  if (request.system.trim().length > 0) {
    messages.push({ role: "system", content: request.system, timestamp: Date.now() });
  }
  const content = request.image
    ? [
        { type: "text" as const, text: request.user },
        { type: "image" as const, data: request.image.base64, mimeType: request.image.mimeType },
      ]
    : request.user;
  messages.push({ role: "user", content, timestamp: Date.now() });
  return messages;
}

export function createPiChatGeneration(options: PiChatGenerationOptions) {
  async function run(
    input: AiClientInput,
    request: TextGenerationRequest | ImageTextGenerationRequest,
    call: PiChatCallOptions,
  ): Promise<string> {
    let captured: ProviderProtocolError | undefined;
    const privatePayloads = options.privatePayloads === true || call.privatePayloads === true;
    const fetchImpl = privatePayloads
      ? (options.privateFetchImpl ?? options.fetchImpl)
      : options.fetchImpl;
    const thinkingLevel = "thinkingLevel" in request ? request.thinkingLevel : undefined;
    const thinkingMode: "default" | "off" | "level" =
      thinkingLevel === undefined ? "default" : thinkingLevel === "off" ? "off" : "level";
    const { models, model, configuredRoot } = resolvePiModel(
      {
        ...input,
        modelId: request.modelId,
        modelFacts: input.modelFacts,
        thinkingMode,
        signal: call.signal,
        timeoutMs: call.timeoutMs,
        privatePayloads,
        sessionId: call.sessionId,
        fetchImpl,
        onSend: options.onSend,
        onError: (error) => {
          captured = error;
        },
        wrapFetch: chatJsonCompatibilityFetch,
      },
      options.registry,
    );
    if (thinkingLevel !== undefined) {
      const mapped = model.thinkingLevelMap?.[thinkingLevel];
      const validationError = validateThinkingLevelEntry(
        {
          api: input.api,
          providerTypeId: input.providerTypeId,
          baseUrl: configuredRoot || model.baseUrl,
          modelId: model.id,
          compat: (model.compat as Record<string, unknown> | undefined) ?? null,
          registry: options.registry,
        },
        {
          level: thinkingLevel,
          value: mapped,
          native: mapped === undefined,
        },
      );
      if (validationError) {
        throw new ProviderProtocolError("invalid_request", validationError);
      }
    }
    const image = "image" in request ? request.image : undefined;
    const officialAnthropic = model.headers?.["anthropic-version"] === "2026-10-21";
    const temperature =
      !officialAnthropic && "temperature" in request ? request.temperature : undefined;
    const reasoning =
      thinkingLevel !== undefined && thinkingLevel !== "off"
        ? (thinkingLevel as ThinkingLevel)
        : undefined;
    const thinkingBudgets = resolveThinkingBudgetOverride(
      model as {
        api: string;
        id: string;
        compat?: { forceAdaptiveThinking?: boolean } | null;
        thinkingLevelMap?: ThinkingLevelMap | null;
      },
      thinkingLevel,
    );
    const effectiveModel = modelForPiSimpleStream(model);
    let refused = false;
    const stream = models.streamSimple(
      effectiveModel,
      { messages: chatMessages({ system: request.system, user: request.user, image }) },
      {
        signal: call.signal,
        temperature: temperature ?? undefined,
        maxTokens: request.maxOutputTokens ?? undefined,
        reasoning,
        ...(thinkingBudgets ? { thinkingBudgets } : {}),
        maxRetries: 0,
        onProviderStreamEvent: (event) => {
          if (isRefusalEvent(event)) refused = true;
        },
      },
    );
    let text = "";
    let failure = "";
    for await (const event of stream) {
      if (event.type === "text_delta") {
        text += event.delta;
        call.onText?.(text);
      } else if (event.type === "error") {
        failure = event.error.errorMessage ?? t("protocol.error.unexpectedShape");
      } else if (event.type === "done" && text.length === 0) {
        text = messageText(event.message);
        if (text.length > 0) call.onText?.(text);
      }
    }
    if (captured) throw captured;
    if (failure.length > 0) {
      throw new ProviderProtocolError("invalid_response", failure);
    }
    const finalMessage = await stream.result();
    const rawStop = finalMessage.rawStopReason?.toLowerCase() ?? "";
    if (refused || finalMessage.stopReason !== "stop" || rawStop.includes("incomplete")) {
      throw new ProviderProtocolError("invalid_response", t("protocol.error.outputTruncated"));
    }
    if (text.trim().length === 0) {
      throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
    }
    return text;
  }

  return {
    generateText(
      input: AiClientInput,
      request: TextGenerationRequest,
      call: AiClientCallOptions = {},
    ) {
      return run(input, request, call);
    },
    streamText(input: AiClientInput, request: TextGenerationRequest, call: PiChatCallOptions) {
      return run(input, request, call);
    },
    generateTextFromImage(
      input: AiClientInput,
      request: ImageTextGenerationRequest,
      call: AiClientCallOptions = {},
    ) {
      return run(input, request, call);
    },
  };
}
