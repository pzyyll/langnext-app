import { createLogger, type Logger } from "../../services/log";
import {
  AUTO_LANGUAGE,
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

/** Wait between status calls when DeepL does not send Retry-After. */
export const DOCUMENT_STATUS_DELAY_MS = 2_000;

export type DocumentSessionPhase =
  | "no-preset"
  | "empty"
  | "selected"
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
  | "save";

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
  retry: "status" | "download" | null;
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
  onTranslated?: (presetId: string) => void;
  onSaved?: (entry: DocumentSessionSavedInfo) => void;
  log?: Pick<Logger, "warn">;
  onChange?: () => void;
}

interface Snapshot {
  presetId: string;
  credentialRef: string;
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
  let detectAbort: AbortController | null = null;
  let detectedCache: { fileVersion: number; detectors: string; language: LanguageId } | null = null;
  let billedCharacters: number | null = null;
  let savedPath: string | null = null;
  let failure: DocumentSessionFailure | null = null;
  let resolutionFailure: DocumentResolutionFailure | null = null;
  let retry: DocumentSessionView["retry"] = null;
  let phase: DocumentSessionPhase = idlePhase();
  let shownPreset: string | null = null;
  let shownSource: SourceLanguageId = AUTO_LANGUAGE;
  let shownTarget: TargetLanguageId = AUTO_LANGUAGE;
  let shownResolvedTarget: LanguageId | null = null;
  let shownFile: string | null = null;
  let shownBytes: number | null = null;

  function eligible() {
    return eligibleDocumentTranslationPresets(ports.presets(), ports.channel() !== null);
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
    billedCharacters = null;
    savedPath = null;
    shownPreset = presetId;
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
    touch();
  }

  function matches(snapshot: Snapshot): boolean {
    if (presetId !== snapshot.presetId || fileVersion !== snapshot.fileVersion) return false;
    if (source !== snapshot.source || target !== snapshot.target) return false;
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

  async function start() {
    if (running || job) return;
    const channel = ports.channel();
    const preset = eligible().find((item) => item.id === presetId);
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
        retry,
      };
    },
    setPreset(id: string) {
      presetId = id;
      if (!running) {
        shownPreset = id;
        touch();
      }
    },
    setSource(language: SourceLanguageId) {
      source = language;
      if (!running) {
        shownSource = language;
        if (phase === "failed" && !job) {
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
        }
        touch();
      }
    },
    setTarget(language: TargetLanguageId) {
      target = language;
      if (!running) {
        shownTarget = language;
        shownResolvedTarget = language === AUTO_LANGUAGE ? null : language;
        if (phase === "failed" && !job) {
          phase = file ? "selected" : "empty";
          failure = null;
          resolutionFailure = null;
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
      if (nextSource !== AUTO_LANGUAGE && toDeepLSourceLanguage(nextSource) === null) return;
      if (toDeepLTargetLanguage(effective) === null) return;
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
      }
      touch();
    },
    refresh() {
      if (running) return;
      const list = eligible();
      if (list.length === 0) {
        if (phase === "ready" || phase === "saved" || phase === "failed") {
          job = null;
          downloaded = null;
          file = null;
          fileVersion += 1;
          detectedCache = null;
        }
        showIdle();
        return;
      }
      if (phase === "ready" || phase === "saved" || (phase === "failed" && job !== null)) {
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
      token += 1;
      abortDetection();
      running = false;
      job = null;
      downloaded = null;
      fileVersion += 1;
      detectedCache = null;
      file = next;
      showIdle();
    },
    discard() {
      token += 1;
      abortDetection();
      running = false;
      job = null;
      downloaded = null;
      file = null;
      fileVersion += 1;
      detectedCache = null;
      showIdle();
    },
    start,
    async checkAgain() {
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
      const saveTarget =
        shownResolvedTarget ?? (shownTarget !== AUTO_LANGUAGE ? shownTarget : null);
      if (phase !== "ready" || !downloaded || !saveTarget || !shownFile) return;
      const current = token;
      const bytes = downloaded;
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
      downloaded = null;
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
