import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTask } from "@earendil-works/pi-durable";
import { parseStreamingJson } from "@earendil-works/pi-ai/utils/json-parse";
import { uuidv7 } from "@earendil-works/pi-ai/utils/uuid";
import { expect, test } from "nsh/test";
import { openAgentSession } from "../../../src/modules/agent/session";

type SleepState = { phase: "wait" } | { phase: "deliver" };

/** Wakes through the host timer once, then commits a terminal receipt. */
const SleepTask = defineTask<null, SleepState, null>({
  name: "agent-session-test.sleep",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (_task, runtime, context) =>
      runtime.sleepUntil(runtime.now() + 5, { phase: "deliver" }, context),
    deliver: (_task, runtime, context) =>
      runtime.commit(
        () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
        context,
      ),
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

test("agent session: opens, creates the root conversation, resumes and closes", async () => {
  const first = await openAgentSession();
  const root = await first.root();
  expect(root.id).toBe(1);
  first.resume();
  expect(first.harness.wake().active).toBe(false);

  await first.close();
  await expect(first.closed).resolves.toEqual({ kind: "closed" });
  await first.close();

  const second = await openAgentSession();
  expect(second.harness).not.toBe(first.harness);
  const secondRoot = await second.root();
  expect(secondRoot.id).toBe(root.id);
  await second.close();
});

test("agent session: an already-cancelled signal rejects before opening storage", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(openAgentSession({ signal: controller.signal })).rejects.toThrow(
    "Agent session cancelled",
  );
});

test("agent session: a sleeping task wakes through the host timer", async () => {
  const registry = createRegistry();
  registry.install(defineExtension({ name: "agent-session-test", tasks: [SleepTask] }));
  const session = await openAgentSession({ registry });
  try {
    const root = await session.root();
    const taskId = await session.harness.commit(
      (tx) =>
        tx.createTask(SleepTask, null, {
          ownership: { kind: "conversation" },
          conversationId: root.id,
        }),
      BACKGROUND_CONTEXT,
    );
    session.resume();
    const settled = await session.harness.waitForTask(taskId, BACKGROUND_CONTEXT);
    expect(settled.state.status).toBe("terminal");
    if (settled.state.status !== "terminal") throw new Error("task did not settle");
    expect(settled.state.outcome.status).toBe("completed");
  } finally {
    await session.close();
  }
});

test("agent session: installs a macrotask hop when the NSH host lacks setImmediate and MessageChannel", async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const savedImmediate = globals.setImmediate;
  const savedChannel = globals.MessageChannel;
  const hadImmediate = Object.prototype.hasOwnProperty.call(globals, "setImmediate");
  const hadChannel = Object.prototype.hasOwnProperty.call(globals, "MessageChannel");
  globals.setImmediate = undefined;
  globals.MessageChannel = undefined;
  let session: Awaited<ReturnType<typeof openAgentSession>> | null = null;
  try {
    session = await openAgentSession();
    expect(typeof globals.setImmediate).toBe("function");
    const ticked = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 250);
      (globals.setImmediate as (callback: () => void) => void)(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    expect(ticked).toBe(true);
    const root = await session.root();
    expect(root.id).toBe(1);
  } finally {
    await session?.close();
    if (hadImmediate) globals.setImmediate = savedImmediate;
    else Reflect.deleteProperty(globals, "setImmediate");
    if (hadChannel) globals.MessageChannel = savedChannel;
    else Reflect.deleteProperty(globals, "MessageChannel");
  }
});

test("agent host: pi parses partial JSON and generates UUIDv7 on the NSH runtime", () => {
  expect(parseStreamingJson('{"segments": [1, 2')).toEqual({ segments: [1, 2] });
  const first = uuidv7();
  const second = uuidv7();
  expect(first.length).toBe(36);
  expect(first).not.toBe(second);
  expect(second > first).toBe(true);
});
