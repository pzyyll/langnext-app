import { createLogger, type Logger } from "../../services/log";
import {
  AUTO_LANGUAGE,
  isLanguageId,
  type LanguageId,
  type SourceLanguageId,
  type TargetLanguageId,
} from "../../framework/languages";
import type { ChannelBinding, HostServices } from "../../framework/integrations";
import type {
  DocumentTranslationInput,
  DocumentTranslationJob,
  DocumentTranslationPhase,
} from "../../integrations/document-translation";
import { toDeepLSourceLanguage, toDeepLTargetLanguage } from "../../modules/deepl/languages";
import { GEMINI_INTERACTIONS_API } from "../../modules/ai/apis/gemini-interactions/shared";
import type { AiClientInput } from "../../modules/ai/runtime/client";
import type { ModelFacts } from "../../modules/ai/contracts/model";
import { resolveEffectiveCapabilities } from "../models/model-helpers";
import { modelsStore, resolveSavedModelRequest } from "../models/store";
import type {
  AiDocumentActivity,
  AiDocumentExecutionEvent,
  AiDocumentFailureCategory,
  AiDocumentFailureTechnical,
  AiDocumentJobFailureCode,
  AiDocumentJobResult,
  AiTimelineSnapshot,
} from "./agent/ai-job";
import {
  adoptAiTimelineSnapshot,
  applyAiTimelineExecutionEvent,
  resumeAiTimelineSnapshot,
  setAiTimelineHostState,
  settleAiTimelineSnapshot,
  startAwaitingAiTimeline,
  unresolvedAiTimelineRepair,
  type AiDocumentTimelineSnapshot,
} from "./ai-document-progress";
import { PdfiumRuntimeNative } from "langnext-native";
import { presetFingerprint as documentPresetFingerprint } from "./agent/recovery";
import type { DocumentSaveResult } from "../../platform/document-files";
import type { LanguageDetectionFailureCode } from "../language-detection/detect";
import type {
  EnabledDetectionChannel,
  LanguageDetectionSnapshot,
} from "../language-detection/preferences";
import {
  resolveTargetLanguage,
  type LanguageResolutionFailureCode,
} from "../language-detection/resolve";
import { supportsNativeDocumentTranslation } from "../presets/store";
import type { TranslationPreset } from "../presets/types";
import type {
  LocalTextJob,
  LocalTextJobDetection,
  LocalTextJobProgress,
  LocalTextJobResult,
} from "./local-text-job";
import { supportsDocumentFormat, type DocumentTranslationRoute } from "./route";

/** Wait between status calls when DeepL does not send Retry-After. */
export const DOCUMENT_STATUS_DELAY_MS = 2_000;

export type DocumentSessionPhase =
  | "no-preset"
  | "empty"
  | "selected"
  | "preparing"
  | "detecting"
  | "uploading"
  | "processing"
  | "ready"
  | "saving"
  | "saved"
  | "failed";

export type DocumentSessionFailure =
  | "no-preset"
  | "missing-key"
  | "storage"
  | "changed"
  | "unsupported-language"
  | "same-language"
  | "resolution"
  | "upload-unknown"
  | "poll"
  | "provider"
  | "download-unknown"
  | "save"
  | "prepare"
  | "unsupported-format"
  | "translation"
  | "empty-response"
  | "segment-too-large"
  | "limit"
  | "render"
  | "vision"
  | "model"
  | "timeline-required"
  | "missing-pdfium"
  | "needs-confirmation";

export type DocumentResolutionFailure = LanguageResolutionFailureCode | "unreadable-sample";

/** The AI job's failure code plus the durable run reason and provider detail. */
export interface AiDocumentFailureDiagnostic {
  code: AiDocumentJobFailureCode;
  reason: string | null;
  detail: string | null;
  failureCategory?: AiDocumentFailureCategory;
  httpStatus?: number;
  technical?: AiDocumentFailureTechnical;
}

export type DocumentSourceDetectionResult =
  | { ok: true; language: LanguageId }
  | { ok: false; code: LanguageDetectionFailureCode | "unreadable-sample" };

export interface DocumentSessionFile {
  name: string;
  bytes: Uint8Array;
  mediaType: string;
  sourcePath?: string | null;
}

export interface DocumentSessionView {
  phase: DocumentSessionPhase;
  route: DocumentTranslationRoute;
  supportsNativeRoute: boolean;
  supportsAiRoute: boolean;
  failure: DocumentSessionFailure | null;
  failureDiagnostic: AiDocumentFailureDiagnostic | null;
  resolutionFailure: DocumentResolutionFailure | null;
  fileName: string | null;
  fileBytes: number | null;
  presetId: string | null;
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
  detectedSourceLanguage: LanguageId | null;
  resolvedTargetLanguage: LanguageId | null;
  billedCharacters: number | null;
  savedPath: string | null;
  localProgress: { completedParts: number; totalParts: number } | null;
  aiTimeline: AiDocumentTimelineSnapshot | null;
  aiActivities: AiDocumentActivity[];
  aiActivitiesOmitted: number;
  retry: "status" | "download" | "translate" | "confirm" | "ai-step" | null;
  retryMayCharge: boolean;
}

interface DocumentChannel {
  execute(
    binding: ChannelBinding,
    input: DocumentTranslationInput,
    host: HostServices,
  ): Promise<DocumentTranslationJob>;
}

export interface DocumentSessionSavedInfo {
  fileName: string;
  savedPath: string;
  sourceLanguage: SourceLanguageId;
  targetLanguage: LanguageId;
  billedCharacters: number | null;
  fileBytes: number;
}

/** The resolved model and input passed to the task-scoped AI document job port. */
export interface AiDocumentJobRequest {
  name: string;
  bytes: Uint8Array;
  sourceLanguage: LanguageId;
  targetLanguage: LanguageId;
  connection: AiClientInput;
  modelKey: string;
  maxTokens?: number | null;
  facts?: ModelFacts;
  presetFingerprint: string;
  providerSessionId: string;
  /** Explicit retranslate: ignore a completed cached task and start with fresh state. */
  forceNew?: boolean;
  signal: AbortSignal;
  onTimeline?: (snapshot: AiTimelineSnapshot) => void;
  onDocumentEvent?: (event: AiDocumentExecutionEvent) => void;
  onActivity?: (activity: AiDocumentActivity) => void;
}

/** One AI document job invocation owned by the session. */
export interface AiDocumentJobControl {
  start(): Promise<AiDocumentJobResult>;
  /** Resume a task whose previous invocation ended before a result. */
  resume?(options?: {
    confirmUnknown?: boolean;
    manualRepair?: boolean;
  }): Promise<AiDocumentJobResult>;
  cancel(): void;
}

interface PendingAiConfirmation {
  control: AiDocumentJobControl;
  token: number;
  fileVersion: number;
  presetId: string;
  presetUpdatedAt: string;
  route: DocumentTranslationRoute;
  source: SourceLanguageId;
  target: TargetLanguageId;
}

/** A finished route view kept in memory for switching translation engines with the same file. */
interface StoredRouteResult {
  fileVersion: number;
  presetId: string | null;
  source: SourceLanguageId;
  target: TargetLanguageId;
  phase: "ready" | "saved";
  localBytes: Uint8Array | null;
  aiBytes: Uint8Array | null;
  downloaded: Uint8Array | null;
  localProgress: DocumentSessionView["localProgress"];
  aiTimeline: AiDocumentTimelineSnapshot | null;
  aiActivities: AiDocumentActivity[];
  aiActivitiesOmitted: number;
  billedCharacters: number | null;
  savedPath: string | null;
  shownResolvedTarget: LanguageId | null;
  shownFile: string | null;
  shownBytes: number | null;
  detectedCache: { fileVersion: number; detectors: string; language: LanguageId } | null;
}

export interface DocumentSessionPorts {
  presets(): readonly TranslationPreset[];
  readCredential(presetId: string): Promise<string | null>;
  channel(): DocumentChannel | null;
  createAiJob?: (request: AiDocumentJobRequest) => AiDocumentJobControl;
  /** Drops cached completed AI results when translation history is cleared. */
  clearAiCache?: () => Promise<void>;
  /** Local PDFium readiness check used before opening an AI PDF job. */
  pdfiumReady?: () => boolean | Promise<boolean>;
  /** Run source language detection on the AI inspected sample when available. */
  detectAiSourceLanguage?: (
    file: DocumentSessionFile,
    detectors: readonly EnabledDetectionChannel[],
    signal: AbortSignal,
  ) => Promise<DocumentSourceDetectionResult>;
  sleep(ms: number): Promise<void>;
  save(input: {
    name: string;
    bytes: Uint8Array;
    sourcePath: string | null;
    targetLanguage: string;
  }): Promise<DocumentSaveResult>;
  detectionSnapshot?: () => LanguageDetectionSnapshot;
  detectSourceLanguage?: (
    file: DocumentSessionFile,
    detectors: readonly EnabledDetectionChannel[],
    signal: AbortSignal,
  ) => Promise<DocumentSourceDetectionResult>;
  /** Local prose detection; receives the prepared sample, never raw file bytes. */
  detectTextLanguage?: (
    sample: string,
    detectors: readonly EnabledDetectionChannel[],
    signal: AbortSignal,
  ) => Promise<LocalTextJobDetection>;
  /** Creates one local translation operation with its progress callback. */
  createLocalJob?: (onProgress?: (progress: LocalTextJobProgress) => void) => LocalTextJob;
  onTranslated?: (presetId: string) => void;
  onSaved?: (entry: DocumentSessionSavedInfo) => void;
  log?: Pick<Logger, "warn">;
  onChange?: () => void;
}

interface Snapshot {
  presetId: string;
  credentialRef: string;
  presetUpdatedAt: string;
  route: DocumentTranslationRoute;
  fileVersion: number;
  source: SourceLanguageId;
  target: TargetLanguageId;
  channel: DocumentChannel | null;
}

const EMPTY_DETECTION_SNAPSHOT: LanguageDetectionSnapshot = {
  detectors: [],
  nativeLanguage: null,
  preferredTranslationLanguage: null,
};

function detectorSignature(detectors: readonly EnabledDetectionChannel[]): string {
  return detectors
    .map(
      (detector) =>
        `${detector.id}:${JSON.stringify(detector.binding.config)}:${detector.binding.credentialRef ?? ""}`,
    )
    .join("\u0000");
}

/** One in-memory document job with Quick Translate-compatible auto target resolution. */
export function createDocumentSession(ports: DocumentSessionPorts) {
  const log = ports.log ?? createLogger("document-translation/session");
  let token = 0;
  let running = false;
  let fileVersion = 0;
  let presetId: string | null = null;
  let source: SourceLanguageId = AUTO_LANGUAGE;
  let target: TargetLanguageId = AUTO_LANGUAGE;
  let file: DocumentSessionFile | null = null;
  let downloaded: Uint8Array | null = null;
  let job: DocumentTranslationJob | null = null;
  let localJob: LocalTextJob | null = null;
  let localBytes: Uint8Array | null = null;
  let aiJob: AiDocumentJobControl | null = null;
  let aiConfirmation: PendingAiConfirmation | null = null;
  let aiStepRetry: PendingAiConfirmation | null = null;
  let aiBytes: Uint8Array | null = null;
  let localProgress: DocumentSessionView["localProgress"] = null;
  let aiTimeline: AiDocumentTimelineSnapshot | null = null;
  let aiActivities: AiDocumentActivity[] = [];
  let aiActivitiesOmitted = 0;
  let aiAttempt = 0;
  let aiManualRetry = false;
  let detectAbort: AbortController | null = null;
  let detectedCache: { fileVersion: number; detectors: string; language: LanguageId } | null = null;
  let billedCharacters: number | null = null;
  let savedPath: string | null = null;
  let failure: DocumentSessionFailure | null = null;
  let failureDiagnostic: AiDocumentFailureDiagnostic | null = null;
  let resolutionFailure: DocumentResolutionFailure | null = null;
  let retry: DocumentSessionView["retry"] = null;
  let retryMayCharge = false;
  let route: DocumentTranslationRoute = "local";
  let routeExplicit = false;
  syncSelection({ allowNativeDefault: true });
  let phase: DocumentSessionPhase = idlePhase();
  let shownPreset: string | null = presetId;
  let shownRoute: DocumentTranslationRoute | null = route;
  let shownSupportsNative = supportsNative(findPreset(presetId));
  let shownSupportsAi = supportsAi(findPreset(presetId));
  let shownSource: SourceLanguageId = AUTO_LANGUAGE;
  let shownTarget: TargetLanguageId = AUTO_LANGUAGE;
  let shownResolvedTarget: LanguageId | null = null;
  let shownFile: string | null = null;
  let shownBytes: number | null = null;
  const routeResults = new Map<DocumentTranslationRoute, StoredRouteResult>();

  function enabledPresets(): TranslationPreset[] {
    return ports.presets().filter((preset) => preset.enabled);
  }

  function supportsNative(preset: TranslationPreset | null | undefined): boolean {
    return preset != null && supportsNativeDocumentTranslation(preset, ports.channel() !== null);
  }

  function supportsAi(preset: TranslationPreset | null | undefined): boolean {
    return preset != null && preset.enabled && preset.engine.kind === "ai";
  }

  function findPreset(id: string | null): TranslationPreset | null {
    if (id === null) return null;
    return enabledPresets().find((item) => item.id === id) ?? null;
  }

  function sanitizeLanguagesForRoute(nextRoute: DocumentTranslationRoute) {
    if (nextRoute !== "deepl") return;
    if (source !== AUTO_LANGUAGE && toDeepLSourceLanguage(source) === null) {
      source = AUTO_LANGUAGE;
    }
    if (target !== AUTO_LANGUAGE && toDeepLTargetLanguage(target) === null) {
      target = AUTO_LANGUAGE;
    }
  }

  function detectionSnapshot(): LanguageDetectionSnapshot {
    return ports.detectionSnapshot?.() ?? EMPTY_DETECTION_SNAPSHOT;
  }

  function currentDetectedSource(detectors = detectionSnapshot().detectors): LanguageId | null {
    if (!file || detectedCache === null) return null;
    if (detectedCache.fileVersion !== fileVersion) return null;
    if (detectedCache.detectors !== detectorSignature(detectors)) return null;
    return detectedCache.language;
  }

  function defaultRouteForPreset(preset: TranslationPreset | null): DocumentTranslationRoute {
    if (supportsAi(preset)) return "ai";
    return supportsNative(preset) ? "deepl" : "local";
  }

  function syncSelection(options?: { allowNativeDefault?: boolean }) {
    const list = enabledPresets();
    if (list.length === 0) {
      presetId = null;
      route = "local";
      return;
    }
    let current = findPreset(presetId);
    if (current === null) {
      current = list[0]!;
      presetId = current.id;
      if (options?.allowNativeDefault && !routeExplicit) {
        route = defaultRouteForPreset(current);
      }
    }
    if (route === "deepl" && !supportsNative(current)) {
      route = "local";
    }
    if (route === "ai" && !supportsAi(current)) {
      route = "local";
    }
  }

  function idlePhase(): DocumentSessionPhase {
    if (enabledPresets().length === 0) return "no-preset";
    return file ? "selected" : "empty";
  }

  function live(current: number): boolean {
    return current === token;
  }

  function touch() {
    ports.onChange?.();
  }

  function abortDetection() {
    if (detectAbort !== null) {
      detectAbort.abort();
      detectAbort = null;
    }
  }

  function clearAiRunState() {
    aiTimeline = null;
    aiActivities = [];
    aiActivitiesOmitted = 0;
    aiAttempt = 0;
    aiManualRetry = false;
    aiStepRetry = null;
    aiConfirmation = null;
  }

  function rememberRouteResult(): void {
    if (phase !== "ready" && phase !== "saved") return;
    routeResults.set(route, {
      fileVersion,
      presetId,
      source,
      target,
      phase,
      localBytes,
      aiBytes,
      downloaded,
      localProgress,
      aiTimeline,
      aiActivities: [...aiActivities],
      aiActivitiesOmitted,
      billedCharacters,
      savedPath,
      shownResolvedTarget,
      shownFile,
      shownBytes,
      detectedCache: detectedCache === null ? null : { ...detectedCache },
    });
  }

  function restoreRouteResult(next: DocumentTranslationRoute): boolean {
    const saved = routeResults.get(next);
    if (!saved) return false;
    if (
      saved.fileVersion !== fileVersion ||
      saved.presetId !== presetId ||
      saved.source !== source ||
      saved.target !== target
    ) {
      routeResults.delete(next);
      return false;
    }
    phase = saved.phase;
    localBytes = saved.localBytes;
    aiBytes = saved.aiBytes;
    downloaded = saved.downloaded;
    localProgress = saved.localProgress;
    aiTimeline = saved.aiTimeline;
    aiActivities = saved.aiActivities;
    aiActivitiesOmitted = saved.aiActivitiesOmitted;
    billedCharacters = saved.billedCharacters;
    savedPath = saved.savedPath;
    shownResolvedTarget = saved.shownResolvedTarget;
    shownFile = saved.shownFile;
    shownBytes = saved.shownBytes;
    detectedCache = saved.detectedCache;
    return true;
  }

  function appendAiActivity(activity: AiDocumentActivity) {
    if (aiActivities.length < 50) {
      aiActivities = [...aiActivities, activity];
      return;
    }
    aiActivities = [...aiActivities.slice(-49), activity];
    aiActivitiesOmitted += 1;
  }

  function recordAiAttempt(): void {
    aiAttempt += 1;
    appendAiActivity({ id: `attempt-${aiAttempt}`, kind: "attempt", attempt: aiAttempt });
  }

  /** Stops the current operation and makes every pending callback stale. */
  function resetOperation(keepRouteResults = false) {
    if (!keepRouteResults) routeResults.clear();
    token += 1;
    abortDetection();
    running = false;
    job = null;
    localJob?.cancel();
    localJob = null;
    aiJob?.cancel();
    aiJob = null;
    clearAiRunState();
    downloaded = null;
    localBytes = null;
    aiBytes = null;
    localProgress = null;
    retryMayCharge = false;
  }

  function showIdle() {
    syncSelection();
    aiConfirmation = null;
    const nextPhase = idlePhase();
    const nextSupportsNative = supportsNative(findPreset(presetId));
    const nextSupportsAi = supportsAi(findPreset(presetId));
    const nextFile = file?.name ?? null;
    const nextBytes = file ? file.bytes.byteLength : null;
    const changed =
      phase !== nextPhase ||
      failure !== null ||
      resolutionFailure !== null ||
      retry !== null ||
      shownRoute !== route ||
      shownSupportsNative !== nextSupportsNative ||
      shownSupportsAi !== nextSupportsAi ||
      localProgress !== null ||
      aiTimeline !== null ||
      aiActivities.length > 0 ||
      aiActivitiesOmitted > 0 ||
      retryMayCharge ||
      localBytes !== null ||
      aiBytes !== null ||
      billedCharacters !== null ||
      savedPath !== null ||
      shownPreset !== presetId ||
      shownSource !== source ||
      shownTarget !== target ||
      shownResolvedTarget !== null ||
      shownFile !== nextFile ||
      shownBytes !== nextBytes;
    phase = nextPhase;
    failure = null;
    failureDiagnostic = null;
    resolutionFailure = null;
    retry = null;
    localProgress = null;
    clearAiRunState();
    retryMayCharge = false;
    localBytes = null;
    aiBytes = null;
    billedCharacters = null;
    savedPath = null;
    shownPreset = presetId;
    shownRoute = route;
    shownSupportsNative = nextSupportsNative;
    shownSupportsAi = nextSupportsAi;
    shownSource = source;
    shownTarget = target;
    shownResolvedTarget = null;
    shownFile = nextFile;
    shownBytes = nextBytes;
    if (changed) touch();
  }

  function fail(
    current: number,
    reason: DocumentSessionFailure,
    next: DocumentSessionView["retry"] = null,
    nextResolution: DocumentResolutionFailure | null = null,
  ) {
    if (!live(current)) return;
    running = false;
    phase = "failed";
    failure = reason;
    failureDiagnostic = null;
    clearAiRunState();
    resolutionFailure = nextResolution;
    retry = next;
    localProgress = null;
    if (next !== "translate") retryMayCharge = false;
    log.warn("Document translation needs attention.");
    touch();
  }

  function failIdle(
    reason: DocumentSessionFailure,
    nextResolution: DocumentResolutionFailure | null = null,
  ) {
    phase = "failed";
    failure = reason;
    failureDiagnostic = null;
    clearAiRunState();
    resolutionFailure = nextResolution;
    retry = null;
    localProgress = null;
    retryMayCharge = false;
    touch();
  }

  function matches(snapshot: Snapshot): boolean {
    if (route !== snapshot.route) return false;
    if (presetId !== snapshot.presetId || fileVersion !== snapshot.fileVersion) return false;
    if (source !== snapshot.source || target !== snapshot.target) return false;
    if (snapshot.route === "local") {
      const preset = findPreset(snapshot.presetId);
      return preset?.updatedAt === snapshot.presetUpdatedAt;
    }
    if (snapshot.route === "ai") {
      const preset = findPreset(snapshot.presetId);
      return preset !== null && supportsAi(preset) && preset.updatedAt === snapshot.presetUpdatedAt;
    }
    if (snapshot.channel === null || ports.channel() !== snapshot.channel) return false;
    const preset = findPreset(snapshot.presetId);
    return (
      preset !== null &&
      supportsNative(preset) &&
      preset.engine.kind === "deepl" &&
      preset.engine.credentialRef === snapshot.credentialRef
    );
  }

  function validateConcreteLanguages(
    nextSource: SourceLanguageId,
    nextTarget: LanguageId,
  ): DocumentSessionFailure | null {
    if (!toDeepLTargetLanguage(nextTarget)) return "unsupported-language";
    if (nextSource !== AUTO_LANGUAGE && !toDeepLSourceLanguage(nextSource)) {
      return "unsupported-language";
    }
    if (nextSource !== AUTO_LANGUAGE && nextSource === nextTarget) return "same-language";
    return null;
  }

  async function resolveLanguagesForStart(
    current: number,
    snapshot: Snapshot,
    startedFile: DocumentSessionFile,
    detection: LanguageDetectionSnapshot,
  ): Promise<{ source: SourceLanguageId; target: LanguageId } | null> {
    if (snapshot.target !== AUTO_LANGUAGE) {
      const problem = validateConcreteLanguages(snapshot.source, snapshot.target);
      if (problem) {
        fail(current, problem);
        return null;
      }
      return { source: snapshot.source, target: snapshot.target };
    }

    // Match Quick Translate: an automatic target cannot resolve without a primary language.
    if (detection.nativeLanguage === null) {
      fail(current, "resolution", null, "missing_native_language");
      return null;
    }

    let concreteSource: LanguageId;
    if (snapshot.source !== AUTO_LANGUAGE) {
      if (!toDeepLSourceLanguage(snapshot.source)) {
        fail(current, "unsupported-language");
        return null;
      }
      concreteSource = snapshot.source;
    } else {
      const sig = detectorSignature(detection.detectors);
      const cached = currentDetectedSource(detection.detectors);
      if (cached !== null) {
        concreteSource = cached;
      } else {
        if (!ports.detectSourceLanguage || detection.detectors.length === 0) {
          fail(current, "resolution", null, "unconfigured");
          return null;
        }
        phase = "detecting";
        touch();
        const controller = new AbortController();
        detectAbort = controller;
        let detected: DocumentSourceDetectionResult;
        try {
          detected = await ports.detectSourceLanguage(
            startedFile,
            detection.detectors,
            controller.signal,
          );
        } catch {
          detected = { ok: false, code: "failed" };
        } finally {
          if (detectAbort === controller) detectAbort = null;
        }
        if (!live(current)) return null;
        if (!matches(snapshot)) {
          fail(current, "changed");
          return null;
        }
        if (!detected.ok) {
          fail(current, "resolution", null, detected.code);
          return null;
        }
        detectedCache = {
          fileVersion: snapshot.fileVersion,
          detectors: sig,
          language: detected.language,
        };
        concreteSource = detected.language;
      }
    }

    const resolved = resolveTargetLanguage({
      sourceLanguage: concreteSource,
      targetLanguage: AUTO_LANGUAGE,
      detection,
    });
    if (!resolved.ok) {
      fail(current, "resolution", null, resolved.code);
      return null;
    }
    const problem = validateConcreteLanguages(resolved.sourceLanguage, resolved.targetLanguage);
    if (problem) {
      fail(current, problem);
      return null;
    }
    return { source: resolved.sourceLanguage, target: resolved.targetLanguage };
  }

  async function resolveAiLanguagesForStart(
    current: number,
    snapshot: Snapshot,
    startedFile: DocumentSessionFile,
    detection: LanguageDetectionSnapshot,
  ): Promise<{ source: LanguageId; target: LanguageId } | null> {
    let concreteSource: LanguageId;
    if (snapshot.source !== AUTO_LANGUAGE) {
      concreteSource = snapshot.source;
    } else {
      const sig = detectorSignature(detection.detectors);
      const cached = currentDetectedSource(detection.detectors);
      if (cached !== null) {
        concreteSource = cached;
      } else {
        const detectSource = ports.detectAiSourceLanguage ?? ports.detectSourceLanguage;
        if (!detectSource || detection.detectors.length === 0) {
          fail(current, "resolution", null, "unconfigured");
          return null;
        }
        phase = "detecting";
        touch();
        const controller = new AbortController();
        detectAbort = controller;
        let detected: DocumentSourceDetectionResult;
        try {
          detected = await detectSource(startedFile, detection.detectors, controller.signal);
        } catch {
          detected = { ok: false, code: "failed" };
        } finally {
          if (detectAbort === controller) detectAbort = null;
        }
        if (!live(current)) return null;
        if (!matches(snapshot)) {
          fail(current, "changed");
          return null;
        }
        if (!detected.ok) {
          fail(current, "resolution", null, detected.code);
          return null;
        }
        detectedCache = {
          fileVersion: snapshot.fileVersion,
          detectors: sig,
          language: detected.language,
        };
        concreteSource = detected.language;
      }
    }

    const resolved = resolveTargetLanguage({
      sourceLanguage: concreteSource,
      targetLanguage: snapshot.target,
      detection,
    });
    if (!resolved.ok) {
      fail(current, "resolution", null, resolved.code);
      return null;
    }
    if (resolved.sourceLanguage === resolved.targetLanguage) {
      fail(current, "same-language");
      return null;
    }
    return { source: resolved.sourceLanguage, target: resolved.targetLanguage };
  }

  function mapAiFailure(code: AiDocumentJobFailureCode): DocumentSessionFailure {
    switch (code) {
      case "empty-response":
        return "empty-response";
      case "model":
        return "model";
      case "unsupported-format":
        return "unsupported-format";
      case "storage":
        return "storage";
      case "needs-confirmation":
        return "needs-confirmation";
      case "source":
        return "prepare";
      case "timeline-required":
        return "timeline-required";
      default:
        return "translation";
    }
  }

  function applyAiResult(
    current: number,
    control: AiDocumentJobControl,
    result: AiDocumentJobResult,
  ) {
    if (!live(current)) return;
    aiJob = null;
    running = false;
    failureDiagnostic = null;
    const preset = findPreset(presetId);
    const pending = (): PendingAiConfirmation => ({
      control,
      token: current,
      fileVersion,
      presetId: presetId ?? "",
      presetUpdatedAt: preset?.updatedAt ?? "",
      route,
      source,
      target,
    });
    if (!result.ok && !result.cancelled && result.code === "needs-confirmation") {
      aiConfirmation = pending();
      aiStepRetry = null;
      phase = "failed";
      failure = "needs-confirmation";
      resolutionFailure = null;
      retry = "confirm";
      retryMayCharge = true;
      if (aiTimeline) {
        aiTimeline = settleAiTimelineSnapshot(aiTimeline, "needs-confirmation");
      }
      savedPath = null;
      billedCharacters = null;
      log.warn("AI document translation needs confirmation before retrying.");
      touch();
      return;
    }
    aiConfirmation = null;
    aiStepRetry = null;
    if (!result.ok && result.cancelled) {
      phase = file ? "selected" : "empty";
      failure = null;
      resolutionFailure = null;
      retry = null;
      retryMayCharge = false;
      aiBytes = null;
      if (aiTimeline) aiTimeline = settleAiTimelineSnapshot(aiTimeline, "stopped");
      aiManualRetry = false;
      touch();
      return;
    }
    if (!result.ok) {
      const unresolved =
        (result.code === "empty-response" || result.code === "invalid-output") &&
        unresolvedAiTimelineRepair(aiTimeline) !== null &&
        typeof control.resume === "function";
      phase = "failed";
      failure = mapAiFailure(result.code);
      failureDiagnostic = {
        code: result.code,
        reason: result.reason ?? null,
        detail: result.detail ?? null,
        ...(result.failureCategory ? { failureCategory: result.failureCategory } : {}),
        ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
        ...(result.failureTechnical ? { technical: result.failureTechnical } : {}),
      };
      resolutionFailure = null;
      retryMayCharge = false;
      if (result.code === "timeline-required") {
        aiTimeline = null;
        retry = null;
      } else if (unresolved) {
        aiStepRetry = pending();
        retry = "ai-step";
        if (aiTimeline) aiTimeline = settleAiTimelineSnapshot(aiTimeline, "failed");
      } else {
        retry = null;
        if (aiTimeline) aiTimeline = settleAiTimelineSnapshot(aiTimeline, "failed");
      }
      aiManualRetry = false;
      const failureContext = result.failureCategory
        ? ` · ${result.failureCategory}${result.httpStatus !== undefined ? ` (HTTP ${result.httpStatus})` : ""}`
        : "";
      log.warn(`AI document translation failed: ${result.code}${failureContext}`);
      if (result.failureTechnical) {
        const technical = result.failureTechnical;
        const frames = technical.stack
          ?.split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .join(" ← ");
        const fields = [
          `stage=${technical.stage}`,
          ...(technical.reason ? [`reason=${technical.reason}`] : []),
          ...(technical.errorName ? [`error=${technical.errorName}`] : []),
          ...(technical.message ? [`message=${technical.message}`] : []),
          ...(technical.lastActivity ? [`lastActivity=${technical.lastActivity}`] : []),
          ...(frames ? [`frames=${frames}`] : []),
        ];
        for (const [index, cause] of (technical.causes ?? []).entries()) {
          const label = `cause${index + 1}`;
          const causeFrames = cause.stack
            ?.split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
            .join(" ← ");
          fields.push(
            `${label}=${[cause.errorName, cause.message].filter(Boolean).join(": ")}`,
            ...(causeFrames ? [`${label}Frames=${causeFrames}`] : []),
          );
        }
        log.warn(`AI document translation diagnostic: ${fields.join(" · ")}`);
      }
      touch();
      return;
    }
    aiBytes = new Uint8Array(result.bytes);
    shownResolvedTarget = result.targetLanguage;
    if (result.detectedSourceLanguage) {
      detectedCache = {
        fileVersion,
        detectors: detectorSignature(detectionSnapshot().detectors),
        language: result.detectedSourceLanguage,
      };
    }
    phase = "ready";
    failure = null;
    resolutionFailure = null;
    retry = null;
    retryMayCharge = false;
    billedCharacters = null;
    savedPath = null;
    if (aiTimeline) aiTimeline = settleAiTimelineSnapshot(aiTimeline, "succeeded");
    aiManualRetry = false;
    touch();
  }

  function confirmationStillCurrent(confirmation: PendingAiConfirmation): boolean {
    const preset = findPreset(presetId);
    return (
      file !== null &&
      confirmation.token === token &&
      confirmation.fileVersion === fileVersion &&
      confirmation.presetId === (presetId ?? "") &&
      confirmation.presetUpdatedAt === (preset?.updatedAt ?? "") &&
      confirmation.route === route &&
      confirmation.source === source &&
      confirmation.target === target
    );
  }

  async function startAi(forceNew = false) {
    const preset = findPreset(presetId);
    if (!file || !preset || preset.engine.kind !== "ai") {
      failIdle("no-preset");
      return;
    }
    if (!supportsDocumentFormat(file.name, "ai")) {
      failIdle("unsupported-format");
      return;
    }
    if (!ports.createAiJob) {
      failIdle("translation");
      return;
    }
    clearAiRunState();
    const startedFile = file;
    const current = token;
    running = true;
    failure = null;
    resolutionFailure = null;
    retry = null;
    retryMayCharge = false;
    savedPath = null;
    billedCharacters = null;
    aiBytes = null;
    localProgress = null;
    shownPreset = preset.id;
    shownSource = source;
    shownTarget = target;
    shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
    shownFile = startedFile.name;
    shownBytes = startedFile.bytes.byteLength;
    phase = "preparing";
    touch();

    if (startedFile.name.toLowerCase().endsWith(".pdf")) {
      const checkReady = ports.pdfiumReady ?? (() => PdfiumRuntimeNative.modelReady());
      let ready = false;
      try {
        ready = await checkReady();
      } catch {
        ready = false;
      }
      if (!live(current)) return;
      if (!ready) {
        fail(current, "missing-pdfium");
        return;
      }
    }

    const primaryModelId = preset.engine.modelIds[0];
    if (!primaryModelId) {
      fail(current, "model");
      return;
    }
    const savedModel = modelsStore.models().find((model) => model.id === primaryModelId);
    if (!savedModel || !resolveEffectiveCapabilities(savedModel).image) {
      fail(current, "vision");
      return;
    }
    let resolvedModel: Awaited<ReturnType<typeof resolveSavedModelRequest>>;
    try {
      resolvedModel = await resolveSavedModelRequest(primaryModelId, "image");
    } catch {
      fail(current, "model");
      return;
    }
    if (!live(current)) return;
    if (!resolvedModel.ok) {
      fail(current, "model");
      return;
    }
    if (resolvedModel.connection.api === GEMINI_INTERACTIONS_API) {
      fail(current, "model");
      return;
    }

    const snapshot: Snapshot = {
      presetId: preset.id,
      credentialRef: "",
      presetUpdatedAt: preset.updatedAt,
      route,
      fileVersion,
      source,
      target,
      channel: null,
    };
    const resolvedLanguages = await resolveAiLanguagesForStart(
      current,
      snapshot,
      startedFile,
      detectionSnapshot(),
    );
    if (!resolvedLanguages || !live(current)) return;
    if (!matches(snapshot)) {
      fail(current, "changed");
      return;
    }
    shownResolvedTarget = resolvedLanguages.target;
    aiTimeline = startAwaitingAiTimeline("reading");
    aiAttempt = 1;

    const controller = new AbortController();
    let control: AiDocumentJobControl;
    try {
      control = ports.createAiJob({
        name: startedFile.name,
        bytes: startedFile.bytes,
        sourceLanguage: resolvedLanguages.source,
        targetLanguage: resolvedLanguages.target,
        connection: resolvedModel.connection,
        modelKey: resolvedModel.modelKey,
        ...(resolvedModel.maxTokens !== undefined ? { maxTokens: resolvedModel.maxTokens } : {}),
        ...(resolvedModel.facts ? { facts: resolvedModel.facts } : {}),
        presetFingerprint: documentPresetFingerprint(preset, {
          [primaryModelId]: resolvedModel.connection.api,
        }),
        providerSessionId: crypto.randomUUID(),
        ...(forceNew ? { forceNew: true } : {}),
        signal: controller.signal,
        onTimeline: (incoming) => {
          if (!live(current) || !aiTimeline || aiTimeline.outcome !== "running") return;
          aiTimeline = adoptAiTimelineSnapshot(aiTimeline, incoming);
          touch();
        },
        onDocumentEvent: (event) => {
          if (!live(current) || !aiTimeline || aiTimeline.outcome !== "running") return;
          const next = applyAiTimelineExecutionEvent(aiTimeline, event, {
            manualRetry: aiManualRetry,
          });
          if (next === aiTimeline) return;
          aiTimeline = next;
          touch();
        },
        onActivity: (activity) => {
          if (!live(current) || !aiTimeline || aiTimeline.outcome !== "running") return;
          appendAiActivity(activity);
          if (
            aiTimeline.steps.length === 0 &&
            aiTimeline.hostState === "reading" &&
            activity.kind === "tool-result"
          ) {
            aiTimeline = setAiTimelineHostState(aiTimeline, "planning");
          }
          touch();
        },
      });
    } catch {
      fail(current, "translation");
      return;
    }
    aiJob = control;
    phase = "processing";
    touch();
    let result: AiDocumentJobResult;
    try {
      result = await control.start();
    } catch {
      result = { ok: false, cancelled: controller.signal.aborted, code: "model" };
    }
    applyAiResult(current, control, result);
  }

  async function poll(current: number, active: DocumentTranslationJob) {
    if (!live(current)) return;
    phase = "processing";
    failure = null;
    resolutionFailure = null;
    retry = null;
    touch();
    while (live(current)) {
      let status: DocumentTranslationPhase;
      try {
        status = await active.status();
      } catch {
        fail(current, "poll", "status");
        return;
      }
      if (!live(current)) return;
      if (status.status === "error") {
        fail(current, "provider");
        return;
      }
      if (status.status === "done") {
        billedCharacters = status.billedCharacters;
        break;
      }
      await ports.sleep(status.retryAfterMs ?? DOCUMENT_STATUS_DELAY_MS);
    }
    if (!live(current)) return;
    try {
      downloaded = await active.download();
    } catch {
      fail(current, "download-unknown", "download");
      return;
    }
    if (!live(current)) {
      downloaded = null;
      return;
    }
    job = null;
    running = false;
    phase = "ready";
    failure = null;
    resolutionFailure = null;
    retry = null;
    if (shownPreset) ports.onTranslated?.(shownPreset);
    touch();
  }

  function applyLocalResult(
    current: number,
    result: LocalTextJobResult,
    detection: LanguageDetectionSnapshot,
  ) {
    if (!live(current)) return;
    running = false;
    localProgress = null;
    failureDiagnostic = null;
    if (result.ok) {
      localBytes = result.bytes;
      localJob = null;
      retryMayCharge = false;
      billedCharacters = null;
      phase = "ready";
      failure = null;
      resolutionFailure = null;
      retry = null;
      shownResolvedTarget = result.targetLanguage;
      if (source === AUTO_LANGUAGE) {
        detectedCache = {
          fileVersion,
          detectors: detectorSignature(detection.detectors),
          language: result.sourceLanguage,
        };
      }
      touch();
      return;
    }
    if (result.cancelled) {
      localJob = null;
      retryMayCharge = false;
      phase = file ? "selected" : "empty";
      failure = null;
      resolutionFailure = null;
      retry = null;
      touch();
      return;
    }

    phase = "failed";
    resolutionFailure = null;
    retry = null;
    retryMayCharge = false;
    if (result.code === "resolution") {
      localJob = null;
      failure = "resolution";
      resolutionFailure = result.resolutionFailure ?? null;
    } else if (result.code === "same-language") {
      localJob = null;
      failure = "same-language";
    } else if (result.code === "unsupported-format") {
      localJob = null;
      failure = "unsupported-format";
    } else if (result.code === "segment-too-large") {
      localJob = null;
      failure = "segment-too-large";
    } else if (result.code === "limit") {
      localJob = null;
      failure = "limit";
    } else if (result.code === "empty-response") {
      localJob = null;
      failure = "empty-response";
    } else if (result.code === "render") {
      localJob = null;
      failure = "render";
    } else if (result.code === "changed") {
      localJob = null;
      failure = "changed";
    } else if (result.code === "prepare") {
      localJob = null;
      failure = "prepare";
    } else {
      failure = "translation";
      retry = result.retryable ? "translate" : null;
      retryMayCharge = result.retryMayCharge ?? false;
      if (!result.retryable) localJob = null;
    }
    log.warn("Local document translation needs attention.");
    touch();
  }

  async function startLocal() {
    const preset = findPreset(presetId);
    if (!file || !preset) {
      failIdle("no-preset");
      return;
    }
    if (!supportsDocumentFormat(file.name, "local")) {
      failIdle("unsupported-format");
      return;
    }
    if (!ports.createLocalJob) {
      failIdle("prepare");
      return;
    }
    const detection = detectionSnapshot();
    const startedFile = file;
    const current = token;
    running = true;
    failure = null;
    resolutionFailure = null;
    retry = null;
    retryMayCharge = false;
    savedPath = null;
    billedCharacters = null;
    localBytes = null;
    localProgress = null;
    shownPreset = preset.id;
    shownSource = source;
    shownTarget = target;
    shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
    shownFile = startedFile.name;
    shownBytes = startedFile.bytes.byteLength;
    phase = "preparing";
    touch();

    const created = ports.createLocalJob((progress) => {
      if (!live(current)) return;
      localProgress =
        progress.totalParts > 0
          ? {
              completedParts: progress.completedParts,
              totalParts: progress.totalParts,
            }
          : null;
      if (progress.stage === "prepare") phase = "preparing";
      else if (progress.stage === "detect") phase = "detecting";
      else if (progress.stage === "translate" || progress.stage === "render") phase = "processing";
      touch();
    });
    localJob = created;
    let result: LocalTextJobResult;
    try {
      result = await created.start({
        name: startedFile.name,
        bytes: startedFile.bytes,
        preset,
        sourceLanguage: source,
        targetLanguage: target,
        detection,
        detectTextLanguage: ports.detectTextLanguage,
      });
    } catch (error) {
      log.warn("Could not start the local document job.", error);
      result = { ok: false, cancelled: false, code: "prepare", retryable: false };
    }
    applyLocalResult(current, result, detection);
  }

  async function start(forceNew = false) {
    if (running || job || localJob || aiJob) return;
    if (aiConfirmation || aiStepRetry || retry === "confirm" || retry === "ai-step") return;
    routeResults.delete(route);
    if (route === "local") {
      await startLocal();
      return;
    }
    if (route === "ai") {
      await startAi(forceNew);
      return;
    }
    const channel = ports.channel();
    const preset = findPreset(presetId);
    if (!file || !channel || !preset || !supportsNative(preset) || preset.engine.kind !== "deepl") {
      failIdle("no-preset");
      return;
    }
    const credentialRef = preset.engine.credentialRef;
    if (credentialRef === null) {
      failIdle("missing-key");
      return;
    }
    if (!supportsDocumentFormat(file.name, "deepl")) {
      failIdle("unsupported-format");
      return;
    }
    const detection = detectionSnapshot();
    if (target === AUTO_LANGUAGE) {
      if (detection.nativeLanguage === null) {
        failIdle("resolution", "missing_native_language");
        return;
      }
    } else {
      const immediateProblem = validateConcreteLanguages(source, target);
      if (immediateProblem) {
        failIdle(immediateProblem);
        return;
      }
    }

    const current = token;
    const snapshot: Snapshot = {
      presetId: preset.id,
      credentialRef,
      presetUpdatedAt: preset.updatedAt,
      route,
      fileVersion,
      source,
      target,
      channel,
    };
    const startedFile = file;
    running = true;
    failure = null;
    resolutionFailure = null;
    retry = null;
    savedPath = null;
    billedCharacters = null;
    shownPreset = preset.id;
    shownSource = source;
    shownTarget = target;
    shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
    shownFile = startedFile.name;
    shownBytes = startedFile.bytes.byteLength;

    const resolvedLanguages = await resolveLanguagesForStart(
      current,
      snapshot,
      startedFile,
      detection,
    );
    if (!resolvedLanguages || !live(current)) return;

    shownResolvedTarget = resolvedLanguages.target;
    phase = "uploading";
    touch();

    let key: string | null = null;
    try {
      key = await ports.readCredential(preset.id);
    } catch {
      fail(current, "storage");
      return;
    }
    if (!live(current)) return;
    if (!matches(snapshot)) {
      fail(current, "changed");
      return;
    }
    const activeChannel = snapshot.channel;
    if (!activeChannel) {
      fail(current, "changed");
      return;
    }
    if (typeof key !== "string" || key.trim().length === 0) {
      fail(current, "missing-key");
      return;
    }
    const apiKey = key;
    key = null;
    try {
      job = await activeChannel.execute(
        {
          enabled: true,
          configured: true,
          config: {},
          credentialRef: snapshot.credentialRef,
        },
        {
          filename: startedFile.name,
          bytes: startedFile.bytes,
          sourceLanguage: resolvedLanguages.source,
          targetLanguage: resolvedLanguages.target,
        },
        {
          credential: { apiKey },
          models: {} as HostServices["models"],
          log: log as Logger,
        },
      );
    } catch {
      job = null;
      fail(current, "upload-unknown");
      return;
    }
    if (!live(current)) {
      job = null;
      return;
    }
    // Keep the selected source bytes so an explicit retranslate can upload the original again.
    const active = job;
    await poll(current, active);
  }

  return {
    view(): DocumentSessionView {
      return {
        phase,
        route,
        supportsNativeRoute: supportsNative(findPreset(shownPreset ?? presetId)),
        supportsAiRoute: supportsAi(findPreset(shownPreset ?? presetId)),
        failure,
        failureDiagnostic: failure === null ? null : failureDiagnostic,
        resolutionFailure,
        fileName: shownFile,
        fileBytes: shownBytes,
        presetId: shownPreset,
        sourceLanguage: shownSource,
        targetLanguage: shownTarget,
        detectedSourceLanguage: currentDetectedSource(),
        resolvedTargetLanguage: shownResolvedTarget,
        billedCharacters,
        savedPath,
        localProgress,
        aiTimeline,
        aiActivities,
        aiActivitiesOmitted,
        retry,
        retryMayCharge,
      };
    },
    /**
     * Applies the saved toolbar choices once, before the page first renders. An unavailable
     * preset, an unsupported route for the chosen preset, or a language DeepL cannot read
     * falls back cleanly so a saved record never strands the page.
     */
    restorePreferences(saved: {
      presetId: string | null;
      route: DocumentTranslationRoute | null;
      sourceLanguage: SourceLanguageId;
      targetLanguage: TargetLanguageId;
    }) {
      if (running || job || localJob || aiJob) return;
      routeResults.clear();
      clearAiRunState();
      const list = enabledPresets();
      if (list.length === 0) {
        presetId = null;
        route = "local";
      } else {
        const selected = (saved.presetId !== null ? findPreset(saved.presetId) : null) ?? list[0]!;
        presetId = selected.id;
        const canNative = supportsNative(selected);
        const canAi = supportsAi(selected);
        if (saved.route === "deepl") {
          route = canNative ? "deepl" : "local";
        } else if (saved.route === "ai") {
          route = canAi ? "ai" : "local";
          if (canAi) routeExplicit = true;
        } else if (saved.route === "local") {
          route = "local";
          routeExplicit = true;
        } else {
          route = defaultRouteForPreset(selected);
        }
      }
      const sourceSupported =
        saved.sourceLanguage === AUTO_LANGUAGE ||
        route !== "deepl" ||
        toDeepLSourceLanguage(saved.sourceLanguage) !== null;
      const targetSupported =
        saved.targetLanguage === AUTO_LANGUAGE ||
        route !== "deepl" ||
        toDeepLTargetLanguage(saved.targetLanguage) !== null;
      source = sourceSupported ? saved.sourceLanguage : AUTO_LANGUAGE;
      target = targetSupported ? saved.targetLanguage : AUTO_LANGUAGE;
      phase = idlePhase();
      failure = null;
      failureDiagnostic = null;
      resolutionFailure = null;
      retry = null;
      retryMayCharge = false;
      savedPath = null;
      billedCharacters = null;
      shownPreset = presetId;
      shownRoute = route;
      shownSupportsNative = supportsNative(findPreset(presetId));
      shownSupportsAi = supportsAi(findPreset(presetId));
      shownSource = source;
      shownTarget = target;
      shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
      shownFile = file?.name ?? null;
      shownBytes = file?.bytes.byteLength ?? null;
      touch();
    },
    setRoute(next: DocumentTranslationRoute) {
      if (running || job || localJob || aiJob) return;
      syncSelection();
      const current = findPreset(presetId);
      if (next === "deepl" && !supportsNative(current)) return;
      if (next === "ai" && !supportsAi(current)) return;
      routeExplicit = true;
      if (route === next) return;
      rememberRouteResult();
      resetOperation(true);
      route = next;
      sanitizeLanguagesForRoute(route);
      phase = idlePhase();
      failure = null;
      resolutionFailure = null;
      retry = null;
      retryMayCharge = false;
      savedPath = null;
      billedCharacters = null;
      shownPreset = presetId;
      shownRoute = route;
      shownSupportsNative = supportsNative(current);
      shownSupportsAi = supportsAi(current);
      shownSource = source;
      shownTarget = target;
      shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
      shownFile = file?.name ?? null;
      shownBytes = file?.bytes.byteLength ?? null;
      restoreRouteResult(next);
      touch();
    },
    setPreset(id: string) {
      routeResults.clear();
      const presetChanged = id !== presetId;
      if (presetChanged) clearAiRunState();
      else aiConfirmation = null;
      if ((route === "local" || route === "ai") && (running || localJob || aiJob)) {
        resetOperation();
        presetId = id;
        if (presetChanged && supportsAi(findPreset(presetId))) route = "ai";
        else syncSelection();
        phase = idlePhase();
        failure = null;
        resolutionFailure = null;
        retry = null;
        retryMayCharge = false;
        savedPath = null;
        billedCharacters = null;
        shownPreset = presetId;
        shownRoute = route;
        shownSupportsNative = supportsNative(findPreset(presetId));
        shownSupportsAi = supportsAi(findPreset(presetId));
        shownSource = source;
        shownTarget = target;
        shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
        shownFile = file?.name ?? null;
        shownBytes = file?.bytes.byteLength ?? null;
        touch();
        return;
      }
      presetId = id;
      if (!running) {
        const nextPreset = findPreset(presetId);
        const previousRoute = route;
        if (presetChanged && supportsAi(nextPreset)) route = "ai";
        if (
          (route === "deepl" && !supportsNative(nextPreset)) ||
          (route === "ai" && !supportsAi(nextPreset))
        ) {
          route = "local";
        }
        const routeChanged = route !== previousRoute;
        if (routeChanged) resetOperation();
        shownPreset = presetId;
        shownRoute = route;
        shownSupportsNative = supportsNative(nextPreset);
        shownSupportsAi = supportsAi(nextPreset);
        if (
          routeChanged ||
          ((route === "local" || route === "ai") && (phase === "ready" || phase === "saved")) ||
          (phase === "failed" && !job && !localJob && !aiJob)
        ) {
          localBytes = null;
          aiBytes = null;
          downloaded = null;
          clearAiRunState();
          phase = idlePhase();
          failure = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
          savedPath = null;
          billedCharacters = null;
        }
        touch();
      }
    },
    setSource(language: SourceLanguageId) {
      routeResults.clear();
      if (language !== source) clearAiRunState();
      else aiConfirmation = null;
      if ((route === "local" && (running || localJob)) || (route === "ai" && (running || aiJob))) {
        resetOperation();
        phase = file ? "selected" : "empty";
        failure = null;
        resolutionFailure = null;
        retry = null;
        retryMayCharge = false;
        savedPath = null;
        billedCharacters = null;
      }
      source = language;
      if (!running) {
        shownSource = language;
        if ((route === "local" || route === "ai") && (phase === "ready" || phase === "saved")) {
          localBytes = null;
          aiBytes = null;
          clearAiRunState();
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
          savedPath = null;
          billedCharacters = null;
        }
        if (phase === "failed" && !job && !aiJob) {
          clearAiRunState();
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
        }
        touch();
      }
    },
    setTarget(language: TargetLanguageId) {
      routeResults.clear();
      if (language !== target) clearAiRunState();
      else aiConfirmation = null;
      if ((route === "local" && (running || localJob)) || (route === "ai" && (running || aiJob))) {
        resetOperation();
        phase = file ? "selected" : "empty";
        failure = null;
        resolutionFailure = null;
        retry = null;
        retryMayCharge = false;
        savedPath = null;
        billedCharacters = null;
      }
      target = language;
      if (!running) {
        shownTarget = language;
        shownResolvedTarget = language === AUTO_LANGUAGE ? null : language;
        if ((route === "local" || route === "ai") && (phase === "ready" || phase === "saved")) {
          localBytes = null;
          aiBytes = null;
          clearAiRunState();
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
          savedPath = null;
          billedCharacters = null;
        }
        if (phase === "failed" && !job && !aiJob) {
          clearAiRunState();
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
        }
        touch();
      }
    },
    swapLanguages() {
      if (running || phase === "ready" || phase === "saving" || phase === "saved") {
        return;
      }
      const effective = source !== AUTO_LANGUAGE ? source : currentDetectedSource();
      const nextSource = target;
      if (effective === null || effective === nextSource) return;
      if (route === "deepl") {
        if (nextSource !== AUTO_LANGUAGE && toDeepLSourceLanguage(nextSource) === null) return;
        if (toDeepLTargetLanguage(effective) === null) return;
      } else if (nextSource !== AUTO_LANGUAGE && !isLanguageId(nextSource)) {
        return;
      }
      routeResults.clear();
      clearAiRunState();
      source = nextSource;
      target = effective;
      detectedCache = null;
      shownSource = nextSource;
      shownTarget = effective;
      shownResolvedTarget = effective;
      if (phase === "failed" && !job && !aiJob) {
        phase = file ? "selected" : "empty";
        failure = null;
        resolutionFailure = null;
        retry = null;
        retryMayCharge = false;
      }
      touch();
    },
    refresh() {
      if (running) return;
      const list = enabledPresets();
      if (list.length === 0) {
        if (phase === "ready" || phase === "saved" || phase === "failed") {
          localJob?.cancel();
          localJob = null;
          aiJob?.cancel();
          aiJob = null;
          job = null;
          downloaded = null;
          localBytes = null;
          aiBytes = null;
          localProgress = null;
          retryMayCharge = false;
          file = null;
          fileVersion += 1;
          detectedCache = null;
        }
        showIdle();
        return;
      }
      const previousRoute = route;
      const previousSupportsNative = shownSupportsNative;
      const previousSupportsAi = shownSupportsAi;
      const hadNoPreset = presetId === null;
      syncSelection({ allowNativeDefault: hadNoPreset });
      const routeChanged = route !== previousRoute;
      const nextSupportsNative = supportsNative(findPreset(presetId));
      const nextSupportsAi = supportsAi(findPreset(presetId));
      if (
        !routeChanged &&
        (phase === "ready" ||
          phase === "saved" ||
          (phase === "failed" &&
            (job !== null ||
              localJob !== null ||
              aiJob !== null ||
              aiConfirmation !== null ||
              aiStepRetry !== null)))
      ) {
        const previousPreset = shownPreset;
        if (
          shownPreset !== presetId ||
          previousSupportsNative !== nextSupportsNative ||
          previousSupportsAi !== nextSupportsAi
        ) {
          shownPreset = presetId;
          shownSupportsNative = nextSupportsNative;
          shownSupportsAi = nextSupportsAi;
          if (
            previousPreset !== shownPreset ||
            previousSupportsNative !== nextSupportsNative ||
            previousSupportsAi !== nextSupportsAi
          ) {
            touch();
          }
        }
        return;
      }
      if (routeChanged) {
        resetOperation();
      }
      showIdle();
    },
    async clearAiCache() {
      routeResults.delete("ai");
      try {
        await ports.clearAiCache?.();
      } catch {
        log.warn("Could not clear cached AI document translations.");
      }
    },
    select(next: DocumentSessionFile) {
      resetOperation();
      fileVersion += 1;
      detectedCache = null;
      file = next;
      showIdle();
    },
    discard() {
      resetOperation();
      file = null;
      fileVersion += 1;
      detectedCache = null;
      showIdle();
    },
    start: () => start(),
    async retranslate() {
      if (phase !== "ready" && phase !== "saved") return;
      await start(true);
    },
    async checkAgain() {
      if (retry === "confirm") {
        if (running) return;
        const confirmation = aiConfirmation;
        aiConfirmation = null;
        if (!confirmation || !confirmation.control.resume) {
          failIdle("translation");
          return;
        }
        if (!confirmationStillCurrent(confirmation)) {
          failIdle("changed");
          return;
        }
        const resume = confirmation.control.resume;
        aiStepRetry = null;
        const current = token;
        running = true;
        phase = "processing";
        failure = null;
        resolutionFailure = null;
        failureDiagnostic = null;
        retry = null;
        retryMayCharge = false;
        aiManualRetry = false;
        recordAiAttempt();
        if (aiTimeline) aiTimeline = resumeAiTimelineSnapshot(aiTimeline, { manual: false });
        aiJob = confirmation.control;
        touch();
        let result: AiDocumentJobResult;
        try {
          result = await resume.call(confirmation.control, { confirmUnknown: true });
        } catch {
          result = { ok: false, cancelled: false, code: "model" };
        }
        applyAiResult(current, confirmation.control, result);
        return;
      }
      if (retry === "ai-step") {
        if (running) return;
        const pending = aiStepRetry;
        aiStepRetry = null;
        if (!pending || !pending.control.resume) {
          retry = null;
          touch();
          return;
        }
        if (!confirmationStillCurrent(pending)) {
          failIdle("changed");
          return;
        }
        const resume = pending.control.resume;
        aiConfirmation = null;
        const current = token;
        running = true;
        phase = "processing";
        failure = null;
        resolutionFailure = null;
        failureDiagnostic = null;
        retry = null;
        retryMayCharge = false;
        aiManualRetry = true;
        recordAiAttempt();
        if (aiTimeline) aiTimeline = resumeAiTimelineSnapshot(aiTimeline, { manual: true });
        aiJob = pending.control;
        touch();
        let result: AiDocumentJobResult;
        try {
          result = await resume.call(pending.control, { manualRepair: true });
        } catch {
          result = { ok: false, cancelled: false, code: "model" };
        }
        applyAiResult(current, pending.control, result);
        return;
      }
      if (retry === "translate" && localJob) {
        const current = token;
        running = true;
        phase = "processing";
        retryMayCharge = false;
        touch();
        let result: LocalTextJobResult;
        try {
          result = await localJob.retry();
        } catch (error) {
          log.warn("Could not retry the local document translation.", error);
          result = { ok: false, cancelled: false, code: "translation", retryable: true };
        }
        applyLocalResult(current, result, detectionSnapshot());
        return;
      }
      if (!job || running) return;
      const current = token;
      running = true;
      if (retry === "download") {
        try {
          downloaded = await job.download();
        } catch {
          fail(current, "download-unknown", "download");
          return;
        }
        if (!live(current)) {
          downloaded = null;
          return;
        }
        job = null;
        running = false;
        phase = "ready";
        failure = null;
        resolutionFailure = null;
        retry = null;
        if (shownPreset) ports.onTranslated?.(shownPreset);
        touch();
        return;
      }
      await poll(current, job);
    },
    /** Stops the active AI job or declines an uncertain retry; late bytes are discarded. */
    cancelAi() {
      const pending = aiConfirmation ?? aiStepRetry;
      if (pending) {
        pending.control.cancel();
        aiConfirmation = null;
        aiStepRetry = null;
        if (phase === "failed") {
          phase = file ? "selected" : "empty";
          failure = null;
          failureDiagnostic = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
          if (aiTimeline) {
            aiTimeline = { ...aiTimeline, outcome: "stopped", hostState: null };
          }
          aiManualRetry = false;
          touch();
        }
        return;
      }
      if (route !== "ai" || (!running && !aiJob)) return;
      token += 1;
      abortDetection();
      running = false;
      aiJob?.cancel();
      aiJob = null;
      aiConfirmation = null;
      aiStepRetry = null;
      if (aiTimeline) {
        aiTimeline = settleAiTimelineSnapshot(aiTimeline, "stopped");
      }
      aiBytes = null;
      failure = null;
      failureDiagnostic = null;
      resolutionFailure = null;
      retry = null;
      retryMayCharge = false;
      aiManualRetry = false;
      savedPath = null;
      billedCharacters = null;
      phase = file ? "selected" : "empty";
      touch();
    },
    async save() {
      const bytes = route === "local" ? localBytes : route === "ai" ? aiBytes : downloaded;
      const saveTarget =
        shownResolvedTarget ?? (shownTarget !== AUTO_LANGUAGE ? shownTarget : null);
      if (phase !== "ready" || !bytes || !saveTarget || !shownFile) return;
      const current = token;
      phase = "saving";
      touch();
      const result = await ports.save({
        name: shownFile,
        bytes,
        sourcePath: file?.sourcePath ?? null,
        targetLanguage: saveTarget,
      });
      if (!live(current)) return;
      if (!result.ok) {
        phase = "ready";
        failure = result.reason === "cancelled" ? null : "save";
        resolutionFailure = null;
        touch();
        return;
      }
      if (route === "local") localBytes = null;
      else if (route === "ai") aiBytes = null;
      else downloaded = null;
      phase = "saved";
      failure = null;
      resolutionFailure = null;
      savedPath = result.path;
      const historySource: SourceLanguageId =
        shownSource === AUTO_LANGUAGE ? (currentDetectedSource() ?? AUTO_LANGUAGE) : shownSource;
      ports.onSaved?.({
        fileName: shownFile,
        savedPath: result.path,
        sourceLanguage: historySource,
        targetLanguage: saveTarget,
        billedCharacters,
        fileBytes: shownBytes ?? 0,
      });
      touch();
    },
  };
}
