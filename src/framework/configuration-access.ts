/** Shared in-runtime coordination for portable configuration writers and strict readers. */

export type ConfigurationOwner = "general" | "models" | "presets" | "channels" | "translation";

export interface ConfigurationCommittedEvent {
  owner: ConfigurationOwner;
  /** True only when the logical save touched local credential material, not portable fields. */
  credentialOnly: boolean;
}

export type ConfigurationCommittedListener = (event: ConfigurationCommittedEvent) => void;

export interface ConfigurationWrite {
  /** Settles a successful logical save: one event after all writes have settled. */
  commit(credentialOnly?: boolean): void;
  /** Settles a failed save. Marks the owner as having possibly committed fragments. */
  fail(): void;
}

export interface ConfigurationReadToken {
  readonly generation: number;
}

interface ConfigurationAccessRuntime {
  activeWriters: number;
  generation: number;
  liveCommitGeneration: number;
  externalChangeGeneration: number;
  listeners: Set<ConfigurationCommittedListener>;
  externalListeners: Set<(origin: "file") => void>;
  reloadListeners: Set<() => void>;
  reviewRequiredOwners: Set<ConfigurationOwner>;
}

const RUNTIME_KEY = "__langnextConfigurationAccessV1__";

/**
 * The guard lives on the shared runtime rather than a module instance: the desktop shell
 * and headless test harness can load more than one bundle graph in the same runtime, and
 * both must observe the same writer count and generation.
 */
function runtime(): ConfigurationAccessRuntime {
  const host = globalThis as unknown as Record<string, ConfigurationAccessRuntime | undefined>;
  let state = host[RUNTIME_KEY];
  if (state === undefined) {
    state = {
      activeWriters: 0,
      generation: 0,
      liveCommitGeneration: 0,
      externalChangeGeneration: 0,
      listeners: new Set(),
      externalListeners: new Set(),
      reloadListeners: new Set(),
      reviewRequiredOwners: new Set(),
    };
    host[RUNTIME_KEY] = state;
  } else {
    state.liveCommitGeneration ??= 0;
    state.externalChangeGeneration ??= 0;
    state.externalListeners ??= new Set();
    state.reloadListeners ??= new Set();
  }
  return state;
}

/** Enters one logical portable save; call before the first storage write. */
export function beginConfigurationWrite(owner: ConfigurationOwner): ConfigurationWrite {
  const state = runtime();
  state.activeWriters += 1;
  state.generation += 1;
  let settled = false;
  const settle = (): boolean => {
    if (settled) return false;
    settled = true;
    state.activeWriters -= 1;
    return true;
  };
  return {
    commit(credentialOnly = false): void {
      if (!settle()) return;
      state.liveCommitGeneration += 1;
      state.reviewRequiredOwners.delete(owner);
      for (const listener of state.listeners) {
        try {
          listener({ owner, credentialOnly });
        } catch {
          // A listener must never break a completed local save.
        }
      }
    },
    fail(): void {
      if (!settle()) return;
      state.reviewRequiredOwners.add(owner);
    },
  };
}

/** Runs one logical save under the shared guard, committing or flagging on settle. */
export async function runConfigurationWrite<T>(
  owner: ConfigurationOwner,
  task: () => Promise<T>,
  options: {
    isSuccess?: (value: T) => boolean;
    credentialOnly?: (value: T) => boolean;
  } = {},
): Promise<T> {
  const write = beginConfigurationWrite(owner);
  try {
    const value = await task();
    if (options.isSuccess !== undefined && !options.isSuccess(value)) {
      write.fail();
    } else {
      write.commit(options.credentialOnly?.(value) ?? false);
    }
    return value;
  } catch (error) {
    write.fail();
    throw error;
  }
}

/** Subscribes to successful logical saves. Returns an unsubscribe function. */
export function onConfigurationCommitted(listener: ConfigurationCommittedListener): () => void {
  const state = runtime();
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

/** Subscribes to external file configuration replacements. Returns an unsubscribe callback. */
export function onExternalConfigurationChange(listener: (origin: "file") => void): () => void {
  const state = runtime();
  state.externalListeners.add(listener);
  return () => {
    state.externalListeners.delete(listener);
  };
}

/** Records a committed file import that bypassed live store edits. */
export function recordExternalConfigurationChange(origin: "file"): void {
  const state = runtime();
  state.externalChangeGeneration += 1;
  for (const listener of state.externalListeners) {
    try {
      listener(origin);
    } catch {
      // A listener must never break recovery settlement.
    }
  }
}

/** Subscribes to live reloads of portable configuration stores. Returns an unsubscribe callback. */
export function onConfigurationReloaded(listener: () => void): () => void {
  const state = runtime();
  state.reloadListeners.add(listener);
  return () => {
    state.reloadListeners.delete(listener);
  };
}

/** Notifies live UI sessions after portable configuration stores have reloaded from storage. */
export function notifyConfigurationReloaded(): void {
  const state = runtime();
  for (const listener of state.reloadListeners) {
    try {
      listener();
    } catch {
      // A listener must never break store reload settlement.
    }
  }
}

/** Returns null when a writer is already active, otherwise a generation token. */
export function beginConfigurationRead(): ConfigurationReadToken | null {
  const state = runtime();
  if (state.activeWriters > 0) return null;
  return { generation: state.generation };
}

/** True only when no writer started and no generation changed since the token. */
export function isConfigurationReadCurrent(token: ConfigurationReadToken): boolean {
  const state = runtime();
  return state.activeWriters === 0 && token.generation === state.generation;
}

/** A failed logical save can leave committed fragments until a clean retry or review. */
export function configurationReviewRequired(owner: ConfigurationOwner): boolean {
  return runtime().reviewRequiredOwners.has(owner);
}

/** Clears the review flag after a reviewed capture or a clean retry. */
export function acknowledgeConfigurationReview(owner: ConfigurationOwner): void {
  runtime().reviewRequiredOwners.delete(owner);
}

/** Diagnostic view of the guard counters; contains no configuration values or IDs. */
export function configurationAccessState(): {
  activeWriters: number;
  generation: number;
  liveCommitGeneration: number;
  externalChangeGeneration: number;
  reviewRequired: ConfigurationOwner[];
} {
  const state = runtime();
  return {
    activeWriters: state.activeWriters,
    generation: state.generation,
    liveCommitGeneration: state.liveCommitGeneration,
    externalChangeGeneration: state.externalChangeGeneration,
    reviewRequired: [...state.reviewRequiredOwners],
  };
}

/**
 * Runs a snapshot read together with its optional owner secret reads under one generation
 * token. `isCurrent` lets the task check before returning; the final check covers reads that
 * happened after the task returned. A busy result means the whole bundle must be read again.
 */
export async function withConfigurationRead<T>(
  task: (isCurrent: () => boolean) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; reason: "busy" }> {
  const token = beginConfigurationRead();
  if (token === null) return { ok: false, reason: "busy" };
  const value = await task(() => isConfigurationReadCurrent(token));
  if (!isConfigurationReadCurrent(token)) return { ok: false, reason: "busy" };
  return { ok: true, value };
}
