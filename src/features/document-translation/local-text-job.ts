import {
  AUTO_LANGUAGE,
  isLanguageId,
  type LanguageId,
  type SourceLanguageId,
  type TargetLanguageId,
} from "../../framework/languages";
import { DEEPL_MAX_REQUEST_BYTES } from "../../modules/deepl/client";
import { toDeepLSourceLanguage, toDeepLTargetLanguage } from "../../modules/deepl/languages";
import { DEEPLX_TEXT_LIMIT } from "../../modules/deeplx/client";
import { toDeepLXSourceLanguage, toDeepLXTargetLanguage } from "../../modules/deeplx/languages";
import { GOOGLE_CLOUD_TRANSLATION_MAX_REQUEST_BYTES } from "../../modules/google-cloud-translation/client";
import { toGoogleTranslationLanguage } from "../../modules/google-cloud-translation/languages";
import { createLogger, type Logger } from "../../services/log";
import type { LanguageDetectionFailureCode } from "../language-detection/detect";
import type { LanguageDetectionSnapshot } from "../language-detection/preferences";
import {
  resolveTargetLanguage,
  type LanguageResolutionFailureCode,
} from "../language-detection/resolve";
import { modelsStore } from "../models/store";
import type { TranslationPreset } from "../presets/types";
import type { TranslateWithPresetOptions } from "../../modules/translation/types";
import { translateWithPreset } from "../presets/translate";
import { createLatestTask, type LatestTaskRun } from "../../shared/latest-task";

const log = createLogger("document-translation/local-text-job");

/** Characters a provider never sees because its prompt template owns them. */
const AI_CONSERVATIVE_BUDGET = 6_000;
const GOOGLE_WEB_CONSERVATIVE_BUDGET = 5_000;
const WORST_CASE_UTF8_BYTES_PER_UNIT = 3;
const DETECTION_SAMPLE_LIMIT = 2_000;

export interface LocalDocumentLocation {
  kind: "paragraph" | "cell" | "page" | "entry";
  index?: number;
}

export interface LocalDocumentSegment {
  id: string;
  text: string;
  location?: LocalDocumentLocation;
}

export type LocalDocumentPrepareResult =
  | { status: "ready"; handle: number; segments: LocalDocumentSegment[] }
  | {
      status: "empty" | "unsupported" | "too-large" | "invalid" | "failed";
      location?: LocalDocumentLocation;
    };

export type LocalDocumentRenderResult =
  | { status: "ready"; bytes: Uint8Array }
  | { status: "stale" | "invalid" | "failed"; location?: LocalDocumentLocation };

export interface LocalDocumentNativePort {
  prepare(name: string, bytes: Uint8Array): Promise<LocalDocumentPrepareResult>;
  render(
    handle: number,
    translations: Array<{ id: string; text: string }>,
  ): Promise<LocalDocumentRenderResult>;
  release(handle: number): void;
}

export type LocalTextJobDetection =
  | { ok: true; language: LanguageId }
  | { ok: false; code: LanguageDetectionFailureCode | "unreadable-sample" };

export interface LocalTextJobProgress {
  stage: "prepare" | "detect" | "translate" | "render";
  completedParts: number;
  totalParts: number;
}

export interface LocalTextJobStartInput {
  name: string;
  bytes: Uint8Array;
  preset: TranslationPreset;
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
  detection: LanguageDetectionSnapshot;
  detectTextLanguage?: (
    sample: string,
    detectors: LanguageDetectionSnapshot["detectors"],
    signal: AbortSignal,
  ) => Promise<LocalTextJobDetection>;
}

export type DocumentResolutionFailure = LanguageResolutionFailureCode | "unreadable-sample";

export type LocalTextJobFailureCode =
  | "prepare"
  | "unsupported-format"
  | "same-language"
  | "resolution"
  | "translation"
  | "empty-response"
  | "segment-too-large"
  | "limit"
  | "render"
  | "changed";

export type LocalTextJobResult =
  | {
      ok: true;
      bytes: Uint8Array;
      sourceLanguage: LanguageId;
      targetLanguage: LanguageId;
    }
  | {
      ok: false;
      cancelled: boolean;
      code: LocalTextJobFailureCode;
      retryable: boolean;
      retryMayCharge?: boolean;
      location?: LocalDocumentLocation;
      resolutionFailure?: DocumentResolutionFailure;
    };

export interface LocalTextJobPorts {
  native: LocalDocumentNativePort;
  translate?: (
    input: Parameters<typeof translateWithPreset>[0],
    options?: TranslateWithPresetOptions,
  ) => ReturnType<typeof translateWithPreset>;
  onProgress?: (progress: LocalTextJobProgress) => void;
  log?: Pick<Logger, "warn">;
}

export type LocalTextJob = ReturnType<typeof createLocalTextJob>;

interface Part {
  segmentId: string;
  text: string;
}

interface JobState {
  sessionId: string;
  preset: TranslationPreset;
  detection: LanguageDetectionSnapshot;
  detectTextLanguage: LocalTextJobStartInput["detectTextLanguage"];
  handle: number;
  segments: LocalDocumentSegment[];
  parts: Part[];
  completed: Array<string | null>;
  nextPart: number;
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
  run: LatestTaskRun;
}

type ResolvedLanguages = { source: LanguageId; target: LanguageId };
type ResolutionOutcome =
  | { ok: true; languages: ResolvedLanguages }
  | { ok: false; cancelled: boolean; failure?: DocumentResolutionFailure };

interface GraphemeSegment {
  segment: string;
}
interface GraphemeSegmenter {
  segment(input: string): Iterable<GraphemeSegment>;
}
type GraphemeSegmenterConstructor = new (
  locales?: string,
  options?: { granularity: "grapheme" },
) => GraphemeSegmenter;

function snapshotPreset(preset: TranslationPreset): TranslationPreset {
  return JSON.parse(JSON.stringify(preset)) as TranslationPreset;
}

function worstCaseCharacters(bytes: number, overhead: number): number {
  return Math.max(1, Math.floor((bytes - overhead) / WORST_CASE_UTF8_BYTES_PER_UNIT));
}

/**
 * One conservative request budget per engine. Providers without a published text
 * length get a documented character budget instead of an unbounded request.
 */
function requestBudget(preset: TranslationPreset): number {
  const engine = preset.engine;
  switch (engine.kind) {
    case "deepl":
      return worstCaseCharacters(DEEPL_MAX_REQUEST_BYTES, 1_024);
    case "deeplx":
      return DEEPLX_TEXT_LIMIT;
    case "google-cloud":
      return worstCaseCharacters(GOOGLE_CLOUD_TRANSLATION_MAX_REQUEST_BYTES, 2_048);
    case "google-web":
      return GOOGLE_WEB_CONSERVATIVE_BUDGET;
    case "ai": {
      const template =
        engine.templates.find((item) => item.id === engine.defaultTemplateId) ??
        engine.templates[0];
      const overhead = template
        ? template.systemTemplate.length + template.userTemplate.length - "{{text}}".length
        : 0;
      const models = modelsStore.models().filter((model) => engine.modelIds.includes(model.id));
      const contexts = models
        .map((model) => model.contextLimit)
        .filter((limit): limit is number => typeof limit === "number" && limit > 0);
      if (contexts.length === 0) {
        return Math.max(1, AI_CONSERVATIVE_BUDGET - Math.max(0, overhead));
      }
      const outputs = models
        .map((model) => model.maxTokens)
        .filter((limit): limit is number => typeof limit === "number" && limit > 0);
      const output = outputs.length > 0 ? Math.min(...outputs) : 0;
      // One character per token is deliberately pessimistic for non-ASCII prose.
      return Math.max(1, Math.min(...contexts) - output - Math.max(0, overhead));
    }
  }
}

function sentenceSplit(text: string, budget: number): number | null {
  const window = text.slice(0, budget);
  const pattern = /(?:[.!?][ \t\n\r\u3000]+)|(?:[。！？])/g;
  let split: number | null = null;
  for (const match of window.matchAll(pattern)) {
    const end = (match.index ?? 0) + match[0].length;
    if (end > 0 && end < text.length) split = end;
  }
  return split;
}

function wordSplit(text: string, budget: number): number | null {
  const limit = Math.min(budget, text.length - 1);
  for (let index = limit; index > 0; index -= 1) {
    if (/\s/.test(text.charAt(index - 1))) return index;
  }
  return null;
}

function graphemes(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: GraphemeSegmenterConstructor }).Segmenter;
  if (!Segmenter) return fallbackGraphemes(text);
  const segmenter = new Segmenter("und", { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (item) => item.segment);
}

/**
 * Groups code points the way a reader sees them when the runtime has no
 * `Intl.Segmenter`: combining marks, emoji modifiers, variation selectors and
 * ZWJ sequences stay with their base character.
 */
function fallbackGraphemes(text: string): string[] {
  const clusters: string[] = [];
  let current = "";
  let joinNext = false;
  for (const point of Array.from(text)) {
    const codePoint = point.codePointAt(0) ?? 0;
    const combining = /\p{M}/u.test(point);
    const modifier =
      codePoint === 0x200d ||
      (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
      (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff);
    if (current.length === 0) {
      current = point;
      joinNext = modifier;
      continue;
    }
    if (combining || modifier || joinNext) {
      current += point;
      joinNext = codePoint === 0x200d;
      continue;
    }
    clusters.push(current);
    current = point;
    joinNext = modifier;
  }
  if (current.length > 0) clusters.push(current);
  return clusters;
}

function graphemeSplit(text: string, budget: number): number | null {
  let consumed = 0;
  for (const grapheme of graphemes(text)) {
    if (consumed + grapheme.length > budget) break;
    consumed += grapheme.length;
  }
  return consumed > 0 && consumed < text.length ? consumed : null;
}

/** Sentence, then word, then grapheme: no split ever cuts a visible unit in half. */
function splitText(text: string, budget: number): string[] | null {
  if (text.length <= budget) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > budget) {
    const split =
      sentenceSplit(rest, budget) ?? wordSplit(rest, budget) ?? graphemeSplit(rest, budget);
    if (split === null) return null;
    parts.push(rest.slice(0, split));
    rest = rest.slice(split);
  }
  parts.push(rest);
  return parts;
}

function presetSupports(
  preset: TranslationPreset,
  source: LanguageId,
  target: LanguageId,
): boolean {
  const engine = preset.engine;
  switch (engine.kind) {
    case "deepl":
      return toDeepLSourceLanguage(source) !== null && toDeepLTargetLanguage(target) !== null;
    case "deeplx":
      return toDeepLXSourceLanguage(source) !== null && toDeepLXTargetLanguage(target) !== null;
    case "google-cloud":
      return (
        toGoogleTranslationLanguage(source) !== null && toGoogleTranslationLanguage(target) !== null
      );
    default:
      return isLanguageId(source) && isLanguageId(target);
  }
}

function cancelledResult(code: LocalTextJobFailureCode = "translation"): LocalTextJobResult {
  return { ok: false, cancelled: true, code, retryable: false };
}

/** One in-memory local document operation; completed parts survive an explicit retry. */
export function createLocalTextJob(ports: LocalTextJobPorts) {
  const logger = ports.log ?? log;
  const runTranslate = ports.translate ?? translateWithPreset;
  const tasks = createLatestTask();
  let state: JobState | null = null;
  let lastFailure: LocalTextJobResult | null = null;

  function releaseHandle(handle: number) {
    try {
      ports.native.release(handle);
    } catch (error) {
      logger.warn("Could not release the local document handle.", error);
    }
  }

  function clear() {
    const owned = state;
    state = null;
    if (owned !== null) releaseHandle(owned.handle);
  }

  function fail(run: LatestTaskRun, result: LocalTextJobResult, keep: boolean): LocalTextJobResult {
    if (!run.isCurrent()) return cancelledResult("changed");
    if (!keep) {
      clear();
      run.finish();
    }
    lastFailure = result;
    return result;
  }

  function cancelRun(
    run: LatestTaskRun,
    code: LocalTextJobFailureCode = "translation",
  ): LocalTextJobResult {
    if (run.isCurrent()) {
      clear();
      run.finish();
    }
    return cancelledResult(code);
  }

  async function resolveLanguages(current: JobState): Promise<ResolutionOutcome> {
    const signal = current.run.signal;
    let source: LanguageId;
    if (current.sourceLanguage !== AUTO_LANGUAGE) {
      source = current.sourceLanguage;
    } else {
      const sample = current.segments
        .map((segment) => segment.text)
        .join("\n")
        .trim()
        .slice(0, DETECTION_SAMPLE_LIMIT);
      if (sample.length === 0) {
        return { ok: false, cancelled: false, failure: "unreadable-sample" };
      }
      const detect = current.detectTextLanguage;
      if (!detect || current.detection.detectors.length === 0) {
        return { ok: false, cancelled: false, failure: "unconfigured" };
      }
      ports.onProgress?.({
        stage: "detect",
        completedParts: 0,
        totalParts: current.parts.length,
      });
      if (!current.run.isCurrent()) return { ok: false, cancelled: true };
      let detected: LocalTextJobDetection;
      try {
        detected = await detect(sample, current.detection.detectors, signal);
      } catch (error) {
        if (!current.run.isCurrent() || signal.aborted) return { ok: false, cancelled: true };
        logger.warn("Could not detect the local document language.", error);
        return { ok: false, cancelled: false, failure: "failed" };
      }
      if (!current.run.isCurrent() || signal.aborted) return { ok: false, cancelled: true };
      if (!detected.ok) return { ok: false, cancelled: false, failure: detected.code };
      source = detected.language;
    }

    let target: LanguageId;
    if (current.targetLanguage !== AUTO_LANGUAGE) {
      target = current.targetLanguage;
    } else {
      const resolved = resolveTargetLanguage({
        sourceLanguage: source,
        targetLanguage: AUTO_LANGUAGE,
        detection: current.detection,
      });
      if (!resolved.ok) return { ok: false, cancelled: false, failure: resolved.code };
      target = resolved.targetLanguage;
    }

    if (source === target) return { ok: false, cancelled: false };
    if (!presetSupports(current.preset, source, target)) {
      return { ok: false, cancelled: false, failure: "unsupported_language" };
    }
    return { ok: true, languages: { source, target } };
  }

  async function runPending(current: JobState): Promise<LocalTextJobResult> {
    const run = current.run;

    for (let index = current.nextPart; index < current.parts.length; index += 1) {
      if (!run.isCurrent()) return cancelledResult("changed");
      const part = current.parts[index]!;
      if (current.sourceLanguage === AUTO_LANGUAGE || current.targetLanguage === AUTO_LANGUAGE) {
        return fail(
          run,
          { ok: false, cancelled: false, code: "resolution", retryable: false },
          false,
        );
      }
      ports.onProgress?.({
        stage: "translate",
        completedParts: index,
        totalParts: current.parts.length,
      });
      if (!run.isCurrent()) return cancelledResult("changed");
      let translated;
      try {
        translated = await runTranslate(
          {
            preset: current.preset,
            sourceText: part.text,
            sourceLanguage: current.sourceLanguage,
            targetLanguage: current.targetLanguage,
          },
          { signal: run.signal, privacy: "document", sessionId: current.sessionId },
        );
      } catch (error) {
        if (!run.isCurrent()) return cancelledResult("changed");
        logger.warn("Local document translation failed.", error);
        return fail(
          run,
          {
            ok: false,
            cancelled: false,
            code: "translation",
            retryable: true,
          },
          true,
        );
      }
      if (!run.isCurrent()) return cancelledResult("changed");
      if (translated.status !== "success") {
        if (translated.status === "cancelled") {
          return cancelRun(run);
        }
        const error = translated.error;
        if (error.kind !== "provider") {
          return fail(
            run,
            { ok: false, cancelled: false, code: "translation", retryable: false },
            false,
          );
        }
        if (error.code === "invalid_request") {
          return fail(
            run,
            {
              ok: false,
              cancelled: false,
              code: "limit",
              retryable: false,
            },
            false,
          );
        }
        const retryMayCharge = error.code === "timeout" || error.code === "network";
        const retryable =
          retryMayCharge ||
          error.code === "server" ||
          error.code === "rate_limited" ||
          error.code === "invalid_response";
        return fail(
          run,
          {
            ok: false,
            cancelled: false,
            code: "translation",
            retryable,
            ...(retryMayCharge ? { retryMayCharge: true } : {}),
          },
          retryable,
        );
      }
      if (translated.text.trim().length === 0) {
        return fail(
          run,
          { ok: false, cancelled: false, code: "empty-response", retryable: false },
          false,
        );
      }
      current.completed[index] = translated.text;
      current.nextPart = index + 1;
    }

    const translations = current.segments.map((segment) => ({
      id: segment.id,
      text: current.parts
        .map((part, index) =>
          part.segmentId === segment.id ? (current.completed[index] ?? "") : null,
        )
        .filter((value): value is string => value !== null)
        .join(""),
    }));
    ports.onProgress?.({
      stage: "render",
      completedParts: current.parts.length,
      totalParts: current.parts.length,
    });
    if (!run.isCurrent()) return cancelledResult("changed");
    let rendered;
    try {
      rendered = await ports.native.render(current.handle, translations);
    } catch (error) {
      if (!run.isCurrent()) return cancelledResult("changed");
      logger.warn("Could not render the local document.", error);
      return fail(run, { ok: false, cancelled: false, code: "render", retryable: false }, false);
    }
    if (!run.isCurrent()) return cancelledResult("changed");
    if (rendered.status !== "ready") {
      return fail(
        run,
        {
          ok: false,
          cancelled: false,
          code: rendered.status === "stale" ? "changed" : "render",
          retryable: false,
          location: rendered.location,
        },
        false,
      );
    }
    const languages = {
      source: current.sourceLanguage as LanguageId,
      target: current.targetLanguage as LanguageId,
    };
    clear();
    run.finish();
    return {
      ok: true,
      bytes: rendered.bytes,
      sourceLanguage: languages.source,
      targetLanguage: languages.target,
    };
  }

  return {
    async start(input: LocalTextJobStartInput): Promise<LocalTextJobResult> {
      const run = tasks.start();
      clear();
      lastFailure = null;
      ports.onProgress?.({ stage: "prepare", completedParts: 0, totalParts: 0 });
      if (!run.isCurrent()) return cancelledResult("changed");

      let prepared: LocalDocumentPrepareResult;
      try {
        prepared = await ports.native.prepare(input.name, input.bytes);
      } catch (error) {
        if (!run.isCurrent()) return cancelledResult("changed");
        logger.warn("Could not prepare the local document.", error);
        return fail(run, { ok: false, cancelled: false, code: "prepare", retryable: false }, false);
      }
      if (!run.isCurrent()) {
        if (prepared.status === "ready") releaseHandle(prepared.handle);
        return cancelledResult("changed");
      }
      if (prepared.status !== "ready") {
        return fail(
          run,
          {
            ok: false,
            cancelled: false,
            code: prepared.status === "unsupported" ? "unsupported-format" : "prepare",
            retryable: false,
            location: prepared.location,
          },
          false,
        );
      }

      const current: JobState = {
        run,
        sessionId: crypto.randomUUID(),
        preset: snapshotPreset(input.preset),
        detection: input.detection,
        detectTextLanguage: input.detectTextLanguage,
        handle: prepared.handle,
        segments: prepared.segments,
        parts: [],
        completed: [],
        nextPart: 0,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
      };
      state = current;

      const resolution = await resolveLanguages(current);
      if (!run.isCurrent()) return cancelledResult("changed");
      if (!resolution.ok) {
        if (resolution.cancelled) return cancelRun(run, "changed");
        if (resolution.failure === undefined) {
          return fail(
            run,
            { ok: false, cancelled: false, code: "same-language", retryable: false },
            false,
          );
        }
        return fail(
          run,
          {
            ok: false,
            cancelled: false,
            code: "resolution",
            retryable: false,
            resolutionFailure: resolution.failure,
          },
          false,
        );
      }
      current.sourceLanguage = resolution.languages.source;
      current.targetLanguage = resolution.languages.target;

      const budget = requestBudget(current.preset);
      const parts: Part[] = [];
      for (const segment of current.segments) {
        const split = splitText(segment.text, budget);
        if (split === null) {
          return fail(
            run,
            {
              ok: false,
              cancelled: false,
              code: "segment-too-large",
              retryable: false,
              location: segment.location,
            },
            false,
          );
        }
        for (const text of split) parts.push({ segmentId: segment.id, text });
      }
      current.parts = parts;
      current.completed = parts.map(() => null);
      return runPending(current);
    },
    async retry(): Promise<LocalTextJobResult> {
      const current = state;
      if (!current || !lastFailure || lastFailure.ok) {
        const result: LocalTextJobResult = {
          ok: false,
          cancelled: false,
          code: "changed",
          retryable: false,
        };
        lastFailure = result;
        return result;
      }
      if (!lastFailure.retryable) return lastFailure;
      lastFailure = null;
      return runPending(current);
    },
    cancel() {
      tasks.cancel();
      clear();
      lastFailure = null;
    },
    release() {
      tasks.cancel();
      clear();
      lastFailure = null;
    },
  };
}
