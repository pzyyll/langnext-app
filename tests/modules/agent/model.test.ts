import {
  getSupportedThinkingLevels,
  type AssistantMessage,
  type Message,
  type Tool,
  type Usage,
} from "@earendil-works/pi-ai";
import { expect, test } from "nsh/test";
import { t } from "nsh/i18n";
import { initializeAiModules } from "../../../src/app/ai-setup";
import type { FetchLike, HttpResponseLike } from "../../../src/services/http";
import { logLevel, setLogLevel } from "../../../src/services/log";
import { createAiClient } from "../../../src/modules/ai/runtime/client";
import type { ModelFacts } from "../../../src/modules/ai/contracts/model";
import { createJsonHttpClient } from "../../../src/modules/ai/runtime/http";
import { createAiRegistry } from "../../../src/modules/ai/runtime/registry";
import { createAgentModel } from "../../../src/modules/agent/model";
import { resolvePiModel } from "../../../src/modules/ai/runtime/pi-model";

initializeAiModules();

const CREDENTIAL = "CREDENTIAL-agent-private";
const SOURCE = "SOURCE-agent-private";
const TRANSLATION = "TRANSLATION-agent-private";
const REMOTE_ERROR = "REMOTE-ERROR-agent-private";
const ARGUMENTS = "ARGUMENTS-agent-private";
const SENSITIVE_ROUTE = "SENSITIVE-agent-route";
const BASE_URL = `https://agent-private.example.test/${SENSITIVE_ROUTE}/v1`;

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const TEXT_TOOL: Tool = {
  name: "translate_segment",
  description: "Translate one authorized segment",
  parameters: {
    type: "object",
    properties: { segmentId: { type: "string" } },
    required: ["segmentId"],
    additionalProperties: false,
  },
};

function userMessage(text: string): Message {
  return { role: "user", content: text, timestamp: 1 };
}

function sseResponse(payloads: readonly string[]): HttpResponseLike {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    text: async () => payloads.join("\n"),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const payload of payloads) controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        controller.close();
      },
    }),
  };
}

function namedSseResponse(events: Array<Record<string, unknown>>): HttpResponseLike {
  const newline = String.fromCharCode(10);
  const raw = events
    .map(
      (event) => `event: ${event.type}${newline}data: ${JSON.stringify(event)}${newline}${newline}`,
    )
    .join("");
  return {
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(raw));
        controller.close();
      },
    }),
  };
}

function geminiSseResponse(events: Array<Record<string, unknown>>): HttpResponseLike {
  return sseResponse(events.map((event) => JSON.stringify(event)));
}
function errorResponse(status: number, body: unknown): HttpResponseLike {
  return {
    ok: false,
    status,
    headers: { get: () => "application/json" },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function captureLogs(): { readonly text: string; restore: () => void } {
  const previousLevel = logLevel();
  setLogLevel("info");
  const calls: unknown[][] = [];
  const methods = console as unknown as Record<
    "debug" | "info" | "warn" | "error",
    (...data: unknown[]) => void
  >;
  const originals = new Map<string, (...data: unknown[]) => void>();
  for (const level of ["debug", "info", "warn", "error"] as const) {
    originals.set(level, methods[level]);
    methods[level] = (...data: unknown[]) => calls.push(data);
  }
  return {
    get text() {
      return calls
        .map((call) =>
          call
            .map((value) =>
              value instanceof Error
                ? `${value.name}: ${value.message}`
                : typeof value === "string"
                  ? value
                  : JSON.stringify(value),
            )
            .join(" "),
        )
        .join("\n");
    },
    restore: () => {
      for (const [level, original] of originals) methods[level as "debug"] = original;
      setLogLevel(previousLevel);
    },
  };
}

function harness(
  respond: FetchLike,
  options: {
    timeoutMs?: number;
    api?: "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";
  } = {},
): {
  agent: ReturnType<typeof createAgentModel>;
  requests: Array<{ url: string; body?: string; headers: Record<string, string> }>;
} {
  const requests: Array<{ url: string; body?: string; headers: Record<string, string> }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    requests.push({
      url,
      body: typeof init.body === "string" ? init.body : undefined,
      headers: Object.fromEntries(new Headers(init.headers as HeadersInit).entries()),
    });
    return respond(url, init);
  };
  return {
    agent: createAgentModel({
      providerTypeId:
        options.api === "anthropic-messages"
          ? "anthropic"
          : options.api === "google-generative-ai"
            ? "custom"
            : "openai",
      api: options.api ?? "openai-completions",
      baseUrl: BASE_URL,
      credential: CREDENTIAL,
      modelId: "agent-model",
      fetchImpl,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    }),
    requests,
  };
}

async function collect(
  stream: ReturnType<ReturnType<typeof createAgentModel>["models"]["streamSimple"]>,
) {
  const events = [];
  for await (const event of stream) events.push(event);
  return { events, message: await stream.result() };
}

test("agent model: assembles one tool call split across SSE events", async () => {
  const args = JSON.stringify({ segmentId: "seg-1" });
  const { agent, requests } = harness(async () =>
    sseResponse([
      JSON.stringify({ choices: [{ delta: { role: "assistant", content: "" } }] }),
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-abc",
                  type: "function",
                  function: { name: "translate_segment", arguments: args.slice(0, 5) },
                },
              ],
            },
          },
        ],
      }),
      JSON.stringify({
        choices: [
          { delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] } },
        ],
      }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
      JSON.stringify({ usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } }),
      "[DONE]",
    ]),
  );

  const { events, message } = await collect(
    agent.models.streamSimple(agent.model, { messages: [userMessage(SOURCE)], tools: [TEXT_TOOL] }),
  );

  const ends = events.filter((event) => event.type === "toolcall_end");
  expect(ends).toHaveLength(1);
  const end = ends[0];
  if (end?.type !== "toolcall_end") throw new Error("no tool call end");
  expect(end.toolCall).toEqual({
    type: "toolCall",
    id: "call-abc",
    name: "translate_segment",
    arguments: { segmentId: "seg-1" },
  });
  expect(message.stopReason).toBe("toolUse");
  expect(message.content).toEqual([
    {
      type: "toolCall",
      id: "call-abc",
      name: "translate_segment",
      arguments: { segmentId: "seg-1" },
    },
  ]);
  expect(message.usage).toMatchObject({ input: 12, output: 4, totalTokens: 16 });

  const body = JSON.parse(requests[0]!.body!) as Record<string, unknown>;
  expect(body.model).toBe("agent-model");
  expect(body.stream).toBe(true);
  expect(body.messages).toEqual([{ role: "user", content: SOURCE }]);
  expect(body.tools).toEqual([
    {
      type: "function",
      function: {
        name: TEXT_TOOL.name,
        description: TEXT_TOOL.description,
        parameters: TEXT_TOOL.parameters,
      },
    },
  ]);
  expect(body.reasoning_effort).toBeUndefined();
  expect(body.reasoning).toBeUndefined();
  expect(body.thinking).toBeUndefined();
  expect(body.enable_thinking).toBeUndefined();
  expect(requests[0]!.headers.authorization).toBe(`Bearer ${CREDENTIAL}`);
  expect(JSON.stringify(agent.model)).not.toContain(CREDENTIAL);
});

test("agent model: returns the tool result to the next request by call id", async () => {
  const { agent, requests } = harness(async () =>
    sseResponse([
      JSON.stringify({ choices: [{ delta: { content: TRANSLATION } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
      JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }),
      "[DONE]",
    ]),
  );

  const toolCall = {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "call-1",
        name: "translate_segment",
        arguments: { segmentId: "seg-1" },
      },
    ],
    api: "openai-completions",
    provider: "langnext",
    model: "agent-model",
    usage: EMPTY_USAGE,
    stopReason: "toolUse",
    timestamp: 2,
  } as AssistantMessage;
  const toolResult: Message = {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "translate_segment",
    content: [{ type: "text", text: TRANSLATION }],
    isError: false,
    timestamp: 3,
  };

  const { message } = await collect(
    agent.models.streamSimple(agent.model, {
      messages: [userMessage(SOURCE), toolCall, toolResult],
      tools: [TEXT_TOOL],
    }),
  );

  expect(message.stopReason).toBe("stop");
  expect(message.content).toEqual([{ type: "text", text: TRANSLATION }]);
  expect(message.usage).toMatchObject({ input: 10, output: 3, totalTokens: 13 });

  const body = JSON.parse(requests[0]!.body!) as Record<string, unknown>;
  expect(body.messages).toEqual([
    { role: "user", content: SOURCE },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call-1",
          type: "function",
          function: {
            name: "translate_segment",
            arguments: JSON.stringify({ segmentId: "seg-1" }),
          },
        },
      ],
    },
    { role: "tool", tool_call_id: "call-1", content: TRANSLATION },
  ]);
  expect(body.reasoning_effort).toBeUndefined();
  expect(body.reasoning).toBeUndefined();
  expect(body.thinking).toBeUndefined();
  expect(body.enable_thinking).toBeUndefined();
});

test("agent model: malformed tool arguments are reported only after the call ends", async () => {
  const { agent } = harness(async () =>
    sseResponse([
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call-broken",
                  type: "function",
                  function: { name: "translate_segment", arguments: '{"segmentId":' },
                },
              ],
            },
          },
        ],
      }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
      "[DONE]",
    ]),
  );

  const { events, message } = await collect(
    agent.models.streamSimple(agent.model, { messages: [userMessage(SOURCE)] }),
  );
  const ends = events.filter((event) => event.type === "toolcall_end");
  expect(ends).toHaveLength(1);
  const end = ends[0];
  if (end?.type !== "toolcall_end") throw new Error("no tool call end");
  expect(end.toolCall.arguments).toEqual({});
  expect(typeof end.toolCall.argumentsError).toBe("string");
  expect(message.stopReason).toBe("toolUse");
});

test("agent model: an aborted signal ends the stream without a request", async () => {
  const { agent, requests } = harness(async () => sseResponse(["[DONE]"]));
  const controller = new AbortController();
  controller.abort();
  const { message } = await collect(
    agent.models.streamSimple(
      agent.model,
      { messages: [userMessage(SOURCE)] },
      { signal: controller.signal },
    ),
  );
  expect(message.stopReason).toBe("aborted");
  expect(requests).toHaveLength(0);
});

test("agent model: a request timeout ends the stream with an error", async () => {
  const { agent } = harness(() => new Promise(() => {}), { timeoutMs: 10 });
  const { message } = await collect(
    agent.models.streamSimple(agent.model, { messages: [userMessage(SOURCE)] }),
  );
  expect(message.stopReason).toBe("error");
  expect(message.errorMessage).toBe(`${t("protocol.error.timeout")} [timeout]`);
});

test("agent model: a remote error is reported without its body", async () => {
  const logs = captureLogs();
  try {
    const { agent } = harness(async () => errorResponse(503, { error: { message: REMOTE_ERROR } }));
    const { message } = await collect(
      agent.models.streamSimple(agent.model, { messages: [userMessage(SOURCE)] }),
    );
    expect(message.stopReason).toBe("error");
    expect(message.errorMessage).not.toContain(REMOTE_ERROR);
    expect(logs.text).not.toContain(REMOTE_ERROR);
    expect(logs.text).not.toContain(SOURCE);
    expect(logs.text).not.toContain(CREDENTIAL);
    expect(logs.text).not.toContain(SENSITIVE_ROUTE);
  } finally {
    logs.restore();
  }
});

test("agent model: the request and its logs carry no private payload", async () => {
  const logs = captureLogs();
  try {
    const { agent, requests } = harness(async () =>
      sseResponse([
        JSON.stringify({ choices: [{ delta: { content: TRANSLATION } }] }),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
        "[DONE]",
      ]),
    );
    const assistant: Message = {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call-private",
          name: "translate_segment",
          arguments: { segmentId: ARGUMENTS },
        },
      ],
      api: "openai-completions",
      provider: "langnext",
      model: "agent-model",
      usage: EMPTY_USAGE,
      stopReason: "toolUse",
      timestamp: 2,
    };
    const result: Message = {
      role: "toolResult",
      toolCallId: "call-private",
      toolName: "translate_segment",
      content: [{ type: "text", text: TRANSLATION }],
      isError: false,
      timestamp: 3,
    };
    const { message } = await collect(
      agent.models.streamSimple(agent.model, {
        messages: [userMessage(SOURCE), assistant, result],
      }),
    );
    expect(message.stopReason).toBe("stop");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toContain(SOURCE);
    expect(requests[0]!.body).toContain(ARGUMENTS);
    expect(requests[0]!.body).toContain(TRANSLATION);
    expect(requests[0]!.headers.authorization).toContain(CREDENTIAL);
    for (const marker of [SOURCE, TRANSLATION, ARGUMENTS, CREDENTIAL, SENSITIVE_ROUTE]) {
      expect(logs.text).not.toContain(marker);
    }
  } finally {
    logs.restore();
  }
});

test("agent model: an unsupported protocol is rejected", () => {
  expect(() =>
    createAgentModel({
      providerTypeId: "anthropic",
      api: "openai-completions",
      baseUrl: BASE_URL,
      credential: CREDENTIAL,
      modelId: "agent-model",
    }),
  ).toThrow(t("models.error.unsupportedProtocol"));

  expect(() =>
    createAgentModel({
      providerTypeId: "gemini",
      api: "gemini-interactions",
      baseUrl: null,
      credential: CREDENTIAL,
      modelId: "gemini-3.8-flash",
      fetchImpl: async () => {
        throw new Error("must not send");
      },
    }),
  ).toThrow(t("models.error.unsupportedProtocol"));

  expect(() =>
    createAgentModel({
      providerTypeId: "custom",
      api: "google-interactions",
      baseUrl: BASE_URL,
      credential: CREDENTIAL,
      modelId: "gemini-3.8-flash",
      fetchImpl: async () => {
        throw new Error("must not send");
      },
    }),
  ).toThrow(t("models.error.unsupportedProtocol"));
});
test("agent model: the Agent and AiClient share one channel target and credential", async () => {
  const requests: Array<{ url: string; authorization: string }> = [];
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "custom",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: BASE_URL,
    catalogProviderId: null,
  });
  const fetchImpl: FetchLike = async (url, init) => {
    requests.push({
      url,
      authorization: new Headers(init.headers as HeadersInit).get("authorization") ?? "",
    });
    return sseResponse([
      JSON.stringify({
        id: "1",
        object: "chat.completion.chunk",
        created: 1,
        model: "agent-model",
        choices: [{ index: 0, delta: { role: "assistant", content: "Hi" }, finish_reason: "stop" }],
      }),
      "[DONE]",
    ]);
  };
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({ fetchImpl }),
    fetchImpl,
  });
  const agent = createAgentModel({
    providerTypeId: "custom",
    api: "openai-completions",
    baseUrl: BASE_URL,
    credential: CREDENTIAL,
    modelId: "agent-model",
    fetchImpl,
  });

  const text = await client.generateText(
    {
      providerTypeId: "custom",
      api: "openai-completions",
      baseUrl: BASE_URL,
      credential: CREDENTIAL,
    },
    { modelId: "agent-model", system: "", user: SOURCE },
  );
  const { message } = await collect(
    agent.models.streamSimple(agent.model, { messages: [userMessage(SOURCE)] }),
  );

  expect(text).toBe("Hi");
  expect(message.stopReason).toBe("stop");
  expect(requests).toHaveLength(2);
  expect(requests[0]!.url).toBe(requests[1]!.url);
  expect(requests[0]!.authorization).toBe(`Bearer ${CREDENTIAL}`);
  expect(requests[1]!.authorization).toBe(`Bearer ${CREDENTIAL}`);
});
test("agent model: an OpenAI Responses tool call runs through Pi", async () => {
  const args = JSON.stringify({ segmentId: "seg-1" });
  const toolItem = {
    id: "fc_1",
    type: "function_call",
    call_id: "call-1",
    name: "translate_segment",
    arguments: args,
  };
  const { agent, requests } = harness(
    async () =>
      namedSseResponse([
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { ...toolItem, arguments: "" },
        },
        {
          type: "response.function_call_arguments.delta",
          output_index: 0,
          delta: args,
        },
        { type: "response.output_item.done", output_index: 0, item: toolItem },
        {
          type: "response.completed",
          response: {
            id: "resp_1",
            status: "completed",
            output: [toolItem],
            usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
          },
        },
      ]),
    { api: "openai-responses" },
  );

  const { events, message } = await collect(
    agent.models.streamSimple(agent.model, {
      messages: [userMessage(SOURCE)],
      tools: [TEXT_TOOL],
    }),
  );
  const end = events.find((event) => event.type === "toolcall_end");
  if (end?.type !== "toolcall_end") throw new Error("no tool call end");
  expect(end.toolCall.name).toBe("translate_segment");
  expect(end.toolCall.arguments).toEqual({ segmentId: "seg-1" });
  expect(message.stopReason).toBe("toolUse");
  expect(requests[0]!.url).toBe(`${BASE_URL}/responses`);
  expect(JSON.parse(requests[0]!.body!)).toMatchObject({ stream: true });
});
test("agent model: an Anthropic tool call runs through Pi", async () => {
  const args = JSON.stringify({ segmentId: "seg-1" });
  const { agent, requests } = harness(
    async () =>
      namedSseResponse([
        {
          type: "message_start",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "agent-model",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "toolu_1", name: "translate_segment", input: {} },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: args },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "tool_use", stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ]),
    { api: "anthropic-messages" },
  );

  const { events, message } = await collect(
    agent.models.streamSimple(agent.model, {
      messages: [userMessage(SOURCE)],
      tools: [TEXT_TOOL],
    }),
  );
  const end = events.find((event) => event.type === "toolcall_end");
  if (end?.type !== "toolcall_end") throw new Error("no tool call end");
  expect(end.toolCall.name).toBe("translate_segment");
  expect(end.toolCall.arguments).toEqual({ segmentId: "seg-1" });
  expect(message.stopReason).toBe("toolUse");
  expect(requests[0]!.url).toContain("/v1/messages");
  expect(new Headers(requests[0]!.headers as HeadersInit).get("anthropic-version")).toBeTruthy();
});
test("agent model: a Gemini v1beta tool call runs through Pi", async () => {
  const { agent, requests } = harness(
    async () =>
      geminiSseResponse([
        {
          candidates: [
            {
              content: {
                parts: [
                  { functionCall: { name: "translate_segment", args: { segmentId: "seg-1" } } },
                ],
                role: "model",
              },
              index: 0,
            },
          ],
        },
        {
          candidates: [
            {
              content: { parts: [], role: "model" },
              finishReason: "STOP",
              index: 0,
            },
          ],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
        },
      ]),
    { api: "google-generative-ai" },
  );

  const { events, message } = await collect(
    agent.models.streamSimple(agent.model, {
      messages: [userMessage(SOURCE)],
      tools: [TEXT_TOOL],
    }),
  );
  const end = events.find((event) => event.type === "toolcall_end");
  if (end?.type !== "toolcall_end") throw new Error("no tool call end");
  expect(end.toolCall.name).toBe("translate_segment");
  expect(end.toolCall.arguments).toEqual({ segmentId: "seg-1" });
  expect(message.stopReason).toBe("toolUse");
  expect(requests[0]!.url).toContain("/v1beta/models/agent-model:streamGenerateContent");
});

test("agent model: shares official Pi facts with ordinary generation", () => {
  const regular = resolvePiModel({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk-agent-facts",
    modelId: "gpt-4.1",
  });
  const agent = createAgentModel({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk-agent-facts",
    modelId: "gpt-4.1",
  });
  expect(agent.model.provider).toBe(regular.model.provider);
  expect(agent.model.api).toBe(regular.model.api);
  expect(agent.model.contextWindow).toBe(regular.model.contextWindow);
  expect(agent.model.maxTokens).toBe(regular.model.maxTokens);
  expect(agent.model.input).toEqual(regular.model.input);
  expect(agent.model.contextWindow).toBe(1_047_576);
  expect(agent.model.maxTokens).toBe(32_768);
});

test("agent model: consumes the same executable thinking map as ordinary generation", () => {
  const cases = [
    {
      modelId: "gpt-5.2",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: 200_000,
        maxTokens: 16_384,
        reasoning: true,
        thinkingLevels: ["off", "minimal", "medium", "high", "xhigh"],
        thinkingLevelMap: {
          off: "none",
          minimal: "",
          medium: "high",
          high: "max",
          xhigh: "xhigh",
        },
      } satisfies ModelFacts,
      expectedLevels: ["off", "medium", "xhigh"],
    },
    {
      modelId: "gpt-5",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: 200_000,
        maxTokens: 16_384,
        reasoning: true,
        thinkingLevels: ["off", "minimal", "medium", "high"],
        thinkingLevelMap: {
          off: "none",
          minimal: "",
          medium: "high",
          high: "xhigh",
        },
      } satisfies ModelFacts,
      expectedLevels: ["minimal", "medium"],
    },
  ];

  for (const item of cases) {
    const regular = resolvePiModel({
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-agent-thinking",
      modelId: item.modelId,
      modelFacts: item.modelFacts,
    });
    const agent = createAgentModel({
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: null,
      credential: "sk-agent-thinking",
      modelId: item.modelId,
      modelFacts: item.modelFacts,
    });
    expect(agent.model.thinkingLevelMap).toEqual(regular.model.thinkingLevelMap);
    expect(getSupportedThinkingLevels(agent.model)).toEqual(item.expectedLevels);
    expect(regular.levels).toEqual(item.expectedLevels);
  }
});

test("agent model: unknown input stays text and explicit capability overrides win", () => {
  const textOnly = createAgentModel({
    providerTypeId: "deepseek",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-text",
    modelId: "deepseek-v4-pro",
  });
  expect(textOnly.model.input).toEqual(["text"]);

  const overridden = createAgentModel({
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: null,
    credential: "sk-image",
    modelId: "gpt-4.1",
    modelFacts: {
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 500_000,
      maxTokens: 20_000,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  });
  expect(overridden.model.input).toEqual(["text"]);
  expect(overridden.model.contextWindow).toBe(500_000);
  expect(overridden.model.maxTokens).toBe(20_000);
});

test("agent model: official Anthropic sends each saved maxTokens without cross-instance leakage", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
  const respond: FetchLike = async (url, init) => {
    requests.push({
      url,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      headers: new Headers(init.headers),
    });
    return namedSseResponse([
      {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-haiku-4-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ]);
  };
  const make = (maxTokens: number) =>
    createAgentModel({
      providerTypeId: "anthropic",
      api: "anthropic-messages",
      baseUrl: null,
      credential: "sk-ant",
      modelId: "claude-haiku-4-5",
      modelFacts: {
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: 12_000,
        maxTokens,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
      },
      fetchImpl: respond,
    });
  const first = make(512);
  const second = make(256);
  for (const agent of [first, second, first]) {
    const message = await agent.models
      .streamSimple(agent.model, { messages: [userMessage(SOURCE)] })
      .result();
    expect(message.stopReason).toBe("stop");
  }
  expect(requests).toHaveLength(3);
  expect(requests.map((request) => request.body.max_tokens)).toEqual([512, 256, 512]);
  for (const request of requests) {
    expect(request.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request.headers.get("anthropic-version")).toBe("2026-10-21");
    expect(request.body.thinking).toBeUndefined();
    expect(request.body.output_config).toBeUndefined();
  }
});

test("agent model: official Anthropic with saved null limits sends technical fallback 8192 even if top-level limits are passed", async () => {
  const requests: Array<{ body: Record<string, unknown> }> = [];
  const agent = createAgentModel({
    providerTypeId: "anthropic",
    api: "anthropic-messages",
    baseUrl: null,
    credential: "sk-ant",
    modelId: "claude-haiku-4-5",
    contextWindow: 50_000,
    maxTokens: 999,
    modelFacts: {
      capabilities: { text: true, image: true, pdf: false, video: false },
      contextLimit: null,
      maxTokens: null,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
    fetchImpl: async (_url, init) => {
      requests.push({ body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return namedSseResponse([
        {
          type: "message_start",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-haiku-4-5",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ]);
    },
  });
  expect(agent.model.contextWindow).toBe(128_000);
  expect(agent.model.maxTokens).toBe(8_192);
  const message = await agent.models
    .streamSimple(agent.model, { messages: [userMessage(SOURCE)] })
    .result();
  expect(message.stopReason).toBe("stop");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.body.max_tokens).toBe(8_192);
});

test("agent model: supported protocol IDs match Pi model.api directly", () => {
  for (const api of [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "google-generative-ai",
  ] as const) {
    const { agent } = harness(async () => sseResponse(["[DONE]"]), { api });
    expect(agent.model.api).toBe(api);
  }
});

test("agent model: OpenCode Go forwards task sessionId or caller sessionId on official root and omits it on custom root", async () => {
  const seen: Array<{ url: string; session: string | null; trace: string | null }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const headers = new Headers(init.headers as HeadersInit);
    seen.push({
      url,
      session: headers.get("x-opencode-session"),
      trace: headers.get("x-caller-trace"),
    });
    return sseResponse([
      JSON.stringify({ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]);
  };
  const callerHeaders = {
    "X-OpenCode-Session": "spoofed-session",
    "X-Caller-Trace": "trace-keep",
  };

  const explicitAgent = createAgentModel({
    providerTypeId: "opencode-go",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-go-agent",
    modelId: "deepseek-v4.1-flash",
    sessionId: "task-go-session",
    fetchImpl,
  });
  await explicitAgent.models
    .stream(
      explicitAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();
  await explicitAgent.models
    .streamSimple(
      explicitAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();

  const callerAgent = createAgentModel({
    providerTypeId: "opencode-go",
    api: "openai-completions",
    baseUrl: null,
    credential: "sk-go-agent",
    modelId: "deepseek-v4.1-flash",
    fetchImpl,
  });
  await callerAgent.models
    .stream(
      callerAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();
  await callerAgent.models
    .streamSimple(
      callerAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();

  const customRootAgent = createAgentModel({
    providerTypeId: "opencode-go",
    api: "openai-completions",
    baseUrl: "https://relay.example.test/go",
    credential: "sk-go-agent",
    modelId: "deepseek-v4.1-flash",
    sessionId: "task-go-session",
    fetchImpl,
  });
  await customRootAgent.models
    .stream(
      customRootAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();
  await customRootAgent.models
    .streamSimple(
      customRootAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();

  const openaiAgent = createAgentModel({
    providerTypeId: "openai",
    api: "openai-completions",
    baseUrl: "https://ordinary.example.test/v1",
    credential: "sk-openai-agent",
    modelId: "gpt-4.1-mini",
    fetchImpl,
  });
  await openaiAgent.models
    .stream(
      openaiAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();
  await openaiAgent.models
    .streamSimple(
      openaiAgent.model,
      { messages: [userMessage(SOURCE)] },
      { sessionId: "harness-internal-id", headers: callerHeaders },
    )
    .result();

  expect(callerHeaders).toEqual({
    "X-OpenCode-Session": "spoofed-session",
    "X-Caller-Trace": "trace-keep",
  });
  expect(seen).toEqual([
    {
      url: "https://opencode.ai/inference/go/openai/v1/chat/completions",
      session: "task-go-session",
      trace: "trace-keep",
    },
    {
      url: "https://opencode.ai/inference/go/openai/v1/chat/completions",
      session: "task-go-session",
      trace: "trace-keep",
    },
    {
      url: "https://opencode.ai/inference/go/openai/v1/chat/completions",
      session: "harness-internal-id",
      trace: "trace-keep",
    },
    {
      url: "https://opencode.ai/inference/go/openai/v1/chat/completions",
      session: "harness-internal-id",
      trace: "trace-keep",
    },
    {
      url: "https://relay.example.test/go/openai/v1/chat/completions",
      session: null,
      trace: "trace-keep",
    },
    {
      url: "https://relay.example.test/go/openai/v1/chat/completions",
      session: null,
      trace: "trace-keep",
    },
    {
      url: "https://ordinary.example.test/v1/chat/completions",
      session: null,
      trace: "trace-keep",
    },
    {
      url: "https://ordinary.example.test/v1/chat/completions",
      session: null,
      trace: "trace-keep",
    },
  ]);
});
