import { cleanup, setAccessibilityFocus, signal, Text, View, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { MenuItem as BaseMenuItem } from "nsh/base";
import { motion } from "../../components/motion";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { ConfirmDialog } from "../../components/ui/dialog";
import { Icon } from "../../components/ui/icon";
import { Menu, MenuSeparator } from "../../components/ui/menu";
import { Progress } from "../../components/ui/progress";
import { Switch } from "../../components/ui/switch";
import { embeddingChoices, type EmbeddingChoice } from "../models/embeddings";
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
  alignmentRemovalFailed,
  confirmAlignmentChoice,
  removeAlignmentModel,
  sentenceAlignmentChoice,
  sentenceAlignmentPaused,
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

interface EmbeddingGroup {
  channel: string;
  choices: EmbeddingChoice[];
}

function SemanticChoiceItem(props: {
  testID: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <BaseMenuItem
      testID={props.testID}
      checked={props.checked}
      disabled={props.disabled}
      role="menuitemradio"
      accessibilityLabel={props.label}
      onSelect={() => props.onSelect()}
      class={`group flex-row items-center justify-between gap-2.5 rounded px-3 py-2 hover:bg-accent focus:bg-accent active:bg-border checked:bg-brand-soft disabled:opacity-50 ${motion.navigationFeedback}`}
    >
      <Text class="min-w-0 flex-1 truncate text-sm text-popover-foreground group-checked:font-semibold group-checked:text-brand">
        {props.label}
      </Text>
      <View class="shrink-0 flex-row items-center gap-2">
        <If when={props.hint !== undefined}>
          <Text class="text-xs text-muted-foreground tabular-nums">{props.hint}</Text>
        </If>
        <Icon
          name="mdi:check"
          tone="brand"
          class="size-4 shrink-0 opacity-0 group-checked:opacity-100"
        />
      </View>
    </BaseMenuItem>
  );
}

/** The Quick Translate window area: its translation behaviors and alignment model. */
export function QuickTranslateWindowCard(props: {
  compact: boolean;
  platformOs: string;
  onManageModels?: () => void;
}) {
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
  const removeDialogOpen = signal(false);
  const openFolderFailed = signal(false);
  const menuWidth = signal(0);
  const local = () => !sentenceAlignmentPaused() && !sentenceAlignmentChoice();
  const selectedChoice = () => sentenceAlignmentChoice();
  const modelTitle = () => {
    const choice = selectedChoice();
    if (choice) return choice.name;
    if (sentenceAlignmentPaused()) return t("settings.quickTranslate.unavailableChoice");
    return t("settings.quickTranslate.alignmentModelName");
  };
  const modelSource = () => {
    const choice = selectedChoice();
    if (choice) return choice.channel;
    return t("settings.quickTranslate.builtInGroup");
  };
  const offlineOptionHint = () => {
    if (!available()) return undefined;
    if (modelStatus() === "ready") return t("settings.quickTranslate.alignmentModelDownloaded");
    if (alignmentModel.totalBytes() > 0) {
      return t("settings.quickTranslate.alignmentModelSize", {
        mb: formatModelMegabytes(alignmentModel.totalBytes()),
      });
    }
    return undefined;
  };
  const channelGroups = () => {
    const groups: EmbeddingGroup[] = [];
    for (const choice of embeddingChoices()) {
      const group = groups.find((item) => item.channel === choice.channel);
      if (group) group.choices.push(choice);
      else groups.push({ channel: choice.channel, choices: [choice] });
    }
    return groups;
  };
  const chooseChannel = (choice: EmbeddingChoice) => {
    const current = selectedChoice();
    if (current && current.id === choice.id && current.endpoint === choice.endpoint) return;
    void confirmAlignmentChoice({ ...choice });
  };
  const menuDisabled = () =>
    sentenceAlignmentSaving() || sentenceAlignmentPendingEnable() || isDownloading();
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

  const openModelFolder = async () => {
    openFolderFailed.set(false);
    let opened = false;
    try {
      opened = await SentenceAlignmentNative.openSemanticModelFolder();
    } catch {
      opened = false;
    }
    if (!opened) openFolderFailed.set(true);
  };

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
            (!sentenceAlignmentEnabled() &&
              (sentenceAlignmentPaused() || (local() && (!available() || isDownloading()))))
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
        <View class="gap-2.5 px-3 py-1.5">
          <View
            testID="settings-alignment-model"
            class={props.compact ? "gap-2" : "flex-row items-center justify-between gap-4"}
          >
            <Text class="shrink-0 text-sm font-medium text-card-foreground">
              {t("settings.quickTranslate.semanticModel")}
            </Text>
            <View
              class={props.compact ? "w-full min-w-0" : "min-w-0 flex-1 max-w-md"}
              onLayout={({ bounds }) => menuWidth.set(bounds.size.width)}
            >
              <Menu
                popupClass="max-h-96"
                popupStyle={menuWidth() > 0 ? { width: menuWidth() } : undefined}
                trigger={
                  <Button
                    testID="settings-alignment-choice"
                    variant="outline"
                    size="md"
                    class="w-full justify-between gap-2 overflow-hidden bg-surface-control px-3"
                    accessibilityLabel={`${t("settings.quickTranslate.semanticModel")}: ${modelTitle()}`}
                    disabled={menuDisabled()}
                  >
                    <Text
                      testID="settings-alignment-choice-title"
                      class={`min-w-0 flex-1 truncate text-sm font-medium ${
                        sentenceAlignmentPaused() ? "text-destructive-ink" : "text-foreground"
                      }`}
                    >
                      {modelTitle()}
                    </Text>
                    <View class="shrink-0 flex-row items-center gap-1.5 overflow-hidden">
                      <If when={!sentenceAlignmentPaused()}>
                        <Text
                          testID="settings-alignment-choice-source"
                          class="max-w-28 truncate text-xs text-muted-foreground"
                        >
                          {modelSource()}
                        </Text>
                      </If>
                      <View testID="settings-alignment-choice-chevron" class="shrink-0">
                        <Icon
                          name="mdi:chevron-down"
                          tone="muted-foreground"
                          class="size-4 shrink-0"
                        />
                      </View>
                    </View>
                  </Button>
                }
              >
                <Text class="px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground">
                  {t("settings.quickTranslate.builtInGroup")}
                </Text>
                <SemanticChoiceItem
                  testID="settings-alignment-option-local"
                  label={t("settings.quickTranslate.alignmentModelName")}
                  hint={offlineOptionHint()}
                  checked={local()}
                  disabled={!available()}
                  onSelect={() => {
                    if (available()) void confirmAlignmentChoice(null);
                  }}
                />
                <Each of={channelGroups()} key={(group) => group.channel}>
                  {(group) => (
                    <>
                      <Text class="px-3 pt-3 pb-1 text-xs font-semibold text-muted-foreground">
                        {group().channel}
                      </Text>
                      <Each of={group().choices} key={(item) => item.id}>
                        {(item) => (
                          <SemanticChoiceItem
                            testID={`settings-alignment-option-${item().id}`}
                            label={item().name}
                            checked={selectedChoice()?.id === item().id}
                            onSelect={() => chooseChannel(item())}
                          />
                        )}
                      </Each>
                    </>
                  )}
                </Each>
                <If when={props.onManageModels !== undefined}>
                  <>
                    <MenuSeparator class="my-1" />
                    <BaseMenuItem
                      testID="settings-alignment-manage-models"
                      accessibilityLabel={t("settings.quickTranslate.manageModels")}
                      onSelect={() => props.onManageModels?.()}
                      class={`mx-1 mb-1 flex-row items-center justify-center gap-1.5 rounded border border-border bg-surface-subtle px-3 py-2 hover:bg-accent focus:bg-accent active:bg-border ${motion.navigationFeedback}`}
                    >
                      <Text class="text-sm font-medium text-brand">
                        {t("settings.quickTranslate.manageModels")}
                      </Text>
                      <Icon name="mdi:arrow-right" tone="brand" class="size-3.5 shrink-0" />
                    </BaseMenuItem>
                  </>
                </If>
              </Menu>
            </View>
          </View>
          <If when={sentenceAlignmentPaused()}>
            <View
              testID="settings-alignment-status"
              class="flex-row items-center gap-2 rounded-lg border border-destructive bg-destructive/15 px-3.5 py-2.5"
            >
              <Icon name="alert-circle" tone="destructive-ink" class="size-3.5 shrink-0" />
              <Text role="alert" class="min-w-0 flex-1 text-xs text-destructive-ink">
                {t("settings.quickTranslate.alignmentPaused")}
              </Text>
            </View>
          </If>
          <If when={local() && unavailable()}>
            <View
              testID="settings-alignment-status"
              class="flex-row items-center gap-2 rounded-lg border border-border bg-surface-subtle px-3.5 py-2.5"
            >
              <Icon name="info" tone="muted-foreground" class="size-3.5 shrink-0" />
              <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
                {t("settings.quickTranslate.localOnly")}
              </Text>
            </View>
          </If>
          <If when={local() && available() && modelStatus() === "missing"}>
            <View
              testID="settings-alignment-status"
              class="flex-row items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle px-3.5 py-2.5"
            >
              <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
                <Text class="text-xs font-medium text-foreground">
                  {t("settings.quickTranslate.builtInGroup")}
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
              <Button
                testID="settings-alignment-download"
                variant="outline"
                size="sm"
                class="shrink-0"
                accessibilityLabel={t("settings.quickTranslate.downloadAlignmentModel")}
                onPress={() => void downloadAlignmentModel()}
              >
                <Icon name="mdi:download-outline" tone="foreground" class="size-3.5 shrink-0" />
                <Text class="text-sm font-medium text-foreground">
                  {t("settings.quickTranslate.downloadAlignmentModel")}
                </Text>
              </Button>
            </View>
          </If>
          <If when={local() && available() && isDownloading()}>
            <View
              testID="settings-alignment-status"
              class="flex-row items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle px-3.5 py-2.5"
            >
              <View class="min-w-0 flex-1 gap-1.5">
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
                      class="shrink-0 text-xs font-semibold text-card-foreground tabular-nums"
                    >
                      {`${alignmentModel.progress()}%`}
                    </Text>
                  </If>
                </View>
                <Progress
                  testID="settings-alignment-download-progress-bar"
                  size="sm"
                  value={alignmentModel.progress()}
                  indeterminate={isConnecting()}
                  accessibilityLabel={t("settings.quickTranslate.semanticModel")}
                />
              </View>
              <Button
                ref={(node) => {
                  downloadCancelNode = node;
                }}
                testID="settings-alignment-download-cancel"
                variant="outline"
                size="sm"
                class="shrink-0"
                label={t("common.cancel")}
                onPress={cancelAlignmentModelDownload}
              />
            </View>
          </If>
          <If when={local() && available() && modelStatus() === "error"}>
            <View
              testID="settings-alignment-status"
              class="flex-row items-center justify-between gap-3 rounded-lg border border-destructive bg-destructive/15 px-3.5 py-2.5"
            >
              <View class="min-w-0 flex-1 flex-row items-center gap-2">
                <Icon name="alert-circle" tone="destructive-ink" class="size-3.5 shrink-0" />
                <Text
                  testID="settings-alignment-download-error"
                  role="alert"
                  class="min-w-0 flex-1 text-xs text-destructive-ink"
                >
                  {t("settings.quickTranslate.alignmentModelDownloadFailed")}
                </Text>
              </View>
              <Button
                ref={(node) => {
                  downloadRetryNode = node;
                }}
                testID="settings-alignment-download-retry"
                variant="outline"
                size="sm"
                class="shrink-0"
                accessibilityLabel={t("common.retry")}
                onPress={() => void downloadAlignmentModel()}
              >
                <Icon name="mdi:refresh" tone="foreground" class="size-3.5 shrink-0" />
                <Text class="text-sm font-medium text-foreground">{t("common.retry")}</Text>
              </Button>
            </View>
          </If>
          <If when={local() && available() && modelStatus() === "ready"}>
            <View
              testID="settings-alignment-status"
              class="flex-row items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle px-3.5 py-2.5"
            >
              <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
                <Badge
                  testID="settings-alignment-model-downloaded"
                  tone="success"
                  icon="mdi:check"
                  label={t("settings.quickTranslate.alignmentModelDownloaded")}
                />
                <If when={showModelSize()}>
                  <Text
                    testID="settings-alignment-model-size"
                    class="text-xs text-muted-foreground tabular-nums"
                  >
                    {t("settings.quickTranslate.alignmentModelSize", {
                      mb: formatModelMegabytes(alignmentModel.totalBytes()),
                    })}
                  </Text>
                </If>
              </View>
              <View class="shrink-0 flex-row items-center gap-1">
                <Button
                  testID="settings-alignment-open-folder"
                  variant="ghost"
                  size="sm"
                  class="shrink-0"
                  accessibilityLabel={t("settings.quickTranslate.openModelFolder")}
                  onPress={() => void openModelFolder()}
                >
                  <Icon name="mdi:folder-outline" tone="foreground" class="size-3.5 shrink-0" />
                  <Text class="text-sm font-medium text-foreground">
                    {t("settings.quickTranslate.openModelFolder")}
                  </Text>
                </Button>
                <Button
                  testID="settings-alignment-remove"
                  variant="destructive-ghost"
                  size="sm"
                  class="shrink-0"
                  disabled={sentenceAlignmentSaving()}
                  accessibilityLabel={t("settings.quickTranslate.removeDownload")}
                  onPress={() => removeDialogOpen.set(true)}
                >
                  <Icon
                    name="mdi:delete-outline"
                    tone="destructive-ink"
                    class="size-3.5 shrink-0"
                  />
                  <Text class="text-sm font-medium text-destructive-ink">
                    {t("settings.quickTranslate.removeDownload")}
                  </Text>
                </Button>
              </View>
            </View>
          </If>
          <If when={openFolderFailed()}>
            <Text
              testID="settings-alignment-open-folder-error"
              role="alert"
              class="text-xs text-destructive-ink"
            >
              {t("settings.quickTranslate.openModelFolderFailed")}
            </Text>
          </If>
          <If when={alignmentRemovalFailed()}>
            <Text role="alert" class="text-xs text-destructive-ink">
              {t("settings.quickTranslate.removeFailed")}
            </Text>
          </If>
        </View>
      </Card>
      <ConfirmDialog
        testID="settings-alignment-remove-dialog"
        open={removeDialogOpen()}
        title={t("settings.quickTranslate.removeTitle")}
        description={t("settings.quickTranslate.removeDescription")}
        confirmLabel={t("settings.quickTranslate.removeModel")}
        confirmTestID="settings-alignment-remove-confirm"
        onOpenChange={(open) => removeDialogOpen.set(open)}
        onConfirm={() => {
          removeDialogOpen.set(false);
          void removeAlignmentModel();
        }}
      />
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
