import { effect, Image, locale, signal, Storage, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { OAuthCallbackNative } from "langnext-native";
import { Badge, type BadgeTone } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { CredentialInput } from "../../components/ui/credential-input";
import { AppDialog } from "../../components/ui/dialog";
import { Icon, type IconName, type IconTone } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { Progress } from "../../components/ui/progress";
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

type CalloutTone = "brand" | "warning" | "destructive";

const CALLOUT_STYLE: Record<CalloutTone, { container: string; iconTone: IconTone; title: string }> =
  {
    brand: {
      container: "border-brand/40 bg-brand-soft",
      iconTone: "brand",
      title: "text-sm font-medium text-brand",
    },
    warning: {
      container: "border-warning/40 bg-warning/15",
      iconTone: "warning",
      title: "text-sm font-medium text-foreground",
    },
    destructive: {
      container: "border-destructive/40 bg-destructive/15",
      iconTone: "destructive",
      title: "text-sm font-medium text-destructive",
    },
  };

function formatConfirmedTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return String(timestamp);
  try {
    return new Intl.DateTimeFormat(locale(), {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function SyncCallout(props: {
  tone: CalloutTone;
  icon: IconName;
  title?: string;
  titleTestID?: string;
  body: string;
  bodyTestID?: string;
  role?: "alert";
  compact?: boolean;
  action?: JSX.Element;
}) {
  const style = () => CALLOUT_STYLE[props.tone];
  const alignClass = () =>
    props.compact && props.title === undefined ? "items-center" : "items-start";

  return (
    <View
      class={`flex-row ${alignClass()} gap-3 border ${style().container} ${
        props.compact ? "rounded-lg px-3 py-2" : "rounded-xl px-4 py-3"
      }`}
    >
      <Icon
        name={props.icon}
        tone={style().iconTone}
        class={`${props.compact && props.title === undefined ? "" : "mt-0.5"} size-4 shrink-0`}
      />
      <View class="min-w-0 flex-1 gap-1">
        <If when={props.title !== undefined}>
          <Text testID={props.titleTestID} class={style().title}>
            {props.title}
          </Text>
        </If>
        <Text
          testID={props.bodyTestID}
          role={props.role}
          class="text-xs leading-relaxed text-foreground"
        >
          {props.body}
        </Text>
        <If when={props.action !== undefined}>
          <View class="pt-1.5">{props.action}</View>
        </If>
      </View>
    </View>
  );
}

function SyncStatusMessages(props: {
  notice: string;
  error: string;
  onDismissNotice: () => void;
  onDismissError: () => void;
}) {
  return (
    <>
      <If when={props.notice.length > 0}>
        <InlineNotice
          testID="settings-sync-notice"
          tone="neutral"
          message={props.notice}
          onDismiss={props.onDismissNotice}
        />
      </If>
      <If when={props.error.length > 0}>
        <InlineNotice
          testID="settings-sync-error"
          tone="destructive"
          message={props.error}
          onDismiss={props.onDismissError}
        />
      </If>
    </>
  );
}

function SyncFooterBar(props: { caption?: string; actions: JSX.Element }) {
  return (
    <View
      class={`flex-row flex-wrap items-center gap-3 border-t border-border pt-4 ${
        props.caption !== undefined ? "justify-between" : "justify-end"
      }`}
    >
      <If when={props.caption !== undefined}>
        <Text class="min-w-0 flex-1 text-xs text-muted-foreground">{props.caption}</Text>
      </If>
      <View class="flex-row flex-wrap items-center justify-end gap-2">{props.actions}</View>
    </View>
  );
}

function SyncProviderBanner(props: {
  loading: boolean;
  account: string | null;
  writer: string | null;
  busy: boolean;
  onDisconnect: () => void;
}) {
  return (
    <View class="flex-row flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-subtle px-4 py-3">
      <View class="min-w-0 flex-1 flex-row items-center gap-3">
        <View class="size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card shadow-control">
          <Image src={googleDriveIcon} accessibilityElementsHidden={true} class="size-6" />
        </View>
        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class="text-sm font-semibold text-card-foreground">
              {t("settings.sync.provider")}
            </Text>
            <If when={!props.loading}>
              <Badge
                pill
                dot
                tone={props.account !== null ? "success" : "neutral"}
                label={
                  props.account !== null
                    ? t("settings.sync.connected")
                    : t("settings.sync.disconnected")
                }
              />
            </If>
          </View>
          <If when={props.account !== null}>
            <View class="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
              <Text testID="settings-sync-account" class="text-xs text-muted-foreground">
                {t("settings.sync.account", { suffix: maskSyncAccount(props.account ?? "") })}
              </Text>
              <If when={props.writer !== null}>
                <Text class="text-xs text-muted-foreground">·</Text>
                <Text testID="settings-sync-device" class="text-xs text-muted-foreground">
                  {t("settings.sync.device", {
                    id: (props.writer ?? "").slice(0, 8),
                  })}
                </Text>
              </If>
            </View>
          </If>
        </View>
      </View>
      <If when={props.account !== null}>
        <Button
          testID="settings-sync-disconnect"
          variant="destructive-outline"
          size="sm"
          disabled={props.busy}
          accessibilityLabel={t("settings.sync.disconnect")}
          onPress={props.onDisconnect}
        >
          <Icon name="mdi:link-variant-off" tone="destructive" class="size-3.5 shrink-0" />
          <Text class="text-sm font-medium text-destructive">{t("settings.sync.disconnect")}</Text>
        </Button>
      </If>
    </View>
  );
}

interface SyncStatusBadgeInfo {
  tone: BadgeTone;
  label: string;
}

function resolveStatusBadge(
  currentStage: SyncStage,
  isBusy: boolean,
  currentLedger: SyncLedgerState | null,
  currentResult: SyncNowResult | null,
): SyncStatusBadgeInfo {
  switch (currentStage) {
    case "loading":
      return { tone: "neutral", label: t("settings.sync.status.loading") };
    case "disconnected":
      return { tone: "neutral", label: t("settings.sync.status.disconnected") };
    case "ledger_error":
      return { tone: "destructive", label: t("settings.sync.status.ledgerError") };
    case "checking":
      return { tone: "brand", label: t("settings.sync.status.checking") };
    case "create":
      return { tone: "neutral", label: t("settings.sync.status.noDataset") };
    case "unlock":
      return { tone: "warning", label: t("settings.sync.status.locked") };
    case "policy":
      return { tone: "warning", label: t("settings.sync.status.policyReview") };
    case "mixed":
      return { tone: "destructive", label: t("settings.sync.status.mixed") };
    case "invalid":
      return { tone: "destructive", label: t("settings.sync.status.invalid") };
    case "ready": {
      if (isBusy || currentResult?.status === "busy") {
        return { tone: "brand", label: t("settings.sync.status.syncing") };
      }
      if (
        currentLedger?.pendingTransferId != null &&
        currentLedger?.pendingTransfer?.resolution !== "ready"
      ) {
        return { tone: "warning", label: t("settings.sync.status.pendingRestart") };
      }
      if (
        currentResult?.status === "review_required" ||
        currentResult?.status === "first_use_existing" ||
        currentResult?.status === "credential_review_required"
      ) {
        return { tone: "warning", label: t("settings.sync.status.reviewNeeded") };
      }
      if (currentResult?.status === "paused") {
        return { tone: "warning", label: t("settings.sync.status.paused") };
      }
      if (currentLedger?.acceptedDigest === null) {
        return { tone: "neutral", label: t("settings.sync.status.noRemoteCopy") };
      }
      return { tone: "success", label: t("settings.sync.status.active") };
    }
  }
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
  const configured = OAuthCallbackNative.oauthClient() !== null;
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
    return t("settings.sync.lastConfirmed", { time: formatConfirmedTime(value) });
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

  const statusBadge = () => resolveStatusBadge(stage(), busy(), ledger(), result());
  const isCreateStage = () => stage() === "create";
  const setupSubmitLabel = () => {
    if (isCreateStage()) {
      return busy() ? t("settings.sync.creating") : t("settings.sync.create");
    }
    return busy() ? t("settings.sync.unlocking") : t("settings.sync.unlock");
  };

  return (
    <>
      <Card testID="settings-sync-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
        <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
          <View class="min-w-0 flex-row flex-wrap items-center gap-2.5">
            <SectionHeading title={t("settings.sync.cardTitle")} />
            <Badge
              testID="settings-sync-status-badge"
              pill
              dot
              tone={statusBadge().tone}
              label={statusBadge().label}
            />
          </View>
          <Text testID="settings-sync-scope" class="text-xs text-muted-foreground">
            {t("settings.sync.scopeNote")}
          </Text>
        </View>

        <SyncProviderBanner
          loading={loading()}
          account={account()}
          writer={ledger()?.writer ?? null}
          busy={busy()}
          onDisconnect={openDisconnect}
        />

        <If when={!configured}>
          <InlineNotice
            testID="settings-sync-unconfigured"
            tone="neutral"
            message={t("settings.sync.unconfigured")}
          />
        </If>

        <If when={stage() === "loading"}>
          <View class="flex-row items-center gap-2.5 rounded-xl border border-border bg-surface-subtle px-4 py-3">
            <Icon name="info" tone="muted-foreground" class="size-4 shrink-0" />
            <Text class="text-sm text-muted-foreground">{t("settings.sync.loading")}</Text>
          </View>
        </If>

        <If when={stage() === "checking"}>
          <View class="gap-2.5 rounded-xl border border-border bg-surface-subtle px-4 py-3">
            <View class="flex-row items-center gap-2.5">
              <Icon name="mdi:cloud-sync-outline" tone="brand" class="size-4 shrink-0" />
              <Text class="text-sm text-foreground">{t("settings.sync.checking")}</Text>
            </View>
            <Progress indeterminate size="sm" accessibilityLabel={t("settings.sync.checking")} />
          </View>
        </If>

        <If when={stage() === "ledger_error"}>
          <SyncCallout
            tone="destructive"
            icon="alert-circle"
            role="alert"
            bodyTestID="settings-sync-ledger-error"
            body={t("settings.sync.ledgerError")}
          />
        </If>

        <If when={stage() === "mixed"}>
          <SyncCallout
            tone="destructive"
            icon="alert-circle"
            role="alert"
            bodyTestID="settings-sync-mixed"
            body={t("settings.sync.mixedSalts")}
          />
        </If>

        <If when={stage() === "invalid"}>
          <SyncCallout
            tone="destructive"
            icon="alert-circle"
            role="alert"
            bodyTestID="settings-sync-invalid"
            body={t("settings.sync.invalidRemote")}
            action={
              <Button
                testID="settings-sync-recheck"
                variant="outline"
                size="sm"
                label={t("settings.sync.retry")}
                disabled={busy()}
                onPress={() => void refreshRemote(account() ?? "")}
              />
            }
          />
        </If>

        <If when={stage() === "disconnected"}>
          <SyncFooterBar
            caption={t("settings.sync.disconnectedNote")}
            actions={
              <Button
                testID="settings-sync-connect"
                variant="primary"
                disabled={busy() || !configured}
                accessibilityLabel={
                  busy() ? t("settings.sync.connecting") : t("settings.sync.connect")
                }
                onPress={() => void connectAccount()}
              >
                <Icon name="mdi:link-variant" tone="primary-foreground" class="size-4 shrink-0" />
                <Text class="text-sm font-medium text-primary-foreground">
                  {busy() ? t("settings.sync.connecting") : t("settings.sync.connect")}
                </Text>
              </Button>
            }
          />
        </If>

        <If when={stage() === "create" || stage() === "unlock"}>
          <View class="gap-4">
            <SyncCallout
              tone="brand"
              icon="mdi:shield-lock-outline"
              title={t("settings.sync.e2eTitle")}
              bodyTestID="settings-sync-setup-note"
              body={isCreateStage() ? t("settings.sync.empty") : t("settings.sync.existing")}
            />

            <View class="gap-1.5">
              <Text class="text-sm font-medium text-foreground">{t("settings.sync.password")}</Text>
              <CredentialInput
                testID="settings-sync-password"
                leadingIcon="mdi:key-outline"
                alwaysShowToggle={true}
                value={password()}
                placeholder={
                  isCreateStage()
                    ? t("settings.sync.passwordPlaceholderCreate")
                    : t("settings.sync.passwordPlaceholderUnlock")
                }
                accessibilityLabel={t("settings.sync.password")}
                onChange={(value: string) => {
                  password.set(value);
                  if (error() !== "") error.set("");
                }}
                onSubmit={() => void (isCreateStage() ? createDataset() : unlockDataset())}
              />
              <Text class="text-xs text-muted-foreground">
                {isCreateStage()
                  ? t("settings.sync.passwordNoteCreate")
                  : t("settings.sync.passwordNoteUnlock")}
              </Text>
            </View>

            <View class="rounded-xl border border-border bg-card">
              <View class="p-1">
                <Switch
                  testID="settings-sync-remember"
                  label={t("settings.sync.remember")}
                  description={t("settings.sync.rememberNote")}
                  checked={remember()}
                  onChange={(checked: boolean) => remember.set(checked)}
                  class="rounded-lg px-3 py-2.5"
                />
              </View>
              <If when={isCreateStage()}>
                <View class="h-px bg-border" />
                <View class="gap-1.5 p-1">
                  <Switch
                    testID="settings-sync-include-credentials"
                    label={t("settings.sync.includeCredentials")}
                    description={t("settings.sync.includeCredentialsDescription")}
                    badge={
                      <Badge
                        pill
                        tone="warning"
                        icon="mdi:lock-outline"
                        label={t("settings.sync.includeCredentialsFixedBadge")}
                      />
                    }
                    checked={includeCredentials()}
                    onChange={(checked: boolean) => includeCredentials.set(checked)}
                    class="rounded-lg px-3 py-2.5"
                  />
                  <View class="px-3 pb-2.5">
                    <SyncCallout
                      tone="warning"
                      icon="mdi:lock-outline"
                      compact
                      body={t("settings.sync.includeCredentialsNote")}
                    />
                  </View>
                </View>
              </If>
            </View>

            <SyncStatusMessages
              notice={noticeText()}
              error={errorText()}
              onDismissNotice={() => notice.set("")}
              onDismissError={() => error.set("")}
            />

            <SyncFooterBar
              caption={t("settings.sync.footerEncryptionNote")}
              actions={
                <Button
                  testID="settings-sync-submit-setup"
                  variant="primary"
                  disabled={busy()}
                  accessibilityLabel={setupSubmitLabel()}
                  onPress={() => void (isCreateStage() ? createDataset() : unlockDataset())}
                >
                  <Icon
                    name={isCreateStage() ? "mdi:shield-check-outline" : "mdi:lock-open-outline"}
                    tone="primary-foreground"
                    class="size-4 shrink-0"
                  />
                  <Text class="text-sm font-medium text-primary-foreground">
                    {setupSubmitLabel()}
                  </Text>
                </Button>
              }
            />
          </View>
        </If>

        <If when={stage() === "policy"}>
          <View
            testID="settings-sync-policy-review"
            class="gap-4 rounded-xl border border-border bg-surface-subtle p-4"
          >
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Icon name="mdi:shield-lock-outline" tone="brand" class="size-4 shrink-0" />
                <Text class="text-sm font-semibold text-card-foreground">
                  {t("settings.sync.policyReviewTitle")}
                </Text>
              </View>
              <Badge
                testID="settings-sync-policy-status"
                pill
                dot
                tone={provisionalPolicy()?.includeCredentials ? "warning" : "neutral"}
                label={
                  provisionalPolicy()?.includeCredentials
                    ? t("settings.sync.credentialsIncluded")
                    : t("settings.sync.credentialsExcluded")
                }
              />
            </View>

            <SyncCallout
              tone={provisionalPolicy()?.includeCredentials ? "warning" : "brand"}
              icon={
                provisionalPolicy()?.includeCredentials ? "mdi:key-outline" : "mdi:lock-outline"
              }
              body={
                provisionalPolicy()?.includeCredentials
                  ? t("settings.sync.policyReviewIncluded")
                  : t("settings.sync.policyReviewExcluded")
              }
            />

            <View class="rounded-xl border border-border bg-card p-1">
              <Switch
                testID="settings-sync-policy-consent"
                label={t("settings.sync.policyReviewConsent")}
                checked={policyConsent()}
                onChange={(checked: boolean) => policyConsent.set(checked)}
                class="rounded-lg px-3 py-2.5"
              />
            </View>

            <SyncStatusMessages
              notice=""
              error={errorText()}
              onDismissNotice={() => notice.set("")}
              onDismissError={() => error.set("")}
            />

            <SyncFooterBar
              actions={
                <>
                  <Button
                    testID="settings-sync-policy-decline"
                    variant="ghost"
                    label={t("settings.sync.declinePolicy")}
                    disabled={busy()}
                    onPress={() => void declinePolicy()}
                  />
                  <Button
                    testID="settings-sync-policy-accept"
                    variant="primary"
                    label={t("settings.sync.acceptPolicy")}
                    disabled={busy() || !policyConsent()}
                    onPress={() => void acceptPolicy()}
                  />
                </>
              }
            />
          </View>
        </If>

        <If when={stage() === "ready"}>
          <View class="gap-4">
            <View class="rounded-xl border border-border bg-card">
              <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-t-xl bg-surface-subtle px-4 py-3">
                <View class="min-w-0 flex-1 flex-row items-center gap-2">
                  <Icon name="mdi:history" tone="muted-foreground" class="size-4 shrink-0" />
                  <Text
                    testID="settings-sync-last-confirmed"
                    class="min-w-0 flex-1 text-xs text-muted-foreground"
                  >
                    {lastConfirmed()}
                  </Text>
                </View>
                <Badge
                  pill
                  icon={ledger()?.includeCredentials ? "mdi:key-outline" : "mdi:lock-outline"}
                  tone={ledger()?.includeCredentials ? "primary" : "neutral"}
                  label={
                    ledger()?.includeCredentials
                      ? t("settings.sync.credentialsIncluded")
                      : t("settings.sync.credentialsExcluded")
                  }
                />
              </View>
              <View class="h-px bg-border" />
              <View class="p-1">
                <Switch
                  testID="settings-sync-auto"
                  label={t("settings.sync.autoSync")}
                  description={t("settings.sync.autoSyncNote")}
                  checked={autoSync()}
                  disabled={busy()}
                  onChange={(checked: boolean) => void changeAutoSync(checked)}
                  class="rounded-lg px-3 py-2.5"
                />
              </View>
            </View>

            <If
              when={
                ledger()?.pendingTransferId != null &&
                ledger()?.pendingTransfer?.resolution !== "ready"
              }
            >
              <SyncCallout
                tone="warning"
                icon="mdi:refresh"
                titleTestID="settings-sync-pending"
                title={t("settings.sync.pendingTitle")}
                body={t("settings.sync.pendingBody")}
                action={
                  <Button
                    testID="settings-sync-cancel-pending"
                    variant="outline"
                    size="sm"
                    label={t("settings.sync.cancelPending")}
                    disabled={busy()}
                    onPress={() => void cancelPendingSync()}
                  />
                }
              />
            </If>

            <If when={result()?.status === "first_use_empty"}>
              <SyncCallout
                tone="brand"
                icon="mdi:shield-check-outline"
                body={t("settings.sync.firstUseEmpty")}
                action={
                  <Button
                    testID="settings-sync-create-first"
                    variant="primary"
                    size="sm"
                    label={t("settings.sync.createFirstCopy")}
                    disabled={busy()}
                    onPress={() => void createFirstCopy()}
                  />
                }
              />
            </If>

            <If when={credentialReview() !== null}>
              <View class="gap-3 rounded-xl border border-warning/40 bg-surface-subtle p-4">
                <View class="flex-row items-start gap-2.5">
                  <Icon name="mdi:key-outline" tone="warning" class="mt-0.5 size-4 shrink-0" />
                  <View class="min-w-0 flex-1 gap-1">
                    <Text
                      testID="settings-sync-credential-review"
                      class="text-sm font-medium text-card-foreground"
                    >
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
                          destinations:
                            credentialReview()?.credentialChanges.destinations.join(", ") ?? "",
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
                  </View>
                </View>

                <View class="rounded-xl border border-border bg-card p-1">
                  <Switch
                    testID="settings-sync-accept-credential-review"
                    label={t("settings.sync.credentialReviewConsent")}
                    checked={acceptReview()}
                    onChange={(checked: boolean) => acceptReview.set(checked)}
                    class="rounded-lg px-3 py-2"
                  />
                </View>

                <View class="flex-row flex-wrap items-center justify-end gap-2">
                  <Button
                    testID="settings-sync-cancel-credential-review"
                    variant="ghost"
                    size="sm"
                    label={t("settings.sync.cancelReview")}
                    disabled={busy()}
                    onPress={() => {
                      result.set(null);
                      acceptReview.set(false);
                    }}
                  />
                  <Button
                    testID="settings-sync-approve-credentials"
                    variant="primary"
                    size="sm"
                    label={t("settings.sync.approveCredentials")}
                    disabled={busy() || !acceptReview()}
                    onPress={() => void approveCredentialPublish()}
                  />
                </View>
              </View>
            </If>

            <If when={reviewedHeads().length > 0}>
              <View class="gap-3 rounded-xl border border-border bg-surface-subtle p-4">
                <View class="gap-1">
                  <Text class="text-sm font-semibold text-card-foreground">
                    {t("settings.sync.reviewTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground">{t("settings.sync.reviewNote")}</Text>
                </View>

                <View class="gap-2.5">
                  {reviewedHeads().map((head: SyncHeadSummary) => (
                    <View class="gap-2.5 rounded-xl border border-border bg-card p-3.5">
                      <View class="flex-row flex-wrap items-center justify-between gap-2">
                        <View class="flex-row flex-wrap items-center gap-2">
                          <Text class="text-sm font-medium text-card-foreground">
                            {head.writer === ledger()?.writer
                              ? t("settings.sync.thisDevice")
                              : head.writer === null
                                ? ""
                                : t("settings.sync.device", { id: head.writer.slice(0, 8) })}
                          </Text>
                          <Badge
                            pill
                            tone={head.includeCredentials ? "warning" : "neutral"}
                            label={
                              head.includeCredentials
                                ? t("settings.sync.credentialsIncluded")
                                : t("settings.sync.credentialsExcluded")
                            }
                          />
                        </View>
                        <Badge
                          mono
                          tone="neutral"
                          label={t("settings.sync.digest", {
                            digest: head.payloadDigest.slice(0, 12),
                          })}
                        />
                      </View>
                      <View class="gap-1">
                        {previewLines(head.fileId).map((line: string) => (
                          <Text
                            testID={`settings-sync-diff-${head.fileId}`}
                            class="text-xs text-muted-foreground"
                          >
                            {line}
                          </Text>
                        ))}
                      </View>
                      <View class="flex-row justify-end">
                        <Button
                          testID={`settings-sync-use-${head.fileId}`}
                          variant="outline"
                          size="sm"
                          label={t("settings.sync.useVersion")}
                          disabled={
                            busy() || (requiresReviewConsent(head.fileId) && !acceptReview())
                          }
                          onPress={() => void chooseReviewed(head.fileId)}
                        />
                      </View>
                    </View>
                  ))}
                </View>

                <If
                  when={reviewedHeads().some((head: SyncHeadSummary) =>
                    requiresReviewConsent(head.fileId),
                  )}
                >
                  <View class="rounded-xl border border-border bg-card p-1">
                    <Switch
                      testID="settings-sync-accept-review"
                      label={t("settings.sync.acceptReview")}
                      description={t("settings.sync.acceptReviewNote")}
                      checked={acceptReview()}
                      onChange={(checked: boolean) => acceptReview.set(checked)}
                      class="rounded-lg px-3 py-2"
                    />
                  </View>
                </If>

                <View class="flex-row flex-wrap items-center justify-end gap-2">
                  <Button
                    testID="settings-sync-cancel-review"
                    variant="ghost"
                    size="sm"
                    label={t("settings.sync.cancelReview")}
                    disabled={busy()}
                    onPress={() => {
                      result.set(null);
                      acceptReview.set(false);
                      notice.set("");
                      error.set("");
                    }}
                  />
                  <If when={isConflictReview()}>
                    <Button
                      testID="settings-sync-use-local"
                      variant="outline"
                      size="sm"
                      label={t("settings.sync.useLocalVersion")}
                      disabled={busy() || !acceptReview()}
                      onPress={() => void chooseLocalConflict()}
                    />
                  </If>
                  <If when={result()?.status === "first_use_existing"}>
                    <Button
                      testID="settings-sync-publish-local-first"
                      variant="outline"
                      size="sm"
                      label={t("settings.sync.publishLocalFirst")}
                      disabled={busy() || !acceptReview()}
                      onPress={() => void publishLocal()}
                    />
                  </If>
                </View>
              </View>
            </If>

            <If when={resultText().length > 0}>
              <View class="flex-row items-center gap-2 rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5">
                <Icon
                  name={
                    result()?.status === "up_to_date" || result()?.status === "published"
                      ? "check-circle"
                      : result()?.status === "paused" || result()?.status === "upload_uncertain"
                        ? "alert-circle"
                        : "info"
                  }
                  tone={
                    result()?.status === "up_to_date" || result()?.status === "published"
                      ? "success"
                      : result()?.status === "paused" || result()?.status === "upload_uncertain"
                        ? "warning"
                        : "muted-foreground"
                  }
                  class="size-4 shrink-0"
                />
                <Text testID="settings-sync-result" class="min-w-0 flex-1 text-xs text-foreground">
                  {resultText()}
                </Text>
              </View>
            </If>

            <SyncStatusMessages
              notice={noticeText()}
              error={errorText()}
              onDismissNotice={() => notice.set("")}
              onDismissError={() => error.set("")}
            />

            <SyncFooterBar
              caption={t("settings.sync.footerEncryptionNote")}
              actions={
                <Button
                  testID="settings-sync-now"
                  variant="primary"
                  disabled={busy()}
                  accessibilityLabel={
                    busy() ? t("settings.sync.syncing") : t("settings.sync.syncNow")
                  }
                  onPress={() => void performSync()}
                >
                  <Icon
                    name="mdi:cloud-sync-outline"
                    tone="primary-foreground"
                    class="size-4 shrink-0"
                  />
                  <Text class="text-sm font-medium text-primary-foreground">
                    {busy() ? t("settings.sync.syncing") : t("settings.sync.syncNow")}
                  </Text>
                </Button>
              }
            />
          </View>
        </If>

        <If
          when={
            stage() !== "create" &&
            stage() !== "unlock" &&
            stage() !== "policy" &&
            stage() !== "ready"
          }
        >
          <SyncStatusMessages
            notice={noticeText()}
            error={errorText()}
            onDismissNotice={() => notice.set("")}
            onDismissError={() => error.set("")}
          />
        </If>
      </Card>

      <AppDialog
        open={disconnectOpen()}
        title={t("settings.sync.disconnectTitle")}
        description={t("settings.sync.disconnectNote")}
        role="alertdialog"
        closeOnEscape={!busy()}
        closeOnBackdropPress={!busy()}
        onOpenChange={(open) => {
          if (!open && !busy()) disconnectOpen.set(false);
        }}
        footer={
          <View class="flex-row gap-2">
            <Button
              variant="outline"
              size="sm"
              label={t("settings.sync.cancel")}
              disabled={busy()}
              onPress={() => disconnectOpen.set(false)}
            />
            <Button
              testID="settings-sync-confirm-disconnect"
              variant="destructive"
              size="sm"
              label={t("settings.sync.confirmDisconnect")}
              disabled={busy()}
              onPress={() => void disconnectAccount()}
            />
          </View>
        }
      >
        <View class="rounded-xl border border-border bg-surface-subtle p-1">
          <Switch
            testID="settings-sync-revoke"
            label={t("settings.sync.revoke")}
            checked={revoke()}
            disabled={busy()}
            onChange={(checked: boolean) => revoke.set(checked)}
            class="rounded-lg px-3 py-2"
          />
        </View>
      </AppDialog>
    </>
  );
}
