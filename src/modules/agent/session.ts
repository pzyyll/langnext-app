import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { Models } from "@earendil-works/pi-ai/models";
import { installSetImmediate, installStructuredClone } from "../ai/runtime/quickjs";
import type {
  AgentChange,
  Conversation,
  ConversationInit,
  HarnessOptions,
  Registry,
  Report,
  SessionEnd,
  SetTimer,
  Storage,
} from "@earendil-works/pi-durable";

/** The message an aborted session open rejects with. */
export const AGENT_SESSION_CANCELLED = "Agent session cancelled";

/** Raised when a session's signal aborts before or while it opens. */
export class AgentSessionCancelledError extends Error {
  constructor() {
    super(AGENT_SESSION_CANCELLED);
    this.name = "AgentSessionCancelledError";
  }
}

/** Host options for one agent session; every one but `signal` has a built-in default. */
export interface OpenAgentSessionOptions {
  /** Cancels opening and later conversation creation; closing still runs. */
  signal?: AbortSignal;
  /** Persistence; defaults to a private `MemoryStorage`. The session closes it. */
  storage?: Storage;
  /** Model access; defaults to an empty pi-ai collection. */
  models?: Models | (() => Models);
  /** Extension registry; defaults to the built-in tasks only. */
  registry?: Registry;
  /** The session clock, epoch milliseconds. */
  now?: () => number;
  /** Host timers the session and its tasks use. */
  setTimer?: SetTimer;
  /** Receives failures that do not fail the calling operation. */
  onReport?: (report: Report) => void;
}

/** One open agent session over its own storage; a closed session is never reopened. */
export interface AgentSession {
  readonly harness: Harness;
  /** The reserved root conversation, created on first use. */
  root(options?: { agent?: AgentChange; init?: ConversationInit }): Promise<Conversation>;
  /** Starts task scheduling; idempotent. */
  resume(): void;
  /** Closes the session and its storage. Safe to call more than once. */
  close(): Promise<void>;
  /** Settles once the session and its storage have closed. */
  closed: Promise<SessionEnd>;
}

/**
 * Opens a session over `storage` (memory by default). Each call owns its storage, so two
 * sessions never share state, and a cancellation or a failure closes what was opened.
 */
export async function openAgentSession(
  options: OpenAgentSessionOptions = {},
): Promise<AgentSession> {
  const { signal } = options;
  if (signal?.aborted) throw new AgentSessionCancelledError();
  installStructuredClone();
  installSetImmediate();

  const storage = options.storage ?? new MemoryStorage();
  const context = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
  const harnessOptions: HarnessOptions = {
    models: options.models ?? createModels(),
    registry: options.registry ?? createRegistry(),
    ...(options.now ? { now: options.now } : {}),
    ...(options.setTimer ? { setTimer: options.setTimer } : {}),
    ...(options.onReport ? { onReport: options.onReport } : {}),
  };

  let harness: Harness;
  try {
    harness = await Harness.open(storage, harnessOptions, context);
  } catch (error) {
    // `Harness.open()` closes its storage itself; only the caller-facing reason differs.
    if (signal?.aborted) throw new AgentSessionCancelledError();
    throw error;
  }
  if (signal?.aborted) {
    await harness.close(BACKGROUND_CONTEXT);
    throw new AgentSessionCancelledError();
  }

  let closing: Promise<void> | null = null;
  return {
    harness,
    root: (rootOptions) => harness.root(context, rootOptions),
    resume: () => harness.resume(),
    close: () => {
      closing ??= harness.close(BACKGROUND_CONTEXT);
      return closing;
    },
    closed: harness.closed,
  };
}
