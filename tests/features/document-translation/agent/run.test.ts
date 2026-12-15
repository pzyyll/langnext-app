import { LocalDocumentNative } from "langnext-native";
import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import type { LanguageId } from "../../../../src/framework/languages";
import type { HttpRequestInit, HttpResponseLike } from "../../../../src/services/http";
import type { TranslationPreset } from "../../../../src/features/presets/types";
import { runDocumentAgent } from "../../../../src/features/document-translation/agent/run";

initializeAiModules();

const MODEL_BASE_URL = "https://model.example.test/v1";
const PRESET_URL = "https://preset.example.test/translate";
const FIRST_PARAGRAPH = "The first paragraph mentions the sun.";
const SECOND_PARAGRAPH = "The second paragraph stays private.";
const TXT = `${FIRST_PARAGRAPH}\n\n${SECOND_PARAGRAPH}\n`;
const TRANSLATION = "第一段提到了太阳。";

const preset: TranslationPreset = {
  id: "preset-agent",
  name: "Agent preset",
  enabled: true,
  createdAt: "2026-12-12T00:00:00.000Z",
  updatedAt: "2026-12-12T00:00:00.000Z",
  engine: { kind: "deeplx", endpointUrl: PRESET_URL, credentialRef: null },
};

interface CapturedRequest {
  url: string;
  body: string | undefined;
  headers: Record<string, string>;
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

function jsonResponse(value: unknown): HttpResponseLike {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => value,
    text: async () => JSON.stringify(value),
  };
}

function toolRound(segmentId: string, callId = "call-s1"): HttpResponseLike {
  const args = JSON.stringify({ segmentId });
  return sseResponse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name: "translate_segment", arguments: args },
              },
            ],
          },
        },
      ],
    }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    "[DONE]",
  ]);
}

function answerRound(text = "done"): HttpResponseLike {
  return sseResponse([
    JSON.stringify({ choices: [{ delta: { content: text } }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ]);
}

function installBoundary(
  modelResponses: readonly HttpResponseLike[],
  presetResponse: HttpResponseLike,
  onModelRequest?: () => void,
): {
  modelRequests: CapturedRequest[];
  presetRequests: CapturedRequest[];
  restore: () => void;
} {
  const modelRequests: CapturedRequest[] = [];
  const presetRequests: CapturedRequest[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: HttpRequestInit) => {
    const captured: CapturedRequest = {
      url,
      body: typeof init.body === "string" ? init.body : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    if (url.startsWith("https://model.example.test/")) {
      modelRequests.push(captured);
      onModelRequest?.();
      const index = Math.min(modelRequests.length - 1, modelResponses.length - 1);
      return modelResponses[index]!;
    }
    if (url.startsWith("https://preset.example.test/")) {
      presetRequests.push(captured);
      return presetResponse;
    }
    throw new Error(`unexpected request ${url}`);
  }) as unknown as typeof fetch;
  return {
    modelRequests,
    presetRequests,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function agentInput(authorized: readonly string[]) {
  return {
    name: "sample.txt",
    bytes: new TextEncoder().encode(TXT),
    preset,
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    authorizedSegmentIds: authorized,
    model: {
      providerTypeId: "openai" as const,
      api: "openai-completions" as const,
      baseUrl: MODEL_BASE_URL,
      credential: "sk-agent-private",
      modelId: "agent-model",
    },
  };
}

test("document agent: translates only the authorized segment through the tool", async () => {
  const boundary = installBoundary(
    [toolRound("s1"), answerRound()],
    jsonResponse({ code: 200, data: TRANSLATION }),
  );
  try {
    const result = await runDocumentAgent(agentInput(["s1"]));
    expect(boundary.modelRequests).toHaveLength(2);
    const second = JSON.parse(boundary.modelRequests[1]!.body!) as {
      messages: Array<Record<string, unknown>>;
    };
    const toolMessages = second.messages.filter((message) => message.role === "tool");
    expect(toolMessages.map((message) => message.content)).toEqual([
      "Segment s1 was translated and committed.",
    ]);
    expect(boundary.presetRequests).toHaveLength(1);
    expect(result).toEqual({ ok: true, translations: [{ id: "s1", text: TRANSLATION }] });
    expect(boundary.modelRequests).toHaveLength(2);
    expect(boundary.presetRequests).toHaveLength(1);

    expect(boundary.modelRequests[0]!.body).not.toContain(FIRST_PARAGRAPH);
    expect(boundary.modelRequests[1]!.body).not.toContain(SECOND_PARAGRAPH);
    const toolMessage = second.messages.find((message) => message.role === "tool");
    expect(toolMessage?.tool_call_id).toBe("call-s1");

    expect(boundary.presetRequests[0]!.body).toContain(FIRST_PARAGRAPH);
    expect(boundary.presetRequests[0]!.body).not.toContain(SECOND_PARAGRAPH);
  } finally {
    boundary.restore();
  }
});

test("document agent: repeating a call for the same segment charges the preset once", async () => {
  const repeated = sseResponse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call-a",
                type: "function",
                function: {
                  name: "translate_segment",
                  arguments: JSON.stringify({ segmentId: "s1" }),
                },
              },
              {
                index: 1,
                id: "call-b",
                type: "function",
                function: {
                  name: "translate_segment",
                  arguments: JSON.stringify({ segmentId: "s1" }),
                },
              },
            ],
          },
        },
      ],
    }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    "[DONE]",
  ]);
  const boundary = installBoundary(
    [repeated, answerRound()],
    jsonResponse({ code: 200, data: TRANSLATION }),
  );
  try {
    const result = await runDocumentAgent(agentInput(["s1"]));
    expect(result).toEqual({ ok: true, translations: [{ id: "s1", text: TRANSLATION }] });
    expect(boundary.presetRequests).toHaveLength(1);
    expect(boundary.modelRequests).toHaveLength(2);
  } finally {
    boundary.restore();
  }
});

test("document agent: an unauthorized segment id never reaches the preset", async () => {
  const boundary = installBoundary(
    [toolRound("s2"), answerRound()],
    jsonResponse({ code: 200, data: TRANSLATION }),
  );
  try {
    const result = await runDocumentAgent(agentInput(["s1"]));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("incomplete");
    expect(boundary.presetRequests).toHaveLength(0);
    expect(boundary.modelRequests).toHaveLength(2);
  } finally {
    boundary.restore();
  }
});

test("document agent: cancelling the first model turn stops before any preset request", async () => {
  const controller = new AbortController();
  const boundary = installBoundary(
    [toolRound("s1"), answerRound()],
    jsonResponse({ code: 200, data: TRANSLATION }),
    () => {
      controller.abort();
    },
  );
  try {
    const result = await runDocumentAgent({ ...agentInput(["s1"]), signal: controller.signal });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.cancelled).toBe(true);
    expect(boundary.presetRequests).toHaveLength(0);
    expect(boundary.modelRequests).toHaveLength(1);
  } finally {
    boundary.restore();
  }
});

// Keeps the real native module in the test: the document is parsed before any request.
test("document agent: the real native parser yields the two source segments", async () => {
  const prepared = await LocalDocumentNative.prepare("sample.txt", new TextEncoder().encode(TXT));
  try {
    expect(prepared.status).toBe("ready");
    expect(prepared.segments?.map((segment) => segment.text)).toEqual([
      FIRST_PARAGRAPH,
      SECOND_PARAGRAPH,
    ]);
  } finally {
    if (prepared.handle != null) LocalDocumentNative.release(prepared.handle);
  }
});
