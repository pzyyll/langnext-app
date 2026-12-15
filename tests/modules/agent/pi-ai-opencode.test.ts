import { expect, test } from "nsh/test";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";

test("opencode-go provider streams with its session header in QuickJS", async () => {
  const provider = opencodeGoProvider();
  const model = provider.getModels().find((entry) => entry.id === "deepseek-v4.1-flash");
  if (!model) throw new Error("deepseek-v4.1-flash is missing from the built-in catalog");
  let url = "";
  let sessionHeader = "";
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    url = String(input);
    sessionHeader = new Headers(init?.headers).get("x-opencode-session") ?? "";
    return new Response(
      [
        'data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"deepseek-v4.1-flash","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}',
        'data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"deepseek-v4.1-flash","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
        "data: [DONE]",
      ].join("\n\n") + "\n\n",
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  }) as unknown as typeof globalThis.fetch;
  let text = "";
  let failure = "";
  const stream = provider.streamSimple(
    model,
    { messages: [{ role: "user", content: "hello", timestamp: Date.now() }] } as never,
    { apiKey: "probe-key", fetch: fetchImpl, sessionId: "session-1", maxRetries: 0 },
  );
  for await (const event of stream) {
    const item = event as { type: string; delta?: string; error?: { errorMessage?: string } };
    if (item.type === "text_delta") text += item.delta ?? "";
    if (item.type === "error") failure = item.error?.errorMessage ?? "error";
  }
  if (failure) throw new Error(failure);
  expect(text).toBe("Hi");
  expect(sessionHeader).toBe("session-1");
  expect(url).toContain("opencode.ai");
  expect(url).toContain("/chat/completions");
}, 60_000);
