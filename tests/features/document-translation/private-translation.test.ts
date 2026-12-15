import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../src/app/ai-setup";
import { getLanguageLabel } from "../../../src/framework/languages";
import type { FetchLike, HttpResponseLike } from "../../../src/services/http";
import { logLevel, setLogLevel } from "../../../src/services/log";
import type { LanguageDetectionSnapshot } from "../../../src/features/language-detection/preferences";
import type { TranslationPreset } from "../../../src/features/presets/types";
import type { TranslateWithPresetOptions } from "../../../src/modules/translation/types";
import { translateWithPreset } from "../../../src/features/presets/translate";
import {
  createLocalTextJob,
  type LocalTextJobProgress,
} from "../../../src/features/document-translation/local-text-job";

initializeAiModules();

const SOURCE = "SOURCE-private-document";
const TRANSLATION = "TRANSLATION-private-document";
const REMOTE_ERROR = "REMOTE-ERROR-private-document";
const CREDENTIAL = "CREDENTIAL-private-document";
const SENSITIVE_URL = "https://private.example.test/SENSITIVE-URL/translate";

type Level = "debug" | "info" | "warn" | "error";

function captureLogs(): { text: string; restore: () => void } {
  const previousLevel = logLevel();
  setLogLevel("info");
  const calls: unknown[][] = [];
  const methods = console as unknown as Record<Level, (...data: unknown[]) => void>;
  const originals = new Map<Level, (...data: unknown[]) => void>();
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
      for (const [level, original] of originals) methods[level] = original;
      setLogLevel(previousLevel);
    },
  };
}

function jsonResponse(value: unknown, status = 200): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    json: async () => value,
    text: async () => JSON.stringify(value),
  };
}

function preset(engine: TranslationPreset["engine"]): TranslationPreset {
  return {
    id: "preset-private",
    name: "Private",
    enabled: true,
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    engine,
  };
}

async function withBoundary(
  respond: FetchLike,
  run: (
    requests: Array<{ url: string; body?: string; headers: Record<string, string> }>,
  ) => Promise<void>,
): Promise<void> {
  const requests: Array<{ url: string; body?: string; headers: Record<string, string> }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: Record<string, unknown>) => {
    requests.push({
      url,
      body: init.body as string | undefined,
      headers: Object.fromEntries(new Headers(init.headers as HeadersInit).entries()),
    });
    return respond(url, init as never);
  }) as typeof fetch;
  try {
    await run(requests);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const documentOptions = { privacy: "document" } as const;

test("document private translation: DeepL production transport does not log payloads or credentials", async () => {
  const logs = captureLogs();
  try {
    await withBoundary(
      async () => jsonResponse({ translations: [{ text: TRANSLATION }] }),
      async (requests) => {
        const result = await translateWithPreset(
          {
            preset: preset({ kind: "deepl", credentialRef: "key-ref" }),
            sourceText: SOURCE,
            sourceLanguage: "en",
            targetLanguage: "zh",
          },
          { ...documentOptions, readDeepLCredential: async () => CREDENTIAL },
        );
        expect(result).toMatchObject({ status: "success", text: TRANSLATION });
        expect(requests).toHaveLength(1);
        expect(requests[0]!.body).toContain(SOURCE);
        const authorization =
          requests[0]!.headers.authorization ?? requests[0]!.headers.Authorization;
        expect(authorization).toContain(CREDENTIAL);
      },
    );
    for (const marker of [SOURCE, TRANSLATION, CREDENTIAL, REMOTE_ERROR]) {
      expect(logs.text).not.toContain(marker);
    }
  } finally {
    logs.restore();
  }
});

const engineCases: Array<{
  name: string;
  preset: TranslationPreset;
  options: TranslateWithPresetOptions;
  response: HttpResponseLike;
  usage?: Array<[string, number]>;
}> = [
  {
    name: "DeepL",
    preset: preset({ kind: "deepl", credentialRef: "key-ref" }),
    options: { readDeepLCredential: async () => CREDENTIAL },
    response: jsonResponse({ translations: [{ text: TRANSLATION }] }),
  },
  {
    name: "DeepLX",
    preset: preset({ kind: "deeplx", endpointUrl: SENSITIVE_URL, credentialRef: null }),
    options: {},
    response: jsonResponse({ code: 200, data: TRANSLATION }),
  },
  {
    name: "Google Cloud",
    preset: preset({ kind: "google-cloud", credentialRef: "key-ref" }),
    options: { readGoogleCloudCredential: async () => CREDENTIAL },
    response: jsonResponse({ data: { translations: [{ translatedText: TRANSLATION }] } }),
    usage: [["preset-private", SOURCE.length]],
  },
  {
    name: "Google Web",
    preset: preset({ kind: "google-web" }),
    options: {},
    response: jsonResponse([TRANSLATION]),
  },
];

for (const engine of engineCases) {
  test(`document private translation: ${engine.name} sends only to its production endpoint without leaking logs`, async () => {
    const logs = captureLogs();
    const usage: Array<[string, number]> = [];
    try {
      await withBoundary(
        async () => engine.response,
        async (requests) => {
          const result = await translateWithPreset(
            {
              preset: engine.preset,
              sourceText: SOURCE,
              sourceLanguage: "en",
              targetLanguage: "zh",
            },
            {
              ...engine.options,
              ...documentOptions,
              recordGoogleCloudUsage: (id, count) => {
                usage.push([id, count]);
              },
            },
          );
          expect(result).toMatchObject({ status: "success", text: TRANSLATION });
          expect(requests).toHaveLength(1);
          expect(requests[0]!.body).toContain(SOURCE);
        },
      );
      expect(logs.text).not.toContain(SOURCE);
      expect(logs.text).not.toContain(TRANSLATION);
      expect(logs.text).not.toContain(CREDENTIAL);
      expect(logs.text).not.toContain("SENSITIVE-URL");
      expect(logs.text).not.toContain("private.example.test");
      expect(usage).toEqual(engine.usage ?? []);
    } finally {
      logs.restore();
    }
  });

  test(`document private translation: ${engine.name} keeps remote errors out of logs and reports a failure category`, async () => {
    const logs = captureLogs();
    try {
      await withBoundary(
        async () => jsonResponse({ error: { message: REMOTE_ERROR } }, 500),
        async (requests) => {
          const result = await translateWithPreset(
            {
              preset: engine.preset,
              sourceText: SOURCE,
              sourceLanguage: "en",
              targetLanguage: "zh",
            },
            { ...engine.options, ...documentOptions },
          );
          expect(result).toMatchObject({
            status: "failed",
            error: { kind: "provider", code: "server" },
          });
          expect(requests).toHaveLength(1);
          expect(result.status === "failed" ? result.error.message : "").not.toContain(
            REMOTE_ERROR,
          );
        },
      );
      expect(logs.text).not.toContain(SOURCE);
      expect(logs.text).not.toContain(REMOTE_ERROR);
      expect(logs.text).not.toContain(CREDENTIAL);
      expect(logs.text).not.toContain("SENSITIVE-URL");
    } finally {
      logs.restore();
    }
  });
}

function aiPreset(modelIds = ["model-1"]): TranslationPreset {
  return preset({
    kind: "ai",
    modelIds,
    templates: [
      {
        id: "selected-template",
        name: "Selected",
        systemTemplate: "SYSTEM-TEMPLATE {{source_language}} {{target_language}}",
        userTemplate: "USER-TEMPLATE {{text}}",
      },
    ],
    defaultTemplateId: "selected-template",
  });
}

function resolution(modelId: string, modelKey: string) {
  return {
    ok: true as const,
    modelId,
    modelKey,
    connection: {
      providerTypeId: "openai" as const,
      api: "openai-completions" as const,
      baseUrl: `${SENSITIVE_URL}/v1`,
      credential: CREDENTIAL,
    },
  };
}

function eventResponse(events: string[]): HttpResponseLike {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const event of events) controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    body,
    json: async () => ({}),
    text: async () => events.join("\n"),
  };
}

const translatedEvents = (text = TRANSLATION): string[] => [
  JSON.stringify({
    id: "1",
    object: "chat.completion.chunk",
    created: 1,
    model: "selected-model",
    choices: [
      { index: 0, delta: { role: "assistant", content: text.slice(0, 3) }, finish_reason: null },
    ],
  }),
  JSON.stringify({
    id: "1",
    object: "chat.completion.chunk",
    created: 1,
    model: "selected-model",
    choices: [{ index: 0, delta: { content: text.slice(3) }, finish_reason: "stop" }],
  }),
  "[DONE]",
];

const truncatedEvents = (text: string): string[] => [
  JSON.stringify({
    id: "1",
    object: "chat.completion.chunk",
    created: 1,
    model: "selected-model",
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  }),
  JSON.stringify({
    id: "1",
    object: "chat.completion.chunk",
    created: 1,
    model: "selected-model",
    choices: [{ index: 0, delta: {}, finish_reason: "length" }],
  }),
  "[DONE]",
];

function detection(): LanguageDetectionSnapshot {
  return { detectors: [], nativeLanguage: "zh", preferredTranslationLanguage: "en" };
}

test("document private translation: AI uses the selected template, streams, and hides its endpoint and payload", async () => {
  const logs = captureLogs();
  const partials: string[] = [];
  try {
    await withBoundary(
      async () => eventResponse(translatedEvents()),
      async (requests) => {
        const result = await translateWithPreset(
          {
            preset: aiPreset(),
            sourceText: SOURCE,
            sourceLanguage: "en",
            targetLanguage: "zh",
            templateId: "selected-template",
          },
          {
            ...documentOptions,
            resolveModelRequest: async (id) => resolution(id, "selected-model"),
            onText: (text) => partials.push(text),
          },
        );
        expect(result).toEqual({
          status: "success",
          text: TRANSLATION,
          modelId: "model-1",
          templateId: "selected-template",
        });
        expect(requests).toHaveLength(1);
        const body = JSON.parse(requests[0]!.body!);
        expect(body.model).toBe("selected-model");
        expect(body.messages).toEqual([
          {
            role: "system",
            content: `SYSTEM-TEMPLATE ${getLanguageLabel("en")} ${getLanguageLabel("zh")}`,
          },
          { role: "user", content: `USER-TEMPLATE ${SOURCE}` },
        ]);
        const authorization =
          requests[0]!.headers.authorization ?? requests[0]!.headers.Authorization;
        expect(authorization).toContain(CREDENTIAL);
      },
    );
    expect(partials).toEqual([TRANSLATION.slice(0, 3), TRANSLATION]);
    for (const marker of [SOURCE, TRANSLATION, CREDENTIAL, "SENSITIVE-URL", "private.example.test"])
      expect(logs.text).not.toContain(marker);
  } finally {
    logs.restore();
  }
});

test("document private translation: AI model fallback stays private and only the selected preset is used", async () => {
  const logs = captureLogs();
  const usage: Array<[string, number]> = [];
  let calls = 0;
  try {
    await withBoundary(
      async () => {
        calls += 1;
        return calls === 1
          ? jsonResponse({ error: { message: REMOTE_ERROR } }, 500)
          : eventResponse(translatedEvents());
      },
      async (requests) => {
        const result = await translateWithPreset(
          {
            preset: aiPreset(["model-1", "model-2"]),
            sourceText: SOURCE,
            sourceLanguage: "en",
            targetLanguage: "zh",
          },
          {
            ...documentOptions,
            resolveModelRequest: async (id) => resolution(id, `key-${id}`),
            recordGoogleCloudUsage: (id, count) => {
              usage.push([id, count]);
            },
          },
        );
        expect(result).toMatchObject({ status: "success", text: TRANSLATION, modelId: "model-2" });
        expect(requests).toHaveLength(2);
        expect(requests.map((request) => JSON.parse(request.body!).model)).toEqual([
          "key-model-1",
          "key-model-2",
        ]);
      },
    );
    for (const marker of [SOURCE, TRANSLATION, CREDENTIAL, REMOTE_ERROR, "SENSITIVE-URL"])
      expect(logs.text).not.toContain(marker);
    expect(usage).toEqual([]);
  } finally {
    logs.restore();
  }
});

for (const engine of engineCases) {
  test(`document private translation: ${engine.name} propagates cancellation without logging payloads`, async () => {
    const logs = captureLogs();
    const controller = new AbortController();
    try {
      await withBoundary(
        async () => {
          controller.abort();
          throw Object.assign(new Error(REMOTE_ERROR), { name: "AbortError" });
        },
        async (requests) => {
          const result = await translateWithPreset(
            {
              preset: engine.preset,
              sourceText: SOURCE,
              sourceLanguage: "en",
              targetLanguage: "zh",
            },
            { ...engine.options, ...documentOptions, signal: controller.signal },
          );
          expect(result).toEqual({ status: "cancelled" });
          expect(requests).toHaveLength(1);
        },
      );
      for (const marker of [SOURCE, REMOTE_ERROR, CREDENTIAL, "SENSITIVE-URL"])
        expect(logs.text).not.toContain(marker);
    } finally {
      logs.restore();
    }
  });
}

test("document private translation: AI propagates cancellation without logging streamed payloads", async () => {
  const logs = captureLogs();
  const controller = new AbortController();
  try {
    await withBoundary(
      async () => eventResponse(translatedEvents()),
      async (requests) => {
        const result = await translateWithPreset(
          { preset: aiPreset(), sourceText: SOURCE, sourceLanguage: "en", targetLanguage: "zh" },
          {
            ...documentOptions,
            signal: controller.signal,
            onText: () => controller.abort(),
            resolveModelRequest: async (id) => resolution(id, "selected-model"),
          },
        );
        expect(result).toEqual({ status: "cancelled" });
        expect(requests).toHaveLength(1);
      },
    );
    for (const marker of [SOURCE, TRANSLATION, CREDENTIAL, "SENSITIVE-URL"])
      expect(logs.text).not.toContain(marker);
  } finally {
    logs.restore();
  }
});

test("document private translation: ordinary Google Web keeps its existing endpoint logging", async () => {
  const logs = captureLogs();
  try {
    await withBoundary(
      async () => jsonResponse([TRANSLATION]),
      async (requests) => {
        const result = await translateWithPreset(
          {
            preset: preset({ kind: "google-web" }),
            sourceText: SOURCE,
            sourceLanguage: "en",
            targetLanguage: "zh",
          },
          {},
        );
        expect(result).toMatchObject({ status: "success", text: TRANSLATION });
        expect(requests).toHaveLength(1);
      },
    );
    expect(logs.text).toContain("translate.googleapis.com/translate_a/t?client=gtx&sl=en&tl=zh-CN");
    expect(logs.text).not.toContain(SOURCE);
    expect(logs.text).not.toContain(TRANSLATION);
  } finally {
    logs.restore();
  }
});

const FIRST_SEGMENT = "First private segment.";
const SECOND_SEGMENT = "Second private segment.";
const FIRST_SEGMENT_TRANSLATION = "第一段完整译文";
const SECOND_SEGMENT_TRANSLATION = "第二段完整译文";
const TRUNCATED_SEGMENT_TRANSLATION = "第二段半截";

test("document private translation: a truncated segment is not rendered and retry translates only it", async () => {
  const logs = captureLogs();
  const sources: string[] = [];
  const forwarded: Array<{ privacy?: string; signal?: AbortSignal }> = [];
  const progress: LocalTextJobProgress[] = [];
  const renders: Array<Array<{ id: string; text: string }>> = [];
  const encoder = new TextEncoder();
  let calls = 0;
  try {
    await withBoundary(
      async () => {
        calls += 1;
        if (calls === 1) return eventResponse(translatedEvents(FIRST_SEGMENT_TRANSLATION));
        if (calls === 2) return eventResponse(truncatedEvents(TRUNCATED_SEGMENT_TRANSLATION));
        return eventResponse(translatedEvents(SECOND_SEGMENT_TRANSLATION));
      },
      async (requests) => {
        const job = createLocalTextJob({
          native: {
            prepare: async () => ({
              status: "ready",
              handle: 21,
              segments: [
                { id: "p1", text: FIRST_SEGMENT },
                { id: "p2", text: SECOND_SEGMENT },
              ],
            }),
            render: async (_handle, translations) => {
              renders.push(translations);
              return { status: "ready", bytes: encoder.encode("rendered") };
            },
            release: () => {},
          },
          translate: (input, options) => {
            sources.push(input.sourceText);
            forwarded.push({ privacy: options?.privacy, signal: options?.signal });
            return translateWithPreset(input, {
              ...options,
              resolveModelRequest: async (id) => resolution(id, "selected-model"),
            });
          },
          onProgress: (entry) => progress.push(entry),
        });

        const first = await job.start({
          name: "private.txt",
          bytes: encoder.encode(`${FIRST_SEGMENT}\n\n${SECOND_SEGMENT}`),
          preset: aiPreset(),
          sourceLanguage: "en",
          targetLanguage: "zh",
          detection: detection(),
        });
        expect(first).toMatchObject({
          ok: false,
          cancelled: false,
          code: "translation",
          retryable: true,
        });
        expect("bytes" in first).toBe(false);
        expect(sources).toEqual([FIRST_SEGMENT, SECOND_SEGMENT]);
        expect(forwarded.every((entry) => entry.privacy === "document")).toBe(true);
        expect(forwarded.every((entry) => entry.signal !== undefined)).toBe(true);
        expect(requests).toHaveLength(2);
        expect(renders).toHaveLength(0);
        expect(progress.some((entry) => entry.stage === "render")).toBe(false);
        expect(
          progress.some(
            (entry) => entry.stage === "translate" && entry.completedParts === entry.totalParts,
          ),
        ).toBe(false);

        const second = await job.retry();
        expect(sources).toEqual([FIRST_SEGMENT, SECOND_SEGMENT, SECOND_SEGMENT]);
        expect(requests).toHaveLength(3);
        expect(second.ok).toBe(true);
        if (!second.ok) return;
        expect(new TextDecoder().decode(second.bytes)).toBe("rendered");
        expect(renders).toEqual([
          [
            { id: "p1", text: FIRST_SEGMENT_TRANSLATION },
            { id: "p2", text: SECOND_SEGMENT_TRANSLATION },
          ],
        ]);
        expect(
          renders.flat().some((entry) => entry.text.includes(TRUNCATED_SEGMENT_TRANSLATION)),
        ).toBe(false);
        expect(progress.filter((entry) => entry.stage === "render")).toEqual([
          { stage: "render", completedParts: 2, totalParts: 2 },
        ]);
      },
    );
    for (const marker of [
      FIRST_SEGMENT,
      SECOND_SEGMENT,
      FIRST_SEGMENT_TRANSLATION,
      SECOND_SEGMENT_TRANSLATION,
      TRUNCATED_SEGMENT_TRANSLATION,
      CREDENTIAL,
    ]) {
      expect(logs.text).not.toContain(marker);
    }
  } finally {
    logs.restore();
  }
});
