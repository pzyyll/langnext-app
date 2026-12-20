import { expect, test } from "nsh/test";
import fs from "fs/promises";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import type { HttpResponseLike } from "../../../../src/services/http";
import type { LanguageId } from "../../../../src/framework/languages";
import {
  createAiDocumentAgentJob,
  type AiDocumentAgentJob,
  type AiDocumentExecutionEvent,
  type AiDocumentJobPorts,
  type AiTimelineSnapshot,
} from "../../../../src/features/document-translation/agent/ai-job";
import {
  ensureAiDocumentTables,
  readAiTimelineState,
  saveAiTimelineState,
} from "../../../../src/features/document-translation/agent/ai-store";
import {
  beginTimelineOperation,
  parseTimelineState,
  rejectTimelineOperation,
  type AiTimelineOperation,
  type AiTimelineState,
} from "../../../../src/features/document-translation/agent/timeline";
import {
  decodeBase64,
  LETTER_DOCX_BASE64,
  Q3_REPORT_PDF_BASE64,
} from "./__tests__/office-fixtures";
import { openAgentStorage } from "../../../../src/modules/agent/sqlite";
import {
  answerRound,
  scriptedPlannedFetch,
  scriptedFetch,
  sseResponse,
  singleStepTimelineRounds,
  timelineActivateRound,
  timelineCompleteRound,
  timelineCreateRound,
  timelineUpdateRound,
  toolContentsFor,
  toolRound,
} from "./__tests__/ai-job-harness";

initializeAiModules();

const MODEL_BASE_URL = "https://ai-recovery-model.example.test/v1";
const SOURCE = new TextEncoder().encode("Sun\nMoon\n");

function jobPorts(
  fetchImpl: AiDocumentJobPorts["model"]["fetchImpl"],
  extra: Partial<AiDocumentJobPorts> = {},
): AiDocumentJobPorts {
  return {
    name: "sun.txt",
    bytes: SOURCE,
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-recovery-private",
      modelId: "agent-model",
      fetchImpl,
    },
    ...extra,
  };
}

test("ai document job: refuses host-like paths and installs no generic coding tools", async () => {
  const attempts = [
    "../outside.txt",
    "C:\\Users\\secret.txt",
    "/etc/passwd",
    "~/.ssh/id_rsa",
    "file:///etc/hosts",
  ];
  const boundary = scriptedFetch([
    ...singleStepTimelineRounds(),
    ...attempts.map((path, index) =>
      toolRound([
        {
          id: `call-write-${index}`,
          name: "workspace_file",
          args: { path, content: "x" },
        },
      ]),
    ),
    answerRound("done"),
  ]);
  const job = createAiDocumentAgentJob(jobPorts(boundary.fetchImpl));
  const result = await job.start();
  expect(result.ok).toBe(false);

  const toolNames = (
    JSON.parse(boundary.requests[0]!.body!) as {
      tools?: Array<{ function: { name: string } }>;
    }
  ).tools?.map((tool) => tool.function.name);
  expect(toolNames?.sort()).toEqual([
    "doc_extract",
    "doc_finalize",
    "doc_inspect",
    "timeline",
    "workspace_delete",
    "workspace_file",
    "workspace_list",
  ]);
  for (const forbidden of ["read", "write", "edit", "bash", "powershell"]) {
    expect(toolNames).not.toContain(forbidden);
  }

  for (let index = 0; index < attempts.length; index += 1) {
    const toolResult = toolContentsFor(boundary.requests[index + 3]).at(-1) ?? "";
    expect(toolResult).toContain("task-relative virtual path");
    expect(toolResult).not.toContain("outside");
    expect(toolResult).not.toContain("secret");
    expect(toolResult).not.toContain("passwd");
    expect(toolResult).not.toContain(".ssh");
    expect(toolResult).not.toContain("file:");
  }
});

test("ai document job: cancelling during a tool rejects a late finalize in the same round", async () => {
  let job: AiDocumentAgentJob | null = null;
  const boundary = scriptedFetch([
    timelineCreateRound([{ id: "work", title: "Translate and validate the document" }]),
    timelineActivateRound("work"),
    toolRound([
      {
        id: "call-write",
        name: "workspace_file",
        args: { path: "out.txt", content: "太阳" },
      },
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  job = createAiDocumentAgentJob(
    jobPorts(boundary.fetchImpl, {
      onDocumentEvent: (event) => {
        if (event.type === "workspace-write") job?.cancel();
      },
    }),
  );
  const result = await job.start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.cancelled).toBe(true);
  expect(boundary.requests).toHaveLength(3);
});

async function tempDatabasePath(): Promise<string> {
  const directory = `${process.dataDir ?? "target/agent-test-data"}/ai-recovery`;
  return `${directory}/recovery-${crypto.randomUUID()}.sqlite3`;
}

async function removeDatabase(path: string): Promise<void> {
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${path}${suffix}`;
      if (await fs.exists(file)) await fs.unlink(file);
    }
  } catch {
    // Keep files under target when the workspace denies deletes.
  }
}

test("ai document job: resumes a committed draft and glossary with the same conversation", async () => {
  const databasePath = await tempDatabasePath();
  try {
    let firstJob: AiDocumentAgentJob | null = null;
    const firstBoundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate and validate the document" }]),
      timelineActivateRound("work"),
      toolRound([
        { id: "w1", name: "workspace_file", args: { path: "out.txt", content: "第一段" } },
      ]),
      toolRound([
        {
          id: "w2",
          name: "workspace_file",
          args: { path: "glossary.json", content: '{"Alpha":"第一段"}' },
        },
      ]),
      answerRound("done"),
    ]);
    firstJob = createAiDocumentAgentJob(
      jobPorts(firstBoundary.fetchImpl, {
        databasePath,
        onDocumentEvent: (event) => {
          if (event.type === "workspace-write" && event.target === "other") firstJob?.cancel();
        },
      }),
    );
    const first = await firstJob.start();
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.cancelled).toBe(true);

    const resumedBoundary = scriptedFetch([
      toolRound([{ id: "r1", name: "workspace_file", args: { path: "out.txt" } }]),
      toolRound([{ id: "l1", name: "workspace_list", args: {} }]),
      toolRound([
        {
          id: "w3",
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
    const resumedJob = createAiDocumentAgentJob(
      jobPorts(resumedBoundary.fetchImpl, { databasePath }),
    );
    const resumed = await resumedJob.resume();
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(new TextDecoder().decode(resumed.bytes)).toBe("第一段\n第二段\n");
    expect(resumedBoundary.requests[0]!.body).toContain("glossary.json");
    expect(resumedBoundary.requests[0]!.body).toContain("Continue the existing Timeline at step");
    expect(resumedBoundary.requests[0]!.body).toContain("work");
    expect(resumedBoundary.requests[1]!.body).toContain("第一段");
    const listed = JSON.parse(toolContentsFor(resumedBoundary.requests[2]).at(-1)!) as {
      files: Array<{ path: string }>;
    };
    expect(listed.files.map((file) => file.path)).toEqual(["glossary.json", "out.txt"]);
  } finally {
    await removeDatabase(databasePath);
  }
});
test("ai document job: waits for durable send intent before dispatching a provider request", async () => {
  const databasePath = await tempDatabasePath();
  const setup = await openAgentStorage(databasePath);
  try {
    await ensureAiDocumentTables(setup.database);
    await setup.database.exec(
      "CREATE TRIGGER reject_ai_intent BEFORE UPDATE OF pending_request ON agent_ai_document_tasks WHEN NEW.pending_request = 1 BEGIN SELECT RAISE(FAIL, 'intent blocked'); END;",
    );
  } finally {
    await setup.close();
  }
  try {
    const boundary = scriptedFetch([answerRound("must not be sent")]);
    const result = await createAiDocumentAgentJob(
      jobPorts(boundary.fetchImpl, { databasePath }),
    ).start();
    expect(boundary.requests).toHaveLength(0);
    expect(result).toEqual({ ok: false, cancelled: false, code: "storage" });
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: keeps tasks with different targets or models separate", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const firstBoundary = scriptedFetch([
      ...singleStepTimelineRounds(),
      toolRound([
        {
          id: "g1",
          name: "workspace_file",
          args: { path: "glossary.json", content: '{"Alpha":"第一段"}' },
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
    const first = await createAiDocumentAgentJob(
      jobPorts(firstBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(first.ok).toBe(true);

    const rejectedBoundary = scriptedFetch([answerRound("done")]);
    const rejected = await createAiDocumentAgentJob(
      jobPorts(rejectedBoundary.fetchImpl, {
        databasePath,
        targetLanguage: "ja" as LanguageId,
      }),
    ).resume();
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.code).toBe("unknown-task");
    expect(rejectedBoundary.requests).toHaveLength(0);

    const otherModelBoundary = scriptedFetch([answerRound("done")]);
    const otherModel = await createAiDocumentAgentJob(
      jobPorts(otherModelBoundary.fetchImpl, {
        databasePath,
        model: {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: MODEL_BASE_URL,
          credential: "sk-ai-recovery-private",
          modelId: "other-model",
          fetchImpl: otherModelBoundary.fetchImpl,
        },
      }),
    ).resume();
    expect(otherModel.ok).toBe(false);
    if (!otherModel.ok) expect(otherModel.code).toBe("unknown-task");
    expect(otherModelBoundary.requests).toHaveLength(0);

    const freshBoundary = scriptedFetch([
      ...singleStepTimelineRounds(),
      toolRound([{ id: "l1", name: "workspace_list", args: {} }]),
      toolRound([{ id: "w1", name: "workspace_file", args: { path: "out.txt", content: "太陽" } }]),
      toolRound([
        {
          id: "f1",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const fresh = await createAiDocumentAgentJob(
      jobPorts(freshBoundary.fetchImpl, {
        databasePath,
        targetLanguage: "ja" as LanguageId,
      }),
    ).start();
    expect(fresh.ok).toBe(true);
    const listed = JSON.parse(toolContentsFor(freshBoundary.requests[3]).at(-1)!) as {
      files: unknown[];
    };
    expect(listed.files).toEqual([]);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: requires confirmation before retrying an interrupted request", async () => {
  const databasePath = await tempDatabasePath();
  try {
    let releaseFetch: ((response: HttpResponseLike) => void) | null = null;
    const pending = new Promise<HttpResponseLike>((resolve) => {
      releaseFetch = resolve;
    });
    let requestSeen: (() => void) | null = null;
    const seen = new Promise<void>((resolve) => {
      requestSeen = resolve;
    });
    const firstRequests: string[] = [];
    const firstJob = createAiDocumentAgentJob(
      jobPorts(
        async (_url, init) => {
          firstRequests.push(String(init.body ?? ""));
          requestSeen?.();
          return pending;
        },
        { databasePath },
      ),
    );
    const startPromise = firstJob.start();
    await seen;
    expect(firstRequests).toHaveLength(1);
    firstJob.cancel();
    releaseFetch!(answerRound("done"));
    const first = await startPromise;
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.cancelled).toBe(true);

    const reopenBoundary = scriptedFetch([answerRound("done")]);
    const reopenJob = createAiDocumentAgentJob(
      jobPorts(reopenBoundary.fetchImpl, { databasePath }),
    );
    const blocked = await reopenJob.resume();
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.code).toBe("needs-confirmation");
      expect(blocked.cancelled).toBe(false);
    }
    expect(reopenBoundary.requests).toHaveLength(0);

    let releaseConfirmed: ((response: HttpResponseLike) => void) | null = null;
    const confirmedPending = new Promise<HttpResponseLike>((resolve) => {
      releaseConfirmed = resolve;
    });
    let confirmedSeen: (() => void) | null = null;
    const seenConfirmed = new Promise<void>((resolve) => {
      confirmedSeen = resolve;
    });
    let confirmedRequests = 0;
    const confirmedJob = createAiDocumentAgentJob(
      jobPorts(
        async () => {
          confirmedRequests += 1;
          confirmedSeen?.();
          return confirmedPending;
        },
        { databasePath },
      ),
    );
    const confirmedRun = confirmedJob.resume({ confirmUnknown: true });
    await seenConfirmed;
    confirmedJob.cancel();
    releaseConfirmed!(answerRound("done"));
    const interruptedAgain = await confirmedRun;
    expect(interruptedAgain.ok).toBe(false);
    if (!interruptedAgain.ok) expect(interruptedAgain.cancelled).toBe(true);
    expect(confirmedRequests).toBe(1);

    const afterSecond = scriptedFetch([answerRound("done")]);
    const confirmedAgain = await createAiDocumentAgentJob(
      jobPorts(afterSecond.fetchImpl, { databasePath }),
    ).resume();
    expect(confirmedAgain.ok).toBe(false);
    if (!confirmedAgain.ok) expect(confirmedAgain.code).toBe("needs-confirmation");
    expect(afterSecond.requests).toHaveLength(0);

    const confirmBoundary = scriptedPlannedFetch([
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
    const confirmJob = createAiDocumentAgentJob(
      jobPorts(confirmBoundary.fetchImpl, { databasePath }),
    );
    const confirmed = await confirmJob.resume({ confirmUnknown: true });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(new TextDecoder().decode(confirmed.bytes)).toBe("太阳");
    expect(confirmBoundary.requests.length).toBeGreaterThan(0);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: reopens a completed result without contacting the provider", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const firstBoundary = scriptedPlannedFetch([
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
    const first = await createAiDocumentAgentJob(
      jobPorts(firstBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    let reopenedCalls = 0;
    const reopened = await createAiDocumentAgentJob(
      jobPorts(
        async () => {
          reopenedCalls += 1;
          return answerRound("done");
        },
        { databasePath },
      ),
    ).resume();
    expect(reopened).toEqual({
      ok: true,
      bytes: first.bytes,
      format: "txt",
      byteLength: first.byteLength,
      targetLanguage: "zh",
      sourceLanguage: "en",
      providerSessionId: first.providerSessionId,
    });
    expect(reopenedCalls).toBe(0);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: forceNew discards a completed cache and requests a fresh translation", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const firstBoundary = scriptedPlannedFetch([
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
    const first = await createAiDocumentAgentJob(
      jobPorts(firstBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const freshBoundary = scriptedPlannedFetch([
      toolRound([{ id: "w2", name: "workspace_file", args: { path: "out.txt", content: "月亮" } }]),
      toolRound([
        {
          id: "f2",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const fresh = await createAiDocumentAgentJob(
      jobPorts(freshBoundary.fetchImpl, { databasePath, forceNew: true }),
    ).start();
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    expect(new TextDecoder().decode(fresh.bytes)).toBe("月亮");
    expect(freshBoundary.requests.length).toBeGreaterThan(0);
    expect(fresh.providerSessionId).not.toBe(first.providerSessionId);

    const cachedBoundary = scriptedFetch([answerRound("must not be sent")]);
    const cached = await createAiDocumentAgentJob(
      jobPorts(cachedBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(cached.ok).toBe(true);
    if (!cached.ok) return;
    expect(new TextDecoder().decode(cached.bytes)).toBe("月亮");
    expect(cachedBoundary.requests).toHaveLength(0);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: a truncated provider reply never publishes a translation", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const truncated = sseResponse([
      JSON.stringify({ choices: [{ delta: { content: "太阳" }, finish_reason: "length" }] }),
      "[DONE]",
    ]);
    const boundary = scriptedFetch([truncated]);
    const result = await createAiDocumentAgentJob(
      jobPorts(boundary.fetchImpl, { databasePath }),
    ).start();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("timeline-required");
    expect("bytes" in result).toBe(false);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: clears pending only after a durable response is committed", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const firstBoundary = scriptedFetch([
      toolRound([{ id: "unknown-1", name: "not_a_document_tool", args: {} }]),
      answerRound("must not be requested"),
    ]);
    let firstJob: AiDocumentAgentJob | null = null;
    let sends = 0;
    firstJob = createAiDocumentAgentJob(
      jobPorts(firstBoundary.fetchImpl, {
        databasePath,
        model: {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: MODEL_BASE_URL,
          credential: "sk-ai-recovery-private",
          modelId: "agent-model",
          fetchImpl: firstBoundary.fetchImpl,
          onSend: () => {
            sends += 1;
            if (sends >= 2) {
              firstJob?.cancel();
              throw new Error("stop before the second request");
            }
          },
        },
      }),
    );
    const first = await firstJob.start();
    expect(first.ok).toBe(false);
    expect(sends).toBe(2);
    expect(firstBoundary.requests).toHaveLength(1);

    const reopenedBoundary = scriptedPlannedFetch([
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
    const reopened = await createAiDocumentAgentJob(
      jobPorts(reopenedBoundary.fetchImpl, { databasePath }),
    ).resume();
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(new TextDecoder().decode(reopened.bytes)).toBe("太阳");
    expect(reopenedBoundary.requests).toHaveLength(5);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: restores Timeline steps, notes, counts, active row, and workspace via Start", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const firstBoundary = scriptedFetch([
      timelineCreateRound([
        { id: "draft", title: "Draft the translated text" },
        { id: "output", title: "Write the final translated text" },
      ]),
      timelineActivateRound("draft", {
        note: "Translating first section",
        progress: { unit: "section", completed: 1, total: 2 },
      }),
      timelineUpdateRound("draft", {
        note: "First section reviewed",
        progress: { unit: "section", completed: 2, total: 2 },
      }),
      toolRound([
        { id: "write-draft", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
      ]),
      answerRound("done"),
    ]);
    const firstSnapshots: AiTimelineSnapshot[] = [];
    const first = await createAiDocumentAgentJob(
      jobPorts(firstBoundary.fetchImpl, {
        databasePath,
        onTimeline: (snapshot) => firstSnapshots.push(snapshot),
      }),
    ).start();
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.code).toBe("empty-response");
    expect(firstSnapshots.at(-1)).toMatchObject({
      currentId: "draft",
      nextAction: "update",
      uiLocale: "en",
    });
    expect(firstSnapshots.at(-1)!.steps.map((step) => [step.id, step.title, step.status])).toEqual([
      ["draft", "Draft the translated text", "in_progress"],
      ["output", "Write the final translated text", "pending"],
    ]);
    expect(firstSnapshots.at(-1)!.steps[0]).toMatchObject({
      note: "First section reviewed",
      progress: { unit: "section", completed: 2, total: 2 },
    });

    const restoredBoundary = scriptedFetch([
      timelineCompleteRound("draft"),
      timelineActivateRound("output"),
      toolRound([
        {
          id: "finalize",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const restoredSnapshots: AiTimelineSnapshot[] = [];
    const restored = await createAiDocumentAgentJob(
      jobPorts(restoredBoundary.fetchImpl, {
        databasePath,
        onTimeline: (snapshot) => restoredSnapshots.push(snapshot),
      }),
    ).start();
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(new TextDecoder().decode(restored.bytes)).toBe("太阳");
    expect(restoredSnapshots[0]!.steps).toEqual(firstSnapshots.at(-1)!.steps);
    expect(restoredSnapshots[0]!.currentId).toBe("draft");
    expect(restoredSnapshots[0]!.nextAction).toBe("update");
    expect(restoredSnapshots[0]!.revision).toBeGreaterThan(1);
    expect(restoredSnapshots.at(-1)!.steps.map((step) => step.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(restoredBoundary.requests[0]!.body).toContain("Continue the existing Timeline at step");
    expect(restoredBoundary.requests[0]!.body).toContain("Do not recreate or replace the plan");
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: treats corrupted stored Timeline data as a storage failure", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const initialBoundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate the document" }]),
      timelineActivateRound("work"),
      answerRound("done"),
    ]);
    const initial = await createAiDocumentAgentJob(
      jobPorts(initialBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(initial.ok).toBe(false);
    if (!initial.ok) expect(initial.code).toBe("empty-response");

    const setup = await openAgentStorage(databasePath);
    try {
      await ensureAiDocumentTables(setup.database);
      await setup.database.run("UPDATE agent_ai_timelines SET state_json = ?1", "{broken");
    } finally {
      await setup.close();
    }

    const reopenedBoundary = scriptedFetch([answerRound("must not be sent")]);
    const reopened = await createAiDocumentAgentJob(
      jobPorts(reopenedBoundary.fetchImpl, { databasePath }),
    ).resume();
    expect(reopened).toEqual({ ok: false, cancelled: false, code: "storage" });
    expect(reopenedBoundary.requests).toHaveLength(0);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: a failed Timeline checkpoint does not open the gate", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const setup = await openAgentStorage(databasePath);
    try {
      await ensureAiDocumentTables(setup.database);
      await setup.database.exec(
        "CREATE TRIGGER reject_ai_timeline BEFORE INSERT ON agent_ai_timelines BEGIN SELECT RAISE(FAIL, 'timeline blocked'); END;",
      );
    } finally {
      await setup.close();
    }
    const boundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate the document" }]),
      toolRound([
        { id: "write", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
      ]),
      answerRound("done"),
    ]);
    const result = await createAiDocumentAgentJob(
      jobPorts(boundary.fetchImpl, { databasePath }),
    ).start();
    expect(result).toEqual({ ok: false, cancelled: false, code: "storage" });
    expect(boundary.requests.length).toBeLessThanOrEqual(1);

    const inspect = await openAgentStorage(databasePath);
    try {
      const row = await inspect.database.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM agent_ai_timelines",
      );
      expect(row?.count ?? 0).toBe(0);
    } finally {
      await inspect.close();
    }
  } finally {
    await removeDatabase(databasePath);
  }
});

async function timelineTask(databasePath: string) {
  const setup = await openAgentStorage(databasePath);
  try {
    await ensureAiDocumentTables(setup.database);
    const row = await setup.database.get<{ task_id: string }>(
      "SELECT task_id FROM agent_ai_timelines LIMIT 1",
    );
    if (!row) throw new Error("Timeline task fixture missing");
    const checkpoint = await readAiTimelineState(setup.database, row.task_id);
    if (checkpoint.status !== "ok") throw new Error("Timeline checkpoint fixture missing");
    return { setup, taskId: row.task_id, state: checkpoint.state };
  } catch (error) {
    await setup.close();
    throw error;
  }
}

async function interruptTimelineTask(
  databasePath: string,
  operation: AiTimelineOperation,
  stepId: string,
  options: { pendingRequest?: boolean } = {},
): Promise<AiTimelineState> {
  const fixture = await timelineTask(databasePath);
  try {
    const running = beginTimelineOperation(fixture.state, operation, stepId);
    if (!running) throw new Error("Timeline operation fixture was not activated");
    await saveAiTimelineState(fixture.setup.database, fixture.taskId, running);
    if (options.pendingRequest) {
      await fixture.setup.database.run(
        "UPDATE agent_ai_document_tasks SET pending_request = 1 WHERE task_id = ?1",
        fixture.taskId,
      );
    }
    return running;
  } finally {
    await fixture.setup.close();
  }
}

test("ai document job: reconciles an orphaned final validation after confirmation and preserves progress", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const initialBoundary = scriptedFetch([
      timelineCreateRound([
        { id: "draft", title: "Draft the translated text" },
        { id: "output", title: "Write and validate output" },
      ]),
      timelineActivateRound("draft", {
        note: "Working on draft",
        progress: { unit: "section", completed: 1, total: 2 },
      }),
      timelineCompleteRound("draft"),
      timelineActivateRound("output", {
        note: "Checking output",
        progress: { unit: "section", completed: 2, total: 2 },
      }),
      toolRound([
        { id: "write-output", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
      ]),
      answerRound("done"),
    ]);
    const initial = await createAiDocumentAgentJob(
      jobPorts(initialBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(initial.ok).toBe(false);
    if (!initial.ok) expect(initial.code).toBe("empty-response");
    const interrupted = await interruptTimelineTask(databasePath, "validate-output", "output");
    expect(interrupted.snapshot.operation).toMatchObject({ status: "running" });
    expect(beginTimelineOperation(interrupted, "validate-output", "output")).toBeNull();

    const firstReopen = scriptedFetch([
      timelineUpdateRound("output", { note: "Recovered after restart" }),
      answerRound("done"),
    ]);
    const snapshots: AiTimelineSnapshot[] = [];
    const restarted = await createAiDocumentAgentJob(
      jobPorts(firstReopen.fetchImpl, {
        databasePath,
        onTimeline: (snapshot) => snapshots.push(snapshot),
      }),
    ).resume();
    expect(restarted.ok).toBe(false);
    if (!restarted.ok) expect(restarted.code).toBe("empty-response");
    expect(snapshots[0]).toMatchObject({
      currentId: "output",
      operation: { status: "idle" },
      uiLocale: "en",
    });
    expect(snapshots[0]!.revision).toBeGreaterThan(interrupted.snapshot.revision);
    expect(snapshots[0]!.steps.map((step) => [step.id, step.status])).toEqual([
      ["draft", "completed"],
      ["output", "in_progress"],
    ]);
    expect(snapshots[0]!.steps[1]).toMatchObject({
      note: "Checking output",
      progress: { unit: "section", completed: 2, total: 2 },
    });
    expect(snapshots[1]!.steps[1]!.note).toBe("Recovered after restart");
    expect(firstReopen.requests[0]!.body).toContain("Write and validate output");
    expect(firstReopen.requests[0]!.body).toContain("Continue the existing Timeline at step");
    const recovered = snapshots.at(-1)!;

    const secondReopen = scriptedFetch([
      toolRound([
        {
          id: "finalize",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const secondSnapshots: AiTimelineSnapshot[] = [];
    const finalized = await createAiDocumentAgentJob(
      jobPorts(secondReopen.fetchImpl, {
        databasePath,
        onTimeline: (snapshot) => secondSnapshots.push(snapshot),
      }),
    ).resume();
    expect(finalized.ok).toBe(true);
    if (!finalized.ok) return;
    expect(new TextDecoder().decode(finalized.bytes)).toBe("太阳");
    expect(secondSnapshots[0]!.operation).toEqual({ status: "idle" });
    expect(secondSnapshots[0]!.revision).toBe(recovered.revision);
    expect(secondSnapshots[0]!.steps).toEqual(recovered.steps);
    expect(secondReopen.requests[0]!.body).not.toContain("Create the translation plan");
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: confirmation precedes orphan reconciliation and a failed recovery write blocks dispatch", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const setupBoundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate and validate" }]),
      timelineActivateRound("work", {
        note: "Validating output",
        progress: { unit: "section", completed: 1, total: 1 },
      }),
      answerRound("done"),
    ]);
    const setup = await createAiDocumentAgentJob(
      jobPorts(setupBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(setup.ok).toBe(false);
    const interrupted = await interruptTimelineTask(databasePath, "validate-output", "work", {
      pendingRequest: true,
    });

    const declinedBoundary = scriptedFetch([answerRound("must not run")]);
    const declinedSnapshots: AiTimelineSnapshot[] = [];
    const declined = await createAiDocumentAgentJob(
      jobPorts(declinedBoundary.fetchImpl, {
        databasePath,
        onTimeline: (snapshot) => declinedSnapshots.push(snapshot),
      }),
    ).resume();
    expect(declined).toEqual({ ok: false, cancelled: false, code: "needs-confirmation" });
    expect(declinedBoundary.requests).toHaveLength(0);
    expect(declinedSnapshots[0]).toEqual(interrupted.snapshot);
    const unchanged = await timelineTask(databasePath);
    try {
      expect(unchanged.state.snapshot).toEqual(interrupted.snapshot);
      expect(unchanged.state.snapshot.operation).toMatchObject({ status: "running" });
    } finally {
      await unchanged.setup.close();
    }

    const failing = await openAgentStorage(databasePath);
    try {
      await ensureAiDocumentTables(failing.database);
      await failing.database.exec(
        "CREATE TRIGGER reject_ai_timeline_update BEFORE UPDATE ON agent_ai_timelines BEGIN SELECT RAISE(FAIL, 'timeline update blocked'); END;",
      );
    } finally {
      await failing.close();
    }
    const confirmBoundary = scriptedFetch([answerRound("must not run")]);
    const confirmSnapshots: AiTimelineSnapshot[] = [];
    const blocked = await createAiDocumentAgentJob(
      jobPorts(confirmBoundary.fetchImpl, {
        databasePath,
        onTimeline: (snapshot) => confirmSnapshots.push(snapshot),
      }),
    ).resume({ confirmUnknown: true });
    expect(blocked).toEqual({ ok: false, cancelled: false, code: "storage" });
    expect(confirmBoundary.requests).toHaveLength(0);
    expect(confirmSnapshots).toHaveLength(0);
    const stillRunning = await timelineTask(databasePath);
    try {
      expect(stillRunning.state.snapshot.operation).toMatchObject({ status: "running" });
    } finally {
      await stillRunning.setup.close();
    }
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: restores Typst rejection context and counts the next matching retry after reopen", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const pdf = decodeBase64(Q3_REPORT_PDF_BASE64);
    const ports = (
      fetchImpl: AiDocumentJobPorts["model"]["fetchImpl"],
      extra: Partial<AiDocumentJobPorts> = {},
    ) => jobPorts(fetchImpl, { databasePath, name: "Q3_Report.pdf", bytes: pdf, ...extra });
    const initialBoundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate and lay out the PDF" }]),
      timelineActivateRound("work"),
      toolRound([
        {
          id: "write-bad",
          name: "workspace_file",
          args: {
            path: "main.typ",
            content:
              '#set page(width: 360pt, height: 240pt)\n#set text(font: "Microsoft YaHei", size: 16pt)\n= 季度报告\n#let broken = )\n',
          },
        },
      ]),
      toolRound([
        { id: "compile-bad", name: "pdf_compile_typst", args: { entryPath: "main.typ" } },
      ]),
      answerRound("done"),
    ]);
    const initial = await createAiDocumentAgentJob(ports(initialBoundary.fetchImpl)).start();
    expect(initial.ok).toBe(false);
    if (!initial.ok) expect(initial.code).toBe("empty-response");

    const reopenedBoundary = scriptedFetch([
      toolRound([
        {
          id: "fix-typst",
          name: "workspace_file",
          args: { path: "main.typ", oldText: "#let broken = )", newText: "Translated summary." },
        },
      ]),
      toolRound([
        { id: "compile-good", name: "pdf_compile_typst", args: { entryPath: "main.typ" } },
      ]),
      answerRound("done"),
    ]);
    const snapshots: AiTimelineSnapshot[] = [];
    const events: AiDocumentExecutionEvent[] = [];
    const reopened = await createAiDocumentAgentJob(
      ports(reopenedBoundary.fetchImpl, {
        onTimeline: (snapshot) => snapshots.push(snapshot),
        onDocumentEvent: (event) => events.push(event),
      }),
    ).start();
    expect(reopened.ok).toBe(false);
    if (!reopened.ok) expect(reopened.code).toBe("empty-response");
    expect(snapshots[0]!.operation).toMatchObject({
      status: "rejected",
      operation: "compile",
      reason: "native",
    });
    expect(events[0]).toMatchObject({
      type: "workspace-write",
      target: "typst-source",
      correction: true,
    });
    expect(events.slice(1)).toMatchObject([
      { type: "operation-start", operation: "compile" },
      { type: "operation-succeeded", operation: "compile" },
    ]);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: restores a text output reference and persists retry counts across validation attempts", async () => {
  const longPath = "a".repeat(253) + ".txt";
  const databasePath = await tempDatabasePath();
  try {
    const open = (
      fetchImpl: AiDocumentJobPorts["model"]["fetchImpl"],
      extra: Partial<AiDocumentJobPorts> = {},
    ) => jobPorts(fetchImpl, { databasePath, ...extra });
    const firstBoundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate and validate text" }]),
      timelineActivateRound("work"),
      toolRound([
        { id: "write-blank", name: "workspace_file", args: { path: longPath, content: "   " } },
      ]),
      toolRound([
        {
          id: "finalize-blank",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: longPath } },
        },
      ]),
      answerRound("done"),
    ]);
    const first = await createAiDocumentAgentJob(open(firstBoundary.fetchImpl)).start();
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.code).toBe("invalid-output");

    const reopenedBoundary = scriptedFetch([
      toolRound([
        {
          id: "write-still-blank",
          name: "workspace_file",
          args: { path: longPath, content: "   " },
        },
      ]),
      toolRound([
        {
          id: "finalize-still-blank",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: longPath } },
        },
      ]),
      answerRound("done"),
    ]);
    const events: AiDocumentExecutionEvent[] = [];
    const snapshots: AiTimelineSnapshot[] = [];
    const second = await createAiDocumentAgentJob(
      open(reopenedBoundary.fetchImpl, {
        onDocumentEvent: (event) => events.push(event),
        onTimeline: (snapshot) => snapshots.push(snapshot),
      }),
    ).start();
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(snapshots[0]!.operation).toMatchObject({
      status: "rejected",
      operation: "validate-output",
      reason: "native",
      outputRef: longPath,
    });
    expect(
      snapshots[0]!.operation.status === "rejected" ? snapshots[0]!.operation.retries : null,
    ).toBeUndefined();
    expect(events[0]).toMatchObject({
      type: "workspace-write",
      target: "candidate-output",
      correction: true,
    });
    expect(events[1]).toMatchObject({
      type: "operation-start",
      operation: "validate-output",
    });
    expect(events[2]).toMatchObject({
      type: "operation-rejected",
      operation: "validate-output",
      reason: "native",
    });
    const fixture = await timelineTask(databasePath);
    try {
      expect(fixture.state.snapshot.operation).toMatchObject({
        status: "rejected",
        operation: "validate-output",
        reason: "native",
        retries: 1,
        outputRef: longPath,
      });
    } finally {
      await fixture.setup.close();
    }

    const finalBoundary = scriptedFetch([
      toolRound([
        { id: "write-good", name: "workspace_file", args: { path: longPath, content: "太阳" } },
      ]),
      toolRound([
        {
          id: "finalize-good",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: longPath } },
        },
      ]),
      answerRound("done"),
    ]);
    const finalEvents: AiDocumentExecutionEvent[] = [];
    const finalJob = await createAiDocumentAgentJob(
      open(finalBoundary.fetchImpl, {
        onDocumentEvent: (event) => finalEvents.push(event),
      }),
    ).start();
    expect(finalJob.ok).toBe(true);
    if (!finalJob.ok) return;
    expect(new TextDecoder().decode(finalJob.bytes)).toBe("太阳");
    expect(finalEvents.slice(0, 3)).toMatchObject([
      { type: "workspace-write", target: "candidate-output", correction: true },
      { type: "operation-start", operation: "validate-output" },
      { type: "operation-succeeded", operation: "validate-output" },
    ]);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: restores only the most recently rejected output before and after reopen", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const initialBoundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate and validate text" }]),
      timelineActivateRound("work"),
      toolRound([
        {
          id: "write-first-blank",
          name: "workspace_file",
          args: { path: "first.txt", content: "   " },
        },
      ]),
      toolRound([
        {
          id: "finalize-first-blank",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "first.txt" } },
        },
      ]),
      toolRound([
        {
          id: "write-second-blank",
          name: "workspace_file",
          args: { path: "second.txt", content: "   " },
        },
      ]),
      toolRound([
        {
          id: "finalize-second-blank",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "second.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const first = await createAiDocumentAgentJob(
      jobPorts(initialBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(first.ok).toBe(false);
    const fixture = await timelineTask(databasePath);
    try {
      expect(fixture.state.snapshot.operation).toMatchObject({
        status: "rejected",
        operation: "validate-output",
        reason: "native",
        outputRef: "second.txt",
        retries: 1,
      });
    } finally {
      await fixture.setup.close();
    }

    const reopenedBoundary = scriptedFetch([
      toolRound([
        {
          id: "write-first-good",
          name: "workspace_file",
          args: { path: "first.txt", content: "第一" },
        },
      ]),
      toolRound([
        {
          id: "write-glossary",
          name: "workspace_file",
          args: { path: "glossary.json", content: "{}" },
        },
      ]),
      toolRound([
        {
          id: "write-second-good",
          name: "workspace_file",
          args: { path: "second.txt", content: "第二" },
        },
      ]),
      toolRound([
        {
          id: "finalize-second-good",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "second.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const events: AiDocumentExecutionEvent[] = [];
    const reopened = await createAiDocumentAgentJob(
      jobPorts(reopenedBoundary.fetchImpl, {
        databasePath,
        onDocumentEvent: (event) => events.push(event),
      }),
    ).start();
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(new TextDecoder().decode(reopened.bytes)).toBe("第二");
    const writes = events.filter(
      (event): event is Extract<AiDocumentExecutionEvent, { type: "workspace-write" }> =>
        event.type === "workspace-write",
    );
    expect(writes.map((event) => [event.target, event.correction])).toEqual([
      ["candidate-output", false],
      ["other", false],
      ["candidate-output", true],
    ]);
    expect(reopenedBoundary.requests).toHaveLength(5);
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: releases an interrupted retry with its prior rejection and count, and preserves legacy counts", async () => {
  const databasePath = await tempDatabasePath();
  try {
    const initialBoundary = scriptedFetch([
      timelineCreateRound([{ id: "work", title: "Translate and validate text" }]),
      timelineActivateRound("work"),
      toolRound([
        { id: "write-blank", name: "workspace_file", args: { path: "out.txt", content: "   " } },
      ]),
      toolRound([
        {
          id: "finalize-blank",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const first = await createAiDocumentAgentJob(
      jobPorts(initialBoundary.fetchImpl, { databasePath }),
    ).start();
    expect(first.ok).toBe(false);
    const fixture = await timelineTask(databasePath);
    let running: AiTimelineState;
    let legacy: AiTimelineState;
    try {
      let state = fixture.state;
      for (let attempt = 0; attempt < 1; attempt += 1) {
        const started = beginTimelineOperation(state, "validate-output", "work");
        if (!started) throw new Error("retry fixture missing");
        state = rejectTimelineOperation(started, "validate-output", "work", "native", {
          outputRef: "out.txt",
        })!;
      }
      running = beginTimelineOperation(state, "validate-output", "work")!;
      expect(running.snapshot.operation).toMatchObject({
        status: "running",
        retries: 2,
        priorReason: "native",
        outputRef: "out.txt",
      });
      await saveAiTimelineState(fixture.setup.database, fixture.taskId, running);
      const raw = JSON.parse(JSON.stringify(running));
      delete raw.snapshot.operation.priorReason;
      legacy = parseTimelineState(raw)!;
      expect(legacy.snapshot.operation).toMatchObject({
        status: "running",
        retries: 2,
        outputRef: "out.txt",
      });
      await saveAiTimelineState(fixture.setup.database, fixture.taskId, legacy);
    } finally {
      await fixture.setup.close();
    }

    const legacyBoundary = scriptedFetch([
      toolRound([
        { id: "write-legacy", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
      ]),
      toolRound([
        {
          id: "finalize-legacy",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const legacyEvents: AiDocumentExecutionEvent[] = [];
    const legacySnapshots: AiTimelineSnapshot[] = [];
    const legacyJob = await createAiDocumentAgentJob(
      jobPorts(legacyBoundary.fetchImpl, {
        databasePath,
        onDocumentEvent: (event) => legacyEvents.push(event),
        onTimeline: (snapshot) => legacySnapshots.push(snapshot),
      }),
    ).resume();
    expect(legacyJob.ok).toBe(true);
    if (!legacyJob.ok) return;
    expect(legacySnapshots[0]!.operation).toMatchObject({
      status: "idle",
      carry: { operation: "validate-output", stepId: "work", retries: 2, outputRef: "out.txt" },
    });
    expect(legacyEvents[0]).toMatchObject({ type: "workspace-write", correction: false });
    const legacyStart = legacyEvents.find((event) => event.type === "operation-start");
    expect(legacyStart).toMatchObject({ operation: "validate-output", retries: 3 });
    expect(legacyEvents.some((event) => event.type === "operation-succeeded")).toBe(true);

    const restoredFixture = await timelineTask(databasePath);
    try {
      await restoredFixture.setup.database.run(
        "UPDATE agent_ai_document_tasks SET status = 'failed', final_output_ref = NULL WHERE task_id = ?1",
        restoredFixture.taskId,
      );
      await saveAiTimelineState(restoredFixture.setup.database, restoredFixture.taskId, running);
    } finally {
      await restoredFixture.setup.close();
    }
    const editBoundary = scriptedFetch([
      toolRound([
        { id: "write-fix", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
      ]),
      answerRound("done"),
    ]);
    const editEvents: AiDocumentExecutionEvent[] = [];
    const editSnapshots: AiTimelineSnapshot[] = [];
    const editJob = await createAiDocumentAgentJob(
      jobPorts(editBoundary.fetchImpl, {
        databasePath,
        onDocumentEvent: (event) => editEvents.push(event),
        onTimeline: (snapshot) => editSnapshots.push(snapshot),
      }),
    ).resume();
    expect(editJob.ok).toBe(false);
    expect(editSnapshots[0]!.operation).toMatchObject({
      status: "rejected",
      reason: "native",
      retries: 2,
      outputRef: "out.txt",
    });
    expect(editEvents[0]).toMatchObject({
      type: "workspace-write",
      target: "candidate-output",
      correction: true,
    });
    const afterEdit = await timelineTask(databasePath);
    try {
      expect(afterEdit.state.snapshot.operation).toMatchObject({
        status: "rejected",
        reason: "native",
        retries: 2,
        outputRef: "out.txt",
      });
    } finally {
      await afterEdit.setup.close();
    }

    const finishBoundary = scriptedFetch([
      toolRound([
        {
          id: "finalize-fix",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
      answerRound("done"),
    ]);
    const finishEvents: AiDocumentExecutionEvent[] = [];
    const finishSnapshots: AiTimelineSnapshot[] = [];
    const finishJob = await createAiDocumentAgentJob(
      jobPorts(finishBoundary.fetchImpl, {
        databasePath,
        onDocumentEvent: (event) => finishEvents.push(event),
        onTimeline: (snapshot) => finishSnapshots.push(snapshot),
      }),
    ).resume();
    expect(finishJob.ok).toBe(true);
    expect(finishSnapshots[0]!.operation).toMatchObject({
      status: "rejected",
      reason: "native",
      retries: 2,
      outputRef: "out.txt",
    });
    const finishStart = finishEvents.find((event) => event.type === "operation-start");
    expect(finishStart).toMatchObject({ operation: "validate-output", retries: 3 });
    expect(finishSnapshots.at(-1)!.operation).toEqual({ status: "idle" });
  } finally {
    await removeDatabase(databasePath);
  }
});

test("ai document job: restores interrupted nonfinal Office and PDF operations through Start and Resume", async () => {
  for (const input of [
    {
      name: "letter.docx",
      bytes: decodeBase64(LETTER_DOCX_BASE64),
      operation: "apply-edits" as const,
      resume: false,
    },
    {
      name: "Q3_Report.pdf",
      bytes: decodeBase64(Q3_REPORT_PDF_BASE64),
      operation: "compile" as const,
      resume: true,
    },
  ]) {
    const databasePath = await tempDatabasePath();
    try {
      const initialBoundary = scriptedFetch([
        timelineCreateRound([
          { id: "work", title: "Translate and format the document" },
          { id: "output", title: "Publish the translated file" },
        ]),
        timelineActivateRound("work", { note: "Producing translated output" }),
        answerRound("done"),
      ]);
      const first = await createAiDocumentAgentJob(
        jobPorts(initialBoundary.fetchImpl, {
          databasePath,
          name: input.name,
          bytes: input.bytes,
        }),
      ).start();
      expect(first.ok).toBe(false);
      await interruptTimelineTask(databasePath, input.operation, "work");
      const reopenedBoundary = scriptedFetch([
        timelineCompleteRound("work"),
        timelineActivateRound("output"),
        answerRound("done"),
      ]);
      const snapshots: AiTimelineSnapshot[] = [];
      const job = createAiDocumentAgentJob(
        jobPorts(reopenedBoundary.fetchImpl, {
          databasePath,
          name: input.name,
          bytes: input.bytes,
          onTimeline: (snapshot) => snapshots.push(snapshot),
        }),
      );
      const reopened = input.resume ? await job.resume() : await job.start();
      expect(reopened.ok).toBe(false);
      if (!reopened.ok) expect(reopened.code).toBe("empty-response");
      expect(snapshots[0]!.operation).toEqual({ status: "idle" });
      expect(snapshots[0]!.currentId).toBe("work");
      expect(snapshots.at(-1)!.steps.map((step) => step.status)).toEqual([
        "completed",
        "in_progress",
      ]);
      expect(reopenedBoundary.requests).toHaveLength(3);
      expect(reopenedBoundary.requests[0]!.body).toContain(
        "Continue the existing Timeline at step",
      );
      for (const request of reopenedBoundary.requests) {
        expect(request.body).not.toContain("Create the translation plan");
      }
    } finally {
      await removeDatabase(databasePath);
    }
  }
});
