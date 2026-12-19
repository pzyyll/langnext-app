import { defineTool } from "@earendil-works/pi-durable";
import { createHash } from "crypto";
import { t } from "nsh/i18n";
import { isTaskRelativePath } from "./workspace-path";

export const AI_TIMELINE_STATUSES = ["pending", "in_progress", "completed"] as const;
export type AiTimelineStatus = (typeof AI_TIMELINE_STATUSES)[number];

export const AI_TIMELINE_UNITS = ["page", "sheet", "slide", "section"] as const;
export type AiTimelineUnit = (typeof AI_TIMELINE_UNITS)[number];

export const AI_TIMELINE_OPERATIONS = [
  "validate-output",
  "apply-edits",
  "compile",
  "overlay",
  "assemble",
] as const;
export type AiTimelineOperation = (typeof AI_TIMELINE_OPERATIONS)[number];

export type AiTimelineNextAction = "start" | "update" | "finalize" | "none";

export interface AiTimelineProgress {
  readonly unit: AiTimelineUnit;
  readonly completed: number;
  readonly total: number;
}

export interface AiTimelineStep {
  readonly id: string;
  readonly title: string;
  readonly status: AiTimelineStatus;
  readonly note: string | null;
  readonly progress: AiTimelineProgress | null;
}

export type AiTimelineOperationState =
  | {
      readonly status: "idle";
      readonly carry?: {
        readonly operation: AiTimelineOperation;
        readonly stepId: string;
        readonly retries: number;
        readonly outputRef?: string;
      };
    }
  | {
      readonly status: "running";
      readonly operation: AiTimelineOperation;
      readonly stepId: string;
      readonly retries?: number;
      readonly outputRef?: string;
      readonly priorReason?: "native" | "storage";
    }
  | {
      readonly status: "rejected";
      readonly operation: AiTimelineOperation;
      readonly stepId: string;
      readonly reason: "native" | "storage";
      readonly retries?: number;
      readonly outputRef?: string;
    };

export interface AiTimelineSnapshot {
  readonly uiLocale: string;
  readonly steps: readonly AiTimelineStep[];
  readonly currentId: string | null;
  readonly nextAction: AiTimelineNextAction;
  readonly operation: AiTimelineOperationState;
  readonly revision: number;
}

export interface AiTimelineState {
  readonly version: 1;
  readonly snapshot: AiTimelineSnapshot;
  readonly acceptedCalls: readonly string[];
}

export interface AiTimelineLocaleInfo {
  readonly locale: string;
  readonly name: string;
}

export interface AiTimelineToolOutput {
  readonly ok: true;
  readonly action: "create" | "update";
  readonly uiLocale: string;
  readonly steps: readonly AiTimelineStep[];
  readonly currentId: string | null;
  readonly nextAction: AiTimelineNextAction;
}

export type TimelineApplyResult =
  | {
      readonly ok: true;
      readonly changed: boolean;
      readonly state: AiTimelineState;
      readonly snapshot: AiTimelineSnapshot;
      readonly result: AiTimelineToolOutput;
    }
  | { readonly ok: false; readonly error: string };

const STEP_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const CONTROL_CHARACTERS = /[\p{Cc}\p{Cf}]/u;
const MAX_ACCEPTED_CALLS = 128;

/** Current interface language for Timeline text, read through the same i18n catalog as the page. */
export function currentTimelineLocale(): AiTimelineLocaleInfo {
  return {
    locale: t("documentTranslation.timeline.uiLocale"),
    name: t("documentTranslation.timeline.uiLanguageName"),
  };
}

/** Shared language instruction included in the provider request and the timeline tool description. */
export function timelineLanguageInstruction(
  locale: AiTimelineLocaleInfo,
  targetLanguage: string,
): string {
  return (
    "Current UI language: " +
    locale.name +
    " (" +
    locale.locale +
    "). Write every Timeline step title and progress note in " +
    locale.locale +
    ". Do not use the source or target language to choose Timeline text. Translate the document itself into " +
    targetLanguage +
    "."
  );
}

function deepFreezeProgress(progress: AiTimelineProgress): AiTimelineProgress {
  return Object.freeze({ ...progress });
}

function deepFreezeStep(step: AiTimelineStep): AiTimelineStep {
  return Object.freeze({
    id: step.id,
    title: step.title,
    status: step.status,
    note: step.note,
    progress: step.progress === null ? null : deepFreezeProgress(step.progress),
  });
}

function deepFreezeOperation(operation: AiTimelineOperationState): AiTimelineOperationState {
  return Object.freeze({ ...operation });
}

function freezeSnapshot(snapshot: AiTimelineSnapshot): AiTimelineSnapshot {
  return Object.freeze({
    uiLocale: snapshot.uiLocale,
    steps: Object.freeze(snapshot.steps.map(deepFreezeStep)),
    currentId: snapshot.currentId,
    nextAction: snapshot.nextAction,
    operation: deepFreezeOperation(snapshot.operation),
    revision: snapshot.revision,
  });
}

function freezeState(state: AiTimelineState): AiTimelineState {
  return Object.freeze({
    version: 1 as const,
    snapshot: freezeSnapshot(state.snapshot),
    acceptedCalls: Object.freeze([...state.acceptedCalls]),
  });
}

export function timelineNextAction(
  steps: readonly AiTimelineStep[],
  currentId: string | null,
): AiTimelineNextAction {
  const active = steps.findIndex((step) => step.status === "in_progress");
  if (active >= 0) return active === steps.length - 1 ? "finalize" : "update";
  if (currentId !== null) return "none";
  return steps.some((step) => step.status === "pending") ? "start" : "none";
}

function buildSnapshot(
  uiLocale: string,
  steps: readonly AiTimelineStep[],
  currentId: string | null,
  operation: AiTimelineOperationState,
  revision: number,
): AiTimelineSnapshot {
  const normalized = steps.map((step) => ({
    id: step.id,
    title: step.title,
    status: step.status,
    note: step.note,
    progress: step.progress === null ? null : { ...step.progress },
  }));
  return freezeSnapshot({
    uiLocale,
    steps: normalized,
    currentId,
    nextAction: timelineNextAction(normalized, currentId),
    operation,
    revision,
  });
}

function timelineOutput(
  action: "create" | "update",
  snapshot: AiTimelineSnapshot,
): AiTimelineToolOutput {
  return {
    ok: true,
    action,
    uiLocale: snapshot.uiLocale,
    steps: snapshot.steps,
    currentId: snapshot.currentId,
    nextAction: snapshot.nextAction,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function plainText(value: unknown, maxCodePoints: number): string | null {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return null;
  const trimmed = value.trim();
  const length = [...trimmed].length;
  if (length < 1 || length > maxCodePoints) return null;
  return trimmed;
}

function validStepId(value: unknown): value is string {
  return typeof value === "string" && STEP_ID_PATTERN.test(value);
}

function validProgress(value: unknown): AiTimelineProgress | null {
  if (!isPlainObject(value)) return null;
  if (!hasOnlyKeys(value, ["unit", "completed", "total"])) return null;
  if (typeof value.unit !== "string" || !AI_TIMELINE_UNITS.includes(value.unit as AiTimelineUnit)) {
    return null;
  }
  if (
    typeof value.completed !== "number" ||
    typeof value.total !== "number" ||
    !Number.isInteger(value.completed) ||
    !Number.isInteger(value.total) ||
    value.total < 1 ||
    value.completed < 0 ||
    value.completed > value.total
  ) {
    return null;
  }
  return {
    unit: value.unit as AiTimelineUnit,
    completed: value.completed,
    total: value.total,
  };
}

function validOperation(value: unknown): AiTimelineOperation | null {
  return typeof value === "string" && AI_TIMELINE_OPERATIONS.includes(value as AiTimelineOperation)
    ? (value as AiTimelineOperation)
    : null;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function rememberAccepted(state: AiTimelineState, call: unknown): AiTimelineState {
  const accepted = [...state.acceptedCalls, fingerprint(call)].slice(-MAX_ACCEPTED_CALLS);
  return freezeState({ version: 1, snapshot: state.snapshot, acceptedCalls: accepted });
}

function previousForReplay(
  state: AiTimelineState | null,
  callFingerprint: string,
): AiTimelineState | null {
  return state && state.acceptedCalls.includes(callFingerprint) ? state : null;
}

function languageCorrection(locale: AiTimelineLocaleInfo, targetLanguage: string): string {
  return (
    "Timeline text must use the current UI language. " +
    timelineLanguageInstruction(locale, targetLanguage) +
    ' Call timeline again with uiLocale "' +
    locale.locale +
    '".'
  );
}

function correctionWithCurrent(message: string, state: AiTimelineState | null): string {
  const current = state?.snapshot.currentId;
  return message + " Current step: " + (current ?? "none") + ".";
}

interface ParsedCreate {
  readonly action: "create";
  readonly uiLocale: string;
  readonly steps: readonly AiTimelineStep[];
  readonly normalized: unknown;
}

interface ParsedUpdate {
  readonly action: "update";
  readonly uiLocale: string;
  readonly stepId: string;
  readonly status: "in_progress" | "completed" | undefined;
  readonly hasNote: boolean;
  readonly note: string | null;
  readonly hasProgress: boolean;
  readonly progress: AiTimelineProgress | null;
  readonly normalized: unknown;
}

type ParseResult =
  | { readonly ok: true; readonly value: ParsedCreate | ParsedUpdate }
  | { readonly ok: false; readonly error: string };

function parseCreate(raw: Record<string, unknown>, currentUiLocale: string): ParseResult {
  if (!hasOnlyKeys(raw, ["action", "uiLocale", "steps"])) {
    return {
      ok: false,
      error:
        "Create accepts only action, uiLocale, and steps; omit stepId, status, note, and progress.",
    };
  }
  if (!Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > 24) {
    return { ok: false, error: "Create needs between 1 and 24 ordered steps." };
  }
  const seen = new Set<string>();
  const steps: Array<{ id: string; title: string }> = [];
  for (const item of raw.steps) {
    if (!isPlainObject(item) || !hasOnlyKeys(item, ["id", "title"])) {
      return { ok: false, error: "Each step accepts only id and title." };
    }
    if (!validStepId(item.id)) {
      return {
        ok: false,
        error:
          "Each step id must start with a lowercase letter and contain at most 32 lowercase letters, digits, underscores, or hyphens.",
      };
    }
    if (seen.has(item.id)) return { ok: false, error: "Step ids must be unique." };
    seen.add(item.id);
    const title = plainText(item.title, 80);
    if (title === null) {
      return {
        ok: false,
        error:
          "Each step title must be one plain, single-line text value of 1 to 80 characters without control characters.",
      };
    }
    steps.push({ id: item.id, title });
  }
  return {
    ok: true,
    value: {
      action: "create",
      uiLocale: currentUiLocale,
      steps: steps.map((step) => ({
        id: step.id,
        title: step.title,
        status: "pending" as const,
        note: null,
        progress: null,
      })),
      normalized: { action: "create", uiLocale: currentUiLocale, steps },
    },
  };
}

function parseUpdate(raw: Record<string, unknown>, currentUiLocale: string): ParseResult {
  if (!hasOnlyKeys(raw, ["action", "uiLocale", "stepId", "status", "note", "progress"])) {
    return { ok: false, error: "Update accepts only stepId, status, note, and progress." };
  }
  if (!validStepId(raw.stepId)) return { ok: false, error: "Update needs a valid stepId." };
  let status: "in_progress" | "completed" | undefined;
  if (raw.status !== undefined) {
    if (raw.status !== "in_progress" && raw.status !== "completed") {
      return { ok: false, error: 'Status must be "in_progress" or "completed".' };
    }
    status = raw.status;
  }
  const hasNote = Object.prototype.hasOwnProperty.call(raw, "note");
  let note: string | null = null;
  if (hasNote) {
    note = plainText(raw.note, 120);
    if (note === null) {
      return {
        ok: false,
        error:
          "A progress note must be one plain, single-line text value of 1 to 120 characters without control characters.",
      };
    }
  }
  const hasProgress = Object.prototype.hasOwnProperty.call(raw, "progress");
  let progress: AiTimelineProgress | null = null;
  if (hasProgress) {
    progress = validProgress(raw.progress);
    if (progress === null) {
      return {
        ok: false,
        error:
          "Progress needs unit (page, sheet, slide, or section), and integers 0 <= completed <= total with total > 0.",
      };
    }
  }
  if (status === undefined && !hasNote && !hasProgress) {
    return { ok: false, error: "Update needs status, note, or progress to change." };
  }
  return {
    ok: true,
    value: {
      action: "update",
      uiLocale: currentUiLocale,
      stepId: raw.stepId,
      status,
      hasNote,
      note,
      hasProgress,
      progress,
      normalized: {
        action: "update",
        uiLocale: currentUiLocale,
        stepId: raw.stepId,
        ...(status !== undefined ? { status } : {}),
        ...(hasNote ? { note } : {}),
        ...(hasProgress ? { progress } : {}),
      },
    },
  };
}

export function applyTimelineAction(
  state: AiTimelineState | null,
  raw: unknown,
  context: { readonly locale: AiTimelineLocaleInfo; readonly targetLanguage: string },
): TimelineApplyResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "timeline expects one object with action and uiLocale." };
  }
  if (raw.action !== "create" && raw.action !== "update") {
    return { ok: false, error: 'timeline action must be "create" or "update".' };
  }
  if (typeof raw.uiLocale !== "string" || raw.uiLocale.length === 0) {
    return {
      ok: false,
      error:
        "timeline requires uiLocale. " +
        timelineLanguageInstruction(context.locale, context.targetLanguage),
    };
  }
  if (raw.uiLocale !== context.locale.locale) {
    return { ok: false, error: languageCorrection(context.locale, context.targetLanguage) };
  }
  const parsed =
    raw.action === "create"
      ? parseCreate(raw, context.locale.locale)
      : parseUpdate(raw, context.locale.locale);
  if (!parsed.ok) return parsed;

  if (parsed.value.action === "create") {
    const call = parsed.value.normalized;
    const callFingerprint = fingerprint(call);
    const replay = previousForReplay(state, callFingerprint);
    if (replay) {
      return {
        ok: true,
        changed: false,
        state: replay,
        snapshot: replay.snapshot,
        result: timelineOutput("create", replay.snapshot),
      };
    }
    if (state !== null) {
      return {
        ok: false,
        error: correctionWithCurrent(
          "A Timeline plan already exists and cannot be replaced.",
          state,
        ),
      };
    }
    const snapshot = buildSnapshot(
      context.locale.locale,
      parsed.value.steps,
      null,
      { status: "idle" },
      1,
    );
    let next: AiTimelineState = freezeState({ version: 1, snapshot, acceptedCalls: [] });
    next = rememberAccepted(next, call);
    return {
      ok: true,
      changed: true,
      state: next,
      snapshot: next.snapshot,
      result: timelineOutput("create", next.snapshot),
    };
  }

  if (state === null) {
    return {
      ok: false,
      error: correctionWithCurrent("Create a Timeline plan before updating it.", null),
    };
  }
  const parsedUpdate = parsed.value;
  const callFingerprint = fingerprint(parsedUpdate.normalized);
  const replay = previousForReplay(state, callFingerprint);
  if (replay) {
    return {
      ok: true,
      changed: false,
      state: replay,
      snapshot: replay.snapshot,
      result: timelineOutput("update", replay.snapshot),
    };
  }
  const snapshot = state.snapshot;
  const targetIndex = snapshot.steps.findIndex((step) => step.id === parsedUpdate.stepId);
  if (targetIndex < 0) {
    return {
      ok: false,
      error: correctionWithCurrent("Unknown Timeline step id.", state),
    };
  }
  const target = snapshot.steps[targetIndex]!;
  if (snapshot.operation.status !== "idle") {
    return {
      ok: false,
      error: correctionWithCurrent(
        "Resolve the pending tool operation before changing the Timeline.",
        state,
      ),
    };
  }
  if (target.status === "completed") {
    return {
      ok: false,
      error: correctionWithCurrent("Completed Timeline steps are immutable.", state),
    };
  }
  const activeIndex = snapshot.steps.findIndex((step) => step.status === "in_progress");
  const active = activeIndex >= 0 ? snapshot.steps[activeIndex]! : null;
  const firstPendingIndex = snapshot.steps.findIndex((step) => step.status === "pending");

  let activating = false;
  if (target.status === "pending") {
    if (active !== null) {
      return {
        ok: false,
        error: correctionWithCurrent(
          parsedUpdate.status === "in_progress" && targetIndex !== activeIndex
            ? "Another Timeline step is already active. Complete it before starting the next."
            : "Only the active Timeline step can be updated.",
          state,
        ),
      };
    }
    if (targetIndex !== firstPendingIndex) {
      return {
        ok: false,
        error: correctionWithCurrent(
          "Steps must be completed in order. Activate the first pending step first.",
          state,
        ),
      };
    }
    if (parsedUpdate.status !== "in_progress") {
      return {
        ok: false,
        error: correctionWithCurrent(
          'Activate the next pending step with status "in_progress" before updating or completing it.',
          state,
        ),
      };
    }
    activating = true;
  } else if (parsedUpdate.status === "completed" && targetIndex === snapshot.steps.length - 1) {
    return {
      ok: false,
      error: correctionWithCurrent(
        "The final Timeline step cannot be completed by the agent. The host completes it only after a successful validated result.",
        state,
      ),
    };
  }

  if (parsedUpdate.hasNote && parsedUpdate.note === null) {
    return { ok: false, error: "A progress note cannot be empty." };
  }

  let nextProgress = target.progress;
  if (parsedUpdate.hasProgress && parsedUpdate.progress !== null) {
    const previous = target.progress;
    if (previous !== null) {
      if (previous.unit !== parsedUpdate.progress.unit) {
        return {
          ok: false,
          error: correctionWithCurrent("A step cannot change progress units.", state),
        };
      }
      if (previous.total !== parsedUpdate.progress.total) {
        return {
          ok: false,
          error: correctionWithCurrent("A step cannot change its progress total.", state),
        };
      }
      if (parsedUpdate.progress.completed < previous.completed) {
        return {
          ok: false,
          error: correctionWithCurrent("Progress completed counts cannot decrease.", state),
        };
      }
    }
    nextProgress = { ...parsedUpdate.progress };
  }

  const nextSteps = snapshot.steps.map((step) => ({
    ...step,
    progress: step.progress === null ? null : { ...step.progress },
  }));
  const updated = nextSteps[targetIndex]!;
  let changed = false;
  if (activating) {
    updated.status = "in_progress";
    updated.note = null;
    updated.progress = null;
    changed = true;
  }
  if (parsedUpdate.hasNote && parsedUpdate.note !== null) {
    if (updated.note !== parsedUpdate.note) {
      updated.note = parsedUpdate.note;
      changed = true;
    }
  }
  if (parsedUpdate.hasProgress) {
    if (
      updated.progress === null ||
      updated.progress.unit !== nextProgress!.unit ||
      updated.progress.completed !== nextProgress!.completed ||
      updated.progress.total !== nextProgress!.total
    ) {
      updated.progress = { ...nextProgress! };
      changed = true;
    }
  }
  if (!activating && parsedUpdate.status === "completed") {
    updated.status = "completed";
    changed = true;
  }
  let currentId: string | null = snapshot.currentId;
  if (activating) currentId = updated.id;
  else if (parsedUpdate.status === "completed" && activeIndex === targetIndex) currentId = null;

  if (!changed) {
    return {
      ok: true,
      changed: false,
      state,
      snapshot,
      result: timelineOutput("update", snapshot),
    };
  }
  const nextSnapshot = buildSnapshot(
    snapshot.uiLocale,
    nextSteps,
    currentId,
    snapshot.operation.status === "idle" ? snapshot.operation : { status: "idle" },
    snapshot.revision + 1,
  );
  let next: AiTimelineState = freezeState({
    version: 1,
    snapshot: nextSnapshot,
    acceptedCalls: state.acceptedCalls,
  });
  next = rememberAccepted(next, parsedUpdate.normalized);
  return {
    ok: true,
    changed: true,
    state: next,
    snapshot: next.snapshot,
    result: timelineOutput("update", next.snapshot),
  };
}

/** Binds a real document operation to the accepted active step at execution start. */
export function beginTimelineOperation(
  state: AiTimelineState | null,
  operation: AiTimelineOperation,
  stepId: string,
): AiTimelineState | null {
  if (!state || state.snapshot.currentId !== stepId) return null;
  if (state.snapshot.operation.status === "running") return null;
  const previous = state.snapshot.operation;
  const retrying =
    previous.status === "rejected" && previous.operation === operation && previous.stepId === stepId
      ? previous
      : null;
  const carried =
    previous.status === "idle" &&
    previous.carry !== undefined &&
    previous.carry.operation === operation &&
    previous.carry.stepId === stepId
      ? previous.carry
      : null;
  const snapshot = buildSnapshot(
    state.snapshot.uiLocale,
    state.snapshot.steps,
    state.snapshot.currentId,
    {
      status: "running",
      operation,
      stepId,
      ...(retrying
        ? {
            retries: (retrying.retries ?? 0) + 1,
            ...(retrying.reason ? { priorReason: retrying.reason } : {}),
            ...(retrying.outputRef ? { outputRef: retrying.outputRef } : {}),
          }
        : carried
          ? {
              retries: carried.retries + 1,
              ...(carried.outputRef ? { outputRef: carried.outputRef } : {}),
            }
          : {}),
    },
    state.snapshot.revision + 1,
  );
  return freezeState({ version: 1, snapshot, acceptedCalls: state.acceptedCalls });
}

export function rejectTimelineOperation(
  state: AiTimelineState | null,
  operation: AiTimelineOperation,
  stepId: string,
  reason: "native" | "storage",
  options: { readonly outputRef?: string } = {},
): AiTimelineState | null {
  if (!state) return null;
  const current = state.snapshot.operation;
  if (
    current.status !== "running" ||
    current.operation !== operation ||
    current.stepId !== stepId
  ) {
    return null;
  }
  const snapshot = buildSnapshot(
    state.snapshot.uiLocale,
    state.snapshot.steps,
    state.snapshot.currentId,
    {
      status: "rejected",
      operation,
      stepId,
      reason,
      ...(current.retries !== undefined ? { retries: current.retries } : {}),
      ...(reason === "native" && operation === "validate-output" && options.outputRef !== undefined
        ? { outputRef: options.outputRef }
        : {}),
    },
    state.snapshot.revision + 1,
  );
  return freezeState({ version: 1, snapshot, acceptedCalls: state.acceptedCalls });
}

export function succeedTimelineOperation(
  state: AiTimelineState | null,
  operation: AiTimelineOperation,
  stepId: string,
): AiTimelineState | null {
  if (!state) return null;
  const current = state.snapshot.operation;
  if (current.status === "idle") return state;
  if (
    current.status === "running" &&
    (current.operation !== operation || current.stepId !== stepId)
  ) {
    return null;
  }
  const snapshot = buildSnapshot(
    state.snapshot.uiLocale,
    state.snapshot.steps,
    state.snapshot.currentId,
    { status: "idle" },
    state.snapshot.revision + 1,
  );
  return freezeState({ version: 1, snapshot, acceptedCalls: state.acceptedCalls });
}

/** Clears an interrupted operation without recording an output verdict. */
export function clearTimelineOperation(state: AiTimelineState | null): AiTimelineState | null {
  if (!state || state.snapshot.operation.status === "idle") return state;
  const snapshot = buildSnapshot(
    state.snapshot.uiLocale,
    state.snapshot.steps,
    state.snapshot.currentId,
    { status: "idle" },
    state.snapshot.revision + 1,
  );
  return freezeState({ version: 1, snapshot, acceptedCalls: state.acceptedCalls });
}

/** Releases an interrupted local execution without claiming it failed or succeeded. */
export function recoverInterruptedTimelineOperation(
  state: AiTimelineState | null,
): AiTimelineState | null {
  if (!state || state.snapshot.operation.status !== "running") return state;
  const running = state.snapshot.operation;
  const retries = running.retries;
  const outputRef = running.outputRef;
  let operation: AiTimelineOperationState;
  if (running.priorReason) {
    operation = {
      status: "rejected",
      operation: running.operation,
      stepId: running.stepId,
      reason: running.priorReason,
      ...(retries !== undefined ? { retries } : {}),
      ...(outputRef !== undefined ? { outputRef } : {}),
    };
  } else if (retries !== undefined) {
    operation = {
      status: "idle",
      carry: {
        operation: running.operation,
        stepId: running.stepId,
        retries,
        ...(outputRef !== undefined ? { outputRef } : {}),
      },
    };
  } else {
    operation = { status: "idle" };
  }
  const snapshot = buildSnapshot(
    state.snapshot.uiLocale,
    state.snapshot.steps,
    state.snapshot.currentId,
    operation,
    state.snapshot.revision + 1,
  );
  return freezeState({ version: 1, snapshot, acceptedCalls: state.acceptedCalls });
}

/** Starts a manual repair attempt at zero retries without losing correction context. */
export function resetTimelineRepairAttempt(state: AiTimelineState | null): AiTimelineState | null {
  if (!state || state.snapshot.operation.status === "idle") return state;
  const operation = state.snapshot.operation;
  const snapshot = buildSnapshot(
    state.snapshot.uiLocale,
    state.snapshot.steps,
    state.snapshot.currentId,
    {
      ...operation,
      retries: 0,
    },
    state.snapshot.revision + 1,
  );
  return freezeState({ version: 1, snapshot, acceptedCalls: state.acceptedCalls });
}

/** Host settlement of the final row after validated same-format result bytes exist. */
export function completeTimelineFinal(state: AiTimelineState | null): AiTimelineState | null {
  if (!state) return null;
  const snapshot = state.snapshot;
  const currentIndex = snapshot.currentId
    ? snapshot.steps.findIndex((step) => step.id === snapshot.currentId)
    : -1;
  if (currentIndex !== snapshot.steps.length - 1) return null;
  const steps = snapshot.steps.map((step, index) =>
    index === currentIndex ? { ...step, status: "completed" as const } : { ...step },
  );
  const next = buildSnapshot(
    snapshot.uiLocale,
    steps,
    null,
    { status: "idle" },
    snapshot.revision + 1,
  );
  return freezeState({ version: 1, snapshot: next, acceptedCalls: state.acceptedCalls });
}

/** Strictly validates a stored Timeline checkpoint; returns null for any corruption. */
export function parseTimelineState(value: unknown): AiTimelineState | null {
  if (!isPlainObject(value) || !hasOnlyKeys(value, ["version", "snapshot", "acceptedCalls"])) {
    return null;
  }
  if (value.version !== 1 || !isPlainObject(value.snapshot)) return null;
  const raw = value.snapshot;
  if (
    !hasOnlyKeys(raw, ["uiLocale", "steps", "currentId", "nextAction", "operation", "revision"])
  ) {
    return null;
  }
  if (
    typeof raw.uiLocale !== "string" ||
    raw.uiLocale.length < 2 ||
    raw.uiLocale.length > 16 ||
    !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(raw.uiLocale)
  ) {
    return null;
  }
  if (typeof raw.revision !== "number" || !Number.isInteger(raw.revision) || raw.revision < 1) {
    return null;
  }
  if (!Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > 24) return null;
  const ids = new Set<string>();
  const statuses: AiTimelineStatus[] = [];
  const steps: AiTimelineStep[] = [];
  for (const item of raw.steps) {
    if (!isPlainObject(item) || !hasOnlyKeys(item, ["id", "title", "status", "note", "progress"])) {
      return null;
    }
    if (!validStepId(item.id) || ids.has(item.id)) return null;
    ids.add(item.id);
    if (typeof item.title !== "string" || plainText(item.title, 80) !== item.title) return null;
    if (
      typeof item.status !== "string" ||
      !AI_TIMELINE_STATUSES.includes(item.status as AiTimelineStatus)
    ) {
      return null;
    }
    let note: string | null = null;
    if (item.note !== null) {
      if (typeof item.note !== "string" || plainText(item.note, 120) !== item.note) return null;
      note = item.note;
    }
    let progress: AiTimelineProgress | null = null;
    if (item.progress !== null) {
      progress = validProgress(item.progress);
      if (progress === null) return null;
    }
    statuses.push(item.status as AiTimelineStatus);
    steps.push({
      id: item.id,
      title: item.title,
      status: item.status as AiTimelineStatus,
      note,
      progress,
    });
  }
  let activeSeen = false;
  let pendingSeen = false;
  for (const status of statuses) {
    if (status === "completed") {
      if (activeSeen || pendingSeen) return null;
    } else if (status === "in_progress") {
      if (activeSeen || pendingSeen) return null;
      activeSeen = true;
    } else {
      pendingSeen = true;
    }
  }
  const inProgress = steps.filter((step) => step.status === "in_progress");
  if (inProgress.length > 1) return null;
  const expectedActive = inProgress[0]?.id ?? null;
  if (raw.currentId !== expectedActive) return null;
  if (raw.nextAction !== timelineNextAction(steps, expectedActive)) {
    return null;
  }
  if (!isPlainObject(raw.operation)) return null;
  const validRetries = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1000;
  const validRefFor = (op: AiTimelineOperation, value: unknown): value is string =>
    op === "validate-output" && typeof value === "string" && isTaskRelativePath(value);
  let operation: AiTimelineOperationState;
  if (raw.operation.status === "idle") {
    if (raw.operation.carry === undefined) {
      if (!hasOnlyKeys(raw.operation, ["status"])) return null;
      operation = { status: "idle" };
    } else {
      if (!hasOnlyKeys(raw.operation, ["status", "carry"]) || !isPlainObject(raw.operation.carry)) {
        return null;
      }
      const carry = raw.operation.carry;
      const op = validOperation(carry.operation);
      if (
        op === null ||
        !validStepId(carry.stepId) ||
        !validRetries(carry.retries) ||
        !hasOnlyKeys(carry, [
          "operation",
          "stepId",
          "retries",
          ...(carry.outputRef !== undefined ? ["outputRef"] : []),
        ])
      ) {
        return null;
      }
      if (carry.outputRef !== undefined && !validRefFor(op, carry.outputRef)) return null;
      operation = {
        status: "idle",
        carry: {
          operation: op,
          stepId: carry.stepId,
          retries: carry.retries,
          ...(carry.outputRef !== undefined ? { outputRef: carry.outputRef } : {}),
        },
      };
    }
  } else if (raw.operation.status === "running" || raw.operation.status === "rejected") {
    const op = validOperation(raw.operation.operation);
    if (op === null || !validStepId(raw.operation.stepId)) return null;
    if (raw.operation.stepId !== expectedActive) return null;
    const optionalKeys = [
      ...(raw.operation.retries !== undefined ? ["retries"] : []),
      ...(raw.operation.outputRef !== undefined ? ["outputRef"] : []),
      ...(raw.operation.priorReason !== undefined ? ["priorReason"] : []),
    ];
    let retries: number | undefined;
    if (raw.operation.retries !== undefined) {
      if (!validRetries(raw.operation.retries)) return null;
      retries = raw.operation.retries;
    }
    let outputRef: string | undefined;
    if (raw.operation.outputRef !== undefined) {
      if (!validRefFor(op, raw.operation.outputRef)) return null;
      outputRef = raw.operation.outputRef;
    }
    const metadata = {
      ...(retries !== undefined ? { retries } : {}),
      ...(outputRef !== undefined ? { outputRef } : {}),
    };
    if (raw.operation.status === "running") {
      if (!hasOnlyKeys(raw.operation, ["status", "operation", "stepId", ...optionalKeys])) {
        return null;
      }
      if (
        raw.operation.priorReason !== undefined &&
        raw.operation.priorReason !== "native" &&
        raw.operation.priorReason !== "storage"
      ) {
        return null;
      }
      operation = {
        status: "running",
        operation: op,
        stepId: raw.operation.stepId,
        ...metadata,
        ...(raw.operation.priorReason !== undefined
          ? { priorReason: raw.operation.priorReason }
          : {}),
      };
    } else {
      if (
        raw.operation.priorReason !== undefined ||
        !hasOnlyKeys(raw.operation, ["status", "operation", "stepId", "reason", ...optionalKeys]) ||
        (raw.operation.reason !== "native" && raw.operation.reason !== "storage")
      ) {
        return null;
      }
      operation = {
        status: "rejected",
        operation: op,
        stepId: raw.operation.stepId,
        reason: raw.operation.reason,
        ...metadata,
      };
    }
  } else {
    return null;
  }
  if (!Array.isArray(value.acceptedCalls) || value.acceptedCalls.length > MAX_ACCEPTED_CALLS) {
    return null;
  }
  if (
    value.acceptedCalls.some((call) => typeof call !== "string" || !/^[0-9a-f]{64}$/.test(call))
  ) {
    return null;
  }
  const snapshot = buildSnapshot(raw.uiLocale, steps, expectedActive, operation, raw.revision);
  return freezeState({
    version: 1,
    snapshot,
    acceptedCalls: value.acceptedCalls as string[],
  });
}

function textContent(text: string): { type: "text"; text: string } {
  return { type: "text", text };
}

function errorResult(text: string) {
  return { isError: true, output: [textContent(text)] };
}

function jsonResult(value: unknown) {
  return { output: [textContent(JSON.stringify(value))] };
}

function cancelledResult() {
  return errorResult("The job was cancelled.");
}

export interface TimelineToolState {
  readonly isCancelled: () => boolean;
  readonly targetLanguage: string;
  timeline: AiTimelineState | null;
  readonly persistTimeline?: (state: AiTimelineState) => Promise<void>;
  readonly onTimeline?: (snapshot: AiTimelineSnapshot) => void;
}

function stopped(
  state: TimelineToolState,
  context: { readonly abortSignal?: AbortSignal },
): boolean {
  return state.isCancelled() || context.abortSignal?.aborted === true;
}

/** Creates the single planning and progress tool used by every AI document format. */
export function createTimelineTool(state: TimelineToolState) {
  const initialLocale = currentTimelineLocale();
  return defineTool({
    name: "timeline",
    description:
      "Create the ordered translation plan before any translation work, or update the active step with progress, counts, a note, or completion. Call create with uiLocale and steps; call update with uiLocale and stepId. The host completes the final step only after validated output is published. " +
      timelineLanguageInstruction(initialLocale, state.targetLanguage) +
      " Use generic task titles without source quotations, personal information, tool names, paths, or reasoning.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update"] },
        uiLocale: {
          type: "string",
          description:
            "Current interface language code required for all Timeline titles and notes.",
        },
        steps: {
          type: "array",
          description: "Ordered plan for action create. One to 24 steps with unique stable IDs.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
            },
            required: ["id", "title"],
            additionalProperties: false,
          },
        },
        stepId: { type: "string", description: "Step to update for action update." },
        status: {
          type: "string",
          enum: ["in_progress", "completed"],
          description:
            "Activate the next pending step with in_progress, or complete the active non-final step.",
        },
        note: { type: "string", description: "Optional short progress note for the active step." },
        progress: {
          type: "object",
          description: "Optional real unit counts for the active step.",
          properties: {
            unit: { type: "string", enum: [...AI_TIMELINE_UNITS] },
            completed: { type: "integer", minimum: 0 },
            total: { type: "integer", minimum: 1 },
          },
          required: ["unit", "completed", "total"],
          additionalProperties: false,
        },
      },
      required: ["action", "uiLocale"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (stopped(state, context)) return cancelledResult();
      const locale = currentTimelineLocale();
      const parsed = applyTimelineAction(state.timeline, args, {
        locale,
        targetLanguage: state.targetLanguage,
      });
      if (!parsed.ok) return errorResult(parsed.error);
      if (!parsed.changed) return jsonResult(parsed.result);
      if (stopped(state, context)) return cancelledResult();
      const previous = state.timeline;
      state.timeline = parsed.state;
      if (state.persistTimeline) {
        try {
          await state.persistTimeline(parsed.state);
        } catch {
          state.timeline = previous;
          return errorResult("The Timeline could not be saved.");
        }
      }
      if (stopped(state, context)) return cancelledResult();
      state.onTimeline?.(parsed.snapshot);
      return jsonResult(parsed.result);
    },
  });
}
