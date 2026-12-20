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
import type {
  AiDocumentExecutionEvent,
  AiDocumentJobResult,
  AiTimelineNextAction,
  AiTimelineProgress,
  AiTimelineSnapshot,
  AiTimelineStatus,
  AiTimelineStep,
} from "../../../src/features/document-translation/agent/ai-job";
import { createDocumentFiles } from "../../../src/platform/document-files";
import { captureLogs } from "./__tests__/capture-logs";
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
  type DocumentSessionView,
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

function timelineStep(
  id: string,
  status: AiTimelineStatus = "pending",
  extra: {
    title?: string;
    note?: string | null;
    progress?: AiTimelineProgress | null;
  } = {},
): AiTimelineStep {
  return {
    id,
    title: extra.title ?? `Step ${id}`,
    status,
    note: extra.note ?? null,
    progress: extra.progress ?? null,
  };
}

function timelineSnapshot(
  steps: readonly AiTimelineStep[],
  options: {
    currentId?: string | null;
    uiLocale?: string;
    operation?: AiTimelineSnapshot["operation"];
    nextAction?: AiTimelineNextAction;
  } = {},
): AiTimelineSnapshot {
  const currentId = options.currentId ?? null;
  const active = steps.findIndex((step) => step.status === "in_progress");
  const computedNext: AiTimelineNextAction =
    active >= 0
      ? active === steps.length - 1
        ? "finalize"
        : "update"
      : steps.some((step) => step.status === "pending")
        ? "start"
        : "none";
  return {
    uiLocale: options.uiLocale ?? "en",
    steps,
    currentId,
    nextAction: options.nextAction ?? computedNext,
    operation: options.operation ?? { status: "idle" },
    revision: 1,
  };
}

interface ControlledAiJob {
  readonly request: AiDocumentJobRequest;
  readonly pending: ReturnType<typeof deferred<AiDocumentJobResult>>;
  readonly resumeAvailable: boolean;
  cancels: number;
  readonly resumeCalls: Array<{ confirmUnknown?: boolean; manualRepair?: boolean } | undefined>;
  resumePending: ReturnType<typeof deferred<AiDocumentJobResult>> | null;
  start: () => Promise<AiDocumentJobResult>;
  cancel: () => void;
  resume?: (options?: {
    confirmUnknown?: boolean;
    manualRepair?: boolean;
  }) => Promise<AiDocumentJobResult>;
}

function controlledAiHarness(options: { resume?: boolean } = {}) {
  const h = aiHarness();
  const jobs: ControlledAiJob[] = [];
  h.ports.createAiJob = (request) => {
    const pending = deferred<AiDocumentJobResult>();
    const resumeAvailable = options.resume === true;
    const job: ControlledAiJob = {
      request,
      pending,
      resumeAvailable,
      cancels: 0,
      resumeCalls: [],
      resumePending: null,
      start: () => pending.promise,
      cancel: () => {
        job.cancels += 1;
      },
    };
    if (resumeAvailable) {
      job.resume = (callOptions) => {
        job.resumeCalls.push(callOptions);
        const resumePending = deferred<AiDocumentJobResult>();
        job.resumePending = resumePending;
        return resumePending.promise;
      };
    }
    jobs.push(job);
    return {
      start: job.start,
      cancel: job.cancel,
      ...(job.resume ? { resume: job.resume } : {}),
    };
  };
  delete h.ports.log;
  const session = createDocumentSession(h.ports);
  session.setPreset("ai-preset");
  session.setRoute("ai");
  session.setSource("en");
  session.setTarget("zh");
  return { h, jobs, session };
}

async function startControlledAi(
  session: ReturnType<typeof createDocumentSession>,
  jobs: ControlledAiJob[],
  file: DocumentSessionFile = textFile("Budget_2026.xlsx"),
  expectedJobs = jobs.length + 1,
) {
  session.select(file);
  const started = session.start();
  for (let step = 0; step < 100 && jobs.length < expectedJobs; step += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  expect(jobs.length).toBe(expectedJobs);
  return { run: started };
}

const okResult: AiDocumentJobResult = {
  ok: true,
  bytes: new TextEncoder().encode("太阳"),
  format: "txt",
  byteLength: 6,
  targetLanguage: "zh",
  sourceLanguage: "en",
};

function emitTimeline(
  job: ControlledAiJob,
  steps: readonly AiTimelineStep[],
  options: {
    currentId?: string | null;
    uiLocale?: string;
    operation?: AiTimelineSnapshot["operation"];
  } = {},
) {
  job.request.onTimeline?.(timelineSnapshot(steps, options));
}

function emitEvent(job: ControlledAiJob, event: AiDocumentExecutionEvent) {
  job.request.onDocumentEvent?.(event);
}

function repairOf(view: DocumentSessionView) {
  return view.aiTimeline?.repair ?? null;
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

test("document session: AI is the independent default route and selecting a file does not start it", () => {
  const h = aiHarness();
  const session = createDocumentSession(h.ports);
  expect(session.view()).toMatchObject({
    presetId: "ai-preset",
    route: "ai",
    supportsNativeRoute: false,
    supportsAiRoute: true,
  });

  session.setRoute("local");
  expect(session.view().route).toBe("local");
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

test("document session: choosing an AI model preset defaults the route to AI parsing", () => {
  const h = aiHarness({ presets: [webPreset("web"), aiPreset("ai-preset")] });
  const session = createDocumentSession(h.ports);
  expect(session.view()).toMatchObject({ presetId: "web", route: "local" });

  session.setPreset("ai-preset");
  expect(session.view()).toMatchObject({ presetId: "ai-preset", route: "ai", phase: "empty" });

  session.setRoute("local");
  expect(session.view().route).toBe("local");
  session.setPreset("ai-preset");
  expect(session.view().route).toBe("local");

  session.setPreset("web");
  expect(session.view().route).toBe("local");
  session.setPreset("ai-preset");
  expect(session.view().route).toBe("ai");
});

test("document session: AI defaults apply on restore unless the user saved local parsing", () => {
  const h = aiHarness();
  const defaulted = createDocumentSession(h.ports);
  expect(defaulted.view().route).toBe("ai");
  defaulted.restorePreferences({
    presetId: "ai-preset",
    route: null,
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
  expect(defaulted.view()).toMatchObject({ route: "ai", presetId: "ai-preset" });

  const explicit = createDocumentSession(h.ports);
  explicit.restorePreferences({
    presetId: "ai-preset",
    route: "local",
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
  expect(explicit.view()).toMatchObject({ route: "local", presetId: "ai-preset" });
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

test("document session: retranslate starts a fresh forced AI job from a restored completed result", async () => {
  await seedAiModel({ image: true });
  const { h, jobs, session } = controlledAiHarness();
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  jobs[0]!.pending.resolve(okResult);
  await run;
  expect(session.view().phase).toBe("ready");

  session.setRoute("local");
  session.setRoute("ai");
  expect(session.view().phase).toBe("ready");

  const again = session.retranslate();
  for (let step = 0; step < 100 && jobs.length < 2; step += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  expect(jobs).toHaveLength(2);
  expect(jobs[0]!.request.forceNew).toBeUndefined();
  expect(jobs[1]!.request.forceNew).toBe(true);
  expect(session.view().phase).toBe("processing");
  expect(session.view().aiTimeline?.steps).toEqual([]);

  const freshBytes = new TextEncoder().encode("月亮");
  jobs[1]!.pending.resolve({ ...okResult, bytes: freshBytes });
  await again;
  expect(session.view()).toMatchObject({
    phase: "ready",
    route: "ai",
    failure: null,
    savedPath: null,
  });
  await session.save();
  expect(h.calls.saves.at(-1)?.bytes).toEqual(Array.from(freshBytes));
});

test("document session: retranslate runs a completed local translation again", async () => {
  const h = localHarness({ presets: [aiPreset()] });
  const session = createDocumentSession(h.ports);
  session.setRoute("local");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("notes.txt"));
  await session.start();
  expect(session.view().phase).toBe("ready");
  expect(h.localCalls.translations).toHaveLength(1);

  await session.retranslate();
  expect(session.view()).toMatchObject({ phase: "ready", route: "local", failure: null });
  expect(h.localCalls.translations).toHaveLength(2);
});

test("document session: restores a completed AI result after switching to local and back", async () => {
  await seedAiModel({ image: true });
  const { h, jobs, session } = controlledAiHarness();
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  emitTimeline(
    jobs[0]!,
    [
      {
        id: "work",
        title: "Translate the text",
        status: "in_progress",
        note: null,
        progress: null,
      },
    ],
    { currentId: "work" },
  );
  jobs[0]!.request.onActivity?.({ id: "activity-1", kind: "tool-call", tool: "doc_extract" });
  jobs[0]!.pending.resolve(okResult);
  await run;
  const completed = session.view();
  expect(completed).toMatchObject({
    phase: "ready",
    route: "ai",
    fileName: "sun.txt",
    resolvedTargetLanguage: "zh",
  });
  expect(completed.aiTimeline?.outcome).toBe("succeeded");

  session.setRoute("local");
  expect(session.view()).toMatchObject({ phase: "selected", route: "local", aiTimeline: null });
  session.setRoute("ai");
  expect(session.view()).toEqual(completed);
  expect(jobs).toHaveLength(1);

  await session.save();
  expect(session.view()).toMatchObject({
    phase: "saved",
    route: "ai",
    savedPath: "C:\\Out\\sun.zh.txt",
  });
  expect(h.calls.saves[0]?.bytes).toEqual(Array.from(new TextEncoder().encode("太阳")));
  const saved = session.view();
  session.setRoute("local");
  session.setRoute("ai");
  expect(session.view()).toEqual(saved);
  expect(jobs).toHaveLength(1);
});

test("document session: restores a completed local result after switching to AI and back", async () => {
  const h = localHarness({ presets: [aiPreset()] });
  const session = createDocumentSession(h.ports);
  session.setRoute("local");
  session.setSource("en");
  session.setTarget("zh");
  session.select(textFile("notes.txt"));
  await session.start();
  const completed = session.view();
  expect(completed).toMatchObject({ phase: "ready", route: "local", fileName: "notes.txt" });
  expect(h.localCalls.translations).toHaveLength(1);

  session.setRoute("ai");
  expect(session.view()).toMatchObject({ phase: "selected", route: "ai", failure: null });
  session.setRoute("local");
  expect(session.view()).toEqual(completed);
  expect(h.localCalls.translations).toHaveLength(1);

  await session.save();
  expect(h.localCalls.saves[0]?.bytes).toEqual(Array.from(LOCAL_TRANSLATED));
});

test("document session: route result snapshots are discarded when its inputs change", async () => {
  await seedAiModel({ image: true });
  const { jobs, session } = controlledAiHarness();
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  jobs[0]!.pending.resolve(okResult);
  await run;
  expect(session.view()).toMatchObject({ phase: "ready", route: "ai" });

  session.setRoute("local");
  session.setTarget("fr");
  session.setRoute("ai");
  expect(session.view()).toMatchObject({
    phase: "selected",
    route: "ai",
    fileName: "sun.txt",
    failure: null,
    savedPath: null,
    aiTimeline: null,
  });
  expect(jobs).toHaveLength(1);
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

test("document session: exposes Timeline host states and adopts accepted plans without synthetic steps", async () => {
  await seedAiModel({ image: true });
  const { jobs, session } = controlledAiHarness();
  const { run } = await startControlledAi(session, jobs, textFile("Budget_2026.xlsx"));
  expect(jobs).toHaveLength(1);
  expect(session.view().aiTimeline).toMatchObject({
    steps: [],
    currentId: null,
    outcome: "running",
    hostState: "reading",
    repair: null,
  });
  expect(session.view().aiActivities).toEqual([]);
  jobs[0]!.request.onActivity?.({
    id: "read-1",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: '{"ok":true}',
  });
  expect(session.view().aiTimeline?.hostState).toBe("planning");
  expect(session.view().aiTimeline?.steps).toEqual([]);
  const steps = [
    timelineStep("terms", "pending", { title: "Align budget terms" }),
    timelineStep("categories", "pending", { title: "Translate categories" }),
    timelineStep("notes", "pending", { title: "Translate department notes" }),
    timelineStep("sheets", "pending", { title: "Adjust sheet names" }),
  ];
  emitTimeline(jobs[0]!, steps);
  expect(session.view().aiTimeline).toMatchObject({
    currentId: null,
    outcome: "running",
    hostState: null,
    repair: null,
  });
  expect(session.view().aiTimeline?.steps).toEqual(steps);
  expect(session.view().phase).toBe("processing");

  session.discard();
  expect(session.view().aiTimeline).toBeNull();
  jobs[0]!.pending.resolve({ ok: false, cancelled: true, code: "model" });
  await run;
  expect(session.view().aiTimeline).toBeNull();
});

test("document session: tracks validation rejection, edit evidence, retries, and recovery", async () => {
  await seedAiModel({ image: true });
  const { jobs, session } = controlledAiHarness();
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  const job = jobs[0]!;
  emitTimeline(job, [timelineStep("work")]);
  emitTimeline(job, [timelineStep("work", "in_progress")], { currentId: "work" });
  expect(session.view().aiTimeline?.repair).toBeNull();

  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  expect(session.view().aiTimeline?.repair).toBeNull();
  emitEvent(job, {
    type: "workspace-write",
    stepId: "work",
    target: "candidate-output",
    correction: false,
  });
  expect(session.view().aiTimeline?.repair).toBeNull();
  emitEvent(job, {
    type: "operation-rejected",
    operation: "validate-output",
    stepId: "work",
    reason: "native",
  });
  expect(session.view().aiTimeline?.repair).toEqual({
    operation: "validate-output",
    stepId: "work",
    status: "issue",
    retries: 0,
    corrected: false,
    manual: false,
  });
  emitEvent(job, {
    type: "workspace-write",
    stepId: "work",
    target: "candidate-output",
    correction: true,
  });
  expect(session.view().aiTimeline?.repair).toMatchObject({
    status: "correcting",
    corrected: true,
    retries: 0,
  });
  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  expect(session.view().aiTimeline?.repair).toMatchObject({ status: "retrying", retries: 1 });
  emitEvent(job, {
    type: "operation-rejected",
    operation: "validate-output",
    stepId: "work",
    reason: "native",
  });
  expect(session.view().aiTimeline?.repair).toMatchObject({
    status: "issue",
    retries: 1,
    corrected: false,
  });
  emitEvent(job, {
    type: "workspace-write",
    stepId: "work",
    target: "candidate-output",
    correction: true,
  });
  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  expect(session.view().aiTimeline?.repair).toMatchObject({ status: "retrying", retries: 2 });
  emitEvent(job, { type: "operation-succeeded", operation: "validate-output", stepId: "work" });
  expect(session.view().aiTimeline?.repair).toMatchObject({
    status: "recovered",
    retries: 2,
    corrected: true,
    manual: false,
  });
  job.pending.resolve(okResult);
  await run;
  expect(session.view().aiTimeline).toMatchObject({
    outcome: "succeeded",
    currentId: null,
    nextAction: "none",
    repair: { status: "recovered", retries: 2, manual: false },
  });
  expect(session.view().aiTimeline?.steps.map((step) => step.status)).toEqual(["completed"]);
  const frozenActivities = JSON.stringify(session.view().aiActivities);
  job.request.onActivity?.({
    id: "late-activity",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: "{}",
  });
  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  expect(JSON.stringify(session.view().aiActivities)).toBe(frozenActivities);
  expect(session.view().aiTimeline?.repair).toMatchObject({ status: "recovered", retries: 2 });
});

test("document session: isolates retry counts by operation and clears layout issues on alternative routes", async () => {
  await seedAiModel({ image: true });
  const { h, jobs, session } = controlledAiHarness();
  h.ports.pdfiumReady = () => true;
  const { run: first } = await startControlledAi(session, jobs, textFile("letter.docx"));
  const office = jobs[0]!;
  emitTimeline(office, [timelineStep("work")]);
  emitTimeline(office, [timelineStep("work", "in_progress")], { currentId: "work" });
  emitEvent(office, { type: "operation-start", operation: "apply-edits", stepId: "work" });
  emitEvent(office, {
    type: "operation-rejected",
    operation: "apply-edits",
    stepId: "work",
    reason: "native",
  });
  expect(repairOf(session.view())).toMatchObject({
    operation: "apply-edits",
    status: "issue",
    retries: 0,
  });
  emitEvent(office, { type: "operation-start", operation: "apply-edits", stepId: "work" });
  expect(repairOf(session.view())).toMatchObject({ status: "retrying", retries: 1 });
  emitEvent(office, { type: "operation-succeeded", operation: "apply-edits", stepId: "work" });
  expect(repairOf(session.view())).toMatchObject({ status: "recovered", retries: 1 });
  emitEvent(office, { type: "operation-start", operation: "apply-edits", stepId: "work" });
  emitEvent(office, { type: "operation-succeeded", operation: "apply-edits", stepId: "work" });
  expect(repairOf(session.view())).toMatchObject({ status: "recovered", retries: 1 });
  office.pending.resolve(okResult);
  await first;

  const { run: second } = await startControlledAi(session, jobs, textFile("report.pdf"), 2);
  const pdf = jobs[1]!;
  emitTimeline(pdf, [timelineStep("work")]);
  emitTimeline(pdf, [timelineStep("work", "in_progress")], { currentId: "work" });
  emitEvent(pdf, { type: "operation-start", operation: "compile", stepId: "work" });
  emitEvent(pdf, {
    type: "operation-rejected",
    operation: "compile",
    stepId: "work",
    reason: "native",
  });
  expect(repairOf(session.view())).toMatchObject({
    operation: "compile",
    status: "issue",
    retries: 0,
  });
  emitEvent(pdf, { type: "operation-start", operation: "overlay", stepId: "work" });
  expect(repairOf(session.view())).toMatchObject({ operation: "compile", retries: 0 });
  emitEvent(pdf, {
    type: "workspace-write",
    stepId: "work",
    target: "typst-source",
    correction: true,
  });
  expect(repairOf(session.view())).toMatchObject({
    operation: "compile",
    status: "correcting",
    retries: 0,
  });
  emitEvent(pdf, { type: "operation-succeeded", operation: "overlay", stepId: "work" });
  expect(repairOf(session.view())).toBeNull();
  emitEvent(pdf, { type: "operation-start", operation: "overlay", stepId: "work" });
  emitEvent(pdf, {
    type: "operation-rejected",
    operation: "overlay",
    stepId: "work",
    reason: "native",
  });
  emitEvent(pdf, { type: "operation-start", operation: "compile", stepId: "work" });
  emitEvent(pdf, {
    type: "operation-rejected",
    operation: "compile",
    stepId: "work",
    reason: "native",
  });
  expect(repairOf(session.view())).toMatchObject({
    operation: "compile",
    status: "issue",
    retries: 0,
  });
  pdf.pending.resolve(okResult);
  await second;

  const { run: third } = await startControlledAi(session, jobs, textFile("letter2.docx"), 3);
  const replacement = jobs[2]!;
  emitTimeline(replacement, [timelineStep("work")]);
  emitTimeline(replacement, [timelineStep("work", "in_progress")], { currentId: "work" });
  emitEvent(replacement, { type: "operation-start", operation: "validate-output", stepId: "work" });
  emitEvent(replacement, {
    type: "operation-rejected",
    operation: "validate-output",
    stepId: "work",
    reason: "native",
  });
  emitEvent(replacement, { type: "operation-start", operation: "apply-edits", stepId: "work" });
  emitEvent(replacement, { type: "operation-succeeded", operation: "apply-edits", stepId: "work" });
  expect(repairOf(session.view())).toMatchObject({
    operation: "validate-output",
    status: "correcting",
    corrected: true,
    retries: 0,
  });
  emitEvent(replacement, {
    type: "operation-start",
    operation: "validate-output",
    stepId: "work",
  });
  expect(repairOf(session.view())).toMatchObject({ status: "retrying", retries: 1 });
  emitEvent(replacement, {
    type: "operation-succeeded",
    operation: "validate-output",
    stepId: "work",
  });
  expect(repairOf(session.view())).toMatchObject({ status: "recovered", retries: 1 });
  replacement.pending.resolve(okResult);
  await third;
});

test("document session: retries a chosen repair step once without confirmUnknown and marks manual recovery", async () => {
  await seedAiModel({ image: true });
  const { jobs, session } = controlledAiHarness({ resume: true });
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  const job = jobs[0]!;
  emitTimeline(job, [timelineStep("work")]);
  emitTimeline(job, [timelineStep("work", "in_progress")], { currentId: "work" });
  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  emitEvent(job, {
    type: "operation-rejected",
    operation: "validate-output",
    stepId: "work",
    reason: "native",
  });
  emitEvent(job, {
    type: "workspace-write",
    stepId: "work",
    target: "candidate-output",
    correction: true,
  });
  job.pending.resolve({ ok: false, cancelled: false, code: "invalid-output" });
  await run;
  expect(session.view()).toMatchObject({
    phase: "failed",
    failure: "translation",
    retry: "ai-step",
    retryMayCharge: false,
    failureDiagnostic: { code: "invalid-output" },
  });
  expect(session.view().aiTimeline?.outcome).toBe("failed");
  expect(repairOf(session.view())).toMatchObject({
    status: "correcting",
    retries: 0,
    corrected: true,
  });

  const retrying = session.checkAgain();
  expect(jobs[0]!.resumeCalls).toHaveLength(1);
  expect(jobs[0]!.resumeCalls[0]).toEqual({ manualRepair: true });
  expect(session.view()).toMatchObject({
    phase: "processing",
    retry: null,
    failure: null,
  });
  expect(session.view().aiTimeline).toMatchObject({
    outcome: "running",
    currentId: "work",
    hostState: null,
    repair: { status: "correcting", retries: 0, manual: false },
  });
  await session.checkAgain();
  expect(jobs[0]!.resumeCalls).toHaveLength(1);
  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  expect(repairOf(session.view())).toMatchObject({ status: "retrying", retries: 1 });
  emitEvent(job, {
    type: "operation-succeeded",
    operation: "validate-output",
    stepId: "work",
  });
  expect(repairOf(session.view())).toMatchObject({
    status: "recovered",
    retries: 1,
    manual: true,
  });
  jobs[0]!.resumePending!.resolve(okResult);
  await retrying;
  expect(session.view()).toMatchObject({ phase: "ready", failure: null });
  expect(session.view().aiTimeline).toMatchObject({
    outcome: "succeeded",
    repair: { status: "recovered", retries: 1, manual: true },
  });
  expect(session.view().aiTimeline?.steps.map((step) => step.status)).toEqual(["completed"]);
});

test("document session: an uncertain resumed request requires explicit confirmation and charge warning", async () => {
  await seedAiModel({ image: true });
  const { jobs, session } = controlledAiHarness({ resume: true });
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  const job = jobs[0]!;
  emitTimeline(job, [timelineStep("work")]);
  emitTimeline(job, [timelineStep("work", "in_progress")], { currentId: "work" });
  emitEvent(job, { type: "operation-start", operation: "compile", stepId: "work" });
  emitEvent(job, {
    type: "operation-rejected",
    operation: "compile",
    stepId: "work",
    reason: "native",
  });
  job.pending.resolve({ ok: false, cancelled: false, code: "empty-response" });
  await run;
  expect(session.view().retry).toBe("ai-step");
  expect(jobs[0]!.resumeAvailable).toBe(true);

  const retrying = session.checkAgain();
  expect(jobs[0]!.resumeCalls[0]).toEqual({ manualRepair: true });
  jobs[0]!.resumePending!.resolve({
    ok: false,
    cancelled: false,
    code: "needs-confirmation",
  });
  await retrying;
  expect(session.view()).toMatchObject({
    phase: "failed",
    failure: "needs-confirmation",
    retry: "confirm",
    retryMayCharge: true,
  });
  expect(session.view().aiTimeline?.outcome).toBe("needs-confirmation");
  expect(repairOf(session.view())).toMatchObject({
    operation: "compile",
    status: "issue",
    retries: 0,
  });

  const confirming = session.checkAgain();
  expect(jobs[0]!.resumeCalls).toHaveLength(2);
  expect(jobs[0]!.resumeCalls[1]).toEqual({ confirmUnknown: true });
  emitEvent(job, { type: "operation-start", operation: "compile", stepId: "work" });
  emitEvent(job, { type: "operation-succeeded", operation: "compile", stepId: "work" });
  jobs[0]!.resumePending!.resolve(okResult);
  await confirming;
  expect(session.view()).toMatchObject({ phase: "ready", failure: null });
  expect(session.view().aiTimeline?.outcome).toBe("succeeded");
});

test("document session: cancelled repair freezes a stopped snapshot and late callbacks cannot replace it", async () => {
  await seedAiModel({ image: true });
  const { jobs, session } = controlledAiHarness();
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  const job = jobs[0]!;
  emitTimeline(job, [timelineStep("work")]);
  emitTimeline(job, [timelineStep("work", "in_progress")], { currentId: "work" });
  job.request.onActivity?.({
    id: "activity-1",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: '{"ok":true}',
  });
  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  emitEvent(job, {
    type: "operation-rejected",
    operation: "validate-output",
    stepId: "work",
    reason: "native",
  });
  session.cancelAi();
  expect(jobs[0]!.cancels).toBe(1);
  expect(session.view()).toMatchObject({
    phase: "selected",
    failure: null,
    retry: null,
    savedPath: null,
    billedCharacters: null,
  });
  expect(session.view().aiTimeline).toMatchObject({
    outcome: "stopped",
    currentId: "work",
    steps: [{ id: "work", status: "in_progress" }],
    repair: { operation: "validate-output", status: "issue", retries: 0 },
  });
  expect(session.view().aiActivities.map((activity) => activity.id)).toEqual(["activity-1"]);
  const frozen = JSON.stringify(session.view().aiTimeline);
  emitTimeline(job, [timelineStep("other", "completed")], { currentId: "other" });
  emitEvent(job, { type: "operation-succeeded", operation: "validate-output", stepId: "work" });
  job.request.onActivity?.({
    id: "late",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: "{}",
  });
  job.pending.resolve(okResult);
  await run;
  expect(session.view().phase).toBe("selected");
  expect(JSON.stringify(session.view().aiTimeline)).toBe(frozen);
  expect(session.view().aiActivities.map((activity) => activity.id)).toEqual(["activity-1"]);
  expect(session.view().savedPath).toBeNull();
});

test("document session: succeeds through ready, saving, and saved while retaining the completed snapshot", async () => {
  await seedAiModel({ image: true });
  const { h, jobs, session } = controlledAiHarness();
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  const job = jobs[0]!;
  emitTimeline(job, [timelineStep("work")]);
  emitTimeline(job, [timelineStep("work", "in_progress")], { currentId: "work" });
  job.request.onActivity?.({
    id: "activity-1",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: '{"ok":true}',
  });
  emitTimeline(job, [timelineStep("work", "completed")], { currentId: null });
  job.pending.resolve(okResult);
  await run;
  expect(session.view()).toMatchObject({ phase: "ready", failure: null });
  expect(session.view().aiTimeline).toMatchObject({
    outcome: "succeeded",
    currentId: null,
    nextAction: "none",
    steps: [{ id: "work", status: "completed" }],
  });
  expect(session.view().aiActivities.map((activity) => activity.id)).toEqual(["activity-1"]);

  const saving = deferred<{ ok: true; path: string }>();
  h.ports.save = () => saving.promise;
  const savePromise = session.save();
  expect(session.view()).toMatchObject({ phase: "saving" });
  expect(session.view().aiTimeline?.outcome).toBe("succeeded");
  saving.resolve({ ok: true, path: "C:\\Out\\sun.zh.txt" });
  await savePromise;
  expect(session.view()).toMatchObject({ phase: "saved", savedPath: "C:\\Out\\sun.zh.txt" });
  expect(session.view().aiTimeline?.outcome).toBe("succeeded");
  expect(session.view().aiTimeline?.steps[0]?.status).toBe("completed");

  h.ports.save = async () => ({ ok: false, reason: "cancelled" });
  const { run: second } = await startControlledAi(session, jobs, textFile("sun.txt"), 2);
  const secondJob = jobs[1]!;
  emitTimeline(secondJob, [timelineStep("work")]);
  emitTimeline(secondJob, [timelineStep("work", "in_progress")], { currentId: "work" });
  secondJob.pending.resolve(okResult);
  await second;
  await session.save();
  expect(session.view()).toMatchObject({ phase: "ready", failure: null });
  expect(session.view().aiTimeline?.outcome).toBe("succeeded");
});

test("document session: bounds activities, counts omitted entries, and distinguishes manual resume attempts", async () => {
  await seedAiModel({ image: true });
  const { jobs, session } = controlledAiHarness({ resume: true });
  const { run } = await startControlledAi(session, jobs, textFile("sun.txt"));
  const job = jobs[0]!;
  emitTimeline(job, [timelineStep("work")]);
  emitTimeline(job, [timelineStep("work", "in_progress")], { currentId: "work" });
  for (let index = 0; index < 60; index += 1) {
    job.request.onActivity?.({
      id: `activity-${index}`,
      kind: "tool-result",
      tool: "doc_extract",
      failed: false,
      detail: JSON.stringify({ ok: true }),
    });
  }
  expect(session.view().aiActivities).toHaveLength(50);
  expect(session.view().aiActivities[0]?.id).toBe("activity-10");
  expect(session.view().aiActivities.at(-1)?.id).toBe("activity-59");
  expect(session.view().aiActivitiesOmitted).toBe(10);
  expect(session.view().aiTimeline?.steps[0]?.status).toBe("in_progress");

  emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
  emitEvent(job, {
    type: "operation-rejected",
    operation: "validate-output",
    stepId: "work",
    reason: "native",
  });
  job.pending.resolve({ ok: false, cancelled: false, code: "invalid-output" });
  await run;
  expect(session.view().aiActivities[0]?.id).toBe("activity-10");
  const retrying = session.checkAgain();
  expect(session.view().aiActivities).toHaveLength(50);
  expect(session.view().aiActivities[0]?.id).toBe("activity-11");
  expect(session.view().aiActivitiesOmitted).toBe(11);
  expect(session.view().aiActivities.at(-1)).toMatchObject({
    kind: "attempt",
    attempt: 2,
  });
  expect(session.view().aiTimeline?.steps[0]?.status).toBe("in_progress");
  jobs[0]!.resumePending!.resolve(okResult);
  await retrying;

  session.discard();
  expect(session.view().aiTimeline).toBeNull();
  expect(session.view().aiActivities).toEqual([]);
  expect(session.view().aiActivitiesOmitted).toBe(0);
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
    aiTimeline: null,
  });
  detection.resolve({ ok: true, language: "en" });
  await start;
  expect(h.calls.jobRequests).toHaveLength(0);
  expect(session.view()).toMatchObject({
    phase: "selected",
    fileName: "notes.txt",
    failure: null,
    aiTimeline: null,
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
  expect(warnings).toContain("AI document translation failed: model");
});

test("document session: restores native issue evidence from checkpoints without counting restoration as a retry", async () => {
  await seedAiModel({ image: true });
  const validate = controlledAiHarness();
  const validateRun = await startControlledAi(validate.session, validate.jobs, textFile("sun.txt"));
  const validateJob = validate.jobs[0]!;
  emitTimeline(validateJob, [timelineStep("work", "in_progress")], {
    currentId: "work",
    operation: {
      status: "rejected",
      operation: "validate-output",
      stepId: "work",
      reason: "native",
      retries: 2,
      outputRef: "out.txt",
    },
  });
  expect(repairOf(validate.session.view())).toEqual({
    operation: "validate-output",
    stepId: "work",
    status: "issue",
    retries: 2,
    corrected: false,
    manual: false,
  });
  emitEvent(validateJob, {
    type: "workspace-write",
    stepId: "work",
    target: "other",
    correction: true,
  });
  expect(repairOf(validate.session.view())).toMatchObject({
    status: "issue",
    retries: 2,
    corrected: false,
  });
  emitEvent(validateJob, {
    type: "workspace-write",
    stepId: "work",
    target: "candidate-output",
    correction: true,
  });
  expect(repairOf(validate.session.view())).toMatchObject({
    status: "correcting",
    retries: 2,
    corrected: true,
  });
  emitEvent(validateJob, {
    type: "operation-start",
    operation: "validate-output",
    stepId: "work",
  });
  expect(repairOf(validate.session.view())).toMatchObject({
    status: "retrying",
    retries: 3,
  });
  emitEvent(validateJob, {
    type: "operation-succeeded",
    operation: "validate-output",
    stepId: "work",
  });
  expect(repairOf(validate.session.view())).toMatchObject({
    status: "recovered",
    retries: 3,
    manual: false,
  });
  validateJob.pending.resolve({ ok: false, cancelled: true, code: "model" });
  await validateRun;

  const storage = controlledAiHarness();
  const storageRun = await startControlledAi(storage.session, storage.jobs, textFile("sun.txt"));
  emitTimeline(storage.jobs[0]!, [timelineStep("work", "in_progress")], {
    currentId: "work",
    operation: {
      status: "rejected",
      operation: "validate-output",
      stepId: "work",
      reason: "storage",
      retries: 1,
    },
  });
  expect(repairOf(storage.session.view())).toBeNull();
  storage.jobs[0]!.pending.resolve({ ok: false, cancelled: true, code: "model" });
  await storageRun;

  const compile = controlledAiHarness();
  const compileRun = await startControlledAi(compile.session, compile.jobs, textFile("sun.txt"));
  const compileJob = compile.jobs[0]!;
  emitTimeline(compileJob, [timelineStep("work", "in_progress")], {
    currentId: "work",
    operation: {
      status: "rejected",
      operation: "compile",
      stepId: "work",
      reason: "native",
      retries: 1,
    },
  });
  expect(repairOf(compile.session.view())).toMatchObject({
    operation: "compile",
    status: "issue",
    retries: 1,
    corrected: false,
  });
  emitEvent(compileJob, {
    type: "workspace-write",
    stepId: "work",
    target: "typst-source",
    correction: true,
  });
  expect(repairOf(compile.session.view())).toMatchObject({
    operation: "compile",
    status: "correcting",
    retries: 1,
  });
  emitEvent(compileJob, {
    type: "operation-start",
    operation: "compile",
    stepId: "work",
  });
  expect(repairOf(compile.session.view())).toMatchObject({
    operation: "compile",
    status: "retrying",
    retries: 2,
  });
  emitEvent(compileJob, {
    type: "operation-succeeded",
    operation: "compile",
    stepId: "work",
  });
  expect(repairOf(compile.session.view())).toMatchObject({
    operation: "compile",
    status: "recovered",
    retries: 2,
    manual: false,
  });
  compileJob.pending.resolve({ ok: false, cancelled: true, code: "model" });
  await compileRun;
});

test("document session: failure logs contain a known code but no provider details or document text", async () => {
  await seedAiModel({ image: true });
  const markers = [
    "REASON-MARKER-7f31",
    "DETAIL-MARKER-91ab",
    "sk-live-CREDENTIAL-46de",
    "DOCUMENT-EXCERPT-18bc",
    "RESUME-REASON-MARKER-aa72",
  ];
  const logs = captureLogs();
  try {
    const ordinary = aiHarness({
      jobResult: {
        ok: false,
        cancelled: false,
        code: "model",
        reason: "provider reason REASON-MARKER-7f31",
        detail: "provider body DETAIL-MARKER-91ab sk-live-CREDENTIAL-46de DOCUMENT-EXCERPT-18bc",
      },
    });
    delete ordinary.ports.log;
    const ordinarySession = createDocumentSession(ordinary.ports);
    ordinarySession.setPreset("ai-preset");
    ordinarySession.setRoute("ai");
    ordinarySession.setSource("en");
    ordinarySession.setTarget("zh");
    ordinarySession.select(textFile("sun.txt"));
    await ordinarySession.start();
    expect(ordinarySession.view().failureDiagnostic).toEqual({
      code: "model",
      reason: "provider reason REASON-MARKER-7f31",
      detail: "provider body DETAIL-MARKER-91ab sk-live-CREDENTIAL-46de DOCUMENT-EXCERPT-18bc",
    });

    const { h: invalidHarness, jobs: invalidJobs, session: invalidSession } = controlledAiHarness();
    delete invalidHarness.ports.log;
    const invalidRun = await startControlledAi(invalidSession, invalidJobs, textFile("sun.txt"));
    invalidJobs[0]!.pending.resolve({
      ok: false,
      cancelled: false,
      code: "invalid-output",
      reason: "invalid reason REASON-MARKER-7f31",
      detail: "invalid body DETAIL-MARKER-91ab DOCUMENT-EXCERPT-18bc",
    });
    await invalidRun;
    expect(invalidSession.view().failureDiagnostic).toMatchObject({
      code: "invalid-output",
      reason: "invalid reason REASON-MARKER-7f31",
    });

    const { h, jobs, session } = controlledAiHarness({ resume: true });
    delete h.ports.log;
    const run = await startControlledAi(session, jobs, textFile("sun.txt"));
    const job = jobs[0]!;
    emitTimeline(job, [timelineStep("work")]);
    emitTimeline(job, [timelineStep("work", "in_progress")], { currentId: "work" });
    emitEvent(job, { type: "operation-start", operation: "validate-output", stepId: "work" });
    emitEvent(job, {
      type: "operation-rejected",
      operation: "validate-output",
      stepId: "work",
      reason: "native",
    });
    job.pending.resolve({
      ok: false,
      cancelled: false,
      code: "invalid-output",
      reason: "initial reason REASON-MARKER-7f31",
      detail: "initial body DETAIL-MARKER-91ab",
    });
    await run;
    expect(session.view().retry).toBe("ai-step");
    const retry = session.checkAgain();
    jobs[0]!.resumePending!.resolve({
      ok: false,
      cancelled: false,
      code: "model",
      reason: "resume reason RESUME-REASON-MARKER-aa72",
      detail: "resume body DETAIL-MARKER-91ab sk-live-CREDENTIAL-46de DOCUMENT-EXCERPT-18bc",
      failureCategory: "authentication",
      httpStatus: 401,
      failureTechnical: {
        stage: "await-model",
        reason: "exception",
        errorName: "TypeError",
        message: "Cannot read properties of undefined (reading 'slot')",
        stack: "at advance (src/features/document-translation/agent/ai-job.ts:999:5)",
        lastActivity: "doc_inspect:completed",
        causes: [
          {
            errorName: "Error",
            message: "database is locked",
            stack: "at commit (src/modules/agent/sqlite.ts:190:7)",
          },
        ],
      },
    });
    await retry;
    expect(session.view().failureDiagnostic).toMatchObject({
      code: "model",
      reason: "resume reason RESUME-REASON-MARKER-aa72",
      failureCategory: "authentication",
      httpStatus: 401,
      technical: {
        stage: "await-model",
        reason: "exception",
        errorName: "TypeError",
        message: "Cannot read properties of undefined (reading 'slot')",
        stack: "at advance (src/features/document-translation/agent/ai-job.ts:999:5)",
        lastActivity: "doc_inspect:completed",
        causes: [
          {
            errorName: "Error",
            message: "database is locked",
            stack: "at commit (src/modules/agent/sqlite.ts:190:7)",
          },
        ],
      },
    });

    expect(logs.text).toContain("AI document translation failed: model");
    expect(logs.text).toContain(
      "AI document translation diagnostic: stage=await-model · reason=exception · error=TypeError · message=Cannot read properties of undefined (reading 'slot') · lastActivity=doc_inspect:completed · frames=at advance (src/features/document-translation/agent/ai-job.ts:999:5)",
    );
    expect(logs.text).toContain(
      "AI document translation failed: model · authentication (HTTP 401)",
    );
    expect(logs.text).toContain("AI document translation failed: invalid-output");
    expect(logs.text).toContain(
      "cause1=Error: database is locked · cause1Frames=at commit (src/modules/agent/sqlite.ts:190:7)",
    );
    for (const marker of markers) expect(logs.text).not.toContain(marker);
    expect(logs.text).not.toContain("sk-live-");
    expect(logs.text).not.toContain("provider body");
    expect(logs.text).not.toContain("resume body");
  } finally {
    logs.restore();
  }
});
