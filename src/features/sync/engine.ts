import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { openSync, sealSync } from "../../platform/configuration-crypto";
import type { ConfigurationReader } from "../configuration/result";
import { readConfigurationForExport } from "../configuration/credentials";
import {
  decodeSyncHead,
  encodeSyncHead,
  summarizeSyncHead,
  syncPayloadDigest,
  type SyncHead,
} from "./head";
import { saveSyncLedger, type SyncLedgerState, type SyncUploadIntent } from "./ledger";
import type { SyncProvider, SyncWriteResult } from "./provider";

export interface SyncEngineContext {
  account: string;
  writer: string;
  sessionHandle: string;
  provider: SyncProvider;
  registry: IntegrationRegistry;
  reader: ConfigurationReader;
  now(): number;
}

export class SyncEngineError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "SyncEngineError";
    this.code = code;
  }
}

export interface PreparedSyncUpload {
  ledger: SyncLedgerState;
  intent: SyncUploadIntent;
}

export type SyncUploadRecovery =
  | { status: "none"; ledger: SyncLedgerState }
  | { status: "confirmed"; ledger: SyncLedgerState }
  | { status: "retry"; ledger: SyncLedgerState }
  | { status: "paused"; reason: string; ledger: SyncLedgerState };

function requireLedgerOwner(context: SyncEngineContext, ledger: SyncLedgerState): void {
  if (ledger.account !== context.account) throw new SyncEngineError("account_mismatch");
  if (ledger.writer !== context.writer) throw new SyncEngineError("writer_mismatch");
}

function clockMatches(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if ((left[key] ?? 0) !== (right[key] ?? 0)) return false;
  }
  return true;
}

/**
 * Captures the opt-in portable payload and seals a candidate head, persists its exact bytes
 * and clock as one upload intent BEFORE any Drive call. A new device reserves its owned file
 * ID at this moment; an existing device must still have its previous known head version.
 */
export async function prepareSyncUpload(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  nextClock: Readonly<Record<string, number>>,
): Promise<PreparedSyncUpload> {
  requireLedgerOwner(context, ledger);
  if (ledger.uploadIntent !== null) throw new SyncEngineError("upload_pending");
  const captured = await readConfigurationForExport(
    context.reader,
    context.registry,
    ledger.includeCredentials,
  );
  if (!captured.ok) throw new SyncEngineError("capture_failed");
  const payload = captured.value;
  const digest = syncPayloadDigest(payload);
  let nextLedger: SyncLedgerState = ledger;
  let fileId = ledger.ownedFileId;
  let operation: "create" | "update";
  if (fileId === null) {
    fileId = await context.provider.reserveFileId();
    operation = "create";
    nextLedger = { ...nextLedger, ownedFileId: fileId };
  } else {
    operation = "update";
  }
  const previous = nextLedger.knownHeads.find((head) => head.fileId === fileId) ?? null;
  const expectedVersion = operation === "create" ? null : (previous?.version ?? null);

  const head: SyncHead = {
    version: 1,
    writer: context.writer,
    clock: nextClock,
    includeCredentials: ledger.includeCredentials,
    payload,
  };
  const text = encodeSyncHead(head);
  let sealed: string;
  try {
    sealed = await sealSync(
      context.sessionHandle,
      context.account,
      fileId,
      new TextEncoder().encode(text),
    );
  } catch {
    throw new SyncEngineError("seal_failed");
  }
  const intent: SyncUploadIntent = {
    id: crypto.randomUUID(),
    operation,
    fileId,
    expectedVersion,
    bytes: sealed,
    clock: { ...nextClock },
    digest,
    includeCredentials: ledger.includeCredentials,
  };
  nextLedger = { ...nextLedger, uploadIntent: intent };
  await saveSyncLedger(context.account, nextLedger);
  return { ledger: nextLedger, intent };
}

/** Sends the exact persisted intent bytes. Success here is not yet a ledger acknowledgement. */
export async function sendPreparedSyncUpload(
  provider: SyncProvider,
  ledger: SyncLedgerState,
): Promise<SyncWriteResult> {
  const intent = ledger.uploadIntent;
  if (intent === null) throw new SyncEngineError("no_upload_intent");
  const bytes = new TextEncoder().encode(intent.bytes);
  return intent.operation === "create"
    ? provider.createFile(intent.fileId, bytes)
    : provider.updateFile(intent.fileId, bytes);
}

/**
 * Reload-safe upload recovery. It reads the same owned file, compares the bytes with the
 * persisted intent, and authenticates the retrieved head before advancing the accepted
 * clock/digest. A different newer successor pauses sync and never gets overwritten.
 */
export async function recoverSyncUpload(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
): Promise<SyncUploadRecovery> {
  const intent = ledger.uploadIntent;
  if (intent === null) return { status: "none", ledger };
  let remote;
  try {
    remote = await context.provider.readFile(intent.fileId);
  } catch {
    return { status: "paused", reason: "upload_unverified", ledger };
  }
  const remoteText = new TextDecoder().decode(remote.bytes);
  if (remoteText === intent.bytes) {
    let head: SyncHead;
    try {
      const plain = await openSync(
        context.sessionHandle,
        context.account,
        intent.fileId,
        remoteText,
      );
      head = await decodeSyncHead(new TextDecoder().decode(plain), context.registry);
    } catch {
      return { status: "paused", reason: "authentication_failed", ledger };
    }
    if (
      head.writer !== context.writer ||
      !clockMatches(head.clock, intent.clock) ||
      head.includeCredentials !== intent.includeCredentials ||
      syncPayloadDigest(head.payload) !== intent.digest
    ) {
      return { status: "paused", reason: "verification_failed", ledger };
    }
    const summary = summarizeSyncHead(intent.fileId, head);
    const knownHeads = ledger.knownHeads
      .filter((known) => known.fileId !== intent.fileId)
      .concat({ ...summary, version: remote.version });
    const next: SyncLedgerState = {
      ...ledger,
      acceptedClock: { ...intent.clock },
      acceptedDigest: intent.digest,
      knownHeads,
      uploadIntent: null,
      lastConfirmedAt: context.now(),
    };
    await saveSyncLedger(context.account, next);
    return { status: "confirmed", ledger: next };
  }

  // Read-back differs. Only a verified unchanged predecessor permits retrying the same bytes;
  // any other successor must be reviewed instead of overwritten.
  try {
    const plain = await openSync(context.sessionHandle, context.account, intent.fileId, remoteText);
    const head = await decodeSyncHead(new TextDecoder().decode(plain), context.registry);
    const digest = syncPayloadDigest(head.payload);
    if (
      intent.expectedVersion !== null &&
      remote.version === intent.expectedVersion &&
      ledger.acceptedDigest === digest
    ) {
      return { status: "retry", ledger };
    }
  } catch {
    // An unreadable successor is still a pause, never an empty or predecessor state.
  }
  return { status: "paused", reason: "successor_changed", ledger };
}
