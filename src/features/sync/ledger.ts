import { ConfigurationJsonNative, SyncLedgerNative } from "langnext-native";
import {
  ConfigurationCryptoError,
  openLedger,
  removeLedgerKey,
  sealLedger,
} from "../../platform/configuration-crypto";
import { isSyncWriterId, type SyncHeadSummary } from "./head";
import type { SyncCredentialSummary } from "./credential-summary";

export const SYNC_LEDGER_VERSION = 1;

export interface SyncKnownHead extends SyncHeadSummary {
  version: string;
}

/** One upload intent, persisted with the exact head text before any remote write. */
export interface SyncUploadIntent {
  id: string;
  operation: "create" | "update";
  fileId: string;
  expectedVersion: string | null;
  /** Exact validated sync-head JSON text sent to Drive. */
  bytes: string;
  clock: Record<string, number>;
  digest: string;
  includeCredentials: boolean;
}

export interface SyncLedgerState {
  version: 1;
  account: string;
  writer: string | null;
  ownedFileId: string | null;
  includeCredentials: boolean;
  acceptedClock: Record<string, number>;
  acceptedDigest: string | null;
  knownHeads: SyncKnownHead[];
  pendingTransferId: string | null;
  /** Reviewed head set bound to the reserved sync transaction, at most one proposal. */
  pendingTransfer: SyncPendingTransfer | null;
  /** Transaction ID of a verified committed sync receipt awaiting journal release. */
  acknowledgedReceiptId?: string | null;
  uploadIntent: SyncUploadIntent | null;
  lastConfirmedAt: number | null;
  /** Hashes of the verified baseline's credential owners and destinations. */
  credentialSummary?: SyncCredentialSummary | null;
}

export type SyncPendingDecisionKind = "stage_remote" | "conflict" | "first_use_existing";

export interface SyncPendingTransfer {
  transactionId: string;
  reviewed: SyncHeadSummary[];
  chosenFileId: string;
  chosenVersion: string;
  /** Validated decision kind carried from review through staging into resolution. */
  decisionKind?: SyncPendingDecisionKind;
  /** Set for a reviewed conflict choice; `ready` means its staged receipt is applied. */
  resolution?: "conflict" | "ready";
}

export type SyncLedgerErrorCode =
  | "ledger_invalid"
  | "ledger_unavailable"
  | "invalid_account"
  | string;

export class SyncLedgerError extends Error {
  readonly code: SyncLedgerErrorCode;

  constructor(code: SyncLedgerErrorCode) {
    super(code);
    this.name = "SyncLedgerError";
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isClock(value: unknown): value is Record<string, number> {
  if (!isRecord(value)) return false;
  for (const [writer, counter] of Object.entries(value)) {
    if (!isSyncWriterId(writer)) return false;
    if (typeof counter !== "number" || !Number.isSafeInteger(counter) || counter <= 0) return false;
  }
  return true;
}

function isKnownHead(value: unknown): value is SyncKnownHead {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "fileId",
      "writer",
      "clock",
      "includeCredentials",
      "payloadDigest",
      "version",
    ])
  ) {
    return false;
  }
  return (
    typeof value.fileId === "string" &&
    value.fileId.length > 0 &&
    isSyncWriterId(value.writer) &&
    isClock(value.clock) &&
    Object.hasOwn(value.clock, value.writer) &&
    typeof value.includeCredentials === "boolean" &&
    typeof value.payloadDigest === "string" &&
    value.payloadDigest.length > 0 &&
    typeof value.version === "string" &&
    value.version.length > 0
  );
}

function isUploadIntent(value: unknown): value is SyncUploadIntent {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "id",
      "operation",
      "fileId",
      "expectedVersion",
      "bytes",
      "clock",
      "digest",
      "includeCredentials",
    ])
  ) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    (value.operation === "create" || value.operation === "update") &&
    typeof value.fileId === "string" &&
    value.fileId.length > 0 &&
    (value.expectedVersion === null || typeof value.expectedVersion === "string") &&
    typeof value.bytes === "string" &&
    value.bytes.length > 0 &&
    isClock(value.clock) &&
    typeof value.digest === "string" &&
    typeof value.includeCredentials === "boolean"
  );
}

function isSummary(value: unknown): value is SyncHeadSummary {
  return (
    isRecord(value) &&
    exactKeys(value, ["fileId", "writer", "clock", "includeCredentials", "payloadDigest"]) &&
    typeof value.fileId === "string" &&
    value.fileId.length > 0 &&
    isSyncWriterId(value.writer) &&
    isClock(value.clock) &&
    Object.hasOwn(value.clock, value.writer) &&
    typeof value.includeCredentials === "boolean" &&
    typeof value.payloadDigest === "string" &&
    value.payloadDigest.length > 0
  );
}

function isPendingTransfer(value: unknown): value is SyncPendingTransfer {
  if (!isRecord(value)) return false;
  const keys = ["transactionId", "reviewed", "chosenFileId", "chosenVersion"];
  const hasDecisionKind = Object.hasOwn(value, "decisionKind");
  const hasResolution = Object.hasOwn(value, "resolution");
  if (hasDecisionKind) keys.push("decisionKind");
  if (hasResolution) keys.push("resolution");
  if (!exactKeys(value, keys)) return false;
  if (
    hasDecisionKind &&
    value.decisionKind !== "stage_remote" &&
    value.decisionKind !== "conflict" &&
    value.decisionKind !== "first_use_existing"
  ) {
    return false;
  }
  if (hasResolution && value.resolution !== "conflict" && value.resolution !== "ready") {
    return false;
  }
  if (typeof value.transactionId !== "string" || value.transactionId.length === 0) return false;
  if (!Array.isArray(value.reviewed) || !value.reviewed.every(isSummary)) return false;
  return (
    typeof value.chosenFileId === "string" &&
    typeof value.chosenVersion === "string" &&
    value.chosenVersion.length > 0 &&
    value.reviewed.some((head) => head.fileId === value.chosenFileId) &&
    new Set(value.reviewed.map((head) => head.fileId)).size === value.reviewed.length
  );
}

function isCredentialSummary(value: unknown): value is SyncCredentialSummary {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        exactKeys(entry, ["owner", "destination", "digest"]) &&
        typeof entry.owner === "string" &&
        entry.owner.length > 0 &&
        typeof entry.destination === "string" &&
        entry.destination.length > 0 &&
        typeof entry.digest === "string" &&
        entry.digest.length > 0,
    )
  );
}

function validateLedger(value: unknown, account: string): SyncLedgerState {
  if (!isRecord(value)) throw new SyncLedgerError("ledger_invalid");
  const ledgerKeys = [
    "version",
    "account",
    "writer",
    "ownedFileId",
    "includeCredentials",
    "acceptedClock",
    "acceptedDigest",
    "knownHeads",
    "pendingTransferId",
    "pendingTransfer",
    "uploadIntent",
    "lastConfirmedAt",
  ];
  const optionalKeys: string[] = [];
  if (Object.hasOwn(value, "acknowledgedReceiptId")) optionalKeys.push("acknowledgedReceiptId");
  if (Object.hasOwn(value, "credentialSummary")) optionalKeys.push("credentialSummary");
  if (
    !exactKeys(value, optionalKeys.length > 0 ? [...ledgerKeys, ...optionalKeys] : ledgerKeys) ||
    (Object.hasOwn(value, "credentialSummary") &&
      value.credentialSummary !== null &&
      !isCredentialSummary(value.credentialSummary))
  ) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (
    Object.hasOwn(value, "acknowledgedReceiptId") &&
    value.acknowledgedReceiptId !== null &&
    (typeof value.acknowledgedReceiptId !== "string" ||
      !isSyncWriterId(value.acknowledgedReceiptId))
  ) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (value.version !== SYNC_LEDGER_VERSION || value.account !== account) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (value.writer !== null && !isSyncWriterId(value.writer))
    throw new SyncLedgerError("ledger_invalid");
  if (
    value.ownedFileId !== null &&
    (typeof value.ownedFileId !== "string" || value.ownedFileId.length === 0)
  ) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (typeof value.includeCredentials !== "boolean") throw new SyncLedgerError("ledger_invalid");
  if (!isClock(value.acceptedClock)) throw new SyncLedgerError("ledger_invalid");
  if (value.acceptedDigest !== null && typeof value.acceptedDigest !== "string") {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (!Array.isArray(value.knownHeads) || !value.knownHeads.every(isKnownHead)) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (value.pendingTransferId !== null && typeof value.pendingTransferId !== "string") {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (value.pendingTransfer !== null && !isPendingTransfer(value.pendingTransfer)) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if ((value.pendingTransfer === null) !== (value.pendingTransferId === null)) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (
    value.pendingTransfer !== null &&
    (value.pendingTransfer as SyncPendingTransfer).transactionId !== value.pendingTransferId
  ) {
    throw new SyncLedgerError("ledger_invalid");
  }
  const ackId =
    typeof value.acknowledgedReceiptId === "string" ? value.acknowledgedReceiptId : null;
  if (
    ackId !== null &&
    value.pendingTransferId !== null &&
    (value.pendingTransferId !== ackId ||
      (value.pendingTransfer as SyncPendingTransfer).resolution !== "ready")
  ) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (value.uploadIntent !== null && !isUploadIntent(value.uploadIntent)) {
    throw new SyncLedgerError("ledger_invalid");
  }
  if (
    value.lastConfirmedAt !== null &&
    (typeof value.lastConfirmedAt !== "number" || !Number.isFinite(value.lastConfirmedAt))
  ) {
    throw new SyncLedgerError("ledger_invalid");
  }
  return value as unknown as SyncLedgerState;
}

export function emptySyncLedger(account: string): SyncLedgerState {
  return {
    version: SYNC_LEDGER_VERSION,
    account,
    writer: null,
    ownedFileId: null,
    includeCredentials: false,
    acceptedClock: {},
    acceptedDigest: null,
    knownHeads: [],
    pendingTransferId: null,
    pendingTransfer: null,
    acknowledgedReceiptId: null,
    uploadIntent: null,
    lastConfirmedAt: null,
    credentialSummary: null,
  };
}

function ledgerError(error: unknown): SyncLedgerError {
  if (error instanceof SyncLedgerError) return error;
  if (error instanceof ConfigurationCryptoError) return new SyncLedgerError(error.code);
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (
    message === "invalid_account" ||
    message === "ledger_invalid" ||
    message === "ledger_unavailable"
  ) {
    return new SyncLedgerError(message);
  }
  return new SyncLedgerError("ledger_unavailable");
}

const RESETTABLE_LEDGER_ERROR_CODES: ReadonlySet<string> = new Set([
  "missing_key",
  "authentication_failed",
  "ledger_invalid",
  "invalid_envelope",
  "wrong_purpose",
  "wrong_profile",
  "wrong_dataset",
  "unsupported_version",
  "invalid_digest",
  "oversized",
]);

/**
 * True when the local ledger cannot be decrypted or validated and can only be recovered
 * by clearing the broken entry and reconciling from Google Drive again. Transient store
 * lock or I/O errors return false so callers retry instead of discarding state.
 */
export function isResettableSyncLedgerError(code: string): boolean {
  return RESETTABLE_LEDGER_ERROR_CODES.has(code);
}

/**
 * Reads and authenticates one account's ledger. Absence returns null; an authentication
 * failure or an invalid plaintext is an error, never an empty ledger.
 */
export async function loadSyncLedger(account: string): Promise<SyncLedgerState | null> {
  let envelope: string | null;
  try {
    envelope = await SyncLedgerNative.loadSyncLedger(account);
  } catch (error) {
    throw ledgerError(error);
  }
  if (envelope === null) return null;
  let text: string;
  try {
    const bytes = await openLedger(account, envelope);
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      ConfigurationJsonNative.validateStrictJson(text);
    } catch {
      throw new SyncLedgerError("ledger_invalid");
    }
  } catch (error) {
    throw ledgerError(error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SyncLedgerError("ledger_invalid");
  }
  return validateLedger(parsed, account);
}

/** Encrypts the complete account-scoped ledger before writing it to its SQLite row. */
export async function saveSyncLedger(account: string, state: SyncLedgerState): Promise<void> {
  if (state.account !== account) throw new SyncLedgerError("ledger_invalid");
  validateLedger(state, account);
  let envelope: string;
  try {
    envelope = await sealLedger(account, new TextEncoder().encode(JSON.stringify(state)));
  } catch (error) {
    throw ledgerError(error);
  }
  try {
    await SyncLedgerNative.saveSyncLedger(account, envelope);
  } catch (error) {
    throw ledgerError(error);
  }
}

/** Removes the ledger row first, then its dedicated OS ledger key. */
export async function clearSyncLedger(account: string): Promise<boolean> {
  let removed: boolean;
  try {
    removed = await SyncLedgerNative.removeSyncLedger(account);
    await removeLedgerKey(account);
  } catch (error) {
    throw ledgerError(error);
  }
  return removed;
}

export async function loadOrCreateSyncLedger(account: string): Promise<SyncLedgerState> {
  return (await loadSyncLedger(account)) ?? emptySyncLedger(account);
}
