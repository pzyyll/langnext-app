import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { openSync, sealSync } from "../../platform/configuration-crypto";
import type { ConfigurationReader } from "../configuration/result";
import type { ConfigurationV1 } from "../configuration/snapshot";
import {
  collectLocalCredentialBindings,
  readConfigurationForExport,
  type LocalCredentialBinding,
  type PortableCredential,
} from "../configuration/credentials";
import type { ConfigurationPayload } from "../configuration/payload";
import { previewReplacement, type ReplacementPreview } from "../configuration/replacement";
import {
  ConfigurationReplacementError,
  stageConfigurationReplacement,
} from "../configuration/replacement-application";
import {
  cancelPreparedConfigurationJournal,
  readConfigurationJournalPayload,
  releaseCommittedConfigurationJournal,
} from "../configuration/recovery";
import {
  decodeSyncHead,
  encodeSyncHead,
  summarizeSyncHead,
  syncPayloadDigest,
  type SyncHead,
  type SyncHeadSummary,
} from "./head";
import { decideSync, nextSyncClock, type SyncBaseline, type SyncDecision } from "./decision";
import {
  saveSyncLedger,
  type SyncLedgerState,
  type SyncPendingTransfer,
  type SyncUploadIntent,
} from "./ledger";
import type { SyncProvider, SyncWriteResult } from "./provider";
import {
  buildCredentialSummary,
  credentialSummaryChanges,
  sameCredentialSummary,
  type SyncCredentialSummaryChanges,
} from "./credential-summary";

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
  if (
    ledger.acknowledgedReceiptId != null ||
    (ledger.pendingTransferId !== null && ledger.pendingTransfer?.resolution !== "ready")
  ) {
    throw new SyncEngineError("pending_transfer");
  }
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

export type SyncObservation =
  | {
      ok: true;
      heads: SyncHeadSummary[];
      missingKnownHead: boolean;
      mixedSalts: boolean;
      policyChanged: boolean;
      versions: Record<string, string>;
      payloads: Record<string, SyncHead["payload"]>;
    }
  | { ok: false; reason: string };

/**
 * Lists all marked files, authenticates each bounded head with the unlocked session and
 * returns only validated clock/digest summaries. A missing previously known file is a flag,
 * never an empty Drive; salts and policy are checked against the ledger.
 */
export async function observeSyncHeads(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
): Promise<SyncObservation> {
  if (context.provider.account !== context.account)
    return { ok: false, reason: "account_mismatch" };
  let files;
  try {
    files = await context.provider.listFiles();
  } catch {
    return { ok: false, reason: "listing_failed" };
  }
  const seen = new Set<string>();
  const heads: SyncHeadSummary[] = [];
  const versions: Record<string, string> = {};
  const payloads: Record<string, SyncHead["payload"]> = {};
  let mixedSalts = false;
  let policyChanged = false;
  for (const entry of files) {
    if (seen.has(entry.id)) return { ok: false, reason: "invalid_listing" };
    seen.add(entry.id);
    let contents;
    try {
      contents = await context.provider.readFile(entry.id, entry.version);
    } catch {
      return { ok: false, reason: "head_unreadable" };
    }
    if (contents.version !== entry.version) return { ok: false, reason: "version_changed" };
    const text = new TextDecoder().decode(contents.bytes);
    let outer: unknown;
    try {
      outer = JSON.parse(text);
    } catch {
      return { ok: false, reason: "invalid_head" };
    }
    if (typeof outer !== "object" || outer === null || Array.isArray(outer)) {
      return { ok: false, reason: "invalid_head" };
    }
    const salt = (outer as Record<string, unknown>).salt;
    if (ledger.datasetSalt !== null && salt !== ledger.datasetSalt) {
      mixedSalts = true;
      continue;
    }
    let head: SyncHead;
    try {
      const plain = await openSync(context.sessionHandle, context.account, entry.id, text);
      head = await decodeSyncHead(new TextDecoder().decode(plain), context.registry);
    } catch {
      return { ok: false, reason: "authentication_failed" };
    }
    if (head.includeCredentials !== ledger.includeCredentials) policyChanged = true;
    heads.push(summarizeSyncHead(entry.id, head));
    versions[entry.id] = entry.version;
    payloads[entry.id] = head.payload;
  }
  return {
    ok: true,
    heads,
    missingKnownHead: ledger.knownHeads.some((known) => !seen.has(known.fileId)),
    mixedSalts,
    policyChanged,
    versions,
    payloads,
  };
}

export type SyncNowResult =
  | { status: "up_to_date"; ledger: SyncLedgerState }
  | { status: "published"; ledger: SyncLedgerState; version: string }
  | { status: "upload_uncertain"; ledger: SyncLedgerState }
  | { status: "first_use_empty"; ledger: SyncLedgerState }
  | {
      status: "first_use_existing";
      ledger: SyncLedgerState;
      heads: SyncHeadSummary[];
      identicalToLocal: boolean;
      previews: Record<string, ReplacementPreview | null>;
      localDigest: string;
    }
  | { status: "accepted_remote_clock"; ledger: SyncLedgerState }
  | {
      status: "credential_review_required";
      ledger: SyncLedgerState;
      localDigest: string;
      reviewed: SyncHeadSummary[];
      credentialChanges: SyncCredentialSummaryChanges;
    }
  | {
      status: "review_required";
      ledger: SyncLedgerState;
      decision: SyncDecision;
      reviewed: SyncHeadSummary[];
      previews: Record<string, ReplacementPreview | null>;
      localDigest: string;
    }
  | { status: "paused"; reason: string; ledger: SyncLedgerState }
  | { status: "busy" };

type ReviewCredentialInputs =
  | {
      ok: true;
      localCredentials?: readonly PortableCredential[];
      localBindings?: readonly LocalCredentialBinding[];
    }
  | { ok: false };

async function reviewInputsForCapture(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  capture: ConfigurationPayload,
): Promise<ReviewCredentialInputs> {
  if (ledger.includeCredentials) {
    if (capture.credentials === undefined) return { ok: false };
    return { ok: true, localCredentials: capture.credentials };
  }
  const bindings = await collectLocalCredentialBindings(
    capture.configuration,
    context.reader,
    context.registry,
  );
  if (!bindings.ok) return { ok: false };
  return { ok: true, localBindings: bindings.value };
}

function reviewPreviews(
  context: SyncEngineContext,
  current: ConfigurationV1,
  observation: { heads: SyncHeadSummary[]; payloads: Record<string, SyncHead["payload"]> },
  reviewInputs: Extract<ReviewCredentialInputs, { ok: true }>,
): Record<string, ReplacementPreview | null> {
  const previews: Record<string, ReplacementPreview | null> = {};
  for (const head of observation.heads) {
    const payload = observation.payloads[head.fileId];
    if (payload === undefined) {
      previews[head.fileId] = null;
      continue;
    }
    try {
      previews[head.fileId] = previewReplacement({
        current,
        next: payload.configuration,
        credentials: payload.credentials,
        localCredentials: reviewInputs.localCredentials,
        localBindings: reviewInputs.localBindings,
        registry: context.registry,
      });
    } catch {
      previews[head.fileId] = null;
    }
  }
  return previews;
}

export type RemoteSyncDatasetInspection =
  | { status: "empty" }
  | {
      status: "existing";
      salt: string;
      firstFileId: string;
      firstVersion: string;
      firstHeadText: string;
      fileCount: number;
    }
  | { status: "mixed_salts" }
  | { status: "invalid"; reason: string };

/**
 * Resolves a reviewed conflict once the chosen head's payload is already the local content.
 * It re-observes the same reviewed set, takes the component-wise maximum of only those clocks
 * and this accepted baseline, increments once, then persists and publishes a new head.
 */
export async function resolveSyncConflict(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  chosenFileId: string,
): Promise<SyncNowResult> {
  if (ledger.account !== context.account) return syncPaused("account_mismatch", ledger);
  if (ledger.writer !== context.writer) return syncPaused("writer_mismatch", ledger);
  if (
    ledger.uploadIntent !== null ||
    ledger.pendingTransferId !== null ||
    ledger.acknowledgedReceiptId != null
  ) {
    return syncPaused("pending_transfer", ledger);
  }
  const chosen = reviewed.find((head) => head.fileId === chosenFileId);
  if (chosen === undefined) return syncPaused("unknown_chosen_head", ledger);
  let local;
  try {
    local = await readConfigurationForExport(
      context.reader,
      context.registry,
      ledger.includeCredentials,
    );
  } catch {
    return syncPaused("capture_failed", ledger);
  }
  if (!local.ok) return syncPaused("capture_failed", ledger);
  if (syncPayloadDigest(local.value) !== chosen.payloadDigest) {
    return syncPaused("remote_not_applied", ledger);
  }
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);
  if (observed.mixedSalts) return syncPaused("mixed_salts", ledger);
  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (!sameReviewSet(observed.heads, reviewed)) return syncPaused("stale_review", ledger);
  let nextClock;
  try {
    nextClock = nextSyncClock(context.writer, [
      ledger.acceptedClock,
      ...reviewed.map((head) => head.clock),
    ]);
  } catch {
    return syncPaused("counter_overflow", ledger);
  }
  const prepared = await prepareSyncUpload(context, ledger, nextClock);
  const sent = await safeSendPreparedSyncUpload(context.provider, prepared.ledger);
  if (sent === null || sent.status !== "ok") {
    return { status: "upload_uncertain", ledger: prepared.ledger };
  }
  let confirmed = await recoverSyncUpload(context, prepared.ledger);
  if (confirmed.status === "retry") {
    const again = await safeSendPreparedSyncUpload(context.provider, confirmed.ledger);
    if (again === null || again.status !== "ok") {
      return { status: "upload_uncertain", ledger: confirmed.ledger };
    }
    confirmed = await recoverSyncUpload(context, confirmed.ledger);
  }
  if (confirmed.status === "paused") return syncPaused(confirmed.reason, confirmed.ledger);
  if (confirmed.status !== "confirmed") return syncPaused("upload_unverified", confirmed.ledger);
  const after = await syncNow(context, confirmed.ledger);
  return after;
}

/** Resolves a reviewed conflict by publishing the current local content over joined clocks. */
export async function resolveConflictWithLocal(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  localDigest: string,
): Promise<SyncNowResult> {
  if (ledger.account !== context.account) return syncPaused("account_mismatch", ledger);
  if (ledger.writer !== context.writer) return syncPaused("writer_mismatch", ledger);
  if (
    ledger.uploadIntent !== null ||
    ledger.pendingTransferId !== null ||
    ledger.acknowledgedReceiptId != null
  ) {
    return syncPaused("pending_transfer", ledger);
  }
  const local = await readConfigurationForExport(
    context.reader,
    context.registry,
    ledger.includeCredentials,
  );
  if (!local.ok) return syncPaused("capture_failed", ledger);
  if (syncPayloadDigest(local.value) !== localDigest) return syncPaused("stale_review", ledger);
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);
  if (observed.mixedSalts) return syncPaused("mixed_salts", ledger);
  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (!sameReviewSet(observed.heads, reviewed)) return syncPaused("stale_review", ledger);
  let nextClock;
  try {
    nextClock = nextSyncClock(context.writer, [
      ledger.acceptedClock,
      ...reviewed.map((head) => head.clock),
    ]);
  } catch {
    return syncPaused("counter_overflow", ledger);
  }
  let prepared;
  try {
    prepared = await prepareSyncUpload(context, ledger, nextClock);
  } catch {
    return syncPaused("prepare_failed", ledger);
  }
  const sent = await safeSendPreparedSyncUpload(context.provider, prepared.ledger);
  if (sent === null || sent.status !== "ok") {
    return { status: "upload_uncertain", ledger: prepared.ledger };
  }
  let confirmed = await recoverSyncUpload(context, prepared.ledger);
  if (confirmed.status === "retry") {
    const again = await safeSendPreparedSyncUpload(context.provider, confirmed.ledger);
    if (again === null || again.status !== "ok") {
      return { status: "upload_uncertain", ledger: confirmed.ledger };
    }
    confirmed = await recoverSyncUpload(context, confirmed.ledger);
  }
  if (confirmed.status === "paused") return syncPaused(confirmed.reason, confirmed.ledger);
  if (confirmed.status !== "confirmed") return syncPaused("upload_unverified", confirmed.ledger);
  return syncNow(context, confirmed.ledger);
}

/**
 * Publishes this device's reviewed local configuration into an existing dataset on first use.
 * The joined reviewed clocks dominate every candidate; the prepared upload intent is reused.
 */
export async function publishLocalFirstUse(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
): Promise<SyncNowResult> {
  if (ledger.account !== context.account) return syncPaused("account_mismatch", ledger);
  if (ledger.writer === null) return syncPaused("writer_missing", ledger);
  if (ledger.writer !== context.writer) return syncPaused("writer_mismatch", ledger);
  if (ledger.acceptedDigest !== null) return syncPaused("not_first_use", ledger);
  if (
    ledger.uploadIntent !== null ||
    ledger.pendingTransferId !== null ||
    ledger.acknowledgedReceiptId != null
  ) {
    return syncPaused("pending_transfer", ledger);
  }
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);
  if (observed.mixedSalts) return syncPaused("mixed_salts", ledger);
  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (!sameReviewSet(observed.heads, reviewed)) return syncPaused("stale_review", ledger);
  let nextClock;
  try {
    nextClock = nextSyncClock(
      context.writer,
      reviewed.map((head) => head.clock),
    );
  } catch {
    return syncPaused("counter_overflow", ledger);
  }
  let prepared;
  try {
    prepared = await prepareSyncUpload(context, ledger, nextClock);
  } catch {
    return syncPaused("prepare_failed", ledger);
  }
  const sent = await safeSendPreparedSyncUpload(context.provider, prepared.ledger);
  if (sent === null || sent.status !== "ok") {
    return { status: "upload_uncertain", ledger: prepared.ledger };
  }
  let confirmed = await recoverSyncUpload(context, prepared.ledger);
  if (confirmed.status === "retry") {
    const again = await safeSendPreparedSyncUpload(context.provider, confirmed.ledger);
    if (again === null || again.status !== "ok") {
      return { status: "upload_uncertain", ledger: confirmed.ledger };
    }
    confirmed = await recoverSyncUpload(context, confirmed.ledger);
  }
  if (confirmed.status === "paused") return syncPaused(confirmed.reason, confirmed.ledger);
  if (confirmed.status !== "confirmed") return syncPaused("upload_unverified", confirmed.ledger);
  return syncNow(context, confirmed.ledger);
}

/**
 * Reads only the outer envelope salt and one head for password unlock. No key is derived per
 * untrusted head and no timestamp chooses a dataset: differing salts pause for recovery.
 */
export async function inspectRemoteSyncDataset(
  provider: SyncProvider,
): Promise<RemoteSyncDatasetInspection> {
  let files;
  try {
    files = await provider.listFiles();
  } catch {
    return { status: "invalid", reason: "listing_failed" };
  }
  if (files.length === 0) return { status: "empty" };
  let chosenSalt: string | null = null;
  let firstFileId = "";
  let firstVersion = "";
  let firstHeadText = "";
  for (const entry of files) {
    let contents;
    try {
      contents = await provider.readFile(entry.id, entry.version);
    } catch {
      return { status: "invalid", reason: "head_unreadable" };
    }
    const text = new TextDecoder().decode(contents.bytes);
    let outer: unknown;
    try {
      outer = JSON.parse(text);
    } catch {
      return { status: "invalid", reason: "invalid_head" };
    }
    const salt =
      typeof outer === "object" && outer !== null && !Array.isArray(outer)
        ? (outer as Record<string, unknown>).salt
        : null;
    if (typeof salt !== "string" || salt.length === 0) {
      return { status: "invalid", reason: "invalid_head" };
    }
    if (chosenSalt === null) {
      chosenSalt = salt;
      firstFileId = entry.id;
      firstVersion = contents.version;
      firstHeadText = text;
    } else if (chosenSalt !== salt) {
      return { status: "mixed_salts" };
    }
  }
  if (chosenSalt === null) return { status: "invalid", reason: "invalid_head" };
  return {
    status: "existing",
    salt: chosenSalt,
    firstFileId,
    firstVersion,
    firstHeadText,
    fileCount: files.length,
  };
}

const activeAccounts = new Set<string>();

function syncPaused(reason: string, ledger: SyncLedgerState): SyncNowResult {
  return { status: "paused", reason, ledger };
}

async function finalizeSyncResolution(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
): Promise<SyncNowResult> {
  const pending = ledger.pendingTransfer;
  if (pending === null || pending.resolution !== "ready") {
    return syncPaused("pending_transfer", ledger);
  }
  const chosen = pending.reviewed.find((head) => head.fileId === pending.chosenFileId);
  if (chosen === undefined) return syncPaused("invalid_proposal", ledger);
  let local;
  try {
    local = await readConfigurationForExport(
      context.reader,
      context.registry,
      ledger.includeCredentials,
    );
  } catch {
    return syncPaused("capture_failed", ledger);
  }
  if (!local.ok) return syncPaused("capture_failed", ledger);
  if (syncPayloadDigest(local.value) !== chosen.payloadDigest) {
    return syncPaused("local_changed", ledger);
  }

  let nextLedger = ledger;
  if (nextLedger.uploadIntent === null) {
    const observed = await observeSyncHeads(context, nextLedger);
    if (!observed.ok) return syncPaused(observed.reason, nextLedger);
    if (observed.mixedSalts) return syncPaused("mixed_salts", nextLedger);
    if (observed.policyChanged) return syncPaused("policy_changed", nextLedger);
    if (!sameReviewSet(observed.heads, pending.reviewed)) {
      return syncPaused("stale_review", nextLedger);
    }
    let nextClock;
    try {
      nextClock = nextSyncClock(context.writer, [
        nextLedger.acceptedClock,
        ...pending.reviewed.map((head) => head.clock),
      ]);
    } catch {
      return syncPaused("counter_overflow", nextLedger);
    }
    try {
      nextLedger = (await prepareSyncUpload(context, nextLedger, nextClock)).ledger;
    } catch {
      return syncPaused("prepare_failed", nextLedger);
    }
  }
  const sent = await safeSendPreparedSyncUpload(context.provider, nextLedger);
  if (sent === null || sent.status !== "ok") {
    return { status: "upload_uncertain", ledger: nextLedger };
  }
  let confirmed = await recoverSyncUpload(context, nextLedger);
  if (confirmed.status === "retry") {
    const again = await safeSendPreparedSyncUpload(context.provider, confirmed.ledger);
    if (again === null || again.status !== "ok") {
      return { status: "upload_uncertain", ledger: confirmed.ledger };
    }
    confirmed = await recoverSyncUpload(context, confirmed.ledger);
  }
  if (confirmed.status === "paused") return syncPaused(confirmed.reason, confirmed.ledger);
  if (confirmed.status !== "confirmed") return syncPaused("upload_unverified", confirmed.ledger);
  const cleared: SyncLedgerState = {
    ...confirmed.ledger,
    pendingTransferId: null,
    pendingTransfer: null,
  };
  await saveSyncLedger(context.account, cleared);
  return syncNowInner(context, cleared);
}

async function syncNowInner(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  let ledger = initialLedger;
  if (ledger.account !== context.account) return syncPaused("account_mismatch", ledger);
  if (ledger.writer === null) return syncPaused("writer_missing", ledger);
  if (ledger.writer !== context.writer) return syncPaused("writer_mismatch", ledger);
  if (context.provider.account !== context.account) return syncPaused("account_mismatch", ledger);
  if (ledger.acknowledgedReceiptId != null) {
    return syncPaused("pending_transfer", ledger);
  }
  if (ledger.pendingTransferId !== null) {
    if (ledger.pendingTransfer?.resolution === "ready") {
      return finalizeSyncResolution(context, ledger);
    }
    return syncPaused("pending_transfer", ledger);
  }

  if (ledger.uploadIntent !== null) {
    let recovered = await recoverSyncUpload(context, ledger);
    if (recovered.status === "paused") return syncPaused(recovered.reason, recovered.ledger);
    if (recovered.status === "retry") {
      const sent = await safeSendPreparedSyncUpload(context.provider, recovered.ledger);
      if (sent === null || sent.status !== "ok") {
        return { status: "upload_uncertain", ledger: recovered.ledger };
      }
      recovered = await recoverSyncUpload(context, recovered.ledger);
    }
    if (recovered.status === "paused") return syncPaused(recovered.reason, recovered.ledger);
    if (recovered.status === "confirmed") ledger = recovered.ledger;
  }

  let captured;
  try {
    captured = await readConfigurationForExport(
      context.reader,
      context.registry,
      ledger.includeCredentials,
    );
  } catch {
    return syncPaused("capture_failed", ledger);
  }
  if (!captured.ok) return syncPaused("capture_failed", ledger);
  const localDigest = syncPayloadDigest(captured.value);
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);
  if (ledger.includeCredentials) {
    const currentSummary = await buildCredentialSummary(
      captured.value.configuration,
      captured.value.credentials ?? [],
    );
    if (ledger.acceptedDigest !== null && localDigest === ledger.acceptedDigest) {
      if (!sameCredentialSummary(ledger.credentialSummary, currentSummary)) {
        ledger = { ...ledger, credentialSummary: currentSummary };
        await saveSyncLedger(context.account, ledger);
      }
    } else {
      const approved =
        approval !== undefined &&
        approval.localDigest === localDigest &&
        sameReviewSet(observed.heads, approval.reviewed);
      const unchanged =
        ledger.credentialSummary != null &&
        sameCredentialSummary(ledger.credentialSummary, currentSummary);
      const nothingToProtect = ledger.credentialSummary == null && currentSummary.length === 0;
      if (!approved && !unchanged && !nothingToProtect) {
        return {
          status: "credential_review_required",
          ledger,
          localDigest,
          reviewed: observed.heads,
          credentialChanges: credentialSummaryChanges(ledger.credentialSummary, currentSummary),
        };
      }
    }
  }
  const baseline: SyncBaseline | null =
    ledger.acceptedDigest === null
      ? null
      : {
          clock: ledger.acceptedClock,
          digest: ledger.acceptedDigest,
          includeCredentials: ledger.includeCredentials,
        };
  const decision = decideSync({
    baseline,
    localDigest,
    includeCredentials: ledger.includeCredentials,
    writer: context.writer,
    heads: observed.heads,
    completeListing: !observed.mixedSalts,
    knownHeadMissing: observed.missingKnownHead,
    mixedSalts: observed.mixedSalts,
    policyChanged: observed.policyChanged,
  });
  if (decision.kind === "paused") return syncPaused(decision.reason, ledger);
  if (decision.kind === "none") return { status: "up_to_date", ledger };
  if (decision.kind === "first_use_empty") return { status: "first_use_empty", ledger };
  if (decision.kind === "first_use_existing") {
    if (decision.identicalToLocal && decision.heads.length === 1) {
      const head = decision.heads[0]!;
      const version = observed.versions[head.fileId];
      if (version === undefined) return syncPaused("invalid_head", ledger);
      const adopted: SyncLedgerState = {
        ...ledger,
        acceptedClock: { ...head.clock },
        acceptedDigest: head.payloadDigest,
        knownHeads: [{ ...head, version }],
        lastConfirmedAt: context.now(),
      };
      await saveSyncLedger(context.account, adopted);
      return { status: "accepted_remote_clock", ledger: adopted };
    }
    const reviewInputs = await reviewInputsForCapture(context, ledger, captured.value);
    if (!reviewInputs.ok) return syncPaused("capture_failed", ledger);
    return {
      status: "first_use_existing",
      ledger,
      heads: decision.heads,
      identicalToLocal: decision.identicalToLocal,
      previews: reviewPreviews(context, captured.value.configuration, observed, reviewInputs),
      localDigest,
    };
  }
  if (decision.kind === "accept_remote_clock") {
    const next: SyncLedgerState = {
      ...ledger,
      acceptedClock: decision.clock,
      acceptedDigest: decision.digest,
      lastConfirmedAt: context.now(),
    };
    await saveSyncLedger(context.account, next);
    return { status: "accepted_remote_clock", ledger: next };
  }
  if (decision.kind === "stage_remote" || decision.kind === "conflict") {
    const reviewInputs = await reviewInputsForCapture(context, ledger, captured.value);
    if (!reviewInputs.ok) return syncPaused("capture_failed", ledger);
    return {
      status: "review_required",
      ledger,
      decision,
      reviewed: observed.heads,
      previews: reviewPreviews(context, captured.value.configuration, observed, reviewInputs),
      localDigest,
    };
  }

  // local_only or joined_equal_heads: compute once, seal, persist intent, then send.
  let prepared;
  try {
    prepared = await prepareSyncUpload(context, ledger, decision.nextClock);
  } catch {
    return syncPaused("prepare_failed", ledger);
  }
  const sent = await safeSendPreparedSyncUpload(context.provider, prepared.ledger);
  if (sent === null || sent.status !== "ok") {
    return { status: "upload_uncertain", ledger: prepared.ledger };
  }
  let confirmed = await recoverSyncUpload(context, prepared.ledger);
  if (confirmed.status === "retry") {
    const again = await safeSendPreparedSyncUpload(context.provider, confirmed.ledger);
    if (again === null || again.status !== "ok") {
      return { status: "upload_uncertain", ledger: confirmed.ledger };
    }
    confirmed = await recoverSyncUpload(context, confirmed.ledger);
  }
  if (confirmed.status === "paused") return syncPaused(confirmed.reason, confirmed.ledger);
  if (confirmed.status !== "confirmed") return syncPaused("upload_unverified", confirmed.ledger);
  ledger = confirmed.ledger;
  const version =
    ledger.knownHeads.find((head) => head.fileId === ledger.ownedFileId)?.version ?? "";

  // Re-list after publishing to expose a concurrent branch rather than silently overlooking it.
  const afterObserved = await observeSyncHeads(context, ledger);
  if (!afterObserved.ok) return syncPaused("relist_failed", ledger);
  let localAfter;
  try {
    localAfter = await readConfigurationForExport(
      context.reader,
      context.registry,
      ledger.includeCredentials,
    );
  } catch {
    return syncPaused("capture_failed", ledger);
  }
  if (!localAfter.ok) return syncPaused("capture_failed", ledger);
  const after = decideSync({
    baseline: {
      clock: ledger.acceptedClock,
      digest: ledger.acceptedDigest!,
      includeCredentials: ledger.includeCredentials,
    },
    localDigest: syncPayloadDigest(localAfter.value),
    includeCredentials: ledger.includeCredentials,
    writer: context.writer,
    heads: afterObserved.heads,
    completeListing: !afterObserved.mixedSalts,
    knownHeadMissing: afterObserved.missingKnownHead,
    mixedSalts: afterObserved.mixedSalts,
    policyChanged: afterObserved.policyChanged,
  });
  if (after.kind === "stage_remote" || after.kind === "conflict") {
    const reviewInputs = await reviewInputsForCapture(context, ledger, localAfter.value);
    if (!reviewInputs.ok) return syncPaused("capture_failed", ledger);
    return {
      status: "review_required",
      ledger,
      decision: after,
      reviewed: afterObserved.heads,
      previews: reviewPreviews(
        context,
        localAfter.value.configuration,
        afterObserved,
        reviewInputs,
      ),
      localDigest: syncPayloadDigest(localAfter.value),
    };
  }
  if (after.kind === "paused") return syncPaused(after.reason, ledger);
  return { status: "published", ledger, version };
}

async function safeSendPreparedSyncUpload(
  provider: SyncProvider,
  ledger: SyncLedgerState,
): Promise<SyncWriteResult | null> {
  try {
    return await sendPreparedSyncUpload(provider, ledger);
  } catch {
    return null;
  }
}

/**
 * One serialized engine operation per account. It recovers a pending upload first, then
 * observes, decides, persists and sends; success is acknowledged only after authenticated readback.
 */
export interface SyncCredentialApproval {
  localDigest: string;
  reviewed: readonly SyncHeadSummary[];
}

export async function syncNow(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  if (activeAccounts.has(context.account)) return { status: "busy" };
  activeAccounts.add(context.account);
  try {
    return await syncNowInner(context, ledger, approval);
  } finally {
    activeAccounts.delete(context.account);
  }
}

function summaryKey(head: SyncHeadSummary): string {
  const clock = Object.keys(head.clock)
    .sort()
    .map((key) => `${key}=${head.clock[key]}`)
    .join(",");
  return JSON.stringify([
    head.fileId,
    head.writer,
    clock,
    head.includeCredentials,
    head.payloadDigest,
  ]);
}

function sameReviewSet(
  left: readonly SyncHeadSummary[],
  right: readonly SyncHeadSummary[],
): boolean {
  if (left.length !== right.length) return false;
  const a = left.map(summaryKey).sort();
  const b = right.map(summaryKey).sort();
  return a.every((value, index) => value === b[index]);
}

export interface StageSyncReplacementInput {
  context: SyncEngineContext;
  ledger: SyncLedgerState;
  reviewed: readonly SyncHeadSummary[];
  chosenFileId: string;
  /** Digest of the local configuration shown in this review; a later edit is stale. */
  localDigest?: string;
  /** Separate user consent for adding, replacing, removing or clearing credential bindings. */
  consentConfirmed?: boolean;
}

export type StageSyncReplacementResult =
  | { status: "staged"; ledger: SyncLedgerState; transactionId: string }
  | { status: "unchanged"; ledger: SyncLedgerState }
  | { status: "paused"; reason: string; ledger: SyncLedgerState };

/**
 * Validates the exact reviewed head set against a fresh observation, reserves a UUID in the
 * encrypted ledger, then asks stage C to stage the selected remote configuration with that
 * transaction ID and sync origin. The previous accepted baseline is not changed here.
 */
export async function stageSyncReplacement(
  input: StageSyncReplacementInput,
): Promise<StageSyncReplacementResult> {
  const { context, ledger, reviewed, chosenFileId, localDigest: reviewedLocalDigest } = input;
  if (ledger.account !== context.account)
    return { status: "paused", reason: "account_mismatch", ledger };
  if (ledger.writer === null) return { status: "paused", reason: "writer_missing", ledger };
  if (ledger.writer !== context.writer)
    return { status: "paused", reason: "writer_mismatch", ledger };
  if (
    ledger.uploadIntent !== null ||
    ledger.pendingTransferId !== null ||
    ledger.acknowledgedReceiptId != null
  ) {
    return { status: "paused", reason: "pending_transfer", ledger };
  }
  if (!reviewed.some((head) => head.fileId === chosenFileId)) {
    return { status: "paused", reason: "unknown_chosen_head", ledger };
  }
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return { status: "paused", reason: observed.reason, ledger };
  if (observed.mixedSalts) return { status: "paused", reason: "mixed_salts", ledger };
  if (observed.policyChanged) return { status: "paused", reason: "policy_changed", ledger };
  if (!sameReviewSet(observed.heads, reviewed)) {
    return { status: "paused", reason: "stale_review", ledger };
  }
  const chosen = observed.heads.find((head) => head.fileId === chosenFileId);
  const chosenVersion = observed.versions[chosenFileId];
  if (chosen === undefined || chosenVersion === undefined) {
    return { status: "paused", reason: "unknown_chosen_head", ledger };
  }

  let chosenHead;
  try {
    const contents = await context.provider.readFile(chosenFileId, chosenVersion);
    const plain = await openSync(
      context.sessionHandle,
      context.account,
      chosenFileId,
      new TextDecoder().decode(contents.bytes),
    );
    chosenHead = await decodeSyncHead(new TextDecoder().decode(plain), context.registry);
  } catch {
    return { status: "paused", reason: "stale_review", ledger };
  }
  if (summaryKey(summarizeSyncHead(chosenFileId, chosenHead)) !== summaryKey(chosen)) {
    return { status: "paused", reason: "stale_review", ledger };
  }

  const local = await readConfigurationForExport(
    context.reader,
    context.registry,
    ledger.includeCredentials,
  );
  if (!local.ok) return { status: "paused", reason: "capture_failed", ledger };
  const localDigest = syncPayloadDigest(local.value);
  if (reviewedLocalDigest !== undefined) {
    if (reviewedLocalDigest !== localDigest) {
      return { status: "paused", reason: "stale_review", ledger };
    }
  } else if (ledger.acceptedDigest !== null && localDigest !== ledger.acceptedDigest) {
    return { status: "paused", reason: "local_changed", ledger };
  }
  const conflictResolution =
    ledger.acceptedDigest !== null && localDigest !== ledger.acceptedDigest;
  const reviewInputs = await reviewInputsForCapture(context, ledger, local.value);
  if (!reviewInputs.ok) return { status: "paused", reason: "capture_failed", ledger };
  let preview;
  try {
    preview = previewReplacement({
      current: local.value.configuration,
      next: chosenHead.payload.configuration,
      credentials: chosenHead.payload.credentials,
      localCredentials: reviewInputs.localCredentials,
      localBindings: reviewInputs.localBindings,
      registry: context.registry,
    });
  } catch {
    return { status: "paused", reason: "preview_failed", ledger };
  }
  const credentialChangeCount =
    preview.credentialChanges.additions +
    preview.credentialChanges.replacements +
    preview.credentialChanges.removals +
    preview.credentialChanges.missing;
  if (credentialChangeCount > 0 && input.consentConfirmed !== true) {
    return { status: "paused", reason: "consent_required", ledger };
  }

  const transactionId = crypto.randomUUID();
  const pendingTransfer: SyncPendingTransfer = {
    transactionId,
    reviewed: reviewed.map((head) => ({ ...head, clock: { ...head.clock } })),
    chosenFileId,
    chosenVersion,
    ...(conflictResolution ? { resolution: "conflict" as const } : {}),
  };
  const pendingLedger: SyncLedgerState = {
    ...ledger,
    pendingTransferId: transactionId,
    pendingTransfer,
  };
  await saveSyncLedger(context.account, pendingLedger);
  try {
    const staged = await stageConfigurationReplacement({
      previous: local.value.configuration,
      next: chosenHead.payload.configuration,
      reader: context.reader,
      registry: context.registry,
      credentials: chosenHead.payload.credentials,
      localCredentials: reviewInputs.localCredentials,
      localBindings: reviewInputs.localBindings,
      approvalDigest: preview.digest,
      transactionId,
      origin: "sync",
    });
    if (staged.status === "unchanged") {
      const cleared: SyncLedgerState = {
        ...pendingLedger,
        pendingTransferId: null,
        pendingTransfer: null,
      };
      await saveSyncLedger(context.account, cleared);
      return { status: "unchanged", ledger: cleared };
    }
    return { status: "staged", ledger: pendingLedger, transactionId };
  } catch (error) {
    let journalExists = false;
    try {
      const loaded = await readConfigurationJournalPayload();
      journalExists = loaded?.record.transactionId === transactionId;
    } catch {
      journalExists = true;
    }
    const reason = error instanceof ConfigurationReplacementError ? error.code : "stage_failed";
    if (!journalExists) {
      const cleared: SyncLedgerState = {
        ...pendingLedger,
        pendingTransferId: null,
        pendingTransfer: null,
      };
      await saveSyncLedger(context.account, cleared);
      return { status: "paused", reason, ledger: cleared };
    }
    return { status: "paused", reason, ledger: pendingLedger };
  }
}

export type SyncReplacementConfirmation =
  | { status: "none"; ledger: SyncLedgerState }
  | { status: "pending"; ledger: SyncLedgerState }
  | { status: "committed"; ledger: SyncLedgerState }
  | { status: "paused"; reason: string; ledger: SyncLedgerState };

/**
 * Consumes a committed sync-origin journal receipt idempotently. The accepted clock/digest
 * advances only when the durable transaction ID matches the ledger proposal and a fresh
 * local capture equals the chosen remote payload digest; stale previews and rollbacks do not.
 */
export async function confirmSyncReplacement(
  context: Pick<SyncEngineContext, "account" | "registry" | "reader" | "now">,
  ledger: SyncLedgerState,
): Promise<SyncReplacementConfirmation> {
  if (ledger.account !== context.account) {
    return { status: "paused", reason: "account_mismatch", ledger };
  }
  if (ledger.acknowledgedReceiptId != null) {
    const ackId = ledger.acknowledgedReceiptId;
    let loaded;
    try {
      loaded = await readConfigurationJournalPayload();
    } catch {
      return { status: "paused", reason: "journal_unreadable", ledger };
    }
    if (loaded !== null) {
      if (
        loaded.record.transactionId !== ackId ||
        loaded.record.state !== "committed" ||
        loaded.payload.origin !== "sync"
      ) {
        return { status: "paused", reason: "journal_conflict", ledger };
      }
      let released = false;
      try {
        released = await releaseCommittedConfigurationJournal(ackId, "sync");
      } catch {
        return { status: "paused", reason: "journal_unavailable", ledger };
      }
      if (!released) return { status: "paused", reason: "journal_conflict", ledger };
    }
    const cleaned: SyncLedgerState = {
      ...ledger,
      acknowledgedReceiptId: null,
    };
    await saveSyncLedger(context.account, cleaned);
    return { status: "committed", ledger: cleaned };
  }

  const pending = ledger.pendingTransfer;
  if (pending === null || ledger.pendingTransferId === null) return { status: "none", ledger };
  let loaded;
  try {
    loaded = await readConfigurationJournalPayload();
  } catch {
    return { status: "paused", reason: "journal_unreadable", ledger };
  }
  if (pending.resolution === "ready") {
    if (loaded === null) return { status: "committed", ledger };
    return { status: "paused", reason: "journal_conflict", ledger };
  }
  if (loaded === null) return { status: "pending", ledger };
  if (loaded.record.transactionId !== ledger.pendingTransferId) {
    return { status: "paused", reason: "journal_conflict", ledger };
  }
  if (loaded.record.state === "prepared") return { status: "pending", ledger };
  if (loaded.record.state === "applying") {
    return { status: "paused", reason: "recovery_required", ledger };
  }
  if (loaded.payload.origin !== "sync") {
    return { status: "paused", reason: "journal_conflict", ledger };
  }
  const chosen = pending.reviewed.find((head) => head.fileId === pending.chosenFileId);
  if (chosen === undefined) return { status: "paused", reason: "invalid_proposal", ledger };
  const captured = await readConfigurationForExport(
    context.reader,
    context.registry,
    ledger.includeCredentials,
  );
  if (!captured.ok) return { status: "paused", reason: "capture_failed", ledger };
  if (syncPayloadDigest(captured.value) !== chosen.payloadDigest) {
    return { status: "paused", reason: "local_changed", ledger };
  }
  const knownHeads = ledger.knownHeads
    .filter((head) => head.fileId !== chosen.fileId)
    .concat({ ...chosen, clock: { ...chosen.clock }, version: pending.chosenVersion });
  const savedLedger: SyncLedgerState =
    pending.resolution === "conflict"
      ? {
          ...ledger,
          knownHeads,
          pendingTransfer: { ...pending, resolution: "ready" },
          acknowledgedReceiptId: ledger.pendingTransferId,
          lastConfirmedAt: context.now(),
        }
      : {
          ...ledger,
          acceptedClock: { ...chosen.clock },
          acceptedDigest: chosen.payloadDigest,
          knownHeads,
          pendingTransferId: null,
          pendingTransfer: null,
          acknowledgedReceiptId: ledger.pendingTransferId,
          lastConfirmedAt: context.now(),
        };
  await saveSyncLedger(context.account, savedLedger);

  let released = false;
  try {
    released = await releaseCommittedConfigurationJournal(
      savedLedger.acknowledgedReceiptId!,
      "sync",
    );
  } catch {
    return { status: "paused", reason: "journal_unavailable", ledger: savedLedger };
  }
  if (!released) {
    return { status: "paused", reason: "journal_conflict", ledger: savedLedger };
  }
  const cleaned: SyncLedgerState = {
    ...savedLedger,
    acknowledgedReceiptId: null,
  };
  await saveSyncLedger(context.account, cleaned);
  return { status: "committed", ledger: cleaned };
}

/** Cancels a prepared sync transaction or a crash-before-staging ledger intent only. */
export async function cancelSyncReplacement(
  ledger: SyncLedgerState,
): Promise<{ cancelled: boolean; ledger: SyncLedgerState }> {
  if (
    ledger.acknowledgedReceiptId != null ||
    ledger.pendingTransferId === null ||
    ledger.pendingTransfer === null ||
    ledger.pendingTransfer.resolution === "ready"
  ) {
    return { cancelled: false, ledger };
  }
  try {
    const loaded = await readConfigurationJournalPayload();
    if (loaded !== null) {
      if (loaded.record.transactionId !== ledger.pendingTransferId)
        return { cancelled: false, ledger };
      if (loaded.record.state !== "prepared") return { cancelled: false, ledger };
      if (loaded.payload.origin !== "sync") return { cancelled: false, ledger };
      if (
        !(await cancelPreparedConfigurationJournal(ledger.pendingTransferId, {
          expectedOrigin: "sync",
        }))
      ) {
        return { cancelled: false, ledger };
      }
    }
  } catch {
    return { cancelled: false, ledger };
  }
  const cleared: SyncLedgerState = {
    ...ledger,
    pendingTransferId: null,
    pendingTransfer: null,
  };
  await saveSyncLedger(ledger.account, cleared);
  return { cancelled: true, ledger: cleared };
}
