import { signal, Text, View } from "nsh";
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
import { previewReplacement, type ReplacementPreview } from "../configuration/replacement";
import { stageConfigurationReplacement } from "../configuration/replacement-application";
import { undoCommittedConfigurationJournal } from "../configuration/recovery";
import { readConfiguration, type ConfigurationV1 } from "../configuration/snapshot";

const reader = { getItem: (key: string) => Storage.getItem(key) };
const registry = () => getIntegrationRegistry();

interface PendingConfigurationImport {
  payload: ConfigurationPayload;
  baseline: ConfigurationV1;
  preview: ReplacementPreview;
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

  const resetDialog = () => {
    dialog.set(null);
    password.set("");
    includeCredentials.set(false);
    pending.set(null);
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
      const preview = previewReplacement({
        current: current.value,
        next: inspected.payload.configuration,
        credentials: inspected.payload.credentials,
      });
      pending.set({ payload: inspected.payload, baseline: current.value, preview });
    } catch (caught) {
      fail(caught);
    } finally {
      busy.set(false);
    }
  };

  const confirmImport = async () => {
    const current = pending();
    if (current === null || busy()) return;
    busy.set(true);
    error.set("");
    try {
      const staged = await stageConfigurationReplacement({
        previous: current.baseline,
        next: current.payload.configuration,
        reader,
        registry: registry(),
        credentials: current.payload.credentials,
        approvalDigest: current.preview.digest,
      });
      resetDialog();
      notice.set(staged.status === "staged" ? "staged" : "unchanged");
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
    try {
      const result = await undoCommittedConfigurationJournal();
      if (result.status === "committed") notice.set("undone");
      else if (result.status === "blocked") error.set(result.code);
      else notice.set("undo_unavailable");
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
        </Card>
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
                disabled={busy()}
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
