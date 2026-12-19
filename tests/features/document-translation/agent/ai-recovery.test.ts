import { expect, test } from "nsh/test";
import fs from "fs/promises";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import type { HttpResponseLike } from "../../../../src/services/http";
import type { LanguageId } from "../../../../src/framework/languages";
import {
  createAiDocumentAgentJob,
  type AiDocumentAgentJob,
  type AiDocumentJobPorts,
  type AiTimelineSnapshot,
} from "../../../../src/features/document-translation/agent/ai-job";
import { ensureAiDocumentTables } from "../../../../src/features/document-translation/agent/ai-store";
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
