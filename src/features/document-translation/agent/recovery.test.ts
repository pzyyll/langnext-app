import type { HttpRequestInit, HttpResponseLike } from "../../../services/http";
import { expect, test } from "nsh/test";
import fs from "fs/promises";
import { initializeAiModules } from "../../../app/ai-setup";
import type { LanguageId } from "../../../framework/languages";
import { openAgentStorage } from "../../../modules/agent/sqlite";
import type { TranslationPreset } from "../../presets/types";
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
  protocolId: "openai-compatible",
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

function toolRound(segmentId: string): HttpResponseLike {
  return sse([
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
  ]);
}

function answerRound(): HttpResponseLike {
  return sse([
    JSON.stringify({ choices: [{ delta: { content: "done" } }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ]);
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
