import { Storage } from "nsh";
import { ConfigurationJournalNative } from "langnext-native";
import type { ConfigurationJournalRecord } from "langnext-native";
import { recordExternalConfigurationChange } from "../../framework/configuration-access";
import {
  ConfigurationCryptoError,
  openRecovery,
  removeRecovery,
  sealRecovery,
} from "../../platform/configuration-crypto";
import type { ConfigurationV1 } from "./snapshot";

export type ConfigurationJournalState = "prepared" | "applying" | "committed";
export type ConfigurationJournalOrigin = "file" | "undo" | "sync";

/** One owner-generated write. A null value means the key was or will be absent. */
export interface ConfigurationJournalEntry {
  key: string;
  previous: string | null;
  next: string | null;
}

export interface ConfigurationJournalPayload {
  version: 1;
  transactionId: string;
  origin: ConfigurationJournalOrigin;
  entries: ConfigurationJournalEntry[];
  /** The portable configuration expected after the writes, used for verification. */
  expected: ConfigurationV1;
}

export type ConfigurationRecoveryOutcome =
  | { status: "none" }
  | { status: "prepared"; transactionId: string }
  | { status: "committed"; transactionId: string; origin: ConfigurationJournalOrigin }
  | { status: "rolled_back"; transactionId: string }
  | { status: "review_required"; transactionId: string }
  | { status: "blocked"; code: string };

export class ConfigurationRecoveryError extends Error {
  readonly code: string;
  readonly transactionId?: string;

  constructor(code: string, transactionId?: string) {
    super(code);
    this.name = "ConfigurationRecoveryError";
    this.code = code;
    if (transactionId !== undefined) this.transactionId = transactionId;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validTransactionId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function validPayload(value: unknown): value is ConfigurationJournalPayload {
  if (!isRecord(value) || value.version !== 1) return false;
  if (typeof value.transactionId !== "string" || !validTransactionId(value.transactionId)) {
    return false;
  }
  if (value.origin !== "file" && value.origin !== "undo" && value.origin !== "sync") return false;
  if (!Array.isArray(value.entries) || !isRecord(value.expected)) return false;
  const keys = new Set<string>();
  for (const entry of value.entries) {
    if (!isRecord(entry)) return false;
    if (typeof entry.key !== "string" || entry.key.length === 0 || keys.has(entry.key)) {
      return false;
    }
    keys.add(entry.key);
    if (entry.previous !== null && typeof entry.previous !== "string") return false;
    if (entry.next !== null && typeof entry.next !== "string") return false;
  }
  return true;
}

export function newConfigurationTransactionId(): string {
  return crypto.randomUUID();
}

/**
 * Seals the complete write plan (including original values and explicit absence), writes a
 * `prepared` row and reads it back before returning. Live configuration is untouched.
 */
export async function stageConfigurationJournal(
  payload: ConfigurationJournalPayload,
): Promise<ConfigurationJournalRecord> {
  if (!validPayload(payload)) throw new ConfigurationRecoveryError("journal_invalid");
  let envelope: string;
  try {
    envelope = await sealRecovery(payload.transactionId, encoder.encode(JSON.stringify(payload)));
    await ConfigurationJournalNative.writeConfigurationJournal(
      payload.transactionId,
      "prepared",
      envelope,
    );
  } catch (error) {
    if (error instanceof ConfigurationCryptoError) {
      throw new ConfigurationRecoveryError(error.code);
    }
    throw new ConfigurationRecoveryError("journal_unavailable");
  }
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (
    record === null ||
    record.transactionId !== payload.transactionId ||
    record.state !== "prepared" ||
    record.envelope !== envelope
  ) {
    throw new ConfigurationRecoveryError("journal_verify_failed");
  }
  return record;
}

/**
 * Seals and verifies a successor, then atomically exchanges the expected committed row for
 * the prepared successor. The old recovery key is retired only after the durable exchange.
 */
export async function stageSuccessorConfigurationJournal(
  payload: ConfigurationJournalPayload,
  expectedTransactionId: string,
): Promise<ConfigurationJournalRecord> {
  if (!validPayload(payload)) throw new ConfigurationRecoveryError("journal_invalid");
  let envelope: string;
  try {
    envelope = await sealRecovery(payload.transactionId, encoder.encode(JSON.stringify(payload)));
  } catch (error) {
    if (error instanceof ConfigurationCryptoError) {
      throw new ConfigurationRecoveryError(error.code);
    }
    throw new ConfigurationRecoveryError("journal_unavailable");
  }
  let exchanged: boolean;
  try {
    exchanged = await ConfigurationJournalNative.exchangeCommittedConfigurationJournal(
      expectedTransactionId,
      payload.transactionId,
      envelope,
    );
  } catch {
    throw new ConfigurationRecoveryError("journal_unavailable");
  }
  if (!exchanged) throw new ConfigurationRecoveryError("journal_conflict");
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (
    record === null ||
    record.transactionId !== payload.transactionId ||
    record.state !== "prepared" ||
    record.envelope !== envelope
  ) {
    throw new ConfigurationRecoveryError("journal_verify_failed");
  }
  try {
    await removeRecovery(expectedTransactionId);
  } catch {
    // The durable row already points at the successor; an orphaned old slot grants no access.
  }
  return record;
}
async function decodeRecord(
  record: ConfigurationJournalRecord,
): Promise<ConfigurationJournalPayload | null> {
  try {
    const opened = await openRecovery(record.transactionId, record.envelope);
    const parsed: unknown = JSON.parse(decoder.decode(opened));
    if (!validPayload(parsed) || parsed.transactionId !== record.transactionId) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function rollbackEntries(entries: readonly ConfigurationJournalEntry[]): Promise<boolean> {
  let ok = true;
  for (const entry of [...entries].reverse()) {
    try {
      if (entry.previous === null) await Storage.removeItem(entry.key);
      else await Storage.setItem(entry.key, entry.previous);
    } catch {
      ok = false;
    }
  }
  for (const entry of entries) {
    try {
      if ((await Storage.getItem(entry.key)) !== entry.previous) ok = false;
    } catch {
      ok = false;
    }
  }
  return ok;
}

async function commitState(
  transactionId: string,
  state: ConfigurationJournalState,
  envelope: string,
): Promise<void> {
  await ConfigurationJournalNative.writeConfigurationJournal(transactionId, state, envelope);
}

/**
 * Applies a staged transaction. State becomes `applying` before the first mutation; on any
 * failed write or verification the originals (including absence) are restored. A durable
 * `committed` marker is written only after every written value reads back exactly.
 */
export interface ApplyConfigurationJournalOptions {
  /** Final invariant check before committing; a rejection rolls the writes back. */
  verify?: () => Promise<boolean>;
}

export async function applyConfigurationJournal(
  payload: ConfigurationJournalPayload,
  options: ApplyConfigurationJournalOptions = {},
): Promise<ConfigurationRecoveryOutcome> {
  let record: ConfigurationJournalRecord | null;
  try {
    record = await ConfigurationJournalNative.loadConfigurationJournal();
  } catch {
    return { status: "blocked", code: "journal_unavailable" };
  }
  if (record === null) return { status: "blocked", code: "journal_missing" };
  if (record.transactionId !== payload.transactionId) {
    return { status: "blocked", code: "journal_conflict" };
  }
  const decoded = await decodeRecord(record);
  if (decoded === null) return { status: "blocked", code: "journal_unreadable" };
  if (record.state === "committed") {
    return { status: "committed", transactionId: record.transactionId, origin: decoded.origin };
  }
  if (record.state === "applying") return recoverConfigurationJournal();
  try {
    await commitState(record.transactionId, "applying", record.envelope);
  } catch {
    return { status: "blocked", code: "journal_unavailable" };
  }

  let writeFailed = false;
  for (const entry of payload.entries) {
    try {
      if (entry.next === null) await Storage.removeItem(entry.key);
      else await Storage.setItem(entry.key, entry.next);
    } catch {
      writeFailed = true;
      break;
    }
  }
  if (!writeFailed) {
    for (const entry of payload.entries) {
      try {
        if ((await Storage.getItem(entry.key)) !== entry.next) {
          writeFailed = true;
          break;
        }
      } catch {
        writeFailed = true;
        break;
      }
    }
  }
  if (!writeFailed && options.verify !== undefined) {
    try {
      if (!(await options.verify())) writeFailed = true;
    } catch {
      writeFailed = true;
    }
  }
  if (writeFailed) {
    const restored = await rollbackEntries(payload.entries);
    if (!restored) return { status: "blocked", code: "rollback_failed" };
    try {
      await ConfigurationJournalNative.clearConfigurationJournal(payload.transactionId);
      await removeRecovery(payload.transactionId);
    } catch {
      return { status: "blocked", code: "journal_unavailable" };
    }
    return { status: "rolled_back", transactionId: payload.transactionId };
  }
  try {
    await commitState(payload.transactionId, "committed", record.envelope);
  } catch {
    return { status: "blocked", code: "journal_unavailable" };
  }
  if (payload.origin === "file" || payload.origin === "undo") {
    recordExternalConfigurationChange(payload.origin);
  }
  return { status: "committed", transactionId: payload.transactionId, origin: payload.origin };
}

/**
 * Startup recovery. It performs no OS secret read when the journal is absent. Prepared plans
 * are not started; applying plans are rolled back and verified before the journal is cleared.
 * Committed plans never replay their writes and return the same durable receipt.
 */
/** Reads the active journal and its authenticated payload, or null when none exists. */
export async function readConfigurationJournalPayload(): Promise<{
  record: ConfigurationJournalRecord;
  payload: ConfigurationJournalPayload;
} | null> {
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (record === null) return null;
  const payload = await decodeRecord(record);
  if (payload === null) throw new ConfigurationRecoveryError("journal_unreadable");
  return { record, payload };
}

export async function recoverConfigurationJournal(): Promise<ConfigurationRecoveryOutcome> {
  let record: ConfigurationJournalRecord | null;
  try {
    record = await ConfigurationJournalNative.loadConfigurationJournal();
  } catch {
    return { status: "blocked", code: "journal_unavailable" };
  }
  if (record === null) return { status: "none" };
  const payload = await decodeRecord(record);
  if (payload === null) return { status: "blocked", code: "journal_unreadable" };
  if (record.state === "committed") {
    return { status: "committed", transactionId: record.transactionId, origin: payload.origin };
  }
  if (record.state === "prepared") {
    return { status: "prepared", transactionId: record.transactionId };
  }
  const restored = await rollbackEntries(payload.entries);
  if (!restored) return { status: "blocked", code: "rollback_failed" };
  try {
    await ConfigurationJournalNative.clearConfigurationJournal(record.transactionId);
    await removeRecovery(record.transactionId);
  } catch {
    return { status: "blocked", code: "journal_unavailable" };
  }
  return { status: "rolled_back", transactionId: record.transactionId };
}

/** Cancels only an authenticated, still-staged transaction; applying, unreadable and committed rows are left alone. */
export async function cancelPreparedConfigurationJournal(
  transactionId: string,
  options?: { expectedOrigin?: ConfigurationJournalOrigin | readonly ConfigurationJournalOrigin[] },
): Promise<boolean> {
  const loaded = await readConfigurationJournalPayload();
  if (loaded === null) return false;
  if (loaded.record.transactionId !== transactionId || loaded.record.state !== "prepared") {
    return false;
  }
  if (options?.expectedOrigin !== undefined) {
    const allowed = Array.isArray(options.expectedOrigin)
      ? options.expectedOrigin
      : [options.expectedOrigin];
    if (!allowed.includes(loaded.payload.origin)) return false;
  }
  const cleared = await ConfigurationJournalNative.clearConfigurationJournal(transactionId);
  if (cleared) {
    try {
      await removeRecovery(transactionId);
    } catch {
      // The journal row is already gone; an orphaned OS slot is not an active transaction.
    }
  }
  return cleared;
}

/**
 * Releases an authenticated committed receipt and its recovery slot only when transaction ID,
 * `committed` state and origin match. Returns true when cleared or already absent.
 */
export async function releaseCommittedConfigurationJournal(
  transactionId: string,
  expectedOrigin: ConfigurationJournalOrigin,
): Promise<boolean> {
  const loaded = await readConfigurationJournalPayload();
  if (loaded === null) return true;
  if (
    loaded.record.transactionId !== transactionId ||
    loaded.record.state !== "committed" ||
    loaded.payload.origin !== expectedOrigin
  ) {
    return false;
  }
  const cleared = await ConfigurationJournalNative.clearConfigurationJournal(transactionId);
  if (!cleared) return false;
  try {
    await removeRecovery(transactionId);
  } catch {
    // The durable committed receipt is already released; an orphaned OS slot grants no access.
  }
  return true;
}
