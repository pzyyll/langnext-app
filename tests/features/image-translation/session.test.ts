import { expect, test } from "nsh/test";
import { AUTO_LANGUAGE } from "../../../src/framework/languages";
import type { LanguageDetectionResult } from "../../../src/features/language-detection/detect";
import type { LanguageDetectionSnapshot } from "../../../src/features/language-detection/preferences";
import type { ImageLayoutOutcome, ImageLayoutSelection } from "../../../src/features/ocr/layout";
import type { TranslationPreset } from "../../../src/features/presets/types";
import type { TranslateWithPresetResult } from "../../../src/modules/translation/types";
import {
  createImageSession,
  type ComposeOutcome,
  type ImageSessionImage,
  type ImageSessionPorts,
  type ImageSessionResult,
} from "../../../src/features/image-translation/session";

const SOURCE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const WORKING = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 9, 9]);
const RESULT = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 7, 7]);

function image(name = "menu.png"): ImageSessionImage {
  return {
    name,
    bytes: SOURCE,
    format: "png",
    width: 120,
    height: 60,
    png: WORKING,
    sourcePath: null,
  };
}

function deepLPreset(): TranslationPreset {
  return {
    id: "account",
    name: "Work",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "deepl", credentialRef: "account-ref", documentTranslationEnabled: false },
  };
}

function webPreset(): TranslationPreset {
  return {
    id: "web",
    name: "Google Web",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "google-web" },
  };
}

const SELECTED: ImageLayoutSelection = {
  ok: true,
  id: "baidu",
  binding: {
    enabled: true,
    configured: true,
    config: { operation: "general" },
    credentialRef: "r",
  },
  label: "Baidu OCR · General",
};

function twoLines(): ImageLayoutOutcome {
  return {
    status: "recognized",
    text: "File\nEdit",
    regions: [
      { id: "0", text: "File", left: 4, top: 6, width: 22, height: 12 },
      { id: "1", text: "Edit", left: 30, top: 6, width: 22, height: 12 },
    ],
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness(
  options: {
    preset?: TranslationPreset;
    layout?: () => Promise<ImageLayoutOutcome>;
    translate?: (text: string, index: number) => Promise<TranslateWithPresetResult>;
    compose?: (translations: readonly string[]) => Promise<ComposeOutcome>;
    detect?: (text: string) => Promise<LanguageDetectionResult>;
    detection?: LanguageDetectionSnapshot;
    onComplete?: (result: ImageSessionResult) => Promise<void>;
  } = {},
) {
  const preset = options.preset ?? deepLPreset();
  const calls = {
    layout: 0,
    translated: [] as string[],
    composed: [] as Array<readonly string[]>,
    detected: [] as string[],
    completed: [] as ImageSessionResult[],
  };
  const ports: ImageSessionPorts = {
    presets: () => [preset],
    layoutSelection: () => SELECTED,
    recognizeLayout: async () => {
      calls.layout += 1;
      return options.layout ? options.layout() : twoLines();
    },
    translate: async (input) => {
      const index = calls.translated.length;
      calls.translated.push(input.sourceText);
      if (options.translate) return options.translate(input.sourceText, index);
      return { status: "success", text: `T:${input.sourceText}`, modelId: null, templateId: null };
    },
    compose: async (input) => {
      calls.composed.push(input.translations);
      if (options.compose) return options.compose(input.translations);
      return { ok: true, bytes: RESULT, format: "png", width: 120, height: 60 };
    },
    detectionSnapshot: () =>
      options.detection ?? {
        detectors: [
          {
            id: "detect",
            binding: { enabled: true, configured: true, config: {}, credentialRef: null },
          },
        ],
        nativeLanguage: "zh",
        preferredTranslationLanguage: "en",
      },
    detectSourceLanguage: async (text) => {
      calls.detected.push(text);
      if (options.detect) return options.detect(text);
      return { ok: true, language: "en" };
    },
    onComplete: async (result) => {
      calls.completed.push(result);
      if (options.onComplete) await options.onComplete(result);
    },
    log: { warn() {} },
  };
  const session = createImageSession(ports);
  return { session, calls };
}

test("image session: one run recognizes, translates each region, then composes once", async () => {
  const { session, calls } = harness();
  session.select(image());
  session.setSource("zh");
  session.setTarget("en");
  expect(session.view()).toMatchObject({ phase: "ready", image: { name: "menu.png" } });
  await session.start();

  expect(calls.layout).toBe(1);
  expect(calls.translated).toEqual(["File", "Edit"]);
  expect(calls.composed).toEqual([["T:File", "T:Edit"]]);
  expect(calls.detected).toEqual([]);
  const view = session.view();
  expect(view.phase).toBe("complete");
  expect(view.failure).toBeNull();
  expect(view.sourceText).toBe("File\nEdit");
  expect(view.targetText).toBe("T:File\nT:Edit");
  expect(view.resolvedTargetLanguage).toBe("en");
  expect(view.ocrLabel).toBe("Baidu OCR · General");
  expect(view.comparison).toMatchObject({ bytes: RESULT, format: "png", width: 120, height: 60 });
  expect(calls.completed).toHaveLength(1);
  expect(calls.completed[0]).toMatchObject({
    fileName: "menu.png",
    ocrChannelLabel: "Baidu OCR · General",
    presetId: "account",
    sourceLanguage: "zh",
    targetLanguage: "en",
    sourceText: "File\nEdit",
    targetText: "T:File\nT:Edit",
  });
  expect(calls.completed[0]!.imageBytes).toEqual(SOURCE);
  expect(calls.completed[0]!.resultBytes).toEqual(RESULT);
});

test("image session: an automatic source is detected once from the ordered text", async () => {
  const { session, calls } = harness();
  session.select(image());
  session.setTarget(AUTO_LANGUAGE);
  await session.start();
  expect(calls.detected).toEqual(["File\nEdit"]);
  expect(session.view().detectedSourceLanguage).toBe("en");
  // An automatic target sends a non-native source to the native language.
  expect(session.view().resolvedTargetLanguage).toBe("zh");
  expect(calls.translated).toEqual(["File", "Edit"]);
});

test("image session: empty OCR never translates and never composes", async () => {
  const { session, calls } = harness({
    layout: async () => ({ status: "no_text" }),
  });
  session.select(image());
  await session.start();
  expect(calls.translated).toEqual([]);
  expect(calls.composed).toEqual([]);
  expect(session.view()).toMatchObject({
    phase: "failed",
    failure: "no-text",
    stage: "recognize",
    image: { name: "menu.png" },
    comparison: null,
  });
});
test("image session: the first failed or blank translation stops before composing", async () => {
  const failed = harness({
    translate: async (text) =>
      text === "Edit"
        ? {
            status: "failed",
            error: { kind: "provider", code: "server", message: "Provider rejected the line." },
          }
        : { status: "success", text: `T:${text}`, modelId: null, templateId: null },
  });
  failed.session.select(image());
  await failed.session.start();
  expect(failed.calls.composed).toEqual([]);
  expect(failed.calls.translated).toEqual(["File", "Edit"]);
  expect(failed.session.view()).toMatchObject({
    failure: "translate-failed",
    stage: "translate",
    detail: "Provider rejected the line.",
    comparison: null,
  });

  const blank = harness({
    translate: async () => ({ status: "success", text: "   ", modelId: null, templateId: null }),
  });
  blank.session.select(image());
  await blank.session.start();
  expect(blank.calls.translated).toEqual(["File"]);
  expect(blank.calls.composed).toEqual([]);
  expect(blank.session.view()).toMatchObject({ failure: "translate-failed", comparison: null });
});

test("image session: cancellation keeps the original and ignores the late reply", async () => {
  const gate = deferred<TranslateWithPresetResult>();
  const { session, calls } = harness({
    translate: async () => gate.promise,
  });
  session.select(image());
  const running = session.start();
  await session.start();
  expect(session.view().phase).toBe("translating");
  session.cancel();
  expect(session.view()).toMatchObject({
    phase: "failed",
    failure: "cancelled",
    comparison: null,
    image: { name: "menu.png" },
  });
  gate.resolve({ status: "success", text: "Late", modelId: null, templateId: null });
  await running;
  expect(session.view()).toMatchObject({ phase: "failed", failure: "cancelled", comparison: null });
  expect(calls.composed).toEqual([]);
  expect(calls.completed).toEqual([]);
});

test("image session: a provider cancellation stops composition and keeps the original image", async () => {
  const cancelled = harness({
    translate: async (text) =>
      text === "Edit"
        ? { status: "cancelled" }
        : { status: "success", text: `T:${text}`, modelId: null, templateId: null },
  });
  cancelled.session.select(image());
  await cancelled.session.start();
  expect(cancelled.calls.translated).toEqual(["File", "Edit"]);
  expect(cancelled.calls.composed).toEqual([]);
  expect(cancelled.calls.completed).toEqual([]);
  expect(cancelled.session.view()).toMatchObject({
    phase: "failed",
    failure: "cancelled",
    stage: "translate",
    comparison: null,
    image: { name: "menu.png" },
  });
});

test("image session: a replaced image drops the previous run", async () => {
  const gate = deferred<ImageLayoutOutcome>();
  const { session, calls } = harness({ layout: async () => gate.promise });
  session.select(image("first.png"));
  const running = session.start();
  session.select(image("second.png"));
  expect(session.view()).toMatchObject({ phase: "ready", image: { name: "second.png" } });
  gate.resolve(twoLines());
  await running;
  expect(session.view()).toMatchObject({
    phase: "ready",
    image: { name: "second.png" },
    comparison: null,
  });
  expect(calls.translated).toEqual([]);
  expect(calls.completed).toEqual([]);
});

test("image session: restoring history during OCR allows a new run on the restored image", async () => {
  const gate = deferred<ImageLayoutOutcome>();
  const { session, calls } = harness({ layout: () => gate.promise });
  session.select(image());
  session.setSource("en");
  session.setTarget("zh");
  const pending = session.start();
  session.restore({
    image: image("saved.png"),
    comparison: { bytes: RESULT, format: "png", width: 120, height: 60 },
    ocrLabel: SELECTED.label,
    presetId: null,
    presetName: null,
    sourceLanguage: "en",
    targetLanguage: "zh",
    sourceText: "File",
    targetText: "文件",
  });
  gate.resolve(twoLines());
  await pending;
  expect(calls.translated).toEqual([]);

  await session.start();
  expect(calls.completed.map((result) => result.fileName)).toEqual(["saved.png"]);
});

test("image session: preflight reports a missing preset or an unusable OCR mode", async () => {
  const noPreset = createImageSession({
    presets: () => [],
    layoutSelection: () => SELECTED,
    recognizeLayout: async () => twoLines(),
    translate: async () => ({ status: "success", text: "", modelId: null, templateId: null }),
    compose: async () => ({ ok: true, bytes: RESULT, format: "png", width: 1, height: 1 }),
    log: { warn() {} },
  });
  noPreset.select(image());
  await noPreset.start();
  expect(noPreset.view()).toMatchObject({
    failure: "preset",
    stage: "preflight",
    comparison: null,
  });

  const basic = createImageSession({
    presets: () => [deepLPreset()],
    layoutSelection: () => ({
      ok: false,
      reason: "position-mode",
      message: "Switch to General or Accurate in Settings.",
    }),
    recognizeLayout: async () => twoLines(),
    translate: async () => ({ status: "success", text: "x", modelId: null, templateId: null }),
    compose: async () => ({ ok: true, bytes: RESULT, format: "png", width: 1, height: 1 }),
    log: { warn() {} },
  });
  basic.select(image());
  await basic.start();
  expect(basic.view()).toMatchObject({
    failure: "ocr-mode",
    stage: "preflight",
    detail: "Switch to General or Accurate in Settings.",
  });
});

test("image session: an unfittable composition keeps the original and offers a retry", async () => {
  const { session } = harness({
    compose: async () => ({ ok: false, reason: "unfittable" }),
  });
  session.select(image());
  await session.start();
  expect(session.view()).toMatchObject({
    failure: "compose-unfittable",
    stage: "compose",
    image: { name: "menu.png" },
    comparison: null,
  });
});

test("image session: a history write failure leaves the live comparison usable", async () => {
  const { session } = harness({
    onComplete: async () => {
      throw new Error("disk full");
    },
  });
  session.select(image());
  await session.start();
  expect(session.view()).toMatchObject({ phase: "complete", historyFailed: true });
  expect(session.view().comparison).not.toBeNull();
});

test("image session: a non-DeepL text preset is translated like any other", async () => {
  const { session, calls } = harness({ preset: webPreset() });
  session.select(image());
  session.setSource("ja");
  session.setTarget("en");
  await session.start();
  expect(calls.translated).toEqual(["File", "Edit"]);
  expect(session.view()).toMatchObject({ phase: "complete", presetId: "web" });
  expect(calls.completed[0]).toMatchObject({ presetId: "web", presetName: "Google Web" });
});

test("image session: reports unified whole-run progress across recognition, translation, and composition", async () => {
  const layoutGate = deferred<ImageLayoutOutcome>();
  const firstGate = deferred<TranslateWithPresetResult>();
  const secondGate = deferred<TranslateWithPresetResult>();
  const composeGate = deferred<ComposeOutcome>();

  const { session } = harness({
    layout: () => layoutGate.promise,
    translate: (_text, index) => (index === 0 ? firstGate.promise : secondGate.promise),
    compose: () => composeGate.promise,
  });

  session.select(image());
  session.setSource("en");
  session.setTarget("zh");
  expect(session.view().progress).toBeNull();

  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const running = session.start();
  expect(session.view()).toMatchObject({
    phase: "recognizing",
    progress: { percent: null, completed: 0, total: 0 },
  });

  layoutGate.resolve(twoLines());
  await flush();
  expect(session.view()).toMatchObject({
    phase: "translating",
    progress: { percent: 15, completed: 0, total: 2 },
  });

  firstGate.resolve({ status: "success", text: "文件", modelId: null, templateId: null });
  await flush();
  expect(session.view()).toMatchObject({
    phase: "translating",
    progress: { percent: 54, completed: 1, total: 2 },
  });

  secondGate.resolve({ status: "success", text: "编辑", modelId: null, templateId: null });
  await flush();
  expect(session.view()).toMatchObject({
    phase: "composing",
    progress: { percent: 95, completed: 2, total: 2 },
  });

  composeGate.resolve({ ok: true, bytes: RESULT, format: "png", width: 120, height: 60 });
  await running;
  expect(session.view()).toMatchObject({
    phase: "complete",
    progress: null,
  });
});

function rejectingDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test("image session: a rejected OCR call reports recognition failure and allows a fresh start", async () => {
  let attempts = 0;
  const { session, calls } = harness({
    layout: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("ocr crashed");
      return twoLines();
    },
  });
  session.select(image());
  await session.start();
  expect(session.view()).toMatchObject({
    phase: "failed",
    failure: "ocr-failed",
    stage: "recognize",
    comparison: null,
  });

  await session.start();
  expect(session.view().phase).toBe("complete");
  expect(calls.composed).toHaveLength(1);
});

test("image session: rejected detector, translation and composition calls map to their stage failures", async () => {
  const detection = harness({
    detect: async () => {
      throw new Error("detector crashed");
    },
  });
  detection.session.select(image());
  await detection.session.start();
  expect(detection.session.view()).toMatchObject({
    phase: "failed",
    failure: "language",
    stage: "translate",
    comparison: null,
  });
  expect(detection.calls.translated).toEqual([]);

  const translation = harness({
    translate: async () => {
      throw new Error("translator crashed");
    },
  });
  translation.session.select(image());
  await translation.session.start();
  expect(translation.session.view()).toMatchObject({
    phase: "failed",
    failure: "translate-failed",
    stage: "translate",
    comparison: null,
  });
  expect(translation.calls.composed).toEqual([]);

  let failCompose = true;
  const composition = harness({
    compose: async () => {
      if (failCompose) throw new Error("composer crashed");
      return { ok: true, bytes: RESULT, format: "png", width: 120, height: 60 };
    },
  });
  composition.session.select(image());
  await composition.session.start();
  expect(composition.session.view()).toMatchObject({
    phase: "failed",
    failure: "compose-failed",
    stage: "compose",
    comparison: null,
  });

  failCompose = false;
  await composition.session.start();
  expect(composition.session.view().phase).toBe("complete");
});

test("image session: a stale translation rejection cannot fail the replacement run", async () => {
  const firstGate = rejectingDeferred<TranslateWithPresetResult>();
  const secondGate = rejectingDeferred<TranslateWithPresetResult>();
  let translateCalls = 0;
  let markFirstBegan!: () => void;
  const firstBegan = new Promise<void>((resolve) => {
    markFirstBegan = resolve;
  });
  let markSecondBegan!: () => void;
  const secondBegan = new Promise<void>((resolve) => {
    markSecondBegan = resolve;
  });
  const h = harness({
    translate: async (text) => {
      translateCalls += 1;
      if (translateCalls === 1) {
        markFirstBegan();
        return firstGate.promise;
      }
      if (translateCalls === 2) {
        markSecondBegan();
        return secondGate.promise;
      }
      return { status: "success", text: `T:${text}`, modelId: null, templateId: null };
    },
  });

  h.session.select(image("first.png"));
  const runA = h.session.start();
  await firstBegan;
  expect(h.session.view().phase).toBe("translating");

  h.session.select(image("second.png"));
  const runB = h.session.start();
  await secondBegan;

  firstGate.reject(new Error("late translation failure"));
  await runA;
  expect(h.session.view()).toMatchObject({ phase: "translating", failure: null });

  // A's finally block must not clear B's running flag: the duplicate start is ignored.
  await h.session.start();
  expect(h.calls.translated).toHaveLength(2);

  secondGate.resolve({ status: "success", text: "T:File", modelId: null, templateId: null });
  await runB;
  expect(h.session.view()).toMatchObject({
    phase: "complete",
    targetText: "T:File\nT:Edit",
  });
  expect(h.calls.composed).toEqual([["T:File", "T:Edit"]]);
  expect(h.calls.completed).toHaveLength(1);
  expect(h.calls.completed[0]?.fileName).toBe("second.png");
});

test("image session: a stale OCR rejection is ignored after the replacement completes", async () => {
  const firstGate = rejectingDeferred<ImageLayoutOutcome>();
  let recognizeCalls = 0;
  let markFirstBegan!: () => void;
  const firstBegan = new Promise<void>((resolve) => {
    markFirstBegan = resolve;
  });
  const h = harness({
    layout: async () => {
      recognizeCalls += 1;
      if (recognizeCalls === 1) {
        markFirstBegan();
        return firstGate.promise;
      }
      return twoLines();
    },
  });

  h.session.select(image("first.png"));
  const runA = h.session.start();
  await firstBegan;
  h.session.select(image("second.png"));
  await h.session.start();
  expect(h.session.view().phase).toBe("complete");

  firstGate.reject(new Error("late OCR failure"));
  await runA;
  expect(h.session.view()).toMatchObject({
    phase: "complete",
    image: { name: "second.png" },
  });
  expect(h.calls.completed).toHaveLength(1);
});
