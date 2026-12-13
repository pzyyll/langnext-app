import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Message,
  Model,
  SimpleStreamOptions,
  StreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../../contracts/errors";
import type { ImageTextGenerationRequest, TextGenerationRequest } from "../../contracts/generation";
import {
  extractCompletedInteractionText,
  geminiInteractionsBody,
  geminiInteractionsImageBody,
} from "./payload";
import { GEMINI_INTERACTIONS_API, interactionsRoot, isPlainObject } from "./shared";

export { GEMINI_INTERACTIONS_API };
export const GEMINI_INTERACTIONS_API_REVISION = "2026-05-20";

const EMPTY_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function messageText(message: Message): string {
  if (message.role !== "user" && message.role !== "system") return "";
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

function userImage(message: Message): ImageTextGenerationRequest["image"] | undefined {
  if (message.role !== "user" || typeof message.content === "string") return undefined;
  const image = message.content.find((block) => block.type === "image");
  if (!image || image.mimeType !== "image/png") return undefined;
  return { mimeType: image.mimeType, base64: image.data };
}

function resolveInteractionsThinkingValue(
  model: Model<Api>,
  options: StreamOptions | SimpleStreamOptions,
): string | undefined {
  if (!("reasoning" in options) || !options.reasoning) return undefined;
  const mapped = model.thinkingLevelMap?.[options.reasoning];
  if (typeof mapped === "string" && mapped.trim() !== "") {
    return mapped.trim().toLowerCase();
  }
  return options.reasoning;
}

function bodyFromContext(
  context: TranscriptContext,
  options: StreamOptions | SimpleStreamOptions,
  model: Model<Api>,
): Record<string, unknown> {
  const system = context.messages
    .filter((message) => message.role === "system")
    .map((message) => messageText(message))
    .join("\n");
  const user = [...context.messages].reverse().find((message) => message.role === "user");
  const text = user ? messageText(user) : "";
  const image = user ? userImage(user) : undefined;
  const request: TextGenerationRequest = {
    modelId: model.id,
    system,
    user: text,
    maxOutputTokens: options.maxTokens ?? null,
    temperature: options.temperature ?? null,
  };
  const thinkingLevelValue = resolveInteractionsThinkingValue(model, options);
  return image
    ? geminiInteractionsImageBody({ ...request, image }, thinkingLevelValue)
    : geminiInteractionsBody(request, true, thinkingLevelValue);
}

async function requestFor(model: Model<Api>, context: TranscriptContext, options: StreamOptions) {
  let body = bodyFromContext(context, options, model);
  const nextBody = await options.onPayload?.(body, model);
  if (isPlainObject(nextBody)) {
    body = nextBody;
  }
  const token = options.apiKey ?? "";
  const headers: Record<string, string> = {
    Accept: "text/event-stream",
    "Content-Type": "application/json",
    "Api-Revision": GEMINI_INTERACTIONS_API_REVISION,
  };
  if (token) headers["x-goog-api-key"] = token;
  return {
    url: `${interactionsRoot(model.baseUrl)}/v1/interactions`,
    init: {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    } satisfies RequestInit,
  };
}

function streamInteractions(
  model: Model<Api>,
  context: TranscriptContext,
  options: StreamOptions,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const output: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: EMPTY_USAGE,
    stopReason: "stop",
    timestamp: Date.now(),
  };
  stream.push({ type: "start", partial: output });

  const fail = (error: unknown) => {
    const message =
      error instanceof ProviderProtocolError
        ? error.message
        : t("protocol.error.streamInterrupted");
    output.stopReason = "error";
    output.errorMessage = message;
    stream.push({ type: "error", reason: "error", error: output });
    stream.end();
  };

  void (async () => {
    try {
      const request = await requestFor(model, context, options);
      const send = options.fetch ?? globalThis.fetch;
      const response = await send(request.url, request.init);
      if (!response.ok) {
        throw new ProviderProtocolError("invalid_request", t("protocol.error.unexpectedShape"));
      }
      let text = "";
      let started = false;
      let completed = false;
      const append = (chunk: string) => {
        if (chunk.length === 0) return;
        text += chunk;
        if (!started) {
          started = true;
          output.content = [{ type: "text", text }];
          stream.push({ type: "text_start", contentIndex: 0, partial: output });
        } else {
          output.content = [{ type: "text", text }];
        }
        stream.push({ type: "text_delta", contentIndex: 0, delta: chunk, partial: output });
      };
      const modelOutputSteps = new Set<number>();
      const handle = (payload: Record<string, unknown>) => {
        const eventType = typeof payload.event_type === "string" ? payload.event_type : null;
        if (!eventType) {
          if (
            payload.object === "interaction" ||
            Array.isArray(payload.steps) ||
            typeof payload.status === "string"
          ) {
            append(extractCompletedInteractionText(payload, model.id));
            completed = true;
          }
          return;
        }
        if (eventType === "error") {
          throw new ProviderProtocolError(
            "invalid_response",
            t("protocol.error.streamInterrupted"),
          );
        }
        if (eventType === "step.start" && isPlainObject(payload.step)) {
          const index = typeof payload.index === "number" ? payload.index : null;
          if (payload.step.type === "model_output") {
            if (index !== null) modelOutputSteps.add(index);
            if (Array.isArray(payload.step.content)) {
              for (const block of payload.step.content) {
                if (
                  isPlainObject(block) &&
                  block.type === "text" &&
                  typeof block.text === "string"
                ) {
                  append(block.text);
                }
              }
            }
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
          append(payload.delta.text);
          return;
        }
        if (eventType === "interaction.completed" && isPlainObject(payload.interaction)) {
          if (payload.interaction.status !== "completed") {
            throw new ProviderProtocolError(
              "invalid_response",
              t("protocol.error.unexpectedShape"),
            );
          }
          if (text.length === 0) {
            append(extractCompletedInteractionText(payload.interaction, model.id));
          }
          completed = true;
        }
      };
      const body = response.body;
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const payload = await response.json();
        if (isPlainObject(payload)) handle(payload);
      } else if (body) {
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          buffer += decoder.decode(next.value, { stream: true });
          let newline = buffer.indexOf("\n");
          while (newline >= 0) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (line.startsWith("data:")) {
              const data = line.slice(5).trim();
              if (data && data !== "[DONE]") {
                try {
                  const payload = JSON.parse(data);
                  if (isPlainObject(payload)) handle(payload);
                } catch {
                  throw new ProviderProtocolError(
                    "invalid_response",
                    t("protocol.error.unexpectedShape"),
                  );
                }
              }
            }
            newline = buffer.indexOf("\n");
          }
        }
        const rest = buffer.trim();
        if (rest.startsWith("data:")) {
          const data = rest.slice(5).trim();
          const payload = JSON.parse(data);
          if (isPlainObject(payload)) handle(payload);
        }
      } else {
        const payload = await response.json();
        if (isPlainObject(payload)) handle(payload);
      }
      if (!completed) {
        throw new ProviderProtocolError("invalid_response", t("protocol.error.streamInterrupted"));
      }
      if (text.trim().length === 0) {
        throw new ProviderProtocolError(
          "invalid_response",
          t("protocol.error.missingGeneratedText"),
        );
      }
      output.content = [{ type: "text", text }];
      stream.push({ type: "text_end", contentIndex: 0, content: text, partial: output });
      stream.push({ type: "done", reason: "stop", message: output });
      stream.end();
    } catch (error) {
      fail(error);
    }
  })();

  return stream;
}

/** Standard Gemini Interactions (API Key + `/v1/interactions`) Pi API adapter. */
export function geminiInteractionsApi() {
  return {
    stream: (model: Model<Api>, context: TranscriptContext, options: StreamOptions = {}) =>
      streamInteractions(model, context, options),
    streamSimple: (
      model: Model<Api>,
      context: TranscriptContext,
      options: SimpleStreamOptions = {},
    ) => streamInteractions(model, context, options),
  };
}
