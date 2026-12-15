/** One replaceable asynchronous operation owned by a session. */
export interface LatestTaskRun {
  /** Aborted when a newer run replaces this one or the owner cancels. */
  readonly signal: AbortSignal;
  /** True while this run owns the slot and has not finished. */
  isCurrent(): boolean;
  /** Releases the slot when this run still owns it; safe to call more than once. */
  finish(): void;
}

/** One small task slot: only the newest run may publish results. */
export interface LatestTask {
  start(): LatestTaskRun;
  cancel(): void;
}

/**
 * Creates one replaceable-run slot. Starting installs the new controller before aborting
 * the previous one, and cancelling detaches the current controller before notifying its
 * listeners, so synchronous abort listeners always observe the updated slot.
 */
export function createLatestTask(): LatestTask {
  let current: { controller: AbortController; token: object } | null = null;

  return {
    start() {
      const previous = current;
      const token = {};
      const controller = new AbortController();
      current = { controller, token };
      previous?.controller.abort();

      let finished = false;
      return {
        signal: controller.signal,
        isCurrent: () => !finished && current?.token === token,
        finish: () => {
          if (finished) return;
          finished = true;
          if (current?.token === token) current = null;
        },
      };
    },
    cancel() {
      const previous = current;
      if (previous === null) return;
      current = null;
      previous.controller.abort();
    },
  };
}
