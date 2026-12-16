import { effect, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { CredentialInput } from "../../components/ui/credential-input";
import { AppDialog } from "../../components/ui/dialog";
import { Switch } from "../../components/ui/switch";
import { getIntegrationRegistry } from "../../framework/integrations";
import { Storage } from "nsh";
import { ConfigurationFileError, exportConfiguration, inspectFile } from "../configuration/files";
import type { ConfigurationPayload } from "../configuration/payload";
import { collectCredentials, type PortableCredential } from "../configuration/credentials";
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
import type { HistoryMergePreview, HistorySnapshot, HistorySummary } from "langnext-native";
import { listRecentHistory } from "../quick-translate/history";
import {
  exportQuickHistory,
  inspectQuickHistoryFile,
  mergeQuickHistory,
  previewHistoryMerge,
} from "../quick-translate/history-transfer";

const reader = { getItem: (key: string) => Storage.getItem(key) };
const registry = () => getIntegrationRegistry();

interface PendingConfigurationImport {
  payload: ConfigurationPayload;
  baseline: ConfigurationV1;
  preview: ReplacementPreview;
  localCredentials: readonly PortableCredential[];
}

type TransferDialog = "export-config" | "import-config" | null;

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

export function TransferSection(props: { compact: boolean }) {
  const dialog = signal<TransferDialog>(null);
  const password = signal("");
  const includeCredentials = signal(false);
  const busy = signal(false);
  const error = signal("");
  const notice = signal("");
  const pending = signal<PendingConfigurationImport | null>(null);
  const credentialConsent = signal(false);
  const pendingJournal = signal<{ transactionId: string; origin: "file" | "undo" } | null>(null);
  const undoPreview = signal<UndoConfigurationPreview | null>(null);

  effect(() => {
    let live = true;
    void readConfigurationJournalPayload()
      .then((loaded) => {
        if (!live) return;
        if (
          loaded !== null &&
          loaded.record.state === "prepared" &&
          loaded.payload.origin !== "sync"
        ) {
          pendingJournal.set({
            transactionId: loaded.record.transactionId,
            origin: loaded.payload.origin,
          });
        } else {
          pendingJournal.set(null);
        }
      })
      .catch(() => {
        if (live) pendingJournal.set(null);
      });
    return () => {
      live = false;
    };
  });

  const resetDialog = () => {
    dialog.set(null);
    password.set("");
    includeCredentials.set(false);
    pending.set(null);
    credentialConsent.set(false);
    error.set("");
  };

  const fail = (caught: unknown) => error.set(errorCode(caught));

  const openExport = () => {
    notice.set("");
    error.set("");
    dialog.set("export-config");
  };

  const openImport = () => {
    notice.set("");
    error.set("");
    pending.set(null);
    dialog.set("import-config");
  };

  const doExport = async () => {
    if (busy()) return;
    if (password().length === 0) {
      error.set("password_required");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      const result = await exportConfiguration({
        reader,
        registry: registry(),
        includeCredentials: includeCredentials(),
        password: password(),
      });
      resetDialog();
      notice.set(result.format === "json" ? "exported_json" : "exported_encrypted");
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const chooseImportFile = async () => {
    if (busy()) return;
    if (password().length === 0) {
      error.set("password_required");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      const inspected = await inspectFile({ registry: registry(), password: password() });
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
      const preview = previewReplacement({
        current: current.value,
        next: inspected.payload.configuration,
        credentials: inspected.payload.credentials,
        localCredentials: localCredentials.value,
      });
      credentialConsent.set(false);
      pending.set({
        payload: inspected.payload,
        baseline: current.value,
        preview,
        localCredentials: localCredentials.value,
      });
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const needsCredentialConsent = () => {
    const current = pending();
    if (current === null || current.payload.credentials === undefined) return false;
    const changes = current.preview.credentialChanges;
    return (
      !credentialConsent() &&
      changes.additions + changes.replacements + changes.removals + changes.missing > 0
    );
  };

  const confirmImport = async () => {
    const current = pending();
    if (current === null || busy()) return;
    if (needsCredentialConsent()) return;
    busy.set(true);
    error.set("");
    try {
      const staged = await stageConfigurationReplacement({
        previous: current.baseline,
        next: current.payload.configuration,
        reader,
        registry: registry(),
        credentials: current.payload.credentials,
        localCredentials: current.localCredentials,
        approvalDigest: current.preview.digest,
      });
      resetDialog();
      notice.set(staged.status === "staged" ? "staged" : "unchanged");
      if (staged.status === "staged") {
        pendingJournal.set({ transactionId: staged.transactionId, origin: "file" });
      }
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const undo = async () => {
    if (busy()) return;
    busy.set(true);
    error.set("");
    notice.set("");
    undoPreview.set(null);
    try {
      const result = await previewUndoConfigurationReplacement(reader, registry());
      if (result.status === "available") {
        undoPreview.set(result.preview);
      } else if (result.status === "stale") {
        error.set("stale_preview");
      } else if (result.status === "blocked") {
        if (result.code === "no_committed_transaction") notice.set("undo_unavailable");
        else error.set(result.code);
      } else {
        notice.set("undo_unavailable");
      }
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const confirmUndo = async () => {
    const current = undoPreview();
    if (current === null || busy()) return;
    busy.set(true);
    error.set("");
    try {
      const staged = await stageUndoConfigurationReplacement({
        reader,
        registry: registry(),
        approvalDigest: current.digest,
      });
      undoPreview.set(null);
      notice.set("undone");
      pendingJournal.set({ transactionId: staged.transactionId, origin: "undo" });
    } catch (caught) {
      fail(caught);
      undoPreview.set(null);
    } finally {
      busy.set(false);
    }
  };

  const cancelPendingReplacement = async () => {
    const current = pendingJournal();
    if (current === null || busy()) return;
    busy.set(true);
    error.set("");
    try {
      const cancelled = await cancelPreparedConfigurationJournal(current.transactionId);
      pendingJournal.set(null);
      notice.set(cancelled ? "cancelled_pending" : "pending_unavailable");
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const noticeText = () => {
    switch (notice()) {
      case "exported_json":
        return t("settings.transfer.notice.exportedJson");
      case "exported_encrypted":
        return t("settings.transfer.notice.exportedEncrypted");
      case "staged":
        return t("settings.transfer.notice.staged");
      case "unchanged":
        return t("settings.transfer.notice.unchanged");
      case "cancelled_pending":
        return t("settings.transfer.notice.cancelledPending");
      case "pending_unavailable":
        return t("settings.transfer.notice.pendingUnavailable");
      case "undone":
        return t("settings.transfer.notice.undone");
      case "undo_unavailable":
        return t("settings.transfer.notice.undoUnavailable");
      default:
        return "";
    }
  };

  const errorText = () => {
    const code = error();
    if (code === "") return "";
    if (code === "password_required") return t("settings.transfer.error.passwordRequired");
    if (code === "stale_preview") return t("settings.transfer.error.stalePreview");
    return t("settings.transfer.error.failed");
  };

  const previewTotal = () => {
    const current = pending();
    return current === null ? 0 : totalChanges(current.preview);
  };

  return (
    <>
      <View class={props.compact ? "gap-4" : "gap-5"}>
        <Card
          testID="settings-transfer-config-card"
          class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}
        >
          <SectionHeading title={t("settings.transfer.configurationTitle")} />
          <Text class="text-sm text-muted-foreground">
            {t("settings.transfer.configurationDescription")}
          </Text>
          <Text class="text-xs text-muted-foreground">{t("settings.transfer.restartNote")}</Text>
          <View class="flex-row flex-wrap gap-2">
            <Button
              testID="settings-transfer-export-config"
              variant="outline"
              label={t("settings.transfer.exportConfiguration")}
              disabled={busy()}
              onPress={openExport}
            />
            <Button
              testID="settings-transfer-import-config"
              variant="outline"
              label={t("settings.transfer.importConfiguration")}
              disabled={busy()}
              onPress={openImport}
            />
            <Button
              testID="settings-transfer-undo"
              variant="ghost"
              label={t("settings.transfer.undo")}
              disabled={busy()}
              onPress={() => void undo()}
            />
          </View>
          <If when={undoPreview() !== null}>
            <View class="gap-2">
              <Text testID="settings-transfer-undo-preview" class="text-sm">
                {t("settings.transfer.undoPreview", { count: undoPreview()!.changes })}
              </Text>
              <View class="flex-row gap-2">
                <Button
                  testID="settings-transfer-undo-confirm"
                  variant="primary"
                  label={t("settings.transfer.confirmUndo")}
                  disabled={busy()}
                  onPress={() => void confirmUndo()}
                />
                <Button
                  testID="settings-transfer-undo-cancel"
                  variant="ghost"
                  label={t("settings.transfer.cancel")}
                  disabled={busy()}
                  onPress={() => undoPreview.set(null)}
                />
              </View>
            </View>
          </If>
          <If when={noticeText().length > 0}>
            <Text testID="settings-transfer-notice" class="text-sm text-muted-foreground">
              {noticeText()}
            </Text>
          </If>
          <If when={errorText().length > 0}>
            <Text testID="settings-transfer-error" class="text-sm text-destructive">
              {errorText()}
            </Text>
          </If>
          <If when={pendingJournal() !== null}>
            <View class="gap-2">
              <Text testID="settings-transfer-pending" class="text-sm text-muted-foreground">
                {t("settings.transfer.pendingLocal")}
              </Text>
              <Button
                testID="settings-transfer-cancel-pending"
                variant="outline"
                label={t("settings.transfer.cancelPending")}
                disabled={busy()}
                onPress={() => void cancelPendingReplacement()}
              />
            </View>
          </If>
        </Card>
        <HistoryTransferCard compact={props.compact} />
      </View>
      <AppDialog
        open={dialog() === "export-config"}
        title={t("settings.transfer.exportDialogTitle")}
        onOpenChange={(open) => {
          if (!open) resetDialog();
        }}
        footer={
          <View class="flex-row gap-2">
            <Button variant="ghost" label={t("settings.transfer.cancel")} onPress={resetDialog} />
            <Button
              testID="settings-transfer-export-confirm"
              variant="primary"
              label={t("settings.transfer.export")}
              disabled={busy()}
              onPress={() => void doExport()}
            />
          </View>
        }
      >
        <View class="gap-3">
          <Text class="text-sm text-muted-foreground">{t("settings.transfer.passwordNote")}</Text>
          <CredentialInput
            testID="settings-transfer-export-password"
            value={password()}
            placeholder={t("settings.transfer.passwordPlaceholder")}
            accessibilityLabel={t("settings.transfer.password")}
            onChange={(value) => password.set(value)}
          />
          <Switch
            testID="settings-transfer-export-credentials"
            label={t("settings.transfer.includeCredentials")}
            checked={includeCredentials()}
            onChange={(checked: boolean) => includeCredentials.set(checked)}
          />
          <If when={errorText().length > 0}>
            <Text class="text-sm text-destructive">{errorText()}</Text>
          </If>
        </View>
      </AppDialog>
      <AppDialog
        open={dialog() === "import-config"}
        title={t("settings.transfer.importDialogTitle")}
        onOpenChange={(open) => {
          if (!open) resetDialog();
        }}
        footer={
          pending() === null ? (
            <View class="flex-row gap-2">
              <Button variant="ghost" label={t("settings.transfer.cancel")} onPress={resetDialog} />
              <Button
                testID="settings-transfer-import-choose"
                variant="primary"
                label={t("settings.transfer.chooseFile")}
                disabled={busy()}
                onPress={() => void chooseImportFile()}
              />
            </View>
          ) : (
            <View class="flex-row gap-2">
              <Button variant="ghost" label={t("settings.transfer.cancel")} onPress={resetDialog} />
              <Button
                testID="settings-transfer-import-confirm"
                variant="primary"
                label={t("settings.transfer.confirm")}
                disabled={busy() || needsCredentialConsent()}
                onPress={() => void confirmImport()}
              />
            </View>
          )
        }
      >
        <View class="gap-3">
          <If when={pending() === null}>
            <>
              <Text class="text-sm text-muted-foreground">
                {t("settings.transfer.importPasswordNote")}
              </Text>
              <CredentialInput
                testID="settings-transfer-import-password"
                value={password()}
                placeholder={t("settings.transfer.passwordPlaceholder")}
                accessibilityLabel={t("settings.transfer.password")}
                onChange={(value) => password.set(value)}
              />
            </>
          </If>
          <If when={pending() !== null}>
            <>
              <Text testID="settings-transfer-preview-counts" class="text-sm">
                {t("settings.transfer.previewChanges", { count: previewTotal() })}
              </Text>
              <If when={pending()!.preview.pendingCredentials > 0}>
                <Text class="text-sm text-muted-foreground">
                  {t("settings.transfer.pendingCredentials", {
                    count: pending()!.preview.pendingCredentials,
                  })}
                </Text>
              </If>
              <If when={pending()!.payload.credentials !== undefined}>
                <View class="gap-2">
                  <Text testID="settings-transfer-credential-counts" class="text-sm">
                    {t("settings.transfer.credentialChanges", {
                      additions: pending()!.preview.credentialChanges.additions,
                      replacements: pending()!.preview.credentialChanges.replacements,
                      removals: pending()!.preview.credentialChanges.removals,
                      missing: pending()!.preview.credentialChanges.missing,
                    })}
                  </Text>
                  <If when={pending()!.preview.credentialChanges.destinations.length > 0}>
                    <Text
                      testID="settings-transfer-credential-destinations"
                      class="text-xs text-muted-foreground"
                    >
                      {t("settings.transfer.credentialDestinations", {
                        destinations: pending()!.preview.credentialChanges.destinations.join(", "),
                      })}
                    </Text>
                  </If>
                  <Switch
                    testID="settings-transfer-credential-consent"
                    label={t("settings.transfer.credentialConsent")}
                    checked={credentialConsent()}
                    onChange={(checked: boolean) => credentialConsent.set(checked)}
                  />
                </View>
              </If>
              <Text class="text-xs text-muted-foreground">
                {t("settings.transfer.confirmNote")}
              </Text>
            </>
          </If>
          <If when={errorText().length > 0}>
            <Text testID="settings-transfer-error" class="text-sm text-destructive">
              {errorText()}
            </Text>
          </If>
        </View>
      </AppDialog>
    </>
  );
}

/** Quick Translate history transfer. It stays local, applies immediately and has no undo. */
function HistoryTransferCard(props: { compact: boolean }) {
  const dialog = signal<"export-history" | "import-history" | null>(null);
  const password = signal("");
  const busy = signal(false);
  const error = signal("");
  const notice = signal("");
  const summaries = signal<HistorySummary[]>([]);
  const selected = signal<readonly string[]>([]);
  const pending = signal<{ actions: HistorySnapshot[]; preview: HistoryMergePreview } | null>(null);
  const acceptConflicts = signal(false);
  const acceptDisplacement = signal(false);

  const reset = () => {
    dialog.set(null);
    password.set("");
    pending.set(null);
    acceptConflicts.set(false);
    acceptDisplacement.set(false);
    error.set("");
  };

  const fail = (caught: unknown) => error.set(errorCode(caught));

  const historyErrorText = () => {
    const code = error();
    if (code === "") return "";
    if (code === "password_required") return t("settings.transfer.error.passwordRequired");
    if (code === "invalid_selection") return t("settings.transfer.history.error.selectAction");
    if (code === "conflict_consent_required") {
      return t("settings.transfer.history.error.conflictConsent");
    }
    if (code === "displacement_consent_required") {
      return t("settings.transfer.history.error.displacementConsent");
    }
    if (code === "stale_preview") return t("settings.transfer.history.error.stale");
    return t("settings.transfer.history.error.failed");
  };

  const openExport = async () => {
    reset();
    notice.set("");
    selected.set([]);
    dialog.set("export-history");
    busy.set(true);
    try {
      summaries.set(await listRecentHistory());
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const toggleSelected = (id: string, checked: boolean) => {
    const next = new Set(selected());
    if (checked) next.add(id);
    else next.delete(id);
    selected.set([...next]);
  };

  const confirmExport = async () => {
    if (busy()) return;
    if (selected().length === 0) {
      error.set("invalid_selection");
      return;
    }
    if (password().length === 0) {
      error.set("password_required");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      const result = await exportQuickHistory({ ids: selected(), password: password() });
      reset();
      notice.set(t("settings.transfer.history.notice.exported", { count: result.count }));
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const openImport = () => {
    reset();
    notice.set("");
    dialog.set("import-history");
  };

  const chooseImport = async () => {
    if (busy()) return;
    if (password().length === 0) {
      error.set("password_required");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      const inspected = await inspectQuickHistoryFile({ password: password() });
      const preview = await previewHistoryMerge(inspected.actions);
      pending.set({ actions: inspected.actions, preview });
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const canConfirm = () => {
    const current = pending();
    if (current === null || busy()) return false;
    if (current.preview.conflictIds.length > 0 && !acceptConflicts()) return false;
    if (current.preview.displaced.length > 0 && !acceptDisplacement()) return false;
    return true;
  };

  const confirmImport = async () => {
    const current = pending();
    if (current === null || busy()) return;
    if (current.preview.conflictIds.length > 0 && !acceptConflicts()) {
      error.set("conflict_consent_required");
      return;
    }
    if (current.preview.displaced.length > 0 && !acceptDisplacement()) {
      error.set("displacement_consent_required");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      const result = await mergeQuickHistory(current.actions, {
        digest: current.preview.digest,
        acceptConflicts: acceptConflicts(),
        acceptDisplacement: acceptDisplacement(),
      });
      reset();
      notice.set(
        t("settings.transfer.history.notice.merged", {
          added: result.addedCount,
          identical: result.identicalCount,
          conflicts: result.conflictCount,
          displaced: result.displacedCount,
        }),
      );
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const currentPreview = () => pending()?.preview ?? null;

  return (
    <>
      <Card
        testID="settings-transfer-history-card"
        class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}
      >
        <SectionHeading title={t("settings.transfer.history.title")} />
        <Text class="text-sm text-muted-foreground">
          {t("settings.transfer.history.description")}
        </Text>
        <Text class="text-xs text-muted-foreground">
          {t("settings.transfer.history.localNote")}
        </Text>
        <View class="flex-row flex-wrap gap-2">
          <Button
            testID="settings-transfer-history-export"
            variant="outline"
            label={t("settings.transfer.history.export")}
            disabled={busy()}
            onPress={() => void openExport()}
          />
          <Button
            testID="settings-transfer-history-import"
            variant="outline"
            label={t("settings.transfer.history.import")}
            disabled={busy()}
            onPress={openImport}
          />
        </View>
        <If when={notice().length > 0}>
          <Text testID="settings-transfer-history-notice" class="text-sm text-muted-foreground">
            {notice()}
          </Text>
        </If>
        <If when={historyErrorText().length > 0}>
          <Text testID="settings-transfer-history-error" class="text-sm text-destructive">
            {historyErrorText()}
          </Text>
        </If>
      </Card>
      <AppDialog
        open={dialog() === "export-history"}
        title={t("settings.transfer.history.exportTitle")}
        onOpenChange={(open) => {
          if (!open) reset();
        }}
        footer={
          <View class="flex-row gap-2">
            <Button variant="ghost" label={t("settings.transfer.cancel")} onPress={reset} />
            <Button
              testID="settings-transfer-history-export-confirm"
              variant="primary"
              label={t("settings.transfer.export")}
              disabled={busy()}
              onPress={() => void confirmExport()}
            />
          </View>
        }
      >
        <View class="gap-3">
          <Text class="text-sm text-muted-foreground">
            {t("settings.transfer.history.selectionHint")}
          </Text>
          <Text testID="settings-transfer-history-selection-count" class="text-sm">
            {t("settings.transfer.history.selectionCount", { count: selected().length })}
          </Text>
          {summaries().map((item) => (
            <Switch
              testID={`settings-transfer-history-item-${item.id}`}
              label={item.preview}
              checked={selected().includes(item.id)}
              onChange={(checked: boolean) => toggleSelected(item.id, checked)}
            />
          ))}
          <CredentialInput
            testID="settings-transfer-history-export-password"
            value={password()}
            placeholder={t("settings.transfer.passwordPlaceholder")}
            accessibilityLabel={t("settings.transfer.password")}
            onChange={(value) => password.set(value)}
          />
          <If when={historyErrorText().length > 0}>
            <Text testID="settings-transfer-history-error" class="text-sm text-destructive">
              {historyErrorText()}
            </Text>
          </If>
        </View>
      </AppDialog>
      <AppDialog
        open={dialog() === "import-history"}
        title={t("settings.transfer.history.importTitle")}
        onOpenChange={(open) => {
          if (!open) reset();
        }}
        footer={
          pending() === null ? (
            <View class="flex-row gap-2">
              <Button variant="ghost" label={t("settings.transfer.cancel")} onPress={reset} />
              <Button
                testID="settings-transfer-history-import-choose"
                variant="primary"
                label={t("settings.transfer.chooseFile")}
                disabled={busy()}
                onPress={() => void chooseImport()}
              />
            </View>
          ) : (
            <View class="flex-row gap-2">
              <Button variant="ghost" label={t("settings.transfer.cancel")} onPress={reset} />
              <Button
                testID="settings-transfer-history-import-confirm"
                variant="primary"
                label={t("settings.transfer.confirm")}
                disabled={!canConfirm()}
                onPress={() => void confirmImport()}
              />
            </View>
          )
        }
      >
        <View class="gap-3">
          <If when={pending() === null}>
            <>
              <Text class="text-sm text-muted-foreground">
                {t("settings.transfer.importPasswordNote")}
              </Text>
              <CredentialInput
                testID="settings-transfer-history-import-password"
                value={password()}
                placeholder={t("settings.transfer.passwordPlaceholder")}
                accessibilityLabel={t("settings.transfer.password")}
                onChange={(value) => password.set(value)}
              />
            </>
          </If>
          <If when={pending() !== null}>
            <>
              <Text testID="settings-transfer-history-preview" class="text-sm">
                {t("settings.transfer.history.previewCounts", {
                  added: currentPreview()?.addedIds.length ?? 0,
                  identical: currentPreview()?.identicalIds.length ?? 0,
                  conflicts: currentPreview()?.conflictIds.length ?? 0,
                  displaced: currentPreview()?.displaced.length ?? 0,
                })}
              </Text>
              <If when={(currentPreview()?.conflictIds.length ?? 0) > 0}>
                <>
                  <Text testID="settings-transfer-history-conflicts" class="text-sm">
                    {t("settings.transfer.history.conflictList", {
                      ids: (currentPreview()?.conflictIds ?? []).join(", "),
                    })}
                  </Text>
                  <Switch
                    testID="settings-transfer-history-accept-conflicts"
                    label={t("settings.transfer.history.acceptConflicts")}
                    checked={acceptConflicts()}
                    onChange={(checked: boolean) => acceptConflicts.set(checked)}
                  />
                </>
              </If>
              <If when={(currentPreview()?.displaced.length ?? 0) > 0}>
                <>
                  <Text testID="settings-transfer-history-displaced" class="text-sm">
                    {t("settings.transfer.history.displacedList", {
                      items: (currentPreview()?.displaced ?? [])
                        .map((item) => item.preview)
                        .join(", "),
                    })}
                  </Text>
                  <Switch
                    testID="settings-transfer-history-accept-displacement"
                    label={t("settings.transfer.history.acceptDisplacement")}
                    checked={acceptDisplacement()}
                    onChange={(checked: boolean) => acceptDisplacement.set(checked)}
                  />
                </>
              </If>
            </>
          </If>
          <If when={historyErrorText().length > 0}>
            <Text testID="settings-transfer-history-error" class="text-sm text-destructive">
              {historyErrorText()}
            </Text>
          </If>
        </View>
      </AppDialog>
    </>
  );
}
