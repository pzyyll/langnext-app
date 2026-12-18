import type { HttpRequestInit, HttpResponseLike } from "../../../../../src/services/http";

export function lastToolJson(request: CapturedRequest | undefined): Record<string, unknown> {
  const contents = toolContentsFor(request);
  const last = contents.at(-1) ?? "{}";
  try {
    return JSON.parse(last) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export interface CapturedRequest {
  url: string;
  body: string | undefined;
}

export interface ScriptedToolCall {
  id: string;
  name: string;
  args: unknown;
}

export function sseResponse(payloads: readonly string[]): HttpResponseLike {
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

export function toolRound(calls: readonly ScriptedToolCall[]): HttpResponseLike {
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

export function answerRound(text = "done"): HttpResponseLike {
  return sseResponse([
    JSON.stringify({ choices: [{ delta: { content: text } }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ]);
}

export function scriptedFetch(responses: readonly HttpResponseLike[]): {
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

export function toolContentsFor(request: CapturedRequest | undefined): string[] {
  const body = JSON.parse(request?.body ?? "{}") as {
    messages?: Array<{ role?: string; content?: unknown }>;
  };
  return (body.messages ?? [])
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
}

export function scriptedFetchSteps(
  steps: Array<HttpResponseLike | ((requests: CapturedRequest[]) => HttpResponseLike)>,
): {
  requests: CapturedRequest[];
  fetchImpl: (url: string, init: HttpRequestInit) => Promise<HttpResponseLike>;
} {
  const requests: CapturedRequest[] = [];
  return {
    requests,
    fetchImpl: async (url, init) => {
      requests.push({ url, body: typeof init.body === "string" ? init.body : undefined });
      const step = steps[Math.min(requests.length - 1, steps.length - 1)]!;
      return typeof step === "function" ? step(requests) : step;
    },
  };
}
