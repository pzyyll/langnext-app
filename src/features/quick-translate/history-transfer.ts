import type { HistorySnapshot } from "langnext-native";
import { isLanguageId } from "../../framework/languages";
import {
  ConfigurationCryptoError,
  CONFIGURATION_FILE_ENCODED_LIMIT,
  openFile,
  sealFile,
} from "../../platform/configuration-crypto";
import {
  configurationFilePorts,
  type ConfigurationFilePorts,
} from "../../platform/configuration-files";
import { QUICK_HISTORY_MAX_BYTES, QUICK_HISTORY_RETENTION, readQuickHistory } from "./history";
import { ConfigurationJsonNative } from "langnext-native";

export class QuickHistoryTransferError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "QuickHistoryTransferError";
    this.code = code;
  }
}

const HISTORY_FORMAT = "langnext.quickHistory";
const encoder = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function validActionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function malformed(): never {
  throw new QuickHistoryTransferError("malformed_history");
}

function validateSnapshots(raw: unknown): HistorySnapshot[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > QUICK_HISTORY_RETENTION) {
    malformed();
  }
  const ids = new Set<string>();
  const actions: HistorySnapshot[] = [];
  for (const candidate of raw) {
    if (!isRecord(candidate) || !exactKeys(candidate, ["id", "sourceText", "results"])) malformed();
    const { id, sourceText, results } = candidate;
    if (!validActionId(id) || ids.has(id)) malformed();
    ids.add(id);
    if (typeof sourceText !== "string" || !Array.isArray(results) || results.length === 0)
      malformed();
    let previousPosition = -1;
    const checkedResults: HistorySnapshot["results"] = [];
    for (const candidateResult of results) {
      if (
        !isRecord(candidateResult) ||
        !exactKeys(candidateResult, [
          "position",
          "presetName",
          "sourceLanguage",
          "targetLanguage",
          "text",
        ])
      ) {
        malformed();
      }
      const { position, presetName, sourceLanguage, targetLanguage, text } = candidateResult;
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
        typeof text !== "string" ||
        typeof sourceLanguage !== "string" ||
        typeof targetLanguage !== "string" ||
        !isLanguageId(sourceLanguage) ||
        !isLanguageId(targetLanguage)
      ) {
        malformed();
      }
      checkedResults.push({
        position,
        presetName,
        sourceLanguage,
        targetLanguage,
        text,
      });
    }
    actions.push({ id, sourceText, results: checkedResults });
  }
  return actions;
}

function encodeHistory(actions: HistorySnapshot[]): string {
  const validated = validateSnapshots(actions);
  const text = JSON.stringify({ format: HISTORY_FORMAT, version: 1, actions: validated });
  if (encoder.encode(text).byteLength > QUICK_HISTORY_MAX_BYTES) {
    throw new QuickHistoryTransferError("oversized_selection");
  }
  return text;
}

function parseHistoryEnvelope(text: string): HistorySnapshot[] {
  let parsed: unknown;
  try {
    ConfigurationJsonNative.validateStrictJson(text);
    parsed = JSON.parse(text);
  } catch {
    malformed();
  }
  if (
    !isRecord(parsed) ||
    !exactKeys(parsed, ["format", "version", "actions"]) ||
    parsed.format !== HISTORY_FORMAT ||
    parsed.version !== 1
  ) {
    malformed();
  }
  return validateSnapshots(parsed.actions);
}

function mapCryptoError(error: unknown): QuickHistoryTransferError {
  if (error instanceof ConfigurationCryptoError) return new QuickHistoryTransferError(error.code);
  return new QuickHistoryTransferError("failed");
}

function mapReadStatus(status: string): QuickHistoryTransferError {
  if (status === "cancelled") return new QuickHistoryTransferError("cancelled");
  if (status === "tooLarge") return new QuickHistoryTransferError("too_large");
  if (status === "empty") return new QuickHistoryTransferError("empty");
  if (status === "unsupported") return new QuickHistoryTransferError("unsupported");
  return new QuickHistoryTransferError("failed");
}

function mapSaveStatus(status: string): QuickHistoryTransferError {
  if (status === "cancelled") return new QuickHistoryTransferError("cancelled");
  if (status === "exists") return new QuickHistoryTransferError("exists");
  if (status === "tooLarge") return new QuickHistoryTransferError("too_large");
  if (status === "unsupported") return new QuickHistoryTransferError("unsupported");
  return new QuickHistoryTransferError("failed");
}

export interface ExportQuickHistoryOptions {
  ids: readonly string[];
  password: string;
  ports?: ConfigurationFilePorts;
  suggestedName?: string;
}

export interface ExportedQuickHistory {
  count: number;
}

/**
 * Reads the chosen complete actions through the shared history reader, seals them with the
 * history purpose and publishes one encrypted `.langnext-history` file. It never reads the
 * configuration, never writes history and never falls back to another envelope kind.
 */
export async function exportQuickHistory(
  options: ExportQuickHistoryOptions,
): Promise<ExportedQuickHistory> {
  const ports = options.ports ?? configurationFilePorts;
  if (options.password.length === 0) throw new QuickHistoryTransferError("password_required");
  let snapshots: HistorySnapshot[];
  try {
    snapshots = await readQuickHistory(options.ids);
  } catch (error) {
    const code = error instanceof Error ? error.message : "read_failed";
    throw new QuickHistoryTransferError(code);
  }
  const byId = new Map(snapshots.map((item) => [item.id, item]));
  const ordered = options.ids
    .map((id) => byId.get(id))
    .filter((item): item is HistorySnapshot => item !== undefined);
  if (ordered.length !== options.ids.length) throw new QuickHistoryTransferError("read_failed");
  const text = encodeHistory(ordered);
  let sealed: string;
  try {
    sealed = await sealFile("history", options.password, encoder.encode(text));
  } catch (error) {
    throw mapCryptoError(error);
  }
  const stem = (options.suggestedName ?? "langnext-history").replace(/\.langnext-history$/i, "");
  const saved = await ports.save("history", `${stem}.langnext-history`, encoder.encode(sealed));
  if (saved.status !== "saved") throw mapSaveStatus(saved.status);
  return { count: ordered.length };
}

export interface InspectQuickHistoryOptions {
  password: string;
  ports?: ConfigurationFilePorts;
}

export interface InspectedQuickHistory {
  actions: HistorySnapshot[];
}

/**
 * Picks a `.langnext-history` file and verifies, in order: the bounded read, the history
 * purpose authentication, strict JSON parsing and the complete history schema. The validated
 * selection is returned privately and is not written or applied by this function.
 */
export async function inspectQuickHistoryFile(
  options: InspectQuickHistoryOptions,
): Promise<InspectedQuickHistory> {
  const ports = options.ports ?? configurationFilePorts;
  const picked = await ports.pick("history");
  if (picked.status !== "read") throw mapReadStatus(picked.status);
  const name = picked.name ?? "";
  const bytes = picked.bytes;
  if (!bytes) throw new QuickHistoryTransferError("failed");
  if (
    name.length === 0 ||
    name.includes("/") ||
    name.includes("\\") ||
    !name.toLowerCase().endsWith(".langnext-history")
  ) {
    throw new QuickHistoryTransferError("unsupported");
  }
  if (bytes.byteLength > CONFIGURATION_FILE_ENCODED_LIMIT) {
    throw new QuickHistoryTransferError("too_large");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    malformed();
  }
  if (options.password.length === 0) throw new QuickHistoryTransferError("password_required");
  let plain: Uint8Array;
  try {
    plain = await openFile("history", options.password, text);
  } catch (error) {
    throw mapCryptoError(error);
  }
  if (plain.byteLength > QUICK_HISTORY_MAX_BYTES) {
    throw new QuickHistoryTransferError("oversized_selection");
  }
  let plainText: string;
  try {
    plainText = new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    malformed();
  }
  return { actions: parseHistoryEnvelope(plainText) };
}
