import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import type { LanguageId } from "../../../../src/framework/languages";
import type { HttpRequestInit, HttpResponseLike } from "../../../../src/services/http";
import { createAiDocumentAgentJob } from "../../../../src/features/document-translation/agent/ai-job";

initializeAiModules();

const MODEL_BASE_URL = "https://ai-job-model.example.test/v1";

interface CapturedRequest {
  url: string;
  body: string | undefined;
}

interface ScriptedToolCall {
  id: string;
  name: string;
  args: unknown;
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

function toolRound(calls: readonly ScriptedToolCall[]): HttpResponseLike {
  return sseResponse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: calls.map((call, index) => ({
              index,
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.args) },
            })),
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

function scriptedFetch(responses: readonly HttpResponseLike[]): {
  requests: CapturedRequest[];
  fetchImpl: (url: string, init: HttpRequestInit) => Promise<HttpResponseLike>;
} {
  const requests: CapturedRequest[] = [];
  return {
    requests,
    fetchImpl: async (url, init) => {
      requests.push({ url, body: typeof init.body === "string" ? init.body : undefined });
      const index = Math.min(requests.length - 1, responses.length - 1);
      return responses[index]!;
    },
  };
}

test("ai document job: translates one line into same-format TXT bytes", async () => {
  const boundary = scriptedFetch([
    toolRound([
      {
        id: "call-extract",
        name: "doc_extract",
        args: { lineRange: { start: 1, end: 1 } },
      },
    ]),
    toolRound([
      {
        id: "call-write",
        name: "workspace_file",
        args: { path: "out.txt", content: "太阳" },
      },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);

  const job = createAiDocumentAgentJob({
    name: "sun.txt",
    bytes: new TextEncoder().encode("Sun\nMoon\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
  });

  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(Array.from(result.bytes)).toEqual(Array.from(new TextEncoder().encode("太阳")));
  expect(result.format).toBe("txt");
  expect(result.targetLanguage).toBe("zh");

  expect(boundary.requests).toHaveLength(4);
  const first = JSON.parse(boundary.requests[0]!.body!) as {
    tools?: Array<{ function: { name: string } }>;
  };
  expect(first.tools?.map((tool) => tool.function.name).sort()).toEqual([
    "doc_extract",
    "doc_finalize",
    "workspace_file",
  ]);
  expect(boundary.requests[0]!.body).not.toContain("Sun");
  expect(boundary.requests[1]!.body).toContain("Sun");
  expect(boundary.requests[1]!.body).not.toContain("Moon");
});

function jobWith(responses: readonly HttpResponseLike[]) {
  const boundary = scriptedFetch(responses);
  const job = createAiDocumentAgentJob({
    name: "sun.txt",
    bytes: new TextEncoder().encode("Sun\nMoon\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
  });
  return { job, requests: boundary.requests };
}

test("ai document job: a reply without doc_finalize returns empty-response and no bytes", async () => {
  const { job, requests } = jobWith([answerRound("done")]);
  const result = await job.start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.cancelled).toBe(false);
  expect(result.code).toBe("empty-response");
  expect("bytes" in result).toBe(false);
  expect(requests).toHaveLength(1);
});

test("ai document job: whitespace-only final output is refused", async () => {
  const { job, requests } = jobWith([
    toolRound([
      { id: "call-write", name: "workspace_file", args: { path: "out.txt", content: " \n\t" } },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await job.start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.code).toBe("invalid-output");
  expect("bytes" in result).toBe(false);
  const toolMessageRequest = JSON.parse(requests[2]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  expect(JSON.stringify(toolMessageRequest.messages)).toContain("empty");
});

test("ai document job: the agent receives the validation error and corrects the draft", async () => {
  const { job, requests } = jobWith([
    toolRound([
      {
        id: "call-write-empty",
        name: "workspace_file",
        args: { path: "out.txt", content: " \n\t" },
      },
    ]),
    toolRound([
      {
        id: "call-finalize-empty",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    toolRound([
      { id: "call-write-good", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
    ]),
    toolRound([
      {
        id: "call-finalize-good",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(new TextDecoder().decode(result.bytes)).toBe("太阳");
  expect(requests).toHaveLength(5);
  const afterRejected = JSON.parse(requests[2]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  const rejectedOutputs = afterRejected.messages
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(rejectedOutputs.some((content) => content.includes("empty"))).toBe(true);
  const finalRequest = JSON.parse(requests[4]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  const finalOutputs = finalRequest.messages
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(finalOutputs.some((content) => content.includes('"ok":true'))).toBe(true);
});
