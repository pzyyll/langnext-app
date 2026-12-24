import type { IntegrationRegistry } from "../../framework/integrations/registry";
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
  activatePreparedConfigurationReplacement,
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
  emptySyncLedger,
  loadSyncLedger,
  saveSyncLedger,
  type SyncLedgerState,
  type SyncPendingDecisionKind,
  type SyncPendingTransfer,
  type SyncUploadIntent,
} from "./ledger";
import { SyncProviderError, type SyncProvider, type SyncWriteResult } from "./provider";
import {
  buildCredentialSummary,
  credentialSummaryChanges,
  sameCredentialSummary,
  type SyncCredentialSummaryChanges,
} from "./credential-summary";

export interface SyncEngineContext {
  account: string;
  writer: string;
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
  verifiedCapture?: ConfigurationPayload,
): Promise<PreparedSyncUpload> {
  return withSyncAccountLock(context.account, () =>
    prepareSyncUploadInner(context, ledger, nextClock, verifiedCapture),
  );
}

async function prepareSyncUploadInner(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  nextClock: Readonly<Record<string, number>>,
  verifiedCapture?: ConfigurationPayload,
): Promise<PreparedSyncUpload> {
  requireLedgerOwner(context, ledger);
  if (
    ledger.acknowledgedReceiptId != null ||
    (ledger.pendingTransferId !== null && ledger.pendingTransfer?.resolution !== "ready")
  ) {
    throw new SyncEngineError("pending_transfer");
  }
  if (ledger.uploadIntent !== null) throw new SyncEngineError("upload_pending");
  let payload: ConfigurationPayload;
  if (verifiedCapture !== undefined) {
    payload = verifiedCapture;
  } else {
    const captured = await readConfigurationForExport(
      context.reader,
      context.registry,
      ledger.includeCredentials,
    );
    if (!captured.ok) throw new SyncEngineError("capture_failed");
    payload = captured.value;
  }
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
  const intent: SyncUploadIntent = {
    id: crypto.randomUUID(),
    operation,
    fileId,
    expectedVersion,
    bytes: text,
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
  return withSyncAccountLock(ledger.account, () => sendPreparedSyncUploadInner(provider, ledger));
}

async function sendPreparedSyncUploadInner(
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
  return withSyncAccountLock(context.account, () => recoverSyncUploadInner(context, ledger));
}

async function recoverSyncUploadInner(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
): Promise<SyncUploadRecovery> {
  const intent = ledger.uploadIntent;
  if (intent === null) return { status: "none", ledger };
  let remote;
  try {
    remote = await context.provider.readFile(intent.fileId);
  } catch (caught) {
    if (
      intent.operation === "create" &&
      caught instanceof SyncProviderError &&
      caught.code === "not_found"
    ) {
      let entries;
      try {
        entries = await context.provider.listFiles();
      } catch {
        return { status: "paused", reason: "upload_unverified", ledger };
      }
      const known = new Map(ledger.knownHeads.map((item) => [item.fileId, item.version]));
      const unchangedPredecessors =
        entries.length === known.size &&
        entries.every((entry) => known.get(entry.id) === entry.version);
      if (unchangedPredecessors) return { status: "retry", ledger };
      return { status: "paused", reason: "successor_changed", ledger };
    }
    return { status: "paused", reason: "upload_unverified", ledger };
  }
  const remoteText = new TextDecoder().decode(remote.bytes);
  if (remoteText === intent.bytes) {
    let head: SyncHead;
    try {
      head = await decodeSyncHead(remoteText, context.registry);
    } catch {
      return { status: "paused", reason: "invalid_head", ledger };
    }
    if (
      head.writer !== context.writer ||
      !clockMatches(head.clock, intent.clock) ||
      head.includeCredentials !== intent.includeCredentials ||
      syncPayloadDigest(head.payload) !== intent.digest
    ) {
      return { status: "paused", reason: "verification_failed", ledger };
    }
    const credentialSummary = head.includeCredentials
      ? await buildCredentialSummary(head.payload.configuration, head.payload.credentials ?? [])
      : null;
    const summary = summarizeSyncHead(intent.fileId, head);
    const knownHeads = ledger.knownHeads
      .filter((known) => known.fileId !== intent.fileId)
      .concat({ ...summary, version: remote.version });
    const clearingReadyPending = ledger.pendingTransfer?.resolution === "ready";
    const next: SyncLedgerState = {
      ...ledger,
      acceptedClock: { ...intent.clock },
      acceptedDigest: intent.digest,
      knownHeads,
      uploadIntent: null,
      ...(clearingReadyPending ? { pendingTransferId: null, pendingTransfer: null } : {}),
      lastConfirmedAt: context.now(),
      credentialSummary,
    };
    await saveSyncLedger(context.account, next);
    return { status: "confirmed", ledger: next };
  }

  // Read-back differs. Only a verified unchanged predecessor permits retrying the same bytes;
  // any other successor must be reviewed instead of overwritten.
  try {
    const head = await decodeSyncHead(remoteText, context.registry);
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
      policyChanged: boolean;
      versions: Record<string, string>;
      payloads: Record<string, SyncHead["payload"]>;
    }
  | { ok: false; reason: string };

/**
 * Lists all marked files, validates each bounded JSON head and returns only validated
 * clock/digest summaries. A missing previously known file is a flag, never an empty Drive;
 * policy is checked against the ledger.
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
    let head: SyncHead;
    try {
      head = await decodeSyncHead(text, context.registry);
    } catch {
      return { ok: false, reason: "invalid_head" };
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
      reviewed: SyncHeadSummary[];
      identicalToLocal: boolean;
      previews: Record<string, ReplacementPreview | null>;
      localDigest: string;
    }
  | { status: "accepted_remote_clock"; ledger: SyncLedgerState }
  | {
      status: "credential_review_required";
      ledger: SyncLedgerState;
      action: SyncPublishAction;
      chosenFileId?: string;
      localDigest: string;
      reviewed: SyncHeadSummary[];
      versions: Readonly<Record<string, string>>;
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
      includeCredentials: boolean;
      firstFileId: string;
      firstVersion: string;
      firstHeadText: string;
      fileCount: number;
    }
  | { status: "invalid"; reason: string };

export type SyncPublishAction =
  | "create_first"
  | "first_use_local"
  | "sync_local"
  | "conflict_local"
  | "conflict_remote";

export interface SyncCredentialApproval {
  account: string;
  includeCredentials: boolean;
  writer: string;
  action: SyncPublishAction;
  chosenFileId?: string;
  localDigest: string;
  reviewed: readonly SyncHeadSummary[];
  versions: Readonly<Record<string, string>>;
}

function sameVersions(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key]);
}

function sameObservedState(
  observed: Extract<SyncObservation, { ok: true }>,
  reviewed: readonly SyncHeadSummary[],
  versions: Readonly<Record<string, string>>,
): boolean {
  return sameReviewSet(observed.heads, reviewed) && sameVersions(observed.versions, versions);
}

function approvalMatchesPlan(
  approval: SyncCredentialApproval | undefined,
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  action: SyncPublishAction,
  chosenFileId: string | undefined,
  localDigest: string,
  observed: Extract<SyncObservation, { ok: true }>,
): boolean {
  if (approval === undefined) return false;
  if (approval.account !== context.account) return false;

  if (approval.includeCredentials !== ledger.includeCredentials) return false;
  if (approval.writer !== context.writer) return false;
  if (approval.action !== action) return false;
  if ((approval.chosenFileId ?? undefined) !== (chosenFileId ?? undefined)) return false;
  if (approval.localDigest !== localDigest) return false;
  return sameObservedState(observed, approval.reviewed, approval.versions);
}

async function recoverOrRetryPendingIntent(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
): Promise<
  | { ok: true; ledger: SyncLedgerState; recoveredNow: boolean }
  | { ok: false; result: SyncNowResult }
> {
  let ledger = initialLedger;
  if (ledger.uploadIntent === null) {
    return { ok: true, ledger, recoveredNow: false };
  }
  let recovered = await recoverSyncUploadInner(context, ledger);
  if (recovered.status === "paused") {
    return { ok: false, result: syncPaused(recovered.reason, recovered.ledger) };
  }
  if (recovered.status === "retry") {
    const sent = await safeSendPreparedSyncUpload(context.provider, recovered.ledger);
    if (sent === null || sent.status !== "ok") {
      return { ok: false, result: { status: "upload_uncertain", ledger: recovered.ledger } };
    }
    recovered = await recoverSyncUploadInner(context, recovered.ledger);
  }
  if (recovered.status === "paused") {
    return { ok: false, result: syncPaused(recovered.reason, recovered.ledger) };
  }
  if (recovered.status !== "confirmed") {
    return { ok: false, result: syncPaused("upload_unverified", recovered.ledger) };
  }
  ledger = recovered.ledger;
  if (ledger.pendingTransfer?.resolution === "ready") {
    ledger = {
      ...ledger,
      pendingTransferId: null,
      pendingTransfer: null,
    };
    await saveSyncLedger(context.account, ledger);
  }
  return { ok: true, ledger, recoveredNow: true };
}

interface AuthorizeAndPublishInput {
  context: SyncEngineContext;
  ledger: SyncLedgerState;
  action: SyncPublishAction;
  chosenFileId?: string;
  capture: ConfigurationPayload;
  localDigest: string;
  observed: Extract<SyncObservation, { ok: true }>;
  nextClock: Readonly<Record<string, number>>;
  approval?: SyncCredentialApproval;
  clearReadyPending?: boolean;
  returnPublishedResult?: boolean;
}

async function authorizeAndPublish(input: AuthorizeAndPublishInput): Promise<SyncNowResult> {
  const {
    context,
    ledger,
    action,
    chosenFileId,
    capture,
    localDigest,
    observed,
    nextClock,
    approval,
    clearReadyPending,
    returnPublishedResult,
  } = input;

  if (ledger.includeCredentials) {
    const currentSummary = await buildCredentialSummary(
      capture.configuration,
      capture.credentials ?? [],
    );
    const baselineMatches =
      ledger.credentialSummary != null &&
      sameCredentialSummary(ledger.credentialSummary, currentSummary);
    const approved = approvalMatchesPlan(
      approval,
      context,
      ledger,
      action,
      chosenFileId,
      localDigest,
      observed,
    );
    if (!baselineMatches && !approved) {
      return {
        status: "credential_review_required",
        ledger,
        action,
        ...(chosenFileId === undefined ? {} : { chosenFileId }),
        localDigest,
        reviewed: observed.heads,
        versions: { ...observed.versions },
        credentialChanges: credentialSummaryChanges(ledger.credentialSummary, currentSummary),
      };
    }
  }

  let prepared;
  try {
    prepared = await prepareSyncUploadInner(context, ledger, nextClock, capture);
  } catch {
    return syncPaused("prepare_failed", ledger);
  }
  const sent = await safeSendPreparedSyncUpload(context.provider, prepared.ledger);
  if (sent === null || sent.status !== "ok") {
    return { status: "upload_uncertain", ledger: prepared.ledger };
  }
  let confirmed = await recoverSyncUploadInner(context, prepared.ledger);
  if (confirmed.status === "retry") {
    const again = await safeSendPreparedSyncUpload(context.provider, confirmed.ledger);
    if (again === null || again.status !== "ok") {
      return { status: "upload_uncertain", ledger: confirmed.ledger };
    }
    confirmed = await recoverSyncUploadInner(context, confirmed.ledger);
  }
  if (confirmed.status === "paused") return syncPaused(confirmed.reason, confirmed.ledger);
  if (confirmed.status !== "confirmed") return syncPaused("upload_unverified", confirmed.ledger);

  let nextLedger = confirmed.ledger;
  if (
    clearReadyPending === true &&
    (nextLedger.pendingTransferId !== null || nextLedger.pendingTransfer !== null)
  ) {
    nextLedger = {
      ...nextLedger,
      pendingTransferId: null,
      pendingTransfer: null,
    };
    await saveSyncLedger(context.account, nextLedger);
  }
  if (returnPublishedResult !== true) {
    return syncNowInner(context, nextLedger);
  }
  const version =
    nextLedger.knownHeads.find((head) => head.fileId === nextLedger.ownedFileId)?.version ?? "";
  // Re-list after publishing to expose a concurrent branch rather than silently overlooking it.
  const afterObserved = await observeSyncHeads(context, nextLedger);
  if (!afterObserved.ok) return syncPaused("relist_failed", nextLedger);
  let localAfter;
  try {
    localAfter = await readConfigurationForExport(
      context.reader,
      context.registry,
      nextLedger.includeCredentials,
    );
  } catch {
    return syncPaused("capture_failed", nextLedger);
  }
  if (!localAfter.ok) return syncPaused("capture_failed", nextLedger);
  const after = decideSync({
    baseline: {
      clock: nextLedger.acceptedClock,
      digest: nextLedger.acceptedDigest!,
      includeCredentials: nextLedger.includeCredentials,
    },
    localDigest: syncPayloadDigest(localAfter.value),
    includeCredentials: nextLedger.includeCredentials,
    writer: context.writer,
    heads: afterObserved.heads,
    completeListing: true,
    knownHeadMissing: afterObserved.missingKnownHead,

    policyChanged: afterObserved.policyChanged,
  });
  if (after.kind === "stage_remote" || after.kind === "conflict") {
    const reviewInputs = await reviewInputsForCapture(context, nextLedger, localAfter.value);
    if (!reviewInputs.ok) return syncPaused("capture_failed", nextLedger);
    return {
      status: "review_required",
      ledger: nextLedger,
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
  if (after.kind === "paused") return syncPaused(after.reason, nextLedger);
  return { status: "published", ledger: nextLedger, version };
}

/**
 * Publishes the very first head into an empty dataset. Re-lists before reserving an ID or writing
 * so a concurrently created dataset sends the user back to join instead of overwriting.
 */
export async function createFirstSyncCopy(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  return withSyncAccountLock(context.account, () =>
    createFirstSyncCopyInner(context, initialLedger, approval),
  );
}

async function createFirstSyncCopyInner(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  if (initialLedger.account !== context.account)
    return syncPaused("account_mismatch", initialLedger);
  if (initialLedger.writer === null) return syncPaused("writer_missing", initialLedger);
  if (initialLedger.writer !== context.writer) return syncPaused("writer_mismatch", initialLedger);
  if (initialLedger.acknowledgedReceiptId != null || initialLedger.pendingTransferId !== null) {
    return syncPaused("pending_transfer", initialLedger);
  }
  const recovered = await recoverOrRetryPendingIntent(context, initialLedger);
  if (!recovered.ok) return recovered.result;
  if (recovered.recoveredNow) return syncNowInner(context, recovered.ledger);
  const ledger = recovered.ledger;
  if (ledger.acceptedDigest !== null) return syncPaused("not_first_use", ledger);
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
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);

  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (observed.heads.length > 0) {
    return syncNowInner(context, ledger);
  }
  return authorizeAndPublish({
    context,
    ledger,
    action: "create_first",
    capture: captured.value,
    localDigest: syncPayloadDigest(captured.value),
    observed,
    nextClock: { [context.writer]: 1 },
    approval,
    returnPublishedResult: true,
  });
}

/**
 * Resolves a reviewed conflict once the chosen head's payload is already the local content.
 * It re-observes the same reviewed set, takes the component-wise maximum of only those clocks
 * and this accepted baseline, increments once, then persists and publishes a new head.
 */
export async function resolveSyncConflict(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  chosenFileId: string,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  return withSyncAccountLock(context.account, () =>
    resolveSyncConflictInner(context, initialLedger, reviewed, chosenFileId, approval),
  );
}

async function resolveSyncConflictInner(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  chosenFileId: string,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  if (initialLedger.account !== context.account)
    return syncPaused("account_mismatch", initialLedger);
  if (initialLedger.writer !== context.writer) return syncPaused("writer_mismatch", initialLedger);
  if (initialLedger.pendingTransferId !== null || initialLedger.acknowledgedReceiptId != null) {
    return syncPaused("pending_transfer", initialLedger);
  }
  const recovered = await recoverOrRetryPendingIntent(context, initialLedger);
  if (!recovered.ok) return recovered.result;
  if (recovered.recoveredNow) return syncNowInner(context, recovered.ledger);
  const ledger = recovered.ledger;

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
  const localDigest = syncPayloadDigest(local.value);
  if (localDigest !== chosen.payloadDigest) {
    return syncPaused("remote_not_applied", ledger);
  }
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);

  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (!sameReviewSet(observed.heads, reviewed)) return syncPaused("stale_review", ledger);
  const freshDecision = evaluateDecisionForObserved(context, ledger, localDigest, observed);
  const validated = validatedChoiceDecision(freshDecision, chosenFileId);
  if (!validated.ok) return syncPaused(validated.reason, ledger);
  if (!validated.conflictResolution) {
    if (validated.kind === "first_use_existing") {
      return syncNowInner(context, ledger, approval);
    }
    return syncPaused("stale_review", ledger);
  }
  let nextClock;
  try {
    nextClock = nextSyncClock(context.writer, [
      ledger.acceptedClock,
      ...observed.heads.map((head) => head.clock),
    ]);
  } catch {
    return syncPaused("counter_overflow", ledger);
  }
  return authorizeAndPublish({
    context,
    ledger,
    action: "conflict_remote",
    chosenFileId,
    capture: local.value,
    localDigest,
    observed,
    nextClock,
    approval,
  });
}

/** Resolves a reviewed conflict by publishing the current local content over joined clocks. */
export async function resolveConflictWithLocal(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  localDigest: string,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  return withSyncAccountLock(context.account, () =>
    resolveConflictWithLocalInner(context, initialLedger, reviewed, localDigest, approval),
  );
}

async function resolveConflictWithLocalInner(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  localDigest: string,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  if (initialLedger.account !== context.account)
    return syncPaused("account_mismatch", initialLedger);
  if (initialLedger.writer !== context.writer) return syncPaused("writer_mismatch", initialLedger);
  if (initialLedger.pendingTransferId !== null || initialLedger.acknowledgedReceiptId != null) {
    return syncPaused("pending_transfer", initialLedger);
  }
  const recovered = await recoverOrRetryPendingIntent(context, initialLedger);
  if (!recovered.ok) return recovered.result;
  if (recovered.recoveredNow) return syncNowInner(context, recovered.ledger);
  const ledger = recovered.ledger;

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
  const freshDigest = syncPayloadDigest(local.value);
  if (freshDigest !== localDigest) return syncPaused("stale_review", ledger);
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);

  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (!sameReviewSet(observed.heads, reviewed)) return syncPaused("stale_review", ledger);
  const freshDecision = evaluateDecisionForObserved(context, ledger, freshDigest, observed);
  if (freshDecision.kind === "paused") return syncPaused(freshDecision.reason, ledger);
  if (freshDecision.kind !== "conflict") return syncPaused("stale_review", ledger);
  let nextClock;
  try {
    nextClock = nextSyncClock(context.writer, [
      ledger.acceptedClock,
      ...observed.heads.map((head) => head.clock),
    ]);
  } catch {
    return syncPaused("counter_overflow", ledger);
  }
  return authorizeAndPublish({
    context,
    ledger,
    action: "conflict_local",
    capture: local.value,
    localDigest: freshDigest,
    observed,
    nextClock,
    approval,
  });
}

/**
 * Publishes this device's reviewed local configuration into an existing dataset on first use.
 * The joined reviewed clocks dominate every candidate; the prepared upload intent is reused.
 */
export async function publishLocalFirstUse(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  return withSyncAccountLock(context.account, () =>
    publishLocalFirstUseInner(context, initialLedger, reviewed, approval),
  );
}

async function publishLocalFirstUseInner(
  context: SyncEngineContext,
  initialLedger: SyncLedgerState,
  reviewed: readonly SyncHeadSummary[],
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  if (initialLedger.account !== context.account)
    return syncPaused("account_mismatch", initialLedger);
  if (initialLedger.writer === null) return syncPaused("writer_missing", initialLedger);
  if (initialLedger.writer !== context.writer) return syncPaused("writer_mismatch", initialLedger);
  if (initialLedger.pendingTransferId !== null || initialLedger.acknowledgedReceiptId != null) {
    return syncPaused("pending_transfer", initialLedger);
  }
  const recovered = await recoverOrRetryPendingIntent(context, initialLedger);
  if (!recovered.ok) return recovered.result;
  if (recovered.recoveredNow) return syncNowInner(context, recovered.ledger);
  const ledger = recovered.ledger;
  if (ledger.acceptedDigest !== null) return syncPaused("not_first_use", ledger);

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
  const localDigest = syncPayloadDigest(local.value);
  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);

  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (!sameReviewSet(observed.heads, reviewed)) return syncPaused("stale_review", ledger);
  const freshDecision = evaluateDecisionForObserved(context, ledger, localDigest, observed);
  if (freshDecision.kind === "paused") return syncPaused(freshDecision.reason, ledger);
  if (freshDecision.kind !== "first_use_existing") return syncPaused("stale_review", ledger);
  let nextClock;
  try {
    nextClock = nextSyncClock(
      context.writer,
      observed.heads.map((head) => head.clock),
    );
  } catch {
    return syncPaused("counter_overflow", ledger);
  }
  return authorizeAndPublish({
    context,
    ledger,
    action: "first_use_local",
    capture: local.value,
    localDigest,
    observed,
    nextClock,
    approval,
  });
}

function authRequiredReason(error: unknown): string | null {
  if (
    error instanceof Error &&
    error.name === "GoogleDriveAuthError" &&
    (error.message === "reconnect_required" ||
      error.message === "invalid_grant" ||
      error.message === "not_configured")
  ) {
    return error.message;
  }
  return null;
}

/** Validates every existing head and reports the dataset's credential policy from it. */
export async function inspectRemoteSyncDataset(
  provider: SyncProvider,
  registry: IntegrationRegistry,
): Promise<RemoteSyncDatasetInspection> {
  let files;
  try {
    files = await provider.listFiles();
  } catch (caught) {
    return { status: "invalid", reason: authRequiredReason(caught) ?? "listing_failed" };
  }
  if (files.length === 0) return { status: "empty" };
  let firstFileId = "";
  let firstVersion = "";
  let firstHeadText = "";
  let includeCredentials: boolean | null = null;
  for (const entry of files) {
    let contents;
    try {
      contents = await provider.readFile(entry.id, entry.version);
    } catch (caught) {
      return { status: "invalid", reason: authRequiredReason(caught) ?? "head_unreadable" };
    }
    if (contents.version !== entry.version) {
      return { status: "invalid", reason: "version_changed" };
    }
    const text = new TextDecoder().decode(contents.bytes);
    let head: SyncHead;
    try {
      head = await decodeSyncHead(text, registry);
    } catch {
      return { status: "invalid", reason: "invalid_head" };
    }
    if (includeCredentials === null) {
      includeCredentials = head.includeCredentials;
      firstFileId = entry.id;
      firstVersion = contents.version;
      firstHeadText = text;
    } else if (includeCredentials !== head.includeCredentials) {
      return { status: "invalid", reason: "policy_changed" };
    }
  }
  if (includeCredentials === null) return { status: "invalid", reason: "invalid_head" };
  return {
    status: "existing",
    includeCredentials,
    firstFileId,
    firstVersion,
    firstHeadText,
    fileCount: files.length,
  };
}

const LOCKS_KEY = "__langnextSyncAccountLocksV1__";

function accountLocks(): Map<string, Promise<void>> {
  const host = globalThis as unknown as Record<string, Map<string, Promise<void>> | undefined>;
  let map = host[LOCKS_KEY];
  if (map === undefined) {
    map = new Map();
    host[LOCKS_KEY] = map;
  }
  return map;
}

/**
 * Serializes all state-changing sync operations for one account strictly FIFO so concurrent
 * UI and background operations never interleave Drive writes or overwrite ledger updates.
 */
export async function withSyncAccountLock<T>(account: string, task: () => Promise<T>): Promise<T> {
  const locks = accountLocks();
  const previous = locks.get(account) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  locks.set(account, tail);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (locks.get(account) === tail) locks.delete(account);
  }
}

function syncPaused(reason: string, ledger: SyncLedgerState): SyncNowResult {
  return { status: "paused", reason, ledger };
}

async function finalizeSyncResolution(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  approval?: SyncCredentialApproval,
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
  const localDigest = syncPayloadDigest(local.value);

  const observed = await observeSyncHeads(context, ledger);
  if (!observed.ok) return syncPaused(observed.reason, ledger);

  if (observed.policyChanged) return syncPaused("policy_changed", ledger);
  if (localDigest !== chosen.payloadDigest || !sameReviewSet(observed.heads, pending.reviewed)) {
    const cleared: SyncLedgerState = {
      ...ledger,
      pendingTransferId: null,
      pendingTransfer: null,
    };
    await saveSyncLedger(context.account, cleared);
    return syncNowInner(context, cleared);
  }
  let nextClock;
  try {
    nextClock = nextSyncClock(context.writer, [
      ledger.acceptedClock,
      ...observed.heads.map((head) => head.clock),
    ]);
  } catch {
    return syncPaused("counter_overflow", ledger);
  }
  return authorizeAndPublish({
    context,
    ledger,
    action: "conflict_remote",
    chosenFileId: pending.chosenFileId,
    capture: local.value,
    localDigest,
    observed,
    nextClock,
    approval,
    clearReadyPending: true,
  });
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

  const recovered = await recoverOrRetryPendingIntent(context, ledger);
  if (!recovered.ok) return recovered.result;
  ledger = recovered.ledger;

  if (ledger.pendingTransferId !== null) {
    if (ledger.pendingTransfer?.resolution === "ready") {
      return finalizeSyncResolution(context, ledger, approval);
    }
    return syncPaused("pending_transfer", ledger);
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
    completeListing: true,
    knownHeadMissing: observed.missingKnownHead,

    policyChanged: observed.policyChanged,
  });
  if (decision.kind === "paused") return syncPaused(decision.reason, ledger);
  if (decision.kind === "none") return { status: "up_to_date", ledger };
  if (decision.kind === "first_use_empty") return { status: "first_use_empty", ledger };
  if (decision.kind === "first_use_existing") {
    if (decision.identicalToLocal && decision.heads.length === 1) {
      const head = decision.heads[0]!;
      const version = observed.versions[head.fileId];
      const adoptedPayload = observed.payloads[head.fileId];
      if (version === undefined || adoptedPayload === undefined) {
        return syncPaused("invalid_head", ledger);
      }
      const credentialSummary = ledger.includeCredentials
        ? await buildCredentialSummary(
            adoptedPayload.configuration,
            adoptedPayload.credentials ?? [],
          )
        : null;
      const adopted: SyncLedgerState = {
        ...ledger,
        acceptedClock: { ...head.clock },
        acceptedDigest: head.payloadDigest,
        knownHeads: [{ ...head, version }],
        lastConfirmedAt: context.now(),
        credentialSummary,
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
      reviewed: observed.heads,
      identicalToLocal: decision.identicalToLocal,
      previews: reviewPreviews(context, captured.value.configuration, observed, reviewInputs),
      localDigest,
    };
  }
  if (decision.kind === "accept_remote_clock") {
    const matchedHead = observed.heads.find((head) => head.payloadDigest === decision.digest);
    const matchedPayload =
      matchedHead !== undefined ? observed.payloads[matchedHead.fileId] : undefined;
    const credentialSummary = ledger.includeCredentials
      ? matchedPayload !== undefined
        ? await buildCredentialSummary(
            matchedPayload.configuration,
            matchedPayload.credentials ?? [],
          )
        : (ledger.credentialSummary ?? null)
      : null;
    const next: SyncLedgerState = {
      ...ledger,
      acceptedClock: decision.clock,
      acceptedDigest: decision.digest,
      lastConfirmedAt: context.now(),
      credentialSummary,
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

  // local_only or joined_equal_heads: authorize exact capture/observations, seal once, then send.
  return authorizeAndPublish({
    context,
    ledger,
    action: "sync_local",
    capture: captured.value,
    localDigest,
    observed,
    nextClock: decision.nextClock,
    approval,
    returnPublishedResult: true,
  });
}

async function safeSendPreparedSyncUpload(
  provider: SyncProvider,
  ledger: SyncLedgerState,
): Promise<SyncWriteResult | null> {
  try {
    return await sendPreparedSyncUploadInner(provider, ledger);
  } catch {
    return null;
  }
}

/**
 * Reloads the latest encrypted ledger inside the per-account lock and runs one sync turn
 * only when the caller-supplied guard confirms automatic/scheduled preconditions hold.
 */
export async function runLockedAccountSync(
  account: string,
  prepare: (
    latestLedger: SyncLedgerState | null,
  ) => Promise<
    | { ok: true; context: SyncEngineContext; ledger: SyncLedgerState }
    | { ok: false; reason: string; ledger?: SyncLedgerState }
  >,
): Promise<SyncNowResult> {
  return withSyncAccountLock(account, async () => {
    let latest: SyncLedgerState | null;
    try {
      latest = await loadSyncLedger(account);
    } catch {
      return syncPaused("ledger_unreadable", emptySyncLedger(account));
    }
    const prepared = await prepare(latest);
    if (!prepared.ok) {
      return syncPaused(prepared.reason, prepared.ledger ?? latest ?? emptySyncLedger(account));
    }
    return syncNowInner(prepared.context, prepared.ledger);
  });
}

/**
 * One serialized engine operation per account. It recovers a pending upload first, then
 * observes, decides, persists and sends; success is acknowledged only after authenticated readback.
 */
export async function syncNow(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  approval?: SyncCredentialApproval,
): Promise<SyncNowResult> {
  return withSyncAccountLock(context.account, () => syncNowInner(context, ledger, approval));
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
  /** Validated decision kind shown to the user before staging. */
  decisionKind?: SyncPendingDecisionKind;
  /** Digest of the local configuration shown in this review; a later edit is stale. */
  localDigest?: string;
  /** Separate user consent for adding, replacing, removing or clearing credential bindings. */
  consentConfirmed?: boolean;
}

function evaluateDecisionForObserved(
  context: SyncEngineContext,
  ledger: SyncLedgerState,
  localDigest: string,
  observed: Extract<SyncObservation, { ok: true }>,
): SyncDecision {
  const baseline: SyncBaseline | null =
    ledger.acceptedDigest === null
      ? null
      : {
          clock: ledger.acceptedClock,
          digest: ledger.acceptedDigest,
          includeCredentials: ledger.includeCredentials,
        };
  return decideSync({
    baseline,
    localDigest,
    includeCredentials: ledger.includeCredentials,
    writer: context.writer,
    heads: observed.heads,
    completeListing: true,
    knownHeadMissing: observed.missingKnownHead,

    policyChanged: observed.policyChanged,
  });
}

function validatedChoiceDecision(
  decision: SyncDecision,
  chosenFileId: string,
  expectedKind?: SyncPendingDecisionKind,
):
  | { ok: true; kind: SyncPendingDecisionKind; conflictResolution: boolean }
  | { ok: false; reason: string } {
  if (decision.kind === "paused") return { ok: false, reason: decision.reason };
  if (
    decision.kind !== "stage_remote" &&
    decision.kind !== "conflict" &&
    decision.kind !== "first_use_existing"
  ) {
    return { ok: false, reason: "stale_review" };
  }
  if (expectedKind !== undefined && decision.kind !== expectedKind) {
    return { ok: false, reason: "stale_review" };
  }
  if (decision.kind === "stage_remote") {
    if (decision.head.fileId !== chosenFileId) return { ok: false, reason: "stale_review" };
    return { ok: true, kind: decision.kind, conflictResolution: false };
  }
  if (decision.kind === "conflict") {
    if (!decision.candidates.some((head) => head.fileId === chosenFileId)) {
      return { ok: false, reason: "stale_review" };
    }
    return { ok: true, kind: decision.kind, conflictResolution: true };
  }
  if (!decision.heads.some((head) => head.fileId === chosenFileId)) {
    return { ok: false, reason: "stale_review" };
  }
  const divergentDigests = new Set(decision.heads.map((head) => head.payloadDigest)).size > 1;
  return {
    ok: true,
    kind: decision.kind,
    conflictResolution: decision.heads.length > 1 || divergentDigests,
  };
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
  return withSyncAccountLock(input.context.account, () => stageSyncReplacementInner(input));
}

async function stageSyncReplacementInner(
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
    chosenHead = await decodeSyncHead(new TextDecoder().decode(contents.bytes), context.registry);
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
  const validatedDecision = validatedChoiceDecision(
    evaluateDecisionForObserved(context, ledger, localDigest, observed),
    chosenFileId,
    input.decisionKind,
  );
  if (!validatedDecision.ok) {
    return { status: "paused", reason: validatedDecision.reason, ledger };
  }
  const conflictResolution = validatedDecision.conflictResolution;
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
    decisionKind: validatedDecision.kind,
    ...(conflictResolution ? { resolution: "conflict" as const } : {}),
  };
  const knownHeadsWithChosen = ledger.knownHeads
    .filter((head) => head.fileId !== chosen.fileId)
    .concat({ ...chosen, clock: { ...chosen.clock }, version: chosenVersion });
  if (conflictResolution && localDigest === chosen.payloadDigest) {
    const readyLedger: SyncLedgerState = {
      ...ledger,
      knownHeads: knownHeadsWithChosen,
      pendingTransferId: transactionId,
      pendingTransfer: { ...pendingTransfer, resolution: "ready" },
    };
    await saveSyncLedger(context.account, readyLedger);
    return { status: "unchanged", ledger: readyLedger };
  }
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
      if (conflictResolution) {
        const readyLedger: SyncLedgerState = {
          ...pendingLedger,
          knownHeads: knownHeadsWithChosen,
          pendingTransfer: { ...pendingTransfer, resolution: "ready" },
        };
        await saveSyncLedger(context.account, readyLedger);
        return { status: "unchanged", ledger: readyLedger };
      }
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

export type ApplySyncReplacementResult =
  | { status: "applied"; ledger: SyncLedgerState; resolution: "committed" | "ready" }
  | { status: "unchanged"; ledger: SyncLedgerState }
  | { status: "paused"; reason: string; ledger: SyncLedgerState };

/**
 * Stages a validated remote sync replacement, applies and verifies it immediately, and confirms
 * the committed receipt into the ledger without waiting for a restart.
 */
export async function applySyncReplacement(
  input: StageSyncReplacementInput,
): Promise<ApplySyncReplacementResult> {
  const staged = await stageSyncReplacement(input);
  if (staged.status !== "staged") return staged;
  const activated = await activatePreparedConfigurationReplacement({
    reader: input.context.reader,
    registry: input.context.registry,
  });
  if (activated.status === "rolled_back") {
    const cancelled = await cancelSyncReplacement(staged.ledger);
    return { status: "paused", reason: "apply_failed", ledger: cancelled.ledger };
  }
  if (activated.status === "review_required") {
    const cancelled = await cancelSyncReplacement(staged.ledger);
    return { status: "paused", reason: "stale_review", ledger: cancelled.ledger };
  }
  if (activated.status === "blocked") {
    return { status: "paused", reason: activated.code, ledger: staged.ledger };
  }
  if (activated.status !== "committed") {
    return { status: "paused", reason: "apply_failed", ledger: staged.ledger };
  }
  const confirmed = await confirmSyncReplacement(input.context, staged.ledger);
  if (confirmed.status === "committed") {
    const resolution =
      confirmed.ledger.pendingTransfer?.resolution === "ready" ? "ready" : "committed";
    return { status: "applied", ledger: confirmed.ledger, resolution };
  }
  return {
    status: "paused",
    reason: confirmed.status === "paused" ? confirmed.reason : "confirm_failed",
    ledger: confirmed.ledger,
  };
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
  return withSyncAccountLock(context.account, () => confirmSyncReplacementInner(context, ledger));
}

async function confirmSyncReplacementInner(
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
  const downloadedSummary =
    pending.resolution !== "conflict" && ledger.includeCredentials
      ? await buildCredentialSummary(captured.value.configuration, captured.value.credentials ?? [])
      : null;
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
          credentialSummary: downloadedSummary,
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
  return withSyncAccountLock(ledger.account, () => cancelSyncReplacementInner(ledger));
}

async function cancelSyncReplacementInner(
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
