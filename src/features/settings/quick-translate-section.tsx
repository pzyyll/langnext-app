import { cleanup, setAccessibilityFocus, signal, Text, View, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { ConfirmDialog } from "../../components/ui/dialog";
import { Icon } from "../../components/ui/icon";
import { Progress } from "../../components/ui/progress";
import { Switch } from "../../components/ui/switch";
import { SentenceAlignmentNative } from "langnext-native";
import { formatModelMegabytes } from "../../services/model-download";
import {
  autoTranslatePreference,
  markdownEnabledPreference,
  quickTranslatePreferencesError,
  saveQuickTranslatePopupState,
} from "../quick-translate/preferences";
import { alignmentModel, canUseLocalAlignment } from "../quick-translate/alignment-model";
import {
  cancelAlignmentModelDownload,
  confirmDownloadAndEnableSentenceAlignment,
  downloadAlignmentModel,
  selectSentenceAlignment,
  sentenceAlignmentEnabled,
  sentenceAlignmentPendingEnable,
  sentenceAlignmentPrepareFailed,
  sentenceAlignmentSaveFailed,
  sentenceAlignmentSaving,
} from "./quick-translate";

function focusTarget(node: ViewRef | null | undefined) {
  if (!node) return;
  node.focus();
  setAccessibilityFocus(node);
}

/** The Quick Translate window area: its translation behaviors and alignment model. */
export function QuickTranslateWindowCard(props: { compact: boolean; platformOs: string }) {
  const label = () => t("settings.quickTranslate.sentenceAlignment");
  const hint = () => t("settings.quickTranslate.alignmentHelp");
  const modelStatus = () => alignmentModel.status();
  const isDownloading = () => modelStatus() === "downloading";
  const isConnecting = () => isDownloading() && alignmentModel.downloadedBytes() === 0;
  const showModelSize = () => !isDownloading() && alignmentModel.totalBytes() > 0;
  const progressBytesLabel = () => {
    const total = alignmentModel.totalBytes();
    if (isConnecting() || total <= 0) {
      return t("settings.quickTranslate.alignmentModelConnecting");
    }
    return t("settings.quickTranslate.downloadingAlignmentModel", {
      downloaded: formatModelMegabytes(alignmentModel.downloadedBytes()),
      total: formatModelMegabytes(total),
    });
  };
  const downloadDialogOpen = signal(false);
  const runtime = signal<boolean | null>(null);
  // Apple Silicon links ONNX Runtime at build time; an Intel Mac loads the library
  // its bundle carries, so the row appears only once the library answers.
  const available = () => canUseLocalAlignment(props.platformOs) && runtime() === true;
  const unavailable = () => !canUseLocalAlignment(props.platformOs) || runtime() === false;
  let switchNode: ViewRef | null = null;
  let dialogCancelNode: ViewRef | null = null;
  let downloadCancelNode: ViewRef | null = null;
  let downloadRetryNode: ViewRef | null = null;
  let confirmedDownload = false;

  let mounted = true;
  cleanup(() => {
    mounted = false;
  });

  void (async () => {
    let present = false;
    try {
      present = await SentenceAlignmentNative.runtimeAvailable();
    } catch {
      present = false;
    }
    if (!mounted) return;
    runtime.set(present);
    if (available() && modelStatus() === "checking") void alignmentModel.checkInstalled();
  })();

  const handleSwitchChange = async (checked: boolean) => {
    if (!checked) {
      await selectSentenceAlignment(false);
      return;
    }
    const result = await selectSentenceAlignment(true);
    if (result === "needs-download") {
      downloadDialogOpen.set(true);
    }
  };

  return (
    <>
      <Card
        testID="settings-translation-window-card"
        class={props.compact ? "gap-2 p-2" : "gap-2 p-3"}
      >
        <SectionHeading title={t("settings.translation.windowTitle")} class="px-3 pt-1 pb-1" />
        <Switch
          testID="settings-auto-translate-switch"
          labelTestID="settings-auto-translate-label"
          label={t("settings.translation.autoTranslate")}
          tooltip={t("settings.translation.autoTranslateHelp")}
          checked={autoTranslatePreference()}
          onChange={(checked) => void saveQuickTranslatePopupState({ autoTranslate: checked })}
        />
        <View class="mx-3 h-px bg-border" />
        <Switch
          testID="settings-markdown-switch"
          labelTestID="settings-markdown-label"
          label={t("settings.translation.markdown")}
          tooltip={t("settings.translation.markdownHelp")}
          checked={markdownEnabledPreference()}
          onChange={(checked) => void saveQuickTranslatePopupState({ markdownEnabled: checked })}
        />
        <If when={quickTranslatePreferencesError() !== null}>
          <Text
            testID="settings-translation-preferences-error"
            role="alert"
            class="px-3 pb-1 text-sm text-destructive-ink"
          >
            {quickTranslatePreferencesError() ?? ""}
          </Text>
        </If>
        <If when={available()}>
          <>
            <View class="mx-3 h-px bg-border" />
            <Switch
              ref={(node) => {
                switchNode = node;
              }}
              testID="settings-sentence-alignment-switch"
              labelTestID="settings-sentence-alignment-label"
              label={label()}
              tooltip={hint()}
              checked={sentenceAlignmentEnabled()}
              disabled={
                sentenceAlignmentSaving() ||
                sentenceAlignmentPendingEnable() ||
                (!sentenceAlignmentEnabled() && modelStatus() === "downloading")
              }
              onChange={(checked) => void handleSwitchChange(checked)}
            />
            <If when={sentenceAlignmentPrepareFailed()}>
              <Text
                testID="settings-alignment-prepare-error"
                role="alert"
                class="px-3 pb-1 text-sm text-destructive-ink"
              >
                {t("settings.quickTranslate.alignmentPrepareFailed")}
              </Text>
            </If>
            <If when={sentenceAlignmentSaveFailed()}>
              <Text role="alert" class="px-3 pb-1 text-sm text-destructive-ink">
                {t("settings.quickTranslate.alignmentSaveError")}
              </Text>
            </If>
            <View class="mx-3 h-px bg-border" />
            <View class="gap-2.5 px-3 py-2">
              <View
                testID="settings-alignment-model"
                class="flex-row items-center justify-between gap-4"
              >
                <View class="min-w-0 flex-1 gap-0.5">
                  <Text class="text-sm font-medium text-card-foreground">
                    {t("settings.quickTranslate.semanticModel")}
                  </Text>
                  <View class="flex-row flex-wrap items-center gap-1.5">
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.quickTranslate.alignmentModelName")}
                    </Text>
                    <If when={showModelSize()}>
                      <>
                        <Text class="text-xs text-muted-foreground/60">·</Text>
                        <Text
                          testID="settings-alignment-model-size"
                          class="text-xs text-muted-foreground tabular-nums"
                        >
                          {t("settings.quickTranslate.alignmentModelSize", {
                            mb: formatModelMegabytes(alignmentModel.totalBytes()),
                          })}
                        </Text>
                      </>
                    </If>
                  </View>
                </View>
                <If when={modelStatus() === "ready"}>
                  <Badge
                    testID="settings-alignment-model-downloaded"
                    tone="success"
                    icon="mdi:check"
                    label={t("settings.quickTranslate.alignmentModelDownloaded")}
                  />
                </If>
                <If when={modelStatus() === "missing"}>
                  <Button
                    testID="settings-alignment-download"
                    variant="outline"
                    size="sm"
                    accessibilityLabel={t("settings.quickTranslate.downloadAlignmentModel")}
                    onPress={() => void downloadAlignmentModel()}
                  >
                    <Icon name="mdi:download-outline" tone="foreground" class="size-3.5 shrink-0" />
                    <Text class="text-sm font-medium text-foreground">
                      {t("settings.quickTranslate.downloadAlignmentModel")}
                    </Text>
                  </Button>
                </If>
                <If when={isDownloading()}>
                  <Button
                    ref={(node) => {
                      downloadCancelNode = node;
                    }}
                    testID="settings-alignment-download-cancel"
                    variant="outline"
                    size="sm"
                    label={t("common.cancel")}
                    onPress={cancelAlignmentModelDownload}
                  />
                </If>
                <If when={modelStatus() === "error"}>
                  <Button
                    ref={(node) => {
                      downloadRetryNode = node;
                    }}
                    testID="settings-alignment-download-retry"
                    variant="outline"
                    size="sm"
                    accessibilityLabel={t("common.retry")}
                    onPress={() => void downloadAlignmentModel()}
                  >
                    <Icon name="mdi:refresh" tone="foreground" class="size-3.5 shrink-0" />
                    <Text class="text-sm font-medium text-foreground">{t("common.retry")}</Text>
                  </Button>
                </If>
              </View>
              <If when={isDownloading()}>
                <Progress
                  testID="settings-alignment-download-progress-bar"
                  size="sm"
                  value={alignmentModel.progress()}
                  indeterminate={isConnecting()}
                  accessibilityLabel={t("settings.quickTranslate.semanticModel")}
                >
                  <View class="flex-row items-center justify-between gap-3">
                    <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
                      <Text
                        testID="settings-alignment-download-progress"
                        class="text-xs text-muted-foreground tabular-nums"
                      >
                        {progressBytesLabel()}
                      </Text>
                      <If when={sentenceAlignmentPendingEnable()}>
                        <>
                          <Text class="text-xs text-muted-foreground/60">·</Text>
                          <Text
                            testID="settings-alignment-pending-enable"
                            class="text-xs text-muted-foreground"
                          >
                            {t("settings.quickTranslate.alignmentPendingEnable")}
                          </Text>
                        </>
                      </If>
                    </View>
                    <If when={!isConnecting()}>
                      <Text
                        testID="settings-alignment-download-percent"
                        class="shrink-0 text-xs font-medium text-card-foreground tabular-nums"
                      >
                        {`${alignmentModel.progress()}%`}
                      </Text>
                    </If>
                  </View>
                </Progress>
              </If>
              <If when={modelStatus() === "error"}>
                <View class="flex-row items-center gap-1.5">
                  <Icon name="alert-circle" tone="destructive-ink" class="size-3.5 shrink-0" />
                  <Text
                    testID="settings-alignment-download-error"
                    role="alert"
                    class="min-w-0 flex-1 text-xs text-destructive-ink"
                  >
                    {t("settings.quickTranslate.alignmentModelDownloadFailed")}
                  </Text>
                </View>
              </If>
            </View>
          </>
        </If>
        <If when={unavailable()}>
          <Text class="px-3 py-2 text-sm text-muted-foreground">
            {t("settings.quickTranslate.localOnly")}
          </Text>
        </If>
      </Card>
      <ConfirmDialog
        testID="settings-alignment-download-dialog"
        open={downloadDialogOpen()}
        title={t("settings.quickTranslate.alignmentDownloadTitle")}
        description={t("settings.quickTranslate.alignmentDownloadDescription")}
        confirmLabel={t("settings.quickTranslate.downloadAndEnable")}
        cancelLabel={t("common.cancel")}
        confirmVariant="primary"
        cancelTestID="settings-alignment-download-cancel-dialog"
        confirmTestID="settings-alignment-download-confirm"
        cancelRef={(node) => {
          dialogCancelNode = node;
        }}
        onOpen={() => {
          focusTarget(dialogCancelNode);
        }}
        onClose={() => {
          const confirmed = confirmedDownload;
          confirmedDownload = false;
          if (!confirmed) {
            focusTarget(switchNode);
            return;
          }
          if (modelStatus() === "downloading") {
            focusTarget(downloadCancelNode ?? switchNode);
          } else if (modelStatus() === "error") {
            focusTarget(downloadRetryNode ?? switchNode);
          } else {
            focusTarget(switchNode);
          }
        }}
        onConfirm={() => {
          confirmedDownload = true;
          downloadDialogOpen.set(false);
          void confirmDownloadAndEnableSentenceAlignment();
        }}
        onOpenChange={(open) => {
          downloadDialogOpen.set(open);
        }}
      />
    </>
  );
}
