import { normalizeContext } from "@earendil-works/pi-ai";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import { expect, test } from "nsh/test";
import type { HttpRequestInit } from "../../../../src/services/http";
import { logLevel, setLogLevel } from "../../../../src/services/log";
import type { ProviderProtocolError } from "../../../../src/modules/ai/contracts/errors";
import { createPiFetch } from "../../../../src/modules/ai/runtime/pi-fetch";
import { installStructuredClone } from "../../../../src/modules/ai/runtime/quickjs";

const baseUrl = "https://proxy.example.test/provider/v1";
const url = baseUrl + "/chat/completions";

test("Pi fetch: standard requests preserve headers, text and streamed response bytes", async () => {
  const calls: HttpRequestInit[] = [];
  let sends = 0;
  const send = createPiFetch({
    baseUrl,
    onSend: () => {
      sends += 1;
    },
    fetchImpl: async (target, init) => {
      expect(target).toBe(url);
      calls.push(init);
      return new Response("data: hello\n\n", {
        status: 201,
        headers: { "content-type": "text/event-stream", "x-trace": "trace-1" },
      });
    },
  });
  const request = new Request(url, {
    method: "POST",
    headers: new Headers({ Authorization: "Bearer test-key" }),
    body: '{"model":"m"}',
  });
  const response = await send(request);
  expect(sends).toBe(1);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.method).toBe("POST");
  expect(calls[0]!.redirect).toBe("error");
  expect(new Headers(calls[0]!.headers).get("authorization")).toBe("Bearer test-key");
  expect(calls[0]!.body).toBe('{"model":"m"}');
  expect(response.status).toBe(201);
  expect(response.headers.get("x-trace")).toBe("trace-1");
  expect(response.bodyUsed).toBe(false);
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: hello\n\n");
  expect((await reader.read()).done).toBe(true);
});

function chat(fetch: typeof globalThis.fetch) {
  installStructuredClone();
  return stream(
    {
      api: "openai-completions",
      id: "manual",
      name: "manual",
      provider: "openai",
      baseUrl,
      input: ["text"],
      contextWindow: 4096,
      maxTokens: 256,
      reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    normalizeContext({ messages: [{ role: "user", content: "private-source", timestamp: 1 }] }),
    { fetch, apiKey: "private-credential", maxRetries: 0 },
  ).result();
}

test("Pi fetch: real Chat uses one private HTTP call per response and keeps errors classified", async () => {
  const errors: ProviderProtocolError[] = [];
  const calls: HttpRequestInit[] = [];
  const logs: string[] = [];
  const restore = {
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  };
  const previousLevel = logLevel();
  setLogLevel("info");
  for (const level of ["info", "debug", "warn", "error"] as const) {
    console[level] = (...data) => logs.push(data.join(" "));
  }
  let sends = 0;
  let status = 200;
  const send = createPiFetch({
    baseUrl,
    privatePayloads: true,
    onSend: () => {
      sends += 1;
    },
    onError: (error) => errors.push(error),
    fetchImpl: async (_target, init) => {
      calls.push(init);
      if (!status) throw new Error("private-network");
      if (status !== 200) return new Response("private-error", { status });
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"private-answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  try {
    const answer = await chat(send);
    expect(answer.stopReason).toBe("stop");
    expect(answer.content[0]).toMatchObject({ type: "text", text: "private-answer" });
    expect(calls[0]!.body).toContain("private-source");
    expect(new Headers(calls[0]!.headers).get("authorization")).toBe("Bearer private-credential");
    expect(errors).toHaveLength(0);
    for (const [code, kind] of [
      [401, "auth"],
      [429, "rate_limited"],
      [500, "server"],
      [0, "network"],
    ] as const) {
      status = code;
      const failure = await chat(send);
      expect(failure.stopReason).toBe("error");
      expect(failure.errorMessage ?? "").not.toContain("private-");
      expect(errors.at(-1)).toMatchObject({ kind, status: code || undefined });
    }
    expect(calls).toHaveLength(5);
    expect(sends).toBe(5);
    expect(errors).toHaveLength(4);
    expect(logs.join("\n")).toContain("request POST");
    expect(logs.join("\n")).not.toContain("private-");
    expect(logs.join("\n")).not.toContain("proxy.example.test");
    expect(JSON.stringify(errors)).not.toContain("private-");
  } finally {
    Object.assign(console, restore);
    setLogLevel(previousLevel);
  }
}, 60_000);

test("Pi fetch: cross-origin and cancelled requests never send credentials", async () => {
  let sends = 0;
  const calls: string[] = [];
  const send = createPiFetch({
    baseUrl,
    onSend: () => {
      sends += 1;
    },
    fetchImpl: async (target) => {
      calls.push(target);
      return new Response("unexpected");
    },
  });
  await expect(
    send("https://elsewhere.test/chat", {
      headers: { Authorization: "Bearer private-credential" },
    }),
  ).rejects.toMatchObject({ kind: "invalid_request" });
  const stop = new AbortController();
  stop.abort();
  await expect(send(new Request(url, { signal: stop.signal }))).rejects.toMatchObject({
    kind: "cancelled",
  });
  expect(sends).toBe(0);
  expect(calls).toEqual([]);
});

test("Pi fetch: the first response and stalled stream have independent inactivity deadlines", async () => {
  for (const phase of ["headers", "stream"] as const) {
    const errors: ProviderProtocolError[] = [];
    const calls: HttpRequestInit[] = [];
    const send = createPiFetch({
      baseUrl,
      timeoutMs: 25,
      onError: (error) => errors.push(error),
      fetchImpl: async (_url, init) => {
        calls.push(init);
        if (phase === "headers") return new Promise<Response>(() => {});
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("initial"));
            },
          }),
        );
      },
    });
    await expect(send(url).then((response) => response.text())).rejects.toMatchObject({
      kind: "timeout",
    });
    expect(errors.map((error) => error.kind)).toEqual(["timeout"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal.aborted).toBe(true);
  }
}, 3000);

test("Pi fetch: data keeps a long stream alive and cancellation stops the underlying read", async () => {
  const stop = new AbortController();
  const calls: HttpRequestInit[] = [];
  const errors: ProviderProtocolError[] = [];
  let cancelled = false;
  const send = createPiFetch({
    baseUrl,
    signal: stop.signal,
    timeoutMs: 100,
    onError: (error) => errors.push(error),
    fetchImpl: async (_url, init) => {
      calls.push(init);
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            await new Promise<void>((resolve) => setTimeout(resolve, 30));
            if (!cancelled) controller.enqueue(new TextEncoder().encode("more"));
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    },
  });
  const reader = (await send(url)).body!.getReader();
  for (let index = 0; index < 5; index++) {
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("more");
  }
  const next = reader.read();
  stop.abort();
  await expect(next).rejects.toMatchObject({ kind: "cancelled" });
  expect(cancelled).toBe(true);
  expect(calls[0]!.signal.aborted).toBe(true);
  expect(errors.map((error) => error.kind)).toEqual(["cancelled"]);
});

test("Pi fetch: a damaged response stream does not expose the source error", async () => {
  const errors: ProviderProtocolError[] = [];
  const send = createPiFetch({
    baseUrl,
    privatePayloads: true,
    onError: (error) => errors.push(error),
    fetchImpl: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new Error("private-stream"));
          },
        }),
      ),
  });
  const response = await send(url);
  await expect(response.text()).rejects.toMatchObject({ kind: "invalid_response" });
  expect(errors).toHaveLength(1);
  expect(errors[0]!.message).not.toContain("private-stream");
});

test("Pi fetch: a buffered JSON boundary is read once when no body stream is available", async () => {
  let reads = 0;
  const send = createPiFetch({
    baseUrl,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        reads++;
        return { output_text: "buffered" };
      },
    }),
  });
  const response = await send(url);
  expect(await response.json()).toEqual({ output_text: "buffered" });
  expect(reads).toBe(1);
});

test("Pi fetch: a consumer can stop a pending read without reporting a provider failure", async () => {
  const errors: ProviderProtocolError[] = [];
  let cancelled = false;
  const send = createPiFetch({
    baseUrl,
    onError: (error) => errors.push(error),
    fetchImpl: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  const reader = (await send(url)).body!.getReader();
  const reading = reader.read();
  await reader.cancel();
  expect((await reading).done).toBe(true);
  expect(cancelled).toBe(true);
  expect(errors).toHaveLength(0);
});
