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
import { eligibleDocumentTranslationPresets } from "../presets/store";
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
  | "render";

export type DocumentResolutionFailure = LanguageResolutionFailureCode | "unreadable-sample";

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
  failure: DocumentSessionFailure | null;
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
  retry: "status" | "download" | "translate" | null;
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

export interface DocumentSessionPorts {
  presets(): readonly TranslationPreset[];
  readCredential(presetId: string): Promise<string | null>;
  channel(): DocumentChannel | null;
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
  channel: DocumentChannel;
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
  let localProgress: DocumentSessionView["localProgress"] = null;
  let detectAbort: AbortController | null = null;
  let detectedCache: { fileVersion: number; detectors: string; language: LanguageId } | null = null;
  let billedCharacters: number | null = null;
  let savedPath: string | null = null;
  let failure: DocumentSessionFailure | null = null;
  let resolutionFailure: DocumentResolutionFailure | null = null;
  let retry: DocumentSessionView["retry"] = null;
  let retryMayCharge = false;
  let route: DocumentTranslationRoute = eligibleFor("deepl").length > 0 ? "deepl" : "local";
  let routeExplicit = false;
  let phase: DocumentSessionPhase = idlePhase();
  let shownPreset: string | null = null;
  let shownRoute: DocumentTranslationRoute | null = null;
  let shownSource: SourceLanguageId = AUTO_LANGUAGE;
  let shownTarget: TargetLanguageId = AUTO_LANGUAGE;
  let shownResolvedTarget: LanguageId | null = null;
  let shownFile: string | null = null;
  let shownBytes: number | null = null;

  function eligibleDeepL() {
    return eligibleDocumentTranslationPresets(ports.presets(), ports.channel() !== null);
  }

  function eligibleLocal() {
    return ports.presets().filter((preset) => preset.enabled);
  }

  function eligible() {
    return route === "deepl" ? eligibleDeepL() : eligibleLocal();
  }

  function eligibleFor(next: DocumentTranslationRoute) {
    return next === "deepl" ? eligibleDeepL() : eligibleLocal();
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

  function syncDefaultPreset() {
    const list = eligible();
    if (list.length === 0) {
      presetId = null;
      return;
    }
    if (presetId === null || !list.some((item) => item.id === presetId)) {
      presetId = list[0]!.id;
    }
  }

  function idlePhase(): DocumentSessionPhase {
    if (eligible().length === 0) return "no-preset";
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

  /** Stops the current operation and makes every pending callback stale. */
  function resetOperation() {
    token += 1;
    abortDetection();
    running = false;
    job = null;
    localJob?.cancel();
    localJob = null;
    downloaded = null;
    localBytes = null;
    localProgress = null;
    retryMayCharge = false;
  }

  function showIdle() {
    syncDefaultPreset();
    const nextPhase = idlePhase();
    const nextFile = file?.name ?? null;
    const nextBytes = file ? file.bytes.byteLength : null;
    const changed =
      phase !== nextPhase ||
      failure !== null ||
      resolutionFailure !== null ||
      retry !== null ||
      shownRoute !== route ||
      localProgress !== null ||
      retryMayCharge ||
      localBytes !== null ||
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
    resolutionFailure = null;
    retry = null;
    localProgress = null;
    retryMayCharge = false;
    localBytes = null;
    billedCharacters = null;
    savedPath = null;
    shownPreset = presetId;
    shownRoute = route;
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
      const preset = eligibleLocal().find((item) => item.id === snapshot.presetId);
      return preset?.updatedAt === snapshot.presetUpdatedAt;
    }
    if (ports.channel() !== snapshot.channel) return false;
    const preset = eligible().find((item) => item.id === snapshot.presetId);
    return (
      preset?.engine.kind === "deepl" && preset.engine.credentialRef === snapshot.credentialRef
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
    const preset = eligibleLocal().find((item) => item.id === presetId);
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

  async function start() {
    if (running || job || localJob) return;
    if (route === "local") {
      await startLocal();
      return;
    }
    const channel = ports.channel();
    const preset = eligibleDeepL().find((item) => item.id === presetId);
    if (!file || !channel || !preset || preset.engine.kind !== "deepl") {
      failIdle("no-preset");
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
      credentialRef: preset.engine.credentialRef,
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
    if (typeof key !== "string" || key.trim().length === 0) {
      fail(current, "missing-key");
      return;
    }
    const apiKey = key;
    key = null;
    try {
      job = await snapshot.channel.execute(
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
    file = { ...startedFile, bytes: new Uint8Array() };
    const active = job;
    await poll(current, active);
  }

  return {
    view(): DocumentSessionView {
      return {
        phase,
        route,
        failure,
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
        retry,
        retryMayCharge,
      };
    },
    /**
     * Applies the saved toolbar choices once, before the page first renders. A route no
     * preset serves, a preset the route lost, or a language DeepL cannot read keeps the
     * session default, so a saved record never strands the page.
     */
    restorePreferences(saved: {
      presetId: string | null;
      route: DocumentTranslationRoute | null;
      sourceLanguage: SourceLanguageId;
      targetLanguage: TargetLanguageId;
    }) {
      if (running || job || localJob) return;
      // A route the presets cannot serve keeps the session default, so the page never
      // opens on the onboarding card while the other route has a preset to use.
      if (saved.route !== null && eligibleFor(saved.route).length > 0) {
        route = saved.route;
        presetId = null;
      }
      if (saved.presetId !== null) presetId = saved.presetId;
      syncDefaultPreset();
      const sourceSupported =
        saved.sourceLanguage === AUTO_LANGUAGE ||
        route === "local" ||
        toDeepLSourceLanguage(saved.sourceLanguage) !== null;
      const targetSupported =
        saved.targetLanguage === AUTO_LANGUAGE ||
        route === "local" ||
        toDeepLTargetLanguage(saved.targetLanguage) !== null;
      source = sourceSupported ? saved.sourceLanguage : AUTO_LANGUAGE;
      target = targetSupported ? saved.targetLanguage : AUTO_LANGUAGE;
      phase = idlePhase();
      failure = null;
      resolutionFailure = null;
      retry = null;
      retryMayCharge = false;
      savedPath = null;
      billedCharacters = null;
      shownPreset = presetId;
      shownSource = source;
      shownTarget = target;
      shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
      shownFile = file?.name ?? null;
      shownBytes = file?.bytes.byteLength ?? null;
      touch();
    },
    setRoute(next: DocumentTranslationRoute) {
      if (running || job || localJob) return;
      routeExplicit = true;
      if (route === next) return;
      resetOperation();
      route = next;
      syncDefaultPreset();
      phase = idlePhase();
      failure = null;
      resolutionFailure = null;
      retry = null;
      retryMayCharge = false;
      savedPath = null;
      billedCharacters = null;
      shownPreset = presetId;
      shownSource = source;
      shownTarget = target;
      shownResolvedTarget = target === AUTO_LANGUAGE ? null : target;
      shownFile = file?.name ?? null;
      shownBytes = file?.bytes.byteLength ?? null;
      touch();
    },
    setPreset(id: string) {
      if (route === "local" && (running || localJob)) {
        resetOperation();
        presetId = id;
        syncDefaultPreset();
        phase = idlePhase();
        failure = null;
        resolutionFailure = null;
        retry = null;
        retryMayCharge = false;
        savedPath = null;
        billedCharacters = null;
        shownPreset = presetId;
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
        shownPreset = id;
        if (route === "local" && (phase === "ready" || phase === "saved")) {
          localBytes = null;
          phase = file ? "selected" : "empty";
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
      if (route === "local" && (running || localJob)) {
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
        if (route === "local" && (phase === "ready" || phase === "saved")) {
          localBytes = null;
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
          savedPath = null;
          billedCharacters = null;
        }
        if (phase === "failed" && !job) {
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
      if (route === "local" && (running || localJob)) {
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
        if (route === "local" && (phase === "ready" || phase === "saved")) {
          localBytes = null;
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
          retry = null;
          retryMayCharge = false;
          savedPath = null;
          billedCharacters = null;
        }
        if (phase === "failed" && !job) {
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
      source = nextSource;
      target = effective;
      detectedCache = null;
      shownSource = nextSource;
      shownTarget = effective;
      shownResolvedTarget = effective;
      if (phase === "failed" && !job) {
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
      let list = eligible();
      if (list.length === 0 && !routeExplicit) {
        const other: DocumentTranslationRoute = route === "deepl" ? "local" : "deepl";
        if (eligibleFor(other).length > 0) {
          route = other;
          presetId = null;
          list = eligible();
        }
      }
      if (list.length === 0) {
        if (phase === "ready" || phase === "saved" || phase === "failed") {
          localJob?.cancel();
          localJob = null;
          job = null;
          downloaded = null;
          localBytes = null;
          localProgress = null;
          retryMayCharge = false;
          file = null;
          fileVersion += 1;
          detectedCache = null;
        }
        showIdle();
        return;
      }
      if (
        phase === "ready" ||
        phase === "saved" ||
        (phase === "failed" && (job !== null || localJob !== null))
      ) {
        const previousPreset = shownPreset;
        syncDefaultPreset();
        if (shownPreset !== presetId) {
          shownPreset = presetId;
          if (previousPreset !== shownPreset) touch();
        }
        return;
      }
      showIdle();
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
    start,
    async checkAgain() {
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
    async save() {
      const bytes = route === "local" ? localBytes : downloaded;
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
