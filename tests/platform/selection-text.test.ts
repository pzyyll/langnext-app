import { expect, test } from "nsh/test";
import {
  canReadSelectionText,
  readSelectionRetrying,
  type SelectionTextRead,
} from "../../src/platform/selection-text";

/** Reads `answers` in order, keeping the last one, and records each read and wait. */
function scripted(...answers: SelectionTextRead[]) {
  const reads: SelectionTextRead[] = [];
  const waits: number[] = [];
  return {
    reads,
    waits,
    read: () => {
      const answer = answers[Math.min(reads.length, answers.length - 1)]!;
      reads.push(answer);
      return Promise.resolve(answer);
    },
    wait: (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
}

test("selection read: a provider without an answer is asked once more", async () => {
  const script = scripted({ status: "unavailable" }, { status: "selected", text: "word" });

  expect(await readSelectionRetrying(script.read, script.wait)).toEqual({
    status: "selected",
    text: "word",
  });
  expect(script.reads).toHaveLength(2);
  expect(script.waits).toHaveLength(1);
});

test("selection read: an empty selection is asked once more", async () => {
  const script = scripted({ status: "noSelection" }, { status: "selected", text: "word" });

  expect(await readSelectionRetrying(script.read, script.wait)).toEqual({
    status: "selected",
    text: "word",
  });
  expect(script.reads).toHaveLength(2);
});

test("selection read: two answers without text end at the second one", async () => {
  const script = scripted({ status: "unavailable" }, { status: "noSelection" });

  expect(await readSelectionRetrying(script.read, script.wait)).toEqual({
    status: "noSelection",
  });
  expect(script.reads).toHaveLength(2);
  expect(script.waits).toHaveLength(1);
});

test("selection read: text or a lost target never waits for a repeat", async () => {
  const selected = scripted({ status: "selected", text: "word" });
  expect(await readSelectionRetrying(selected.read, selected.wait)).toEqual({
    status: "selected",
    text: "word",
  });
  expect(selected.reads).toHaveLength(1);
  expect(selected.waits).toHaveLength(0);

  const stale = scripted({ status: "stale" });
  expect(await readSelectionRetrying(stale.read, stale.wait)).toEqual({ status: "stale" });
  expect(stale.reads).toHaveLength(1);
  expect(stale.waits).toHaveLength(0);
});

test("selection read: the desktops that read a foreground selection offer it", () => {
  expect(canReadSelectionText("windows")).toBe(true);
  expect(canReadSelectionText("macos")).toBe(true);
  expect(canReadSelectionText("linux")).toBe(false);
  expect(canReadSelectionText("ios")).toBe(false);
  expect(canReadSelectionText("web")).toBe(false);
});
