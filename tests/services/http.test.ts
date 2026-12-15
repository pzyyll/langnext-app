import { beforeEach, expect, test } from "nsh/test";
import { createHttpFetch, type HttpRequestInit } from "../../src/services/http";
import { setLogLevel } from "../../src/services/log";

type Level = "debug" | "info" | "warn" | "error";

interface Captured {
  calls: unknown[][];
  restore(): void;
}

/** Replaces one `console` method so a test reads what the transport logged. */
function capture(level: Level): Captured {
  const calls: unknown[][] = [];
  const methods = console as unknown as Record<Level, (...data: unknown[]) => void>;
  const original = methods[level];
  methods[level] = (...data: unknown[]) => {
    calls.push(data);
  };
  return {
    calls,
    restore: () => {
      methods[level] = original;
    },
  };
}

const CHAT_URL = "https://api.example.com/v1/chat";

function call(body?: string, signal = new AbortController().signal): HttpRequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body }),
    signal,
  };
}

beforeEach(() => setLogLevel("info"));

test("http transport: logs the request, the status, and the body the caller reads", async () => {
  const info = capture("info");
  const debug = capture("debug");
  const client = createHttpFetch({
    scope: "ai/http",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ choices: [] }),
    }),
  });

  let payload: unknown;
  try {
    const response = await client(CHAT_URL, call('{"model":"m"}'));
    payload = await response.json();
  } finally {
    info.restore();
    debug.restore();
  }

  expect(payload).toEqual({ choices: [] });
  expect(info.calls).toEqual([
    [`[ai/http] request POST ${CHAT_URL}`],
    [`[ai/http] response 200 POST ${CHAT_URL}`],
  ]);
  expect(debug.calls).toEqual([
    [`[ai/http] request body POST ${CHAT_URL} body={"model":"m"}`],
    [`[ai/http] response body 200 POST ${CHAT_URL} body={"choices":[]}`],
  ]);
});

test("http transport: omits bodies when requested", async () => {
  const info = capture("info");
  const debug = capture("debug");
  const client = createHttpFetch({
    scope: "wordbook/anki",
    logBodies: false,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ result: { profile: "User 1" } }),
    }),
  });

  let payload: unknown;
  try {
    const response = await client(
      "http://127.0.0.1:8765/api/v1",
      call('{"method":"collection.get"}'),
    );
    payload = await response.json();
  } finally {
    info.restore();
    debug.restore();
  }

  expect(payload).toEqual({ result: { profile: "User 1" } });
  expect(info.calls).toEqual([
    ["[wordbook/anki] request POST http://127.0.0.1:8765/api/v1"],
    ["[wordbook/anki] response 200 POST http://127.0.0.1:8765/api/v1"],
  ]);
  expect(debug.calls).toEqual([]);
});

test("http transport: counts a binary body and previews a text one", async () => {
  const info = capture("info");
  const debug = capture("debug");
  const streamOf = (chunks: readonly number[][]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(Uint8Array.from(chunk));
        controller.close();
      },
    });
  const client = (type: string, chunks: readonly number[][]) =>
    createHttpFetch({
      scope: "tts/azure",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => type },
        json: async () => ({}),
        body: streamOf(chunks),
      }),
    });

  try {
    const audio = await client("audio/mpeg", [[1, 2]])(CHAT_URL, call());
    const audioReader = audio.body!.getReader();
    while (!(await audioReader.read()).done) {
      // Drain the body so the transport reports it.
    }

    const events = await client("text/event-stream", [[100, 97, 116, 97, 58, 32, 49, 10, 10]])(
      CHAT_URL,
      call(),
    );
    const eventReader = events.body!.getReader();
    while (!(await eventReader.read()).done) {
      // Drain the body so the transport reports it.
    }
  } finally {
    info.restore();
    debug.restore();
  }

  expect(debug.calls).toEqual([
    [`[tts/azure] response body 200 POST ${CHAT_URL} body={"streamedBytes":2}`],
    [
      `[tts/azure] response body 200 POST ${CHAT_URL}` +
        ' body={"streamedBytes":9,"streamedChars":9,"preview":"data: 1\\n\\n"}',
    ],
  ]);
});

test("http transport: a transport failure is an error line and rejects as it came", async () => {
  const error = capture("error");
  const boom = new TypeError("fetch failed");
  const client = createHttpFetch({
    scope: "ocr/baidu",
    fetchImpl: async () => {
      throw boom;
    },
  });

  let caught: unknown;
  try {
    await client(CHAT_URL, call());
  } catch (thrown) {
    caught = thrown;
  } finally {
    error.restore();
  }

  expect(caught).toBe(boom);
  expect(error.calls).toEqual([
    [`[ocr/baidu] failure POST ${CHAT_URL} error=TypeError: fetch failed`],
  ]);
});

test("http transport: a stopped call is debug and a caller can own the failure line", async () => {
  const error = capture("error");
  const debug = capture("debug");
  const controller = new AbortController();
  controller.abort();
  const stopped = createHttpFetch({
    scope: "ai/http",
    fetchImpl: async () => {
      throw new Error("stopped");
    },
  });
  const owned = createHttpFetch({
    scope: "ai/http",
    logFailures: false,
    fetchImpl: async () => {
      throw new Error("mapped above this layer");
    },
  });

  try {
    await stopped(CHAT_URL, call(undefined, controller.signal)).catch(() => {});
    await owned(CHAT_URL, call()).catch(() => {});
  } finally {
    error.restore();
    debug.restore();
  }

  expect(error.calls).toEqual([]);
  expect(debug.calls).toEqual([[`[ai/http] aborted POST ${CHAT_URL}`]]);
});

test("http transport: a bundled asset read stays out of the log", async () => {
  const info = capture("info");
  const debug = capture("debug");
  const client = createHttpFetch({
    scope: "models-dev/catalog",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => "{}",
    }),
  });

  let body: string;
  try {
    const response = await client("asset:/catalog/models.dev.json", call());
    body = await response.text!();
  } finally {
    info.restore();
    debug.restore();
  }

  expect(body).toBe("{}");
  expect(info.calls).toEqual([]);
  expect(debug.calls).toEqual([]);
});

test("http transport: a document call keeps bytes and omits names, keys, and ids", async () => {
  const info = capture("info");
  const debug = capture("debug");
  const error = capture("error");
  const filename = "quarterly report.pdf";
  const apiKey = "deepl-secret-key:fx";
  const documentId = "doc-id-9f3a";
  const documentKey = "doc-key-secret";
  const fileBytes = Uint8Array.from([0, 1, 2, 255, 10, 13]);
  const resultBytes = Uint8Array.from([9, 8, 250, 0, 7]);
  const uploadUrl = "https://api-free.deepl.com/v2/document";
  const resultUrl = `https://api-free.deepl.com/v2/document/${documentId}/result`;
  const sent: HttpRequestInit[] = [];

  const client = createHttpFetch({
    scope: "deepl/document",
    logBodies: false,
    fetchImpl: async (_url, init) => {
      sent.push(init);
      if (sent.length === 1) {
        throw new Error(`upload lost ${documentId} key=${documentKey} file=${filename}`);
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/pdf" },
        json: async () => ({ document_id: documentId, document_key: documentKey }),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(resultBytes);
            controller.close();
          },
        }),
      };
    },
  });

  const form = new FormData();
  form.append("file", new Blob([fileBytes], { type: "application/pdf" }), filename);
  form.append("target_lang", "ZH");

  let downloaded: number[] = [];
  try {
    await client(uploadUrl, {
      method: "POST",
      headers: { Authorization: `DeepL-Auth-Key ${apiKey}` },
      body: form,
      redirect: "follow",
      signal: new AbortController().signal,
      logLabel: "/v2/document",
    }).catch((thrown: unknown) => {
      expect(thrown instanceof Error).toBe(true);
    });

    const response = await client(resultUrl, {
      method: "POST",
      headers: { Authorization: `DeepL-Auth-Key ${apiKey}` },
      body: JSON.stringify({ document_key: documentKey }),
      signal: new AbortController().signal,
      logLabel: "/v2/document/result",
    });
    const reader = response.body!.getReader();
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      downloaded.push(...step.value);
    }
  } finally {
    info.restore();
    debug.restore();
    error.restore();
  }

  expect(downloaded).toEqual([...resultBytes]);
  expect(sent[0]!.body).toBe(form);
  expect(sent[0]!.headers["Content-Type"]).toBeUndefined();
  expect(sent[0]!.redirect).toBe("error");
  expect(sent[1]!.body).toBe(JSON.stringify({ document_key: documentKey }));
  expect(sent[1]!.redirect).toBe("error");
  const file = form.get("file");
  expect(file instanceof Blob).toBe(true);
  expect([...new Uint8Array(await (file as Blob).arrayBuffer())]).toEqual([...fileBytes]);

  const logged = [...info.calls, ...debug.calls, ...error.calls]
    .flat()
    .map((line) => String(line))
    .join("\n");
  for (const secret of [filename, apiKey, documentId, documentKey, uploadUrl, resultUrl]) {
    expect(logged.includes(secret)).toBe(false);
  }
  expect(info.calls).toEqual([
    ["[deepl/document] request POST /v2/document"],
    ["[deepl/document] request POST /v2/document/result"],
    ["[deepl/document] response 200 POST /v2/document/result"],
  ]);
  expect(error.calls).toEqual([["[deepl/document] failure POST /v2/document"]]);
  expect(debug.calls).toEqual([]);
});
