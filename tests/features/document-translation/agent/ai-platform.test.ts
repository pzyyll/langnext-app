import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { join } from "path";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import type { Api } from "@earendil-works/pi-ai";
import { makeChannel, makeModel } from "../../models/__tests__/fixtures";
import {
  credentialStorageKey,
  loadModelsState,
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../../src/features/models/store";
import { PRESETS_STORAGE_KEY, presetsStore } from "../../../../src/features/presets/store";
import type { TranslationPreset } from "../../../../src/features/presets/types";
import {
  createPlatformDocumentSession,
  documentAgentDatabasePath,
  type PlatformDocumentSessionOptions,
} from "../../../../src/features/document-translation/platform";
import type {
  DocumentSessionFile,
  DocumentSessionSavedInfo,
} from "../../../../src/features/document-translation/session";
import {
  answerRound,
  scriptedPlannedFetch,
  scriptedFetch,
  scriptedFetchSteps,
  timelineActivateRound,
  timelineCreateRound,
  toolContentsFor,
  toolRound,
} from "./__tests__/ai-job-harness";

initializeAiModules();

const MODEL_BASE_URL = "https://ai-platform-model.example.test/v1";
const PRESET: TranslationPreset = {
  id: "ai-platform-preset",
  name: "AI platform",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  engine: {
    kind: "ai",
    modelIds: ["ai-platform-model"],
    templates: [{ id: "t", name: "Default", systemTemplate: "S", userTemplate: "U" }],
    defaultTemplateId: "t",
  },
};

async function seedPlatform(api: Api = "openai-completions") {
  await Storage.clear();
  const channel = makeChannel({
    id: "ai-platform-channel",
    presetId: "openai",
    defaultApi: api,
    baseUrl: MODEL_BASE_URL,
  });
  const model = makeModel({
    id: "ai-platform-model",
    providerId: channel.id,
    modelKey: "platform-vision-model",
    enabled: true,
    capabilities: { text: true, image: true, pdf: false, video: false },
  });
  await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify([channel]));
  await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([model]));
  await Storage.setItem(credentialStorageKey(channel.id), "sk-platform-private");
  await Storage.setItem(PRESETS_STORAGE_KEY, JSON.stringify({ version: 1, items: [PRESET] }));
  await Promise.all([loadModelsState(), presetsStore.load()]);
}

async function tempDirectory(): Promise<string> {
  return join(process.dataDir ?? "target/agent-test-data", "ai-platform", crypto.randomUUID());
}

function platformSession(
  directory: string,
  fetchImpl: PlatformDocumentSessionOptions["fetchImpl"],
  extra: PlatformDocumentSessionOptions = {},
  onChange?: () => void,
) {
  return createPlatformDocumentSession(onChange, {
    dataDirectory: directory,
    fetchImpl,
    onSaved: () => {},
    ...extra,
  });
}

function configure(session: ReturnType<typeof platformSession>["session"]) {
  session.restorePreferences({
    presetId: PRESET.id,
    route: "ai",
    sourceLanguage: "en",
    targetLanguage: "zh",
  });
}

function textFile(name: string, text: string): DocumentSessionFile {
  return {
    name,
    bytes: new TextEncoder().encode(text),
    mediaType: "text/plain",
    sourcePath: `C:\\Docs\\${name}`,
  };
}

test("ai platform: resumes a committed section after reopening the production session", async () => {
  const directory = await tempDirectory();
  await seedPlatform();
  const source = "First section.\nSecond section.\n";
  const firstBoundary = scriptedFetchSteps([
    timelineCreateRound([{ id: "work", title: "Translate and validate sections" }]),
    timelineActivateRound("work"),
    toolRound([{ id: "w1", name: "workspace_file", args: { path: "out.txt", content: "第一段" } }]),
    toolRound([
      {
        id: "g1",
        name: "workspace_file",
        args: { path: "glossary.json", content: '{"First":"第一段"}' },
      },
    ]),
    toolRound([
      {
        id: "p1",
        name: "timeline",
        args: {
          action: "update",
          uiLocale: "en",
          stepId: "work",
          note: "First section translated",
          progress: { unit: "section", completed: 1, total: 2 },
        },
      },
    ]),
    answerRound("unused"),
  ]);
  let firstSession: ReturnType<typeof platformSession>["session"] | null = null;
  let cancelled = false;
  const first = platformSession(directory, firstBoundary.fetchImpl, {}, () => {
    const session = firstSession;
    if (!session || cancelled) return;
    if (session.view().aiTimeline?.steps[0]?.progress?.completed !== 1) return;
    cancelled = true;
    session.cancelAi();
  });
  firstSession = first.session;
  configure(first.session);
  first.session.select(textFile("sections.txt", source));
  await first.session.start();
  expect(cancelled).toBe(true);
  expect(first.session.view()).toMatchObject({ phase: "selected", route: "ai" });

  const resumedBoundary = scriptedFetch([
    toolRound([{ id: "r1", name: "workspace_file", args: { path: "out.txt" } }]),
    toolRound([
      {
        id: "w2",
        name: "workspace_file",
        args: { path: "out.txt", content: "第一段\n第二段\n" },
      },
    ]),
    toolRound([
      {
        id: "f1",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const reopened = platformSession(directory, resumedBoundary.fetchImpl);
  configure(reopened.session);
  reopened.session.select(textFile("sections.txt", source));
  await reopened.session.start();
  expect(reopened.session.view()).toMatchObject({
    phase: "ready",
    route: "ai",
    fileName: "sections.txt",
    failure: null,
  });
  expect(resumedBoundary.requests[0]?.body).toContain("glossary.json");
  expect(resumedBoundary.requests[1]?.body).toContain("第一段");
  expect(documentAgentDatabasePath(directory)).toBe(
    join(directory, "document-translation", "agent.sqlite3"),
  );
});
test("ai platform: reopens completed bytes without sending and saves only on request", async () => {
  const directory = await tempDirectory();
  await seedPlatform();
  const source = "Sun\nMoon\n";
  const firstBoundary = scriptedPlannedFetch([
    toolRound([
      { id: "w1", name: "workspace_file", args: { path: "out.txt", content: "太阳\n月亮\n" } },
    ]),
    toolRound([
      {
        id: "f1",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const first = platformSession(directory, firstBoundary.fetchImpl);
  configure(first.session);
  first.session.select(textFile("sun.txt", source));
  await first.session.start();
  expect(first.session.view().phase).toBe("ready");

  const saved: Array<{ name: string; bytes: Uint8Array }> = [];
  const history: DocumentSessionSavedInfo[] = [];
  const unexpected = scriptedFetch([answerRound("should not be sent")]);
  const reopened = platformSession(directory, unexpected.fetchImpl, {
    save: async (input) => {
      saved.push({ name: input.name, bytes: new Uint8Array(input.bytes) });
      return { ok: true, path: "C:\\Out\\sun.zh.txt" };
    },
    onSaved: (entry) => {
      history.push(entry);
    },
  });
  configure(reopened.session);
  reopened.session.select(textFile("sun.txt", source));
  expect(saved).toHaveLength(0);
  await reopened.session.start();
  expect(unexpected.requests).toHaveLength(0);
  expect(saved).toHaveLength(0);
  expect(history).toHaveLength(0);
  expect(reopened.session.view()).toMatchObject({
    phase: "ready",
    route: "ai",
    fileName: "sun.txt",
    savedPath: null,
    failure: null,
  });
  await reopened.session.save();
  expect(saved).toHaveLength(1);
  expect(saved[0]!.name).toBe("sun.txt");
  expect(new TextDecoder().decode(saved[0]!.bytes)).toBe("太阳\n月亮\n");
  expect(history).toHaveLength(1);
  expect(reopened.session.view()).toMatchObject({
    phase: "saved",
    savedPath: "C:\\Out\\sun.zh.txt",
  });
});

test("ai platform: clearing translation history invalidates completed AI cache before a new Start", async () => {
  const directory = await tempDirectory();
  await seedPlatform();
  const source = "Sun\nMoon\n";
  const firstBoundary = scriptedPlannedFetch([
    toolRound([
      { id: "w1", name: "workspace_file", args: { path: "out.txt", content: "太阳\n月亮\n" } },
    ]),
    toolRound([
      {
        id: "f1",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const first = platformSession(directory, firstBoundary.fetchImpl);
  configure(first.session);
  first.session.select(textFile("sun.txt", source));
  await first.session.start();
  expect(first.session.view().phase).toBe("ready");

  const secondBoundary = scriptedPlannedFetch([
    toolRound([
      { id: "w2", name: "workspace_file", args: { path: "out.txt", content: "月亮\n太阳\n" } },
    ]),
    toolRound([
      {
        id: "f2",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const saved: Uint8Array[] = [];
  const second = platformSession(directory, secondBoundary.fetchImpl, {
    save: async (input) => {
      saved.push(input.bytes);
      return { ok: true, path: "C:\\Out\\sun.zh.txt" };
    },
    onSaved: () => {},
  });
  configure(second.session);
  second.session.select(textFile("sun.txt", source));
  await second.session.clearAiCache();
  await second.session.start();
  expect(secondBoundary.requests.length).toBeGreaterThan(0);
  expect(second.session.view().phase).toBe("ready");
  await second.session.save();
  expect(saved).toHaveLength(1);
  expect(new TextDecoder().decode(saved[0])).toBe("月亮\n太阳\n");
});

test("ai platform: isolates a changed target from the prior conversation and workspace", async () => {
  const directory = await tempDirectory();
  await seedPlatform();
  const source = "Sun\nMoon\n";
  const firstBoundary = scriptedPlannedFetch([
    toolRound([
      {
        id: "g1",
        name: "workspace_file",
        args: { path: "glossary.json", content: '{"Sun":"太阳"}' },
      },
    ]),
    toolRound([{ id: "w1", name: "workspace_file", args: { path: "out.txt", content: "太阳" } }]),
    toolRound([
      {
        id: "f1",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const first = platformSession(directory, firstBoundary.fetchImpl);
  configure(first.session);
  first.session.select(textFile("sun.txt", source));
  await first.session.start();
  expect(first.session.view().phase).toBe("ready");

  const separatedBoundary = scriptedPlannedFetch([
    toolRound([{ id: "l1", name: "workspace_list", args: {} }]),
    toolRound([{ id: "w2", name: "workspace_file", args: { path: "out.txt", content: "太陽" } }]),
    toolRound([
      {
        id: "f2",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const saved: Uint8Array[] = [];
  const changed = platformSession(directory, separatedBoundary.fetchImpl, {
    save: async (input) => {
      saved.push(new Uint8Array(input.bytes));
      return { ok: true, path: "C:\\Out\\sun.ja.txt" };
    },
  });
  configure(changed.session);
  changed.session.setTarget("ja");
  changed.session.select(textFile("sun.txt", source));
  expect(changed.session.view()).toMatchObject({ targetLanguage: "ja", route: "ai" });
  await changed.session.start();
  expect(changed.session.view()).toMatchObject({ phase: "ready", failure: null });
  expect(separatedBoundary.requests[0]?.body).not.toContain("glossary.json");
  expect(separatedBoundary.requests[0]?.body).not.toContain("太阳");
  const listed = JSON.parse(toolContentsFor(separatedBoundary.requests[3]).at(-1) ?? "{}") as {
    files?: unknown[];
  };
  expect(listed.files).toEqual([]);
  await changed.session.save();
  expect(new TextDecoder().decode(saved[0])).toBe("太陽");

  await Storage.setItem(credentialStorageKey("ai-platform-channel"), "sk-replaced-private");
  await loadModelsState();
  const credentialBoundary = scriptedFetch([answerRound("must not be sent")]);
  const sameTask = platformSession(directory, credentialBoundary.fetchImpl);
  configure(sameTask.session);
  sameTask.session.select(textFile("sun.txt", source));
  await sameTask.session.start();
  expect(credentialBoundary.requests).toHaveLength(0);
  expect(sameTask.session.view()).toMatchObject({ phase: "ready", failure: null });
});
