import {
  TranslationHistoryNative,
  type HistoryResult,
  type HistorySnapshot,
} from "langnext-native";
import { isLanguageId, type LanguageId } from "../../framework/languages";
import { createLogger } from "../../services/log";

const log = createLogger("quick-translate/history");
let writes = Promise.resolve();

/** The native retention limit: the maximum number of actions one read may select. */
export const QUICK_HISTORY_RETENTION = 30;
/** The maximum UTF-8 byte length of the encoded snapshot array. */
export const QUICK_HISTORY_MAX_BYTES = 3 * 1024 * 1024;

export type QuickHistoryReadErrorCode =
  | "invalid_selection"
  | "missing_selection"
  | "malformed_history"
  | "oversized_selection"
  | "read_failed";

export class QuickHistoryReadError extends Error {
  readonly code: QuickHistoryReadErrorCode;

  constructor(code: QuickHistoryReadErrorCode) {
    super(code);
    this.name = "QuickHistoryReadError";
    this.code = code;
  }
}

export function beginHistoryAction(sourceText: string): (result: HistoryResult) => void {
  const id = crypto.randomUUID();
  let started = false;
  return (result) => {
    writes = writes
      .then(async () => {
        await TranslationHistoryNative.record(id, started ? null : sourceText, result);
        started = true;
      })
      .catch(() => log.warn("Could not save translation history."));
  };
}

export async function listRecentHistory() {
  await writes;
  return TranslationHistoryNative.listRecent();
}

/**
 * Runs one whole history mutation after every earlier submitted history write. The caller's
 * failure is returned unchanged while later work still waits behind a resolved queue.
 */
export function runSerializedHistoryWrite<T>(operation: () => Promise<T>): Promise<T> {
  const run = writes.then(operation);
  writes = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function readHistory(id: string) {
  return TranslationHistoryNative.read(id);
}

function malformed(): never {
  throw new QuickHistoryReadError("malformed_history");
}

function invalidSelection(): never {
  throw new QuickHistoryReadError("invalid_selection");
}

function assertSelection(ids: readonly string[]): Set<string> {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > QUICK_HISTORY_RETENTION) {
    invalidSelection();
  }
  const requested = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || id.trim().length === 0 || requested.has(id)) {
      invalidSelection();
    }
    requested.add(id);
  }
  return requested;
}

function mapNativeError(error: unknown): QuickHistoryReadError {
  if (error instanceof QuickHistoryReadError) return error;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  switch (message.trim()) {
    case "invalid_selection":
      return new QuickHistoryReadError("invalid_selection");
    case "missing_selection":
      return new QuickHistoryReadError("missing_selection");
    case "oversized_selection":
      return new QuickHistoryReadError("oversized_selection");
    case "malformed_selection":
      return new QuickHistoryReadError("malformed_history");
    default:
      return new QuickHistoryReadError("read_failed");
  }
}

/** Field-by-field copy of one saved action; rejects missing cards, invalid languages or positions. */
function copySnapshot(raw: unknown, requested: ReadonlySet<string>): HistorySnapshot {
  if (typeof raw !== "object" || raw === null) malformed();
  const candidate = raw as Record<string, unknown>;
  const id = candidate.id;
  const sourceText = candidate.sourceText;
  const results = candidate.results;
  if (typeof id !== "string" || !requested.has(id)) malformed();
  if (typeof sourceText !== "string") malformed();
  if (!Array.isArray(results) || results.length === 0) malformed();

  let previousPosition = -1;
  const checked: HistoryResult[] = [];
  for (const rawResult of results) {
    if (typeof rawResult !== "object" || rawResult === null) malformed();
    const item = rawResult as Record<string, unknown>;
    const { position, presetName, sourceLanguage, targetLanguage, text } = item;
    if (
      typeof position !== "number" ||
      !Number.isInteger(position) ||
      position < 0 ||
      position > 0xffffffff ||
      position <= previousPosition
    ) {
      malformed();
    }
    previousPosition = position;
    if (
      typeof presetName !== "string" ||
      typeof sourceLanguage !== "string" ||
      typeof targetLanguage !== "string" ||
      typeof text !== "string" ||
      !isLanguageId(sourceLanguage) ||
      !isLanguageId(targetLanguage)
    ) {
      malformed();
    }
    checked.push({
      position,
      presetName,
      sourceLanguage: sourceLanguage as LanguageId,
      targetLanguage: targetLanguage as LanguageId,
      text,
    });
  }
  return { id, sourceText, results: checked };
}

/**
 * Reads complete selected actions in newest-first order. Waits for the history writes already
 * submitted by beginHistoryAction, uses one bounded native read transaction, and rejects any
 * missing, malformed or oversized selection as a unit instead of returning a partial array.
 */
export async function readQuickHistory(ids: readonly string[]): Promise<HistorySnapshot[]> {
  const requested = assertSelection(ids);
  await writes;
  let raw: HistorySnapshot[];
  try {
    raw = await TranslationHistoryNative.readMany([...ids]);
  } catch (error) {
    throw mapNativeError(error);
  }
  if (!Array.isArray(raw) || raw.length !== ids.length) malformed();

  const seen = new Set<string>();
  const snapshots: HistorySnapshot[] = [];
  for (const entry of raw) {
    const snapshot = copySnapshot(entry, requested);
    if (seen.has(snapshot.id)) malformed();
    seen.add(snapshot.id);
    snapshots.push(snapshot);
  }
  if (seen.size !== requested.size) malformed();

  if (new TextEncoder().encode(JSON.stringify(snapshots)).length > QUICK_HISTORY_MAX_BYTES) {
    throw new QuickHistoryReadError("oversized_selection");
  }
  return snapshots;
}

/** Reads every retained local action in newest-first order for an all-history backup. */
export async function readAllQuickHistory(): Promise<HistorySnapshot[]> {
  const summaries = await listRecentHistory();
  if (summaries.length === 0) return [];
  return readQuickHistory(summaries.map((summary) => summary.id));
}
