import type { ConfigurationCommittedEvent } from "../../framework/configuration-access";

export type SyncSchedulerTrigger =
  | "startup"
  | "configuration"
  | "foreground"
  | "interval"
  | "connectivity"
  | "retry";

export type SyncSchedulerOutcome =
  | { status: "ok" }
  | { status: "paused"; reason: string }
  | { status: "retryable"; reason?: string; unauthorized?: boolean; retryAfterMs?: number };

export interface SyncSchedulerPorts {
  now(): number;
  schedule(callback: () => void, delayMs: number): number;
  cancel(handle: number): void;
  subscribeConfiguration(listener: (event: ConfigurationCommittedEvent) => void): () => void;
  sync(trigger: SyncSchedulerTrigger): Promise<SyncSchedulerOutcome>;
  refreshAuthorization?(): Promise<void>;
  random?(): number;
}

export interface SyncSchedulerOptions {
  debounceMs?: number;
  intervalMs?: number;
  foregroundMinMs?: number;
  maxRetries?: number;
  includeCredentials?: boolean;
}

export interface SyncScheduler {
  request(trigger: SyncSchedulerTrigger): void;
  foreground(): void;
  resume(): void;
  stop(): void;
}

const DEFAULTS = {
  debounceMs: 5_000,
  intervalMs: 15 * 60 * 1000,
  foregroundMinMs: 60_000,
  maxRetries: 5,
  includeCredentials: false,
} as const;

function retryDelay(retries: number, random: () => number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    return retryAfterMs;
  }
  const base = Math.min(30_000 * 2 ** Math.max(0, retries - 1), 15 * 60 * 1000);
  return Math.round(base + base * 0.25 * (random() * 2 - 1));
}

/**
 * One app-bound scheduler: a single debounced timer coalesces commit bursts, intervals and
 * foreground opportunities. A forbidden/conflict result pauses automation until resume().
 */
export function startSync(
  ports: SyncSchedulerPorts,
  options: SyncSchedulerOptions = {},
): SyncScheduler {
  const settings = { ...DEFAULTS, ...options };
  const random = ports.random ?? Math.random;
  let stopped = false;
  let paused = false;
  let running = false;
  let queued = false;
  let pending: number | null = null;
  let retries = 0;
  let refreshedUnauthorized = false;
  let lastFinishedAt = Number.NEGATIVE_INFINITY;

  const clearPending = () => {
    if (pending !== null) {
      ports.cancel(pending);
      pending = null;
    }
  };

  const scheduler: SyncScheduler = {
    request(trigger) {
      if (stopped || paused) return;
      if (running) {
        queued = true;
        return;
      }
      clearPending();
      const delay =
        trigger === "configuration"
          ? settings.debounceMs
          : trigger === "interval"
            ? settings.intervalMs
            : 0;
      pending = ports.schedule(() => {
        pending = null;
        void run(trigger);
      }, delay);
    },
    foreground() {
      if (stopped || paused) return;
      if (ports.now() - lastFinishedAt >= settings.foregroundMinMs) scheduler.request("foreground");
    },
    resume() {
      if (stopped || !paused) return;
      paused = false;
      retries = 0;
      refreshedUnauthorized = false;
      scheduler.request("startup");
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearPending();
      unsubscribe();
    },
  };

  const run = async (trigger: SyncSchedulerTrigger) => {
    if (stopped || paused || running) return;
    running = true;
    let outcome: SyncSchedulerOutcome;
    try {
      outcome = await ports.sync(trigger);
    } catch {
      outcome = { status: "retryable", reason: "request_failed" };
    }
    running = false;
    if (stopped) return;
    if (outcome.status === "ok") {
      retries = 0;
      refreshedUnauthorized = false;
      lastFinishedAt = ports.now();
      if (queued) {
        queued = false;
        scheduler.request("configuration");
      } else {
        scheduler.request("interval");
      }
      return;
    }
    if (outcome.status === "paused") {
      paused = true;
      queued = false;
      return;
    }
    if (
      outcome.unauthorized === true &&
      !refreshedUnauthorized &&
      ports.refreshAuthorization !== undefined
    ) {
      refreshedUnauthorized = true;
      try {
        await ports.refreshAuthorization();
      } catch {
        paused = true;
        queued = false;
        return;
      }
      if (!stopped) scheduler.request("retry");
      return;
    }
    if (retries >= settings.maxRetries) {
      paused = true;
      queued = false;
      return;
    }
    retries += 1;
    queued = false;
    const delay = retryDelay(retries, random, outcome.retryAfterMs);
    clearPending();
    pending = ports.schedule(() => {
      pending = null;
      void run("retry");
    }, delay);
  };

  const unsubscribe = ports.subscribeConfiguration((event) => {
    if (event.credentialOnly && !settings.includeCredentials) return;
    scheduler.request("configuration");
  });

  // A startup check is part of the app-bound lifetime, not a Settings mount.
  scheduler.request("startup");
  return scheduler;
}

export function stopSync(scheduler: SyncScheduler): void {
  scheduler.stop();
}
