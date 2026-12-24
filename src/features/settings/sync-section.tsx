import { effect, Image, locale, signal, Storage, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { OAuthCallbackNative } from "langnext-native";
import { Badge, type BadgeTone } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { AppDialog, ConfirmDialog } from "../../components/ui/dialog";
import { Icon, type IconName, type IconTone } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { Progress } from "../../components/ui/progress";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toast";
import googleDriveIcon from "../../../assets/icons/google-drive.svg";
import {
  acknowledgeConfigurationReview,
  configurationAccessState,
} from "../../framework/configuration-access";
import { getIntegrationRegistry } from "../../framework/integrations";
import {
  connectDrive,
  defaultDriveAuthDeps,
  disconnectDrive,
  GoogleDriveAuthError,
  lookupDriveAccountEmail,
  refreshDrive,
} from "../../integrations/sync/google-drive/auth";
import { createGoogleDriveProvider } from "../../integrations/sync/google-drive/provider";
import { createLogger } from "../../services/log";
import { reloadPortableConfigurationStores } from "../configuration/reload";
import { readConfigurationJournalPayload } from "../configuration/recovery";
import type { ReplacementCounts } from "../configuration/replacement";
import type { SyncHeadSummary } from "../sync/head";
import {
  applySyncReplacement,
  cancelSyncReplacement,
  confirmSyncReplacement,
  createFirstSyncCopy,
  inspectRemoteSyncDataset,
  publishLocalFirstUse,
  resolveConflictWithLocal,
  resolveSyncConflict,
  syncNow,
  withSyncAccountLock,
  type RemoteSyncDatasetInspection,
  type SyncCredentialApproval,
  type SyncEngineContext,
  type SyncNowResult,
} from "../sync/engine";
import {
  clearSyncLedger,
  emptySyncLedger,
  isResettableSyncLedgerError,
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
  SYNC_ACCOUNT_EMAIL_STORAGE_KEY,
  SYNC_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_STORAGE_KEY,
} from "../sync/preferences";
import { SettingsOptionGroup, SETTINGS_OPTION_ROW_CLASS } from "./option-group";

const log = createLogger("settings/sync");

export {
  SYNC_ACCOUNT_EMAIL_STORAGE_KEY,
  SYNC_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_STORAGE_KEY,
};

export function maskSyncAccount(account: string): string {
  return `••••${account.slice(-4)}`;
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
      container: "border-warning bg-warning/25",
      iconTone: "warning-ink",
      title: "text-sm font-medium text-foreground",
    },
    destructive: {
      container: "border-destructive bg-destructive/20",
      iconTone: "destructive-ink",
      title: "text-sm font-medium text-destructive-ink",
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
  email: string | null;
  busy: boolean;
  onDisconnect: () => void;
}) {
  return (
    <View class="flex-row flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle px-4 py-3">
      <View class="min-w-0 flex-1 flex-row items-center gap-3">
        <View class="size-10 shrink-0 items-center justify-center rounded border border-border bg-card">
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
                {t("settings.sync.account", {
                  suffix: props.email ?? maskSyncAccount(props.account ?? ""),
                })}
              </Text>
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
          <Text class="text-sm font-medium text-destructive-ink">
            {t("settings.sync.disconnect")}
          </Text>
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
  currentRemote: RemoteSyncDatasetInspection | null,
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
    case "invalid":
      if (
        currentRemote?.status === "invalid" &&
        (currentRemote.reason === "reconnect_required" || currentRemote.reason === "invalid_grant")
      ) {
        return { tone: "warning", label: t("settings.sync.status.paused") };
      }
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
  | "invalid"
  | "ready";

function keyChangeLines(changes: {
  additions: number;
  replacements: number;
  removals: number;
  missing: number;
}): string[] {
  const lines: string[] = [];
  if (changes.additions > 0) {
    lines.push(t("settings.sync.keysAdded", { count: changes.additions }));
  }
  if (changes.replacements > 0) {
    lines.push(t("settings.sync.keysReplaced", { count: changes.replacements }));
  }
  if (changes.removals > 0) {
    lines.push(t("settings.sync.keysRemoved", { count: changes.removals }));
  }
  if (changes.missing > 0) {
    lines.push(t("settings.sync.keysMissing", { count: changes.missing }));
  }
  return lines;
}

function keyChangeSummary(
  changes:
    | {
        additions: number;
        replacements: number;
        removals: number;
        missing: number;
      }
    | undefined,
): string {
  if (changes === undefined) return "";
  const lines = keyChangeLines(changes);
  if (lines.length === 0) return "";
  return [t("settings.sync.credentialReviewIntro"), ...lines].join(
    t("settings.sync.sentenceSeparator"),
  );
}

const CHOICE_SECTIONS = [
  ["general", "settings.sync.sections.general"],
  ["models", "settings.sync.sections.models"],
  ["presets", "settings.sync.sections.presets"],
  ["channels", "settings.sync.sections.channels"],
  ["translation", "settings.sync.sections.translation"],
] as const;

function choiceCountChips(counts: ReplacementCounts): string[] {
  const chips: string[] = [];
  for (const [key, labelKey] of CHOICE_SECTIONS) {
    const section = t(labelKey);
    const count = counts[key];
    if (count.added > 0) {
      chips.push(t("settings.sync.chipAdded", { section, count: count.added }));
    }
    if (count.changed > 0) {
      chips.push(t("settings.sync.chipChanged", { section, count: count.changed }));
    }
    if (count.removed > 0) {
      chips.push(t("settings.sync.chipRemoved", { section, count: count.removed }));
    }
  }
  return chips;
}

function cloudKeyWarning(removals: number, destinations: readonly string[]): string {
  if (removals <= 0) return "";
  if (destinations.length === 0) return t("settings.sync.choiceCloudKeys", { count: removals });
  return t("settings.sync.choiceCloudKeysNamed", {
    count: removals,
    names: destinations.join(t("settings.sync.listSeparator")),
  });
}

export function SyncSection(props: { compact: boolean }) {
  const loading = signal(true);
  const account = signal<string | null>(null);
  const accountEmail = signal<string | null>(null);
  const ledger = signal<SyncLedgerState | null>(null);
  const ledgerError = signal("");
  const remote = signal<RemoteSyncDatasetInspection | null>(null);
  const result = signal<SyncNowResult | null>(null);
  const busy = signal(false);
  const error = signal("");
  const notice = signal("");
  const includeCredentials = signal(true);
  const disconnectOpen = signal(false);
  const resetLedgerOpen = signal(false);
  const revoke = signal(false);
  const acceptReview = signal(false);
  const chosenSide = signal("");
  const dismissedResult = signal<SyncNowResult | null>(null);
  const autoSync = signal(false);
  const configured = OAuthCallbackNative.oauthClient() !== null;
  let uiController = new AbortController();
  let alive = true;

  const resetUiSignal = () => {
    uiController.abort();
    uiController = new AbortController();
  };

  const resolveAccountEmail = async (accountValue: string) => {
    try {
      const resolved = await lookupDriveAccountEmail(accountValue, {
        ...defaultDriveAuthDeps(),
        signal: uiController.signal,
      });
      if (!alive || account() !== accountValue || resolved === null) return;
      accountEmail.set(resolved);
      await Storage.setItem(SYNC_ACCOUNT_EMAIL_STORAGE_KEY, resolved).catch(() => {});
    } catch {
      // Keep the masked account id fallback when email lookup is unavailable.
    }
  };

  const refreshRemote = async (accountValue: string) => {
    remote.set(null);
    try {
      const inspected = await inspectRemoteSyncDataset(
        driveProvider(accountValue, uiController.signal),
        getIntegrationRegistry(),
      );
      if (!alive) return;
      if (inspected.status === "invalid") {
        log.warn("Failed to inspect remote sync dataset", { reason: inspected.reason });
      }
      remote.set(inspected);
      if (inspected.status === "existing" && ledger() === null && account() === accountValue) {
        await joinExistingDataset(accountValue, inspected.includeCredentials);
      }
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
          const storedEmail = await Storage.getItem(SYNC_ACCOUNT_EMAIL_STORAGE_KEY);
          if (!alive) return;
          const email = storedEmail !== null && storedEmail.length > 0 ? storedEmail : null;
          account.set(stored);
          accountEmail.set(email);
          if (email === null) void resolveAccountEmail(stored);
          try {
            const loaded = await loadSyncLedger(stored);
            if (!alive) return;
            if (loaded === null) await refreshRemote(stored);
            else ledger.set(loaded);
          } catch (caught) {
            const code = errorCode(caught);
            log.warn("Failed to load local sync ledger", { code });
            if (alive) ledgerError.set(code);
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
    };
  });

  const stage = (): SyncStage => {
    if (loading()) return "loading";
    if (account() === null) return "disconnected";
    if (ledgerError() !== "") return "ledger_error";
    if (ledger() !== null) return "ready";
    const observation = remote();
    if (observation === null) return "checking";
    if (observation.status === "empty") return "create";
    if (observation.status === "existing") return "checking";
    return "invalid";
  };

  const contextFor = (
    accountValue: string,
    ledgerValue: SyncLedgerState,
  ): SyncEngineContext | null => {
    if (ledgerValue.writer === null) return null;
    return {
      account: accountValue,
      writer: ledgerValue.writer,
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
      if (autoSync()) void startAutomaticSync();
    }
  };

  const credentialApprovalFor = (
    current: Extract<SyncNowResult, { status: "credential_review_required" }>,
    context: SyncEngineContext,
  ): SyncCredentialApproval => ({
    account: context.account,
    includeCredentials: current.ledger.includeCredentials,
    writer: context.writer,
    action: current.action,
    ...(current.chosenFileId === undefined ? {} : { chosenFileId: current.chosenFileId }),
    localDigest: current.localDigest,
    reviewed: current.reviewed,
    versions: current.versions,
  });

  const completeFirstCreate = async (
    context: SyncEngineContext,
    ledgerValue: SyncLedgerState,
  ): Promise<SyncNowResult> => {
    let outcome = await createFirstSyncCopy(context, ledgerValue);
    if (outcome.status === "credential_review_required" && outcome.action === "create_first") {
      outcome = await createFirstSyncCopy(
        context,
        outcome.ledger,
        credentialApprovalFor(outcome, context),
      );
    }
    return outcome;
  };

  const joinExistingDataset = async (accountValue: string, includeCredentials: boolean) => {
    if (!alive || account() !== accountValue || ledger() !== null) return;
    const nextLedger: SyncLedgerState = {
      ...emptySyncLedger(accountValue),
      writer: crypto.randomUUID(),
      includeCredentials,
    };
    await saveSyncLedger(accountValue, nextLedger);
    if (!alive || account() !== accountValue || ledger() !== null) return;
    ledger.set(nextLedger);
    const context = contextFor(accountValue, nextLedger);
    if (context === null) return;
    const outcome = await syncNow(context, nextLedger);
    if (!alive || account() !== accountValue) return;
    acceptOutcome(outcome);
  };

  const confirmPendingBeforeSync = async (
    accountValue: string,
    ledgerValue: SyncLedgerState,
  ): Promise<SyncLedgerState | null> => {
    if (ledgerValue.pendingTransferId === null && ledgerValue.acknowledgedReceiptId == null) {
      return ledgerValue;
    }
    const context = contextFor(accountValue, ledgerValue);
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
    const accountValue = account();
    if (
      current === null ||
      current.status !== "credential_review_required" ||
      ledgerValue === null ||
      accountValue === null ||
      busy() ||
      !acceptReview()
    ) {
      if (current?.status === "credential_review_required" && !acceptReview()) {
        error.set("consent_required");
      }
      return;
    }
    const context = contextFor(accountValue, ledgerValue);
    if (context === null) return;
    busy.set(true);
    error.set("");
    try {
      const approval = credentialApprovalFor(current, context);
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
    if (accountValue === null || ledgerValue === null) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const freshLedger = (await loadSyncLedger(accountValue)) ?? ledgerValue;
      ledger.set(freshLedger);
      const context = contextFor(accountValue, freshLedger);
      if (context === null) {
        error.set("writer_missing");
        return;
      }
      const readyLedger = await confirmPendingBeforeSync(accountValue, freshLedger);
      if (readyLedger === null) return;
      let outcome = await syncNow(context, readyLedger);
      if (outcome.status === "first_use_empty") {
        outcome = await completeFirstCreate(context, outcome.ledger);
      }
      acceptOutcome(outcome);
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
    if (
      checked &&
      (accountValue === null || ledgerValue === null || ledgerValue.acceptedDigest === null)
    ) {
      error.set("auto_sync_unavailable");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      if (checked) {
        await saveAutomaticSyncPreference(Storage, accountValue!, true);
        const started = await startAutomaticSync();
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
      if (connected.email !== null) {
        await Storage.setItem(SYNC_ACCOUNT_EMAIL_STORAGE_KEY, connected.email).catch(() => {});
      } else {
        await Storage.removeItem(SYNC_ACCOUNT_EMAIL_STORAGE_KEY).catch(() => {});
      }
      account.set(connected.account);
      accountEmail.set(connected.email);
      autoSync.set(await isAutomaticSyncEnabledForAccount(Storage, connected.account));
      remote.set(null);
      ledger.set(null);
      ledgerError.set("");
      try {
        const loaded = await loadSyncLedger(connected.account);
        if (!alive) return;
        if (loaded === null) await refreshRemote(connected.account);
        else ledger.set(loaded);
      } catch (caught) {
        const code = errorCode(caught);
        log.warn("Failed to load local sync ledger", { code });
        if (alive) ledgerError.set(code);
      }
    } catch (caught) {
      if (alive) error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const retryLedgerLoad = async () => {
    const accountValue = account();
    if (accountValue === null || busy()) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const loaded = await loadSyncLedger(accountValue);
      if (!alive || account() !== accountValue) return;
      ledgerError.set("");
      if (loaded === null) await refreshRemote(accountValue);
      else ledger.set(loaded);
    } catch (caught) {
      const code = errorCode(caught);
      log.warn("Failed to reload local sync ledger", { code });
      if (alive) ledgerError.set(code);
    } finally {
      if (alive) busy.set(false);
    }
  };

  const resetUnreadableLedger = async () => {
    const accountValue = account();
    if (accountValue === null || busy() || !isResettableSyncLedgerError(ledgerError())) return;
    stopAutomaticSync();
    resetUiSignal();
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const blocked = await withSyncAccountLock(accountValue, async () => {
        let loaded = null;
        try {
          loaded = await readConfigurationJournalPayload();
        } catch {
          return "journal_unreadable" as const;
        }
        if (loaded !== null && loaded.payload.origin === "sync") {
          return "pending_transfer_reset" as const;
        }
        await clearSyncLedger(accountValue);
        await clearAutomaticSyncPreference(Storage);
        return null;
      });
      if (!alive || account() !== accountValue) return;
      if (blocked !== null) {
        error.set(blocked);
        resetLedgerOpen.set(false);
        return;
      }
      log.info("Cleared unreadable local sync ledger");
      autoSync.set(false);
      ledger.set(null);
      ledgerError.set("");
      result.set(null);
      remote.set(null);
      resetLedgerOpen.set(false);
      await refreshRemote(accountValue);
    } catch (caught) {
      if (alive) {
        error.set(errorCode(caught));
        resetLedgerOpen.set(false);
      }
    } finally {
      if (alive) busy.set(false);
    }
  };

  const createDataset = async () => {
    const accountValue = account();
    if (accountValue === null || busy()) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      const nextLedger: SyncLedgerState = {
        ...emptySyncLedger(accountValue),
        writer: crypto.randomUUID(),
        includeCredentials: includeCredentials(),
      };
      await saveSyncLedger(accountValue, nextLedger);
      ledger.set(nextLedger);
      const context = contextFor(accountValue, nextLedger);
      if (context !== null) acceptOutcome(await completeFirstCreate(context, nextLedger));
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const chooseReviewed = async (chosenFileId: string) => {
    const accountValue = account();
    const ledgerValue = ledger();
    const current = result();
    if (
      accountValue === null ||
      ledgerValue === null ||
      current === null ||
      (current.status !== "review_required" && current.status !== "first_use_existing") ||
      busy()
    )
      return;
    if (requiresReviewConsent(chosenFileId) && !acceptReview()) {
      error.set("consent_required");
      return;
    }
    const context = contextFor(accountValue, ledgerValue);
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
      const applied = await applySyncReplacement({
        context,
        ledger: ledgerValue,
        reviewed: current.reviewed,
        chosenFileId,
        decisionKind,
        localDigest: current.localDigest,
        consentConfirmed: !requiresReviewConsent(chosenFileId) || acceptReview(),
      });
      if (applied.status === "paused") {
        error.set(applied.reason);
        ledger.set(applied.ledger);
        return;
      }
      ledger.set(applied.ledger);
      if (applied.status === "unchanged") {
        if (applied.ledger.pendingTransfer?.resolution === "ready") {
          acceptOutcome(await syncNow(context, applied.ledger));
          return;
        }
        toast.info(t("settings.sync.notice.unchanged"));
        return;
      }
      await reloadPortableConfigurationStores();
      if (applied.resolution === "ready") {
        chosenSide.set("");
        acceptReview.set(false);
        acceptOutcome(await syncNow(context, applied.ledger));
        return;
      }
      chosenSide.set("");
      result.set(null);
      acceptReview.set(false);
      for (const owner of configurationAccessState().reviewRequired) {
        acknowledgeConfigurationReview(owner);
      }
      resumeAutomaticSync();
      if (autoSync()) void startAutomaticSync();
      toast.success(t("settings.sync.notice.appliedRemote"));
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const chooseLocalConflict = async () => {
    const accountValue = account();
    const ledgerValue = ledger();
    const current = result();
    if (
      accountValue === null ||
      ledgerValue === null ||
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
    const context = contextFor(accountValue, ledgerValue);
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
    const current = result();
    if (
      accountValue === null ||
      ledgerValue === null ||
      current === null ||
      current.status !== "first_use_existing" ||
      busy()
    )
      return;
    if (requiresReviewConsent(current.heads[0]?.fileId ?? "") && !acceptReview()) {
      error.set("consent_required");
      return;
    }
    const context = contextFor(accountValue, ledgerValue);
    if (context === null) return;
    busy.set(true);
    error.set("");
    notice.set("");
    try {
      let outcome = await publishLocalFirstUse(context, ledgerValue, current.reviewed);
      if (outcome.status === "credential_review_required" && outcome.action === "first_use_local") {
        outcome = await publishLocalFirstUse(
          context,
          outcome.ledger,
          outcome.reviewed,
          credentialApprovalFor(outcome, context),
        );
      }
      acceptOutcome(outcome);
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
    try {
      await disconnectDrive(accountValue, { revoke: revoke() });
    } catch (caught) {
      error.set(errorCode(caught));
    } finally {
      await clearAutomaticSyncPreference(Storage);
      await Storage.removeItem(SYNC_ACCOUNT_STORAGE_KEY).catch(() => {});
      await Storage.removeItem(SYNC_ACCOUNT_EMAIL_STORAGE_KEY).catch(() => {});
      autoSync.set(false);
      disconnectOpen.set(false);
      resetLedgerOpen.set(false);
      account.set(null);
      accountEmail.set(null);
      ledger.set(null);
      ledgerError.set("");
      remote.set(null);
      result.set(null);
      includeCredentials.set(true);
      busy.set(false);
    }
  };

  const errorText = () => {
    const code = error();
    if (code === "") return "";
    if (code === "reconnect_required" || code === "invalid_grant") {
      return t("settings.sync.errors.reconnectRequired");
    }
    if (code === "capture_failed") return t("settings.sync.errors.captureFailed");
    if (code === "stale_review") return t("settings.sync.errors.staleReview");
    if (code === "consent_required") return t("settings.sync.errors.consentRequired");
    if (code === "pending_transfer") return t("settings.sync.errors.pendingTransfer");
    if (code === "pending_transfer_reset") return t("settings.sync.errors.pendingTransferReset");
    if (code === "journal_unreadable") return t("settings.sync.errors.journalUnreadable");
    if (code === "auto_sync_unavailable") return t("settings.sync.errors.autoSyncUnavailable");
    if (code === "auto_sync_failed") return t("settings.sync.errors.autoSyncFailed");
    if (code === "policy_changed") return t("settings.sync.errors.policyChanged");
    return t("settings.sync.errors.failed");
  };

  const noticeText = () => {
    if (notice() === "pending_activation") return t("settings.sync.notice.pendingActivation");
    if (notice() === "pending_cancelled") return t("settings.sync.notice.pendingCancelled");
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
    if (current.status === "first_use_existing") return "";
    if (current.status === "busy") return t("settings.sync.syncing");
    if (current.status === "paused")
      return t("settings.sync.syncPaused", { reason: current.reason });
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
      if (counts.added > 0) {
        lines.push(t("settings.sync.sectionAdded", { section: label, count: counts.added }));
      }
      if (counts.changed > 0) {
        lines.push(t("settings.sync.sectionChanged", { section: label, count: counts.changed }));
      }
      if (counts.removed > 0) {
        lines.push(t("settings.sync.sectionRemoved", { section: label, count: counts.removed }));
      }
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
      lines.push(...keyChangeLines(credentialChanges));
      if (credentialChanges.destinations.length > 0) {
        lines.push(
          t("settings.sync.credentialReviewDestinations", {
            destinations: credentialChanges.destinations.join(t("settings.sync.listSeparator")),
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

  const isChoiceReview = (): boolean =>
    isConflictReview() || result()?.status === "first_use_existing";

  const previewFor = (fileId: string) => {
    const current = result();
    if (
      current === null ||
      (current.status !== "review_required" && current.status !== "first_use_existing")
    ) {
      return null;
    }
    return current.previews[fileId] ?? null;
  };

  const selectedSide = (): string => {
    const heads = reviewedHeads();
    if (!isChoiceReview()) return "";
    const current = chosenSide();
    if (current === "local" || heads.some((head) => head.fileId === current)) return current;
    return heads[0]?.fileId ?? "";
  };

  const confirmChoice = () => {
    const side = selectedSide();
    if (side === "local") {
      if (isConflictReview()) void chooseLocalConflict();
      else void publishLocal();
      return;
    }
    if (side !== "") void chooseReviewed(side);
  };

  const remoteNeedsReconnect = () => {
    const current = remote();
    return (
      current?.status === "invalid" &&
      (current.reason === "reconnect_required" || current.reason === "invalid_grant")
    );
  };
  const statusBadge = () => resolveStatusBadge(stage(), busy(), ledger(), result(), remote());
  const setupSubmitLabel = () => (busy() ? t("settings.sync.creating") : t("settings.sync.create"));

  return (
    <>
      <Card testID="settings-sync-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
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

        <SyncProviderBanner
          loading={loading()}
          account={account()}
          email={accountEmail()}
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
            body={
              isResettableSyncLedgerError(ledgerError())
                ? t("settings.sync.ledgerError")
                : t("settings.sync.ledgerUnavailable")
            }
            action={
              isResettableSyncLedgerError(ledgerError()) ? (
                <Button
                  testID="settings-sync-reset-ledger"
                  variant="outline"
                  size="sm"
                  label={t("settings.sync.resetLedger")}
                  disabled={busy()}
                  onPress={() => resetLedgerOpen.set(true)}
                />
              ) : (
                <Button
                  testID="settings-sync-retry-ledger"
                  variant="outline"
                  size="sm"
                  label={t("settings.sync.retry")}
                  disabled={busy()}
                  onPress={() => void retryLedgerLoad()}
                />
              )
            }
          />
        </If>

        <If when={stage() === "invalid"}>
          <If
            when={remoteNeedsReconnect()}
            else={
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
            }
          >
            <SyncCallout
              tone="warning"
              icon="alert-circle"
              role="alert"
              bodyTestID="settings-sync-reconnect-required"
              body={t("settings.sync.errors.reconnectRequired")}
              action={
                <Button
                  testID="settings-sync-reconnect"
                  variant="primary"
                  size="sm"
                  label={busy() ? t("settings.sync.connecting") : t("settings.sync.reconnect")}
                  disabled={busy() || !configured}
                  onPress={() => void connectAccount()}
                />
              }
            />
          </If>
        </If>

        <If when={stage() === "disconnected"}>
          <SyncFooterBar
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

        <If when={stage() === "create"}>
          <View class="gap-4">
            <SettingsOptionGroup
              toggleTestID="settings-sync-options-toggle"
              summaryTestID="settings-sync-options-summary"
              summary={
                includeCredentials()
                  ? t("settings.optionGroup.singleOn")
                  : t("settings.optionGroup.singleOff")
              }
            >
              <Switch
                testID="settings-sync-include-credentials"
                label={t("settings.sync.includeCredentials")}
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
                class={SETTINGS_OPTION_ROW_CLASS}
              />
              <Text
                testID="settings-sync-include-credentials-hint"
                class="px-3.5 pb-3 text-xs text-muted-foreground"
              >
                {t("settings.sync.includeCredentialsHint")}
              </Text>
            </SettingsOptionGroup>

            <SyncStatusMessages
              notice={noticeText()}
              error={errorText()}
              onDismissNotice={() => notice.set("")}
              onDismissError={() => error.set("")}
            />

            <SyncFooterBar
              actions={
                <Button
                  testID="settings-sync-submit-setup"
                  variant="primary"
                  disabled={busy()}
                  accessibilityLabel={setupSubmitLabel()}
                  onPress={() => void createDataset()}
                >
                  <Icon
                    name="mdi:shield-check-outline"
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

            <If when={credentialReview() !== null}>
              <View class="gap-3 rounded-xl border border-warning/40 bg-surface-subtle p-4">
                <View class="flex-row items-start gap-2.5">
                  <Icon name="mdi:key-outline" tone="warning" class="mt-0.5 size-4 shrink-0" />
                  <View class="min-w-0 flex-1 gap-1">
                    <Text
                      testID="settings-sync-credential-review"
                      class="text-sm font-medium text-card-foreground"
                    >
                      {keyChangeSummary(credentialReview()?.credentialChanges)}
                    </Text>
                    <If when={(credentialReview()?.credentialChanges.destinations.length ?? 0) > 0}>
                      <Text
                        testID="settings-sync-credential-destinations"
                        class="text-xs text-muted-foreground"
                      >
                        {t("settings.sync.credentialReviewDestinations", {
                          destinations:
                            credentialReview()?.credentialChanges.destinations.join(
                              t("settings.sync.listSeparator"),
                            ) ?? "",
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

            <If when={isChoiceReview() && reviewedHeads().length > 0}>
              <View class="gap-3.5">
                <View class="gap-1">
                  <Text class="text-sm font-semibold text-card-foreground">
                    {t("settings.sync.choiceTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground">{t("settings.sync.choiceNote")}</Text>
                </View>
                <View class="flex-row flex-wrap gap-3">
                  {reviewedHeads().map((head: SyncHeadSummary) => {
                    const selected = selectedSide() === head.fileId;
                    const preview = previewFor(head.fileId);
                    const chips = preview === null ? [] : choiceCountChips(preview.counts);
                    const keyWarning =
                      preview === null
                        ? ""
                        : cloudKeyWarning(
                            preview.credentialChanges.removals,
                            preview.credentialChanges.destinations,
                          );
                    return (
                      <View
                        testID={`settings-sync-choice-${head.fileId}`}
                        role="button"
                        focusable
                        accessibilityLabel={t("settings.sync.choiceKeepCloud")}
                        accessibilityState={{ selected }}
                        onPress={() => chosenSide.set(head.fileId)}
                        class={`min-w-72 flex-1 gap-3 rounded-xl border-2 p-4 ${selected ? "border-foreground bg-card" : "border-transparent bg-surface-subtle"}`}
                      >
                        <View class="flex-row items-start gap-2.5">
                          <View
                            class={`mt-0.5 size-4 shrink-0 items-center justify-center rounded-full border-2 ${selected ? "border-foreground" : "border-muted-foreground/40"}`}
                          >
                            <If when={selected}>
                              <View class="size-2 rounded-full bg-foreground" />
                            </If>
                          </View>
                          <View class="min-w-0 flex-1 gap-1">
                            <View class="flex-row flex-wrap items-center gap-2">
                              <Text class="text-sm font-semibold text-card-foreground">
                                {t("settings.sync.choiceKeepCloud")}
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
                          </View>
                        </View>
                        <If when={chips.length > 0}>
                          <View class="flex-row flex-wrap gap-1.5">
                            {chips.map((chip: string) => (
                              <Badge label={chip} />
                            ))}
                          </View>
                        </If>
                        <If when={preview !== null && preview.flags.length > 0}>
                          <Text class="text-xs text-muted-foreground">
                            {t("settings.sync.flagNotice")}
                          </Text>
                        </If>
                        <Text class="text-xs text-muted-foreground">
                          {t("settings.sync.choiceCloudApply")}
                        </Text>
                        <If when={keyWarning.length > 0}>
                          <View class="mt-auto flex-row items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2.5">
                            <Icon
                              name="alert-circle"
                              tone="destructive"
                              class="mt-0.5 size-4 shrink-0"
                            />
                            <Text class="min-w-0 flex-1 text-sm text-destructive-ink">
                              {keyWarning}
                            </Text>
                          </View>
                        </If>
                      </View>
                    );
                  })}
                  <View
                    testID="settings-sync-choice-local"
                    role="button"
                    focusable
                    accessibilityLabel={t("settings.sync.choiceKeepLocal")}
                    accessibilityState={{ selected: selectedSide() === "local" }}
                    onPress={() => chosenSide.set("local")}
                    class={`min-w-72 flex-1 gap-3 rounded-xl border-2 p-4 ${selectedSide() === "local" ? "border-foreground bg-card" : "border-transparent bg-surface-subtle"}`}
                  >
                    <View class="flex-row items-start gap-2.5">
                      <View
                        class={`mt-0.5 size-4 shrink-0 items-center justify-center rounded-full border-2 ${selectedSide() === "local" ? "border-foreground" : "border-muted-foreground/40"}`}
                      >
                        <If when={selectedSide() === "local"}>
                          <View class="size-2 rounded-full bg-foreground" />
                        </If>
                      </View>
                      <View class="min-w-0 flex-1 gap-1">
                        <View class="flex-row flex-wrap items-center gap-2">
                          <Text class="text-sm font-semibold text-card-foreground">
                            {t("settings.sync.choiceKeepLocal")}
                          </Text>
                          <Badge pill label={t("settings.sync.choiceOverwriteCloud")} />
                        </View>
                      </View>
                    </View>
                    <View class="flex-row flex-wrap gap-1.5">
                      <Badge tone="success" label={t("settings.sync.choiceKeepAll")} />
                      <If
                        when={
                          (previewFor(reviewedHeads()[0]?.fileId ?? "")?.credentialChanges
                            .removals ?? 0) > 0
                        }
                      >
                        <Badge
                          tone="success"
                          label={t("settings.sync.choiceLocalKeys", {
                            count:
                              previewFor(reviewedHeads()[0]?.fileId ?? "")?.credentialChanges
                                .removals ?? 0,
                          })}
                        />
                      </If>
                    </View>
                    <Text class="text-xs text-muted-foreground">
                      {(previewFor(reviewedHeads()[0]?.fileId ?? "")?.credentialChanges.destinations
                        .length ?? 0) > 0
                        ? t("settings.sync.choiceLocalBodyKeys", {
                            names:
                              previewFor(
                                reviewedHeads()[0]?.fileId ?? "",
                              )?.credentialChanges.destinations.join(
                                t("settings.sync.listSeparator"),
                              ) ?? "",
                          })
                        : t("settings.sync.choiceLocalBody")}
                    </Text>
                    <View class="mt-auto flex-row items-start gap-2 rounded-lg bg-warning/15 px-3 py-2.5">
                      <Icon
                        name="mdi:cloud-sync-outline"
                        tone="warning"
                        class="mt-0.5 size-4 shrink-0"
                      />
                      <Text class="min-w-0 flex-1 text-sm text-warning-ink">
                        {reviewedHeads().length > 1
                          ? t("settings.sync.choiceLocalReplaceMany")
                          : t("settings.sync.choiceLocalReplace")}
                      </Text>
                    </View>
                  </View>
                </View>
                <View class="rounded-xl bg-surface-subtle p-1">
                  <Switch
                    testID="settings-sync-accept-review"
                    label={t("settings.sync.choiceConsent")}
                    checked={acceptReview()}
                    onChange={(checked: boolean) => acceptReview.set(checked)}
                    class="rounded-lg px-3 py-2"
                  />
                </View>
                <View class="flex-row flex-wrap items-center gap-3 border-t border-border pt-3">
                  <If when={ledger()?.acceptedDigest === null}>
                    <Text class="mr-auto text-xs text-muted-foreground">
                      {t("settings.sync.choiceAfter")}
                    </Text>
                  </If>
                  <Button
                    testID="settings-sync-cancel-review"
                    variant="ghost"
                    size="sm"
                    label={t("settings.sync.choiceDefer")}
                    disabled={busy()}
                    onPress={() => {
                      chosenSide.set("");
                      result.set(null);
                      acceptReview.set(false);
                      notice.set("");
                      error.set("");
                    }}
                  />
                  <Button
                    testID="settings-sync-confirm-choice"
                    variant="primary"
                    size="sm"
                    disabled={busy() || !acceptReview() || selectedSide() === ""}
                    accessibilityLabel={
                      selectedSide() === "local"
                        ? t("settings.sync.publishLocalFirst")
                        : t("settings.sync.useVersion")
                    }
                    onPress={confirmChoice}
                  >
                    <Icon
                      name={
                        selectedSide() === "local"
                          ? "mdi:file-upload-outline"
                          : "mdi:download-outline"
                      }
                      tone="primary-foreground"
                      class="size-4 shrink-0"
                    />
                    <Text class="text-sm font-medium text-primary-foreground">
                      {selectedSide() === "local"
                        ? t("settings.sync.publishLocalFirst")
                        : t("settings.sync.useVersion")}
                    </Text>
                  </Button>
                </View>
              </View>
            </If>

            <If when={!isChoiceReview() && reviewedHeads().length > 0}>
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
                              : t("settings.sync.cloudCopy")}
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

            <If when={resultText().length > 0 && result() !== dismissedResult()}>
              <View class="flex-row items-center gap-2 rounded-xl border border-border bg-surface-subtle py-1.5 pr-1.5 pl-3.5">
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
                <If when={result()?.status !== "busy"}>
                  <Button
                    testID="settings-sync-result-dismiss"
                    variant="ghost"
                    size="icon-xs"
                    tooltip={t("common.dismiss")}
                    accessibilityLabel={t("common.dismiss")}
                    onPress={() => dismissedResult.set(result())}
                  >
                    <Icon name="mdi:close" tone="muted-foreground" class="size-3.5" />
                  </Button>
                </If>
              </View>
            </If>

            <SyncStatusMessages
              notice={noticeText()}
              error={errorText()}
              onDismissNotice={() => notice.set("")}
              onDismissError={() => error.set("")}
            />

            <SyncFooterBar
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

        <If when={stage() !== "create" && stage() !== "ready"}>
          <SyncStatusMessages
            notice={noticeText()}
            error={errorText()}
            onDismissNotice={() => notice.set("")}
            onDismissError={() => error.set("")}
          />
        </If>
      </Card>

      <ConfirmDialog
        testID="settings-sync-reset-ledger-dialog"
        cancelTestID="settings-sync-cancel-reset-ledger"
        confirmTestID="settings-sync-confirm-reset-ledger"
        open={resetLedgerOpen()}
        title={t("settings.sync.resetLedgerTitle")}
        description={t("settings.sync.resetLedgerNote")}
        cancelLabel={t("settings.sync.cancel")}
        confirmLabel={t("settings.sync.confirmResetLedger")}
        confirmVariant="destructive"
        busy={busy()}
        onConfirm={() => void resetUnreadableLedger()}
        onOpenChange={(open) => {
          if (!open && !busy()) resetLedgerOpen.set(false);
        }}
      />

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
