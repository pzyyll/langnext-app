import { effect, Image, signal, Storage, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { OAuthCallbackNative } from "langnext-native";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { CredentialInput } from "../../components/ui/credential-input";
import { AppDialog } from "../../components/ui/dialog";
import { Switch } from "../../components/ui/switch";
import googleDriveIcon from "../../../assets/icons/google-drive.svg";
import {
  acknowledgeConfigurationReview,
  configurationAccessState,
} from "../../framework/configuration-access";
import { getIntegrationRegistry } from "../../framework/integrations";
import {
  closeSession,
  createSyncSession,
  openSync,
  removeSyncKey,
  unlockSyncSession,
  type SyncSession,
} from "../../platform/configuration-crypto";
import {
  connectDrive,
  defaultDriveAuthDeps,
  disconnectDrive,
  GoogleDriveAuthError,
  refreshDrive,
} from "../../integrations/sync/google-drive/auth";
import { createGoogleDriveProvider } from "../../integrations/sync/google-drive/provider";
import { decodeSyncHead, type SyncHeadSummary } from "../sync/head";
import {
  cancelSyncReplacement,
  confirmSyncReplacement,
  createFirstSyncCopy,
  inspectRemoteSyncDataset,
  publishLocalFirstUse,
  resolveConflictWithLocal,
  resolveSyncConflict,
  stageSyncReplacement,
  syncNow,
  withSyncAccountLock,
  type RemoteSyncDatasetInspection,
  type SyncCredentialApproval,
  type SyncEngineContext,
  type SyncNowResult,
} from "../sync/engine";
import {
  emptySyncLedger,
  loadSyncLedger,
  saveSyncLedger,
  SyncLedgerError,
  type SyncLedgerState,
} from "../sync/ledger";
import { SyncProviderError, type SyncProvider } from "../sync/provider";
import { resumeAutomaticSync, startAutomaticSync, stopAutomaticSync } from "../sync/automatic";
import {
  clearAutomaticSyncPreference,
  isAutomaticSyncEnabledForAccount,
  saveAutomaticSyncPreference,
  SYNC_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_STORAGE_KEY,
} from "../sync/preferences";

export { SYNC_ACCOUNT_STORAGE_KEY, SYNC_AUTO_ACCOUNT_STORAGE_KEY, SYNC_AUTO_STORAGE_KEY };

export function maskSyncAccount(account: string): string {
  return `••••${account.slice(-4)}`;
}

export function syncDeviceAlias(writer: string | null): string {
  return writer === null ? "" : `Device ${writer.slice(0, 8)}`;
}

function errorCode(error: unknown): string {
  if (error instanceof GoogleDriveAuthError) return error.code;
  if (error instanceof SyncProviderError) return error.code;
  if (error instanceof SyncLedgerError) return error.code;
  if (error instanceof Error && /^[a-z_]+$/.test(error.message)) return error.message;
  return "failed";
}

function driveProvider(account: string, signal?: AbortSignal): SyncProvider {
  return createGoogleDriveProvider({
    account,
    signal,
    accessToken: async (reqSignal) =>
      (
        await refreshDrive(account, {
          ...defaultDriveAuthDeps(),
          signal: reqSignal ?? signal,
        })
      ).accessToken,
  });
}

type SyncStage =
  | "loading"
  | "disconnected"
  | "ledger_error"
  | "checking"
  | "create"
  | "unlock"
  | "policy"
  | "mixed"
  | "invalid"
  | "ready";

interface ProvisionalSyncPolicy {
  session: SyncSession;
  salt: string;
  includeCredentials: boolean;
  firstFileId: string | null;
  firstHeadText: string | null;
  rememberRequested: boolean;
  password: string;
  existingLedger: SyncLedgerState | null;
}

export function SyncSection(props: { compact: boolean }) {
  const loading = signal(true);
  const account = signal<string | null>(null);
  const ledger = signal<SyncLedgerState | null>(null);
  const ledgerError = signal("");
  const session = signal<SyncSession | null>(null);
  const provisionalPolicy = signal<ProvisionalSyncPolicy | null>(null);
  const policyConsent = signal(false);
  const remote = signal<RemoteSyncDatasetInspection | null>(null);
  const result = signal<SyncNowResult | null>(null);
  const busy = signal(false);
  const error = signal("");
  const notice = signal("");
  const password = signal("");
  const remember = signal(false);
  const includeCredentials = signal(false);
  const disconnectOpen = signal(false);
  const revoke = signal(false);
  const acceptReview = signal(false);
  const autoSync = signal(false);
  const configured = OAuthCallbackNative.oauthClientId() !== null;
  let uiController = new AbortController();
  let alive = true;

  const resetUiSignal = () => {
    uiController.abort();
    uiController = new AbortController();
  };

  const refreshRemote = async (accountValue: string) => {
    remote.set(null);
    try {
      const inspected = await inspectRemoteSyncDataset(
        driveProvider(accountValue, uiController.signal),
      );
      if (alive) remote.set(inspected);
    } catch (caught) {
      if (alive) remote.set({ status: "invalid", reason: errorCode(caught) });
    }
  };

  effect(() => {
    alive = true;
    void (async () => {
      try {
        const stored = await Storage.getItem(SYNC_ACCOUNT_STORAGE_KEY);
        if (!alive) return;
        autoSync.set(await isAutomaticSyncEnabledForAccount(Storage, stored));
        if (!alive) return;
        if (stored !== null && stored.length > 0) {
          account.set(stored);
          try {
            const loaded = await loadSyncLedger(stored);
            if (!alive) return;
            if (loaded === null) await refreshRemote(stored);
            else ledger.set(loaded);
          } catch (caught) {
            if (alive) ledgerError.set(errorCode(caught));
          }
        }
      } catch (caught) {
        if (alive) error.set(errorCode(caught));
      } finally {
        if (alive) loading.set(false);
      }
    })();
    return () => {
      alive = false;
      uiController.abort();
      const provisional = provisionalPolicy();
      if (provisional !== null) {
        void closeSession(provisional.session.handle).catch(() => {});
      }
    };
  });

  const stage = (): SyncStage => {
    if (loading()) return "loading";
    if (account() === null) return "disconnected";
    if (ledgerError() !== "") return "ledger_error";
    if (provisionalPolicy() !== null) return "policy";
    if (ledger() !== null && session() !== null) return "ready";
    if (ledger() !== null) return "unlock";
    const observation = remote();
    if (observation === null) return "checking";
    if (observation.status === "empty") return "create";
    if (observation.status === "existing") return "unlock";
    if (observation.status === "mixed_salts") return "mixed";
    return "invalid";
  };

  const contextFor = (
    accountValue: string,
    ledgerValue: SyncLedgerState,
    sessionValue: SyncSession,
  ): SyncEngineContext | null => {
    if (ledgerValue.writer === null) return null;
    return {
      account: accountValue,
      writer: ledgerValue.writer,
      sessionHandle: sessionValue.handle,
      provider: driveProvider(accountValue, uiController.signal),
      registry: getIntegrationRegistry(),
      reader: { getItem: (key: string) => Storage.getItem(key) },
      now: () => Date.now(),
    };
  };

  const acceptOutcome = (outcome: SyncNowResult) => {
    result.set(outcome);
    if (
      outcome.status === "review_required" ||
      outcome.status === "first_use_existing" ||
      outcome.status === "credential_review_required"
    ) {
      acceptReview.set(false);
    }
    if (outcome.status !== "busy") ledger.set(outcome.ledger);
    if (
      outcome.status === "up_to_date" ||
      outcome.status === "published" ||
      outcome.status === "accepted_remote_clock"
    ) {
      for (const owner of configurationAccessState().reviewRequired) {
        acknowledgeConfigurationReview(owner);
      }
      resumeAutomaticSync();
      if (autoSync()) {
        const activeSession = session();
        if (activeSession !== null) void startAutomaticSync(activeSession);
      }
    }
  };

  const confirmPendingBeforeSync = async (
    accountValue: string,
    ledgerValue: SyncLedgerState,
    sessionValue: SyncSession,
  ): Promise<SyncLedgerState | null> => {
    if (ledgerValue.pendingTransferId === null && ledgerValue.acknowledgedReceiptId == null) {
      return ledgerValue;
    }
    const context = contextFor(accountValue, ledgerValue, sessionValue);
    if (context === null) return null;
    try {
      const confirmed = await confirmSyncReplacement(context, ledgerValue);
      ledger.set(confirmed.ledger);
      if (confirmed.status === "committed" || confirmed.status === "none") return confirmed.ledger;
      if (confirmed.status === "paused") error.set(confirmed.reason);
      else notice.set("pending_activation");
      return null;
    } catch (caught) {
      const latest = await loadSyncLedger(accountValue).catch(() => null);
      if (latest !== null) ledger.set(latest);
      throw caught;
    }
  };

  const approveCredentialPublish = async () => {
    const current = result();
    const ledgerValue = ledger();
    const sessionValue = session();
    const accountValue = account();
    if (
      current === null ||
      current.status !== "credential_review_required" ||
      ledgerValue === null ||
      sessionValue === null ||
      accountValue === null ||
      busy() ||
      !acceptReview()
    ) {
      if (current?.status === "credential_review_required" && !acceptReview()) {
        error.set("consent_required");
      }
      return;
    }
    const context = contextFor(accountValue, ledgerValue, sessionValue);
    if (context === null) return;
    busy.set(true);
    error.set("");
    try {
      const approval: SyncCredentialApproval = {
        account: accountValue,
        datasetSalt: ledgerValue.datasetSalt,
        includeCredentials: ledgerValue.includeCredentials,
        writer: context.writer,
        action: current.action,
        ...(current.chosenFileId === undefined ? {} : { chosenFileId: current.chosenFileId }),
        localDigest: current.localDigest,
        reviewed: current.reviewed,
        versions: current.versions,
      };
      if (current.action === "create_first") {
        acceptOutcome(await createFirstSyncCopy(context, ledgerValue, approval));
      } else if (current.action === "first_use_local") {
        acceptOutcome(await publishLocalFirstUse(context, ledgerValue, current.reviewed, approval));
      } else if (current.action === "conflict_local") {
        acceptOutcome(
          await resolveConflictWithLocal(
            context,
            ledgerValue,
            current.reviewed,
            current.localDigest,
            approval,
          ),
        );
      } else if (
        current.action === "conflict_remote" &&
        ledgerValue.pendingTransferId === null &&
        current.chosenFileId !== undefined
      ) {
        acceptOutcome(
          await resolveSyncConflict(
            context,
            ledgerValue,
            current.reviewed,
            current.chosenFileId,
            approval,
          ),
        );
      } else {
        acceptOutcome(await syncNow(context, ledgerValue, approval));
      }
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const performSync = async () => {
    const accountValue = account();
    const ledgerValue = ledger();
    const sessionValue = session();
    if (accountValue === null || ledgerValue === null || sessionValue === null) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const freshLedger = (await loadSyncLedger(accountValue)) ?? ledgerValue;
      ledger.set(freshLedger);
      const context = contextFor(accountValue, freshLedger, sessionValue);
      if (context === null) {
        error.set("writer_missing");
        return;
      }
      const readyLedger = await confirmPendingBeforeSync(accountValue, freshLedger, sessionValue);
      if (readyLedger === null) return;
      acceptOutcome(await syncNow(context, readyLedger));
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const cancelPendingSync = async () => {
    const ledgerValue = ledger();
    if (ledgerValue === null || ledgerValue.pendingTransferId === null || busy()) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const cancelled = await cancelSyncReplacement(ledgerValue);
      ledger.set(cancelled.ledger);
      if (cancelled.cancelled) {
        result.set(null);
        acceptReview.set(false);
        notice.set("pending_cancelled");
      } else {
        error.set("pending_transfer");
      }
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const changeAutoSync = async (checked: boolean) => {
    if (busy()) return;
    const accountValue = account();
    const ledgerValue = ledger();
    const sessionValue = session();
    if (
      checked &&
      (accountValue === null ||
        ledgerValue === null ||
        sessionValue === null ||
        ledgerValue.acceptedDigest === null)
    ) {
      error.set("auto_sync_unavailable");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      if (checked) {
        await saveAutomaticSyncPreference(Storage, accountValue!, true);
        const started = await startAutomaticSync(sessionValue!);
        if (!started) {
          autoSync.set(false);
          await saveAutomaticSyncPreference(Storage, accountValue, false).catch(() => {});
          error.set("auto_sync_unavailable");
          return;
        }
        autoSync.set(true);
      } else {
        stopAutomaticSync();
        await saveAutomaticSyncPreference(Storage, accountValue, false);
        autoSync.set(false);
      }
    } catch {
      if (!checked) autoSync.set(true);
      error.set("auto_sync_failed");
    } finally {
      busy.set(false);
    }
  };

  const connectAccount = async () => {
    if (busy() || !configured) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const previousAccount = account();
      const connected = await connectDrive({
        ...defaultDriveAuthDeps(),
        signal: uiController.signal,
      });
      if (!alive) return;
      if (previousAccount !== null && previousAccount !== connected.account) {
        stopAutomaticSync();
        resetUiSignal();
      }
      await Storage.setItem(SYNC_ACCOUNT_STORAGE_KEY, connected.account);
      account.set(connected.account);
      autoSync.set(await isAutomaticSyncEnabledForAccount(Storage, connected.account));
      remote.set(null);
      const loaded = await loadSyncLedger(connected.account);
      if (loaded === null) await refreshRemote(connected.account);
      else ledger.set(loaded);
    } catch (caught) {
      if (alive) error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const unlockDataset = async () => {
    const accountValue = account();
    const current = ledger();
    const observation = remote();
    if (accountValue === null || busy()) return;
    if (password().length === 0) {
      error.set("password_required");
      return;
    }
    const salt =
      current?.datasetSalt ?? (observation?.status === "existing" ? observation.salt : null);
    if (salt === null) {
      error.set("missing_dataset");
      return;
    }
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const typedPassword = password();
      const needsPolicyAcceptance =
        current === null || (current.acceptedDigest === null && current.policyAccepted !== true);
      if (needsPolicyAcceptance) {
        const provisionalSession = await unlockSyncSession({
          salt,
          password: typedPassword,
          account: accountValue,
        });
        let keepSession = false;
        try {
          const provider = driveProvider(accountValue);
          const entries = await provider.listFiles();
          if (current === null && entries.length === 0) {
            error.set("missing_dataset");
            return;
          }
          let remotePolicy: boolean | null = null;
          let firstFileId: string | null = null;
          let firstHeadText: string | null = null;
          for (const entry of entries) {
            const headText =
              observation?.status === "existing" &&
              entry.id === observation.firstFileId &&
              entry.version === observation.firstVersion
                ? observation.firstHeadText
                : new TextDecoder().decode(
                    (await provider.readFile(entry.id, entry.version)).bytes,
                  );
            const plain = await openSync(
              provisionalSession.handle,
              accountValue,
              entry.id,
              headText,
            );
            const decoded = await decodeSyncHead(
              new TextDecoder().decode(plain),
              getIntegrationRegistry(),
            );
            if (remotePolicy === null) {
              remotePolicy = decoded.includeCredentials;
              firstFileId = entry.id;
              firstHeadText = headText;
            } else if (remotePolicy !== decoded.includeCredentials) {
              error.set("policy_changed");
              return;
            }
          }
          if (
            current !== null &&
            remotePolicy !== null &&
            remotePolicy !== current.includeCredentials
          ) {
            error.set("policy_changed");
            return;
          }
          const acceptedPolicy = remotePolicy ?? current!.includeCredentials;
          policyConsent.set(false);
          provisionalPolicy.set({
            session: provisionalSession,
            salt: provisionalSession.salt,
            includeCredentials: acceptedPolicy,
            firstFileId,
            firstHeadText,
            rememberRequested: remember(),
            password: typedPassword,
            existingLedger: current,
          });
          password.set("");
          keepSession = true;
          return;
        } finally {
          if (!keepSession) {
            await closeSession(provisionalSession.handle).catch(() => {});
          }
        }
      }

      const options: Parameters<typeof unlockSyncSession>[0] = {
        salt,
        password: typedPassword,
        account: accountValue,
      };
      if (remember()) {
        options.remember = true;
        if (observation?.status === "existing") {
          options.fileId = observation.firstFileId;
          options.head = observation.firstHeadText;
        }
      }
      const unlocked = await unlockSyncSession(options);
      let nextLedger = current;
      if (nextLedger.writer === null) {
        nextLedger = { ...nextLedger, writer: crypto.randomUUID() };
      }
      await saveSyncLedger(accountValue, nextLedger);
      password.set("");
      session.set(unlocked);
      ledger.set(nextLedger);
      const context = contextFor(accountValue, nextLedger, unlocked);
      if (context !== null) {
        const readyLedger = await confirmPendingBeforeSync(accountValue, nextLedger, unlocked);
        if (readyLedger !== null) acceptOutcome(await syncNow(context, readyLedger));
      }
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const declinePolicy = async () => {
    const currentPolicy = provisionalPolicy();
    if (currentPolicy === null || busy()) return;
    busy.set(true);
    try {
      await closeSession(currentPolicy.session.handle).catch(() => {});
    } finally {
      provisionalPolicy.set(null);
      policyConsent.set(false);
      password.set("");
      busy.set(false);
    }
  };

  const acceptPolicy = async () => {
    const accountValue = account();
    const currentPolicy = provisionalPolicy();
    if (accountValue === null || currentPolicy === null || !policyConsent() || busy()) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      let activeSession = currentPolicy.session;
      if (
        currentPolicy.rememberRequested &&
        currentPolicy.firstFileId !== null &&
        currentPolicy.firstHeadText !== null
      ) {
        const rememberedSession = await unlockSyncSession({
          salt: currentPolicy.salt,
          password: currentPolicy.password,
          account: accountValue,
          fileId: currentPolicy.firstFileId,
          head: currentPolicy.firstHeadText,
          remember: true,
        });
        await closeSession(activeSession.handle).catch(() => {});
        activeSession = rememberedSession;
      }
      const base = currentPolicy.existingLedger ?? emptySyncLedger(accountValue);
      const nextLedger: SyncLedgerState = {
        ...base,
        writer: base.writer ?? crypto.randomUUID(),
        datasetSalt: currentPolicy.salt,
        includeCredentials: currentPolicy.includeCredentials,
        policyAccepted: true,
      };
      await saveSyncLedger(accountValue, nextLedger);
      provisionalPolicy.set(null);
      policyConsent.set(false);
      password.set("");
      session.set(activeSession);
      ledger.set(nextLedger);
      const context = contextFor(accountValue, nextLedger, activeSession);
      if (context !== null) {
        const readyLedger = await confirmPendingBeforeSync(accountValue, nextLedger, activeSession);
        if (readyLedger !== null) acceptOutcome(await syncNow(context, readyLedger));
      }
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const createDataset = async () => {
    const accountValue = account();
    if (accountValue === null || busy()) return;
    if (password().length === 0) {
      error.set("password_required");
      return;
    }
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const created = await createSyncSession(password(), {
        account: accountValue,
        remember: remember(),
      });
      const nextLedger: SyncLedgerState = {
        ...emptySyncLedger(accountValue),
        writer: crypto.randomUUID(),
        datasetSalt: created.salt,
        includeCredentials: includeCredentials(),
        policyAccepted: true,
      };
      await saveSyncLedger(accountValue, nextLedger);
      password.set("");
      session.set(created);
      ledger.set(nextLedger);
      const context = contextFor(accountValue, nextLedger, created);
      if (context !== null) acceptOutcome(await syncNow(context, nextLedger));
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const createFirstCopy = async () => {
    const accountValue = account();
    const ledgerValue = ledger();
    const sessionValue = session();
    if (accountValue === null || ledgerValue === null || sessionValue === null || busy()) return;
    const context = contextFor(accountValue, ledgerValue, sessionValue);
    if (context === null) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      acceptOutcome(await createFirstSyncCopy(context, ledgerValue));
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const chooseReviewed = async (chosenFileId: string) => {
    const accountValue = account();
    const ledgerValue = ledger();
    const sessionValue = session();
    const current = result();
    if (
      accountValue === null ||
      ledgerValue === null ||
      sessionValue === null ||
      current === null ||
      (current.status !== "review_required" && current.status !== "first_use_existing") ||
      busy()
    )
      return;
    if (requiresReviewConsent(chosenFileId) && !acceptReview()) {
      error.set("consent_required");
      return;
    }
    const context = contextFor(accountValue, ledgerValue, sessionValue);
    if (context === null) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      if (
        (current.status === "review_required" && current.decision.kind === "conflict") ||
        current.status === "first_use_existing"
      ) {
        const resolved = await resolveSyncConflict(
          context,
          ledgerValue,
          current.reviewed,
          chosenFileId,
        );
        if (resolved.status !== "paused" || resolved.reason !== "remote_not_applied") {
          acceptOutcome(resolved);
          return;
        }
      }
      const decisionKind =
        current.status === "first_use_existing"
          ? "first_use_existing"
          : current.decision.kind === "stage_remote" || current.decision.kind === "conflict"
            ? current.decision.kind
            : undefined;
      const staged = await stageSyncReplacement({
        context,
        ledger: ledgerValue,
        reviewed: current.reviewed,
        chosenFileId,
        decisionKind,
        localDigest: current.localDigest,
        consentConfirmed: !requiresReviewConsent(chosenFileId) || acceptReview(),
      });
      if (staged.status === "paused") {
        error.set(staged.reason);
        ledger.set(staged.ledger);
        return;
      }
      ledger.set(staged.ledger);
      if (staged.status === "unchanged") {
        if (staged.ledger.pendingTransfer?.resolution === "ready") {
          acceptOutcome(await syncNow(context, staged.ledger));
          return;
        }
        notice.set("unchanged");
        return;
      }
      result.set(null);
      acceptReview.set(false);
      notice.set("pending_activation");
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const chooseLocalConflict = async () => {
    const accountValue = account();
    const ledgerValue = ledger();
    const sessionValue = session();
    const current = result();
    if (
      accountValue === null ||
      ledgerValue === null ||
      sessionValue === null ||
      current === null ||
      current.status !== "review_required" ||
      current.decision.kind !== "conflict" ||
      busy()
    )
      return;
    if (!acceptReview()) {
      error.set("consent_required");
      return;
    }
    const context = contextFor(accountValue, ledgerValue, sessionValue);
    if (context === null) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      acceptOutcome(
        await resolveConflictWithLocal(context, ledgerValue, current.reviewed, current.localDigest),
      );
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const publishLocal = async () => {
    const accountValue = account();
    const ledgerValue = ledger();
    const sessionValue = session();
    const current = result();
    if (
      accountValue === null ||
      ledgerValue === null ||
      sessionValue === null ||
      current === null ||
      current.status !== "first_use_existing" ||
      busy()
    )
      return;
    if (requiresReviewConsent(current.heads[0]?.fileId ?? "") && !acceptReview()) {
      error.set("consent_required");
      return;
    }
    const context = contextFor(accountValue, ledgerValue, sessionValue);
    if (context === null) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      acceptOutcome(await publishLocalFirstUse(context, ledgerValue, current.reviewed));
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const openDisconnect = () => {
    revoke.set(false);
    disconnectOpen.set(true);
  };

  const disconnectAccount = async () => {
    const accountValue = account();
    if (accountValue === null) return;
    stopAutomaticSync();
    resetUiSignal();
    busy.set(true);
    let currentLedger = ledger();
    try {
      const fresh = await withSyncAccountLock(accountValue, async () =>
        loadSyncLedger(accountValue).catch(() => currentLedger),
      );
      if (fresh !== null) {
        currentLedger = fresh;
        ledger.set(fresh);
      }
      if (
        currentLedger?.pendingTransferId != null ||
        currentLedger?.acknowledgedReceiptId != null ||
        currentLedger?.uploadIntent != null
      ) {
        error.set("pending_transfer");
        disconnectOpen.set(false);
        busy.set(false);
        return;
      }
    } catch {
      // Proceed with disconnect cleanup when ledger cannot be read cleanly.
    }
    const provisional = provisionalPolicy();
    if (provisional !== null) {
      await closeSession(provisional.session.handle).catch(() => {});
      provisionalPolicy.set(null);
      policyConsent.set(false);
    }
    const salt = currentLedger?.datasetSalt ?? null;
    try {
      await disconnectDrive(accountValue, { revoke: revoke() });
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      if (salt !== null) {
        try {
          await removeSyncKey(accountValue, salt);
        } catch {
          // The local grant is already removed; an orphaned remember slot grants no access.
        }
      }
      await clearAutomaticSyncPreference(Storage);
      await Storage.removeItem(SYNC_ACCOUNT_STORAGE_KEY).catch(() => {});
      autoSync.set(false);
      disconnectOpen.set(false);
      account.set(null);
      ledger.set(null);
      ledgerError.set("");
      session.set(null);
      remote.set(null);
      result.set(null);
      busy.set(false);
    }
  };

  const errorText = () => {
    const code = error();
    if (code === "") return "";
    if (code === "password_required") return t("settings.sync.errors.passwordRequired");
    if (code === "authentication_failed") return t("settings.sync.errors.authenticationFailed");
    if (code === "reconnect_required" || code === "invalid_grant") {
      return t("settings.sync.errors.reconnectRequired");
    }
    if (code === "capture_failed") return t("settings.sync.errors.captureFailed");
    if (code === "stale_review") return t("settings.sync.errors.staleReview");
    if (code === "consent_required") return t("settings.sync.errors.consentRequired");
    if (code === "pending_transfer") return t("settings.sync.errors.pendingTransfer");
    if (code === "auto_sync_unavailable") return t("settings.sync.errors.autoSyncUnavailable");
    if (code === "auto_sync_failed") return t("settings.sync.errors.autoSyncFailed");
    if (code === "mixed_salts") return t("settings.sync.errors.mixedSalts");
    if (code === "policy_changed") return t("settings.sync.errors.policyChanged");
    return t("settings.sync.errors.failed");
  };

  const noticeText = () => {
    if (notice() === "applied_remote") return t("settings.sync.notice.appliedRemote");
    if (notice() === "pending_activation") return t("settings.sync.notice.pendingActivation");
    if (notice() === "pending_cancelled") return t("settings.sync.notice.pendingCancelled");
    if (notice() === "unchanged") return t("settings.sync.notice.unchanged");
    return "";
  };

  const lastConfirmed = () => {
    const value = ledger()?.lastConfirmedAt;
    if (value === null || value === undefined) return t("settings.sync.neverConfirmed");
    return t("settings.sync.lastConfirmed", { time: new Date(value).toISOString() });
  };

  const resultText = () => {
    const current = result();
    if (current === null) return "";
    if (current.status === "up_to_date") return t("settings.sync.upToDate");
    if (current.status === "published") return t("settings.sync.published");
    if (current.status === "upload_uncertain") return t("settings.sync.uploadUncertain");
    if (current.status === "first_use_empty") return t("settings.sync.firstUseEmpty");
    if (current.status === "first_use_existing") return t("settings.sync.firstUseExisting");
    if (current.status === "busy") return t("settings.sync.syncing");
    if (current.status === "paused")
      return t("settings.sync.syncPaused", { reason: current.reason });
    if (current.status === "review_required") return t("settings.sync.reviewNote");
    return "";
  };

  const previewLines = (fileId: string): string[] => {
    const current = result();
    if (
      current === null ||
      (current.status !== "review_required" && current.status !== "first_use_existing")
    )
      return [];
    const preview = current.previews[fileId];
    if (preview === null || preview === undefined) return [];
    const lines: string[] = [];
    const sections = [
      ["general", t("settings.sync.sections.general")],
      ["models", t("settings.sync.sections.models")],
      ["presets", t("settings.sync.sections.presets")],
      ["channels", t("settings.sync.sections.channels")],
      ["translation", t("settings.sync.sections.translation")],
    ] as const;
    for (const [key, label] of sections) {
      const counts = preview.counts[key];
      if (counts.added + counts.changed + counts.removed === 0) continue;
      lines.push(
        t("settings.sync.sectionChange", {
          section: label,
          added: counts.added,
          changed: counts.changed,
          removed: counts.removed,
        }),
      );
    }
    if (preview.flags.length > 0) lines.push(t("settings.sync.flagNotice"));
    if (preview.pendingCredentials > 0) {
      lines.push(t("settings.sync.pendingCredentials", { count: preview.pendingCredentials }));
    }
    const credentialChanges = preview.credentialChanges;
    if (
      credentialChanges.additions +
        credentialChanges.replacements +
        credentialChanges.removals +
        credentialChanges.missing >
      0
    ) {
      lines.push(
        t("settings.backup.credentialChanges", {
          additions: credentialChanges.additions,
          replacements: credentialChanges.replacements,
          removals: credentialChanges.removals,
          missing: credentialChanges.missing,
        }),
      );
      if (credentialChanges.destinations.length > 0) {
        lines.push(
          t("settings.sync.credentialReviewDestinations", {
            destinations: credentialChanges.destinations.join(", "),
          }),
        );
      }
    }
    if (lines.length === 0) lines.push(t("settings.sync.noConfigurationChange"));
    return lines;
  };
  const requiresReviewConsent = (fileId: string): boolean => {
    const current = result();
    if (current === null) return false;
    if (current.status === "first_use_existing") return true;
    if (current.status !== "review_required") return false;
    if (current.decision.kind === "conflict") return true;
    const preview = current.previews[fileId];
    if (preview === null || preview === undefined) return false;
    const changes = preview.credentialChanges;
    return (
      preview.flags.length > 0 ||
      preview.pendingCredentials > 0 ||
      changes.additions + changes.replacements + changes.removals + changes.missing > 0
    );
  };

  const reviewedHeads = (): SyncHeadSummary[] => {
    const current = result();
    if (current === null) return [];
    if (current.status === "review_required") {
      if (current.decision.kind === "conflict") return current.decision.candidates;
      if (current.decision.kind === "stage_remote") return [current.decision.head];
      return [];
    }
    if (current.status === "first_use_existing") return current.heads;
    return [];
  };

  const isConflictReview = (): boolean => {
    const current = result();
    return (
      current !== null &&
      current.status === "review_required" &&
      current.decision.kind === "conflict"
    );
  };
  const credentialReview = () => {
    const current = result();
    return current !== null && current.status === "credential_review_required" ? current : null;
  };

  return (
    <>
      <Card testID="settings-sync-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
        <SectionHeading title={t("settings.sync.cardTitle")} />
        <View class="flex-row items-center gap-3">
          <View class="size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft">
            <Image src={googleDriveIcon} accessibilityElementsHidden={true} class="size-7" />
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-medium text-card-foreground">
              {t("settings.sync.provider")}
            </Text>
            <Text testID="settings-sync-scope" class="text-xs text-muted-foreground">
              {t("settings.sync.scopeNote")}
            </Text>
          </View>
          <If when={stage() === "ready"}>
            <View class="flex-row items-center gap-1.5">
              <View class="size-1.5 rounded-full bg-success" />
              <Text class="text-xs text-muted-foreground">{t("settings.sync.connected")}</Text>
            </View>
          </If>
          <If when={stage() === "disconnected"}>
            <View class="flex-row items-center gap-1.5">
              <View class="size-1.5 rounded-full bg-input" />
              <Text class="text-xs text-muted-foreground">{t("settings.sync.disconnected")}</Text>
            </View>
          </If>
        </View>
        <If when={!configured}>
          <Text testID="settings-sync-unconfigured" class="text-sm text-muted-foreground">
            {t("settings.sync.unconfigured")}
          </Text>
        </If>
        <If when={stage() === "loading"}>
          <Text class="text-sm text-muted-foreground">{t("settings.sync.loading")}</Text>
        </If>
        <If when={stage() === "disconnected"}>
          <Button
            testID="settings-sync-connect"
            variant="primary"
            label={busy() ? t("settings.sync.connecting") : t("settings.sync.connect")}
            disabled={busy() || !configured}
            onPress={() => void connectAccount()}
          />
        </If>
        <If when={account() !== null}>
          <View class="gap-2">
            <Text testID="settings-sync-account" class="text-sm font-medium">
              {t("settings.sync.account", { suffix: maskSyncAccount(account() ?? "") })}
            </Text>
            <If when={ledger()?.writer !== null && ledger() !== null}>
              <Text testID="settings-sync-device" class="text-sm text-muted-foreground">
                {t("settings.sync.device", { id: syncDeviceAlias(ledger()?.writer ?? null) })}
              </Text>
            </If>
          </View>
        </If>
        <If when={stage() === "ledger_error"}>
          <Text testID="settings-sync-ledger-error" role="alert" class="text-sm text-destructive">
            {t("settings.sync.ledgerError")}
          </Text>
        </If>
        <If when={stage() === "checking"}>
          <Text class="text-sm text-muted-foreground">{t("settings.sync.checking")}</Text>
        </If>
        <If when={stage() === "mixed"}>
          <Text testID="settings-sync-mixed" class="text-sm text-destructive">
            {t("settings.sync.mixedSalts")}
          </Text>
        </If>
        <If when={stage() === "invalid"}>
          <View class="gap-2">
            <Text testID="settings-sync-invalid" class="text-sm text-destructive">
              {t("settings.sync.invalidRemote")}
            </Text>
            <Button
              testID="settings-sync-recheck"
              variant="outline"
              label={t("settings.sync.retry")}
              disabled={busy()}
              onPress={() => void refreshRemote(account() ?? "")}
            />
          </View>
        </If>
        <If when={stage() === "create" || stage() === "unlock"}>
          <View class="gap-3">
            <Text testID="settings-sync-setup-note" class="text-sm text-muted-foreground">
              {stage() === "create" ? t("settings.sync.empty") : t("settings.sync.existing")}
            </Text>
            <Text class="text-sm text-muted-foreground">{t("settings.sync.passwordNote")}</Text>
            <CredentialInput
              testID="settings-sync-password"
              value={password()}
              placeholder={t("settings.sync.passwordPlaceholder")}
              accessibilityLabel={t("settings.sync.password")}
              onChange={(value: string) => password.set(value)}
            />
            <Switch
              testID="settings-sync-remember"
              label={t("settings.sync.remember")}
              checked={remember()}
              onChange={(checked: boolean) => remember.set(checked)}
            />
            <If when={stage() === "create"}>
              <Switch
                testID="settings-sync-include-credentials"
                label={t("settings.sync.includeCredentials")}
                checked={includeCredentials()}
                onChange={(checked: boolean) => includeCredentials.set(checked)}
              />
            </If>
            <If when={stage() === "create"}>
              <Text class="text-xs text-muted-foreground">
                {t("settings.sync.includeCredentialsNote")}
              </Text>
            </If>
            <View class="flex-row flex-wrap gap-2">
              <Button
                testID="settings-sync-submit-setup"
                variant="primary"
                label={stage() === "create" ? t("settings.sync.create") : t("settings.sync.unlock")}
                disabled={busy()}
                onPress={() => void (stage() === "create" ? createDataset() : unlockDataset())}
              />
              <Button
                testID="settings-sync-disconnect"
                variant="ghost"
                label={t("settings.sync.disconnect")}
                disabled={busy()}
                onPress={openDisconnect}
              />
            </View>
          </View>
        </If>
        <If when={stage() === "policy"}>
          <View
            testID="settings-sync-policy-review"
            class="gap-3 rounded-xl border border-border p-3"
          >
            <Text class="text-sm font-medium">{t("settings.sync.policyReviewTitle")}</Text>
            <Text testID="settings-sync-policy-status" class="text-sm">
              {provisionalPolicy()?.includeCredentials
                ? t("settings.sync.credentialsIncluded")
                : t("settings.sync.credentialsExcluded")}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {provisionalPolicy()?.includeCredentials
                ? t("settings.sync.policyReviewIncluded")
                : t("settings.sync.policyReviewExcluded")}
            </Text>
            <Switch
              testID="settings-sync-policy-consent"
              label={t("settings.sync.policyReviewConsent")}
              checked={policyConsent()}
              onChange={(checked: boolean) => policyConsent.set(checked)}
            />
            <View class="flex-row flex-wrap gap-2">
              <Button
                testID="settings-sync-policy-accept"
                variant="primary"
                label={t("settings.sync.acceptPolicy")}
                disabled={busy() || !policyConsent()}
                onPress={() => void acceptPolicy()}
              />
              <Button
                testID="settings-sync-policy-decline"
                variant="ghost"
                label={t("settings.sync.declinePolicy")}
                disabled={busy()}
                onPress={() => void declinePolicy()}
              />
            </View>
          </View>
        </If>
        <If when={stage() === "ready"}>
          <View class="gap-3 rounded-xl border border-border bg-surface-subtle p-4">
            <Text testID="settings-sync-last-confirmed" class="text-sm text-muted-foreground">
              {lastConfirmed()}
            </Text>
            <Switch
              testID="settings-sync-auto"
              label={t("settings.sync.autoSync")}
              checked={autoSync()}
              disabled={busy()}
              onChange={(checked: boolean) => void changeAutoSync(checked)}
            />
            <Text class="text-xs text-muted-foreground">{t("settings.sync.autoSyncNote")}</Text>
            <View class="flex-row flex-wrap gap-2">
              <Button
                testID="settings-sync-now"
                variant="primary"
                label={busy() ? t("settings.sync.syncing") : t("settings.sync.syncNow")}
                disabled={busy()}
                onPress={() => void performSync()}
              />
              <Button
                testID="settings-sync-disconnect"
                variant="ghost"
                label={t("settings.sync.disconnect")}
                disabled={busy()}
                onPress={openDisconnect}
              />
            </View>
          </View>
        </If>
        <If
          when={
            ledger()?.pendingTransferId != null && ledger()?.pendingTransfer?.resolution !== "ready"
          }
        >
          <View class="gap-2 rounded-xl border border-border p-3">
            <Text testID="settings-sync-pending" class="text-sm">
              {t("settings.sync.pendingTitle")}
            </Text>
            <Text class="text-xs text-muted-foreground">{t("settings.sync.pendingBody")}</Text>
            <Button
              testID="settings-sync-cancel-pending"
              variant="outline"
              label={t("settings.sync.cancelPending")}
              disabled={busy()}
              onPress={() => void cancelPendingSync()}
            />
          </View>
        </If>
        <If when={resultText().length > 0}>
          <Text testID="settings-sync-result" class="text-sm text-muted-foreground">
            {resultText()}
          </Text>
        </If>
        <If when={credentialReview() !== null}>
          <View class="gap-2 rounded-xl border border-border p-3">
            <Text testID="settings-sync-credential-review" class="text-sm">
              {t("settings.sync.credentialReview", {
                additions: credentialReview()?.credentialChanges.additions ?? 0,
                replacements: credentialReview()?.credentialChanges.replacements ?? 0,
                removals: credentialReview()?.credentialChanges.removals ?? 0,
                missing: credentialReview()?.credentialChanges.missing ?? 0,
              })}
            </Text>
            <If when={(credentialReview()?.credentialChanges.destinations.length ?? 0) > 0}>
              <Text
                testID="settings-sync-credential-destinations"
                class="text-xs text-muted-foreground"
              >
                {t("settings.sync.credentialReviewDestinations", {
                  destinations: credentialReview()?.credentialChanges.destinations.join(", ") ?? "",
                })}
              </Text>
            </If>
            <If
              when={
                (credentialReview()?.credentialChanges.additions ?? 0) +
                  (credentialReview()?.credentialChanges.replacements ?? 0) +
                  (credentialReview()?.credentialChanges.removals ?? 0) +
                  (credentialReview()?.credentialChanges.missing ?? 0) ===
                0
              }
            >
              <Text class="text-xs text-muted-foreground">
                {t("settings.sync.credentialReviewUnknownBaseline")}
              </Text>
            </If>
            <Switch
              testID="settings-sync-accept-credential-review"
              label={t("settings.sync.credentialReviewConsent")}
              checked={acceptReview()}
              onChange={(checked: boolean) => acceptReview.set(checked)}
            />
            <View class="flex-row flex-wrap gap-2">
              <Button
                testID="settings-sync-approve-credentials"
                variant="primary"
                label={t("settings.sync.approveCredentials")}
                disabled={busy() || !acceptReview()}
                onPress={() => void approveCredentialPublish()}
              />
              <Button
                testID="settings-sync-cancel-credential-review"
                variant="ghost"
                label={t("settings.sync.cancelReview")}
                disabled={busy()}
                onPress={() => {
                  result.set(null);
                  acceptReview.set(false);
                }}
              />
            </View>
          </View>
        </If>
        <If when={result()?.status === "first_use_empty"}>
          <Button
            testID="settings-sync-create-first"
            variant="outline"
            label={t("settings.sync.createFirstCopy")}
            disabled={busy()}
            onPress={() => void createFirstCopy()}
          />
        </If>
        <If when={isConflictReview()}>
          <Button
            testID="settings-sync-use-local"
            variant="outline"
            label={t("settings.sync.useLocalVersion")}
            disabled={busy() || !acceptReview()}
            onPress={() => void chooseLocalConflict()}
          />
        </If>
        <If when={result()?.status === "first_use_existing"}>
          <Button
            testID="settings-sync-publish-local-first"
            variant="outline"
            label={t("settings.sync.publishLocalFirst")}
            disabled={busy() || !acceptReview()}
            onPress={() => void publishLocal()}
          />
        </If>
        <If when={reviewedHeads().length > 0}>
          <View class="gap-3">
            <Text class="text-sm font-medium">{t("settings.sync.reviewTitle")}</Text>
            <Text class="text-sm text-muted-foreground">{t("settings.sync.reviewNote")}</Text>
            {reviewedHeads().map((head: SyncHeadSummary) => (
              <View class="gap-2 rounded-xl border border-border p-3">
                <Text class="text-sm font-medium">
                  {head.writer === ledger()?.writer
                    ? t("settings.sync.thisDevice")
                    : syncDeviceAlias(head.writer)}
                </Text>
                <Text class="text-xs text-muted-foreground">
                  {head.includeCredentials
                    ? t("settings.sync.credentialsIncluded")
                    : t("settings.sync.credentialsExcluded")}
                </Text>
                <Text class="text-xs text-muted-foreground">
                  {t("settings.sync.digest", { digest: head.payloadDigest.slice(0, 12) })}
                </Text>
                {previewLines(head.fileId).map((line: string) => (
                  <Text
                    testID={`settings-sync-diff-${head.fileId}`}
                    class="text-xs text-muted-foreground"
                  >
                    {line}
                  </Text>
                ))}
                <Button
                  testID={`settings-sync-use-${head.fileId}`}
                  variant="outline"
                  label={t("settings.sync.useVersion")}
                  disabled={busy() || (requiresReviewConsent(head.fileId) && !acceptReview())}
                  onPress={() => void chooseReviewed(head.fileId)}
                />
              </View>
            ))}
            <If
              when={reviewedHeads().some((head: SyncHeadSummary) =>
                requiresReviewConsent(head.fileId),
              )}
            >
              <Switch
                testID="settings-sync-accept-review"
                label={t("settings.sync.acceptReview")}
                checked={acceptReview()}
                onChange={(checked: boolean) => acceptReview.set(checked)}
              />
              <Text class="text-xs text-muted-foreground">
                {t("settings.sync.acceptReviewNote")}
              </Text>
            </If>
            <Button
              testID="settings-sync-cancel-review"
              variant="ghost"
              label={t("settings.sync.cancelReview")}
              disabled={busy()}
              onPress={() => {
                result.set(null);
                acceptReview.set(false);
                notice.set("");
                error.set("");
              }}
            />
          </View>
        </If>
        <If when={noticeText().length > 0}>
          <Text testID="settings-sync-notice" class="text-sm text-muted-foreground">
            {noticeText()}
          </Text>
        </If>
        <If when={errorText().length > 0}>
          <Text testID="settings-sync-error" role="alert" class="text-sm text-destructive">
            {errorText()}
          </Text>
        </If>
      </Card>
      <AppDialog
        open={disconnectOpen()}
        title={t("settings.sync.disconnectTitle")}
        onOpenChange={(open) => {
          if (!open) disconnectOpen.set(false);
        }}
        footer={
          <View class="flex-row gap-2">
            <Button
              variant="ghost"
              label={t("settings.sync.cancel")}
              onPress={() => disconnectOpen.set(false)}
            />
            <Button
              testID="settings-sync-confirm-disconnect"
              variant="primary"
              label={t("settings.sync.confirmDisconnect")}
              disabled={busy()}
              onPress={() => void disconnectAccount()}
            />
          </View>
        }
      >
        <View class="gap-3">
          <Text class="text-sm text-muted-foreground">{t("settings.sync.disconnectNote")}</Text>
          <Switch
            testID="settings-sync-revoke"
            label={t("settings.sync.revoke")}
            checked={revoke()}
            onChange={(checked: boolean) => revoke.set(checked)}
          />
        </View>
      </AppDialog>
    </>
  );
}
