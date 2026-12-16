import { Storage } from "nsh";
import { Application, Window } from "nsh/desktop";
import { onConfigurationCommitted } from "../../framework/configuration-access";
import { getIntegrationRegistry } from "../../framework/integrations";
import {
  closeSession,
  unlockSyncSession,
  type SyncSession,
} from "../../platform/configuration-crypto";
import { refreshDrive } from "../../integrations/sync/google-drive/auth";
import { createGoogleDriveProvider } from "../../integrations/sync/google-drive/provider";
import {
  cancelSyncReplacement,
  confirmSyncReplacement,
  syncNow,
  type SyncEngineContext,
  type SyncNowResult,
} from "./engine";
import { loadSyncLedger, type SyncLedgerState } from "./ledger";
import { SYNC_ACCOUNT_STORAGE_KEY, SYNC_AUTO_STORAGE_KEY } from "./preferences";
import { startSync, type SyncScheduler, type SyncSchedulerOutcome } from "./scheduler";

let activeScheduler: SyncScheduler | null = null;
let stopQuitListener: (() => void) | null = null;
let stopRuntime: (() => void) | null = null;
let stopFocusListener: (() => void) | null = null;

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
 * remembered sync key and no pending staged transfer. Startup recovery runs before this.
 */
export async function startAutomaticSync(borrowedSession?: SyncSession): Promise<boolean> {
  if (activeScheduler !== null) return true;
  const enabled = await Storage.getItem(SYNC_AUTO_STORAGE_KEY);
  if (enabled !== "true") return false;
  const account = await Storage.getItem(SYNC_ACCOUNT_STORAGE_KEY);
  if (account === null || account.length === 0) return false;
  let ledger: SyncLedgerState | null;
  try {
    ledger = await loadSyncLedger(account);
  } catch {
    return false;
  }
  if (ledger === null || ledger.writer === null || ledger.datasetSalt === null) return false;
  if (ledger.pendingTransferId !== null || ledger.acknowledgedReceiptId != null) return false;
  const ownsSession = borrowedSession === undefined;
  let session: SyncSession;
  if (borrowedSession !== undefined) {
    session = borrowedSession;
  } else {
    try {
      session = await unlockSyncSession({ salt: ledger.datasetSalt, account });
    } catch {
      return false;
    }
  }
  try {
    await refreshDrive(account);
  } catch {
    if (ownsSession) await closeSession(session.handle).catch(() => {});
    return false;
  }
  let currentLedger = ledger;
  let stopped = false;
  const provider = createGoogleDriveProvider({
    account,
    accessToken: async () => (await refreshDrive(account)).accessToken,
  });
  const scheduler = startSync(
    {
      now: () => Date.now(),
      schedule: (callback, delayMs) =>
        globalThis.setTimeout(callback, delayMs) as unknown as number,
      cancel: (handle) => globalThis.clearTimeout(handle),
      subscribeConfiguration: onConfigurationCommitted,
      sync: async () => {
        if (stopped) return { status: "paused", reason: "stopped" };
        const context: SyncEngineContext = {
          account,
          writer: currentLedger.writer!,
          sessionHandle: session.handle,
          provider,
          registry: getIntegrationRegistry(),
          reader: { getItem: (key: string) => Storage.getItem(key) },
          now: () => Date.now(),
        };
        try {
          const result = await syncNow(context, currentLedger);
          if (result.status !== "busy") currentLedger = result.ledger;
          return classify(result);
        } catch {
          return { status: "retryable", reason: "request_failed" };
        }
      },
      refreshAuthorization: async () => {
        await refreshDrive(account);
      },
    },
    { includeCredentials: ledger.includeCredentials },
  );
  activeScheduler = scheduler;
  stopRuntime = () => {
    stopped = true;
    if (ownsSession) void closeSession(session.handle).catch(() => {});
  };
  stopQuitListener = Application.on("quit", () => {
    stopAutomaticSync();
  });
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

export function notifyAutomaticSyncForeground(): void {
  activeScheduler?.foreground();
}

export function stopAutomaticSync(): void {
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
