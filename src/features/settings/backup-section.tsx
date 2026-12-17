import { effect, signal, Storage, Text, View, type InputRef } from "nsh";
import { t } from "nsh/i18n";
import type { HistoryMergePreview, HistoryMergeResult, HistorySnapshot } from "langnext-native";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { Checkbox } from "../../components/ui/checkbox";
import { CredentialInput } from "../../components/ui/credential-input";
import { AppDialog } from "../../components/ui/dialog";
import { Icon } from "../../components/ui/icon";
import { Switch } from "../../components/ui/switch";
import { getIntegrationRegistry } from "../../framework/integrations";
import { collectCredentials, type PortableCredential } from "../configuration/credentials";
import {
  ConfigurationFileError,
  exportConfiguration,
  inspectPickedConfigurationFile,
  pickConfigurationFile,
  type PickedConfigurationFile,
} from "../configuration/files";
import type { ConfigurationPayload } from "../configuration/payload";
import { previewReplacement, type ReplacementPreview } from "../configuration/replacement";
import {
  previewUndoConfigurationReplacement,
  stageConfigurationReplacement,
  stageUndoConfigurationReplacement,
  type UndoConfigurationPreview,
} from "../configuration/replacement-application";
import {
  cancelPreparedConfigurationJournal,
  readConfigurationJournalPayload,
} from "../configuration/recovery";
import { readConfiguration, type ConfigurationV1 } from "../configuration/snapshot";
import { mergeQuickHistory, previewHistoryMerge } from "../quick-translate/history-transfer";
import {
  backupIncludesCredentials,
  backupIncludesHistory,
  selectBackupIncludeCredentials,
  selectBackupIncludeHistory,
} from "./backup-preferences";
import { SyncSection } from "./sync-section";

const reader = { getItem: (key: string) => Storage.getItem(key) };
const registry = () => getIntegrationRegistry();

interface PendingImport {
  payload: ConfigurationPayload;
  baseline: ConfigurationV1;
  preview: ReplacementPreview;
  localCredentials: readonly PortableCredential[];
  incomingCredentials?: readonly PortableCredential[];
  history: { actions: HistorySnapshot[]; preview: HistoryMergePreview } | null;
  historyMissing: boolean;
}

type BackupDialog = "export" | "import" | null;

function errorCode(error: unknown): string {
  if (error instanceof ConfigurationFileError) return error.code;
  if (error instanceof Error && error.message.length > 0 && /^[a-z_]+$/.test(error.message)) {
    return error.message;
  }
  return "failed";
}

function totalChanges(preview: ReplacementPreview): number {
  let total = 0;
  for (const section of Object.values(preview.counts)) {
    total += section.added + section.changed + section.removed;
  }
  return total;
}

/** Backup data and cloud sync, grouped under one settings destination. */
export function BackupSection(props: { compact: boolean }) {
  const dialog = signal<BackupDialog>(null);
  const password = signal("");
  const busy = signal(false);
  const error = signal("");
  const notice = signal("");
  const actionError = signal("");
  const pending = signal<PendingImport | null>(null);
  const pickedFile = signal<PickedConfigurationFile | null>(null);
  const includeCredentials = () => backupIncludesCredentials();
  const includeHistory = () => backupIncludesHistory();
  const credentialConsent = signal(false);
  const acceptConflicts = signal(false);
  const acceptDisplacement = signal(false);
  const pendingJournal = signal<{ transactionId: string; origin: "file" | "undo" } | null>(null);
  const undoPreview = signal<UndoConfigurationPreview | null>(null);
  const undoAvailable = signal(false);
  const lastHistoryResult = signal<HistoryMergeResult | null>(null);
  let passwordInput: InputRef | undefined;
  let alive = true;

  const refreshRecoveryState = async () => {
    let loaded = null;
    try {
      loaded = await readConfigurationJournalPayload();
    } catch {
      loaded = null;
    }
    if (!alive) return;
    if (loaded !== null && loaded.record.state === "prepared" && loaded.payload.origin !== "sync") {
      pendingJournal.set({
        transactionId: loaded.record.transactionId,
        origin: loaded.payload.origin,
      });
      undoAvailable.set(false);
      return;
    }
    pendingJournal.set(null);
    try {
      const result = await previewUndoConfigurationReplacement(reader, registry());
      if (alive) undoAvailable.set(result.status === "available");
    } catch {
      if (alive) undoAvailable.set(false);
    }
  };

  effect(() => {
    alive = true;
    void refreshRecoveryState();
    return () => {
      alive = false;
    };
  });

  const resetDialog = () => {
    dialog.set(null);
    password.set("");
    pending.set(null);
    pickedFile.set(null);
    credentialConsent.set(false);
    acceptConflicts.set(false);
    acceptDisplacement.set(false);
    error.set("");
  };

  const fail = (caught: unknown) => error.set(errorCode(caught));

  const openExport = () => {
    resetDialog();
    notice.set("");
    actionError.set("");
    dialog.set("export");
  };

  const openImport = () => {
    resetDialog();
    notice.set("");
    actionError.set("");
    dialog.set("import");
  };

  const doExport = async () => {
    if (busy()) return;
    if (password().length === 0) {
      error.set("password_required");
      passwordInput?.focus();
      return;
    }
    busy.set(true);
    error.set("");
    try {
      await exportConfiguration({
        reader,
        registry: registry(),
        includeCredentials: includeCredentials(),
        includeHistory: includeHistory(),
        password: password(),
        suggestedName: "langnext-backup",
      });
      resetDialog();
      notice.set("exported");
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const prepareImport = async (sourceOverride?: PickedConfigurationFile) => {
    if (busy()) return;
    const source = sourceOverride ?? pickedFile();
    if (source === null) return;
    if (source.encrypted && password().length === 0) {
      error.set("password_required");
      passwordInput?.focus();
      return;
    }
    busy.set(true);
    error.set("");
    try {
      const inspected = await inspectPickedConfigurationFile({
        source,
        registry: registry(),
        password: source.encrypted ? password() : undefined,
      });
      const current = await readConfiguration(reader, registry());
      if (!current.ok) {
        error.set(current.issue.code);
        return;
      }
      const localCredentials = await collectCredentials(current.value, {
        include: true,
        registry: registry(),
      });
      if (!localCredentials.ok) {
        error.set(localCredentials.issue.code);
        return;
      }
      const withCredentials = includeCredentials();
      const withHistory = includeHistory();
      const incomingCredentials = withCredentials ? inspected.payload.credentials : undefined;
      const preview = previewReplacement({
        current: current.value,
        next: inspected.payload.configuration,
        ...(incomingCredentials === undefined ? {} : { credentials: incomingCredentials }),
        localCredentials: localCredentials.value,
        registry: registry(),
      });
      const incomingHistory = withHistory ? inspected.payload.history : undefined;
      let history: { actions: HistorySnapshot[]; preview: HistoryMergePreview } | null = null;
      if (incomingHistory !== undefined && incomingHistory.length > 0) {
        history = {
          actions: incomingHistory,
          preview: await previewHistoryMerge(incomingHistory),
        };
      }
      credentialConsent.set(false);
      acceptConflicts.set(false);
      acceptDisplacement.set(false);
      pending.set({
        payload: inspected.payload,
        baseline: current.value,
        preview,
        localCredentials: localCredentials.value,
        ...(incomingCredentials === undefined ? {} : { incomingCredentials }),
        history,
        historyMissing: withHistory && history === null,
      });
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const chooseFile = async () => {
    if (busy()) return;
    error.set("");
    actionError.set("");
    password.set("");
    busy.set(true);
    let source: PickedConfigurationFile | null = null;
    try {
      source = await pickConfigurationFile();
    } catch (caught) {
      const code = errorCode(caught);
      if (code !== "cancelled") error.set(code);
    } finally {
      busy.set(false);
    }
    if (source === null) return;
    pickedFile.set(source);
    pending.set(null);
    credentialConsent.set(false);
    acceptConflicts.set(false);
    acceptDisplacement.set(false);
    notice.set("");
    if (source.encrypted) {
      setTimeout(() => passwordInput?.focus(), 0);
    } else {
      await prepareImport(source);
    }
  };

  const hasCredentialChanges = (current: PendingImport | null = pending()) => {
    if (current === null) return false;
    const changes = current.preview.credentialChanges;
    return changes.additions + changes.replacements + changes.removals + changes.missing > 0;
  };

  const historyPreview = () => pending()?.history?.preview ?? null;

  const needsCredentialConsent = () => hasCredentialChanges() && !credentialConsent();
  const needsHistoryConsent = () => {
    const preview = historyPreview();
    if (preview === null) return false;
    if (preview.conflictIds.length > 0 && !acceptConflicts()) return true;
    if (preview.displaced.length > 0 && !acceptDisplacement()) return true;
    return false;
  };
  const canConfirmImport = () =>
    pending() !== null && !busy() && !needsCredentialConsent() && !needsHistoryConsent();

  const confirmImport = async () => {
    const current = pending();
    if (current === null || busy()) return;
    if (needsCredentialConsent() || needsHistoryConsent()) return;
    busy.set(true);
    error.set("");
    actionError.set("");
    notice.set("");
    lastHistoryResult.set(null);
    let configStaged = false;
    try {
      const staged = await stageConfigurationReplacement({
        previous: current.baseline,
        next: current.payload.configuration,
        reader,
        registry: registry(),
        ...(current.incomingCredentials === undefined
          ? {}
          : { credentials: current.incomingCredentials }),
        localCredentials: current.localCredentials,
        approvalDigest: current.preview.digest,
      });
      if (staged.status === "staged") {
        configStaged = true;
        pendingJournal.set({ transactionId: staged.transactionId, origin: "file" });
        undoAvailable.set(false);
        undoPreview.set(null);
      }
      let mergedHistory: HistoryMergeResult | null = null;
      if (current.history !== null) {
        try {
          mergedHistory = await mergeQuickHistory(current.history.actions, {
            digest: current.history.preview.digest,
            acceptConflicts: acceptConflicts(),
            acceptDisplacement: acceptDisplacement(),
          });
        } catch {
          resetDialog();
          actionError.set("history_failed_after_config");
          return;
        }
      }
      lastHistoryResult.set(mergedHistory);
      resetDialog();
      if (!configStaged && mergedHistory === null) notice.set("unchanged");
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const cancelPending = async () => {
    const current = pendingJournal();
    if (current === null || busy()) return;
    busy.set(true);
    notice.set("");
    actionError.set("");
    try {
      const cancelled = await cancelPreparedConfigurationJournal(current.transactionId);
      pendingJournal.set(null);
      notice.set(cancelled ? "cancelled_pending" : "pending_unavailable");
      await refreshRecoveryState();
    } catch (caught) {
      actionError.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const undo = async () => {
    if (busy()) return;
    busy.set(true);
    notice.set("");
    actionError.set("");
    undoPreview.set(null);
    try {
      const result = await previewUndoConfigurationReplacement(reader, registry());
      if (result.status === "available") {
        undoPreview.set(result.preview);
      } else if (result.status === "stale") {
        actionError.set("stale_preview");
      } else if (result.status === "blocked") {
        if (result.code === "no_committed_transaction") notice.set("undo_unavailable");
        else actionError.set(result.code);
      } else {
        notice.set("undo_unavailable");
      }
    } catch (caught) {
      actionError.set(errorCode(caught));
    } finally {
      busy.set(false);
    }
  };

  const confirmUndo = async () => {
    const current = undoPreview();
    if (current === null || busy()) return;
    busy.set(true);
    actionError.set("");
    try {
      const staged = await stageUndoConfigurationReplacement({
        reader,
        registry: registry(),
        approvalDigest: current.digest,
      });
      undoPreview.set(null);
      undoAvailable.set(false);
      notice.set("undone");
      pendingJournal.set({ transactionId: staged.transactionId, origin: "undo" });
    } catch (caught) {
      actionError.set(errorCode(caught));
      undoPreview.set(null);
    } finally {
      busy.set(false);
    }
  };

  const noticeText = () => {
    switch (notice()) {
      case "exported":
        return t("settings.backup.notice.exported");
      case "unchanged":
        return t("settings.backup.notice.unchanged");
      case "cancelled_pending":
        return t("settings.backup.notice.cancelledPending");
      case "pending_unavailable":
        return t("settings.backup.notice.pendingUnavailable");
      case "undone":
        return t("settings.backup.notice.undone");
      case "undo_unavailable":
        return t("settings.backup.notice.undoUnavailable");
      default:
        return "";
    }
  };

  const errorText = (code: string) => {
    if (code === "") return "";
    if (code === "password_required") return t("settings.backup.error.passwordRequired");
    if (code === "authentication_failed" || code === "invalid_password") {
      return t("settings.backup.error.passwordIncorrect");
    }
    if (code === "malformed") return t("settings.backup.error.malformed");
    if (code === "stale_preview") return t("settings.backup.error.stalePreview");
    if (code === "conflict_consent_required") return t("settings.backup.error.conflictConsent");
    if (code === "displacement_consent_required")
      return t("settings.backup.error.displacementConsent");
    if (code === "history_failed_after_config") return t("settings.backup.notice.historyFailed");
    return t("settings.backup.error.failed");
  };

  const historyResultText = () => {
    const result = lastHistoryResult();
    if (result === null) return "";
    return t("settings.backup.historyMerged", {
      added: result.addedCount,
      identical: result.identicalCount,
      conflicts: result.conflictCount,
      displaced: result.displacedCount,
    });
  };

  const previewTotal = () => {
    const current = pending();
    return current === null ? 0 : totalChanges(current.preview);
  };

  const dialogOpen = () => dialog();
  const pendingImport = () => pending();
  const selectedFile = () => pickedFile();
  const history = () => historyPreview();

  return (
    <>
      <View class={props.compact ? "gap-4" : "gap-5"}>
        <Card testID="settings-backup-data-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
          <SectionHeading title={t("settings.backup.dataTitle")} />

          <View class="overflow-hidden rounded-xl border border-border bg-surface-subtle">
            <Checkbox
              testID="settings-backup-include-credentials"
              size="md"
              label={t("settings.backup.includeCredentials")}
              labelClass="font-medium text-card-foreground"
              checked={includeCredentials()}
              onChange={(checked) => void selectBackupIncludeCredentials(checked)}
              class="w-full min-h-12 flex-row-reverse items-center justify-between gap-3 rounded-none px-4 py-2.5 hover:bg-accent active:bg-border"
            />
            <View class="h-px bg-border" />
            <Checkbox
              testID="settings-backup-include-history"
              size="md"
              label={t("settings.backup.includeHistory")}
              labelClass="font-medium text-card-foreground"
              checked={includeHistory()}
              onChange={(checked) => void selectBackupIncludeHistory(checked)}
              class="w-full min-h-12 flex-row-reverse items-center justify-between gap-3 rounded-none px-4 py-2.5 hover:bg-accent active:bg-border"
            />
          </View>

          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="settings-backup-export"
              variant="primary"
              label={t("settings.backup.exportConfiguration")}
              disabled={busy()}
              onPress={openExport}
            />
            <Button
              testID="settings-backup-import"
              variant="outline"
              label={t("settings.backup.importConfiguration")}
              disabled={busy()}
              onPress={openImport}
            />
          </View>

          <If when={noticeText().length > 0}>
            <Text testID="settings-backup-notice" class="text-sm text-muted-foreground">
              {noticeText()}
            </Text>
          </If>
          <If when={errorText(actionError()).length > 0}>
            <Text testID="settings-backup-error" role="alert" class="text-sm text-destructive">
              {errorText(actionError())}
            </Text>
          </If>

          <If when={pendingJournal() !== null || lastHistoryResult() !== null}>
            <View
              testID="settings-backup-result"
              class="flex-row items-start gap-2.5 rounded-xl border border-border bg-surface-subtle p-3"
            >
              <Icon name="info" tone="muted-foreground" class="mt-0.5 size-4 shrink-0" />
              <View class="min-w-0 flex-1 gap-1">
                <If when={pendingJournal() !== null}>
                  <Text testID="settings-backup-pending" class="text-sm text-card-foreground">
                    {t("settings.backup.pendingLocal")}
                  </Text>
                </If>
                <If when={lastHistoryResult() !== null}>
                  <Text
                    testID="settings-backup-history-result"
                    class="text-xs text-muted-foreground"
                  >
                    {historyResultText()}
                  </Text>
                </If>
              </View>
              <If when={pendingJournal() !== null}>
                <Button
                  testID="settings-backup-cancel-pending"
                  variant="ghost"
                  size="sm"
                  label={t("settings.backup.cancelPending")}
                  disabled={busy()}
                  onPress={() => void cancelPending()}
                />
              </If>
            </View>
          </If>

          <If when={undoAvailable() && pendingJournal() === null}>
            <View
              testID="settings-backup-undo-row"
              class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-surface-subtle px-4 py-3"
            >
              <Text class="min-w-0 flex-1 text-sm text-card-foreground">
                {t("settings.backup.undoAvailable")}
              </Text>
              <Button
                testID="settings-backup-undo"
                variant="outline"
                size="sm"
                label={t("settings.backup.undo")}
                disabled={busy()}
                onPress={() => void undo()}
              />
            </View>
          </If>
          <If when={undoPreview() !== null}>
            <View class="gap-2">
              <Text testID="settings-backup-undo-preview" class="text-sm text-foreground">
                {t("settings.backup.undoPreview", { count: undoPreview()!.changes })}
              </Text>
              <View class="flex-row flex-wrap gap-2">
                <Button
                  testID="settings-backup-undo-confirm"
                  variant="primary"
                  label={t("settings.backup.confirmUndo")}
                  disabled={busy()}
                  onPress={() => void confirmUndo()}
                />
                <Button
                  testID="settings-backup-undo-cancel"
                  variant="ghost"
                  label={t("settings.backup.cancel")}
                  disabled={busy()}
                  onPress={() => undoPreview.set(null)}
                />
              </View>
            </View>
          </If>
        </Card>

        <SyncSection compact={props.compact} />
      </View>

      <AppDialog
        testID="settings-backup-export-dialog"
        open={dialogOpen() === "export"}
        title={t("settings.backup.exportDialogTitle")}
        size="md"
        closeOnEscape={!busy()}
        closeOnBackdropPress={!busy()}
        onOpenChange={(open) => {
          if (!open) resetDialog();
        }}
        footer={
          <View class="flex-row gap-2">
            <Button
              variant="ghost"
              label={t("settings.backup.cancel")}
              disabled={busy()}
              onPress={resetDialog}
            />
            <Button
              testID="settings-backup-export-confirm"
              variant="primary"
              label={t("settings.backup.export")}
              disabled={busy()}
              onPress={() => void doExport()}
            />
          </View>
        }
      >
        <View class="gap-4">
          <View class="gap-2.5 rounded-xl border border-border bg-surface-subtle p-4">
            <Text class="text-xs font-medium text-muted-foreground">
              {t("settings.backup.exportSummaryTitle")}
            </Text>
            <View class="gap-2">
              <View class="flex-row items-center gap-2">
                <Icon name="check-circle" tone="success" class="size-4" />
                <Text class="text-sm text-card-foreground">
                  {t("settings.backup.summaryConfig")}
                </Text>
              </View>
              <If when={includeCredentials()}>
                <View class="flex-row items-center gap-2">
                  <Icon name="check-circle" tone="success" class="size-4" />
                  <Text class="text-sm text-card-foreground">
                    {t("settings.backup.summaryCredentials")}
                  </Text>
                </View>
              </If>
              <If when={includeHistory()}>
                <View class="flex-row items-center gap-2">
                  <Icon name="check-circle" tone="success" class="size-4" />
                  <Text class="text-sm text-card-foreground">
                    {t("settings.backup.summaryHistory")}
                  </Text>
                </View>
              </If>
            </View>
          </View>

          <If when={includeCredentials()}>
            <View
              testID="settings-backup-export-credentials-warning"
              class="flex-row items-start gap-2.5 rounded-xl border border-warning/40 bg-warning/15 p-3"
            >
              <Icon name="mdi:key-outline" tone="warning" class="mt-0.5 size-4 shrink-0" />
              <Text class="min-w-0 flex-1 text-xs text-foreground">
                {t("settings.backup.exportCredentialsWarning")}
              </Text>
            </View>
          </If>

          <View class="gap-1.5">
            <Text class="text-sm font-medium text-foreground">
              {t("settings.backup.exportPassword")}
            </Text>
            <CredentialInput
              testID="settings-backup-export-password"
              ref={(node) => {
                passwordInput = node;
              }}
              value={password()}
              placeholder={t("settings.backup.passwordPlaceholder")}
              accessibilityLabel={t("settings.backup.exportPassword")}
              onChange={(value) => {
                password.set(value);
                if (error().length > 0) error.set("");
              }}
              onSubmit={() => void doExport()}
            />
            <Text class="text-xs text-muted-foreground">
              {t("settings.backup.exportPasswordHint")}
            </Text>
          </View>

          <If when={error().length > 0}>
            <Text
              testID="settings-backup-export-error"
              role="alert"
              class="text-xs text-destructive"
            >
              {errorText(error())}
            </Text>
          </If>
        </View>
      </AppDialog>

      <AppDialog
        testID="settings-backup-import-dialog"
        open={dialogOpen() === "import"}
        title={t("settings.backup.importDialogTitle")}
        size="md"
        closeOnEscape={!busy()}
        closeOnBackdropPress={!busy()}
        onOpenChange={(open) => {
          if (!open) resetDialog();
        }}
        footer={
          <View class="flex-row gap-2">
            <Button
              variant="ghost"
              label={t("settings.backup.cancel")}
              disabled={busy()}
              onPress={resetDialog}
            />
            <Button
              testID="settings-backup-import-confirm"
              variant="primary"
              label={t("settings.backup.confirm")}
              disabled={!canConfirmImport()}
              onPress={() => void confirmImport()}
            />
          </View>
        }
      >
        <View class="gap-4">
          <If when={selectedFile() === null}>
            <View class="items-center gap-2.5 rounded-xl border border-input bg-surface-subtle p-5">
              <View class="size-10 items-center justify-center rounded-xl bg-secondary">
                <Icon name="mdi:file-upload-outline" tone="muted-foreground" class="size-5" />
              </View>
              <Text class="text-sm font-medium text-foreground">
                {t("settings.backup.chooseFile")}
              </Text>
              <Text class="text-xs text-muted-foreground">{t("settings.backup.fileHint")}</Text>
              <Button
                testID="settings-backup-import-choose"
                variant="outline"
                label={t("settings.backup.chooseFile")}
                disabled={busy()}
                onPress={() => void chooseFile()}
              />
            </View>
          </If>

          <If when={selectedFile() !== null}>
            <View
              testID="settings-backup-import-file"
              class="flex-row items-center gap-3 rounded-xl border border-border bg-card p-3"
            >
              <View class="size-8 shrink-0 items-center justify-center rounded-lg bg-secondary">
                <Icon name="mdi:file-document-outline" tone="muted-foreground" class="size-4" />
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <Text class="truncate text-sm font-medium text-foreground">
                  {selectedFile()!.name}
                </Text>
                <Text class="text-xs text-muted-foreground">
                  {selectedFile()!.encrypted
                    ? t("settings.backup.encryptedBackup")
                    : t("settings.backup.plainBackup")}
                </Text>
              </View>
              <Button
                testID="settings-backup-import-change"
                variant="ghost"
                size="sm"
                label={t("settings.backup.changeFile")}
                disabled={busy()}
                onPress={() => void chooseFile()}
              />
            </View>
          </If>

          <If when={selectedFile() !== null && pendingImport() === null}>
            <View class="gap-4">
              <If when={selectedFile()!.encrypted}>
                <View class="gap-1.5">
                  <Text class="text-sm font-medium text-foreground">
                    {t("settings.backup.importPassword")}
                  </Text>
                  <CredentialInput
                    testID="settings-backup-import-password"
                    ref={(node) => {
                      passwordInput = node;
                    }}
                    value={password()}
                    placeholder={t("settings.backup.passwordPlaceholder")}
                    accessibilityLabel={t("settings.backup.importPassword")}
                    onChange={(value) => {
                      password.set(value);
                      if (error().length > 0) error.set("");
                    }}
                    onSubmit={() => void prepareImport()}
                  />
                  <Text class="text-xs text-muted-foreground">
                    {t("settings.backup.importPasswordHint")}
                  </Text>
                </View>
              </If>
              <View class="flex-row gap-2">
                <Button
                  testID="settings-backup-import-preview"
                  variant="outline"
                  label={t("settings.backup.previewFile")}
                  disabled={busy()}
                  onPress={() => void prepareImport()}
                />
              </View>
            </View>
          </If>

          <If when={pendingImport() !== null}>
            <View testID="settings-backup-import-preview" class="gap-4">
              <View class="gap-2.5 rounded-xl border border-border bg-surface-subtle p-4">
                <Text class="text-xs font-medium text-muted-foreground">
                  {t("settings.backup.importSummaryTitle")}
                </Text>
                <View class="gap-2">
                  <View class="flex-row items-center gap-2">
                    <Icon name="check-circle" tone="success" class="size-4" />
                    <Text class="text-sm text-card-foreground">
                      {t("settings.backup.summaryConfig")}
                    </Text>
                  </View>
                  <If
                    when={
                      includeCredentials() && pendingImport()!.payload.credentials !== undefined
                    }
                  >
                    <View class="flex-row items-center gap-2">
                      <Icon name="check-circle" tone="success" class="size-4" />
                      <Text class="text-sm text-card-foreground">
                        {t("settings.backup.summaryCredentials")}
                      </Text>
                    </View>
                  </If>
                  <If when={pendingImport()!.history !== null}>
                    <View class="flex-row items-center gap-2">
                      <Icon name="check-circle" tone="success" class="size-4" />
                      <Text class="text-sm text-card-foreground">
                        {t("settings.backup.summaryHistory")}
                      </Text>
                    </View>
                  </If>
                </View>
              </View>

              <Text testID="settings-backup-import-preview-counts" class="text-sm text-foreground">
                {t("settings.backup.previewChanges", { count: previewTotal() })}
              </Text>
              <If when={pendingImport()!.preview.pendingCredentials > 0}>
                <Text class="text-xs text-muted-foreground">
                  {t("settings.backup.pendingCredentials", {
                    count: pendingImport()!.preview.pendingCredentials,
                  })}
                </Text>
              </If>

              <If when={hasCredentialChanges()}>
                <View class="gap-2 rounded-xl border border-warning/40 bg-warning/15 p-3">
                  <View class="flex-row items-start gap-2">
                    <Icon name="mdi:key-outline" tone="warning" class="mt-0.5 size-4 shrink-0" />
                    <Text
                      testID="settings-backup-import-credential-counts"
                      class="min-w-0 flex-1 text-xs text-foreground"
                    >
                      {t("settings.backup.credentialChanges", {
                        additions: pendingImport()!.preview.credentialChanges.additions,
                        replacements: pendingImport()!.preview.credentialChanges.replacements,
                        removals: pendingImport()!.preview.credentialChanges.removals,
                        missing: pendingImport()!.preview.credentialChanges.missing,
                      })}
                    </Text>
                  </View>
                  <If when={pendingImport()!.preview.credentialChanges.destinations.length > 0}>
                    <Text
                      testID="settings-backup-import-credential-destinations"
                      class="text-xs text-muted-foreground"
                    >
                      {t("settings.backup.credentialDestinations", {
                        destinations:
                          pendingImport()!.preview.credentialChanges.destinations.join(", "),
                      })}
                    </Text>
                  </If>
                  <Switch
                    testID="settings-backup-import-credential-consent"
                    label={t("settings.backup.credentialConsent")}
                    checked={credentialConsent()}
                    onChange={(checked: boolean) => credentialConsent.set(checked)}
                  />
                </View>
              </If>

              <If when={pendingImport()!.history !== null}>
                <View class="gap-2 rounded-xl border border-border bg-surface-subtle p-3">
                  <Text
                    testID="settings-backup-import-history-counts"
                    class="text-sm text-card-foreground"
                  >
                    {t("settings.backup.historyPreviewCounts", {
                      added: history()!.addedIds.length,
                      identical: history()!.identicalIds.length,
                      conflicts: history()!.conflictIds.length,
                      displaced: history()!.displaced.length,
                    })}
                  </Text>
                  <If when={history()!.conflictIds.length > 0}>
                    <Text
                      testID="settings-backup-import-history-conflicts"
                      class="text-xs text-muted-foreground"
                    >
                      {t("settings.backup.conflictList", {
                        ids: history()!.conflictIds.join(", "),
                      })}
                    </Text>
                    <Switch
                      testID="settings-backup-import-history-accept-conflicts"
                      label={t("settings.backup.acceptConflicts")}
                      checked={acceptConflicts()}
                      onChange={(checked: boolean) => acceptConflicts.set(checked)}
                    />
                  </If>
                  <If when={history()!.displaced.length > 0}>
                    <Text
                      testID="settings-backup-import-history-displaced"
                      class="text-xs text-muted-foreground"
                    >
                      {t("settings.backup.displacedList", {
                        items: history()!
                          .displaced.map((item) => item.preview)
                          .join(", "),
                      })}
                    </Text>
                    <Switch
                      testID="settings-backup-import-history-accept-displacement"
                      label={t("settings.backup.acceptDisplacement")}
                      checked={acceptDisplacement()}
                      onChange={(checked: boolean) => acceptDisplacement.set(checked)}
                    />
                  </If>
                  <Text class="text-xs text-muted-foreground">
                    {t("settings.backup.historyMergeNote")}
                  </Text>
                </View>
              </If>

              <If when={pendingImport()!.historyMissing}>
                <Text
                  testID="settings-backup-import-history-missing"
                  class="text-xs text-muted-foreground"
                >
                  {t("settings.backup.historyMissing")}
                </Text>
              </If>

              <Text class="text-xs text-muted-foreground">{t("settings.backup.confirmNote")}</Text>
            </View>
          </If>

          <If when={error().length > 0}>
            <Text
              testID="settings-backup-import-error"
              role="alert"
              class="text-xs text-destructive"
            >
              {errorText(error())}
            </Text>
          </If>
        </View>
      </AppDialog>
    </>
  );
}
