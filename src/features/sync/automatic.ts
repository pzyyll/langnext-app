import { Storage } from "nsh";
import { Application, Window } from "nsh/desktop";
import {
  configurationAccessState,
  onConfigurationCommitted,
  onExternalConfigurationChange,
} from "../../framework/configuration-access";
import { getIntegrationRegistry } from "../../framework/integrations";
import { readConfigurationForExport } from "../configuration/credentials";
import type { ConfigurationReader } from "../configuration/result";
import { syncPayloadDigest } from "./head";
import {
  closeSession,
  unlockSyncSession,
  type SyncSession,
} from "../../platform/configuration-crypto";
import { defaultDriveAuthDeps, refreshDrive } from "../../integrations/sync/google-drive/auth";
import { createGoogleDriveProvider } from "../../integrations/sync/google-drive/provider";
import type { SyncProvider } from "./provider";
import {
  cancelSyncReplacement,
  confirmSyncReplacement,
  runLockedAccountSync,
  type SyncEngineContext,
  type SyncNowResult,
} from "./engine";
import { loadSyncLedger, type SyncLedgerState } from "./ledger";
import { isAutomaticSyncEnabledForAccount, SYNC_ACCOUNT_STORAGE_KEY } from "./preferences";
import {
  startSync,
  type SyncScheduler,
  type SyncSchedulerOptions,
  type SyncSchedulerOutcome,
} from "./scheduler";

let activeScheduler: SyncScheduler | null = null;
let activeAccount: string | null = null;
let activeController: AbortController | null = null;
let runGeneration = 0;
let reconciledSeq = 0;
let stopQuitListener: (() => void) | null = null;
let stopRuntime: (() => void) | null = null;
let stopFocusListener: (() => void) | null = null;

export interface AutomaticSyncOptions extends Pick<
  SyncSchedulerOptions,
  "debounceMs" | "intervalMs" | "foregroundMinMs" | "maxRetries"
> {
  providerFactory?: (account: string, signal: AbortSignal) => SyncProvider;
  refresh?: (account: string, signal: AbortSignal) => Promise<void>;
  reader?: ConfigurationReader;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => number;
  cancel?: (handle: number) => void;
}

function classify(result: SyncNowResult): SyncSchedulerOutcome {
  if (
    result.status === "up_to_date" ||
    result.status === "published" ||
    result.status === "accepted_remote_clock"
  ) {
    return { status: "ok" };
  }
  if (result.status === "upload_uncertain" || result.status === "busy") {
    return { status: "retryable", reason: result.status };
  }
  if (result.status === "paused") return { status: "paused", reason: result.reason };
  return { status: "paused", reason: result.status };
}

/**
 * Consumes a committed sync-origin receipt after stores load, before automatic or manual sync.
 * This is local-only: it never refreshes Google or needs a Drive provider. A locked ledger or
 * unresolved recovery leaves the receipt and ledger untouched for later retry.
 */
export async function confirmStartedSyncReplacement(): Promise<boolean> {
  const account = await Storage.getItem(SYNC_ACCOUNT_STORAGE_KEY);
  if (account === null || account.length === 0) return false;
  let ledger;
  try {
    ledger = await loadSyncLedger(account);
  } catch {
    return false;
  }
  if (
    ledger === null ||
    (ledger.pendingTransferId === null && ledger.acknowledgedReceiptId == null)
  ) {
    return false;
  }
  try {
    const confirmed = await confirmSyncReplacement(
      {
        account,
        registry: getIntegrationRegistry(),
        reader: { getItem: (key: string) => Storage.getItem(key) },
        now: () => Date.now(),
      },
      ledger,
    );
    return confirmed.status === "committed";
  } catch {
    return false;
  }
}

/**
 * Cancels a stale prepared sync proposal from startup recovery using only the local account
 * ledger and local recovery journal. Never calls Google or accepts a mismatched account/ID.
 */
export async function cancelPendingSyncReplacementForStartup(
  transactionId: string,
): Promise<boolean> {
  const account = await Storage.getItem(SYNC_ACCOUNT_STORAGE_KEY);
  if (account === null || account.length === 0) return false;
  let ledger: SyncLedgerState | null;
  try {
    ledger = await loadSyncLedger(account);
  } catch {
    return false;
  }
  if (ledger === null || ledger.pendingTransferId !== transactionId) return false;
  try {
    const result = await cancelSyncReplacement(ledger);
    return result.cancelled;
  } catch {
    return false;
  }
}

/**
 * Starts one app-bound scheduler only for an opted-in, active account with a local ledger,
 * remembered sync key, confirmed policy and no pending staged transfer. Startup recovery runs first.
 */
export async function startAutomaticSync(
  borrowedSession?: SyncSession,
  options: AutomaticSyncOptions = {},
): Promise<boolean> {
  const reader: ConfigurationReader = options.reader ?? {
    getItem: (key: string) => Storage.getItem(key),
  };
  const account = await reader.getItem(SYNC_ACCOUNT_STORAGE_KEY);
  const enabled = await isAutomaticSyncEnabledForAccount(reader, account);
  if (!enabled || account === null || account.length === 0) {
    if (activeScheduler !== null || activeController !== null) stopAutomaticSync();
    return false;
  }
  if (activeScheduler !== null && activeAccount === account) return true;
  if (activeScheduler !== null || activeController !== null) {
    stopAutomaticSync();
  }
  const myGen = ++runGeneration;
  const controller = new AbortController();
  activeController = controller;
  const cancelled = () => controller.signal.aborted || myGen !== runGeneration;

  let ledger: SyncLedgerState | null;
  try {
    ledger = await loadSyncLedger(account);
  } catch {
    if (activeController === controller) activeController = null;
    return false;
  }
  if (cancelled()) {
    if (activeController === controller) activeController = null;
    return false;
  }
  if (ledger === null || ledger.writer === null || ledger.datasetSalt === null) {
    if (activeController === controller) activeController = null;
    return false;
  }
  if (ledger.acceptedDigest === null && ledger.policyAccepted !== true) {
    if (activeController === controller) activeController = null;
    return false;
  }
  if (ledger.pendingTransferId !== null || ledger.acknowledgedReceiptId != null) {
    if (activeController === controller) activeController = null;
    return false;
  }
  const ownsSession = borrowedSession === undefined;
  let session: SyncSession;
  if (borrowedSession !== undefined) {
    session = borrowedSession;
  } else {
    try {
      session = await unlockSyncSession({ salt: ledger.datasetSalt, account });
    } catch {
      if (activeController === controller) activeController = null;
      return false;
    }
  }
  if (cancelled()) {
    if (ownsSession) void closeSession(session.handle).catch(() => {});
    if (activeController === controller) activeController = null;
    return false;
  }
  const refresh =
    options.refresh ??
    ((target: string, signal: AbortSignal) =>
      refreshDrive(target, { ...defaultDriveAuthDeps(), signal }).then(() => undefined));
  try {
    await refresh(account, controller.signal);
  } catch {
    if (ownsSession) await closeSession(session.handle).catch(() => {});
    if (activeController === controller) activeController = null;
    return false;
  }
  if (cancelled()) {
    if (ownsSession) void closeSession(session.handle).catch(() => {});
    if (activeController === controller) activeController = null;
    return false;
  }
  const registry = getIntegrationRegistry();
  const initialAccess = configurationAccessState();
  const initialCapture = await readConfigurationForExport(
    reader,
    registry,
    ledger.includeCredentials,
  ).catch(() => ({ ok: false as const }));
  if (cancelled()) {
    if (ownsSession) void closeSession(session.handle).catch(() => {});
    if (activeController === controller) activeController = null;
    return false;
  }
  const startupDigest = initialCapture.ok ? syncPayloadDigest(initialCapture.value) : null;
  let unreviewedLocalDrift =
    !initialCapture.ok ||
    (ledger.acceptedDigest !== null && startupDigest !== ledger.acceptedDigest);
  let lastCleanDigest = !unreviewedLocalDrift ? startupDigest : null;
  let lastSeenAcceptedDigest = ledger.acceptedDigest;
  let lastSeenConfirmedAt = ledger.lastConfirmedAt;
  let lastSeenCommitSeq = initialAccess.liveCommitGeneration;
  let lastSeenExternalSeq = initialAccess.externalChangeGeneration;
  let lastSeenReconciledSeq = reconciledSeq;
  const stopExternalListener = onExternalConfigurationChange(() => {
    unreviewedLocalDrift = true;
  });

  let stopped = false;
  const provider =
    options.providerFactory?.(account, controller.signal) ??
    createGoogleDriveProvider({
      account,
      signal: controller.signal,
      accessToken: async (sig) =>
        (
          await refreshDrive(account, {
            ...defaultDriveAuthDeps(),
            signal: sig ?? controller.signal,
          })
        ).accessToken,
    });
  const scheduler = startSync(
    {
      now: options.now ?? (() => Date.now()),
      schedule:
        options.schedule ??
        ((callback, delayMs) => globalThis.setTimeout(callback, delayMs) as unknown as number),
      cancel: options.cancel ?? ((handle) => globalThis.clearTimeout(handle)),
      subscribeConfiguration: onConfigurationCommitted,
      sync: async () => {
        if (stopped || cancelled()) return { status: "paused", reason: "stopped" };
        try {
          const result = await runLockedAccountSync(account, async (latestLedger) => {
            if (stopped || cancelled()) return { ok: false, reason: "stopped" };
            if (
              latestLedger === null ||
              latestLedger.writer === null ||
              latestLedger.datasetSalt === null
            ) {
              return { ok: false, reason: "writer_missing" };
            }
            if (!(await isAutomaticSyncEnabledForAccount(reader, account))) {
              return { ok: false, reason: "disabled", ledger: latestLedger };
            }
            if (latestLedger.acceptedDigest === null && latestLedger.policyAccepted !== true) {
              return { ok: false, reason: "policy_unconfirmed", ledger: latestLedger };
            }
            if (
              latestLedger.pendingTransferId !== null ||
              latestLedger.acknowledgedReceiptId != null
            ) {
              return { ok: false, reason: "pending_transfer", ledger: latestLedger };
            }
            const access = configurationAccessState();
            if (access.reviewRequired.length > 0) {
              return { ok: false, reason: "local_review_required", ledger: latestLedger };
            }
            const captured = await readConfigurationForExport(
              reader,
              registry,
              latestLedger.includeCredentials,
            ).catch(() => ({ ok: false as const }));
            if (!captured.ok) {
              return { ok: false, reason: "capture_failed", ledger: latestLedger };
            }
            const localDigest = syncPayloadDigest(captured.value);
            if (
              latestLedger.acceptedDigest !== lastSeenAcceptedDigest ||
              latestLedger.lastConfirmedAt !== lastSeenConfirmedAt ||
              reconciledSeq !== lastSeenReconciledSeq
            ) {
              if (localDigest === latestLedger.acceptedDigest) {
                unreviewedLocalDrift = false;
                lastCleanDigest = localDigest;
                lastSeenExternalSeq = access.externalChangeGeneration;
                lastSeenCommitSeq = access.liveCommitGeneration;
              }
              lastSeenAcceptedDigest = latestLedger.acceptedDigest;
              lastSeenConfirmedAt = latestLedger.lastConfirmedAt;
              lastSeenReconciledSeq = reconciledSeq;
            }
            if (access.externalChangeGeneration !== lastSeenExternalSeq) {
              unreviewedLocalDrift = true;
              lastSeenExternalSeq = access.externalChangeGeneration;
            }
            if (
              lastCleanDigest !== null &&
              localDigest !== lastCleanDigest &&
              access.liveCommitGeneration === lastSeenCommitSeq
            ) {
              unreviewedLocalDrift = true;
            }
            lastSeenCommitSeq = access.liveCommitGeneration;
            if (
              latestLedger.acceptedDigest !== null &&
              localDigest !== latestLedger.acceptedDigest &&
              unreviewedLocalDrift
            ) {
              return { ok: false, reason: "unreviewed_local_change", ledger: latestLedger };
            }
            const context: SyncEngineContext = {
              account,
              writer: latestLedger.writer,
              sessionHandle: session.handle,
              provider,
              registry,
              reader,
              now: () => Date.now(),
            };
            return { ok: true, context, ledger: latestLedger };
          });
          if (stopped || cancelled()) return { status: "paused", reason: "stopped" };
          if (
            result.status === "published" ||
            result.status === "up_to_date" ||
            result.status === "accepted_remote_clock"
          ) {
            lastSeenAcceptedDigest = result.ledger.acceptedDigest;
            lastSeenConfirmedAt = result.ledger.lastConfirmedAt;
            if (result.ledger.acceptedDigest !== null) {
              lastCleanDigest = result.ledger.acceptedDigest;
            }
          }
          return classify(result);
        } catch {
          if (stopped || cancelled()) return { status: "paused", reason: "stopped" };
          return { status: "retryable", reason: "request_failed" };
        }
      },
      refreshAuthorization: async () => {
        if (stopped || cancelled()) return;
        await refresh(account, controller.signal);
      },
    },
    {
      includeCredentials: ledger.includeCredentials,
      ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
      ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
      ...(options.foregroundMinMs === undefined
        ? {}
        : { foregroundMinMs: options.foregroundMinMs }),
      ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
    },
  );
  activeScheduler = scheduler;
  activeAccount = account;
  stopRuntime = () => {
    stopped = true;
    controller.abort();
    stopExternalListener();
    if (ownsSession) void closeSession(session.handle).catch(() => {});
  };
  try {
    stopQuitListener = Application.on("quit", () => {
      stopAutomaticSync();
    });
  } catch {
    stopQuitListener = null;
  }
  try {
    stopFocusListener =
      Window.get("main")?.on("focusChange", ({ focused }) => {
        if (focused) notifyAutomaticSyncForeground();
      }) ?? null;
  } catch {
    stopFocusListener = null;
  }
  return true;
}

export function resumeAutomaticSync(): void {
  reconciledSeq += 1;
  activeScheduler?.resume();
}

export function notifyAutomaticSyncForeground(): void {
  activeScheduler?.foreground();
}

export function stopAutomaticSync(): void {
  runGeneration += 1;
  const controller = activeController;
  activeController = null;
  controller?.abort();
  activeAccount = null;
  activeScheduler?.stop();
  activeScheduler = null;
  const stop = stopQuitListener;
  stopQuitListener = null;
  if (stop !== null) stop();
  const stopFocus = stopFocusListener;
  stopFocusListener = null;
  if (stopFocus !== null) stopFocus();
  const cleanup = stopRuntime;
  stopRuntime = null;
  cleanup?.();
}
