import { t } from "nsh/i18n";
import type {
  AssistantMessage,
  AssistantMessageEvent,
  Message,
  StopReason,
  TextContent,
  Tool,
  ToolCall,
  Usage,
} from "@earendil-works/pi-ai";
import { parseToolCallArguments } from "@earendil-works/pi-ai/utils/json-parse";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { ProviderProtocolError } from "../../contracts/errors";

/** The only wire protocol the document agent speaks in this phase. */
export const AGENT_CHAT_PROTOCOL = "openai-compatible";

/** One assistant block the assembler exposes while it streams. */
interface ToolState {
  readonly contentIndex: number;
  readonly block: ToolCall;
  buffer: string;
}

function contentText(content: string | readonly (TextContent | { type: "image" })[]): string {
  if (typeof content === "string") return content;
  let text = "";
  for (const part of content) if (part.type === "text") text += part.text;
  return text;
}

function chatToolCalls(block: ToolCall): Record<string, unknown> {
  return {
    id: block.id,
    type: "function",
    function: { name: block.name, arguments: JSON.stringify(block.arguments) },
  };
}

/** Maps one pi-ai transcript message to the OpenAI chat shape. */
function chatMessage(message: Message): Record<string, unknown> | null {
  if (message.role === "user") {
    return { role: "user", content: contentText(message.content) };
  }
  if (message.role === "assistant") {
    const text = contentText(message.content as readonly (TextContent | { type: "image" })[]);
    const calls = message.content.filter((content) => content.type === "toolCall");
    return {
      role: "assistant",
      content: text.length > 0 ? text : null,
      ...(calls.length > 0 ? { tool_calls: calls.map(chatToolCalls) } : {}),
    };
  }
  if (message.role === "toolResult") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId,
      content: contentText(message.content),
    };
  }
  return null;
}

/** The current system prompt and ordered messages for one request. */
export function agentChatMessages(messages: readonly Message[]): Record<string, unknown>[] {
  const mapped: Record<string, unknown>[] = [];
  const system = getCurrentSystemPrompt([...messages]);
  if (system.trim().length > 0) mapped.push({ role: "system", content: system });
  for (const message of messages) {
    const mappedMessage = chatMessage(message);
    if (mappedMessage) mapped.push(mappedMessage);
  }
  return mapped;
}

/** Function declarations for the tools a transcript currently offers. */
export function agentChatTools(messages: readonly Message[]): Record<string, unknown>[] {
  return getCurrentTools([...messages]).map((tool: Tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

export interface AgentChatBodyInput {
  modelId: string;
  messages: readonly Message[];
  temperature?: number | null;
  maxOutputTokens?: number | null;
  samplingParams?: Record<string, unknown> | null;
}

/** Builds one streaming chat-completions request body. */
export function agentChatBody(input: AgentChatBodyInput): Record<string, unknown> {
  const messages = agentChatMessages(input.messages);
  const tools = agentChatTools(input.messages);
  const body: Record<string, unknown> = { model: input.modelId, messages, stream: true };
  if (tools.length > 0) body.tools = tools;
  if (input.temperature !== null && input.temperature !== undefined) {
    body.temperature = input.temperature;
  }
  if (input.maxOutputTokens !== null && input.maxOutputTokens !== undefined) {
    body.max_completion_tokens = input.maxOutputTokens;
  }
  if (input.samplingParams) Object.assign(body, input.samplingParams);
  return body;
}

/** Token usage from an OpenAI chat chunk; the catalog price is unknown, so cost stays zero. */
export function agentChatUsage(raw: Record<string, unknown>): Usage {
  const number = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  const details = isPlainObject(raw.prompt_tokens_details) ? raw.prompt_tokens_details : {};
  const input = number(raw.prompt_tokens ?? raw.input_tokens);
  const output = number(raw.completion_tokens ?? raw.output_tokens);
  const cacheRead = number(details.cached_tokens ?? raw.cache_read_input_tokens);
  const cacheWrite = number(details.cache_write_tokens);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: number(raw.total_tokens) || input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Provider stop reasons the agent understands, with the error text when it does not. */
export function agentStopReason(raw: string): {
  reason: Extract<StopReason, "stop" | "length" | "toolUse" | "error">;
  errorMessage?: string;
} {
  if (raw === "tool_calls" || raw === "function_call") return { reason: "toolUse" };
  if (raw === "stop") return { reason: "stop" };
  if (raw === "length" || raw === "max_tokens") return { reason: "length" };
  if (raw === "content_filter") {
    return {
      reason: "error",
      errorMessage: t("protocol.error.rejected", { status: "content_filter" }),
    };
  }
  return { reason: "error", errorMessage: t("protocol.error.rejected", { status: raw }) };
}

function invalidStream(): ProviderProtocolError {
  return new ProviderProtocolError("invalid_response", t("protocol.error.unreadable"));
}

function incompleteStream(): ProviderProtocolError {
  return new ProviderProtocolError("invalid_response", t("protocol.error.streamInterrupted"));
}

/**
 * Turns the SSE payloads of one chat completion into pi-ai assistant events: text grows as it
 * arrives, tool arguments are buffered by call index, and only a finished call is parsed.
 */
export class AgentChatAssembler {
  private readonly message: AssistantMessage;
  private readonly toolStates = new Map<number, ToolState>();
  private textBlock: TextContent | null = null;
  private finishReason: string | null = null;
  private errorMessage: string | null = null;
  private finished = false;

  constructor(model: { api: string; provider: string; modelId: string }) {
    this.message = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.modelId,
      usage: agentChatUsage({}),
      stopReason: "pending",
      timestamp: Date.now(),
    };
  }

  start(): AssistantMessageEvent {
    return { type: "start", partial: this.message };
  }

  /** Events for one `data:` payload; `[DONE]` and blank payloads produce none. */
  push(data: string): AssistantMessageEvent[] {
    if (this.finished) throw new Error("agent stream already finished");
    const text = data.trim();
    if (text.length === 0 || text === "[DONE]") return [];
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw invalidStream();
    }
    if (!isPlainObject(payload)) throw invalidStream();
    const events: AssistantMessageEvent[] = [];

    if (payload.error !== undefined) {
      throw new ProviderProtocolError("server", t("protocol.error.streamFailed"));
    }
    if (typeof payload.id === "string" && payload.id.length > 0) {
      this.message.responseId ||= payload.id;
    }
    if (isPlainObject(payload.usage)) this.message.usage = agentChatUsage(payload.usage);

    const choice =
      Array.isArray(payload.choices) && isPlainObject(payload.choices[0])
        ? payload.choices[0]
        : undefined;
    if (!choice) return events;
    if (isPlainObject(choice.usage)) this.message.usage = agentChatUsage(choice.usage);

    const delta = isPlainObject(choice.delta) ? choice.delta : undefined;
    if (delta && typeof delta.content === "string" && delta.content.length > 0) {
      const block = this.ensureText();
      block.text += delta.content;
      events.push({
        type: "text_delta",
        contentIndex: this.contentIndex(block),
        delta: delta.content,
        partial: this.message,
      });
    }
    if (delta && Array.isArray(delta.tool_calls)) {
      for (const [position, rawCall] of delta.tool_calls.entries()) {
        if (!isPlainObject(rawCall)) continue;
        const index = typeof rawCall.index === "number" ? rawCall.index : position;
        const fn = isPlainObject(rawCall.function) ? rawCall.function : undefined;
        let state = this.toolStates.get(index);
        if (!state) {
          const block: ToolCall = {
            type: "toolCall",
            id: typeof rawCall.id === "string" ? rawCall.id : "",
            name: fn && typeof fn.name === "string" ? fn.name : "",
            arguments: {},
          };
          state = { contentIndex: this.message.content.length, block, buffer: "" };
          this.message.content.push(block);
          this.toolStates.set(index, state);
          events.push({
            type: "toolcall_start",
            contentIndex: state.contentIndex,
            partial: this.message,
          });
        }
        if (state.block.id.length === 0 && typeof rawCall.id === "string")
          state.block.id = rawCall.id;
        if (state.block.name.length === 0 && fn && typeof fn.name === "string")
          state.block.name = fn.name;
        const argumentsText =
          fn && typeof fn.arguments === "string"
            ? fn.arguments
            : fn && isPlainObject(fn.arguments)
              ? JSON.stringify(fn.arguments)
              : "";
        if (argumentsText.length > 0) {
          state.buffer += argumentsText;
          events.push({
            type: "toolcall_delta",
            contentIndex: state.contentIndex,
            delta: argumentsText,
            partial: this.message,
          });
        }
      }
    }
    if (typeof choice.finish_reason === "string" && choice.finish_reason.length > 0) {
      this.finishReason = choice.finish_reason;
      const mapped = agentStopReason(choice.finish_reason);
      if (mapped.errorMessage !== undefined) this.errorMessage = mapped.errorMessage;
    }
    return events;
  }

  /** Ends the response: parses finished tool calls and emits `toolcall_end` plus `done`/`error`. */
  finish(): AssistantMessageEvent[] {
    if (this.finished) return [];
    this.finished = true;
    if (this.errorMessage !== null) return [this.fail("error", this.errorMessage)];
    if (this.finishReason === null) throw incompleteStream();
    if (this.message.content.length === 0) {
      throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeneratedText"));
    }
    const events: AssistantMessageEvent[] = [];
    for (const state of this.toolStates.values()) {
      Object.assign(state.block, parseToolCallArguments(state.buffer));
      events.push({
        type: "toolcall_end",
        contentIndex: state.contentIndex,
        toolCall: state.block,
        partial: this.message,
      });
    }
    const mapped = agentStopReason(this.finishReason);
    const reason: Extract<StopReason, "stop" | "length" | "toolUse"> =
      mapped.reason === "length" ? "length" : this.toolStates.size > 0 ? "toolUse" : "stop";
    this.message.stopReason = reason;
    events.push({ type: "done", reason, message: this.message });
    return events;
  }

  /** The terminal error event for a cancelled or failed request. */
  fail(reason: "aborted" | "error", errorMessage: string): AssistantMessageEvent {
    if (this.finished && this.message.stopReason !== "pending")
      return { type: "error", reason, error: this.message };
    this.finished = true;
    this.message.stopReason = reason;
    this.message.errorMessage = errorMessage;
    return { type: "error", reason, error: this.message };
  }

  private ensureText(): TextContent {
    if (!this.textBlock) {
      this.textBlock = { type: "text", text: "" };
      this.message.content.push(this.textBlock);
    }
    return this.textBlock;
  }

  private contentIndex(block: TextContent): number {
    return this.message.content.indexOf(block);
  }
}
