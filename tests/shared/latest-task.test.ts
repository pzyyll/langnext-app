import { expect, test } from "nsh/test";
import { createLatestTask, type LatestTaskRun } from "../../src/shared/latest-task";

test("latest task: starting a replacement aborts and stales the previous run", () => {
  const task = createLatestTask();
  const first = task.start();
  let firstAborts = 0;
  first.signal.addEventListener("abort", () => {
    firstAborts += 1;
  });
  const second = task.start();

  expect(first.signal.aborted).toBe(true);
  expect(first.isCurrent()).toBe(false);
  expect(firstAborts).toBe(1);
  expect(second.signal.aborted).toBe(false);
  expect(second.isCurrent()).toBe(true);

  task.cancel();
  expect(second.signal.aborted).toBe(true);
  expect(second.isCurrent()).toBe(false);

  const other = createLatestTask();
  const otherRun = other.start();
  expect(otherRun.isCurrent()).toBe(true);
  expect(otherRun.signal.aborted).toBe(false);
  expect(first.isCurrent()).toBe(false);
});

test("latest task: finishing twice releases only its own slot and never aborts it", () => {
  const task = createLatestTask();
  const run = task.start();
  let aborts = 0;
  run.signal.addEventListener("abort", () => {
    aborts += 1;
  });

  run.finish();
  expect(run.isCurrent()).toBe(false);
  run.finish();
  task.cancel();
  expect(aborts).toBe(0);
  expect(run.signal.aborted).toBe(false);
});

test("latest task: an old finish does not clear the replacement", () => {
  const task = createLatestTask();
  const first = task.start();
  const second = task.start();
  first.finish();
  expect(second.isCurrent()).toBe(true);
  expect(second.signal.aborted).toBe(false);
  task.cancel();
  expect(second.isCurrent()).toBe(false);
  expect(second.signal.aborted).toBe(true);
});

test("latest task: synchronous abort listeners observe the updated slot", () => {
  const task = createLatestTask();
  const first = task.start();
  let startedFromListener: LatestTaskRun | null = null;
  first.signal.addEventListener("abort", () => {
    startedFromListener = task.start();
  });
  const second = task.start();
  expect(startedFromListener).not.toBeNull();
  expect(second.isCurrent()).toBe(false);
  expect(startedFromListener!.isCurrent()).toBe(true);

  const current = startedFromListener!;
  let afterCancel: LatestTaskRun | null = null;
  current.signal.addEventListener("abort", () => {
    afterCancel = task.start();
  });
  task.cancel();
  expect(current.isCurrent()).toBe(false);
  expect(afterCancel).not.toBeNull();
  expect(afterCancel!.isCurrent()).toBe(true);
  expect(afterCancel!.signal.aborted).toBe(false);
});
