import { expect, test } from "nsh/test";
import type { LanguageDetectionSnapshot } from "../language-detection/preferences";
import type { TranslationPreset } from "../presets/types";
import { createLocalTextJob, type LocalTextJobPorts } from "./local-text-job";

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
