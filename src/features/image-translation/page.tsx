import {
  Clipboard,
  Image,
  platform,
  Scroll,
  signal,
  Text,
  token,
  View,
  type ImageAsset,
  type ViewRef,
} from "nsh";
import { t } from "nsh/i18n";
import { contentBodyClass, isCompactPageLayout } from "../../components/layout/page-surface";
import { motion } from "../../components/motion";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Icon, type IconTone } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { Menu, MenuItem } from "../../components/ui/menu";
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
import type { ImageHistoryEntry } from "./history";
import { ImageHistorySection } from "./history-section";
import { imageHistory, selectedImageOcr } from "./platform";
import { imagePreferences } from "./preferences";
import { imageLayoutChoices } from "../ocr/layout";
import type { ImageSession, ImageSessionFailure, ImageSessionView } from "./session";
import { isPasteShortcut } from "./shortcuts";
import { TranslatingPreview } from "./translating-preview";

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

function settingsFailure(failure: ImageSessionFailure | null): boolean {
  return failure === "ocr" || failure === "ocr-mode";
}

interface OcrChannelIconProps {
  /** The selected channel's own mark; null falls back to the generic OCR icon. */
  icon: ImageAsset | null | undefined;
  iconTone?: "brand" | "monochrome";
  fallbackTone: IconTone;
  testID?: string;
  class?: string;
}

/** A channel's mark in its own brand colors, or tinted foreground when monochrome. */
function OcrChannelIcon(props: OcrChannelIconProps) {
  const iconClass = () => props.class ?? "size-4 shrink-0";
  return (
    <If
      when={props.icon != null}
      else={<Icon name="mdi:ocr" tone={props.fallbackTone} class={iconClass()} />}
    >
      <Image
        testID={props.testID}
        src={props.icon ?? undefined}
        accessibilityElementsHidden={true}
        class={`${iconClass()} overflow-hidden`}
        // A monochrome mark is a template: the runtime theme token tint keeps it legible in both themes.
        style={props.iconTone === "brand" ? undefined : { tintColor: token("foreground") }}
      />
    </If>
  );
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
  const translatingLabel = () => t("imageTranslation.status.translating");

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

  const activePresetName = () =>
    eligiblePresets().find((preset) => preset.id === activePresetId())?.name ?? "";

  const sourceDisplayLabel = () => {
    if (props.view.sourceLanguage !== AUTO_LANGUAGE) {
      return getLanguageLabel(props.view.sourceLanguage);
    }
    const detected = props.view.detectedSourceLanguage;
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

  const shortcutLabel = () =>
    platform.os === "macos" ? t("imageTranslation.shortcutMacos") : t("imageTranslation.shortcut");

  const selectedOcr = () => {
    const selection = selectedImageOcr();
    return selection.ok ? selection : null;
  };
  const hasOcr = () => selectedOcr() !== null;
  const ocrTriggerLabel = () => selectedOcr()?.label ?? t("imageTranslation.setup.openOcr");

  /** The strip's second line: what the current image is, and where the run stands. */
  const currentImageLine = () => {
    const image = props.view.image;
    if (image === null) return t("imageTranslation.noImage");
    const status =
      phase() === "complete"
        ? t("imageTranslation.status.complete")
        : phase() === "failed"
          ? props.view.failure === "cancelled"
            ? t("imageTranslation.status.cancelled")
            : t("imageTranslation.phases.failed")
          : locked()
            ? translatingLabel()
            : t("imageTranslation.status.ready");
    return t("imageTranslation.currentImage", { name: image.name, status });
  };

  const acceptImage = (input: Parameters<ImageSession["select"]>[0]) => {
    fileError.set(null);
    resultReady.set(false);
    props.session.select(input);
    // The import starts the run; changing a preset or language afterwards never uploads it again.
    void props.session.start();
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
        format: comparison.format,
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
  const dimensions = (image: ImageSessionView["image"]) =>
    t("imageTranslation.dimensions", { width: image?.width ?? 0, height: image?.height ?? 0 });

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
      <Scroll class="min-h-0 flex-1">
        <View class={contentBodyClass(compact(), "gap-5", "max-w-5xl", "standalone")}>
          <Card testID="image-workspace-card" class="gap-0 overflow-hidden p-0">
            <View
              testID="image-toolbar"
              class={`flex-row flex-wrap items-center justify-between border-b border-border bg-surface-subtle ${
                compact() ? "gap-2 px-3 py-2" : "gap-3 px-4 py-2.5"
              }`}
            >
              <View class="flex-row flex-wrap items-center gap-2">
                <Menu
                  align="start"
                  placement="bottom"
                  popupClass="w-64"
                  trigger={
                    <Button
                      testID={hasOcr() ? "image-ocr" : "image-ocr-setup"}
                      variant="outline"
                      size="sm"
                      disabled={locked()}
                      accessibilityLabel={ocrTriggerLabel()}
                      tooltip={t("imageTranslation.setup.openOcr")}
                    >
                      <OcrChannelIcon
                        icon={selectedOcr()?.icon}
                        iconTone={selectedOcr()?.iconTone}
                        fallbackTone={hasOcr() ? "brand" : "warning-ink"}
                        testID="image-ocr-icon"
                        class="size-4 shrink-0"
                      />
                      <Text
                        class={`truncate text-xs font-medium ${hasOcr() ? "text-foreground" : "text-warning-ink"}`}
                      >
                        {ocrTriggerLabel()}
                      </Text>
                      <Icon
                        name="mdi:chevron-down"
                        tone="muted-foreground"
                        class="size-3.5 shrink-0"
                      />
                    </Button>
                  }
                >
                  <Each of={imageLayoutChoices()} key={(choice) => choice.id}>
                    {(choice) => (
                      <MenuItem
                        testID={`image-ocr-${choice().id}`}
                        checked={choice().id === selectedOcr()?.id}
                        label={choice().label}
                        leading={
                          <OcrChannelIcon
                            icon={choice().icon}
                            iconTone={choice().iconTone}
                            fallbackTone="brand"
                            testID={`image-ocr-${choice().id}-icon`}
                            class="size-4 shrink-0"
                          />
                        }
                        onSelect={() => void imagePreferences.setOcr(choice().id)}
                      />
                    )}
                  </Each>
                  <MenuItem
                    testID="image-ocr-settings"
                    label={t("imageTranslation.setup.openOcr")}
                    leading={
                      <Icon
                        name="mdi:tune-variant"
                        tone="muted-foreground"
                        class="size-4 shrink-0"
                      />
                    }
                    onSelect={() => props.onOpenOcrSettings()}
                  />
                </Menu>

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
                      <Icon name="mdi:tune-variant" tone="warning-ink" class="size-4 shrink-0" />
                      <Text class="text-xs font-medium text-warning-ink">
                        {t("imageTranslation.setup.openPresets")}
                      </Text>
                    </Button>
                  }
                >
                  <Select
                    testID="image-preset"
                    variant="outline"
                    size="sm"
                    accessibilityLabel={t("imageTranslation.preset")}
                    placeholder={t("imageTranslation.preset")}
                    prefix={t("imageTranslation.preset")}
                    leading={
                      <Icon
                        name="mdi:tune-variant"
                        tone="muted-foreground"
                        class="size-4 shrink-0"
                      />
                    }
                    items={eligiblePresets().map((preset) => ({
                      value: preset.id,
                      title: preset.name,
                    }))}
                    value={activePresetId()}
                    displayLabel={activePresetName()}
                    disabled={locked()}
                    labelTooltip
                    onChange={(value) => {
                      if (!value) return;
                      props.session.setPreset(value);
                      void imagePreferences.setPreset(value);
                    }}
                  />
                </If>
              </View>

              <View
                testID="image-language-bar"
                class="flex-row items-center gap-1 rounded border border-border bg-card px-1.5 py-0.5"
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
                      void imagePreferences.setSource(value as SourceLanguageId);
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
                      void imagePreferences.setTarget(value as TargetLanguageId);
                    }
                  }}
                />
              </View>
            </View>

            <View class={compact() ? "gap-3 p-3" : "gap-3 p-4"}>
              <If
                when={hasImage()}
                else={
                  <View
                    testID="image-drop"
                    onFileDragEnter={() => dragging.set(true)}
                    onFileDragLeave={() => dragging.set(false)}
                    onFileDrop={(event) => {
                      dragging.set(false);
                      void handleDrop(event);
                    }}
                    class={`${motion.navigationFeedback} flex-col items-center justify-center rounded-lg border border-dashed ${
                      compact() ? "min-h-44 gap-3 px-5 py-6" : "min-h-60 gap-4 px-6 py-8"
                    } ${
                      dragging() ? "border-brand bg-brand-soft" : "border-border bg-surface-subtle"
                    }`}
                  >
                    <View class="size-12 items-center justify-center rounded border border-border bg-card">
                      <Icon name="mdi:image-plus" tone="brand" class="size-6 shrink-0" />
                    </View>
                    <View class="max-w-md items-center gap-1">
                      <Text class="text-center text-base font-semibold text-foreground">
                        {t("imageTranslation.emptyTitle")}
                      </Text>
                      <Text class="text-center text-xs text-muted-foreground">
                        {t("imageTranslation.emptyHint")}
                      </Text>
                    </View>
                    <View class="flex-row flex-wrap items-center justify-center gap-2">
                      <Button
                        testID="image-open"
                        variant="primary"
                        size="md"
                        accessibilityLabel={t("imageTranslation.openFile")}
                        onPress={() => void handleChoose()}
                      >
                        <Icon
                          name="mdi:folder-outline"
                          tone="primary-foreground"
                          class="size-4 shrink-0"
                        />
                        <Text class="text-sm font-medium text-primary-foreground">
                          {t("imageTranslation.openFile")}
                        </Text>
                      </Button>
                      <Button
                        testID="image-paste"
                        variant="outline"
                        size="md"
                        accessibilityLabel={t("imageTranslation.pasteShortcut", {
                          shortcut: shortcutLabel(),
                        })}
                        onPress={() => void handlePaste()}
                      >
                        <Icon name="mdi:content-paste" tone="brand" class="size-4 shrink-0" />
                        <Text class="text-sm font-medium text-foreground">
                          {t("imageTranslation.pasteShortcut", { shortcut: shortcutLabel() })}
                        </Text>
                      </Button>
                    </View>
                  </View>
                }
              >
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
                  class={`${motion.navigationFeedback} rounded-xl border border-dashed px-4 py-3 ${
                    dragging() && !locked()
                      ? "border-brand bg-brand-soft"
                      : "border-border bg-surface-subtle"
                  }`}
                >
                  <View class="flex-row flex-wrap items-center justify-between gap-3">
                    <View class="min-w-0 flex-row items-center gap-3">
                      <View class="size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card">
                        <Icon name="mdi:image-plus" tone="brand" class="size-4 shrink-0" />
                      </View>
                      <View class="min-w-0 items-start gap-0.5">
                        <Text class="truncate text-sm font-semibold text-foreground">
                          {dragging()
                            ? t("imageTranslation.dropHint")
                            : t("imageTranslation.dropTitle", { shortcut: shortcutLabel() })}
                        </Text>
                        <Text
                          testID="image-file-name"
                          class="truncate text-xs text-muted-foreground tabular-nums"
                        >
                          {currentImageLine()}
                        </Text>
                      </View>
                    </View>

                    <View class="shrink-0 flex-row items-center gap-2">
                      <Button
                        testID="image-open"
                        variant="outline"
                        size="sm"
                        accessibilityLabel={t("imageTranslation.open")}
                        onPress={() => void handleChoose()}
                      >
                        <Icon name="mdi:folder-outline" tone="brand" class="size-4 shrink-0" />
                        <Text class="text-xs font-medium text-foreground">
                          {t("imageTranslation.open")}
                        </Text>
                      </Button>
                      <Button
                        testID="image-paste"
                        variant="outline"
                        size="sm"
                        accessibilityLabel={t("imageTranslation.pasteFromClipboard")}
                        onPress={() => void handlePaste()}
                      >
                        <Icon
                          name="mdi:content-paste"
                          tone="muted-foreground"
                          class="size-4 shrink-0"
                        />
                        <Text class="text-xs font-medium text-foreground">
                          {t("imageTranslation.pasteFromClipboard")}
                        </Text>
                      </Button>
                    </View>
                  </View>
                </View>
              </If>

              <If when={fileError() !== null}>
                <InlineNotice
                  testID="image-file-error"
                  tone="destructive"
                  message={fileError() ?? ""}
                  onDismiss={() => fileError.set(null)}
                />
              </If>

              <If when={(locked() && hasImage()) || complete()}>
                <View
                  testID={complete() ? "image-compare" : "image-processing"}
                  class={`overflow-hidden rounded-xl border border-border bg-card ${compact() ? "flex-col" : "flex-row"}`}
                >
                  <View
                    class={`min-w-0 flex-1 flex-col ${compact() ? "border-b border-border" : "border-r border-border"}`}
                  >
                    <View class="h-12 flex-row items-center justify-between gap-2 border-b border-border px-4">
                      <View class="min-w-0 flex-row items-center gap-2">
                        <Text class="shrink-0 text-sm font-semibold text-foreground">
                          {t("imageTranslation.originalImage")}
                        </Text>
                        <Badge label={dimensions(props.view.image)} pill />
                      </View>
                      <If when={complete()}>
                        <Button
                          testID="image-copy-original"
                          variant="outline"
                          size="sm"
                          disabled={props.view.sourceText.trim().length === 0}
                          accessibilityLabel={t("imageTranslation.copyOriginal")}
                          onPress={() => void copyText(props.view.sourceText)}
                        >
                          <Icon
                            name="mdi:content-copy"
                            tone="muted-foreground"
                            class="size-3.5 shrink-0"
                          />
                          <Text class="text-xs font-medium text-foreground">
                            {t("imageTranslation.copyText")}
                          </Text>
                        </Button>
                      </If>
                    </View>
                    <View class="flex-1 items-center justify-center bg-surface-subtle p-3">
                      <Image
                        testID={complete() ? "image-original-preview" : "image-original"}
                        src={imageDataUrl(props.view.image!.bytes, props.view.image!.format)}
                        class="h-64 w-full rounded-lg border border-border object-contain"
                      />
                    </View>
                  </View>

                  <View class="min-w-0 flex-1 flex-col">
                    <View class="h-12 flex-row items-center justify-between gap-2 border-b border-border px-4">
                      <View class="min-w-0 flex-row items-center gap-2">
                        <Text class="shrink-0 text-sm font-semibold text-foreground">
                          {t("imageTranslation.translatedImage")}
                        </Text>
                        <If
                          when={complete()}
                          else={<Badge label={translatingLabel()} tone="primary" dot pill />}
                        >
                          <Badge
                            icon="mdi:check"
                            label={t("imageTranslation.composed")}
                            tone="primary"
                            pill
                          />
                        </If>
                      </View>
                      <If
                        when={complete()}
                        else={
                          <Button
                            testID="image-cancel"
                            variant="outline"
                            size="sm"
                            label={t("imageTranslation.cancel")}
                            onPress={() => props.session.cancel()}
                          />
                        }
                      >
                        <View class="shrink-0 flex-row items-center gap-1.5">
                          <Button
                            testID="image-copy-translated"
                            variant="primary"
                            size="sm"
                            disabled={props.view.targetText.trim().length === 0}
                            accessibilityLabel={t("imageTranslation.copyTranslated")}
                            onPress={() => void copyText(props.view.targetText)}
                          >
                            <Icon
                              name="mdi:content-copy"
                              tone="primary-foreground"
                              class="size-3.5 shrink-0"
                            />
                            <Text class="text-xs font-medium text-primary-foreground">
                              {t("imageTranslation.copyText")}
                            </Text>
                          </Button>
                          <Button
                            testID="image-save-copy"
                            variant="outline"
                            size="sm"
                            disabled={saving()}
                            accessibilityLabel={t("imageTranslation.saveImage")}
                            tooltip={t("imageTranslation.saveImage")}
                            onPress={() => void saveCopy()}
                            class="size-8 p-0"
                          >
                            <Icon
                              name="mdi:download-outline"
                              tone="foreground"
                              class="size-4 shrink-0"
                            />
                          </Button>
                        </View>
                      </If>
                    </View>
                    <View class="flex-1 items-center justify-center bg-surface-subtle p-3">
                      <If
                        when={complete()}
                        else={
                          <TranslatingPreview
                            sourceUrl={imageDataUrl(
                              props.view.image!.bytes,
                              props.view.image!.format,
                            )}
                            label={translatingLabel()}
                            percent={props.view.progress?.percent ?? null}
                          />
                        }
                      >
                        <Image
                          testID="image-result-preview"
                          src={imageDataUrl(
                            props.view.comparison!.bytes,
                            props.view.comparison!.format,
                          )}
                          onLoad={() => resultReady.set(true)}
                          class={`h-64 w-full rounded-lg border border-border object-contain ${motion.avatarImage} ${
                            resultReady() ? "opacity-100" : "opacity-0"
                          }`}
                        />
                      </If>
                    </View>
                  </View>
                </View>
              </If>

              <If when={phase() === "failed" && hasImage()}>
                <View
                  testID="image-failure"
                  class="gap-2 rounded-lg border border-destructive bg-destructive/20 p-3"
                >
                  <View class="flex-row items-start gap-2">
                    <Icon
                      name="alert-circle"
                      tone="destructive-ink"
                      class="mt-0.5 size-4 shrink-0"
                    />
                    <View class="min-w-0 flex-1 items-start gap-1">
                      <If when={stageLabel(props.view.stage) !== null}>
                        <Badge label={stageLabel(props.view.stage) ?? ""} tone="destructive" pill />
                      </If>
                      <Text class="text-sm text-foreground">
                        {failureMessage(props.view) ?? ""}
                      </Text>
                    </View>
                    <Button
                      testID="image-retry"
                      variant="primary"
                      size="sm"
                      accessibilityLabel={t("imageTranslation.retry")}
                      onPress={() => {
                        resultReady.set(false);
                        void props.session.start();
                      }}
                    >
                      <Icon
                        name="mdi:refresh"
                        tone="primary-foreground"
                        class="size-3.5 shrink-0"
                      />
                      <Text class="text-xs font-medium text-primary-foreground">
                        {t("imageTranslation.retry")}
                      </Text>
                    </Button>
                  </View>
                  <View class="flex-row flex-wrap items-center gap-2 pl-6">
                    <If when={settingsFailure(props.view.failure)}>
                      <Button
                        testID="image-open-ocr-settings"
                        variant="outline"
                        size="sm"
                        accessibilityLabel={t("imageTranslation.setup.openOcr")}
                        onPress={() => props.onOpenOcrSettings()}
                      >
                        <Icon name="mdi:ocr" tone="foreground" class="size-3.5 shrink-0" />
                        <Text class="text-xs font-medium text-foreground">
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
                        <Text class="text-xs font-medium text-foreground">
                          {t("imageTranslation.setup.openPresets")}
                        </Text>
                      </Button>
                    </If>
                  </View>
                </View>
              </If>
            </View>
          </Card>

          <If when={props.view.historyFailed}>
            <InlineNotice
              testID="image-history-failed"
              tone="warning"
              message={t("imageTranslation.failures.history")}
            />
          </If>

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
