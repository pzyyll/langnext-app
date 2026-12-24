import { signal, Storage, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { HistoryMergePreview, HistoryMergeResult, HistorySnapshot } from "langnext-native";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { AppDialog } from "../../components/ui/dialog";
import { Icon } from "../../components/ui/icon";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toast";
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
import { reloadPortableConfigurationStores } from "../configuration/reload";
import {
  previewReplacement,
  type CredentialChangeCounts,
  type ReplacementPreview,
} from "../configuration/replacement";
import { applyConfigurationReplacementNow } from "../configuration/replacement-application";
import type { ConfigurationIssue } from "../configuration/result";
import {
  readConfiguration,
  readConfigurationValue,
  type ConfigurationV1,
} from "../configuration/snapshot";
import { mergeQuickHistory, previewHistoryMerge } from "../quick-translate/history-transfer";
import { createLogger } from "../../services/log";
import {
  backupIncludesCredentials,
  backupIncludesHistory,
  selectBackupIncludeCredentials,
  selectBackupIncludeHistory,
} from "./backup-preferences";
import { SettingsOptionGroup, SETTINGS_OPTION_ROW_CLASS } from "./option-group";
import { SyncSection } from "./sync-section";

const log = createLogger("settings/backup");
const reader = { getItem: (key: string) => Storage.getItem(key) };
const registry = () => getIntegrationRegistry();

interface PendingImport {
  payload: ConfigurationPayload;
  baseline: ConfigurationV1;
  /** Set when the local configuration failed validation and the import is recovering from it. */
  baselineIssue?: ConfigurationIssue;
  preview: ReplacementPreview;
  localCredentials: readonly PortableCredential[];
  incomingCredentials?: readonly PortableCredential[];
  history: { actions: HistorySnapshot[]; preview: HistoryMergePreview } | null;
}

type BackupDialog = "export" | "import" | null;

function errorCode(error: unknown): string {
  if (error instanceof ConfigurationFileError) return error.code;
  if (error instanceof Error && error.message.length > 0 && /^[a-z_]+$/.test(error.message)) {
    return error.message;
  }
  return "failed";
}

function logBackupFailure(operation: string, caught: unknown): string {
  const code = errorCode(caught);
  if (code === "cancelled") return code;
  if (caught instanceof ConfigurationFileError) {
    log.warn("Backup operation failed", {
      operation,
      code: caught.code,
      ...(caught.section === undefined ? {} : { section: caught.section }),
    });
  } else {
    log.warn("Backup operation failed", { operation, code });
  }
  return code;
}

function totalChanges(preview: ReplacementPreview): number {
  let total = 0;
  for (const section of Object.values(preview.counts)) {
    total += section.added + section.changed + section.removed;
  }
  return total;
}

function credentialSummaryParts(changes: CredentialChangeCounts): string[] {
  const parts: string[] = [];
  if (changes.additions > 0) {
    parts.push(t("settings.backup.credentialAdded", { count: changes.additions }));
  }
  if (changes.replacements > 0) {
    parts.push(t("settings.backup.credentialReplaced", { count: changes.replacements }));
  }
  if (changes.removals > 0) {
    parts.push(t("settings.backup.credentialRemoved", { count: changes.removals }));
  }
  if (changes.missing > 0) {
    parts.push(t("settings.backup.credentialMissing", { count: changes.missing }));
  }
  return parts;
}

function historySummaryParts(counts: {
  added: number;
  identical: number;
  conflicts: number;
  displaced: number;
}): string[] {
  const parts: string[] = [];
  if (counts.added > 0) {
    parts.push(t("settings.backup.historyAdded", { count: counts.added }));
  }
  if (counts.identical > 0) {
    parts.push(t("settings.backup.historyIdentical", { count: counts.identical }));
  }
  if (counts.conflicts > 0) {
    parts.push(t("settings.backup.historyConflicts", { count: counts.conflicts }));
  }
  if (counts.displaced > 0) {
    parts.push(t("settings.backup.historyDisplaced", { count: counts.displaced }));
  }
  return parts;
}

/** Backup data and cloud sync, grouped under one settings destination. */
export function BackupSection(props: { compact: boolean }) {
  const dialog = signal<BackupDialog>(null);
  const busy = signal(false);
  const error = signal("");
  const pending = signal<PendingImport | null>(null);
  const pickedFile = signal<PickedConfigurationFile | null>(null);
  const includeCredentials = () => backupIncludesCredentials();
  const includeHistory = () => backupIncludesHistory();
  const acceptConflicts = signal(false);
  const acceptDisplacement = signal(false);

  const resetDialog = () => {
    dialog.set(null);
    pending.set(null);
    pickedFile.set(null);
    acceptConflicts.set(false);
    acceptDisplacement.set(false);
    error.set("");
  };

  const fail = (operation: string, caught: unknown) =>
    error.set(logBackupFailure(operation, caught));

  const openExport = () => {
    resetDialog();
    dialog.set("export");
  };

  const doExport = async () => {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await exportConfiguration({
        reader,
        registry: registry(),
        includeCredentials: includeCredentials(),
        includeHistory: includeHistory(),
        suggestedName: "langnext-backup",
      });
      resetDialog();
      toast.success(t("settings.backup.notice.exported"));
    } catch (caught) {
      fail("export", caught);
    } finally {
      busy.set(false);
    }
  };

  const loadImportPreview = async (
    source: PickedConfigurationFile,
  ): Promise<
    { ok: true; value: PendingImport } | { ok: false; code: string; section?: string }
  > => {
    const inspected = await inspectPickedConfigurationFile({
      source,
      registry: registry(),
    });
    const current = await readConfiguration(reader, registry());
    let baseline: ConfigurationV1;
    let baselineIssue: ConfigurationIssue | undefined;
    let localCredentials: PortableCredential[] = [];
    if (current.ok) {
      baseline = current.value;
      const collected = await collectCredentials(current.value, {
        include: true,
        registry: registry(),
      });
      if (!collected.ok) {
        return { ok: false, code: collected.issue.code, section: collected.issue.section };
      }
      localCredentials = collected.value;
    } else if (current.issue.code === "busy" || current.issue.code === "read_failed") {
      return { ok: false, code: current.issue.code, section: current.issue.section };
    } else {
      const defaults = await readConfigurationValue({ getItem: async () => null }, registry());
      if (!defaults.ok) {
        return { ok: false, code: defaults.issue.code, section: defaults.issue.section };
      }
      baseline = defaults.value;
      baselineIssue = current.issue;
      log.warn("Local configuration invalid; preparing recovery import", {
        code: current.issue.code,
        section: current.issue.section,
      });
    }
    const withCredentials = includeCredentials();
    const withHistory = includeHistory();
    const incomingCredentials = withCredentials ? inspected.payload.credentials : undefined;
    const preview = previewReplacement({
      current: baseline,
      next: inspected.payload.configuration,
      ...(incomingCredentials === undefined ? {} : { credentials: incomingCredentials }),
      localCredentials,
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
    return {
      ok: true,
      value: {
        payload: inspected.payload,
        baseline,
        ...(baselineIssue === undefined ? {} : { baselineIssue }),
        preview,
        localCredentials,
        ...(incomingCredentials === undefined ? {} : { incomingCredentials }),
        history,
      },
    };
  };

  const errorText = (code: string) => {
    if (code === "") return "";
    if (code === "malformed") return t("settings.backup.error.malformed");
    if (code === "broken_reference") return t("settings.backup.error.brokenReference");
    if (code === "unsafe_endpoint") return t("settings.backup.error.unsafeEndpoint");
    if (code === "unsupported") return t("settings.backup.error.unsupported");
    if (code === "unsupported_kind") return t("settings.backup.error.unsupportedKind");
    if (code === "unsupported_version") return t("settings.backup.error.unsupportedVersion");
    if (code === "too_large") return t("settings.backup.error.tooLarge");
    if (code === "empty") return t("settings.backup.error.empty");
    if (code === "exists") return t("settings.backup.error.exists");
    if (code === "read_failed") return t("settings.backup.error.readFailed");
    if (code === "busy") return t("settings.backup.error.busy");
    if (code === "stale_preview") return t("settings.backup.error.stalePreview");
    if (code === "conflict_consent_required") return t("settings.backup.error.conflictConsent");
    if (code === "displacement_consent_required") {
      return t("settings.backup.error.displacementConsent");
    }
    if (code === "history_failed_after_config") return t("settings.backup.notice.historyFailed");
    return t("settings.backup.error.failed");
  };

  const historyResultText = (result: HistoryMergeResult) => {
    const parts = historySummaryParts({
      added: result.addedCount,
      identical: result.identicalCount,
      conflicts: result.conflictCount,
      displaced: result.displacedCount,
    });
    return t("settings.backup.historyMerged", {
      detail: parts.join(t("settings.backup.listSeparator")),
    });
  };

  const startImport = async () => {
    if (busy()) return;
    resetDialog();
    busy.set(true);
    try {
      const source = await pickConfigurationFile();
      if (source === null) return;
      const loaded = await loadImportPreview(source);
      if (!loaded.ok) {
        log.warn("Backup operation failed", {
          operation: "start_import",
          code: loaded.code,
          ...(loaded.section === undefined ? {} : { section: loaded.section }),
        });
        toast.error(errorText(loaded.code));
        return;
      }
      pickedFile.set(source);
      pending.set(loaded.value);
      acceptConflicts.set(false);
      acceptDisplacement.set(false);
      dialog.set("import");
    } catch (caught) {
      const code = logBackupFailure("start_import", caught);
      if (code !== "cancelled") toast.error(errorText(code));
    } finally {
      busy.set(false);
    }
  };

  const changeFile = async () => {
    if (busy()) return;
    error.set("");
    busy.set(true);
    try {
      const source = await pickConfigurationFile();
      if (source === null) return;
      const loaded = await loadImportPreview(source);
      if (!loaded.ok) {
        log.warn("Backup operation failed", {
          operation: "change_import_file",
          code: loaded.code,
          ...(loaded.section === undefined ? {} : { section: loaded.section }),
        });
        error.set(loaded.code);
        return;
      }
      pickedFile.set(source);
      pending.set(loaded.value);
      acceptConflicts.set(false);
      acceptDisplacement.set(false);
    } catch (caught) {
      const code = logBackupFailure("change_import_file", caught);
      if (code !== "cancelled") error.set(code);
    } finally {
      busy.set(false);
    }
  };

  const hasCredentialChanges = (current: PendingImport | null = pending()) => {
    if (current === null) return false;
    return credentialSummaryParts(current.preview.credentialChanges).length > 0;
  };

  const showCredentialSummary = () => {
    const current = pending();
    if (current === null) return false;
    return (
      (includeCredentials() && current.payload.credentials !== undefined) ||
      hasCredentialChanges(current)
    );
  };

  const historyPreview = () => pending()?.history?.preview ?? null;

  const needsHistoryConsent = () => {
    const preview = historyPreview();
    if (preview === null) return false;
    if (preview.conflictIds.length > 0 && !acceptConflicts()) return true;
    if (preview.displaced.length > 0 && !acceptDisplacement()) return true;
    return false;
  };

  const canConfirmImport = () => pending() !== null && !busy() && !needsHistoryConsent();

  const confirmImport = async () => {
    const current = pending();
    if (current === null || busy() || needsHistoryConsent()) return;
    busy.set(true);
    error.set("");
    let configApplied = false;
    try {
      const applied = await applyConfigurationReplacementNow({
        previous: current.baselineIssue === undefined ? current.baseline : null,
        ...(current.baselineIssue === undefined
          ? {}
          : { expectedBaselineIssue: current.baselineIssue }),
        next: current.payload.configuration,
        reader,
        registry: registry(),
        ...(current.incomingCredentials === undefined
          ? {}
          : { credentials: current.incomingCredentials }),
        localCredentials: current.localCredentials,
        approvalDigest: current.preview.digest,
      });
      if (applied.status === "applied") {
        configApplied = true;
        await reloadPortableConfigurationStores();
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
          toast.error(errorText("history_failed_after_config"));
          return;
        }
      }
      resetDialog();
      if (configApplied && mergedHistory !== null) {
        toast.success(t("settings.backup.notice.imported"), historyResultText(mergedHistory));
      } else if (configApplied) {
        toast.success(t("settings.backup.notice.imported"));
      } else if (mergedHistory !== null) {
        toast.success(historyResultText(mergedHistory));
      } else {
        toast.info(t("settings.backup.notice.unchanged"));
      }
    } catch (caught) {
      fail("confirm_import", caught);
    } finally {
      busy.set(false);
    }
  };

  const historySummaryLabel = (preview: HistoryMergePreview) => {
    const parts = historySummaryParts({
      added: preview.addedIds.length,
      identical: preview.identicalIds.length,
      conflicts: preview.conflictIds.length,
      displaced: preview.displaced.length,
    });
    if (parts.length === 0) return t("settings.backup.summaryHistory");
    return t("settings.backup.summaryHistoryChanges", {
      detail: parts.join(t("settings.backup.listSeparator")),
    });
  };

  const credentialSummaryText = (current: PendingImport) => {
    const parts = credentialSummaryParts(current.preview.credentialChanges);
    if (parts.length === 0) return t("settings.backup.summaryCredentialsUnchanged");
    return t("settings.backup.summaryCredentialsChanges", {
      detail: parts.join(t("settings.backup.listSeparator")),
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

  const backupOptionSummary = () => {
    const enabled = Number(includeCredentials()) + Number(includeHistory());
    if (enabled === 0) return t("settings.optionGroup.allOff");
    if (enabled === 2) return t("settings.optionGroup.allOn");
    return t("settings.optionGroup.someOn", { on: enabled, total: 2 });
  };

  return (
    <>
      <View class={props.compact ? "gap-4" : "gap-5"}>
        <Card testID="settings-backup-data-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
          <SectionHeading title={t("settings.backup.dataTitle")} />

          <SettingsOptionGroup
            toggleTestID="settings-backup-options-toggle"
            summaryTestID="settings-backup-options-summary"
            summary={backupOptionSummary()}
          >
            <Switch
              testID="settings-backup-include-credentials"
              label={t("settings.backup.includeCredentials")}
              checked={includeCredentials()}
              onChange={(checked) => void selectBackupIncludeCredentials(checked)}
              class={SETTINGS_OPTION_ROW_CLASS}
            />
            <View class="h-px bg-border" />
            <Switch
              testID="settings-backup-include-history"
              label={t("settings.backup.includeHistory")}
              checked={includeHistory()}
              onChange={(checked) => void selectBackupIncludeHistory(checked)}
              class={SETTINGS_OPTION_ROW_CLASS}
            />
          </SettingsOptionGroup>

          <View class="flex-row flex-wrap items-center justify-end gap-2">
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
              onPress={() => void startImport()}
            />
          </View>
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

          <If when={error().length > 0}>
            <Text
              testID="settings-backup-export-error"
              role="alert"
              class="text-xs text-destructive-ink"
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
          <If when={selectedFile() !== null}>
            <View
              testID="settings-backup-import-file"
              class="flex-row items-center gap-3 rounded-xl border border-border bg-card p-3"
            >
              <View class="size-8 shrink-0 items-center justify-center rounded-lg bg-secondary">
                <Icon name="mdi:file-document-outline" tone="muted-foreground" class="size-4" />
              </View>
              <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {selectedFile()!.name}
              </Text>
              <Button
                testID="settings-backup-import-change"
                variant="ghost"
                size="sm"
                label={t("settings.backup.changeFile")}
                disabled={busy()}
                onPress={() => void changeFile()}
              />
            </View>
          </If>

          <If when={pendingImport() !== null}>
            <View testID="settings-backup-import-preview" class="gap-3">
              <If when={pendingImport()!.baselineIssue !== undefined}>
                <View
                  testID="settings-backup-import-recovery-warning"
                  class="flex-row items-start gap-2 rounded-xl border border-warning/40 bg-warning/15 p-3"
                >
                  <Icon name="alert-circle" tone="warning" class="mt-0.5 size-4 shrink-0" />
                  <Text class="min-w-0 flex-1 text-xs text-foreground">
                    {t(
                      includeCredentials() && pendingImport()!.payload.credentials !== undefined
                        ? "settings.backup.recoveryWarningWithCredentials"
                        : "settings.backup.recoveryWarningWithoutCredentials",
                      { reason: errorText(pendingImport()!.baselineIssue!.code) },
                    )}
                  </Text>
                </View>
              </If>
              <View class="gap-2.5 rounded-xl border border-border bg-surface-subtle p-4">
                <Text class="text-xs font-medium text-muted-foreground">
                  {t("settings.backup.importSummaryTitle")}
                </Text>
                <View class="gap-2">
                  <View class="flex-row items-center gap-2">
                    <Icon name="check-circle" tone="success" class="size-4 shrink-0" />
                    <Text
                      testID="settings-backup-import-preview-counts"
                      class="min-w-0 flex-1 text-sm text-card-foreground"
                    >
                      {previewTotal() > 0
                        ? t("settings.backup.summaryConfigChanges", { count: previewTotal() })
                        : t("settings.backup.summaryConfigUnchanged")}
                    </Text>
                  </View>
                  <If when={showCredentialSummary()}>
                    <View class="flex-row items-center gap-2">
                      <Icon name="check-circle" tone="success" class="size-4 shrink-0" />
                      <Text
                        testID={
                          hasCredentialChanges()
                            ? "settings-backup-import-credential-counts"
                            : undefined
                        }
                        class="min-w-0 flex-1 text-sm text-card-foreground"
                      >
                        {credentialSummaryText(pendingImport()!)}
                      </Text>
                    </View>
                  </If>
                  <If when={pendingImport()!.history !== null}>
                    <View class="flex-row items-center gap-2">
                      <Icon name="check-circle" tone="success" class="size-4 shrink-0" />
                      <Text
                        testID="settings-backup-import-history-counts"
                        class="min-w-0 flex-1 text-sm text-card-foreground"
                      >
                        {historySummaryLabel(history()!)}
                      </Text>
                    </View>
                  </If>
                </View>
              </View>

              <If
                when={
                  hasCredentialChanges() &&
                  pendingImport()!.preview.credentialChanges.destinations.length > 0
                }
              >
                <View class="flex-row items-start gap-2 rounded-xl border border-warning/40 bg-warning/15 p-3">
                  <Icon name="mdi:key-outline" tone="warning" class="mt-0.5 size-4 shrink-0" />
                  <Text
                    testID="settings-backup-import-credential-destinations"
                    class="min-w-0 flex-1 text-xs text-foreground"
                  >
                    {t("settings.backup.credentialDestinations", {
                      destinations: pendingImport()!.preview.credentialChanges.destinations.join(
                        t("settings.backup.listSeparator"),
                      ),
                    })}
                  </Text>
                </View>
              </If>

              <If
                when={
                  history() !== null &&
                  (history()!.conflictIds.length > 0 || history()!.displaced.length > 0)
                }
              >
                <View class="gap-2 rounded-xl border border-border bg-surface-subtle p-3">
                  <If when={history()!.conflictIds.length > 0}>
                    <Text
                      testID="settings-backup-import-history-conflicts"
                      class="text-xs text-muted-foreground"
                    >
                      {t("settings.backup.conflictList", {
                        ids: history()!.conflictIds.join(t("settings.backup.listSeparator")),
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
                          .join(t("settings.backup.listSeparator")),
                      })}
                    </Text>
                    <Switch
                      testID="settings-backup-import-history-accept-displacement"
                      label={t("settings.backup.acceptDisplacement")}
                      checked={acceptDisplacement()}
                      onChange={(checked: boolean) => acceptDisplacement.set(checked)}
                    />
                  </If>
                </View>
              </If>
            </View>
          </If>

          <If when={error().length > 0}>
            <Text
              testID="settings-backup-import-error"
              role="alert"
              class="text-xs text-destructive-ink"
            >
              {errorText(error())}
            </Text>
          </If>
        </View>
      </AppDialog>
    </>
  );
}
