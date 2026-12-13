import { expect, test } from "nsh/test";
import { t } from "nsh/i18n";
import { initializeAiModules } from "../../../../app/ai-setup";
import type { FetchLike } from "../../../../services/http";
import { createAgentModel } from "../../../agent/model";
import { aiRegistry } from "../../runtime/registry";
import { createAiClient } from "../../runtime/client";
import { createJsonHttpClient } from "../../runtime/http";

initializeAiModules();

function eventResponse(events: string[]) {
  return {
    ok: true as const,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        const newline = String.fromCharCode(10);
        for (const event of events) {
          controller.enqueue(encoder.encode("data: " + event + newline + newline));
        }
        controller.close();
      },
    }),
  };
}

test("gemini Interactions Pi API sends one interactions request", async () => {
  const requests: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    requests.push({
      url,
      headers: new Headers(init.headers as HeadersInit),
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    return eventResponse([
      JSON.stringify({ event_type: "step.start", index: 0, step: { type: "model_output" } }),
      JSON.stringify({
        event_type: "step.delta",
        index: 0,
        delta: { type: "text", text: "Hello" },
      }),
      JSON.stringify({
        event_type: "interaction.completed",
        interaction: {
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Hello" }] }],
        },
      }),
    ]);
  };
  const client = createAiClient({
    registry: aiRegistry,
    http: createJsonHttpClient({ fetchImpl }),
    fetchImpl,
  });

  const text = await client.generateText(
    { providerTypeId: "gemini", protocolId: "gemini", baseUrl: null, credential: "AIza-gem" },
    { modelId: "gemini-3.8-flash", system: "Sys", user: "Hi" },
  );

  expect(text).toBe("Hello");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
  expect(requests[0]!.headers.get("x-goog-api-key")).toBe("AIza-gem");
  expect(requests[0]!.headers.get("api-revision")).toBe("2026-05-20");
  expect(requests[0]!.body).toMatchObject({
    model: "gemini-3.8-flash",
    input: "Hi",
    stream: true,
    system_instruction: "Sys",
  });
});

test("gemini Interactions is rejected for Agent tools before any request", () => {
  let called = false;
  expect(() =>
    createAgentModel({
      providerTypeId: "gemini",
      protocolId: "gemini",
      baseUrl: null,
      credential: "AIza-gem",
      modelId: "gemini-3.8-flash",
      fetchImpl: async () => {
        called = true;
        throw new Error("must not send");
      },
    }),
  ).toThrow(t("models.error.unsupportedProtocol"));
  expect(called).toBe(false);
});
test("gemini Interactions rejects a non-completed interaction after partial text", async () => {
  const fetchImpl: FetchLike = async () =>
    eventResponse([
      JSON.stringify({ event_type: "step.start", index: 0, step: { type: "model_output" } }),
      JSON.stringify({ event_type: "step.delta", index: 0, delta: { type: "text", text: "Par" } }),
      JSON.stringify({
        event_type: "interaction.completed",
        interaction: { status: "incomplete", steps: [] },
      }),
    ]);
  const client = createAiClient({
    registry: aiRegistry,
    http: createJsonHttpClient({ fetchImpl }),
    fetchImpl,
  });
  await expect(
    client.generateText(
      { providerTypeId: "gemini", protocolId: "gemini", baseUrl: null, credential: "AIza-gem" },
      { modelId: "gemini-3.8-flash", system: "Sys", user: "Hi" },
    ),
  ).rejects.toMatchObject({ kind: "invalid_response" });
});
