import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { initializeAiModules } from "../../../src/app/ai-setup";
import type { Api } from "@earendil-works/pi-ai";
import {
  credentialStorageKey,
  loadModelsState,
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/store";
import { makeChannel, makeModel } from "../models/__tests__/fixtures";
import type { AiDocumentJobResult } from "../../../src/features/document-translation/agent/ai-job";
import { createDocumentFiles } from "../../../src/platform/document-files";
import { AUTO_LANGUAGE } from "../../../src/framework/languages";
import type { HostServices } from "../../../src/framework/integrations";
import type {
  DocumentTranslationInput,
  DocumentTranslationJob,
  DocumentTranslationPhase,
} from "../../../src/integrations/document-translation";
import type { LanguageDetectionSnapshot } from "../../../src/features/language-detection/preferences";
import type { TranslationPreset } from "../../../src/features/presets/types";
import {
  DOCUMENT_STATUS_DELAY_MS,
  createDocumentSession,
  type DocumentSessionSavedInfo,
  type DocumentSessionFile,
  type DocumentSessionPorts,
  type AiDocumentJobRequest,
} from "../../../src/features/document-translation/session";

initializeAiModules();
import {
  createLocalTextJob,
  type LocalDocumentNativePort,
  type LocalTextJobPorts,
} from "../../../src/features/document-translation/local-text-job";

const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46]);
const TRANSLATED = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x32]);
const TXT = new TextEncoder().encode("First paragraph.\n\nSecond paragraph.");
const LOCAL_TRANSLATED = new TextEncoder().encode("translated document");

type LocalTranslateResult = Awaited<ReturnType<NonNullable<LocalTextJobPorts["translate"]>>>;

function preset(id: string, credentialRef = `${id}-ref`): TranslationPreset {
  return {
    id,
    name: id,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "deepl", credentialRef, documentTranslationEnabled: true },
  };
}

function file(name = "notes.pdf"): DocumentSessionFile {
  return { name, bytes: PDF, mediaType: "application/pdf", sourcePath: "C:\\Docs\\notes.pdf" };
}

function webPreset(id = "web"): TranslationPreset {
  return {
    id,
    name: id,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "google-web" },
  };
}

function textFile(name: string, bytes = TXT): DocumentSessionFile {
  const lower = name.toLowerCase();
  const mediaType = lower.endsWith(".md")
    ? "text/markdown"
    : lower.endsWith(".docx")
      ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      : "text/plain";
  return { name, bytes, mediaType, sourcePath: `C:\\Docs\\${name}` };
}

function aiPreset(id = "ai-preset", modelIds: string[] = ["m-primary"]): TranslationPreset {
  return {
    id,
    name: id,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds,
      templates: [{ id: "t", name: "Default", systemTemplate: "S", userTemplate: "U" }],
      defaultTemplateId: "t",
    },
  };
}

async function seedAiModel(options?: {
  image?: boolean;
  presetId?: string;
  defaultApi?: Api;
  modelKey?: string;
}) {
  await Storage.clear();
  const channel = makeChannel({
    id: "ch-ai",
    presetId: options?.presetId ?? "openai",
    defaultApi: options?.defaultApi ?? "openai-completions",
    baseUrl: "https://ai-session-model.example.test/v1",
  });
  const model = makeModel({
    id: "m-primary",
    providerId: channel.id,
    modelKey: options?.modelKey ?? "vision-model",
    enabled: true,
    capabilities: {
      text: true,
      image: options?.image ?? true,
      pdf: false,
      video: false,
    },
  });
  await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify([channel]));
  await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([model]));
  await Storage.setItem(credentialStorageKey(channel.id), "sk-model-secret");
  await loadModelsState();
}

function aiHarness(options?: { presets?: TranslationPreset[]; jobResult?: AiDocumentJobResult }) {
  const presets = options?.presets ?? [aiPreset()];
  const jobResult: AiDocumentJobResult = options?.jobResult ?? {
    ok: true,
    bytes: new TextEncoder().encode("太阳"),
    format: "txt",
    byteLength: 6,
    targetLanguage: "zh",
    sourceLanguage: "en",
  };
  const calls = {
    reads: [] as string[],
    jobRequests: [] as AiDocumentJobRequest[],
    saves: [] as Array<{
      name: string;
      bytes: number[];
      targetLanguage: string;
      sourcePath: string | null;
    }>,
    cancels: 0,
  };
  const ports: DocumentSessionPorts = {
    presets: () => presets,
    readCredential: async (presetId) => {
      calls.reads.push(presetId);
      return "deepl-secret";
    },
    channel: () => null,
    sleep: async () => {},
    save: async (input) => {
      calls.saves.push({
        name: input.name,
        bytes: Array.from(input.bytes),
        targetLanguage: input.targetLanguage,
        sourcePath: input.sourcePath,
      });
      return { ok: true, path: "C:\\Out\\sun.zh.txt" };
    },
    createAiJob: (request) => {
      calls.jobRequests.push(request);
      return {
        start: async () => jobResult,
        cancel: () => {
          calls.cancels += 1;
        },
      };
    },
    log: { warn() {} },
  };
  return { ports, calls, presets };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush() {
  for (let step = 0; step < 8; step += 1) await Promise.resolve();
}

function harness(options?: {
  presets?: TranslationPreset[];
  execute?: DocumentSessionPorts["channel"] extends infer _
    ? (
        input: DocumentTranslationInput,
        credential: HostServices["credential"],
      ) => Promise<DocumentTranslationJob>
    : never;
}) {
  const presets = options?.presets ?? [preset("account")];
  const calls = {
    reads: [] as string[],
    uploads: 0,
    downloads: 0,
    delays: [] as number[],
    credentials: [] as string[],
  };
  let channel: {
    execute: (
      binding: { credentialRef: string | null },
      input: DocumentTranslationInput,
      host: HostServices,
    ) => Promise<DocumentTranslationJob>;
  } | null = {
    execute: async (binding, input, host) => {
      calls.uploads += 1;
      calls.credentials.push(host.credential?.apiKey ?? "");
      if (binding.credentialRef !== "account-ref") {
        throw new Error("unexpected account");
      }
      if (options?.execute) return options.execute(input, host.credential);
      return {
        status: async () => ({ status: "done", billedCharacters: 1 }),
        download: async () => {
          calls.downloads += 1;
          return TRANSLATED;
        },
      };
    },
  };
  const ports: DocumentSessionPorts = {
    presets: () => presets,
    readCredential: async (presetId) => {
      calls.reads.push(presetId);
      return "secret-key";
    },
    channel: () => channel,
    sleep: async (ms) => {
      calls.delays.push(ms);
    },
    save: async () => ({ ok: true, path: "C:\\Out\\notes.en.pdf" }),
    log: { warn() {} },
  };
  return {
    presets,
    calls,
    ports,
    hideChannel() {
      channel = null;
    },
  };
}

function localHarness(options?: {
  presets?: TranslationPreset[];
  channel?: boolean;
  detection?: LanguageDetectionSnapshot;
  prepare?: LocalDocumentNativePort["prepare"];
  render?: LocalDocumentNativePort["render"];
  translate?: LocalTextJobPorts["translate"];
  save?: DocumentSessionPorts["save"];
}) {
  const base = harness({ presets: options?.presets ?? [webPreset()] });
  if (!options?.channel) base.hideChannel();
  const calls = {
    translations: [] as Array<{
      sourceText: string;
      sourceLanguage: string;
      targetLanguage: string;
    }>,
    saves: [] as Array<{ name: string; bytes: number[]; targetLanguage: string }>,
    cancels: 0,
    releases: 0,
  };
  base.ports.detectionSnapshot = () =>
    options?.detection ?? {
      detectors: [],
      nativeLanguage: "zh",
      preferredTranslationLanguage: "en",
    };
  base.ports.createLocalJob = (onProgress) => {
    const job = createLocalTextJob({
      native: {
        prepare: async (name, bytes) => {
          if (options?.prepare) return options.prepare(name, bytes);
          return {
            status: "ready",
            handle: 7,
            segments: [{ id: "p1", text: "Prepared prose." }],
          };
        },
        render: async (handle, translations) => {
          if (options?.render) return options.render(handle, translations);
          return { status: "ready", bytes: LOCAL_TRANSLATED };
        },
        release: () => {
          calls.releases += 1;
        },
      },
      translate: async (input, translateOptions) => {
        calls.translations.push({
          sourceText: input.sourceText,
          sourceLanguage: input.sourceLanguage,
          targetLanguage: input.targetLanguage,
        });
        if (options?.translate) return options.translate(input, translateOptions);
        return {
          status: "success",
          text: `Translated: ${input.sourceText}`,
          modelId: null,
          templateId: null,
        };
      },
      onProgress,
      log: { warn() {} },
    });
    return {
      start: (input) => job.start(input),
      retry: () => job.retry(),
      cancel: () => {
        calls.cancels += 1;
        job.cancel();
      },
      release: () => {
        calls.releases += 1;
        job.release();
      },
    };
  };
  base.ports.save = async (input) => {
    calls.saves.push({
      name: input.name,
      bytes: Array.from(input.bytes),
      targetLanguage: input.targetLanguage,
    });
    if (options?.save) return options.save(input);
    return { ok: true, path: "C:\\Out\\translated.txt" };
  };
  return { ...base, calls: base.calls, localCalls: calls };
}

test("document session: choosing a file does not read a key or upload", async () => {
  const { ports, calls } = harness();
  const session = createDocumentSession(ports);
  session.setPreset("account");
  session.select(file());
  expect(session.view()).toMatchObject({ phase: "selected", fileName: "notes.pdf", failure: null });
  expect(calls.reads).toEqual([]);
  expect(calls.uploads).toBe(0);

  session.setSource("en");
  session.setTarget("en");
  await session.start();
  expect(session.view().failure).toBe("same-language");
  expect(calls.reads).toEqual([]);

  session.setTarget("bn");
  await session.start();
  expect(session.view().failure).toBe("unsupported-language");
  expect(calls.uploads).toBe(0);
});

test("document session: one start uploads once and a changed account uploads nothing", async () => {
  const gate = deferred<string | null>();
  const { ports, calls } = harness();
  ports.readCredential = (presetId) => {
    calls.reads.push(presetId);
    return gate.promise;
  };
  const session = createDocumentSession(ports);
  session.setPreset("account");
  session.setTarget("de");
  session.select(file());
  const first = session.start();
  const second = session.start();
  expect(calls.uploads).toBe(0);
  gate.resolve("secret-key");
  await first;
  await second;
  expect(session.view().phase).toBe("ready");
  expect(calls.uploads).toBe(1);
  expect(calls.reads).toEqual(["account"]);
  expect(calls.credentials).toEqual(["secret-key"]);
  expect(JSON.stringify(session.view())).not.toContain("secret-key");

  const raced = harness();
  const credential = deferred<string | null>();
  raced.ports.readCredential = (presetId) => {
    raced.calls.reads.push(presetId);
    return credential.promise;
  };
  const race = createDocumentSession(raced.ports);
  race.setPreset("account");
  race.setTarget("de");
  race.select(file());
  const pending = race.start();
  race.setPreset("other");
  raced.presets.splice(0, 1, preset("other", "other-ref"));
  credential.resolve("secret-key");
  await pending;
  expect(raced.calls.uploads).toBe(0);
  expect(race.view().failure).toBe("changed");
});

test("document session: polls one job, keeps the download across save failures, and drops a stale result", async () => {
  const phases: DocumentTranslationPhase[] = [
    { status: "queued", retryAfterMs: 1500 },
    { status: "translating", retryAfterMs: null },
    { status: "done", billedCharacters: 42 },
  ];
  const seen: DocumentTranslationInput[] = [];
  const { ports, calls } = harness({
    execute: async (input) => {
      seen.push(input);
      let index = 0;
      return {
        status: async () => phases[index++] ?? phases[phases.length - 1]!,
        download: async () => {
          calls.downloads += 1;
          return TRANSLATED;
        },
      };
    },
  });
  const saves: Array<"cancelled" | "failed" | "saved"> = ["cancelled", "failed", "saved"];
  ports.save = async (_input) => {
    const next = saves.shift();
    if (next === "saved") return { ok: true, path: "C:\\Out\\notes.en.pdf" };
    return { ok: false, reason: next === "failed" ? "failed" : "cancelled" };
  };
  const session = createDocumentSession(ports);
  session.setPreset("account");
  session.setSource(AUTO_LANGUAGE);
  session.setTarget("en");
  session.select(file("季度 报告.pdf"));
  await session.start();
  expect(seen[0]?.sourceLanguage).toBe(AUTO_LANGUAGE);
  expect(seen[0]?.targetLanguage).toBe("en");
  expect(Object.hasOwn(seen[0] ?? {}, "apiKey")).toBe(false);
  expect(calls.delays).toEqual([1500, DOCUMENT_STATUS_DELAY_MS]);
  expect(session.view()).toMatchObject({
    phase: "ready",
    billedCharacters: 42,
    fileName: "季度 报告.pdf",
  });
  expect(calls.uploads).toBe(1);
  expect(calls.downloads).toBe(1);

  await session.save();
  expect(session.view().phase).toBe("ready");
  await session.save();
  expect(session.view()).toMatchObject({ phase: "ready", failure: "save" });
  await session.save();
  expect(session.view()).toMatchObject({ phase: "saved", savedPath: "C:\\Out\\notes.en.pdf" });
  expect(calls.uploads).toBe(1);
  expect(calls.downloads).toBe(1);

  const lost = harness({
    execute: async () => {
      throw new Error("socket closed");
    },
  });
  const lostSession = createDocumentSession(lost.ports);
  lostSession.setPreset("account");
  lostSession.setTarget("de");
  lostSession.select(file());
  await lostSession.start();
  await flush();
  expect(lost.calls.uploads).toBe(1);
  expect(lostSession.view().failure).toBe("upload-unknown");

  const lateGate = deferred<DocumentTranslationJob>();
  const late = harness({
    execute: () => lateGate.promise,
  });
  const lateSession = createDocumentSession(late.ports);
  lateSession.setPreset("account");
  lateSession.setTarget("de");
  lateSession.select(file("first.pdf"));
  const lateStart = lateSession.start();
  await flush();
  lateSession.discard();
  lateSession.setPreset("account");
  lateSession.setTarget("de");
  lateSession.select(file("second.pdf"));
  lateGate.resolve({
    status: async () => ({ status: "done", billedCharacters: 9 }),
    download: async () => {
      late.calls.downloads += 1;
      return TRANSLATED;
    },
  });
  await lateStart;
  expect(lateSession.view()).toMatchObject({
    phase: "selected",
    fileName: "second.pdf",
    failure: null,
  });
  expect(late.calls.uploads).toBe(1);
  expect(late.calls.downloads).toBe(0);
});

test("document session: a missing key uploads nothing and a poll failure rechecks the same job", async () => {
  const missing = harness();
  missing.ports.readCredential = async (presetId) => {
    missing.calls.reads.push(presetId);
    return null;
  };
  const missingSession = createDocumentSession(missing.ports);
  missingSession.setPreset("account");
  missingSession.setTarget("de");
  missingSession.select(file());
  await missingSession.start();
  expect(missing.calls.uploads).toBe(0);
  expect(missingSession.view().failure).toBe("missing-key");

  const denied = harness();
  denied.ports.readCredential = async () => {
    throw new Error("denied");
  };
  const deniedSession = createDocumentSession(denied.ports);
  deniedSession.setPreset("account");
  deniedSession.setTarget("de");
  deniedSession.select(file());
  await deniedSession.start();
  expect(denied.calls.uploads).toBe(0);
  expect(deniedSession.view().failure).toBe("storage");

  let polls = 0;
  const retry = harness({
    execute: async () => ({
      status: async () => {
        polls += 1;
        if (polls === 1) throw new Error("temporary");
        return { status: "done", billedCharacters: 3 };
      },
      download: async () => {
        retry.calls.downloads += 1;
        return TRANSLATED;
      },
    }),
  });
  const retrySession = createDocumentSession(retry.ports);
  retrySession.setPreset("account");
  retrySession.setTarget("de");
  retrySession.select(file());
  await retrySession.start();
  expect(retrySession.view()).toMatchObject({ failure: "poll", retry: "status" });
  expect(retry.calls.uploads).toBe(1);
  await retrySession.checkAgain();
  expect(retrySession.view()).toMatchObject({ phase: "ready", billedCharacters: 3, failure: null });
  expect(retry.calls.uploads).toBe(1);
  expect(retry.calls.downloads).toBe(1);
});

test("document session: auto-selects default preset, keeps fileBytes, swaps languages, and notifies on save", async () => {
  const { ports } = harness();
  const translatedPresets: string[] = [];
  const savedEntries: Array<{ fileName: string; savedPath: string; fileBytes: number }> = [];
  ports.onTranslated = (id) => translatedPresets.push(id);
  ports.onSaved = (entry) => savedEntries.push(entry);

  const session = createDocumentSession(ports);
  session.refresh();
  expect(session.view().presetId).toBe("account");

  session.select(file("slides.pptx"));
  expect(session.view().fileBytes).toBe(PDF.byteLength);

  session.setSource("en");
  session.setTarget("zh");
  session.swapLanguages();
  expect(session.view()).toMatchObject({ sourceLanguage: "zh", targetLanguage: "en" });

  await session.start();
  expect(translatedPresets).toEqual(["account"]);
  expect(session.view().fileBytes).toBe(PDF.byteLength);

  await session.save();
  expect(savedEntries).toEqual([
    {
      fileName: "slides.pptx",
      savedPath: "C:\\Out\\notes.en.pdf",
      sourceLanguage: "zh",
      targetLanguage: "en",
      billedCharacters: 1,
      fileBytes: PDF.byteLength,
    },
  ]);
});

test("document session: resolves auto target with Quick Translate rules and caches detected source", async () => {
  const seen: DocumentTranslationInput[] = [];
  const detectCalls: string[] = [];
  let savedTarget = "";
  const savedHistory: Array<{ sourceLanguage: string; targetLanguage: string }> = [];
  let snapshot = {
    detectors: [
      {
        id: "google" as const,
        binding: { enabled: true, configured: true, credentialRef: null, config: {} },
      },
    ],
    nativeLanguage: null as "zh" | null,
    preferredTranslationLanguage: "en" as const,
  };

  const { ports, calls } = harness({
    execute: async (input) => {
      seen.push(input);
      return {
        status: async () => ({ status: "done", billedCharacters: 25 }),
        download: async () => TRANSLATED,
      };
    },
  });
  ports.detectionSnapshot = () => snapshot;
  ports.detectSourceLanguage = async (doc) => {
    detectCalls.push(doc.name);
    return { ok: true, language: "zh" };
  };
  ports.save = async (input) => {
    savedTarget = input.targetLanguage;
    return { ok: true, path: `C:\\Out\\${input.name}.${input.targetLanguage}.pdf` };
  };
  ports.onSaved = (entry) =>
    savedHistory.push({
      sourceLanguage: entry.sourceLanguage,
      targetLanguage: entry.targetLanguage,
    });

  const session = createDocumentSession(ports);
  session.setPreset("account");
  session.select(file("report.pdf"));

  expect(session.view().targetLanguage).toBe(AUTO_LANGUAGE);
  await session.start();
  expect(session.view()).toMatchObject({
    phase: "failed",
    failure: "resolution",
    resolutionFailure: "missing_native_language",
  });
  expect(detectCalls).toEqual([]);
  expect(calls.reads).toEqual([]);
  expect(calls.uploads).toBe(0);

  snapshot = { ...snapshot, nativeLanguage: "zh" };
  await session.start();
  expect(detectCalls).toEqual(["report.pdf"]);
  expect(seen[0]).toMatchObject({ sourceLanguage: "zh", targetLanguage: "en" });
  expect(session.view()).toMatchObject({
    phase: "ready",
    detectedSourceLanguage: "zh",
    resolvedTargetLanguage: "en",
  });
  await session.save();
  expect(savedTarget).toBe("en");
  expect(savedHistory).toEqual([{ sourceLanguage: "zh", targetLanguage: "en" }]);

  // Concrete non-native source resolves directly to native language without invoking detector.
  session.discard();
  session.select(file("notes.txt"));
  session.setSource("fr");
  session.setTarget(AUTO_LANGUAGE);
  await session.start();
  expect(detectCalls).toEqual(["report.pdf"]);
  expect(seen[1]).toMatchObject({ sourceLanguage: "fr", targetLanguage: "zh" });

  // Unreadable document sample fails cleanly when both source and target are Auto.
  const unreadable = harness();
  unreadable.ports.detectionSnapshot = () => ({
    ...snapshot,
    detectors: snapshot.detectors,
    nativeLanguage: "zh",
  });
  unreadable.ports.detectSourceLanguage = async () => ({
    ok: false,
    code: "unreadable-sample",
  });
  const badSession = createDocumentSession(unreadable.ports);
  badSession.setPreset("account");
  badSession.select(file("scan.pdf"));
  await badSession.start();
  expect(badSession.view()).toMatchObject({
    phase: "failed",
    failure: "resolution",
    resolutionFailure: "unreadable-sample",
  });
  expect(unreadable.calls.uploads).toBe(0);
});

test("document session: refresh returns to no-preset when the last eligible preset turns off", async () => {
  const { presets, ports } = harness();
  const session = createDocumentSession(ports);
  session.refresh();
  expect(session.view()).toMatchObject({ phase: "empty", presetId: "account" });

  presets.splice(0, 1);
  session.refresh();
  expect(session.view()).toMatchObject({ phase: "no-preset", presetId: null });

  presets.push(preset("account"));
  session.refresh();
  expect(session.view()).toMatchObject({ phase: "empty", presetId: "account" });

  session.select(file());
  session.setTarget("en");
  await session.start();
  expect(session.view().phase).toBe("ready");
  presets.splice(0, 1);
  session.refresh();
  expect(session.view()).toMatchObject({ phase: "no-preset", presetId: null, fileName: null });
});

test("document session: Google Web translates TXT locally and saves history without billed characters or DeepL", async () => {
  const h = localHarness();
  const saved: DocumentSessionSavedInfo[] = [];
  h.ports.onSaved = (entry) => saved.push(entry);
  const session = createDocumentSession(h.ports);
  session.setRoute("local");
  session.setPreset("web");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("notes.txt"));

  await session.start();
  expect(session.view()).toMatchObject({
    phase: "ready",
    route: "local",
    fileName: "notes.txt",
    billedCharacters: null,
  });
  expect(h.localCalls.translations).toEqual([
    { sourceText: "Prepared prose.", sourceLanguage: "en", targetLanguage: "zh" },
  ]);
  expect(h.calls.reads).toEqual([]);
  expect(h.calls.uploads).toBe(0);

  await session.save();
  expect(session.view()).toMatchObject({ phase: "saved", billedCharacters: null });
  expect(saved).toEqual([
    {
      fileName: "notes.txt",
      savedPath: "C:\\Out\\translated.txt",
      sourceLanguage: "en",
      targetLanguage: "zh",
      billedCharacters: null,
      fileBytes: TXT.byteLength,
    },
  ]);
  expect(h.calls.uploads).toBe(0);
});

test("document session: local route accepts MD, DOCX, and TXT while DeepL never falls back from MD", async () => {
  const h = localHarness({
    presets: [preset("account"), webPreset()],
    channel: true,
  });

  for (const name of ["notes.md", "notes.docx", "notes.txt"]) {
    const session = createDocumentSession(h.ports);
    session.setRoute("local");
    session.setPreset("web");
    session.setSource("en");
    session.setTarget("zh");
    session.select(textFile(name));
    await session.start();
    expect(session.view()).toMatchObject({ phase: "ready", route: "local", fileName: name });
    session.discard();
  }
  expect(h.localCalls.translations).toHaveLength(3);
  expect(h.calls.uploads).toBe(0);

  const deepl = createDocumentSession(h.ports);
  deepl.setRoute("deepl");
  deepl.setPreset("account");
  deepl.select(textFile("real.md"));
  deepl.setRoute("local");
  deepl.setRoute("deepl");
  expect(deepl.view()).toMatchObject({ route: "deepl", fileName: "real.md" });
  await deepl.start();
  expect(deepl.view().route).toBe("deepl");
  expect(deepl.view().phase).not.toBe("ready");
  expect(h.calls.uploads).toBe(0);
});

test("document session: local auto-detection receives prepared prose and explicit languages skip detection", async () => {
  const detection: LanguageDetectionSnapshot = {
    detectors: [
      {
        id: "google",
        binding: { enabled: true, configured: true, credentialRef: null, config: {} },
      },
    ],
    nativeLanguage: "zh",
    preferredTranslationLanguage: "en",
  };
  const detectedSamples: string[] = [];
  let fileDetections = 0;
  const h = localHarness({ detection });
  h.ports.detectSourceLanguage = async () => {
    fileDetections += 1;
    return { ok: true, language: "fr" };
  };
  h.ports.detectTextLanguage = async (sample) => {
    detectedSamples.push(sample);
    return { ok: true, language: "fr" };
  };
  const session = createDocumentSession(h.ports);
  session.setRoute("local");
  session.setPreset("web");
  session.setSource(AUTO_LANGUAGE);
  session.setTarget("en");
  session.select(textFile("raw.txt", new TextEncoder().encode("RAW FILE BYTES")));

  await session.start();
  expect(detectedSamples).toEqual(["Prepared prose."]);
  expect(fileDetections).toBe(0);
  expect(session.view()).toMatchObject({
    phase: "ready",
    detectedSourceLanguage: "fr",
    resolvedTargetLanguage: "en",
  });
  expect(h.localCalls.translations).toEqual([
    { sourceText: "Prepared prose.", sourceLanguage: "fr", targetLanguage: "en" },
  ]);

  let explicitDetections = 0;
  const explicit = localHarness({ detection });
  explicit.ports.detectTextLanguage = async () => {
    explicitDetections += 1;
    return { ok: true, language: "fr" };
  };
  const explicitSession = createDocumentSession(explicit.ports);
  explicitSession.setRoute("local");
  explicitSession.setPreset("web");
  explicitSession.setSource("en");
  explicitSession.setTarget("zh");
  explicitSession.select(textFile("explicit.txt"));
  await explicitSession.start();
  expect(explicitDetections).toBe(0);
  expect(explicit.localCalls.translations).toEqual([
    { sourceText: "Prepared prose.", sourceLanguage: "en", targetLanguage: "zh" },
  ]);
});

test("document session: cancelled and colliding local saves keep ready bytes without retranslating", async () => {
  let attempt = 0;
  const h = localHarness({
    save: async () => {
      attempt += 1;
      if (attempt === 1) return { ok: false, reason: "cancelled" };
      if (attempt === 2) return { ok: false, reason: "exists" };
      return { ok: true, path: "C:\\Out\\notes.zh.txt" };
    },
  });
  const session = createDocumentSession(h.ports);
  session.setRoute("local");
  session.setPreset("web");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("notes.txt"));
  await session.start();

  await session.save();
  expect(session.view()).toMatchObject({ phase: "ready", failure: null });
  await session.save();
  expect(session.view()).toMatchObject({ phase: "ready", failure: "save" });
  await session.save();
  expect(session.view()).toMatchObject({ phase: "saved", failure: null });
  expect(h.localCalls.translations).toHaveLength(1);
  expect(h.localCalls.saves.map((save) => save.bytes)).toEqual([
    Array.from(LOCAL_TRANSLATED),
    Array.from(LOCAL_TRANSLATED),
    Array.from(LOCAL_TRANSLATED),
  ]);
});

test("document session: file, preset, and language changes cancel local work and discard stale bytes", async () => {
  for (const change of ["file", "preset", "language"] as const) {
    const gate = deferred<LocalTranslateResult>();
    const began = deferred<void>();
    const h = localHarness({
      presets: [webPreset("web"), webPreset("other")],
      translate: async () => {
        began.resolve(undefined);
        return gate.promise;
      },
    });
    const session = createDocumentSession(h.ports);
    session.setRoute("local");
    session.setPreset("web");
    session.setSource("en");
    session.setTarget("zh");
    session.select(textFile("first.txt"));
    const pending = session.start();
    await began.promise;
    expect(h.localCalls.translations).toHaveLength(1);

    if (change === "file") session.select(textFile("second.txt"));
    if (change === "preset") session.setPreset("other");
    if (change === "language") session.setTarget("fr");
    expect(h.localCalls.cancels).toBe(1);

    gate.resolve({ status: "success", text: "translated", modelId: null, templateId: null });
    await pending;
    expect(session.view().phase).not.toBe("ready");
    expect(session.view().billedCharacters).toBeNull();
    await session.save();
    expect(h.localCalls.saves).toHaveLength(0);
  }
});

test("document session: saved toolbar choices restore before the first render", () => {
  const h = localHarness({
    presets: [preset("account"), preset("work"), webPreset("web")],
    channel: true,
  });
  const session = createDocumentSession(h.ports);
  session.restorePreferences({
    presetId: "work",
    route: "deepl",
    sourceLanguage: "ja",
    targetLanguage: "de",
  });
  expect(session.view()).toMatchObject({
    phase: "empty",
    route: "deepl",
    presetId: "work",
    sourceLanguage: "ja",
    targetLanguage: "de",
    detectedSourceLanguage: null,
    resolvedTargetLanguage: "de",
    failure: null,
  });
});

test("document session: a saved route no preset serves keeps the available one", () => {
  const h = localHarness({ presets: [webPreset("web")] });
  const session = createDocumentSession(h.ports);
  session.restorePreferences({
    presetId: "account",
    route: "deepl",
    sourceLanguage: "vi",
    targetLanguage: "th",
  });
  expect(session.view()).toMatchObject({
    phase: "empty",
    route: "local",
    presetId: "web",
    sourceLanguage: "vi",
    targetLanguage: "th",
  });
});

test("document session: a saved pair DeepL cannot read falls back to Automatic", () => {
  const { ports } = harness({ presets: [preset("account")] });
  const session = createDocumentSession(ports);
  session.restorePreferences({
    presetId: "account",
    route: "deepl",
    sourceLanguage: "vi",
    targetLanguage: "th",
  });
  expect(session.view()).toMatchObject({
    route: "deepl",
    presetId: "account",
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
    resolvedTargetLanguage: null,
  });
});

test("document session: a saved preset the route lost falls back to the first it offers", () => {
  const { ports } = harness({ presets: [preset("account"), preset("work")] });
  const session = createDocumentSession(ports);
  session.restorePreferences({
    presetId: "gone",
    route: "deepl",
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  });
  expect(session.view()).toMatchObject({ route: "deepl", presetId: "account", phase: "empty" });
});

test("document session: restored local pair drives the next run", async () => {
  const h = localHarness();
  const session = createDocumentSession(h.ports);
  session.restorePreferences({
    presetId: "web",
    route: "local",
    sourceLanguage: "ko",
    targetLanguage: "zh",
  });
  session.select(textFile("notes.txt"));
  await session.start();
  expect(session.view()).toMatchObject({ phase: "ready", route: "local" });
  expect(h.localCalls.translations).toEqual([
    { sourceText: "Prepared prose.", sourceLanguage: "ko", targetLanguage: "zh" },
  ]);
});

test("document session: preset-first routing derives native route support from the active preset", async () => {
  const unoptedDeepL: TranslationPreset = {
    id: "deepl-text",
    name: "DeepL Text",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "deepl", credentialRef: "text-ref", documentTranslationEnabled: false },
  };
  const h = localHarness({
    presets: [preset("account"), webPreset("web"), unoptedDeepL],
    channel: true,
  });
  let changes = 0;
  h.ports.onChange = () => {
    changes += 1;
  };
  const session = createDocumentSession(h.ports);
  expect(session.view()).toMatchObject({
    presetId: "account",
    route: "deepl",
    supportsNativeRoute: true,
  });

  // Switching to a non-document preset drops to local and ignores native route changes.
  session.setPreset("web");
  expect(session.view()).toMatchObject({
    presetId: "web",
    route: "local",
    supportsNativeRoute: false,
  });
  session.setRoute("deepl");
  expect(session.view()).toMatchObject({
    presetId: "web",
    route: "local",
    supportsNativeRoute: false,
  });

  // Switching to an unopted DeepL preset stays on local and keeps supportsNativeRoute false.
  session.setPreset("deepl-text");
  expect(session.view()).toMatchObject({
    presetId: "deepl-text",
    route: "local",
    supportsNativeRoute: false,
  });
  session.setRoute("deepl");
  expect(session.view()).toMatchObject({
    presetId: "deepl-text",
    route: "local",
    supportsNativeRoute: false,
  });

  // Enabling document translation in Presets while staying on local notifies the UI.
  const beforeEnableChanges = changes;
  h.presets[2] = {
    ...unoptedDeepL,
    engine: { kind: "deepl", credentialRef: "text-ref", documentTranslationEnabled: true },
  };
  session.refresh();
  expect(changes).toBeGreaterThan(beforeEnableChanges);
  expect(session.view()).toMatchObject({
    presetId: "deepl-text",
    route: "local",
    supportsNativeRoute: true,
  });

  // Turning document translation back off while on native API drops back to local.
  session.setPreset("account");
  expect(session.view()).toMatchObject({
    presetId: "account",
    route: "local",
    supportsNativeRoute: true,
  });
  session.setSource("vi");
  session.setTarget("th");
  session.setRoute("deepl");
  expect(session.view()).toMatchObject({
    presetId: "account",
    route: "deepl",
    supportsNativeRoute: true,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  });

  session.setTarget("en");
  session.select(file("report.pdf"));
  await session.start();
  expect(session.view()).toMatchObject({ phase: "ready", route: "deepl" });
  expect(h.calls.uploads).toBe(1);

  h.presets[0] = {
    ...preset("account"),
    engine: { kind: "deepl", credentialRef: "account-ref", documentTranslationEnabled: false },
  };
  session.refresh();
  expect(session.view()).toMatchObject({
    presetId: "account",
    route: "local",
    supportsNativeRoute: false,
  });
});

test("document session: AI is an independent route and selecting a file does not start it", () => {
  const h = aiHarness();
  const session = createDocumentSession(h.ports);
  expect(session.view()).toMatchObject({
    presetId: "ai-preset",
    route: "local",
    supportsNativeRoute: false,
    supportsAiRoute: true,
  });

  session.setRoute("ai");
  expect(session.view().route).toBe("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("sun.txt", new TextEncoder().encode("Sun\nMoon\n")));
  expect(session.view()).toMatchObject({
    phase: "selected",
    route: "ai",
    supportsAiRoute: true,
    fileName: "sun.txt",
  });
  expect(h.calls.jobRequests).toHaveLength(0);
  expect(h.calls.reads).toEqual([]);
});

test("document session: AI start blocks a text-only primary model without a job or DeepL key", async () => {
  await seedAiModel({ image: false });
  const h = aiHarness();
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("sun.txt", new TextEncoder().encode("Sun\nMoon\n")));
  await session.start();
  expect(session.view()).toMatchObject({ phase: "failed", failure: "vision", route: "ai" });
  expect(h.calls.jobRequests).toHaveLength(0);
  expect(h.calls.reads).toEqual([]);
});

test("document session: AI start rejects the Gemini Interactions protocol before creating a job", async () => {
  await seedAiModel({
    image: true,
    presetId: "gemini",
    defaultApi: "gemini-interactions",
    modelKey: "gemini-2.5-pro",
  });
  const h = aiHarness();
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("sun.txt", new TextEncoder().encode("Sun\nMoon\n")));
  await session.start();
  expect(session.view()).toMatchObject({ phase: "failed", failure: "model", route: "ai" });
  expect(h.calls.jobRequests).toHaveLength(0);
  expect(h.calls.reads).toEqual([]);
});

test("document session: AI start passes the resolved vision model and reaches ready", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  const source = new TextEncoder().encode("Sun\nMoon\n");
  session.select(textFile("sun.txt", source));
  await session.start();
  expect(session.view()).toMatchObject({
    phase: "ready",
    route: "ai",
    resolvedTargetLanguage: "zh",
    failure: null,
    fileName: "sun.txt",
  });
  expect(h.calls.jobRequests).toHaveLength(1);
  const request = h.calls.jobRequests[0]!;
  expect(request.name).toBe("sun.txt");
  expect(Array.from(request.bytes)).toEqual(Array.from(source));
  expect(request.sourceLanguage).toBe("en");
  expect(request.targetLanguage).toBe("zh");
  expect(request.modelKey).toBe("vision-model");
  expect(request.connection).toMatchObject({
    providerTypeId: "openai",
    api: "openai-completions",
    credential: "sk-model-secret",
    baseUrl: "https://ai-session-model.example.test/v1",
  });
  expect(request.facts?.capabilities.image).toBe(true);
  expect(request.providerSessionId.length).toBeGreaterThan(0);
  expect(request.signal.aborted).toBe(false);
  expect(h.calls.reads).toEqual([]);
  expect(h.calls.saves).toHaveLength(0);
});

test("document session: AI save uses the target suffix, writes once, and records history after success", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  const saved: DocumentSessionSavedInfo[] = [];
  const suggestedNames: string[] = [];
  const writes: Array<{ path: string; bytes: number[] }> = [];
  const files = createDocumentFiles({
    pickFiles: async () => [],
    readDocument: async () => ({ status: "failed" }),
    chooseSavePath: async (suggestedName) => {
      suggestedNames.push(suggestedName);
      return `C:\\Out\\${suggestedName}`;
    },
    writeNewFile: async (path, bytes) => {
      writes.push({ path, bytes: Array.from(bytes) });
      return "saved";
    },
  });
  h.ports.save = (input) => files.save(input);
  h.ports.onSaved = (entry) => saved.push(entry);

  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("sun.txt", new TextEncoder().encode("Sun\nMoon\n")));
  await session.start();
  expect(session.view().phase).toBe("ready");

  await session.save();
  expect(suggestedNames).toEqual(["sun.zh.txt"]);
  expect(writes).toHaveLength(1);
  expect(writes[0]!.path).toBe("C:\\Out\\sun.zh.txt");
  expect(new TextDecoder().decode(new Uint8Array(writes[0]!.bytes))).toBe("太阳");
  expect(session.view()).toMatchObject({
    phase: "saved",
    savedPath: "C:\\Out\\sun.zh.txt",
    failure: null,
  });
  expect(saved).toEqual([
    {
      fileName: "sun.txt",
      savedPath: "C:\\Out\\sun.zh.txt",
      sourceLanguage: "en",
      targetLanguage: "zh",
      billedCharacters: null,
      fileBytes: 9,
    },
  ]);

  await session.save();
  expect(suggestedNames).toHaveLength(1);
  expect(writes).toHaveLength(1);
  expect(saved).toHaveLength(1);
});

test("document session: AI retains ready bytes after a cancelled or colliding save", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  const saved: DocumentSessionSavedInfo[] = [];
  const suggestedNames: string[] = [];
  const writes: Array<{ path: string; bytes: number[] }> = [];
  const choices: Array<string | null> = [null, "C:\\Docs\\sun.txt", "C:\\Out\\sun.zh.txt"];
  const files = createDocumentFiles({
    pickFiles: async () => [],
    readDocument: async () => ({ status: "failed" }),
    chooseSavePath: async (suggestedName) => {
      suggestedNames.push(suggestedName);
      return choices.shift() ?? null;
    },
    writeNewFile: async (path, bytes) => {
      writes.push({ path, bytes: Array.from(bytes) });
      return "saved";
    },
  });
  h.ports.save = (input) => files.save(input);
  h.ports.onSaved = (entry) => saved.push(entry);

  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("sun.txt", new TextEncoder().encode("Sun\nMoon\n")));
  await session.start();

  await session.save();
  expect(session.view()).toMatchObject({
    phase: "ready",
    failure: null,
    savedPath: null,
    resolvedTargetLanguage: "zh",
  });
  expect(saved).toHaveLength(0);
  expect(writes).toHaveLength(0);

  await session.save();
  expect(session.view()).toMatchObject({
    phase: "ready",
    failure: "save",
    savedPath: null,
  });
  expect(saved).toHaveLength(0);
  expect(writes).toHaveLength(0);

  await session.save();
  expect(suggestedNames).toEqual(["sun.zh.txt", "sun.zh.txt", "sun.zh.txt"]);
  expect(writes).toEqual([
    { path: "C:\\Out\\sun.zh.txt", bytes: Array.from(new TextEncoder().encode("太阳")) },
  ]);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    fileName: "sun.txt",
    savedPath: "C:\\Out\\sun.zh.txt",
    targetLanguage: "zh",
  });
  expect(session.view()).toMatchObject({
    phase: "saved",
    savedPath: "C:\\Out\\sun.zh.txt",
    failure: null,
  });
});

test("document session: restores an AI route and drops it when the preset is disabled", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness({ presets: [aiPreset(), webPreset("web")] });
  const session = createDocumentSession(h.ports);
  session.restorePreferences({
    presetId: "ai-preset",
    route: "ai",
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
  expect(session.view()).toMatchObject({
    phase: "empty",
    presetId: "ai-preset",
    route: "ai",
    supportsAiRoute: true,
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
  expect(h.calls.jobRequests).toHaveLength(0);

  h.presets[0] = { ...aiPreset(), enabled: false };
  session.refresh();
  expect(session.view().route).not.toBe("ai");
  expect(session.view().supportsAiRoute).toBe(false);
  expect(session.view().presetId).toBe("web");
  expect(h.calls.jobRequests).toHaveLength(0);

  // A disabled AI preset is never restored even when mentioned in saved choices.
  const disabled = createDocumentSession(h.ports);
  disabled.restorePreferences({
    presetId: "ai-preset",
    route: "ai",
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
  expect(disabled.view().presetId).toBe("web");
  expect(disabled.view().route).not.toBe("ai");
});

test("document session: AI PDF start is blocked before any model request when PDFium is missing", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  h.ports.pdfiumReady = async () => false;
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(file("Q3_Report.pdf"));
  await session.start();
  expect(session.view()).toMatchObject({ phase: "failed", failure: "missing-pdfium", route: "ai" });
  expect(h.calls.jobRequests).toHaveLength(0);
  expect(h.calls.reads).toEqual([]);
});

test("document session: non-PDF AI formats do not need PDFium even after a blocked PDF", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  h.ports.pdfiumReady = () => false;
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(file("Q3_Report.pdf"));
  await session.start();
  expect(session.view().failure).toBe("missing-pdfium");

  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("Budget_2026.xlsx"));
  await session.start();
  expect(session.view()).toMatchObject({
    phase: "ready",
    route: "ai",
    fileName: "Budget_2026.xlsx",
    failure: null,
  });
  expect(h.calls.jobRequests).toHaveLength(1);
});

test("document session: AI auto target uses the inspected sample and saves under the concrete language", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  const detected: string[] = [];
  h.ports.detectAiSourceLanguage = async (selected) => {
    detected.push(selected.name);
    return { ok: true, language: "en" };
  };
  h.ports.detectionSnapshot = () => ({
    detectors: [
      {
        id: "google" as const,
        binding: { enabled: true, configured: true, credentialRef: null, config: {} },
      },
    ],
    nativeLanguage: "zh",
    preferredTranslationLanguage: "en",
  });
  const suggestedNames: string[] = [];
  const saved: DocumentSessionSavedInfo[] = [];
  h.ports.save = async (input) => {
    suggestedNames.push(`${input.name}:${input.targetLanguage}`);
    return { ok: true, path: "C:\\Out\\report.zh.xlsx" };
  };
  h.ports.onSaved = (entry) => saved.push(entry);
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.select(textFile("report.xlsx"));
  await session.start();

  expect(detected).toEqual(["report.xlsx"]);
  expect(h.calls.jobRequests).toHaveLength(1);
  expect(h.calls.jobRequests[0]).toMatchObject({
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
  expect(session.view()).toMatchObject({
    phase: "ready",
    detectedSourceLanguage: "en",
    resolvedTargetLanguage: "zh",
  });
  await session.save();
  expect(suggestedNames).toHaveLength(1);
  expect(suggestedNames[0]).toBe("report.xlsx:zh");
  expect(saved).toEqual([
    {
      fileName: "report.xlsx",
      savedPath: "C:\\Out\\report.zh.xlsx",
      sourceLanguage: "en",
      targetLanguage: "zh",
      billedCharacters: null,
      fileBytes: TXT.byteLength,
    },
  ]);

  // An unresolved automatic language fails before a job is created.
  const unresolved = aiHarness();
  unresolved.ports.detectionSnapshot = () => ({
    detectors: [],
    nativeLanguage: null,
    preferredTranslationLanguage: "en",
  });
  const blocked = createDocumentSession(unresolved.ports);
  blocked.setPreset("ai-preset");
  blocked.setRoute("ai");
  blocked.setSource("en");
  blocked.setTarget(AUTO_LANGUAGE);
  blocked.select(textFile("report.txt"));
  await blocked.start();
  expect(blocked.view()).toMatchObject({
    phase: "failed",
    failure: "resolution",
    resolutionFailure: "missing_native_language",
  });
  expect(unresolved.calls.jobRequests).toHaveLength(0);
});

test("document session: cancelling or replacing an AI job discards stale progress and output", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  let cancels = 0;
  const starts: Array<
    ReturnType<
      typeof deferred<
        import("../../../src/features/document-translation/agent/ai-job").AiDocumentJobResult
      >
    >
  > = [];
  const progressCallbacks: Array<
    (
      progress: import("../../../src/features/document-translation/agent/ai-job").AiDocumentProgress,
    ) => void
  > = [];
  h.ports.createAiJob = (request) => {
    const pending =
      deferred<
        import("../../../src/features/document-translation/agent/ai-job").AiDocumentJobResult
      >();
    starts.push(pending);
    const onProgress = request.onProgress;
    progressCallbacks.push((progress) => onProgress?.(progress));
    return {
      start: () => pending.promise,
      cancel: () => {
        cancels += 1;
      },
    };
  };
  const saved: DocumentSessionSavedInfo[] = [];
  h.ports.onSaved = (entry) => saved.push(entry);
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("Budget_2026.xlsx"));
  const first = session.start();
  for (let step = 0; step < 50 && starts.length === 0; step += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  expect(starts).toHaveLength(1);
  progressCallbacks[0]!({ stage: "translate", unit: "sheet", completed: 1, total: 2 });
  expect(session.view().aiProgress).toEqual({
    stage: "translate",
    unit: "sheet",
    completed: 1,
    total: 2,
  });
  expect(session.view().phase).toBe("processing");

  session.select(textFile("next.txt"));
  expect(cancels).toBe(1);
  expect(session.view()).toMatchObject({
    phase: "selected",
    fileName: "next.txt",
    aiProgress: null,
  });
  starts[0]!.resolve({
    ok: true,
    bytes: new TextEncoder().encode("旧译文"),
    format: "xlsx",
    byteLength: 9,
    targetLanguage: "zh",
    sourceLanguage: "en",
  });
  await first;
  expect(session.view()).toMatchObject({
    phase: "selected",
    fileName: "next.txt",
    aiProgress: null,
  });
  expect(saved).toHaveLength(0);

  const second = session.start();
  for (let step = 0; step < 50 && starts.length < 2; step += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  expect(starts).toHaveLength(2);
  progressCallbacks[1]!({ stage: "compose", unit: "section", completed: 1, total: 1 });
  expect(session.view().aiProgress?.stage).toBe("compose");
  session.cancelAi();
  expect(cancels).toBe(2);
  starts[1]!.resolve({ ok: false, cancelled: true, code: "model" });
  await second;
  expect(session.view()).toMatchObject({
    phase: "selected",
    fileName: "next.txt",
    failure: null,
    aiProgress: null,
  });
  expect(saved).toHaveLength(0);
});

test("document session: cancelling during AI detection invalidates late model dispatch", async () => {
  await seedAiModel({ image: true });
  const h = aiHarness();
  const detection = deferred<{ ok: true; language: "en" }>();
  const detectedSignals: AbortSignal[] = [];
  h.ports.detectAiSourceLanguage = async (_file, _detectors, signal) => {
    if (signal) detectedSignals.push(signal);
    return detection.promise;
  };
  h.ports.detectionSnapshot = () => ({
    detectors: [
      {
        id: "google" as const,
        binding: { enabled: true, configured: true, credentialRef: null, config: {} },
      },
    ],
    nativeLanguage: "zh",
    preferredTranslationLanguage: "en",
  });
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource(AUTO_LANGUAGE);
  session.setTarget("zh");
  session.select(textFile("notes.txt"));
  const start = session.start();
  for (let step = 0; step < 50 && detectedSignals.length === 0; step += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  expect(session.view()).toMatchObject({ phase: "detecting", fileName: "notes.txt" });
  session.cancelAi();
  expect(detectedSignals[0]?.aborted).toBe(true);
  expect(session.view()).toMatchObject({
    phase: "selected",
    route: "ai",
    fileName: "notes.txt",
    failure: null,
    resolutionFailure: null,
    aiProgress: null,
  });
  detection.resolve({ ok: true, language: "en" });
  await start;
  expect(h.calls.jobRequests).toHaveLength(0);
  expect(session.view()).toMatchObject({
    phase: "selected",
    fileName: "notes.txt",
    failure: null,
    aiProgress: null,
  });
});

test("document session: records and surfaces the AI failure code, reason, and detail", async () => {
  await seedAiModel({ image: true });
  const warnings: string[] = [];
  const h = aiHarness({
    jobResult: {
      ok: false,
      cancelled: false,
      code: "model",
      reason: "model_error",
      detail: "联系服务商时请求超时。 [timeout]",
    },
  });
  h.ports.log = {
    warn: (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    },
  };
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("sun.txt"));
  await session.start();
  expect(session.view()).toMatchObject({
    phase: "failed",
    failure: "model",
    failureDiagnostic: {
      code: "model",
      reason: "model_error",
      detail: "联系服务商时请求超时。 [timeout]",
    },
  });
  expect(warnings).toContain(
    "AI document translation failed: model · model_error · 联系服务商时请求超时。 [timeout]",
  );
});
