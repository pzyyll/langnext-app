import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import { AUTO_LANGUAGE } from "../../../src/framework/languages";
import { ProviderProtocolError } from "../../../src/modules/ai/contracts/errors";
import { createPresetTranslator } from "../../../src/modules/translation/execute";
import type { LanguageDetectionSnapshot } from "../../../src/features/language-detection/preferences";
import type { TranslationPreset } from "../../../src/features/presets/types";
import {
  createLocalTextJob,
  type LocalDocumentPrepareResult,
  type LocalDocumentRenderResult,
  type LocalTextJobDetection,
  type LocalTextJobPorts,
  type LocalTextJobProgress,
  type LocalTextJobStartInput,
} from "../../../src/features/document-translation/local-text-job";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
type LocalTranslateResult = Awaited<ReturnType<NonNullable<LocalTextJobPorts["translate"]>>>;

function webPreset(): TranslationPreset {
  return {
    id: "web",
    name: "Web",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "google-web" },
  };
}

function deepLXPreset(): TranslationPreset {
  return {
    id: "dlx",
    name: "DeepLX",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "deeplx", endpointUrl: "https://dlx.example/translate", credentialRef: null },
  };
}

function aiPreset(): TranslationPreset {
  return {
    id: "ai",
    name: "AI",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds: ["model"],
      templates: [
        {
          id: "default",
          name: "Default",
          systemTemplate: "Translate to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "default",
    },
  };
}

function detection(): LanguageDetectionSnapshot {
  return {
    detectors: [],
    nativeLanguage: "zh",
    preferredTranslationLanguage: "en",
  };
}

function harness() {
  const calls: string[] = [];
  const renders: Array<Array<{ id: string; text: string }>> = [];
  let releases = 0;
  const ports: LocalTextJobPorts = {
    native: {
      prepare: async () => ({
        status: "ready",
        handle: 7,
        segments: [
          { id: "p1", text: "First paragraph." },
          { id: "p2", text: "Second paragraph." },
          { id: "p3", text: "Third paragraph." },
        ],
      }),
      render: async (_handle, translations) => {
        renders.push(translations);
        return { status: "ready", bytes: encoder.encode("rendered") };
      },
      release: () => {
        releases += 1;
      },
    },
    translate: async (input) => {
      calls.push(input.sourceText);
      if (calls.length === 2) {
        return {
          status: "failed",
          error: { kind: "provider", code: "network", message: "network" },
        };
      }
      return {
        status: "success",
        text: input.sourceText.toUpperCase(),
        modelId: null,
        templateId: null,
      };
    },
  };
  return { ports, calls, renders, releases: () => releases };
}

test("local text job: retry resumes at the failed paragraph without repeating completed work", async () => {
  const h = harness();
  const job = createLocalTextJob(h.ports);
  const input = {
    name: "notes.txt",
    bytes: encoder.encode("First paragraph.\n\nSecond paragraph.\n\nThird paragraph."),
    preset: webPreset(),
    sourceLanguage: "en" as const,
    targetLanguage: "zh" as const,
    detection: detection(),
  };

  const first = await job.start(input);
  expect(first).toMatchObject({ ok: false, code: "translation", retryable: true });
  expect(h.calls).toEqual(["First paragraph.", "Second paragraph."]);
  expect(h.renders).toHaveLength(0);
  expect(h.releases()).toBe(0);

  const second = await job.retry();
  expect(second).toMatchObject({
    ok: true,
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
  if (!second.ok) return;
  expect(decoder.decode(second.bytes)).toBe("rendered");
  expect(h.calls).toEqual([
    "First paragraph.",
    "Second paragraph.",
    "Second paragraph.",
    "Third paragraph.",
  ]);
  expect(h.renders).toEqual([
    [
      { id: "p1", text: "FIRST PARAGRAPH." },
      { id: "p2", text: "SECOND PARAGRAPH." },
      { id: "p3", text: "THIRD PARAGRAPH." },
    ],
  ]);
  expect(h.releases()).toBe(1);
});

test("local text job: oversized prose splits at sentence, word, then grapheme boundaries", async () => {
  const h = harness();
  const sentence = "Alpha. ".repeat(400);
  const word = "a".repeat(1499) + " b";
  const grapheme = "a".repeat(1499) + "👩‍💻";
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 8,
    segments: [
      { id: "sentence", text: sentence },
      { id: "word", text: word },
      { id: "grapheme", text: grapheme },
    ],
  });
  h.ports.translate = async (input) => {
    h.calls.push(input.sourceText);
    return {
      status: "success",
      text: input.sourceText.toUpperCase(),
      modelId: null,
      templateId: null,
    };
  };
  const job = createLocalTextJob(h.ports);
  const result = await job.start({
    name: "long.txt",
    bytes: encoder.encode(sentence + word + grapheme),
    preset: deepLXPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });

  expect(result.ok).toBe(true);
  expect(h.calls.map((text) => text.length)).toEqual([1498, 1302, 1500, 1, 1499, 5]);
  expect(h.calls[0]?.endsWith("Alpha. ")).toBe(true);
  expect(h.calls[1]?.startsWith("Alpha. ")).toBe(true);
  expect(h.calls[2]?.endsWith(" ")).toBe(true);
  expect(h.calls[5]).toBe("👩‍💻");
  expect(h.renders[0]?.map((item) => item.text).join("")).toBe(
    [sentence, word, grapheme].join("").toUpperCase(),
  );
});

test("local text job: a visible unit longer than the request budget fails visibly", async () => {
  const h = harness();
  const cluster = "a" + "\u0301".repeat(1_600);
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 9,
    segments: [{ id: "cluster", text: cluster, location: { kind: "paragraph", index: 0 } }],
  });
  const job = createLocalTextJob(h.ports);
  const result = await job.start({
    name: "cluster.txt",
    bytes: encoder.encode(cluster),
    preset: deepLXPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });
  expect(result).toMatchObject({
    ok: false,
    code: "segment-too-large",
    retryable: false,
    location: { kind: "paragraph", index: 0 },
  });
  expect(h.calls).toEqual([]);
  expect(h.renders).toHaveLength(0);
  expect(h.releases()).toBe(1);
});

test("local text job: an empty provider response fails without retrying", async () => {
  const h = harness();
  h.ports.translate = async (input) => {
    h.calls.push(input.sourceText);
    return { status: "success", text: "   ", modelId: null, templateId: null };
  };
  const job = createLocalTextJob(h.ports);
  const result = await job.start({
    name: "notes.txt",
    bytes: encoder.encode("First paragraph."),
    preset: webPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });
  expect(result).toMatchObject({ ok: false, code: "empty-response", retryable: false });
  expect(h.renders).toHaveLength(0);
  expect(h.releases()).toBe(1);
});

test("local text job: a provider limit rejection fails visibly with its location", async () => {
  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 10,
    segments: [{ id: "p1", text: "Long paragraph.", location: { kind: "paragraph", index: 4 } }],
  });
  h.ports.translate = async () => ({
    status: "failed",
    error: { kind: "provider", code: "invalid_request", message: "too large" },
  });
  const job = createLocalTextJob(h.ports);
  const result = await job.start({
    name: "long.txt",
    bytes: encoder.encode("Long paragraph."),
    preset: webPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });
  expect(result).toMatchObject({ ok: false, code: "limit", retryable: false });
  expect(h.releases()).toBe(1);
});

test("local text job: cancelling during a request releases the handle and renders nothing", async () => {
  let releaseTranslate: (value: LocalTranslateResult) => void = () => {};
  const gate = new Promise<LocalTranslateResult>((resolve) => {
    releaseTranslate = resolve;
  });
  const h = harness();
  h.ports.translate = () => gate;
  const job = createLocalTextJob(h.ports);
  const pending = job.start({
    name: "notes.txt",
    bytes: encoder.encode("First paragraph."),
    preset: webPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });
  await Promise.resolve();
  job.cancel();
  releaseTranslate({ status: "success", text: "translated", modelId: null, templateId: null });
  const result = await pending;
  expect(result).toMatchObject({ ok: false, cancelled: true });
  expect(h.renders).toHaveLength(0);
  expect(h.releases()).toBe(1);
  expect(await job.retry()).toMatchObject({ ok: false, code: "changed" });
});

test("local text job: a timeout after dispatch warns that retry can charge again", async () => {
  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 12,
    segments: [{ id: "p1", text: "First paragraph." }],
  });
  let attempts = 0;
  h.ports.translate = async (input) => {
    h.calls.push(input.sourceText);
    attempts += 1;
    if (attempts === 1) {
      return { status: "failed", error: { kind: "provider", code: "timeout", message: "timeout" } };
    }
    return { status: "success", text: "translated", modelId: null, templateId: null };
  };
  const job = createLocalTextJob(h.ports);
  const first = await job.start({
    name: "notes.txt",
    bytes: encoder.encode("First paragraph."),
    preset: webPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });
  expect(first).toMatchObject({
    ok: false,
    code: "translation",
    retryable: true,
    retryMayCharge: true,
  });
  expect(await job.retry()).toMatchObject({ ok: true });
  expect(h.calls).toEqual(["First paragraph.", "First paragraph."]);
  expect(h.releases()).toBe(1);
});

test("local text job: AI non-ASCII prose stays within the conservative request budget", async () => {
  const h = harness();
  const text = "中".repeat(7_000);
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 11,
    segments: [{ id: "cjk", text }],
  });
  h.ports.translate = async (input) => {
    h.calls.push(input.sourceText);
    return { status: "success", text: input.sourceText, modelId: null, templateId: null };
  };
  const job = createLocalTextJob(h.ports);
  const result = await job.start({
    name: "zh.txt",
    bytes: encoder.encode(text),
    preset: aiPreset(),
    sourceLanguage: "zh",
    targetLanguage: "en",
    detection: detection(),
  });
  expect(result.ok).toBe(true);
  expect(h.calls.length).toBeGreaterThan(1);
  for (const part of h.calls) expect(part.length).toBeLessThanOrEqual(6_000);
  expect(h.calls.join("")).toBe(text);
  expect(h.renders[0]?.[0]?.text).toBe(text.toUpperCase());
});

test("local text job: reuses one random sessionId across split parts and explicit retry", async () => {
  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 15,
    segments: [
      { id: "p1", text: "First part." },
      { id: "p2", text: "Second part." },
    ],
  });
  const capturedSessions: Array<string | undefined> = [];
  let attempts = 0;
  h.ports.translate = async (input, options) => {
    capturedSessions.push((options as { sessionId?: string } | undefined)?.sessionId);
    attempts += 1;
    if (attempts === 2) {
      return {
        status: "failed",
        error: { kind: "provider", code: "rate_limited", message: "rate limited" },
      };
    }
    return {
      status: "success",
      text: input.sourceText.toUpperCase(),
      modelId: null,
      templateId: null,
    };
  };

  const job = createLocalTextJob(h.ports);
  const first = await job.start({
    name: "doc-secret-name.txt",
    bytes: encoder.encode("First part.\n\nSecond part."),
    preset: aiPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });
  expect(first).toMatchObject({ ok: false, code: "translation", retryable: true });
  expect(await job.retry()).toMatchObject({ ok: true });

  expect(capturedSessions).toHaveLength(3);
  const job1Session = capturedSessions[0];
  expect(typeof job1Session === "string" && job1Session.length > 0).toBe(true);
  expect(capturedSessions[1]).toBe(job1Session);
  expect(capturedSessions[2]).toBe(job1Session);
  expect(job1Session).not.toContain("doc-secret-name");
  expect(job1Session).not.toContain("First part");

  await job.start({
    name: "doc-secret-name.txt",
    bytes: encoder.encode("First part.\n\nSecond part."),
    preset: aiPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });
  expect(capturedSessions[3]).toBeTruthy();
  expect(capturedSessions[3]).not.toBe(job1Session);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function baseInput(overrides: Partial<LocalTextJobStartInput> = {}): LocalTextJobStartInput {
  return {
    name: "notes.txt",
    bytes: encoder.encode("First paragraph."),
    preset: webPreset(),
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
    ...overrides,
  };
}

const autoDetection: LanguageDetectionSnapshot = {
  detectors: [
    {
      id: "detect",
      binding: { enabled: true, configured: true, config: {}, credentialRef: null },
    },
  ],
  nativeLanguage: "zh",
  preferredTranslationLanguage: "en",
};

test("local text job: cancelling during preparation releases the late ready handle and stops before translation", async () => {
  const gate = deferred<LocalDocumentPrepareResult>();
  const progress: LocalTextJobProgress[] = [];
  const released: number[] = [];
  const h = harness();
  h.ports.onProgress = (item) => progress.push(item);
  h.ports.native.prepare = () => gate.promise;
  const originalRelease = h.ports.native.release;
  h.ports.native.release = (handle) => {
    released.push(handle);
    originalRelease(handle);
  };

  const job = createLocalTextJob(h.ports);
  const pending = job.start(baseInput());
  expect(progress).toEqual([{ stage: "prepare", completedParts: 0, totalParts: 0 }]);
  job.cancel();
  gate.resolve({
    status: "ready",
    handle: 41,
    segments: [{ id: "p1", text: "First paragraph." }],
  });
  const result = await pending;

  expect(result).toMatchObject({ ok: false, cancelled: true, retryable: false });
  expect(released).toEqual([41]);
  expect(h.releases()).toBe(1);
  expect(progress).toEqual([{ stage: "prepare", completedParts: 0, totalParts: 0 }]);
  expect(h.calls).toEqual([]);
  expect(h.renders).toHaveLength(0);
  expect(await job.retry()).toMatchObject({ ok: false, code: "changed" });
});

test("local text job: a replaced job's late translation cannot render or clear the replacement", async () => {
  const firstGate = deferred<LocalTranslateResult>();
  const secondGate = deferred<LocalTranslateResult>();
  let begun = 0;
  let markFirstStarted!: () => void;
  let markSecondStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    markFirstStarted = resolve;
  });
  const secondStarted = new Promise<void>((resolve) => {
    markSecondStarted = resolve;
  });

  const h = harness();
  const released: number[] = [];
  const originalRelease = h.ports.native.release;
  h.ports.native.release = (handle) => {
    released.push(handle);
    originalRelease(handle);
  };
  h.ports.native.prepare = async (name) =>
    name === "first.txt"
      ? { status: "ready", handle: 51, segments: [{ id: "a", text: "Alpha" }] }
      : { status: "ready", handle: 52, segments: [{ id: "b", text: "Beta" }] };
  h.ports.translate = async (input) => {
    begun += 1;
    if (begun === 1) {
      markFirstStarted();
      return firstGate.promise;
    }
    if (begun === 2) {
      markSecondStarted();
      return secondGate.promise;
    }
    return { status: "success", text: `T:${input.sourceText}`, modelId: null, templateId: null };
  };

  const job = createLocalTextJob(h.ports);
  const pendingA = job.start(baseInput({ name: "first.txt" }));
  await firstStarted;
  const pendingB = job.start(baseInput({ name: "second.txt" }));
  await secondStarted;

  firstGate.resolve({ status: "success", text: "OLD", modelId: null, templateId: null });
  const resultA = await pendingA;
  expect(resultA).toMatchObject({ ok: false, cancelled: true });

  secondGate.resolve({ status: "success", text: "NEW", modelId: null, templateId: null });
  const resultB = await pendingB;
  expect(resultB).toMatchObject({ ok: true });
  if (!resultB.ok) return;
  expect(decoder.decode(resultB.bytes)).toBe("rendered");
  expect(h.renders).toEqual([[{ id: "b", text: "NEW" }]]);
  expect(released).toEqual([51, 52]);
  expect(h.releases()).toBe(2);
});

test("local text job: cancelling while rendering releases once and ignores a late render", async () => {
  const gate = deferred<LocalDocumentRenderResult>();
  let markRenderStarted!: () => void;
  const renderStarted = new Promise<void>((resolve) => {
    markRenderStarted = resolve;
  });

  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 61,
    segments: [{ id: "p1", text: "First paragraph." }],
  });
  h.ports.native.render = () => {
    markRenderStarted();
    return gate.promise;
  };

  const job = createLocalTextJob(h.ports);
  const pending = job.start(baseInput());
  await renderStarted;
  job.cancel();
  expect(h.releases()).toBe(1);

  gate.resolve({ status: "ready", bytes: encoder.encode("late") });
  const result = await pending;
  expect(result).toMatchObject({ ok: false, cancelled: true });
  expect(h.releases()).toBe(1);
  expect(h.renders).toHaveLength(0);
  job.release();
  expect(h.releases()).toBe(1);
});

test("local text job: a late render after cancellation cannot replace the next job's retryable error", async () => {
  const renderGate = deferred<LocalDocumentRenderResult>();
  let markRenderStarted!: () => void;
  const renderStarted = new Promise<void>((resolve) => {
    markRenderStarted = resolve;
  });
  let translateCalls = 0;
  let renderCalls = 0;

  const h = harness();
  h.ports.native.prepare = async (name) =>
    name === "a.txt"
      ? { status: "ready", handle: 63, segments: [{ id: "a", text: "Alpha" }] }
      : { status: "ready", handle: 64, segments: [{ id: "b", text: "Beta" }] };
  h.ports.native.render = async (_handle, translations) => {
    renderCalls += 1;
    if (renderCalls === 1) {
      markRenderStarted();
      return renderGate.promise;
    }
    h.renders.push(translations);
    return { status: "ready", bytes: encoder.encode("rendered") };
  };
  h.ports.translate = async (input) => {
    translateCalls += 1;
    if (translateCalls === 1) {
      return { status: "success", text: "OLD", modelId: null, templateId: null };
    }
    if (translateCalls === 2) {
      return {
        status: "failed",
        error: { kind: "provider", code: "timeout", message: "timeout" },
      };
    }
    return { status: "success", text: `T:${input.sourceText}`, modelId: null, templateId: null };
  };

  const job = createLocalTextJob(h.ports);
  const pendingA = job.start(baseInput({ name: "a.txt" }));
  await renderStarted;
  job.cancel();

  const firstB = await job.start(baseInput({ name: "b.txt" }));
  expect(firstB).toMatchObject({ ok: false, code: "translation", retryable: true });

  renderGate.resolve({ status: "ready", bytes: encoder.encode("late") });
  const resultA = await pendingA;
  expect(resultA).toMatchObject({ ok: false, cancelled: true });

  const retried = await job.retry();
  expect(retried).toMatchObject({ ok: true });
  if (!retried.ok) return;
  expect(decoder.decode(retried.bytes)).toBe("rendered");
  expect(h.renders).toEqual([[{ id: "b", text: "T:Beta" }]]);
  expect(h.releases()).toBe(2);
});

test("local text job: a rejected source detection is a terminal resolution failure with one release", async () => {
  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 71,
    segments: [{ id: "p1", text: "Automatic language sample." }],
  });
  let translates = 0;
  h.ports.translate = async () => {
    translates += 1;
    return { status: "success", text: "unused", modelId: null, templateId: null };
  };
  const job = createLocalTextJob(h.ports);
  const result = await job.start(
    baseInput({
      sourceLanguage: AUTO_LANGUAGE,
      targetLanguage: "zh",
      detection: autoDetection,
      detectTextLanguage: async () => {
        throw new Error("detector exploded");
      },
    }),
  );

  expect(result).toMatchObject({
    ok: false,
    cancelled: false,
    code: "resolution",
    retryable: false,
    resolutionFailure: "failed",
  });
  expect(h.releases()).toBe(1);
  expect(translates).toBe(0);
  expect(h.renders).toHaveLength(0);
});

test("local text job: a detection rejection after cancellation returns cancellation", async () => {
  const gate = deferred<LocalTextJobDetection>();
  let markDetectStarted!: () => void;
  const detectStarted = new Promise<void>((resolve) => {
    markDetectStarted = resolve;
  });
  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 72,
    segments: [{ id: "p1", text: "Automatic language sample." }],
  });
  let translates = 0;
  h.ports.translate = async () => {
    translates += 1;
    return { status: "success", text: "unused", modelId: null, templateId: null };
  };
  const job = createLocalTextJob(h.ports);
  const pending = job.start(
    baseInput({
      sourceLanguage: AUTO_LANGUAGE,
      targetLanguage: "zh",
      detection: autoDetection,
      detectTextLanguage: () => {
        markDetectStarted();
        return gate.promise;
      },
    }),
  );
  await detectStarted;
  job.cancel();
  gate.reject(new Error("late detection rejection"));
  const result = await pending;

  expect(result).toMatchObject({ ok: false, cancelled: true });
  expect(h.releases()).toBe(1);
  expect(translates).toBe(0);
  expect(h.renders).toHaveLength(0);
});

test("local text job: a progress callback that cancels stops before the next side effect", async () => {
  let job!: ReturnType<typeof createLocalTextJob>;
  let translates = 0;
  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 81,
    segments: [{ id: "p1", text: "First paragraph." }],
  });
  h.ports.translate = async () => {
    translates += 1;
    return { status: "success", text: "translated", modelId: null, templateId: null };
  };
  job = createLocalTextJob({
    ...h.ports,
    onProgress: (progress) => {
      if (progress.stage === "translate") job.cancel();
    },
  });

  const result = await job.start(baseInput());
  expect(result).toMatchObject({ ok: false, cancelled: true });
  expect(translates).toBe(0);
  expect(h.releases()).toBe(1);
  expect(h.renders).toHaveLength(0);
});

test("local text job: a timeout with an unavailable fallback stays retryable and charges again", async () => {
  let attempt = 0;
  let sends = 0;
  const sessions: Array<string | undefined> = [];
  const executor = createPresetTranslator({
    resolveModelRequest: async (modelId) =>
      modelId === "primary"
        ? {
            ok: true,
            modelId,
            modelKey: "primary-key",
            connection: {
              providerTypeId: "openai",
              api: "openai-completions",
              baseUrl: "https://api.example.test/v1",
              credential: "sk-test",
            },
          }
        : { ok: false, reason: "backup resolver said no" },
    readDeepLCredential: async () => null,
    readDeepLXToken: async () => null,
    readGoogleCloudCredential: async () => null,
    recordGoogleCloudUsage: () => {},
    countUsageCharacters: (text) => [...text].length,
  });

  const h = harness();
  h.ports.native.prepare = async () => ({
    status: "ready",
    handle: 91,
    segments: [{ id: "p1", text: "First paragraph." }],
  });
  h.ports.translate = async (input, options) => {
    sends += 1;
    sessions.push(options?.sessionId);
    attempt += 1;
    return executor(input, {
      ...options,
      streamText: async (_connection, request) => {
        if (attempt === 1) {
          throw new ProviderProtocolError("timeout", t("protocol.error.timeout"));
        }
        return request.user.toUpperCase();
      },
    });
  };

  const preset: TranslationPreset = {
    ...aiPreset(),
    id: "ai-two",
    engine: {
      kind: "ai",
      modelIds: ["primary", "backup"],
      templates: [
        {
          id: "default",
          name: "Default",
          systemTemplate: "Translate to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "default",
    },
  };
  const job = createLocalTextJob(h.ports);
  const first = await job.start({
    name: "notes.txt",
    bytes: encoder.encode("First paragraph."),
    preset,
    sourceLanguage: "en",
    targetLanguage: "zh",
    detection: detection(),
  });

  expect(first).toMatchObject({
    ok: false,
    cancelled: false,
    code: "translation",
    retryable: true,
    retryMayCharge: true,
  });
  expect(sends).toBe(1);
  expect(h.renders).toHaveLength(0);

  const retried = await job.retry();
  expect(retried).toMatchObject({ ok: true });
  expect(sends).toBe(2);
  expect(sessions[0]).toBeTruthy();
  expect(sessions[1]).toBe(sessions[0]);
  expect(h.renders).toEqual([[{ id: "p1", text: "FIRST PARAGRAPH." }]]);
  expect(h.releases()).toBe(1);
});
