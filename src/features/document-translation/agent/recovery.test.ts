import type { Api, Model } from "@earendil-works/pi-ai";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import { createProvider } from "@earendil-works/pi-ai/models";
import type { HttpRequestInit, HttpResponseLike } from "../../../services/http";
import { expect, open, test } from "nsh/test";
import fs from "fs/promises";
import { initializeAiModules } from "../../../app/ai-setup";
import { registerBuiltinIntegrations } from "../../../app/integrations-setup";
import {
  createIntegrationRegistry,
  getIntegrationRegistry,
  setIntegrationRegistry,
} from "../../../framework/integrations";
import cubeIcon from "../../../../assets/icons/cube-outline.svg";
import type { LanguageId } from "../../../framework/languages";
import { makeChannel, makeModel, makeSeedStorage } from "../../models/__tests__/fixtures";
import { openAgentStorage } from "../../../modules/agent/sqlite";
import { PRESETS_STORAGE_KEY } from "../../presets/store";
import type { AiPresetEngine, TranslationPreset } from "../../presets/types";
import {
  documentTaskId,
  modelFingerprint,
  presetFingerprint,
  resumeDocumentAgent,
  sourceFingerprint,
  SqliteTranslationJournal,
  startDocumentAgent,
} from "./recovery";
import { runDocumentAgent } from "./run";

initializeAiModules();

const MODEL_BASE_URL = "https://recovery-model.example.test/v1";
const MODEL_URL = `${MODEL_BASE_URL}/chat/completions`;
const PRESET_URL = "https://recovery-preset.example.test/translate";
const FIRST_PARAGRAPH = "The first recovery paragraph.";
const SECOND_PARAGRAPH = "The second recovery paragraph.";
const TXT = `${FIRST_PARAGRAPH}\n\n${SECOND_PARAGRAPH}\n`;
const FIRST_TRANSLATION = "第一段译文。";
const SECOND_TRANSLATION = "第二段译文。";
const BYTES = new TextEncoder().encode(TXT);

const preset: TranslationPreset = {
  id: "preset-recovery",
  name: "Recovery preset",
  enabled: true,
  createdAt: "2026-12-12T00:00:00.000Z",
  updatedAt: "2026-12-12T00:00:00.000Z",
  engine: { kind: "deeplx", endpointUrl: PRESET_URL, credentialRef: null },
};

const model = {
  providerTypeId: "openai",
  api: "openai-completions",
  baseUrl: MODEL_BASE_URL,
  credential: "sk-recovery-private",
  modelId: "agent-model",
} as const;

interface CapturedRequest {
  url: string;
  body: string | undefined;
  headers: Record<string, string>;
}

function sse(payloads: readonly string[]): HttpResponseLike {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    text: async () => payloads.join("\n"),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const payload of payloads) controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        controller.close();
      },
    }),
  };
}

function jsonResponse(value: unknown): HttpResponseLike {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => value,
    text: async () => JSON.stringify(value),
  };
}

function toolPayloads(segmentId: string): string[] {
  return [
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: `call-${segmentId}`,
                type: "function",
                function: { name: "translate_segment", arguments: JSON.stringify({ segmentId }) },
              },
            ],
          },
        },
      ],
    }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    "[DONE]",
  ];
}

function toolRound(segmentId: string): HttpResponseLike {
  return sse(toolPayloads(segmentId));
}

function answerPayloads(text = "done"): string[] {
  return [
    JSON.stringify({ choices: [{ delta: { content: text } }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ];
}

function answerRound(): HttpResponseLike {
  return sse(answerPayloads());
}

function installBoundary(
  modelResponses: readonly HttpResponseLike[],
  presetText: string,
  onModelRequest?: () => void,
): {
  modelRequests: CapturedRequest[];
  presetRequests: CapturedRequest[];
  restore: () => void;
} {
  const modelRequests: CapturedRequest[] = [];
  const presetRequests: CapturedRequest[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: HttpRequestInit) => {
    const captured: CapturedRequest = {
      url,
      body: typeof init.body === "string" ? init.body : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    if (url === MODEL_URL) {
      modelRequests.push(captured);
      onModelRequest?.();
      return modelResponses[Math.min(modelRequests.length - 1, modelResponses.length - 1)]!;
    }
    if (url === PRESET_URL) {
      presetRequests.push(captured);
      return jsonResponse({ code: 200, data: presetText });
    }
    throw new Error(`unexpected request ${url}`);
  }) as unknown as typeof fetch;
  return {
    modelRequests,
    presetRequests,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

async function tempDatabasePath(): Promise<string> {
  const directory = `${process.dataDir ?? "target/agent-test-data"}/agent-recovery`;
  return `${directory}/recovery-${crypto.randomUUID()}.sqlite3`;
}

async function removeDatabase(path: string): Promise<void> {
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${path}${suffix}`;
      if (await fs.exists(file)) await fs.unlink(file);
    }
  } catch {
    // Keep the files under target/ when the workspace denies deletes.
  }
}

function input(databasePath: string, authorizedSegmentIds: readonly string[]) {
  return {
    databasePath,
    name: "recovery.txt",
    bytes: BYTES,
    preset,
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    authorizedSegmentIds,
    model,
  };
}

test("recovery fingerprints ignore credentials and cover the configuration", () => {
  expect(modelFingerprint({ ...model, credential: "one" })).toBe(
    modelFingerprint({ ...model, credential: "two" }),
  );
  expect(modelFingerprint({ ...model, modelId: "other" })).not.toBe(modelFingerprint(model));
  expect(presetFingerprint(preset)).toBe(presetFingerprint({ ...preset, name: "Renamed" }));
  const aiPreset: TranslationPreset = {
    ...preset,
    engine: {
      kind: "ai",
      modelIds: ["m1", "m2"],
      thinkingLevelsByModelId: { m1: "high", m2: "low" },
      templates: [{ id: "t", name: "T", systemTemplate: "S", userTemplate: "U" }],
      defaultTemplateId: "t",
    },
  };
  const aiEngine = aiPreset.engine as AiPresetEngine;
  expect(presetFingerprint(aiPreset)).not.toBe(
    presetFingerprint({
      ...aiPreset,
      engine: { ...aiEngine, thinkingLevelsByModelId: { m1: "high", m2: "max" } },
    }),
  );
  expect(presetFingerprint(aiPreset)).toBe(
    presetFingerprint({
      ...aiPreset,
      engine: { ...aiEngine, thinkingLevelsByModelId: { m2: "low", m1: "high" } },
    }),
  );
  expect(sourceFingerprint(BYTES)).not.toBe(sourceFingerprint(new TextEncoder().encode("other")));
});

test("recovery: a reopened task reuses the committed segment and translates the rest in order", async () => {
  const path = await tempDatabasePath();
  try {
    const first = installBoundary([toolRound("s1"), answerRound()], FIRST_TRANSLATION);
    try {
      const started = await startDocumentAgent(input(path, ["s1"]));
      expect(started).toEqual({ ok: true, translations: [{ id: "s1", text: FIRST_TRANSLATION }] });
      expect(first.presetRequests).toHaveLength(1);
    } finally {
      first.restore();
    }

    const second = installBoundary([toolRound("s2"), answerRound()], SECOND_TRANSLATION);
    try {
      const resumed = await resumeDocumentAgent(input(path, ["s1", "s2"]));
      expect(resumed).toEqual({
        ok: true,
        translations: [
          { id: "s1", text: FIRST_TRANSLATION },
          { id: "s2", text: SECOND_TRANSLATION },
        ],
      });
      expect(second.presetRequests).toHaveLength(1);
      expect(second.presetRequests[0]!.body).toContain(SECOND_PARAGRAPH);
      expect(second.presetRequests[0]!.body).not.toContain(FIRST_PARAGRAPH);
      expect(second.modelRequests).toHaveLength(2);
    } finally {
      second.restore();
    }
  } finally {
    await removeDatabase(path);
  }
});

test("recovery: a sent request without a committed result needs confirmation and never resends itself", async () => {
  const path = await tempDatabasePath();
  try {
    const first = installBoundary([toolRound("s1"), answerRound()], FIRST_TRANSLATION);
    try {
      expect((await startDocumentAgent(input(path, ["s1"]))).ok).toBe(true);
    } finally {
      first.restore();
    }

    // Simulate a process that died after recording the send and before committing its result.
    const opened = await openAgentStorage(path);
    const taskId = documentTaskId(sourceFingerprint(BYTES));
    const journal = new SqliteTranslationJournal(opened.database, taskId);
    expect(await journal.begin("s2")).toBe("ready");
    await opened.close();

    const blocked = installBoundary([toolRound("s2"), answerRound()], SECOND_TRANSLATION);
    try {
      const resumed = await resumeDocumentAgent(input(path, ["s1", "s2"]));
      expect(resumed).toEqual({
        ok: false,
        cancelled: false,
        code: "needs-confirmation",
        unknownSegmentIds: ["s2"],
      });
      expect(blocked.modelRequests).toHaveLength(0);
      expect(blocked.presetRequests).toHaveLength(0);
    } finally {
      blocked.restore();
    }

    const confirmed = installBoundary([toolRound("s2"), answerRound()], SECOND_TRANSLATION);
    try {
      const resumed = await resumeDocumentAgent({
        ...input(path, ["s1", "s2"]),
        confirmUnknown: true,
      });
      expect(resumed).toEqual({
        ok: true,
        translations: [
          { id: "s1", text: FIRST_TRANSLATION },
          { id: "s2", text: SECOND_TRANSLATION },
        ],
      });
      expect(confirmed.presetRequests).toHaveLength(1);
    } finally {
      confirmed.restore();
    }
  } finally {
    await removeDatabase(path);
  }
});

test("recovery: a changed source or configuration stops before scheduling", async () => {
  const path = await tempDatabasePath();
  try {
    const first = installBoundary([toolRound("s1"), answerRound()], FIRST_TRANSLATION);
    try {
      expect((await startDocumentAgent(input(path, ["s1"]))).ok).toBe(true);
    } finally {
      first.restore();
    }

    const changedSource = installBoundary([toolRound("s1"), answerRound()], FIRST_TRANSLATION);
    try {
      const result = await resumeDocumentAgent({
        ...input(path, ["s1"]),
        bytes: new TextEncoder().encode("A different document entirely."),
      });
      expect(result).toEqual({ ok: false, cancelled: false, code: "unknown-task" });
      expect(changedSource.modelRequests).toHaveLength(0);
      expect(changedSource.presetRequests).toHaveLength(0);
    } finally {
      changedSource.restore();
    }

    const changedPreset = installBoundary([toolRound("s1"), answerRound()], FIRST_TRANSLATION);
    try {
      const result = await resumeDocumentAgent({
        ...input(path, ["s1"]),
        preset: {
          ...preset,
          engine: { kind: "deeplx", endpointUrl: `${PRESET_URL}?changed`, credentialRef: null },
        },
      });
      expect(result).toEqual({ ok: false, cancelled: false, code: "configuration" });
      expect(changedPreset.modelRequests).toHaveLength(0);
      expect(changedPreset.presetRequests).toHaveLength(0);
    } finally {
      changedPreset.restore();
    }
  } finally {
    await removeDatabase(path);
  }
});

test("recovery: a cancelled run sends nothing and a later resume completes the task", async () => {
  const path = await tempDatabasePath();
  try {
    const first = installBoundary([toolRound("s1"), answerRound()], FIRST_TRANSLATION);
    try {
      expect((await startDocumentAgent(input(path, ["s1"]))).ok).toBe(true);
      expect(first.presetRequests).toHaveLength(1);
    } finally {
      first.restore();
    }

    const controller = new AbortController();
    controller.abort();
    const cancelled = installBoundary([toolRound("s2"), answerRound()], SECOND_TRANSLATION);
    try {
      const result = await startDocumentAgent({
        ...input(path, ["s1", "s2"]),
        signal: controller.signal,
      });
      expect(result).toEqual({ ok: false, cancelled: true, code: "model" });
      expect(cancelled.modelRequests).toHaveLength(0);
      expect(cancelled.presetRequests).toHaveLength(0);
    } finally {
      cancelled.restore();
    }

    const resumedBoundary = installBoundary([toolRound("s2"), answerRound()], SECOND_TRANSLATION);
    try {
      const resumed = await resumeDocumentAgent(input(path, ["s1", "s2"]));
      expect(resumed).toEqual({
        ok: true,
        translations: [
          { id: "s1", text: FIRST_TRANSLATION },
          { id: "s2", text: SECOND_TRANSLATION },
        ],
      });
      expect(resumedBoundary.presetRequests).toHaveLength(1);
    } finally {
      resumedBoundary.restore();
    }
  } finally {
    await removeDatabase(path);
  }
});

test("recovery: memory state without a durable task is not adopted", async () => {
  const path = await tempDatabasePath();
  try {
    const boundary = installBoundary([toolRound("s1"), answerRound()], FIRST_TRANSLATION);
    try {
      const memory = await runDocumentAgent({
        name: "memory.txt",
        bytes: BYTES,
        preset,
        sourceLanguage: "en" as LanguageId,
        targetLanguage: "zh" as LanguageId,
        authorizedSegmentIds: ["s1"],
        model,
      });
      expect(memory.ok).toBe(true);
      expect(boundary.presetRequests).toHaveLength(1);

      const resumed = await resumeDocumentAgent(input(path, ["s1"]));
      expect(resumed).toEqual({ ok: false, cancelled: false, code: "unknown-task" });
      expect(boundary.presetRequests).toHaveLength(1);
    } finally {
      boundary.restore();
    }
  } finally {
    await removeDatabase(path);
  }
});

const TRUNCATION_DATABASE_KEY = "tests.document-translation.truncationDatabase";
const TRUNCATION_AGENT_BASE_URL = "https://truncation-agent.example.test/v1";
const TRUNCATION_AGENT_URL = `${TRUNCATION_AGENT_BASE_URL}/chat/completions`;
const TRUNCATION_PRESET_BASE_URL = "https://truncation-preset.example.test/v1";
const TRUNCATION_PRESET_URL = `${TRUNCATION_PRESET_BASE_URL}/chat/completions`;
const TRUNCATION_FIRST = "The first truncation paragraph.";
const TRUNCATION_SECOND = "The second truncation paragraph.";
const TRUNCATION_BYTES = new TextEncoder().encode(`${TRUNCATION_FIRST}\n\n${TRUNCATION_SECOND}\n`);
const TRUNCATION_COMPLETE = "第一段完整译文。";
const TRUNCATION_PARTIAL = "第一段未完成的译文";

function stubSse(payloads: readonly string[]) {
  return {
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: payloads.map((payload) => `data: ${payload}\n\n`).join(""),
  };
}

function translationPayloads(text: string, finishReason: "length" | "stop"): string[] {
  return [
    JSON.stringify({
      id: "truncation",
      object: "chat.completion.chunk",
      created: 1,
      model: "translation-model",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    }),
    JSON.stringify({
      id: "truncation",
      object: "chat.completion.chunk",
      created: 1,
      model: "translation-model",
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    }),
    "[DONE]",
  ];
}

function agentReply(request: { body?: string | null }) {
  const body = JSON.parse(request.body ?? "{}") as { messages?: Array<{ role?: string }> };
  const last = body.messages?.[body.messages.length - 1];
  return last?.role === "tool" ? stubSse(answerPayloads()) : stubSse(toolPayloads("s1"));
}

test("recovery: a truncated preset reply is not committed and resuming translates it again", async () => {
  const databasePath = `${process.dataDir ?? "target/agent-test-data"}/agent-truncation/truncation-${crypto.randomUUID()}.sqlite3`;
  let presetCalls = 0;
  try {
    const agentChannel = makeChannel({
      id: "channel-truncation-agent",
      displayName: "Truncation agent",
      defaultApi: "openai-completions",
      baseUrl: TRUNCATION_AGENT_BASE_URL,
    });
    const translationChannel = makeChannel({
      id: "channel-truncation-translation",
      displayName: "Truncation translation",
      defaultApi: "openai-completions",
      baseUrl: TRUNCATION_PRESET_BASE_URL,
    });
    const agent = makeModel({
      id: "model-truncation-agent",
      providerId: agentChannel.id,
      modelKey: "agent-model",
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 128_000,
      maxTokens: 8_192,
      reasoning: true,
      thinkingLevels: ["low", "high"],
      thinkingLevelMap: { low: "low", high: "high" },
      enabled: true,
    });
    const translation = makeModel({
      id: "model-truncation-translation",
      providerId: translationChannel.id,
      modelKey: "translation-model",
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 128_000,
      maxTokens: 8_192,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: true,
      customThinkingLevelMap: { medium: "high" },
      enabled: true,
    });
    const truncationPreset: TranslationPreset = {
      id: "preset-truncation",
      name: "Truncation preset",
      enabled: true,
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
      engine: {
        kind: "ai",
        modelIds: [translation.id],
        thinkingLevelsByModelId: { [translation.id]: "medium" },
        templates: [
          {
            id: "truncation-template",
            name: "Truncation",
            systemTemplate: "Translate from {{source_language}} to {{target_language}}.",
            userTemplate: "{{text}}",
          },
        ],
        defaultTemplateId: "truncation-template",
      },
    };
    const seed = makeSeedStorage({
      channels: [agentChannel, translationChannel],
      models: [agent, translation],
      credentials: {
        [agentChannel.id]: "sk-truncation-agent",
        [translationChannel.id]: "sk-truncation-translation",
      },
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [truncationPreset] }),
        [TRUNCATION_DATABASE_KEY]: databasePath,
      },
    });

    const app = await open("./__tests__/truncation-app.tsx", {
      platform: "windows",
      storage: seed,
      network: {
        [`POST ${TRUNCATION_AGENT_URL}`]: agentReply,
        [`POST ${TRUNCATION_PRESET_URL}`]: () => {
          presetCalls += 1;
          return stubSse(
            presetCalls === 1
              ? translationPayloads(TRUNCATION_PARTIAL, "length")
              : translationPayloads(TRUNCATION_COMPLETE, "stop"),
          );
        },
      },
    });
    await app.waitUntil(() => app.enabled("id:truncation-start"));
    expect(app.requests()).toHaveLength(0);

    await app.press("id:truncation-start");
    await app.waitUntil(() => app.texts().some((text) => text.startsWith("first:")));
    expect(app.texts().find((text) => text.startsWith("first:"))).toBe(
      "first:ok=false,cancelled=false,code=incomplete",
    );
    const firstTranslations = app
      .requests()
      .filter((request) => request.url === TRUNCATION_PRESET_URL);
    expect(firstTranslations).toHaveLength(1);
    expect(firstTranslations[0]!.body).toContain(TRUNCATION_FIRST);
    expect(firstTranslations[0]!.body).not.toContain(TRUNCATION_SECOND);
    expect(presetCalls).toBe(1);

    const afterFirst = await openAgentStorage(databasePath);
    try {
      const journal = new SqliteTranslationJournal(
        afterFirst.database,
        documentTaskId(sourceFingerprint(TRUNCATION_BYTES)),
      );
      expect(await journal.committed("s1")).toBeNull();
      expect(await journal.unknownSegments()).toEqual([]);
    } finally {
      await afterFirst.close();
    }

    await app.press("id:truncation-resume");
    await app.waitUntil(() => app.texts().some((text) => text.startsWith("resume:")));
    expect(app.texts().find((text) => text.startsWith("resume:"))).toBe("resume:ok=true,count=1");
    expect(presetCalls).toBe(2);
    const allTranslations = app
      .requests()
      .filter((request) => request.url === TRUNCATION_PRESET_URL);
    expect(allTranslations).toHaveLength(2);
    for (const request of allTranslations) {
      const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      expect(body.reasoning_effort).toBe("high");
    }
    const allAgentRequests = app
      .requests()
      .filter((request) => request.url === TRUNCATION_AGENT_URL);
    expect(allAgentRequests.length).toBeGreaterThan(0);
    for (const request of allAgentRequests) {
      const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.reasoning).toBeUndefined();
      expect(body.thinking).toBeUndefined();
      expect(body.enable_thinking).toBeUndefined();
    }

    const afterResume = await openAgentStorage(databasePath);
    try {
      const journal = new SqliteTranslationJournal(
        afterResume.database,
        documentTaskId(sourceFingerprint(TRUNCATION_BYTES)),
      );
      expect(await journal.committed("s1")).toBe(TRUNCATION_COMPLETE);
      expect(await journal.committed("s2")).toBeNull();
      expect(await journal.unknownSegments()).toEqual([]);
    } finally {
      await afterResume.close();
    }
  } finally {
    await removeDatabase(databasePath);
  }
});

test("recovery: changing one bound thinking level in the preset stops resumeDocumentAgent before any request", async () => {
  const databasePath = `${process.dataDir ?? "target/agent-test-data"}/agent-truncation/thinking-change-${crypto.randomUUID()}.sqlite3`;
  try {
    const agentChannel = makeChannel({
      id: "channel-truncation-agent-2",
      displayName: "Truncation agent",
      defaultApi: "openai-completions",
      baseUrl: TRUNCATION_AGENT_BASE_URL,
    });
    const translationChannel = makeChannel({
      id: "channel-truncation-translation-2",
      displayName: "Truncation translation",
      defaultApi: "openai-completions",
      baseUrl: TRUNCATION_PRESET_BASE_URL,
    });
    const agent = makeModel({
      id: "model-truncation-agent-2",
      providerId: agentChannel.id,
      modelKey: "agent-model",
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 128_000,
      maxTokens: 8_192,
      reasoning: true,
      thinkingLevels: ["low", "high"],
      thinkingLevelMap: { low: "low", high: "high" },
      enabled: true,
    });
    const translation = makeModel({
      id: "model-truncation-translation-2",
      providerId: translationChannel.id,
      modelKey: "translation-model",
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 128_000,
      maxTokens: 8_192,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: true,
      customThinkingLevelMap: { medium: "high", high: "max" },
      enabled: true,
    });
    const baseEngine: AiPresetEngine = {
      kind: "ai",
      modelIds: [translation.id],
      thinkingLevelsByModelId: { [translation.id]: "medium" },
      templates: [
        {
          id: "truncation-template",
          name: "Truncation",
          systemTemplate: "Translate from {{source_language}} to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "truncation-template",
    };
    const truncationPreset: TranslationPreset & { engine: AiPresetEngine } = {
      id: "preset-truncation-thinking-change",
      name: "Truncation preset",
      enabled: true,
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
      engine: baseEngine,
    };
    const seed = makeSeedStorage({
      channels: [agentChannel, translationChannel],
      models: [agent, translation],
      credentials: {
        [agentChannel.id]: "sk-truncation-agent",
        [translationChannel.id]: "sk-truncation-translation",
      },
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [truncationPreset] }),
        [TRUNCATION_DATABASE_KEY]: databasePath,
      },
    });

    const app = await open("./__tests__/truncation-app.tsx", {
      platform: "windows",
      storage: seed,
      network: {
        [`POST ${TRUNCATION_AGENT_URL}`]: agentReply,
        [`POST ${TRUNCATION_PRESET_URL}`]: () =>
          stubSse(translationPayloads(TRUNCATION_COMPLETE, "stop")),
      },
    });
    await app.waitUntil(() => app.enabled("id:truncation-start"));
    await app.press("id:truncation-start");
    await app.waitUntil(() => app.texts().some((text) => text.startsWith("first:")));
    expect(app.texts().find((text) => text.startsWith("first:"))).toBe("first:ok=true,count=1");

    const capturedUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, _init?: HttpRequestInit) => {
      capturedUrls.push(url);
      throw new Error(`unexpected request ${url}`);
    }) as unknown as typeof fetch;

    try {
      const model = {
        providerTypeId: "openai" as const,
        api: "openai-completions" as const,
        baseUrl: TRUNCATION_AGENT_BASE_URL,
        credential: "sk-truncation-agent",
        modelId: "agent-model",
        modelFacts: {
          capabilities: { text: true, image: false, pdf: false, video: false },
          contextLimit: 128_000,
          maxTokens: 8_192,
          reasoning: true,
          thinkingLevels: ["low", "high"] as const,
          thinkingLevelMap: { low: "low", high: "high" },
        },
      };

      expect(modelFingerprint(model)).toBe(
        modelFingerprint({ ...model, credential: "sk-different-secret" }),
      );
      expect(modelFingerprint(model)).not.toBe(
        modelFingerprint({ ...model, api: "openai-responses" }),
      );

      const apiChangedResult = await resumeDocumentAgent({
        databasePath,
        name: "truncation.txt",
        bytes: TRUNCATION_BYTES,
        preset: truncationPreset,
        sourceLanguage: "en" as LanguageId,
        targetLanguage: "zh" as LanguageId,
        authorizedSegmentIds: ["s1"],
        model: { ...model, api: "openai-responses" },
      });
      expect(apiChangedResult).toEqual({
        ok: false,
        cancelled: false,
        code: "configuration",
      });
      expect(capturedUrls).toEqual([]);

      const changedResult = await resumeDocumentAgent({
        databasePath,
        name: "truncation.txt",
        bytes: TRUNCATION_BYTES,
        preset: {
          ...truncationPreset,
          engine: {
            ...baseEngine,
            thinkingLevelsByModelId: { [translation.id]: "high" },
          },
        },
        sourceLanguage: "en" as LanguageId,
        targetLanguage: "zh" as LanguageId,
        authorizedSegmentIds: ["s1"],
        model,
      });
      expect(changedResult).toEqual({
        ok: false,
        cancelled: false,
        code: "configuration",
      });
      expect(capturedUrls).toEqual([]);

      const unchangedResult = await resumeDocumentAgent({
        databasePath,
        name: "truncation.txt",
        bytes: TRUNCATION_BYTES,
        preset: truncationPreset,
        sourceLanguage: "en" as LanguageId,
        targetLanguage: "zh" as LanguageId,
        authorizedSegmentIds: ["s1"],
        model,
      });
      expect(unchangedResult).toEqual({
        ok: true,
        translations: [{ id: "s1", text: TRUNCATION_COMPLETE }],
      });
      expect(capturedUrls).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await removeDatabase(databasePath);
  }
});

test("recovery: persists random provider_session_id on agent_document_tasks and reuses it across resume without leaking document inputs", async () => {
  const databasePath = await tempDatabasePath();
  const previousRegistry = getIntegrationRegistry();
  const SESSION_ROOT = "https://session-agent.example.test/go";
  const isolated = createIntegrationRegistry();
  registerBuiltinIntegrations(isolated);
  isolated.registerProvider({
    id: "example:session-agent",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: SESSION_ROOT,
    catalogProviderId: null,
    usesProviderSession: true,
    createPiProvider: () =>
      createProvider<Api>({
        id: "example:session-agent",
        baseUrl: SESSION_ROOT,
        models: [
          {
            id: "agent-model",
            name: "Agent Model",
            api: "openai-completions",
            provider: "example:session-agent",
            baseUrl: `${SESSION_ROOT}/openai/v1`,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 8_192,
            reasoning: false,
          },
          {
            id: "tool-model",
            name: "Tool Model",
            api: "openai-completions",
            provider: "example:session-agent",
            baseUrl: `${SESSION_ROOT}/openai/v1`,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128_000,
            maxTokens: 2_048,
            reasoning: true,
          },
        ],
        auth: {},
        api: {
          "openai-completions": {
            stream: (m, c, o) =>
              chatStream(
                m as Model<"openai-completions">,
                c,
                o?.sessionId
                  ? { ...o, headers: { ...o.headers, "x-opencode-session": o.sessionId } }
                  : o,
              ),
            streamSimple: (m, c, o) =>
              chatStreamSimple(
                m as Model<"openai-completions">,
                c,
                o?.sessionId
                  ? { ...o, headers: { ...o.headers, "x-opencode-session": o.sessionId } }
                  : o,
              ),
          },
        },
      }),
  });
  isolated.registerPresentation({
    providerTypeId: "example:session-agent",
    Settings: (() => null) as unknown as never,
    icon: cubeIcon,
  });

  const aiSessionPreset: TranslationPreset = {
    id: "preset-session-ai",
    name: "Session AI preset",
    enabled: true,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds: ["tool-model-id"],
      thinkingLevelsByModelId: { "tool-model-id": "medium" },
      templates: [{ id: "tpl", name: "Default", systemTemplate: "Sys", userTemplate: "{{text}}" }],
      defaultTemplateId: "tpl",
    },
  };
  const toolFacts = {
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 128_000,
    maxTokens: 2_048,
    reasoning: true,
    thinkingLevels: ["medium"] as const,
    thinkingLevelMap: { medium: "high" },
  };
  const resolvePresetModel = async (id: string) => ({
    ok: true as const,
    modelId: id,
    modelKey: "tool-model",
    maxTokens: 2_048,
    facts: toolFacts,
    connection: {
      providerTypeId: "example:session-agent",
      api: "openai-completions" as const,
      baseUrl: SESSION_ROOT,
      credential: "sk-tool-secret",
      modelFacts: toolFacts,
    },
  });

  setIntegrationRegistry(isolated);
  const originalFetch = globalThis.fetch;
  try {
    const capturedRequests: Array<{
      url: string;
      session: string | null;
      auth: string | null;
      body: Record<string, unknown>;
    }> = [];
    let toolResponseText = FIRST_TRANSLATION;
    let nextSegment: "s1" | "s2" = "s1";
    globalThis.fetch = (async (url: string, init: HttpRequestInit) => {
      const headers = new Headers(init.headers as HeadersInit);
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      capturedRequests.push({
        url,
        session: headers.get("x-opencode-session"),
        auth: headers.get("authorization"),
        body,
      });
      if (body.model === "tool-model") {
        return sse([
          JSON.stringify({
            choices: [{ delta: { content: toolResponseText }, finish_reason: "stop" }],
          }),
          "[DONE]",
        ]);
      }
      const messages = body.messages as Array<{ role?: string }> | undefined;
      const last = messages?.[messages.length - 1];
      return last?.role === "tool" ? answerRound() : toolRound(nextSegment);
    }) as unknown as typeof fetch;

    const sessionModel = {
      providerTypeId: "example:session-agent",
      api: "openai-completions" as const,
      baseUrl: SESSION_ROOT,
      credential: "sk-agent-secret",
      modelId: "agent-model",
    };

    const firstRun = await startDocumentAgent({
      databasePath,
      name: "secret-doc-name.txt",
      bytes: BYTES,
      preset: aiSessionPreset,
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      authorizedSegmentIds: ["s1"],
      model: sessionModel,
      resolvePresetModel,
    });
    expect(firstRun).toEqual({
      ok: true,
      translations: [{ id: "s1", text: FIRST_TRANSLATION }],
    });
    expect(capturedRequests).toHaveLength(3);
    const firstSession = capturedRequests[0]!.session;
    expect(firstSession).toBeTruthy();

    const reopenedDb = await openAgentStorage(databasePath);
    let storedSessionId = "";
    try {
      const row = await reopenedDb.database.get<{ provider_session_id: string }>(
        "SELECT provider_session_id FROM agent_document_tasks WHERE task_id = ?1",
        documentTaskId(sourceFingerprint(BYTES)),
      );
      storedSessionId = row?.provider_session_id ?? "";
    } finally {
      await reopenedDb.close();
    }
    expect(storedSessionId).toBe(firstSession!);
    expect(storedSessionId).not.toBe(documentTaskId(sourceFingerprint(BYTES)));
    expect(storedSessionId).not.toBe(sourceFingerprint(BYTES));
    expect(storedSessionId).not.toContain("secret-doc-name");
    expect(storedSessionId).not.toContain("sk-agent-secret");
    expect(storedSessionId).not.toContain("sk-tool-secret");

    // Verify scheduler and tool share persisted provider_session_id while keeping credentials and thinking independent.
    expect(capturedRequests.map((req) => req.session)).toEqual([
      storedSessionId,
      storedSessionId,
      storedSessionId,
    ]);
    expect(capturedRequests[0]!.auth).toBe("Bearer sk-agent-secret");
    expect(capturedRequests[0]!.body.reasoning_effort).toBeUndefined();
    expect(capturedRequests[1]!.auth).toBe("Bearer sk-tool-secret");
    expect(capturedRequests[1]!.body.reasoning_effort).toBe("high");

    // Resume opens a brand-new pi-durable session.root(), yet reuses the persisted provider_session_id.
    capturedRequests.length = 0;
    toolResponseText = SECOND_TRANSLATION;
    nextSegment = "s2";
    const resumed = await resumeDocumentAgent({
      databasePath,
      name: "secret-doc-name.txt",
      bytes: BYTES,
      preset: aiSessionPreset,
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      authorizedSegmentIds: ["s1", "s2"],
      model: sessionModel,
      resolvePresetModel,
    });
    expect(resumed).toEqual({
      ok: true,
      translations: [
        { id: "s1", text: FIRST_TRANSLATION },
        { id: "s2", text: SECOND_TRANSLATION },
      ],
    });
    expect(capturedRequests).toHaveLength(3);
    expect(capturedRequests.map((req) => req.session)).toEqual([
      storedSessionId,
      storedSessionId,
      storedSessionId,
    ]);

    // A non-recovery run without explicit providerSessionId passes pi-durable's own session ID untouched.
    capturedRequests.length = 0;
    nextSegment = "s1";
    const transient = await runDocumentAgent({
      name: "secret-doc-name.txt",
      bytes: BYTES,
      preset: {
        ...preset,
        engine: { kind: "deeplx", endpointUrl: PRESET_URL, credentialRef: null },
      },
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      authorizedSegmentIds: ["s1"],
      model: sessionModel,
    });
    expect(transient).toMatchObject({ ok: false });
    expect(capturedRequests[0]!.session).toBeTruthy();
    expect(capturedRequests[0]!.session).not.toBe(storedSessionId);
  } finally {
    globalThis.fetch = originalFetch;
    setIntegrationRegistry(previousRegistry);
    await removeDatabase(databasePath);
  }
});

test("recovery: production OpenCode Go keeps one provider_session_id across start and resume, rejects truncated preset output, and isolates independent tasks", async () => {
  const databasePath = await tempDatabasePath();
  const secondDatabasePath = await tempDatabasePath();
  const originalFetch = globalThis.fetch;
  try {
    const goFacts = {
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 1_000_000,
      maxTokens: 2_048,
      reasoning: true,
      thinkingLevels: ["low", "medium", "high"] as const,
      thinkingLevelMap: { low: "low", medium: "medium", high: "high" },
    };
    const goPreset: TranslationPreset = {
      id: "preset-go-recovery",
      name: "Go Recovery AI preset",
      enabled: true,
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
      engine: {
        kind: "ai",
        modelIds: ["go-tool-model"],
        thinkingLevelsByModelId: { "go-tool-model": "high" },
        templates: [
          { id: "tpl", name: "Default", systemTemplate: "Sys", userTemplate: "{{text}}" },
        ],
        defaultTemplateId: "tpl",
      },
    };
    const resolvePresetModel = async (id: string) => ({
      ok: true as const,
      modelId: id,
      modelKey: "deepseek-v4.1-flash",
      maxTokens: 2_048,
      facts: goFacts,
      connection: {
        providerTypeId: "opencode-go",
        api: "openai-completions" as const,
        baseUrl: null,
        credential: "sk-go-tool",
        modelFacts: goFacts,
      },
    });
    const goAgentModel = {
      providerTypeId: "opencode-go",
      api: "openai-completions" as const,
      baseUrl: null,
      credential: "sk-go-agent",
      modelId: "deepseek-v4.1-flash",
    };

    const requests: Array<{
      url: string;
      session: string | null;
      auth: string | null;
      body: Record<string, unknown>;
    }> = [];
    let toolFinishReason: "length" | "stop" = "stop";
    let toolText = FIRST_TRANSLATION;
    let agentSegment: "s1" | "s2" = "s1";

    globalThis.fetch = (async (url: string, init: HttpRequestInit) => {
      const headers = new Headers(init.headers as HeadersInit);
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      requests.push({
        url,
        session: headers.get("x-opencode-session"),
        auth: headers.get("authorization"),
        body,
      });
      if (headers.get("authorization") === "Bearer sk-go-tool") {
        return sse(translationPayloads(toolText, toolFinishReason));
      }
      const messages = body.messages as Array<{ role?: string }> | undefined;
      const last = messages?.[messages.length - 1];
      return last?.role === "tool" ? answerRound() : toolRound(agentSegment);
    }) as unknown as typeof fetch;

    const first = await startDocumentAgent({
      databasePath,
      name: "go-doc.txt",
      bytes: BYTES,
      preset: goPreset,
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      authorizedSegmentIds: ["s1"],
      model: goAgentModel,
      resolvePresetModel,
    });
    expect(first).toEqual({
      ok: true,
      translations: [{ id: "s1", text: FIRST_TRANSLATION }],
    });
    expect(requests.map((r) => r.url)).toEqual([
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
    ]);
    const taskSession = requests[0]!.session;
    expect(typeof taskSession === "string" && taskSession.length > 0).toBe(true);
    expect(requests.map((r) => r.session)).toEqual([taskSession, taskSession, taskSession]);
    expect(requests[0]!.auth).toBe("Bearer sk-go-agent");
    expect(requests[0]!.body.reasoning_effort).toBeUndefined();
    expect(requests[1]!.auth).toBe("Bearer sk-go-tool");
    expect(requests[1]!.body.reasoning_effort).toBe("high");

    // Truncated s2 reply in resumed Go task must NOT commit and still keeps the same task session ID.
    requests.length = 0;
    toolFinishReason = "length";
    toolText = "半截译文";
    agentSegment = "s2";
    const truncated = await resumeDocumentAgent({
      databasePath,
      name: "go-doc.txt",
      bytes: BYTES,
      preset: goPreset,
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      authorizedSegmentIds: ["s1", "s2"],
      model: goAgentModel,
      resolvePresetModel,
    });
    expect(truncated).toMatchObject({ ok: false, code: "incomplete" });
    expect(requests.length).toBeGreaterThanOrEqual(2);
    for (const req of requests) expect(req.session).toBe(taskSession);

    // Retry resume succeeds for s2 while still reusing taskSession and preserving s1.
    requests.length = 0;
    toolFinishReason = "stop";
    toolText = SECOND_TRANSLATION;
    const completed = await resumeDocumentAgent({
      databasePath,
      name: "go-doc.txt",
      bytes: BYTES,
      preset: goPreset,
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      authorizedSegmentIds: ["s1", "s2"],
      model: goAgentModel,
      resolvePresetModel,
    });
    expect(completed).toEqual({
      ok: true,
      translations: [
        { id: "s1", text: FIRST_TRANSLATION },
        { id: "s2", text: SECOND_TRANSLATION },
      ],
    });
    for (const req of requests) expect(req.session).toBe(taskSession);

    // Independent task gets a fresh random session ID.
    requests.length = 0;
    agentSegment = "s1";
    toolText = FIRST_TRANSLATION;
    const secondTask = await startDocumentAgent({
      databasePath: secondDatabasePath,
      name: "go-doc.txt",
      bytes: BYTES,
      preset: goPreset,
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      authorizedSegmentIds: ["s1"],
      model: goAgentModel,
      resolvePresetModel,
    });
    expect(secondTask.ok).toBe(true);
    expect(requests[0]!.session).toBeTruthy();
    expect(requests[0]!.session).not.toBe(taskSession);
  } finally {
    globalThis.fetch = originalFetch;
    await Promise.all([removeDatabase(databasePath), removeDatabase(secondDatabasePath)]);
  }
});
