import type {
  AiTimelineNextAction,
  AiTimelineOperation,
  AiTimelineSnapshot,
  AiTimelineStep,
  AiTimelineUnit,
} from "./agent/timeline";

export type AiDocumentOutcome =
  | "running"
  | "succeeded"
  | "failed"
  | "stopped"
  | "needs-confirmation";

export type AiDocumentHostState = "reading" | "planning" | null;

export type AiDocumentRepairStatus = "issue" | "correcting" | "retrying" | "recovered" | "failed";

export interface AiDocumentRepair {
  readonly operation: AiTimelineOperation;
  readonly stepId: string;
  readonly status: AiDocumentRepairStatus;
  readonly retries: number;
  readonly corrected: boolean;
  readonly manual: boolean;
}

/** Session-owned snapshot that projects the accepted plan plus host repair evidence and outcome. */
export interface AiDocumentTimelineSnapshot {
  readonly uiLocale: string;
  readonly steps: readonly AiTimelineStep[];
  readonly currentId: string | null;
  readonly nextAction: AiTimelineNextAction;
  readonly outcome: AiDocumentOutcome;
  readonly repair: AiDocumentRepair | null;
  readonly retryBaseline: {
    readonly operation: AiTimelineOperation;
    readonly stepId: string;
    readonly retries: number;
  } | null;
  readonly hostState: AiDocumentHostState;
}

export type AiDocumentExecutionEvent =
  | {
      type: "operation-start";
      operation: AiTimelineOperation;
      stepId: string;
      retries?: number;
    }
  | {
      type: "operation-rejected";
      operation: AiTimelineOperation;
      stepId: string;
      reason: "native" | "storage";
    }
  | { type: "operation-succeeded"; operation: AiTimelineOperation; stepId: string }
  | {
      type: "workspace-write";
      stepId: string;
      target: "candidate-output" | "typst-source" | "other";
      correction: boolean;
    };

const COMPOSE_OPERATIONS: readonly AiTimelineOperation[] = [
  "apply-edits",
  "compile",
  "overlay",
  "assemble",
];

function isComposeOperation(operation: AiTimelineOperation): boolean {
  return COMPOSE_OPERATIONS.includes(operation);
}

export function startAwaitingAiTimeline(
  hostState: Exclude<AiDocumentHostState, null> = "reading",
): AiDocumentTimelineSnapshot {
  return {
    uiLocale: "",
    steps: [],
    currentId: null,
    nextAction: "none",
    outcome: "running",
    repair: null,
    retryBaseline: null,
    hostState,
  };
}

/** Adopts an accepted/restored Timeline snapshot while preserving host repair evidence. */
export function adoptAiTimelineSnapshot(
  current: AiDocumentTimelineSnapshot | null,
  incoming: AiTimelineSnapshot,
): AiDocumentTimelineSnapshot {
  const currentRepair =
    current?.repair && incoming.steps.some((step) => step.id === current.repair!.stepId)
      ? current.repair
      : null;
  const checkpointOperation = incoming.operation;
  const checkpointRepair =
    checkpointOperation.status === "rejected" &&
    checkpointOperation.reason === "native" &&
    checkpointOperation.stepId === incoming.currentId &&
    incoming.steps.some((step) => step.id === checkpointOperation.stepId)
      ? {
          operation: checkpointOperation.operation,
          stepId: checkpointOperation.stepId,
          status: "issue" as const,
          retries: checkpointOperation.retries ?? 0,
          corrected: false,
          manual: false,
        }
      : null;
  const preserveCurrent =
    currentRepair !== null &&
    !(
      checkpointRepair !== null &&
      (currentRepair.status === "recovered" ||
        currentRepair.stepId !== checkpointRepair.stepId ||
        currentRepair.operation !== checkpointRepair.operation)
    );
  const repair = preserveCurrent ? currentRepair : checkpointRepair;
  const retryBaseline =
    incoming.operation.status === "running" && incoming.operation.retries !== undefined
      ? {
          operation: incoming.operation.operation,
          stepId: incoming.operation.stepId,
          retries: incoming.operation.retries,
        }
      : (current?.retryBaseline ?? null);
  return {
    uiLocale: incoming.uiLocale,
    steps: incoming.steps,
    currentId: incoming.currentId,
    nextAction: incoming.nextAction,
    outcome: current?.outcome === "running" || current === null ? "running" : current.outcome,
    repair,
    retryBaseline,
    hostState: null,
  };
}

export function setAiTimelineHostState(
  snapshot: AiDocumentTimelineSnapshot,
  hostState: Exclude<AiDocumentHostState, null>,
): AiDocumentTimelineSnapshot {
  if (snapshot.steps.length > 0 || snapshot.outcome !== "running") return snapshot;
  if (snapshot.hostState === hostState) return snapshot;
  return { ...snapshot, hostState };
}

export function applyAiTimelineExecutionEvent(
  snapshot: AiDocumentTimelineSnapshot,
  event: AiDocumentExecutionEvent,
  options: { readonly manualRetry?: boolean } = {},
): AiDocumentTimelineSnapshot {
  if (snapshot.outcome !== "running") return snapshot;
  if (!snapshot.steps.some((step) => step.id === event.stepId)) return snapshot;
  const repair = snapshot.repair;
  const sameRepair =
    repair !== null &&
    event.type !== "workspace-write" &&
    repair.operation === event.operation &&
    repair.stepId === event.stepId;
  const unresolvedSame = sameRepair && repair.status !== "recovered";

  if (event.type === "operation-start") {
    if (unresolvedSame) {
      return {
        ...snapshot,
        repair: {
          ...repair,
          status: "retrying",
          retries: repair.retries + 1,
          manual: false,
        },
      };
    }
    if (event.retries !== undefined) {
      return {
        ...snapshot,
        retryBaseline: {
          operation: event.operation,
          stepId: event.stepId,
          retries: event.retries,
        },
      };
    }
    return snapshot;
  }

  if (event.type === "operation-rejected") {
    if (event.reason === "storage") {
      if (!unresolvedSame) return snapshot;
      return {
        ...snapshot,
        repair: {
          ...repair,
          status: repair.corrected ? "correcting" : "issue",
          manual: false,
        },
      };
    }
    if (unresolvedSame) {
      return {
        ...snapshot,
        repair: {
          ...repair,
          status: "issue",
          corrected: false,
          manual: false,
        },
      };
    }
    if (repair?.status === "recovered" && sameRepair) {
      return {
        ...snapshot,
        repair: {
          operation: event.operation,
          stepId: event.stepId,
          status: "issue",
          retries: 0,
          corrected: false,
          manual: false,
        },
      };
    }
    const baseline = snapshot.retryBaseline;
    const retries =
      baseline !== null &&
      baseline.operation === event.operation &&
      baseline.stepId === event.stepId
        ? baseline.retries
        : 0;
    return {
      ...snapshot,
      retryBaseline: null,
      repair: {
        operation: event.operation,
        stepId: event.stepId,
        status: "issue",
        retries,
        corrected: false,
        manual: false,
      },
    };
  }

  if (event.type === "operation-succeeded") {
    if (repair === null) {
      return snapshot.retryBaseline === null ? snapshot : { ...snapshot, retryBaseline: null };
    }
    if (repair.status === "recovered") return snapshot;
    if (sameRepair) {
      return {
        ...snapshot,
        repair: {
          ...repair,
          status: "recovered",
          corrected: true,
          manual: options.manualRetry === true,
        },
      };
    }
    if (repair.operation === "validate-output" && isComposeOperation(event.operation)) {
      return {
        ...snapshot,
        repair: {
          ...repair,
          status: "correcting",
          corrected: true,
          manual: false,
        },
      };
    }
    if (event.operation === "validate-output" || isComposeOperation(event.operation)) {
      return { ...snapshot, repair: null };
    }
    return snapshot;
  }

  if (event.type === "workspace-write") {
    if (repair === null || repair.status === "recovered" || !event.correction) return snapshot;
    if (repair.stepId !== event.stepId) return snapshot;
    if (
      (event.target === "candidate-output" && repair.operation === "validate-output") ||
      (event.target === "typst-source" && repair.operation === "compile")
    ) {
      return {
        ...snapshot,
        repair: {
          ...repair,
          status: "correcting",
          corrected: true,
          manual: false,
        },
      };
    }
    return snapshot;
  }

  return snapshot;
}

export function settleAiTimelineSnapshot(
  snapshot: AiDocumentTimelineSnapshot,
  outcome: Exclude<AiDocumentOutcome, "running">,
): AiDocumentTimelineSnapshot {
  if (snapshot.outcome !== "running") return snapshot;
  let steps = snapshot.steps;
  let currentId = snapshot.currentId;
  let nextAction = snapshot.nextAction;
  let repair = snapshot.repair;
  if (outcome === "succeeded") {
    steps = steps.map((step) => ({ ...step, status: "completed" as const }));
    currentId = null;
    nextAction = "none";
    if (repair !== null && repair.status !== "recovered") repair = null;
  } else if (outcome === "failed") {
    if (repair !== null && repair.status !== "recovered" && repair.retries > 0) {
      repair = { ...repair, status: "failed", manual: false };
    }
  }
  return {
    ...snapshot,
    steps,
    currentId,
    nextAction,
    outcome,
    repair,
    retryBaseline: null,
    hostState: null,
  };
}

export function resumeAiTimelineSnapshot(
  snapshot: AiDocumentTimelineSnapshot,
  options: { readonly manual: boolean },
): AiDocumentTimelineSnapshot {
  if (snapshot.outcome === "running") return snapshot;
  let repair = snapshot.repair;
  if (options.manual && repair !== null && repair.status !== "recovered") {
    repair = {
      ...repair,
      status: repair.corrected ? "correcting" : "issue",
      retries: 0,
      manual: false,
    };
  }
  return {
    ...snapshot,
    outcome: "running",
    repair,
    hostState: null,
  };
}

export function unresolvedAiTimelineRepair(
  snapshot: AiDocumentTimelineSnapshot | null,
): AiDocumentRepair | null {
  if (!snapshot || snapshot.repair === null) return null;
  const repair = snapshot.repair;
  if (repair.status === "recovered" || repair.status === "failed") return null;
  return repair;
}

export function aiTimelineStepStatus(
  snapshot: AiDocumentTimelineSnapshot,
  stepId: string,
): AiTimelineStep["status"] | "not-run" {
  const step = snapshot.steps.find((item) => item.id === stepId);
  if (!step) return "not-run";
  return step.status;
}

export function aiTimelinePreferredCounts(
  step: AiTimelineStep,
): { unit: AiTimelineUnit; completed: number; total: number } | null {
  if (step.progress === null) return null;
  return step.progress;
}
