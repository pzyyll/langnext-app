import { cleanup, effect, platform, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { contentBodyClass, isCompactPageLayout } from "../../components/layout/page-surface";
import { motion } from "../../components/motion";
import { Badge, type BadgeTone } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Icon, type IconName } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { Progress } from "../../components/ui/progress";
import { Select } from "../../components/ui/select";
import { toast } from "../../components/ui/toast";
import {
  AUTO_LANGUAGE,
  getLanguageLabel,
  getTargetLanguageLabel,
  isLanguageId,
  LANGUAGE_IDS,
  type SourceLanguageId,
  type TargetLanguageId,
} from "../../framework/languages";
import {
  DEEPL_SOURCE_LANGUAGE_IDS,
  DEEPL_TARGET_LANGUAGE_IDS,
  toDeepLSourceLanguage,
  toDeepLTargetLanguage,
} from "../../modules/deepl/languages";
import type { createDocumentFiles, DocumentFileFailure } from "../../platform/document-files";
import {
  suggestedDocumentName,
  supportsDocumentFormat,
  type DocumentTranslationRoute,
} from "../../platform/document-files";
import { fileUriToPath } from "../../platform/file-uri";
import { createPdfiumRuntime } from "../../platform/pdfium-native";
import { canOpenFolder, openDocumentFile, openFolder } from "../../platform/folders";
import { DEEPL_NO_CHARACTER_LIMIT } from "../../modules/deepl/client";
import { documentTranslationAvailable } from "../../integrations/document-translation";
import { languageResolutionErrorMessage } from "../language-detection/messages";
import { deepLUsageStore } from "../presets/deepl-usage";
import { resolveEffectiveCapabilities } from "../models/model-helpers";
import { modelsStore } from "../models/store";
import { presetChannelMark } from "../presets/model-choices";
import { PresetMark } from "../presets/preset-mark";
import { presetsStore } from "../presets/store";
import type { TranslationPreset } from "../presets/types";
import {
  documentFileIconName,
  documentFormatTag,
  formatCharacterCount,
  formatFileSize,
} from "./format";
import { documentHistoryStore } from "./history";
import { DocumentHistorySection } from "./history-section";
import { documentPreferences } from "./preferences";
import type { AiDocumentFailureCategory } from "./agent/ai-job";
import type { createDocumentSession, DocumentSessionFile, DocumentSessionView } from "./session";
import { DeepLSetupDialog } from "./setup-dialog";
import { AiDocumentProgressCard, FAILURE_STAGE_MESSAGES } from "./ai-document-progress-card";

type DocumentSession = ReturnType<typeof createDocumentSession>;
type DocumentFiles = Pick<ReturnType<typeof createDocumentFiles>, "open" | "acceptDrop">;

interface DocumentTranslationPageProps {
  view: DocumentSessionView;
  session: DocumentSession;
  files: DocumentFiles;
  onOpenPresets: () => void;
}

const SOURCE_IDS = new Set<string>(DEEPL_SOURCE_LANGUAGE_IDS);
const TARGET_IDS = new Set<string>(DEEPL_TARGET_LANGUAGE_IDS);
const DOCUMENT_MINIMUM_CHARGE = 50_000;

function documentRouteIconName(value: string): IconName {
  if (value === "ai") return "mdi:creation";
  if (value === "local") return "mdi:file-document-outline";
  return "mdi:file-upload-outline";
}

function phaseLabel(
  phase: DocumentSessionView["phase"],
  route: DocumentTranslationRoute,
): string | null {
  switch (phase) {
    case "detecting":
      return t("documentTranslation.phases.detecting");
    case "preparing":
      return t("documentTranslation.phases.preparing");
    case "uploading":
      return t("documentTranslation.phases.uploading");
    case "processing":
      if (route === "ai") return t("documentTranslation.phases.aiProcessing");
      return route === "local"
        ? t("documentTranslation.phases.translating")
        : t("documentTranslation.phases.processing");
    case "ready":
      return t("documentTranslation.phases.ready");
    case "saving":
      return t("documentTranslation.phases.saving");
    case "saved":
      return t("documentTranslation.phases.saved");
    case "failed":
      return t("documentTranslation.phases.failed");
    default:
      return null;
  }
}

const MODEL_FAILURE_MESSAGES: Record<AiDocumentFailureCategory, Parameters<typeof t>[0]> = {
  timeout: "documentTranslation.failures.modelDetails.timeout",
  network: "documentTranslation.failures.modelDetails.network",
  authentication: "documentTranslation.failures.modelDetails.authentication",
  rateLimit: "documentTranslation.failures.modelDetails.rateLimit",
  contextLimit: "documentTranslation.failures.modelDetails.contextLimit",
  modelUnavailable: "documentTranslation.failures.modelDetails.modelUnavailable",
  providerServer: "documentTranslation.failures.modelDetails.providerServer",
  invalidResponse: "documentTranslation.failures.modelDetails.invalidResponse",
  protocolUnsupported: "documentTranslation.failures.modelDetails.protocolUnsupported",
  requestRejected: "documentTranslation.failures.modelDetails.requestRejected",
  interrupted: "documentTranslation.failures.modelDetails.interrupted",
  agentError: "documentTranslation.failures.modelDetails.agentError",
  providerError: "documentTranslation.failures.modelDetails.providerError",
};

function failureLabel(view: DocumentSessionView): string | null {
  if (view.failure === "resolution") {
    if (view.resolutionFailure === "unreadable-sample") {
      return t("documentTranslation.failures.unreadableSample");
    }
    if (view.resolutionFailure !== null) {
      return languageResolutionErrorMessage(view.resolutionFailure);
    }
    return null;
  }
  switch (view.failure) {
    case "missing-key":
      return t("documentTranslation.failures.missing-key");
    case "storage":
      return t("documentTranslation.failures.storage");
    case "changed":
      return t("documentTranslation.failures.changed");
    case "unsupported-language":
      return t("documentTranslation.failures.unsupported-language");
    case "same-language":
      return t("documentTranslation.failures.same-language");
    case "upload-unknown":
      return t("documentTranslation.failures.upload-unknown");
    case "poll":
      return t("documentTranslation.failures.poll");
    case "provider":
      return t("documentTranslation.failures.provider");
    case "download-unknown":
      return t("documentTranslation.failures.download-unknown");
    case "save":
      return t("documentTranslation.failures.save");
    case "prepare":
      return t("documentTranslation.failures.prepare");
    case "unsupported-format":
      return t("documentTranslation.failures.unsupported-format");
    case "translation":
      return t("documentTranslation.failures.translation");
    case "empty-response":
      return t("documentTranslation.failures.empty-response");
    case "segment-too-large":
      return t("documentTranslation.failures.segment-too-large");
    case "limit":
      return t("documentTranslation.failures.limit");
    case "render":
      return t("documentTranslation.failures.render");
    case "vision":
      return t("documentTranslation.failures.vision");
    case "model": {
      const category = view.failureDiagnostic?.failureCategory;
      const technical = view.failureDiagnostic?.technical;
      if (category === "agentError" && technical) {
        const causes = technical.causes ?? [];
        const deepest = causes[causes.length - 1];
        const raw =
          deepest?.message && deepest.errorName
            ? `${deepest.errorName}: ${deepest.message}`
            : (deepest?.message ?? technical.message);
        if (raw) {
          const points = Array.from(raw);
          const message = points.length > 260 ? `${points.slice(0, 260).join("")}…` : raw;
          return t("documentTranslation.failures.modelDetails.agentErrorDetails", {
            stage: t(FAILURE_STAGE_MESSAGES[technical.stage]),
            message,
          });
        }
      }
      if (category) {
        return t(MODEL_FAILURE_MESSAGES[category], {
          status:
            view.failureDiagnostic?.httpStatus !== undefined
              ? String(view.failureDiagnostic.httpStatus)
              : t("documentTranslation.failures.modelDetails.unknownStatus"),
        });
      }
      return t("documentTranslation.failures.model");
    }
    case "missing-pdfium":
      return t("documentTranslation.failures.missing-pdfium");
    case "timeline-required":
      return t("documentTranslation.failures.timeline-required");
    default:
      return null;
  }
}

function fileFailureLabel(failure: DocumentFileFailure): string | null {
  switch (failure) {
    case "empty":
      return t("documentTranslation.files.empty");
    case "tooLarge":
      return t("documentTranslation.files.tooLarge");
    case "unsupported":
      return t("documentTranslation.files.unsupported");
    case "multiple":
      return t("documentTranslation.files.multiple");
    case "directory":
      return t("documentTranslation.files.directory");
    case "link":
      return t("documentTranslation.files.link");
    case "failed":
    case "exists":
      return t("documentTranslation.files.failed");
    case "cancelled":
      return null;
  }
}

function parentDirectory(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return slash > 0 ? filePath.slice(0, slash) : filePath;
}

function phaseBadgeTone(phase: DocumentSessionView["phase"]) {
  if (phase === "saved" || phase === "ready") return "success" as const;
  if (phase === "failed") return "destructive" as const;
  return "primary" as const;
}

/**
 * The channel icon leading a preset's name. The trigger and every option render this same
 * mark, so each channel reads as icon + name in both places; an AI preset whose provider
 * mark cannot be resolved yet keeps the generic translate icon in the same slot.
 */
function DocumentPresetMark(props: { preset: TranslationPreset | null; testID?: string }) {
  const mark = () => (props.preset ? presetChannelMark(props.preset) : null);
  return (
    <View testID={props.testID} class="size-4 shrink-0 items-center justify-center">
      <If
        when={mark()}
        else={<Icon name="mdi:translate" tone="muted-foreground" class="size-4 shrink-0" />}
      >
        <PresetMark mark={mark} class="size-4 shrink-0" />
      </If>
    </View>
  );
}

/** Document translation workspace and minimal DeepL account onboarding screen. */
export function DocumentTranslationPage(props: DocumentTranslationPageProps) {
  const dragging = signal(false);
  const setupOpen = signal(false);
  const fileError = signal<string | null>(null);
  let choosing = false;

  const compact = isCompactPageLayout;

  void documentHistoryStore.load();

  const phase = () => props.view.phase;
  const route = () => props.view.route;
  const locked = () =>
    phase() === "preparing" ||
    phase() === "detecting" ||
    phase() === "uploading" ||
    phase() === "processing" ||
    phase() === "saving";
  const hasFile = () => props.view.fileName !== null && phase() !== "empty";
  const pdfium = createPdfiumRuntime();
  const isPdfFile = () => (props.view.fileName ?? "").toLowerCase().endsWith(".pdf");
  const pdfiumPromptVisible = () =>
    route() === "ai" &&
    (props.view.fileName === null || isPdfFile()) &&
    (pdfium.status() === "missing" ||
      pdfium.status() === "downloading" ||
      pdfium.status() === "error");
  const pdfiumMessage = () => {
    const mb = (pdfium.totalBytes() / 1_000_000).toFixed(1);
    const percent = Math.round(pdfium.progress());
    const done = (pdfium.downloadedBytes() / 1_000_000).toFixed(1);
    const total = (pdfium.totalBytes() / 1_000_000).toFixed(1);
    if (pdfium.status() === "downloading") {
      return t("documentTranslation.pdfium.downloading", { percent, done, total });
    }
    if (pdfium.status() === "error") {
      return pdfium.errorMessage() ?? t("documentTranslation.pdfium.error");
    }
    return t("documentTranslation.pdfium.missing", { mb });
  };

  cleanup(() => {
    pdfium.cancel();
  });
  effect(() => {
    const activeRoute = route();
    const name = props.view.fileName;
    if (activeRoute === "ai" && (name === null || name.toLowerCase().endsWith(".pdf"))) {
      void pdfium.checkInstalled();
    }
  });
  /** Records what the toolbar now shows; a route change may also move the preset. */
  const rememberChoices = () => {
    const saved = props.session.view();
    void documentPreferences.remember({
      presetId: saved.presetId,
      route: saved.route,
      sourceLanguage: saved.sourceLanguage,
      targetLanguage: saved.targetLanguage,
    });
  };

  const enabledPresets = () => presetsStore.records().filter((preset) => preset.enabled);

  const activePresetId = () => {
    const list = enabledPresets();
    if (list.length === 0) return null;
    if (props.view.presetId && list.some((item) => item.id === props.view.presetId)) {
      return props.view.presetId;
    }
    return list[0]!.id;
  };

  const activePreset = () => enabledPresets().find((item) => item.id === activePresetId()) ?? null;
  const supportsNativeRoute = () => props.view.supportsNativeRoute;

  const aiVisionConflict = () => {
    if (route() !== "ai") return false;
    const preset = activePreset();
    if (!preset || preset.engine.kind !== "ai") return false;
    const modelId = preset.engine.modelIds[0];
    if (!modelId) return true;
    const model = modelsStore.models().find((entry) => entry.id === modelId);
    return !model || !resolveEffectiveCapabilities(model).image;
  };

  const routeItems = () => {
    const name = props.view.fileName;
    const items = [
      {
        value: "local",
        title: t("documentTranslation.routeLocal"),
        disabled: false,
      },
    ];
    if (supportsNativeRoute()) {
      items.push({
        value: "deepl",
        title: t("documentTranslation.routeDeepL"),
        disabled: route() !== "deepl" && name !== null && !supportsDocumentFormat(name, "deepl"),
      });
    }
    if (props.view.supportsAiRoute) {
      items.push({
        value: "ai",
        title: t("documentTranslation.routeAi"),
        disabled: false,
      });
    }
    return items;
  };

  const unoptedDeepLAccounts = () => {
    const currentId = activePresetId();
    const list = presetsStore
      .records()
      .filter(
        (preset) => preset.engine.kind === "deepl" && !preset.engine.documentTranslationEnabled,
      );
    if (!currentId) return list;
    const currentIndex = list.findIndex((item) => item.id === currentId);
    if (currentIndex <= 0) return list;
    const current = list[currentIndex]!;
    return [current, ...list.slice(0, currentIndex), ...list.slice(currentIndex + 1)];
  };

  const hasDeepLAccount = () =>
    presetsStore.records().some((preset) => preset.engine.kind === "deepl");

  const formatMismatch = () =>
    hasFile() &&
    !locked() &&
    phase() !== "ready" &&
    phase() !== "saved" &&
    props.view.fileName !== null &&
    !supportsDocumentFormat(props.view.fileName, route());

  const formatMismatchMessage = () =>
    route() === "ai"
      ? t("documentTranslation.failures.aiFormats")
      : route() === "local"
        ? t("documentTranslation.failures.localFormats")
        : t("documentTranslation.failures.unsupported-format");

  const quotaState = () => {
    const id = activePresetId();
    const preset = presetsStore.records().find((item) => item.id === id);
    return id && preset?.engine.kind === "deepl"
      ? (deepLUsageStore.state(id) ?? { kind: "idle" as const })
      : { kind: "idle" as const };
  };

  const quotaLabel = () => {
    const state = quotaState();
    if (state.kind === "loading") return t("documentTranslation.quota.loading");
    if (state.kind === "error") return t("documentTranslation.quota.unavailable");
    if (state.kind === "ready") {
      if (state.usage.characterLimit >= DEEPL_NO_CHARACTER_LIMIT) {
        return t("documentTranslation.quota.usedUnlimited", {
          count: formatCharacterCount(state.usage.characterCount),
        });
      }
      const remaining = Math.max(0, state.usage.characterLimit - state.usage.characterCount);
      return t("documentTranslation.quota.remaining", {
        count: formatCharacterCount(remaining),
      });
    }
    return t("documentTranslation.quota.check");
  };

  const isLowQuota = () => {
    const state = quotaState();
    if (state.kind !== "ready" || state.usage.characterLimit >= DEEPL_NO_CHARACTER_LIMIT) {
      return false;
    }
    return state.usage.characterLimit - state.usage.characterCount < DOCUMENT_MINIMUM_CHARGE;
  };

  const quotaTooltip = () => {
    const state = quotaState();
    if (state.kind === "loading") return t("documentTranslation.quota.loading");
    if (state.kind === "error") return t("documentTranslation.quota.refresh");
    if (state.kind === "ready") {
      if (state.usage.characterLimit >= DEEPL_NO_CHARACTER_LIMIT) {
        return t("documentTranslation.quota.tooltipUnlimited");
      }
      const detail = t("documentTranslation.quota.tooltipDetail", {
        used: formatCharacterCount(state.usage.characterCount),
        limit: formatCharacterCount(state.usage.characterLimit),
      });
      return isLowQuota() ? `${detail} — ${t("documentTranslation.quota.tooltipLow")}` : detail;
    }
    return t("documentTranslation.quota.check");
  };

  const quotaChipClass = () => {
    if (quotaState().kind === "error" || isLowQuota()) {
      return "rounded-full border-warning/40 bg-warning/15 px-3 hover:bg-warning/20";
    }
    return "rounded-full bg-surface-subtle px-3";
  };

  const quotaTextClass = () => {
    if (quotaState().kind === "error" || isLowQuota()) {
      return "text-xs font-medium tabular-nums text-warning";
    }
    return "text-xs font-medium tabular-nums text-muted-foreground";
  };

  const handleQuotaPress = () => {
    const id = activePresetId();
    if (!id) return;
    const state = quotaState();
    if (state.kind === "loading") return;
    if (state.kind === "ready" || state.kind === "error") {
      void deepLUsageStore.load(id, { refresh: true });
      return;
    }
    void deepLUsageStore.load(id);
  };

  const canCancelAi = () =>
    route() === "ai" &&
    (phase() === "preparing" || phase() === "detecting" || phase() === "processing");

  const cancelAi = () => {
    const active = canCancelAi();
    props.session.cancelAi();
    if (active) toast.info(t("documentTranslation.cancelled"));
  };

  const aiTimelineMode = () => route() === "ai" && props.view.aiTimeline !== null;

  const metadataSourceLabel = () => {
    if (props.view.sourceLanguage !== AUTO_LANGUAGE) {
      return getLanguageLabel(props.view.sourceLanguage);
    }
    return getLanguageLabel(props.view.detectedSourceLanguage ?? AUTO_LANGUAGE);
  };

  const metadataTargetLabel = () => {
    if (props.view.targetLanguage !== AUTO_LANGUAGE) {
      return getLanguageLabel(props.view.targetLanguage);
    }
    return props.view.resolvedTargetLanguage !== null
      ? getLanguageLabel(props.view.resolvedTargetLanguage)
      : getTargetLanguageLabel(AUTO_LANGUAGE);
  };

  const metadataLanguageDirection = () => `${metadataSourceLabel()} → ${metadataTargetLabel()}`;

  const statusBadgeLabel = () => {
    const timeline = props.view.aiTimeline;
    if (route() === "ai" && timeline) {
      switch (timeline.outcome) {
        case "stopped":
          return t("documentTranslation.aiTimeline.badge.stopped");
        case "needs-confirmation":
          return t("documentTranslation.aiTimeline.badge.needsConfirmation");
        case "failed":
          return t("documentTranslation.phases.failed");
        case "succeeded":
          return phaseLabel(phase(), route()) ?? t("documentTranslation.aiTimeline.badge.complete");
        default:
          return (
            phaseLabel(phase(), route()) ?? t("documentTranslation.aiTimeline.badge.processing")
          );
      }
    }
    return phaseLabel(phase(), route()) ?? "";
  };

  const statusBadgeTone = (): BadgeTone => {
    const timeline = props.view.aiTimeline;
    if (route() === "ai" && timeline) {
      if (timeline.outcome === "stopped") return "neutral";
      if (timeline.outcome === "needs-confirmation") return "warning";
      if (timeline.outcome === "failed") return "destructive";
      if (timeline.outcome === "succeeded") return phaseBadgeTone(phase());
      return "primary";
    }
    return phaseBadgeTone(phase());
  };

  const startActionLabel = () =>
    route() === "ai" && props.view.aiTimeline?.outcome === "stopped"
      ? t("documentTranslation.aiTimeline.actions.restart")
      : t("documentTranslation.start");

  const autoSourceTitle = () => {
    const detected = props.view.detectedSourceLanguage;
    if (detected !== null) {
      return t("quickTranslate.autoDetectDetected", {
        language: getLanguageLabel(detected),
      });
    }
    return getLanguageLabel(AUTO_LANGUAGE);
  };

  const sourceDisplayLabel = () => {
    if (props.view.sourceLanguage !== AUTO_LANGUAGE) {
      return getLanguageLabel(props.view.sourceLanguage);
    }
    if (phase() === "detecting") {
      return t("quickTranslate.detectingLanguage");
    }
    return autoSourceTitle();
  };

  const sourceLanguageItems = () => [
    { value: AUTO_LANGUAGE, title: autoSourceTitle() },
    ...(route() === "local" || route() === "ai" ? LANGUAGE_IDS : DEEPL_SOURCE_LANGUAGE_IDS).map(
      (id) => ({
        value: id,
        title: getLanguageLabel(id),
      }),
    ),
  ];

  const targetLanguageItems = () => [
    { value: AUTO_LANGUAGE, title: getTargetLanguageLabel(AUTO_LANGUAGE) },
    ...(route() === "local" || route() === "ai" ? LANGUAGE_IDS : DEEPL_TARGET_LANGUAGE_IDS).map(
      (id) => ({
        value: id,
        title: getLanguageLabel(id),
      }),
    ),
  ];

  const canSwap = () => {
    if (locked() || phase() === "ready" || phase() === "saved") return false;
    const effective =
      props.view.sourceLanguage !== AUTO_LANGUAGE
        ? props.view.sourceLanguage
        : props.view.detectedSourceLanguage;
    const nextSource = props.view.targetLanguage;
    if (effective === null || effective === nextSource) return false;
    if (route() === "local" || route() === "ai") return true;
    if (nextSource !== AUTO_LANGUAGE && toDeepLSourceLanguage(nextSource) === null) return false;
    return toDeepLTargetLanguage(effective) !== null;
  };

  const sameLanguageConflict = () =>
    props.view.sourceLanguage !== AUTO_LANGUAGE &&
    props.view.targetLanguage !== AUTO_LANGUAGE &&
    props.view.sourceLanguage === props.view.targetLanguage;

  const canStart = () => {
    const current = phase();
    if (current !== "selected" && !(current === "failed" && props.view.retry === null)) {
      return false;
    }
    const pdfiumBlocked = () => route() === "ai" && isPdfFile() && pdfium.status() !== "ready";
    return (
      activePresetId() !== null &&
      props.view.fileName !== null &&
      supportsDocumentFormat(props.view.fileName, route()) &&
      !aiVisionConflict() &&
      !sameLanguageConflict() &&
      !pdfiumBlocked()
    );
  };

  const footerHint = () => {
    if (canStart() && route() === "deepl") return t("documentTranslation.footerReadyHint");
    if (phase() === "ready") {
      const name = suggestedOutputName();
      return name ? t("documentTranslation.willSaveAs", { name }) : null;
    }
    if (phase() === "saved" && props.view.savedPath) {
      return t("documentTranslation.savedTo", { path: props.view.savedPath });
    }
    return null;
  };

  const suggestedOutputName = () => {
    const target = props.view.resolvedTargetLanguage;
    if (!props.view.fileName || !target) return null;
    return suggestedDocumentName(props.view.fileName, target);
  };

  const retryActionLabel = () => {
    if (route() !== "ai" || props.view.retry !== "ai-step") {
      return t("documentTranslation.retry");
    }
    const operation = props.view.aiTimeline?.repair?.operation;
    if (operation === "validate-output") {
      return t("documentTranslation.aiTimeline.retry.validation");
    }
    if (operation === "apply-edits") {
      return t("documentTranslation.aiTimeline.retry.edits");
    }
    if (operation === "compile" || operation === "overlay" || operation === "assemble") {
      return t("documentTranslation.aiTimeline.retry.layout");
    }
    return t("documentTranslation.retry");
  };

  const acceptChosenFile = (next: DocumentSessionFile) => {
    fileError.set(null);
    props.session.select(next);
  };

  const handleChooseFile = async () => {
    if (choosing || locked()) return;
    choosing = true;
    try {
      const result = await props.files.open(route());
      if (result.ok) {
        acceptChosenFile(result);
      } else {
        const message = fileFailureLabel(result.reason);
        if (message) fileError.set(message);
      }
    } finally {
      choosing = false;
    }
  };

  const handleFileDrop = async (event: {
    uris: string[];
    links: string[];
    files: {
      file: File | null;
      name: string;
      type: string;
      size: number;
      status: "read" | "tooLarge";
    }[];
  }) => {
    if (locked()) return;
    const result = await props.files.acceptDrop(
      {
        uris: event.uris,
        links: event.links,
        files: event.files,
      },
      route(),
    );
    if (!result.ok) {
      const message = fileFailureLabel(result.reason);
      if (message) fileError.set(message);
      return;
    }
    const sourcePath = event.uris.length === 1 ? fileUriToPath(event.uris[0] ?? "") : null;
    acceptChosenFile({ ...result, sourcePath });
  };

  const openTranslatedPath = async (path: string) => {
    const opened = await openDocumentFile(path);
    if (!opened) toast.error(t("documentTranslation.history.missingFile"));
  };

  const openContainingFolder = async (path: string) => {
    const opened = await openFolder(parentDirectory(path));
    if (!opened) toast.error(t("documentTranslation.history.missingFile"));
  };

  return (
    <View class="min-w-0 flex-1 bg-background">
      <Scroll testID="document-scroll" class="min-h-0 flex-1">
        <View class={contentBodyClass(compact(), "gap-5", "max-w-5xl", "standalone")}>
          <If
            when={phase() !== "no-preset" && enabledPresets().length > 0}
            else={
              <View testID="document-onboarding" class="items-center py-6">
                <Card
                  testID="document-onboarding-card"
                  class={`w-full max-w-lg items-center ${compact() ? "gap-4 p-6" : "gap-5 p-8"}`}
                >
                  <View class="size-12 items-center justify-center rounded-xl bg-brand-soft">
                    <Icon name="mdi:file-upload-outline" tone="brand" class="size-6" />
                  </View>

                  <View class="max-w-md items-center gap-2">
                    <Text role="header" class="text-center text-lg font-semibold text-foreground">
                      {hasDeepLAccount()
                        ? t("documentTranslation.optIn")
                        : t("documentTranslation.noPreset")}
                    </Text>
                    <Text class="text-center text-sm leading-5 text-muted-foreground">
                      {hasDeepLAccount()
                        ? t("documentTranslation.optInDescription")
                        : t("documentTranslation.noPresetDescription")}
                    </Text>
                  </View>

                  <View class="flex-row flex-wrap items-center justify-center gap-3">
                    <Button
                      testID="document-setup-deepl"
                      variant="primary"
                      size="md"
                      accessibilityLabel={
                        hasDeepLAccount()
                          ? t("documentTranslation.enableDocumentTranslation")
                          : t("documentTranslation.setupDeepL")
                      }
                      onPress={() => setupOpen.set(true)}
                    >
                      <Icon
                        name="mdi:key-outline"
                        tone="primary-foreground"
                        class="size-4 shrink-0"
                      />
                      <Text class="text-sm font-medium text-primary-foreground">
                        {hasDeepLAccount()
                          ? t("documentTranslation.enableDocumentTranslation")
                          : t("documentTranslation.setupDeepL")}
                      </Text>
                    </Button>
                    <Button
                      testID="document-open-presets"
                      variant="outline"
                      size="md"
                      accessibilityLabel={t("documentTranslation.openPresets")}
                      onPress={() => props.onOpenPresets()}
                    >
                      <Icon name="mdi:tune-variant" tone="foreground" class="size-4 shrink-0" />
                      <Text class="text-sm font-medium text-foreground">
                        {t("documentTranslation.openPresets")}
                      </Text>
                    </Button>
                  </View>
                </Card>
              </View>
            }
          >
            <View testID="document-workspace" class={compact() ? "gap-4" : "gap-5"}>
              <Card testID="document-card" class="gap-0 overflow-hidden p-0">
                <View
                  testID="document-toolbar"
                  class={`flex-row flex-wrap items-center justify-between border-b border-border bg-surface-subtle ${
                    compact() ? "gap-2 px-3 py-2" : "gap-3 px-4 py-2.5"
                  }`}
                >
                  <View class="flex-row flex-wrap items-center gap-2.5">
                    <Select
                      testID="document-preset"
                      size="sm"
                      accessibilityLabel={t("documentTranslation.preset")}
                      placeholder={t("documentTranslation.preset")}
                      leading={
                        <DocumentPresetMark preset={activePreset()} testID="document-preset-mark" />
                      }
                      itemLeading={(value) => (
                        <DocumentPresetMark
                          preset={enabledPresets().find((preset) => preset.id === value) ?? null}
                          testID={`document-preset-option-mark-${value}`}
                        />
                      )}
                      items={enabledPresets().map((preset) => ({
                        value: preset.id,
                        title: preset.name,
                      }))}
                      value={activePresetId()}
                      disabled={locked()}
                      labelTooltip
                      onChange={(value) => {
                        if (!value) return;
                        const previous = activePresetId();
                        props.session.setPreset(value);
                        const nextPreset = enabledPresets().find((item) => item.id === value);
                        if (
                          nextPreset?.engine.kind === "deepl" &&
                          previous &&
                          deepLUsageStore.state(previous) !== null
                        ) {
                          void deepLUsageStore.load(value);
                        }
                        rememberChoices();
                      }}
                    />
                    <Select
                      testID="document-route"
                      size="sm"
                      accessibilityLabel={t("documentTranslation.route")}
                      placeholder={t("documentTranslation.route")}
                      leading={
                        <Icon
                          name={documentRouteIconName(route())}
                          tone="muted-foreground"
                          class="size-4 shrink-0"
                        />
                      }
                      itemLeading={(value) => (
                        <View
                          testID={`document-route-option-icon-${value}`}
                          class="shrink-0 flex-row items-center justify-center"
                        >
                          <Icon
                            name={documentRouteIconName(value)}
                            tone="muted-foreground"
                            class="size-4 shrink-0"
                          />
                        </View>
                      )}
                      items={routeItems()}
                      value={route()}
                      disabled={locked()}
                      labelTooltip
                      onChange={(value) => {
                        if (value === "local" || value === "deepl" || value === "ai") {
                          props.session.setRoute(value);
                          rememberChoices();
                        }
                      }}
                    />
                    <If when={route() === "deepl"}>
                      <Button
                        testID="document-quota"
                        variant="outline"
                        size="sm"
                        class={quotaChipClass()}
                        disabled={activePresetId() === null || quotaState().kind === "loading"}
                        tooltip={quotaTooltip()}
                        accessibilityLabel={quotaLabel()}
                        onPress={handleQuotaPress}
                      >
                        <Text class={quotaTextClass()}>{quotaLabel()}</Text>
                      </Button>
                    </If>
                    <If
                      when={
                        activePreset()?.engine.kind === "deepl" &&
                        !supportsNativeRoute() &&
                        documentTranslationAvailable()
                      }
                    >
                      <Button
                        testID="document-setup-deepl"
                        variant="outline"
                        size="sm"
                        accessibilityLabel={t("documentTranslation.enableDocumentTranslation")}
                        onPress={() => setupOpen.set(true)}
                      >
                        <Icon name="mdi:key-outline" tone="foreground" class="size-4 shrink-0" />
                        <Text class="text-sm font-medium text-foreground">
                          {t("documentTranslation.enableDocumentTranslation")}
                        </Text>
                      </Button>
                    </If>
                  </View>

                  <View
                    testID="document-language-bar"
                    class="flex-row items-center rounded-xl border border-border bg-card px-1.5 py-0.5 shadow-control"
                  >
                    <Select
                      testID="document-source"
                      variant="ghost-chip"
                      size="sm"
                      labelTooltip
                      accessibilityLabel={t("documentTranslation.source")}
                      items={sourceLanguageItems()}
                      value={props.view.sourceLanguage}
                      displayLabel={sourceDisplayLabel()}
                      labelClass="font-medium text-foreground"
                      disabled={locked()}
                      onChange={(value) => {
                        if (
                          value === AUTO_LANGUAGE ||
                          (value !== null &&
                            (route() === "local" || route() === "ai"
                              ? isLanguageId(value)
                              : SOURCE_IDS.has(value)))
                        ) {
                          props.session.setSource(value as SourceLanguageId);
                          rememberChoices();
                        }
                      }}
                    />
                    <Button
                      testID="document-swap-languages"
                      variant="ghost"
                      size="icon-xs"
                      disabled={!canSwap()}
                      tooltip={canSwap() ? t("documentTranslation.swapLanguages") : undefined}
                      accessibilityLabel={t("documentTranslation.swapLanguages")}
                      onPress={() => {
                        props.session.swapLanguages();
                        rememberChoices();
                      }}
                    >
                      <Icon
                        name="mdi:swap-horizontal"
                        tone={canSwap() ? "foreground" : "muted-foreground"}
                        class="size-3.5 shrink-0"
                      />
                    </Button>
                    <Select
                      testID="document-target"
                      variant="ghost-chip"
                      size="sm"
                      align="end"
                      labelTooltip
                      accessibilityLabel={t("documentTranslation.target")}
                      items={targetLanguageItems()}
                      value={props.view.targetLanguage}
                      disabled={locked()}
                      labelClass="font-medium text-foreground"
                      onChange={(value) => {
                        if (
                          value === AUTO_LANGUAGE ||
                          (value !== null &&
                            (route() === "local" || route() === "ai"
                              ? isLanguageId(value)
                              : TARGET_IDS.has(value)))
                        ) {
                          props.session.setTarget(value as TargetLanguageId);
                          rememberChoices();
                        }
                      }}
                    />
                  </View>
                </View>

                <View class={compact() ? "gap-2.5 p-3" : "gap-3 p-4"}>
                  <If
                    when={
                      route() === "local" &&
                      (props.view.fileName ?? "").toLowerCase().endsWith(".docx")
                    }
                  >
                    <InlineNotice
                      testID="document-scope-note"
                      tone="neutral"
                      message={t("documentTranslation.scopeDocx")}
                    />
                  </If>
                  <View
                    testID="document-drop"
                    onFileDragEnter={() => {
                      if (!locked()) dragging.set(true);
                    }}
                    onFileDragLeave={() => dragging.set(false)}
                    onFileDrop={(event) => {
                      dragging.set(false);
                      void handleFileDrop(event);
                    }}
                    class={
                      aiTimelineMode()
                        ? "w-full min-w-0 gap-4 rounded-xl bg-card"
                        : `${compact() ? "min-h-40 gap-3 px-5 py-5" : "min-h-56 gap-4 px-6 py-8"} items-center justify-center rounded-xl border border-dashed ${motion.navigationFeedback} ${
                            dragging() && !locked()
                              ? "border-brand bg-brand-soft"
                              : "border-border bg-surface-subtle"
                          }`
                    }
                  >
                    <If
                      when={hasFile()}
                      else={
                        <>
                          <View class="size-12 items-center justify-center rounded-xl border border-border bg-card shadow-control">
                            <Icon name="mdi:file-upload-outline" tone="brand" class="size-6" />
                          </View>
                          <View class="items-center gap-1">
                            <Text class="text-center text-base font-semibold text-foreground">
                              {dragging()
                                ? t("documentTranslation.dropHint")
                                : t("documentTranslation.empty")}
                            </Text>
                            <Text class="text-center text-xs text-muted-foreground">
                              {t(
                                route() === "ai"
                                  ? "documentTranslation.emptySubAi"
                                  : route() === "local"
                                    ? "documentTranslation.emptySubLocal"
                                    : "documentTranslation.emptySub",
                              )}
                            </Text>
                          </View>
                          <Button
                            testID="document-open"
                            variant="outline"
                            size="md"
                            disabled={locked()}
                            accessibilityLabel={t("documentTranslation.open")}
                            onPress={() => void handleChooseFile()}
                          >
                            <Icon name="mdi:folder-outline" tone="brand" class="size-4 shrink-0" />
                            <Text class="text-sm font-medium text-foreground">
                              {t("documentTranslation.open")}
                            </Text>
                          </Button>
                        </>
                      }
                    >
                      <If
                        when={aiTimelineMode()}
                        else={
                          <View class="w-full max-w-lg items-center gap-4">
                            <View class="size-12 items-center justify-center rounded-xl bg-brand-soft">
                              <Icon
                                name={documentFileIconName(props.view.fileName ?? "")}
                                tone="brand"
                                class="size-6"
                              />
                            </View>

                            <View class="items-center gap-1.5">
                              <Text
                                testID="document-file-name"
                                class="text-center text-base font-semibold text-foreground"
                              >
                                {props.view.fileName ?? ""}
                              </Text>
                              <View class="flex-row flex-wrap items-center justify-center gap-2">
                                <If when={documentFormatTag(props.view.fileName ?? "") !== null}>
                                  <Badge
                                    label={documentFormatTag(props.view.fileName ?? "") ?? ""}
                                    tone="neutral"
                                    pill
                                  />
                                </If>
                                <If when={props.view.fileBytes !== null}>
                                  <Text class="text-xs tabular-nums text-muted-foreground">
                                    {formatFileSize(props.view.fileBytes ?? 0)}
                                  </Text>
                                </If>
                                <If
                                  when={
                                    props.view.resolvedTargetLanguage !== null &&
                                    props.view.targetLanguage === AUTO_LANGUAGE
                                  }
                                >
                                  <Badge
                                    testID="document-resolved-target"
                                    label={getLanguageLabel(props.view.resolvedTargetLanguage!)}
                                    tone="neutral"
                                    pill
                                  />
                                </If>
                                <If when={phaseLabel(phase(), route()) !== null}>
                                  <Badge
                                    label={phaseLabel(phase(), route()) ?? ""}
                                    tone={phaseBadgeTone(phase())}
                                    pill
                                  />
                                </If>
                              </View>
                            </View>

                            <If when={route() === "ai" && props.view.aiTimeline !== null}>
                              <AiDocumentProgressCard
                                snapshot={props.view.aiTimeline!}
                                activities={props.view.aiActivities}
                                activitiesOmitted={props.view.aiActivitiesOmitted}
                                failureCode={props.view.failureDiagnostic?.code ?? null}
                                failureTechnical={props.view.failureDiagnostic?.technical ?? null}
                                compact={compact}
                              />
                            </If>

                            <If
                              when={
                                locked() && !(route() === "ai" && props.view.aiTimeline !== null)
                              }
                            >
                              <View class="w-full max-w-sm items-center gap-2">
                                <Progress
                                  testID="document-progress"
                                  indeterminate
                                  accessibilityLabel={phaseLabel(phase(), route())}
                                />
                                <Text class="text-xs text-muted-foreground">
                                  {phaseLabel(phase(), route())}
                                </Text>
                                <If when={props.view.localProgress !== null}>
                                  <Text
                                    testID="document-local-progress"
                                    class="text-xs tabular-nums text-muted-foreground"
                                  >
                                    {t("documentTranslation.progress", {
                                      completed: props.view.localProgress?.completedParts ?? 0,
                                      total: props.view.localProgress?.totalParts ?? 0,
                                    })}
                                  </Text>
                                </If>
                              </View>
                            </If>

                            <If when={props.view.billedCharacters !== null}>
                              <Text class="text-xs tabular-nums text-muted-foreground">
                                {t("documentTranslation.billedCharacters", {
                                  count: formatCharacterCount(props.view.billedCharacters ?? 0),
                                })}
                              </Text>
                            </If>

                            <If when={phase() === "saved" && props.view.savedPath !== null}>
                              <Text class="max-w-full text-center text-xs text-muted-foreground">
                                {props.view.savedPath}
                              </Text>
                            </If>

                            <If when={!locked()}>
                              <View class="flex-row flex-wrap items-center justify-center gap-2">
                                <If when={phase() === "selected" || phase() === "failed"}>
                                  <Button
                                    testID="document-open"
                                    variant="outline"
                                    size="sm"
                                    label={t("documentTranslation.replaceFile")}
                                    onPress={() => void handleChooseFile()}
                                  />
                                  <Button
                                    testID="document-discard"
                                    variant="ghost"
                                    size="sm"
                                    label={t("documentTranslation.removeFile")}
                                    onPress={() => {
                                      fileError.set(null);
                                      props.session.discard();
                                    }}
                                  />
                                </If>
                                <If
                                  when={
                                    phase() === "saved" &&
                                    props.view.savedPath !== null &&
                                    canOpenFolder(platform.os)
                                  }
                                >
                                  <Button
                                    testID="document-open-folder"
                                    variant="outline"
                                    size="sm"
                                    accessibilityLabel={t("documentTranslation.showInFolder")}
                                    onPress={() => {
                                      const savedPath = props.view.savedPath;
                                      if (savedPath) void openContainingFolder(savedPath);
                                    }}
                                  >
                                    <Icon
                                      name="mdi:folder-outline"
                                      tone="foreground"
                                      class="size-4 shrink-0"
                                    />
                                    <Text class="text-sm font-medium text-foreground">
                                      {t("documentTranslation.showInFolder")}
                                    </Text>
                                  </Button>
                                </If>
                                <If when={phase() === "ready" || phase() === "saved"}>
                                  <Button
                                    testID="document-another"
                                    variant="ghost"
                                    size="sm"
                                    label={t("documentTranslation.translateAnother")}
                                    onPress={() => {
                                      fileError.set(null);
                                      props.session.discard();
                                    }}
                                  />
                                </If>
                              </View>
                            </If>
                          </View>
                        }
                      >
                        <View class="w-full min-w-0 gap-4">
                          <View
                            testID="document-file-header"
                            class={
                              compact()
                                ? "w-full min-w-0 flex-row items-start justify-between gap-3"
                                : "w-full min-w-0 flex-row items-center justify-between gap-3"
                            }
                          >
                            <View
                              testID="document-file-identity"
                              class="min-w-0 flex-1 flex-row items-start gap-3"
                            >
                              <View
                                testID="document-file-icon"
                                class={
                                  compact()
                                    ? "size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft"
                                    : "size-12 shrink-0 items-center justify-center rounded-xl bg-brand-soft"
                                }
                              >
                                <Icon
                                  name={documentFileIconName(props.view.fileName ?? "")}
                                  tone="brand"
                                  class={compact() ? "size-5" : "size-6"}
                                />
                              </View>
                              <View class="min-w-0 flex-1 gap-1">
                                <Text
                                  testID="document-file-name"
                                  class="w-full min-w-0 text-base font-semibold text-foreground"
                                >
                                  {props.view.fileName ?? ""}
                                </Text>
                                <View
                                  testID="document-file-meta"
                                  class="w-full min-w-0 flex-row flex-wrap items-center gap-x-2 gap-y-1"
                                >
                                  <If when={documentFormatTag(props.view.fileName ?? "") !== null}>
                                    <Badge
                                      testID="document-format-badge"
                                      label={documentFormatTag(props.view.fileName ?? "") ?? ""}
                                      tone="neutral"
                                      pill
                                    />
                                  </If>
                                  <If when={props.view.fileBytes !== null}>
                                    <Text class="text-xs tabular-nums text-muted-foreground">
                                      {formatFileSize(props.view.fileBytes ?? 0)}
                                    </Text>
                                  </If>
                                  <Text
                                    testID="document-file-languages"
                                    class="min-w-0 text-xs text-muted-foreground"
                                  >
                                    {metadataLanguageDirection()}
                                  </Text>
                                </View>
                              </View>
                            </View>
                            <Badge
                              testID="document-status-badge"
                              label={statusBadgeLabel()}
                              tone={statusBadgeTone()}
                              pill
                            />
                          </View>

                          <If when={phase() === "saved" && props.view.savedPath !== null}>
                            <Text
                              testID="document-saved-path"
                              class="w-full min-w-0 text-xs text-muted-foreground"
                            >
                              {props.view.savedPath}
                            </Text>
                          </If>

                          <AiDocumentProgressCard
                            snapshot={props.view.aiTimeline!}
                            activities={props.view.aiActivities}
                            activitiesOmitted={props.view.aiActivitiesOmitted}
                            failureCode={props.view.failureDiagnostic?.code ?? null}
                            failureTechnical={props.view.failureDiagnostic?.technical ?? null}
                            compact={compact}
                          />
                        </View>
                      </If>
                    </If>
                  </View>

                  <If when={fileError() !== null}>
                    <InlineNotice
                      testID="document-file-error"
                      tone="destructive"
                      message={fileError() ?? ""}
                      onDismiss={() => fileError.set(null)}
                    />
                  </If>

                  <If when={failureLabel(props.view) !== null}>
                    <InlineNotice
                      testID="document-failure"
                      tone="destructive"
                      message={failureLabel(props.view) ?? ""}
                    />
                  </If>
                  <If when={props.view.retryMayCharge}>
                    <InlineNotice
                      testID="document-retry-charge"
                      tone="warning"
                      message={t("documentTranslation.failures.retry-charge")}
                    />
                  </If>

                  <If when={aiVisionConflict()}>
                    <View
                      testID="document-vision-warning"
                      class="flex-row flex-wrap items-center gap-3 rounded-xl border border-border bg-muted px-3 py-2"
                    >
                      <Icon name="alert-circle" tone="warning" class="size-4 shrink-0" />
                      <Text role="alert" class="min-w-0 flex-1 text-xs text-foreground">
                        {t("documentTranslation.failures.vision")}
                      </Text>
                      <Button
                        testID="document-open-presets"
                        variant="outline"
                        size="sm"
                        label={t("documentTranslation.goToPresets")}
                        onPress={() => props.onOpenPresets()}
                      />
                    </View>
                  </If>

                  <If when={sameLanguageConflict() && props.view.failure === null}>
                    <InlineNotice
                      testID="document-language-warning"
                      tone="warning"
                      message={t("documentTranslation.failures.same-language")}
                    />
                  </If>

                  <If when={formatMismatch() && props.view.failure === null}>
                    <InlineNotice
                      testID="document-format-warning"
                      tone="warning"
                      message={formatMismatchMessage()}
                    />
                  </If>

                  <If when={pdfiumPromptVisible()}>
                    <View
                      testID="document-pdfium-notice"
                      class="flex-row flex-wrap items-center gap-3 rounded-xl border border-border bg-muted px-3 py-2"
                    >
                      <Icon name="file-pdf" tone="muted-foreground" class="size-4 shrink-0" />
                      <View class="min-w-0 flex-1 gap-1.5">
                        <Text testID="document-pdfium-message" class="text-xs text-foreground">
                          {pdfiumMessage()}
                        </Text>
                        <If when={pdfium.status() === "downloading"}>
                          <Progress
                            testID="document-pdfium-progress"
                            value={pdfium.progress()}
                            accessibilityLabel={pdfiumMessage()}
                          />
                        </If>
                      </View>
                      <If when={pdfium.status() === "missing"}>
                        <Button
                          testID="document-pdfium-download"
                          variant="primary"
                          size="sm"
                          label={t("documentTranslation.pdfium.download")}
                          onPress={() => void pdfium.download()}
                        />
                      </If>
                      <If when={pdfium.status() === "downloading"}>
                        <Button
                          testID="document-pdfium-cancel"
                          variant="outline"
                          size="sm"
                          label={t("documentTranslation.cancel")}
                          onPress={() => pdfium.cancel()}
                        />
                      </If>
                      <If when={pdfium.status() === "error"}>
                        <Button
                          testID="document-pdfium-retry"
                          variant="primary"
                          size="sm"
                          label={t("documentTranslation.pdfium.retry")}
                          onPress={() => void pdfium.download()}
                        />
                      </If>
                    </View>
                  </If>
                </View>

                <View
                  class={`flex-row flex-wrap items-center justify-between border-t border-border bg-card ${
                    compact() ? "gap-2 px-4 py-2.5" : "gap-3 px-5 py-3.5"
                  }`}
                >
                  <View class="min-w-0 flex-1 flex-row items-center gap-2">
                    <If when={footerHint() !== null}>
                      <Icon name="info" tone="muted-foreground" class="size-4 shrink-0" />
                      <Text testID="document-footer-hint" class="text-xs text-muted-foreground">
                        {footerHint()}
                      </Text>
                    </If>
                  </View>

                  <If
                    when={locked()}
                    else={
                      <If
                        when={phase() === "ready"}
                        else={
                          <If
                            when={phase() === "saved"}
                            else={
                              <If
                                when={phase() === "failed" && props.view.retry !== null}
                                else={
                                  <Button
                                    testID="document-start"
                                    variant="primary"
                                    size="md"
                                    disabled={!canStart()}
                                    accessibilityLabel={startActionLabel()}
                                    onPress={() => void props.session.start()}
                                  >
                                    <Icon
                                      name="mdi:play"
                                      tone="primary-foreground"
                                      class="size-4 shrink-0"
                                    />
                                    <Text class="text-sm font-medium text-primary-foreground">
                                      {startActionLabel()}
                                    </Text>
                                  </Button>
                                }
                              >
                                <If
                                  when={
                                    props.view.retry === "confirm" || props.view.retry === "ai-step"
                                  }
                                  else={
                                    <Button
                                      testID="document-retry"
                                      variant="primary"
                                      size="md"
                                      accessibilityLabel={t("documentTranslation.checkAgain")}
                                      onPress={() => void props.session.checkAgain()}
                                    >
                                      <Icon
                                        name="mdi:refresh"
                                        tone="primary-foreground"
                                        class="size-4 shrink-0"
                                      />
                                      <Text class="text-sm font-medium text-primary-foreground">
                                        {t("documentTranslation.checkAgain")}
                                      </Text>
                                    </Button>
                                  }
                                >
                                  <View class="flex-row items-center gap-2">
                                    <Button
                                      testID="document-cancel-ai"
                                      variant="outline"
                                      size="md"
                                      label={t("documentTranslation.cancel")}
                                      onPress={() => props.session.cancelAi()}
                                    />
                                    <Button
                                      testID="document-retry"
                                      variant="primary"
                                      size="md"
                                      accessibilityLabel={retryActionLabel()}
                                      onPress={() => void props.session.checkAgain()}
                                    >
                                      <Icon
                                        name="mdi:refresh"
                                        tone="primary-foreground"
                                        class="size-4 shrink-0"
                                      />
                                      <Text class="text-sm font-medium text-primary-foreground">
                                        {retryActionLabel()}
                                      </Text>
                                    </Button>
                                  </View>
                                </If>
                              </If>
                            }
                          >
                            <View class="flex-row flex-wrap items-center justify-end gap-2">
                              <Button
                                testID="document-retranslate"
                                variant="ghost"
                                size="md"
                                accessibilityLabel={t("documentTranslation.retranslate")}
                                onPress={() => void props.session.retranslate()}
                              >
                                <Icon
                                  name="mdi:refresh"
                                  tone="muted-foreground"
                                  class="size-4 shrink-0"
                                />
                                <Text class="text-sm font-medium text-foreground">
                                  {t("documentTranslation.retranslate")}
                                </Text>
                              </Button>
                              <If when={aiTimelineMode()}>
                                <Button
                                  testID="document-another"
                                  variant="outline"
                                  size="md"
                                  label={t("documentTranslation.translateAnother")}
                                  onPress={() => {
                                    fileError.set(null);
                                    props.session.discard();
                                  }}
                                />
                              </If>
                              <Button
                                testID="document-open-result"
                                variant="primary"
                                size="md"
                                disabled={props.view.savedPath === null}
                                accessibilityLabel={t("documentTranslation.openResult")}
                                onPress={() => {
                                  if (props.view.savedPath)
                                    void openTranslatedPath(props.view.savedPath);
                                }}
                              >
                                <Icon
                                  name="mdi:open-in-new"
                                  tone="primary-foreground"
                                  class="size-4 shrink-0"
                                />
                                <Text class="text-sm font-medium text-primary-foreground">
                                  {t("documentTranslation.openResult")}
                                </Text>
                              </Button>
                            </View>
                          </If>
                        }
                      >
                        <View class="flex-row flex-wrap items-center justify-end gap-2">
                          <Button
                            testID="document-retranslate"
                            variant="ghost"
                            size="md"
                            accessibilityLabel={t("documentTranslation.retranslate")}
                            onPress={() => void props.session.retranslate()}
                          >
                            <Icon
                              name="mdi:refresh"
                              tone="muted-foreground"
                              class="size-4 shrink-0"
                            />
                            <Text class="text-sm font-medium text-foreground">
                              {t("documentTranslation.retranslate")}
                            </Text>
                          </Button>
                          <If when={aiTimelineMode()}>
                            <Button
                              testID="document-another"
                              variant="outline"
                              size="md"
                              label={t("documentTranslation.translateAnother")}
                              onPress={() => {
                                fileError.set(null);
                                props.session.discard();
                              }}
                            />
                          </If>
                          <Button
                            testID="document-save"
                            variant="primary"
                            size="md"
                            accessibilityLabel={t("documentTranslation.saveAs")}
                            onPress={() => void props.session.save()}
                          >
                            <Icon
                              name="mdi:download-outline"
                              tone="primary-foreground"
                              class="size-4 shrink-0"
                            />
                            <Text class="text-sm font-medium text-primary-foreground">
                              {t("documentTranslation.saveAs")}
                            </Text>
                          </Button>
                        </View>
                      </If>
                    }
                  >
                    <View class="flex-row items-center gap-2">
                      <If when={canCancelAi()}>
                        <Button
                          testID="document-cancel-ai"
                          variant="outline"
                          size="md"
                          label={t("documentTranslation.cancel")}
                          onPress={cancelAi}
                        />
                      </If>
                      <If when={route() !== "ai"}>
                        <Button
                          testID="document-busy"
                          variant="primary"
                          size="md"
                          disabled
                          label={phaseLabel(phase(), route()) ?? t("documentTranslation.start")}
                        />
                      </If>
                    </View>
                  </If>
                </View>
              </Card>

              <DocumentHistorySection
                entries={documentHistoryStore.entries()}
                onOpenFile={(entry) => void openTranslatedPath(entry.savedPath)}
                onOpenFolder={(entry) => void openContainingFolder(entry.savedPath)}
                onRemove={(id) => void documentHistoryStore.remove(id)}
                onClear={() =>
                  void (async () => {
                    await documentHistoryStore.clear();
                    await props.session.clearAiCache();
                  })()
                }
              />
            </View>
          </If>
        </View>
      </Scroll>

      <DeepLSetupDialog
        open={setupOpen()}
        existingAccounts={unoptedDeepLAccounts()}
        onOpenChange={(nextOpen) => setupOpen.set(nextOpen)}
        onConnected={(presetId) => {
          props.session.refresh();
          props.session.setPreset(presetId);
          props.session.setRoute("deepl");
          rememberChoices();
        }}
      />
    </View>
  );
}
