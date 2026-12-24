import type { LanguageId, SourceLanguageId, TargetLanguageId } from "../../framework/languages";
import { createLatestTask, type LatestTaskRun } from "../../shared/latest-task";
import { AUTO_LANGUAGE } from "../../framework/languages";
import type {
  TranslateWithPresetInput,
  TranslateWithPresetResult,
} from "../../modules/translation/types";
import { createLogger, type Logger } from "../../services/log";
import { languageResolutionErrorMessage } from "../language-detection/messages";
import type { LanguageDetectionResult } from "../language-detection/detect";
import {
  resolveTargetLanguage,
  type LanguageResolutionFailureCode,
} from "../language-detection/resolve";
import type {
  EnabledDetectionChannel,
  LanguageDetectionSnapshot,
} from "../language-detection/preferences";
import type { TranslationPreset } from "../presets/types";
import type {
  ImageLayoutChannel,
  ImageLayoutOutcome,
  ImageLayoutRegion,
  ImageLayoutSelection,
} from "../ocr/layout";

/** One image run: recognizing, translating, composing, then the comparison. */
export type ImageSessionPhase =
  | "empty"
  | "ready"
  | "recognizing"
  | "translating"
  | "composing"
  | "complete"
  | "failed";

/** The step a failure belongs to, so the page can name it instead of guessing. */
export type ImageSessionStage = "preflight" | "recognize" | "translate" | "compose" | "history";

export type ImageSessionFailure =
  | "file"
  /** No usable layout OCR binding, or one that cannot run now. */
  | "ocr"
  /** The saved Baidu mode returns text only, so it has no line positions. */
  | "ocr-mode"
  /** No enabled translation preset. */
  | "preset"
  /** The language pair cannot be resolved before translating. */
  | "language"
  | "no-text"
  | "ocr-failed"
  | "translate-failed"
  | "compose-failed"
  /** A region cannot hold its translation legibly. */
  | "compose-unfittable"
  /** A region or its source geometry is impossible. */
  | "compose-invalid"
  | "cancelled";

export interface ImageSessionImage {
  name: string;
  bytes: Uint8Array;
  format: string;
  width: number;
  height: number;
  /** The oriented PNG recognition reads. */
  png: Uint8Array;
  sourcePath: string | null;
}

export interface ImageSessionComparison {
  bytes: Uint8Array;
  format: string;
  width: number;
  height: number;
}

/** What one finished run hands to history; it already owns the bytes. */
export interface ImageSessionResult {
  fileName: string;
  imageBytes: Uint8Array;
  imageFormat: string;
  width: number;
  height: number;
  resultBytes: Uint8Array;
  ocrChannelLabel: string;
  presetId: string;
  presetName: string;
  /** The language the text was recognized in: the detected one for Automatic. */
  sourceLanguage: LanguageId;
  targetLanguage: LanguageId;
  sourceText: string;
  targetText: string;
}

export interface ImageSessionProgress {
  /** Whole-run percentage (0..100) once region count is known; null while extent is unknown. */
  percent: number | null;
  completed: number;
  total: number;
}

export interface ImageSessionView {
  phase: ImageSessionPhase;
  progress: ImageSessionProgress | null;
  failure: ImageSessionFailure | null;
  stage: ImageSessionStage | null;
  /** The failed step's own message, already localized; null when the page owns the copy. */
  detail: string | null;
  image: ImageSessionImage | null;
  comparison: ImageSessionComparison | null;
  presetId: string | null;
  /** The channel and mode the run used, already localized. */
  ocrLabel: string | null;
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
  detectedSourceLanguage: LanguageId | null;
  resolvedTargetLanguage: LanguageId | null;
  /** The recognized text in reading order; each line joined by a newline. */
  sourceText: string;
  /** The translated text in reading order, one line per recognized line. */
  targetText: string;
  /** The completed run kept the result but could not save it to history. */
  historyFailed: boolean;
}

export type ComposeFailureReason = "invalid" | "unfittable" | "failed";

export type ComposeOutcome =
  | { ok: true; bytes: Uint8Array; format: string; width: number; height: number }
  | { ok: false; reason: ComposeFailureReason };

export interface ImageSessionPorts {
  presets(): readonly TranslationPreset[];
  /** The saved OCR binding an image may go to; read again at the start of every run. */
  layoutSelection(): ImageLayoutSelection;
  recognizeLayout(
    png: Uint8Array,
    signal: AbortSignal,
    id: ImageLayoutChannel,
  ): Promise<ImageLayoutOutcome>;
  translate(
    input: TranslateWithPresetInput,
    options: { signal: AbortSignal },
  ): Promise<TranslateWithPresetResult>;
  compose(
    input: {
      bytes: Uint8Array;
      /** The source container, so the result is encoded in the same one. */
      format: string;
      regions: readonly ImageLayoutRegion[];
      translations: readonly string[];
    },
    signal: AbortSignal,
  ): Promise<ComposeOutcome>;
  detectionSnapshot?(): LanguageDetectionSnapshot;
  detectSourceLanguage?(
    text: string,
    detectors: readonly EnabledDetectionChannel[],
    signal: AbortSignal,
  ): Promise<LanguageDetectionResult>;
  /** Records the finished comparison; a failure leaves the live result usable. */
  onComplete?(result: ImageSessionResult): Promise<void> | void;
  onChange?(): void;
  log?: Pick<Logger, "warn">;
}

export interface ImageSessionInput {
  image: ImageSessionImage;
}

const EMPTY_DETECTION_SNAPSHOT: LanguageDetectionSnapshot = {
  detectors: [],
  nativeLanguage: null,
  preferredTranslationLanguage: null,
};

const RECOGNIZE_COMPLETE_PERCENT = 15;
const TRANSLATE_SPAN_PERCENT = 77;
const COMPOSE_PERCENT = 95;

function translationPercent(completed: number, total: number): number {
  if (total <= 0) return RECOGNIZE_COMPLETE_PERCENT;
  const ratio = Math.min(1, Math.max(0, completed / total));
  return Math.round(RECOGNIZE_COMPLETE_PERCENT + ratio * TRANSLATE_SPAN_PERCENT);
}

function detectionMessage(code: LanguageResolutionFailureCode): string {
  return languageResolutionErrorMessage(code);
}

/** The first enabled preset, matching the toolbar's own choice. */
export function defaultImagePreset(
  presets: readonly TranslationPreset[],
): TranslationPreset | null {
  return presets.find((preset) => preset.enabled) ?? null;
}

/**
 * One image session: the page hands it an input and settings, and it owns the run.
 * A snapshot of the settings starts each run, and every late result of a cancelled or
 * replaced run is ignored by the task slot as well as by the abort signal.
 */
export function createImageSession(ports: ImageSessionPorts) {
  const log = ports.log ?? createLogger("image-translation/session");
  const tasks = createLatestTask();
  let running = false;
  let image: ImageSessionImage | null = null;
  let imageVersion = 0;
  let presetId: string | null = null;
  let source: SourceLanguageId = AUTO_LANGUAGE;
  let target: TargetLanguageId = AUTO_LANGUAGE;
  let phase: ImageSessionPhase = "empty";
  let progress: ImageSessionProgress | null = null;
  let failure: ImageSessionFailure | null = null;
  let stage: ImageSessionStage | null = null;
  let detail: string | null = null;
  let comparison: ImageSessionComparison | null = null;
  let sourceText = "";
  let targetText = "";
  let detected: LanguageId | null = null;
  let resolvedTarget: LanguageId | null = null;
  let ocrLabel: string | null = null;
  let historyFailed = false;

  function touch() {
    ports.onChange?.();
  }

  function idlePhase(): ImageSessionPhase {
    return image ? "ready" : "empty";
  }

  function activePreset(): TranslationPreset | null {
    const list = ports.presets();
    if (presetId !== null) {
      const chosen = list.find((preset) => preset.id === presetId && preset.enabled);
      if (chosen) return chosen;
    }
    return defaultImagePreset(list);
  }

  function reset() {
    running = false;
    comparison = null;
    sourceText = "";
    targetText = "";
    detected = null;
    resolvedTarget = null;
    ocrLabel = null;
    historyFailed = false;
    failure = null;
    stage = null;
    detail = null;
    progress = null;
    phase = idlePhase();
  }

  function fail(
    run: LatestTaskRun,
    reason: ImageSessionFailure,
    at: ImageSessionStage,
    message: string | null = null,
  ) {
    if (!run.isCurrent()) return;
    running = false;
    phase = "failed";
    progress = null;
    failure = reason;
    stage = at;
    detail = message;
    touch();
  }

  async function detectOnce(
    run: LatestTaskRun,
    text: string,
    signal: AbortSignal,
  ): Promise<LanguageId | null> {
    const snapshot = ports.detectionSnapshot?.() ?? EMPTY_DETECTION_SNAPSHOT;
    if (snapshot.detectors.length === 0 || ports.detectSourceLanguage === undefined) {
      fail(run, "language", "translate", detectionMessage("unconfigured"));
      return null;
    }
    let result: LanguageDetectionResult;
    try {
      result = await ports.detectSourceLanguage(text, snapshot.detectors, signal);
    } catch {
      if (run.isCurrent()) fail(run, "language", "translate");
      return null;
    }
    if (!run.isCurrent()) return null;
    if (!result.ok) {
      if (result.code === "cancelled") {
        fail(run, "cancelled", "translate");
        return null;
      }
      fail(run, "language", "translate", detectionMessage(result.code));
      return null;
    }
    return result.language;
  }

  async function start() {
    if (running || image === null) return;
    const run = tasks.start();
    running = true;
    try {
      await runToCompletion(run);
    } finally {
      if (run.isCurrent()) running = false;
      run.finish();
    }
  }

  async function runToCompletion(run: LatestTaskRun) {
    const signal = run.signal;
    const startedImage = image;
    if (startedImage === null) return;
    failure = null;
    stage = null;
    detail = null;
    comparison = null;
    sourceText = "";
    targetText = "";
    detected = null;
    resolvedTarget = null;
    historyFailed = false;

    const preset = activePreset();
    if (preset === null) {
      fail(run, "preset", "preflight");
      return;
    }
    const chosen = ports.layoutSelection();
    if (!chosen.ok) {
      fail(
        run,
        chosen.reason === "position-mode" ? "ocr-mode" : "ocr",
        "preflight",
        chosen.message,
      );
      return;
    }
    const startedVersion = imageVersion;
    const startedSource = source;
    const startedTarget = target;
    ocrLabel = chosen.label;
    presetId = preset.id;
    phase = "recognizing";
    progress = { percent: null, completed: 0, total: 0 };
    touch();

    let layout: ImageLayoutOutcome;
    try {
      layout = await ports.recognizeLayout(startedImage.png, signal, chosen.id);
    } catch {
      if (run.isCurrent()) fail(run, "ocr-failed", "recognize");
      return;
    }
    if (!run.isCurrent() || signal.aborted) return;
    if (layout.status === "cancelled") {
      fail(run, "cancelled", "recognize");
      return;
    }
    if (layout.status === "unavailable") {
      fail(
        run,
        layout.reason === "position-mode" ? "ocr-mode" : "ocr",
        "recognize",
        layout.message,
      );
      return;
    }
    if (layout.status === "failed") {
      fail(run, "ocr-failed", "recognize", layout.message);
      return;
    }
    if (layout.status === "no_text") {
      fail(run, "no-text", "recognize");
      return;
    }
    if (startedVersion !== imageVersion) return;
    const regions = layout.regions;
    const recognizedText = layout.text;

    phase = "translating";
    sourceText = recognizedText;
    progress = {
      percent: translationPercent(0, regions.length),
      completed: 0,
      total: regions.length,
    };
    touch();

    let concreteSource: LanguageId;
    if (startedSource === AUTO_LANGUAGE) {
      const detectedLanguage = await detectOnce(run, recognizedText, signal);
      if (detectedLanguage === null || !run.isCurrent()) return;
      detected = detectedLanguage;
      concreteSource = detectedLanguage;
    } else {
      concreteSource = startedSource;
    }

    const resolved = resolveTargetLanguage({
      sourceLanguage: concreteSource,
      targetLanguage: startedTarget,
      detection: ports.detectionSnapshot?.() ?? EMPTY_DETECTION_SNAPSHOT,
    });
    if (!resolved.ok) {
      fail(run, "language", "translate", detectionMessage(resolved.code));
      return;
    }
    resolvedTarget = resolved.targetLanguage;
    touch();

    const translations: string[] = [];
    for (const region of regions) {
      if (!run.isCurrent() || signal.aborted) {
        if (run.isCurrent()) fail(run, "cancelled", "translate");
        return;
      }
      if (region.text.trim().length === 0) {
        fail(run, "translate-failed", "translate");
        return;
      }
      let translated: TranslateWithPresetResult;
      try {
        translated = await ports.translate(
          {
            preset,
            sourceText: region.text,
            sourceLanguage: resolved.sourceLanguage,
            targetLanguage: resolved.targetLanguage,
          },
          { signal },
        );
      } catch {
        if (run.isCurrent()) fail(run, "translate-failed", "translate");
        return;
      }
      if (!run.isCurrent()) return;
      if (translated.status !== "success") {
        if (translated.status === "cancelled") {
          fail(run, "cancelled", "translate");
        } else {
          fail(run, "translate-failed", "translate", translated.error.message);
        }
        return;
      }
      if (translated.text.trim().length === 0) {
        fail(run, "translate-failed", "translate");
        return;
      }
      translations.push(translated.text.trim());
      progress = {
        percent: translationPercent(translations.length, regions.length),
        completed: translations.length,
        total: regions.length,
      };
      touch();
    }

    phase = "composing";
    progress = {
      percent: COMPOSE_PERCENT,
      completed: regions.length,
      total: regions.length,
    };
    touch();
    let composed: ComposeOutcome;
    try {
      composed = await ports.compose(
        { bytes: startedImage.bytes, format: startedImage.format, regions, translations },
        signal,
      );
    } catch {
      if (run.isCurrent()) fail(run, "compose-failed", "compose");
      return;
    }
    if (!run.isCurrent() || signal.aborted) return;
    if (!composed.ok) {
      fail(
        run,
        composed.reason === "unfittable"
          ? "compose-unfittable"
          : composed.reason === "invalid"
            ? "compose-invalid"
            : "compose-failed",
        "compose",
      );
      return;
    }

    running = false;
    comparison = {
      bytes: composed.bytes,
      format: composed.format,
      width: composed.width,
      height: composed.height,
    };
    targetText = translations.join("\n");
    progress = null;
    phase = "complete";
    touch();

    const result: ImageSessionResult = {
      fileName: startedImage.name,
      imageBytes: startedImage.bytes,
      imageFormat: startedImage.format,
      width: startedImage.width,
      height: startedImage.height,
      resultBytes: composed.bytes,
      ocrChannelLabel: chosen.label,
      presetId: preset.id,
      presetName: preset.name,
      sourceLanguage: concreteSource,
      targetLanguage: resolved.targetLanguage,
      sourceText: recognizedText,
      targetText,
    };
    try {
      await ports.onComplete?.(result);
    } catch (error) {
      log.warn("Could not save the image comparison to history.", error);
      if (run.isCurrent()) {
        historyFailed = true;
        touch();
      }
    }
  }

  return {
    view(): ImageSessionView {
      return {
        phase,
        progress,
        failure,
        stage,
        detail,
        image,
        comparison,
        presetId,
        ocrLabel,
        sourceLanguage: source,
        targetLanguage: target,
        detectedSourceLanguage: detected,
        resolvedTargetLanguage: resolvedTarget,
        sourceText,
        targetText,
        historyFailed,
      };
    },

    /** Takes the imported image; a running job is dropped, never shown beside it. */
    select(next: ImageSessionImage) {
      tasks.cancel();
      image = next;
      imageVersion += 1;
      reset();
      touch();
    },

    discard() {
      tasks.cancel();
      image = null;
      imageVersion += 1;
      reset();
      touch();
    },

    /**
     * Restores a completed comparison from history without running a provider. The
     * toolbar keeps its own preset and language pair, so viewing a row never changes the
     * defaults the next image uses; only the comparison and its own actions change.
     */
    restore(input: {
      image: ImageSessionImage;
      comparison: ImageSessionComparison;
      ocrLabel: string;
      /** The row's own preset, kept for reference; the toolbar is untouched. */
      presetId: string | null;
      presetName: string | null;
      /** The row's resolved pair; it names the saved copy and never the toolbar. */
      sourceLanguage: LanguageId;
      targetLanguage: LanguageId;
      sourceText: string;
      targetText: string;
    }) {
      tasks.cancel();
      running = false;
      image = input.image;
      imageVersion += 1;
      comparison = input.comparison;
      ocrLabel = input.ocrLabel;
      detected = null;
      resolvedTarget = input.targetLanguage;
      sourceText = input.sourceText;
      targetText = input.targetText;
      historyFailed = false;
      failure = null;
      stage = null;
      detail = null;
      progress = null;
      phase = "complete";
      touch();
    },

    restorePreferences(saved: {
      presetId: string | null;
      sourceLanguage: SourceLanguageId;
      targetLanguage: TargetLanguageId;
    }) {
      presetId = saved.presetId;
      source = saved.sourceLanguage;
      target = saved.targetLanguage;
      touch();
    },

    setPreset(id: string) {
      presetId = id;
      touch();
    },

    setSource(language: SourceLanguageId) {
      source = language;
      touch();
    },

    setTarget(language: TargetLanguageId) {
      target = language;
      touch();
    },

    /** Explicit cancellation: the original stays, no result is kept, nothing else runs. */
    cancel() {
      if (!running) return;
      tasks.cancel();
      running = false;
      progress = null;
      phase = "failed";
      failure = "cancelled";
      detail = null;
      touch();
    },

    /** Re-runs the current image with the current settings; provider calls may be billed. */
    start,
  };
}

export type ImageSession = ReturnType<typeof createImageSession>;
