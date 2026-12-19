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

export interface TimelineTestStep {
  readonly id: string;
  readonly title: string;
}

export interface TimelineTestProgress {
  readonly unit: "section" | "sheet" | "slide" | "page";
  readonly completed: number;
  readonly total: number;
}

export interface TimelineRoundOptions {
  readonly uiLocale?: string;
  readonly id?: string;
}

/** Explicit Timeline create call for scripted provider rounds. */
export function timelineCreateRound(
  steps: readonly TimelineTestStep[],
  options: TimelineRoundOptions = {},
): HttpResponseLike {
  return toolRound([
    {
      id: options.id ?? "call-timeline-create",
      name: "timeline",
      args: {
        action: "create",
        uiLocale: options.uiLocale ?? "en",
        steps,
      },
    },
  ]);
}

/** Explicit Timeline activation for the next pending step. */
export function timelineActivateRound(
  stepId: string,
  extra: {
    readonly note?: string;
    readonly progress?: TimelineTestProgress;
  } & TimelineRoundOptions = {},
): HttpResponseLike {
  return toolRound([
    {
      id: extra.id ?? `call-timeline-start-${stepId}`,
      name: "timeline",
      args: {
        action: "update",
        uiLocale: extra.uiLocale ?? "en",
        stepId,
        status: "in_progress",
        ...(extra.note !== undefined ? { note: extra.note } : {}),
        ...(extra.progress !== undefined ? { progress: extra.progress } : {}),
      },
    },
  ]);
}

/** Timeline update for notes, counts, or an explicit status change. */
export function timelineUpdateRound(
  stepId: string,
  patch: {
    readonly status?: "in_progress" | "completed";
    readonly note?: string;
    readonly progress?: TimelineTestProgress;
  } & TimelineRoundOptions,
): HttpResponseLike {
  return toolRound([
    {
      id: patch.id ?? `call-timeline-update-${stepId}`,
      name: "timeline",
      args: {
        action: "update",
        uiLocale: patch.uiLocale ?? "en",
        stepId,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.note !== undefined ? { note: patch.note } : {}),
        ...(patch.progress !== undefined ? { progress: patch.progress } : {}),
      },
    },
  ]);
}

export function timelineCompleteRound(
  stepId: string,
  options: TimelineRoundOptions = {},
): HttpResponseLike {
  return timelineUpdateRound(stepId, { status: "completed", ...options });
}

/** One accepted single-step plan and its activation before work rounds. */
export function singleStepTimelineRounds(
  stepId = "work",
  title = "Translate and validate the document",
  options: TimelineRoundOptions = {},
): HttpResponseLike[] {
  return [
    timelineCreateRound([{ id: stepId, title }], options),
    timelineActivateRound(stepId, options),
  ];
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

/** Scripted provider requests with one explicit accepted single-step plan and activation. */
export function scriptedPlannedFetch(
  responses: readonly HttpResponseLike[],
  options: { readonly stepId?: string; readonly title?: string; readonly uiLocale?: string } = {},
): ReturnType<typeof scriptedFetch> {
  return scriptedFetch([
    ...singleStepTimelineRounds(
      options.stepId ?? "work",
      options.title ?? "Translate and validate the document",
      options,
    ),
    ...responses,
  ]);
}

/** Step-callback variant with one explicit accepted single-step plan and activation. */
export function scriptedPlannedFetchSteps(
  steps: Array<HttpResponseLike | ((requests: CapturedRequest[]) => HttpResponseLike)>,
  options: { readonly stepId?: string; readonly title?: string; readonly uiLocale?: string } = {},
): ReturnType<typeof scriptedFetchSteps> {
  return scriptedFetchSteps([
    ...singleStepTimelineRounds(
      options.stepId ?? "work",
      options.title ?? "Translate and validate the document",
      options,
    ),
    ...steps,
  ]);
}
