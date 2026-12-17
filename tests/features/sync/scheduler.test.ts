import { expect, test } from "nsh/test";
import type { ConfigurationCommittedEvent } from "../../../src/framework/configuration-access";
import {
  startSync,
  type SyncSchedulerOutcome,
  type SyncSchedulerPorts,
} from "../../../src/features/sync/scheduler";

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const settle = async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  };
  return {
    now: () => now,
    schedule: (callback: () => void, delayMs: number) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: now + Math.max(0, delayMs), callback });
      return id;
    },
    cancel: (id: number) => {
      timers.delete(id);
    },
    pendingCount: () => timers.size,
    advance: async (milliseconds: number) => {
      const target = now + milliseconds;
      for (;;) {
        await settle();
        let next: [number, { at: number; callback: () => void }] | null = null;
        for (const entry of timers) {
          if (entry[1].at <= target && (next === null || entry[1].at < next[1].at)) next = entry;
        }
        if (next === null) break;
        now = Math.max(now, next[1].at);
        timers.delete(next[0]);
        next[1].callback();
      }
      now = target;
      await settle();
    },
  };
}

function harness(outcomes: SyncSchedulerOutcome[] = []) {
  const timers = fakeTimers();
  const calls: string[] = [];
  const listeners = new Set<(event: ConfigurationCommittedEvent) => void>();
  let refreshCalls = 0;
  const ports: SyncSchedulerPorts = {
    now: timers.now,
    schedule: timers.schedule,
    cancel: timers.cancel,
    subscribeConfiguration: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sync: async (trigger) => {
      calls.push(trigger);
      return outcomes.shift() ?? { status: "ok" };
    },
    refreshAuthorization: async () => {
      refreshCalls += 1;
    },
    random: () => 0.5,
  };
  return {
    timers,
    calls,
    ports,
    listeners,
    refreshCalls: () => refreshCalls,
  };
}

test("sync scheduler: three commits in a burst produce one comparison, not queued uploads", async () => {
  const h = harness();
  const scheduler = startSync(h.ports);
  await h.timers.advance(0);
  expect(h.calls).toEqual(["startup"]);
  for (let index = 0; index < 3; index += 1) {
    await h.timers.advance(1000);
    for (const listener of h.listeners) listener({ owner: "general", credentialOnly: false });
  }
  await h.timers.advance(4000);
  expect(h.calls).toEqual(["startup"]);
  await h.timers.advance(1000);
  expect(h.calls).toEqual(["startup", "configuration"]);
  await h.timers.advance(60_000);
  expect(h.calls).toEqual(["startup", "configuration"]);
  scheduler.stop();
});

test("sync scheduler: secret-only commits are ignored without credential sync and stop cancels timers", async () => {
  const h = harness();
  const scheduler = startSync(h.ports, { includeCredentials: false });
  await h.timers.advance(0);
  for (const listener of h.listeners) listener({ owner: "models", credentialOnly: true });
  await h.timers.advance(60_000);
  expect(h.calls).toEqual(["startup"]);
  for (const listener of h.listeners) listener({ owner: "models", credentialOnly: false });
  scheduler.stop();
  await h.timers.advance(60_000);
  expect(h.calls).toEqual(["startup"]);
  expect(h.listeners.size).toBe(0);
});

test("sync scheduler: 401 refreshes once, retries are capped, pause stops automation until resume", async () => {
  const h = harness([
    { status: "retryable", unauthorized: true },
    { status: "retryable" },
    { status: "retryable" },
    { status: "ok" },
  ]);
  const scheduler = startSync(h.ports, { maxRetries: 1 });
  await h.timers.advance(0);
  expect(h.refreshCalls()).toBe(1);
  await h.timers.advance(60_000);
  expect(h.calls).toEqual(["startup", "retry", "retry"]);
  expect(h.timers.pendingCount()).toBe(0);
  await h.timers.advance(10 * 60_000);
  expect(h.calls).toHaveLength(3);
  scheduler.resume();
  await h.timers.advance(0);
  expect(h.calls.at(-1)).toBe("startup");
  scheduler.stop();
});

test("sync scheduler: a conflict pause stops intervals and foreground does not bypass the minimum gap", async () => {
  const h = harness([{ status: "ok" }, { status: "paused", reason: "conflict" }]);
  const scheduler = startSync(h.ports);
  await h.timers.advance(0);
  scheduler.foreground();
  await h.timers.advance(0);
  expect(h.calls).toEqual(["startup"]);
  for (const listener of h.listeners) listener({ owner: "translation", credentialOnly: false });
  await h.timers.advance(5_000);
  expect(h.calls).toEqual(["startup", "configuration"]);
  await h.timers.advance(20 * 60_000);
  expect(h.calls).toHaveLength(2);
  await h.timers.advance(60_000);
  scheduler.foreground();
  await h.timers.advance(0);
  expect(h.calls).toHaveLength(2);
  scheduler.stop();
});

test("sync scheduler: credential-only commits schedule sync with keys enabled and pause on review", async () => {
  const h = harness([{ status: "ok" }, { status: "paused", reason: "credential_review_required" }]);
  const scheduler = startSync(h.ports, { includeCredentials: true });
  await h.timers.advance(0);
  expect(h.calls).toEqual(["startup"]);
  for (const listener of h.listeners) listener({ owner: "models", credentialOnly: true });
  await h.timers.advance(5_000);
  expect(h.calls).toEqual(["startup", "configuration"]);
  for (const listener of h.listeners) listener({ owner: "general", credentialOnly: false });
  await h.timers.advance(20 * 60_000);
  expect(h.calls).toEqual(["startup", "configuration"]);
  scheduler.resume();
  await h.timers.advance(0);
  for (const listener of h.listeners) listener({ owner: "general", credentialOnly: false });
  await h.timers.advance(5_000);
  expect(h.calls).toEqual(["startup", "configuration", "startup", "configuration"]);
  scheduler.stop();
});
