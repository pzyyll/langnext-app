import { Clipboard, Image, platform, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import {
  contentBodyClass,
  contentHeaderClass,
  isCompactPageLayout,
} from "../../components/layout/page-surface";
import { motion } from "../../components/motion";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Icon } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { Progress } from "../../components/ui/progress";
import { Select } from "../../components/ui/select";
import { toast } from "../../components/ui/toast";
import {
  AUTO_LANGUAGE,
  getLanguageLabel,
  getTargetLanguageLabel,
  LANGUAGE_IDS,
  type SourceLanguageId,
  type TargetLanguageId,
} from "../../framework/languages";
import type { createImageFiles, ImageFileFailure } from "../../platform/image-files";
import { presetsStore } from "../presets/store";
import { imageHistory } from "./platform";
import type { ImageHistoryEntry } from "./history";
import { ImageHistorySection } from "./history-section";
import type { ImageSession, ImageSessionFailure, ImageSessionView } from "./session";
import { isPasteShortcut } from "./shortcuts";

type ImageFiles = Pick<
  ReturnType<typeof createImageFiles>,
  "open" | "acceptDrop" | "paste" | "save"
>;

interface ImageTranslationPageProps {
  view: ImageSessionView;
  session: ImageSession;
  files: ImageFiles;
  onOpenOcrSettings: () => void;
  onOpenPresets: () => void;
}

function imageDataUrl(bytes: Uint8Array, format: string): string {
  const media = format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";
  return `data:${media};base64,${Buffer.from(bytes).toString("base64")}`;
}

function fileFailureLabel(failure: ImageFileFailure): string | null {
  switch (failure) {
    case "cancelled":
      return null;
    case "empty":
    case "corrupt":
      return t("imageTranslation.failures.file");
    case "tooLarge":
    case "workingTooLarge":
      return t("imageTranslation.failures.fileTooLarge");
    case "animated":
      return t("imageTranslation.failures.animated");
    case "unsupported":
      return t("imageTranslation.failures.unsupported");
    case "multiple":
      return t("imageTranslation.failures.multiple");
    case "noImage":
      return t("imageTranslation.failures.noClipboardImage");
    case "link":
    case "directory":
    case "failed":
    case "exists":
      return t("imageTranslation.failures.file");
  }
}

/** The page owns the copy for failures whose step reported none. */
function failureMessage(view: ImageSessionView): string | null {
  if (view.detail !== null) return view.detail;
  switch (view.failure) {
    case "ocr":
      return t("imageTranslation.failures.noOcr");
    case "ocr-mode":
      return t("imageTranslation.failures.positionMode");
    case "preset":
      return t("imageTranslation.failures.noPreset");
    case "language":
      return t("imageTranslation.failures.language");
    case "no-text":
      return t("imageTranslation.failures.noText");
    case "ocr-failed":
      return t("imageTranslation.failures.ocr");
    case "translate-failed":
      return t("imageTranslation.failures.translate");
    case "compose-failed":
      return t("imageTranslation.failures.compose");
    case "compose-unfittable":
      return t("imageTranslation.failures.composeUnfittable");
    case "compose-invalid":
      return t("imageTranslation.failures.composeInvalid");
    case "file":
      return t("imageTranslation.failures.file");
    case "cancelled":
      return t("imageTranslation.failures.cancelled");
    default:
      return null;
  }
}

function stageLabel(stage: ImageSessionView["stage"]): string | null {
  switch (stage) {
    case "recognize":
      return t("imageTranslation.steps.recognize");
    case "translate":
      return t("imageTranslation.steps.translate");
    case "compose":
      return t("imageTranslation.steps.compose");
    default:
      return null;
  }
}

function phaseLabel(phase: ImageSessionView["phase"]): string | null {
  switch (phase) {
    case "recognizing":
      return t("imageTranslation.phases.recognizing");
    case "translating":
      return t("imageTranslation.phases.translating");
    case "composing":
      return t("imageTranslation.phases.composing");
    case "complete":
      return t("imageTranslation.phases.complete");
    case "failed":
      return t("imageTranslation.phases.failed");
    default:
      return null;
  }
}

function phaseTone(phase: ImageSessionView["phase"]) {
  if (phase === "complete") return "success" as const;
  if (phase === "failed") return "destructive" as const;
  return "primary" as const;
}

function settingsFailure(failure: ImageSessionFailure | null): boolean {
  return failure === "ocr" || failure === "ocr-mode";
}
/** Images: import one still image, recognize its lines, and compare both results. */
export function ImageTranslationPage(props: ImageTranslationPageProps) {
  const compact = isCompactPageLayout;
  const dragging = signal(false);
  const fileError = signal<string | null>(null);
  const saving = signal(false);
  const resultReady = signal(false);
  const history = imageHistory();
  let choosing = false;
  let rootRef: ViewRef | null = null;

  void history.load();

  const phase = () => props.view.phase;
  const locked = () =>
    phase() === "recognizing" || phase() === "translating" || phase() === "composing";
  const hasImage = () => props.view.image !== null;
  const complete = () => phase() === "complete" && props.view.comparison !== null;
  const busyStage = () => phaseLabel(phase());

  const focusRoot = () => {
    // The page keeps the keyboard so Ctrl/Cmd+V works after a picker or menu closes.
    setTimeout(() => rootRef?.focus(), 0);
  };

  const eligiblePresets = () => presetsStore.records().filter((preset) => preset.enabled);

  const activePresetId = () => {
    const list = eligiblePresets();
    if (list.length === 0) return null;
    if (props.view.presetId && list.some((item) => item.id === props.view.presetId)) {
      return props.view.presetId;
    }
    return list[0]!.id;
  };

  const detectedSource = () => props.view.detectedSourceLanguage;

  const sourceDisplayLabel = () => {
    if (props.view.sourceLanguage !== AUTO_LANGUAGE) {
      return getLanguageLabel(props.view.sourceLanguage);
    }
    const detected = detectedSource();
    if (detected !== null) {
      return t("quickTranslate.autoDetectDetected", { language: getLanguageLabel(detected) });
    }
    if (locked()) return t("quickTranslate.detectingLanguage");
    return getLanguageLabel(AUTO_LANGUAGE);
  };

  const sourceItems = () => [
    { value: AUTO_LANGUAGE, title: getLanguageLabel(AUTO_LANGUAGE) },
    ...LANGUAGE_IDS.map((id) => ({ value: id, title: getLanguageLabel(id) })),
  ];

  const targetItems = () => [
    { value: AUTO_LANGUAGE, title: getTargetLanguageLabel(AUTO_LANGUAGE) },
    ...LANGUAGE_IDS.map((id) => ({ value: id, title: getLanguageLabel(id) })),
  ];

  const canStart = () => hasImage() && !locked();

  const acceptImage = (input: Parameters<ImageSession["select"]>[0]) => {
    fileError.set(null);
    resultReady.set(false);
    props.session.select(input);
    focusRoot();
  };

  const handleChoose = async () => {
    if (choosing || locked()) return;
    choosing = true;
    try {
      const result = await props.files.open();
      if (result.ok) {
        acceptImage({
          name: result.name,
          bytes: result.bytes,
          format: result.format,
          width: result.width,
          height: result.height,
          png: result.png,
          sourcePath: result.sourcePath,
        });
      } else {
        const message = fileFailureLabel(result.reason);
        if (message) fileError.set(message);
      }
    } finally {
      choosing = false;
      focusRoot();
    }
  };

  const handlePaste = async () => {
    if (locked()) return;
    const result = await props.files.paste();
    if (result.ok) {
      acceptImage({
        name: result.name,
        bytes: result.bytes,
        format: result.format,
        width: result.width,
        height: result.height,
        png: result.png,
        sourcePath: result.sourcePath,
      });
    } else {
      const message = fileFailureLabel(result.reason);
      if (message) fileError.set(message);
    }
    focusRoot();
  };

  const handleDrop = async (event: {
    uris: string[];
    links: string[];
    files: readonly {
      file: File | null;
      name: string;
      type: string;
      size: number;
      status: "read" | "tooLarge";
    }[];
  }) => {
    if (locked()) return;
    const result = await props.files.acceptDrop({
      uris: event.uris,
      links: event.links,
      files: event.files.map((item) => ({
        file: item.file,
        name: item.name,
        type: item.type,
        size: item.size,
        status: item.status,
      })),
    });
    if (!result.ok) {
      const message = fileFailureLabel(result.reason);
      if (message) fileError.set(message);
      return;
    }
    acceptImage({
      name: result.name,
      bytes: result.bytes,
      format: result.format,
      width: result.width,
      height: result.height,
      png: result.png,
      sourcePath: null,
    });
  };

  const copyText = async (text: string) => {
    if (text.trim().length === 0) return;
    try {
      await Clipboard.writeText(text);
      toast.success(t("imageTranslation.copied"));
    } catch {
      toast.error(t("imageTranslation.copyFailed"));
    }
  };

  const saveCopy = async () => {
    const comparison = props.view.comparison;
    const image = props.view.image;
    const targetLanguage = props.view.resolvedTargetLanguage;
    if (saving() || comparison === null || image === null || targetLanguage === null) return;
    saving.set(true);
    try {
      const result = await props.files.save({
        name: image.name,
        bytes: comparison.bytes,
        sourcePath: image.sourcePath,
        targetLanguage,
      });
      if (result.ok) toast.success(t("imageTranslation.savedCopy"));
      else if (result.reason === "exists") toast.error(t("imageTranslation.saveExists"));
      else if (result.reason === "failed") toast.error(t("imageTranslation.saveFailed"));
    } finally {
      saving.set(false);
      focusRoot();
    }
  };

  const openHistoryEntry = async (entry: ImageHistoryEntry) => {
    const comparison = await history.open(entry.id);
    if (comparison === null) {
      toast.error(t("imageTranslation.history.unavailable"));
      return;
    }
    fileError.set(null);
    resultReady.set(false);
    props.session.restore({
      image: {
        name: comparison.entry.fileName,
        bytes: comparison.imageBytes,
        format: comparison.entry.format,
        width: comparison.entry.width,
        height: comparison.entry.height,
        png: comparison.imageBytes,
        sourcePath: null,
      },
      comparison: {
        bytes: comparison.resultBytes,
        format: comparison.entry.format,
        width: comparison.entry.width,
        height: comparison.entry.height,
      },
      ocrLabel: comparison.entry.ocrChannelLabel,
      presetId: comparison.entry.presetId,
      presetName: comparison.entry.presetName,
      sourceLanguage: comparison.entry.sourceLanguage,
      targetLanguage: comparison.entry.targetLanguage,
      sourceText: comparison.entry.sourceText,
      targetText: comparison.entry.targetText,
    });
    focusRoot();
  };

  const handleKeyDown = (event: {
    key: string;
    modifiers: { control: boolean; platform: boolean };
    defaultPrevented: boolean;
  }) => {
    if (!isPasteShortcut(event)) return;
    void handlePaste();
  };

  const pasteShortcut = () =>
    platform.os === "macos"
      ? t("imageTranslation.pasteShortcutMacos")
      : t("imageTranslation.pasteShortcut");
  return (
    <View
      testID="image-page"
      class="min-w-0 flex-1 bg-background"
      focusable
      ref={(node) => {
        rootRef = node ?? null;
        if (node) focusRoot();
      }}
      onKeyDown={(event) => handleKeyDown(event)}
    >
      <View class="shrink-0">
        <View
          testID="image-page-header"
          class={contentHeaderClass(compact(), undefined, "max-w-5xl")}
        >
          <Text role="header" class="truncate text-lg font-semibold text-foreground">
            {t("imageTranslation.title")}
          </Text>
        </View>
      </View>

      <Scroll class="min-h-0 flex-1">
        <View class={contentBodyClass(compact(), "gap-5", "max-w-5xl")}>
          <View class="flex-row flex-wrap items-center justify-between gap-3">
            <View class="flex-row flex-wrap items-center gap-2.5">
              <If
                when={props.view.selectedOcrLabel !== null}
                else={
                  <Button
                    testID="image-ocr-setup"
                    variant="outline"
                    size="sm"
                    accessibilityLabel={t("imageTranslation.setup.openOcr")}
                    onPress={() => props.onOpenOcrSettings()}
                  >
                    <Icon name="mdi:ocr" tone="warning" class="size-4 shrink-0" />
                    <Text class="text-sm font-medium text-warning">
                      {t("imageTranslation.setup.openOcr")}
                    </Text>
                  </Button>
                }
              >
                <Button
                  testID="image-ocr"
                  variant="outline"
                  size="sm"
                  disabled={locked()}
                  tooltip={t("imageTranslation.setup.openOcr")}
                  accessibilityLabel={props.view.selectedOcrLabel ?? ""}
                  onPress={() => props.onOpenOcrSettings()}
                >
                  <Icon name="mdi:ocr" tone="brand" class="size-4 shrink-0" />
                  <Text class="truncate text-sm font-medium text-foreground">
                    {props.view.selectedOcrLabel ?? ""}
                  </Text>
                </Button>
              </If>

              <If
                when={eligiblePresets().length > 0}
                else={
                  <Button
                    testID="image-open-presets"
                    variant="outline"
                    size="sm"
                    accessibilityLabel={t("imageTranslation.setup.openPresets")}
                    onPress={() => props.onOpenPresets()}
                  >
                    <Icon name="mdi:tune-variant" tone="warning" class="size-4 shrink-0" />
                    <Text class="text-sm font-medium text-warning">
                      {t("imageTranslation.setup.openPresets")}
                    </Text>
                  </Button>
                }
              >
                <Select
                  testID="image-preset"
                  size="sm"
                  accessibilityLabel={t("imageTranslation.preset")}
                  placeholder={t("imageTranslation.preset")}
                  leading={
                    <Icon name="mdi:translate" tone="muted-foreground" class="size-4 shrink-0" />
                  }
                  items={eligiblePresets().map((preset) => ({
                    value: preset.id,
                    title: preset.name,
                  }))}
                  value={activePresetId()}
                  disabled={locked()}
                  labelTooltip
                  onChange={(value) => {
                    if (value) props.session.setPreset(value);
                  }}
                />
              </If>
            </View>

            <View
              testID="image-language-bar"
              class="flex-row items-center rounded-lg border border-border bg-card px-1.5 py-1 shadow-control"
            >
              <Select
                testID="image-source"
                variant="ghost-chip"
                size="sm"
                labelTooltip
                accessibilityLabel={t("imageTranslation.source")}
                items={sourceItems()}
                value={props.view.sourceLanguage}
                displayLabel={sourceDisplayLabel()}
                labelClass="font-medium text-foreground"
                disabled={locked()}
                onChange={(value) => {
                  if (value === AUTO_LANGUAGE || LANGUAGE_IDS.includes(value as never)) {
                    props.session.setSource(value as SourceLanguageId);
                  }
                }}
              />
              <Icon name="mdi:arrow-right" tone="muted-foreground" class="size-3.5 shrink-0" />
              <Select
                testID="image-target"
                variant="ghost-chip"
                size="sm"
                align="end"
                labelTooltip
                accessibilityLabel={t("imageTranslation.target")}
                items={targetItems()}
                value={props.view.targetLanguage}
                labelClass="font-medium text-foreground"
                disabled={locked()}
                onChange={(value) => {
                  if (value === AUTO_LANGUAGE || LANGUAGE_IDS.includes(value as never)) {
                    props.session.setTarget(value as TargetLanguageId);
                  }
                }}
              />
            </View>
          </View>

          <Card testID="image-card" class="gap-0 overflow-hidden p-0">
            <View class="gap-3 p-4">
              <View
                testID="image-drop"
                onFileDragEnter={() => {
                  if (!locked()) dragging.set(true);
                }}
                onFileDragLeave={() => dragging.set(false)}
                onFileDrop={(event) => {
                  dragging.set(false);
                  void handleDrop(event);
                }}
                class={`${motion.navigationFeedback} ${
                  dragging() && !locked()
                    ? "rounded-xl border border-brand bg-brand-soft"
                    : "rounded-xl border border-dashed border-border bg-surface-subtle"
                } ${hasImage() ? "p-3" : "min-h-60 items-center justify-center gap-4 px-6 py-8"}`}
              >
                <If
                  when={hasImage()}
                  else={
                    <View class="w-full items-center justify-center gap-4">
                      <View class="size-12 items-center justify-center rounded-xl border border-border bg-card shadow-control">
                        <Icon name="mdi:image-outline" tone="brand" class="size-6" />
                      </View>
                      <View class="items-center gap-1">
                        <Text class="text-center text-base font-semibold text-foreground">
                          {dragging()
                            ? t("imageTranslation.dropHint")
                            : t("imageTranslation.empty")}
                        </Text>
                        <Text class="text-center text-xs text-muted-foreground">
                          {t("imageTranslation.emptySub")}
                        </Text>
                      </View>
                      <View class="flex-row flex-wrap items-center justify-center gap-2">
                        <Button
                          testID="image-open"
                          variant="primary"
                          size="md"
                          accessibilityLabel={t("imageTranslation.open")}
                          onPress={() => void handleChoose()}
                        >
                          <Icon
                            name="mdi:folder-outline"
                            tone="primary-foreground"
                            class="size-4 shrink-0"
                          />
                          <Text class="text-sm font-medium text-primary-foreground">
                            {t("imageTranslation.open")}
                          </Text>
                        </Button>
                        <Button
                          testID="image-paste"
                          variant="outline"
                          size="md"
                          accessibilityLabel={t("imageTranslation.paste")}
                          onPress={() => void handlePaste()}
                        >
                          <Icon name="mdi:content-copy" tone="brand" class="size-4 shrink-0" />
                          <Text class="text-sm font-medium text-foreground">
                            {t("imageTranslation.paste")}
                          </Text>
                        </Button>
                      </View>
                      <Text testID="image-paste-shortcut" class="text-xs text-muted-foreground">
                        {pasteShortcut()}
                      </Text>
                    </View>
                  }
                >
                  <View
                    testID="image-file-strip"
                    class={`flex-row items-center gap-3 ${motion.popup}`}
                  >
                    <View class="size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft">
                      <Icon name="mdi:image-outline" tone="brand" class="size-5" />
                    </View>
                    <View class="min-w-0 flex-1 gap-0.5">
                      <Text
                        testID="image-file-name"
                        class="truncate text-sm font-medium text-foreground"
                      >
                        {props.view.image?.name ?? ""}
                      </Text>
                      <Text class="text-xs tabular-nums text-muted-foreground">
                        {t("imageTranslation.dimensions", {
                          width: props.view.image?.width ?? 0,
                          height: props.view.image?.height ?? 0,
                        })}
                      </Text>
                    </View>
                    <If when={phaseLabel(phase()) !== null}>
                      <Badge label={phaseLabel(phase()) ?? ""} tone={phaseTone(phase())} pill />
                    </If>
                    <If when={!locked()}>
                      <Button
                        testID="image-discard"
                        variant="ghost"
                        size="sm"
                        label={t("imageTranslation.another")}
                        onPress={() => {
                          fileError.set(null);
                          resultReady.set(false);
                          props.session.discard();
                          focusRoot();
                        }}
                      />
                    </If>
                  </View>
                </If>
              </View>

              <If when={fileError() !== null}>
                <InlineNotice
                  testID="image-file-error"
                  tone="destructive"
                  message={fileError() ?? ""}
                  onDismiss={() => fileError.set(null)}
                />
              </If>

              <If when={locked() && hasImage()}>
                <View testID="image-processing" class="gap-3">
                  <View class="items-center gap-2 rounded-xl border border-border bg-surface-subtle p-3">
                    <Image
                      testID="image-original"
                      src={imageDataUrl(props.view.image!.bytes, props.view.image!.format)}
                      class="h-56 w-full object-contain"
                    />
                  </View>
                  <View class="w-full max-w-sm items-center gap-2">
                    <Progress
                      testID="image-progress"
                      indeterminate
                      accessibilityLabel={busyStage() ?? ""}
                    />
                    <Text testID="image-stage" class="text-xs text-muted-foreground">
                      {busyStage() ?? ""}
                    </Text>
                  </View>
                  <View class="flex-row justify-center">
                    <Button
                      testID="image-cancel"
                      variant="outline"
                      size="sm"
                      label={t("imageTranslation.cancel")}
                      onPress={() => props.session.cancel()}
                    />
                  </View>
                </View>
              </If>
              <If when={complete()}>
                <View testID="image-compare" class="flex-row flex-wrap gap-3">
                  <View
                    class={`flex-1 ${compact() ? "min-w-64" : "min-w-72"} gap-2 rounded-xl border border-border bg-surface-subtle p-3`}
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs font-medium text-muted-foreground">
                        {t("imageTranslation.source")}
                      </Text>
                      <Text class="text-xs tabular-nums text-muted-foreground">
                        {t("imageTranslation.dimensions", {
                          width: props.view.image?.width ?? 0,
                          height: props.view.image?.height ?? 0,
                        })}
                      </Text>
                    </View>
                    <Image
                      testID="image-original-preview"
                      src={imageDataUrl(props.view.image!.bytes, props.view.image!.format)}
                      class="h-64 w-full rounded-lg object-contain"
                    />
                    <Button
                      testID="image-copy-original"
                      variant="outline"
                      size="sm"
                      disabled={props.view.sourceText.trim().length === 0}
                      accessibilityLabel={t("imageTranslation.copyOriginal")}
                      onPress={() => void copyText(props.view.sourceText)}
                    >
                      <Icon name="mdi:content-copy" tone="foreground" class="size-3.5 shrink-0" />
                      <Text class="text-sm font-medium text-foreground">
                        {t("imageTranslation.copyOriginal")}
                      </Text>
                    </Button>
                  </View>

                  <View
                    class={`flex-1 ${compact() ? "min-w-64" : "min-w-72"} gap-2 rounded-xl border border-border bg-surface-subtle p-3`}
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs font-medium text-muted-foreground">
                        {t("imageTranslation.target")}
                      </Text>
                      <Badge label={t("imageTranslation.phases.complete")} tone="success" pill />
                    </View>
                    <Image
                      testID="image-result-preview"
                      src={imageDataUrl(
                        props.view.comparison!.bytes,
                        props.view.comparison!.format,
                      )}
                      onLoad={() => resultReady.set(true)}
                      class={`h-64 w-full rounded-lg object-contain ${motion.avatarImage} ${
                        resultReady() ? "opacity-100" : "opacity-0"
                      }`}
                    />
                    <View class="flex-row flex-wrap items-center gap-2">
                      <Button
                        testID="image-copy-translated"
                        variant="outline"
                        size="sm"
                        disabled={props.view.targetText.trim().length === 0}
                        accessibilityLabel={t("imageTranslation.copyTranslated")}
                        onPress={() => void copyText(props.view.targetText)}
                      >
                        <Icon name="mdi:content-copy" tone="foreground" class="size-3.5 shrink-0" />
                        <Text class="text-sm font-medium text-foreground">
                          {t("imageTranslation.copyTranslated")}
                        </Text>
                      </Button>
                      <Button
                        testID="image-save-copy"
                        variant="primary"
                        size="sm"
                        disabled={saving()}
                        accessibilityLabel={t("imageTranslation.saveCopy")}
                        onPress={() => void saveCopy()}
                      >
                        <Icon
                          name="mdi:download-outline"
                          tone="primary-foreground"
                          class="size-3.5 shrink-0"
                        />
                        <Text class="text-sm font-medium text-primary-foreground">
                          {t("imageTranslation.saveCopy")}
                        </Text>
                      </Button>
                    </View>
                  </View>
                </View>
              </If>

              <If when={phase() === "failed" && props.view.image !== null}>
                <View testID="image-failure" class="gap-2">
                  <View class="flex-row items-center gap-2">
                    <If when={stageLabel(props.view.stage) !== null}>
                      <Badge label={stageLabel(props.view.stage) ?? ""} tone="destructive" pill />
                    </If>
                    <Text class="min-w-0 flex-1 text-sm text-foreground">
                      {failureMessage(props.view) ?? ""}
                    </Text>
                  </View>
                  <View class="flex-row flex-wrap items-center gap-2">
                    <If when={settingsFailure(props.view.failure)}>
                      <Button
                        testID="image-open-ocr-settings"
                        variant="outline"
                        size="sm"
                        accessibilityLabel={t("imageTranslation.setup.openOcr")}
                        onPress={() => props.onOpenOcrSettings()}
                      >
                        <Icon name="mdi:ocr" tone="foreground" class="size-3.5 shrink-0" />
                        <Text class="text-sm font-medium text-foreground">
                          {t("imageTranslation.setup.openOcr")}
                        </Text>
                      </Button>
                    </If>
                    <If when={props.view.failure === "preset"}>
                      <Button
                        testID="image-open-presets-failure"
                        variant="outline"
                        size="sm"
                        accessibilityLabel={t("imageTranslation.setup.openPresets")}
                        onPress={() => props.onOpenPresets()}
                      >
                        <Icon name="mdi:tune-variant" tone="foreground" class="size-3.5 shrink-0" />
                        <Text class="text-sm font-medium text-foreground">
                          {t("imageTranslation.setup.openPresets")}
                        </Text>
                      </Button>
                    </If>
                    <Button
                      testID="image-retry"
                      variant="primary"
                      size="sm"
                      accessibilityLabel={t("imageTranslation.retry")}
                      onPress={() => void props.session.start()}
                    >
                      <Icon
                        name="mdi:refresh"
                        tone="primary-foreground"
                        class="size-3.5 shrink-0"
                      />
                      <Text class="text-sm font-medium text-primary-foreground">
                        {t("imageTranslation.retry")}
                      </Text>
                    </Button>
                  </View>
                </View>
              </If>

              <If when={props.view.historyFailed}>
                <InlineNotice
                  testID="image-history-failed"
                  tone="warning"
                  message={t("imageTranslation.failures.history")}
                />
              </If>
            </View>

            <View class="flex-row flex-wrap items-center justify-between gap-3 border-t border-border bg-card px-5 py-3.5">
              <View class="min-w-0 flex-1 flex-row items-center gap-2">
                <If when={!hasImage()}>
                  <Icon name="info" tone="muted-foreground" class="size-4 shrink-0" />
                  <Text class="text-xs text-muted-foreground">{pasteShortcut()}</Text>
                </If>
              </View>
              <If
                when={locked()}
                else={
                  <Button
                    testID="image-start"
                    variant="primary"
                    size="md"
                    disabled={!canStart() || eligiblePresets().length === 0}
                    accessibilityLabel={t("imageTranslation.start")}
                    onPress={() => void props.session.start()}
                  >
                    <Icon name="mdi:play" tone="primary-foreground" class="size-4 shrink-0" />
                    <Text class="text-sm font-medium text-primary-foreground">
                      {t("imageTranslation.start")}
                    </Text>
                  </Button>
                }
              >
                <Button
                  testID="image-busy"
                  variant="primary"
                  size="md"
                  disabled
                  label={busyStage() ?? t("imageTranslation.start")}
                />
              </If>
            </View>
          </Card>

          <ImageHistorySection
            entries={history.entries()}
            onOpen={(entry) => void openHistoryEntry(entry)}
            onRemove={(id) => void history.remove(id)}
            onClear={() => void history.clear()}
          />
        </View>
      </Scroll>
    </View>
  );
}
