import { expect, test } from "nsh/test";
import { runChain, type ChainStepOutcome } from "../../../src/framework/integrations/chain";

const retryAll = { continueOn: (_failure: string) => true };

function done<T>(value: T): ChainStepOutcome<T, string> {
  return { kind: "done", value };
}

test("chain: the first done stops the chain", async () => {
  const calls: string[] = [];
  const outcome = await runChain<string, string, string>(
    ["a", "b", "c"],
    async (entry) => {
      calls.push(entry);
      return done(entry);
    },
    retryAll,
  );

  expect(outcome).toEqual({ kind: "done", value: "a" });
  expect(calls).toEqual(["a"]);
});

test("chain: a cancelled step stops immediately", async () => {
  const calls: string[] = [];
  const outcome = await runChain<string, string, string>(
    ["a", "b"],
    async (entry) => {
      calls.push(entry);
      return { kind: "cancelled" };
    },
    retryAll,
  );

  expect(outcome).toEqual({ kind: "cancelled" });
  expect(calls).toEqual(["a"]);
});

test("chain: an aborted signal stops before any step", async () => {
  const controller = new AbortController();
  controller.abort();
  const calls: string[] = [];
  const outcome = await runChain<string, string, string>(
    ["a", "b"],
    async (entry) => {
      calls.push(entry);
      return done(entry);
    },
    retryAll,
    controller.signal,
  );

  expect(outcome).toEqual({ kind: "cancelled" });
  expect(calls).toEqual([]);
});

test("chain: unavailable skips to the next step", async () => {
  const outcome = await runChain<string, string, string>(
    ["a", "b"],
    async (entry) => (entry === "a" ? { kind: "unavailable", reason: "ineligible" } : done(entry)),
    retryAll,
  );

  expect(outcome).toEqual({ kind: "done", value: "b" });
});

test("chain: all unavailable reports the first reason", async () => {
  const outcome = await runChain<string, string, string>(
    ["a", "b"],
    async (entry) => ({ kind: "unavailable", reason: `${entry}-reason` }),
    retryAll,
  );

  expect(outcome).toEqual({ kind: "unavailable", reason: "a-reason" });
});

test("chain: a retryable failure continues to the next step", async () => {
  const outcome = await runChain<string, string, string>(
    ["a", "b"],
    async (entry) => (entry === "a" ? { kind: "failed", failure: "network" } : done(entry)),
    retryAll,
  );

  expect(outcome).toEqual({ kind: "done", value: "b" });
});

test("chain: an exhausted retryable failure returns the last failure", async () => {
  const outcome = await runChain<string, string, string>(
    ["a", "b", "c"],
    async (entry) =>
      entry === "a"
        ? { kind: "unavailable", reason: "ineligible" }
        : entry === "b"
          ? { kind: "failed", failure: "network" }
          : { kind: "failed", failure: "quota" },
    retryAll,
  );

  expect(outcome).toEqual({ kind: "failed", failure: "quota" });
});

test("chain: a non-retryable failure stops immediately", async () => {
  const calls: string[] = [];
  const outcome = await runChain<string, string, string>(
    ["a", "b"],
    async (entry) => {
      calls.push(entry);
      return { kind: "failed", failure: "auth" };
    },
    { continueOn: () => false },
  );

  expect(outcome).toEqual({ kind: "failed", failure: "auth" });
  expect(calls).toEqual(["a"]);
});

test("chain: a non-hit done value falls through and a later hit wins", async () => {
  const calls: string[] = [];
  const outcome = await runChain<string, string, string>(
    ["miss", "second-miss", "hit"],
    async (entry) => {
      calls.push(entry);
      return done(entry);
    },
    { continueOn: () => true, continueOnValue: (value) => value === "hit" },
  );

  expect(outcome).toEqual({ kind: "done", value: "hit" });
  expect(calls).toEqual(["miss", "second-miss", "hit"]);
});

test("chain: all non-hit done values report the first miss", async () => {
  const outcome = await runChain<string, string, string>(
    ["first", "second"],
    async (entry) => done(entry),
    { continueOn: () => true, continueOnValue: () => false },
  );

  expect(outcome).toEqual({ kind: "miss", value: "first" });
});

test("chain: a retryable failure after a miss continues and the last failure wins", async () => {
  const outcome = await runChain<string, string, string>(
    ["miss", "network", "quota"],
    async (entry) =>
      entry === "miss"
        ? done(entry)
        : { kind: "failed", failure: entry === "network" ? "network" : "quota" },
    { continueOn: () => true, continueOnValue: () => false },
  );

  expect(outcome).toEqual({ kind: "failed", failure: "quota" });
});

test("chain: a non-retryable failure returns immediately after a miss", async () => {
  const calls: string[] = [];
  const outcome = await runChain<string, string, string>(
    ["miss", "auth", "never"],
    async (entry) => {
      calls.push(entry);
      return entry === "miss" ? done(entry) : { kind: "failed", failure: "auth" };
    },
    { continueOn: () => false, continueOnValue: () => false },
  );

  expect(outcome).toEqual({ kind: "failed", failure: "auth" });
  expect(calls).toEqual(["miss", "auth"]);
});

test("chain: a miss wins over unavailable entries", async () => {
  const outcome = await runChain<string, string, string>(
    ["skip", "miss"],
    async (entry) =>
      entry === "skip" ? { kind: "unavailable", reason: "ineligible" } : done(entry),
    { continueOn: () => true, continueOnValue: () => false },
  );

  expect(outcome).toEqual({ kind: "miss", value: "miss" });
});

test("chain: cancellation wins over a remembered miss", async () => {
  const calls: string[] = [];
  const outcome = await runChain<string, string, string>(
    ["miss", "cancel", "never"],
    async (entry) => {
      calls.push(entry);
      return entry === "miss" ? done(entry) : { kind: "cancelled" };
    },
    { continueOn: () => true, continueOnValue: () => false },
  );

  expect(outcome).toEqual({ kind: "cancelled" });
  expect(calls).toEqual(["miss", "cancel"]);
});
