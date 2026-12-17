import { expect, test } from "nsh/test";
import type { LanguageDetectionResult } from "../../../src/features/language-detection/detect";
import type {
  EnabledDetectionChannel,
  LanguageDetectionSnapshot,
} from "../../../src/features/language-detection/preferences";
import {
  createSourceLanguageDetection,
  type SourceDetectionState,
} from "../../../src/features/quick-translate/source-detection";

function channel(id: string, config: unknown = {}): EnabledDetectionChannel {
  return {
    id,
    binding: { enabled: true, configured: true, credentialRef: null, config },
  };
}

const AI_DETECTOR = channel("ai", { modelId: "m1" });

function snapshot(overrides: Partial<LanguageDetectionSnapshot> = {}): LanguageDetectionSnapshot {
  return {
    detectors: [AI_DETECTOR],
    nativeLanguage: "zh",
    preferredTranslationLanguage: "en",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("source detection: one run serves every action on the same input", async () => {
  const calls: string[] = [];
  const detection = createSourceLanguageDetection({
    detect: async (text) => {
      calls.push(text);
      return { ok: true, language: "fr" };
    },
  });

  const first = await detection.detect("Bonjour", snapshot());
  const second = await detection.detect("Bonjour", snapshot());

  expect(first).toEqual({ ok: true, language: "fr" });
  expect(second).toEqual({ ok: true, language: "fr" });
  expect(calls).toEqual(["Bonjour"]);
});

test("source detection: concurrent actions share one request", async () => {
  const gate = deferred<LanguageDetectionResult>();
  let calls = 0;
  const detection = createSourceLanguageDetection({
    detect: () => {
      calls += 1;
      return gate.promise;
    },
  });

  const first = detection.detect("Bonjour", snapshot());
  const second = detection.detect("Bonjour", snapshot());
  gate.resolve({ ok: true, language: "fr" });

  expect(await first).toEqual({ ok: true, language: "fr" });
  expect(await second).toEqual({ ok: true, language: "fr" });
  expect(calls).toBe(1);
});

test("source detection: the input text is compared exactly", async () => {
  const calls: string[] = [];
  const detection = createSourceLanguageDetection({
    detect: async (text) => {
      calls.push(text);
      return { ok: true, language: "fr" };
    },
  });

  await detection.detect("Bonjour", snapshot());
  await detection.detect("Bonjour ", snapshot());

  expect(calls).toEqual(["Bonjour", "Bonjour "]);
});

test("source detection: a failed run is not reused", async () => {
  const results: LanguageDetectionResult[] = [
    { ok: false, code: "unknown_language" },
    { ok: true, language: "fr" },
  ];
  let calls = 0;
  const detection = createSourceLanguageDetection({
    detect: async () => results[calls++]!,
  });

  expect(await detection.detect("???", snapshot())).toEqual({
    ok: false,
    code: "unknown_language",
  });
  expect(await detection.detect("???", snapshot())).toEqual({ ok: true, language: "fr" });
  expect(calls).toBe(2);
});

test("source detection: a changed detector chain detects again", async () => {
  let calls = 0;
  const detection = createSourceLanguageDetection({
    detect: async () => {
      calls += 1;
      return { ok: true, language: "fr" };
    },
  });

  await detection.detect("Bonjour", snapshot());
  await detection.detect("Bonjour", snapshot({ detectors: [channel("google")] }));

  expect(calls).toBe(2);
});

test("source detection: a changed input aborts the run and drops its answer", async () => {
  const gate = deferred<LanguageDetectionResult>();
  const states: SourceDetectionState[] = [];
  let signal: AbortSignal | undefined;
  const detection = createSourceLanguageDetection({
    detect: (_text, _detectors, options) => {
      signal = options?.signal;
      return gate.promise;
    },
    onStateChange: (state) => states.push(state),
  });

  const waiting = detection.detect("Bonjour", snapshot());
  detection.syncText("Bonsoir");
  expect(signal?.aborted).toBe(true);

  gate.resolve({ ok: true, language: "fr" });
  expect(await waiting).toBe(null);
  expect(states[states.length - 1]).toEqual({ status: "idle" });
});

test("source detection: an aborted caller does not cancel the shared run", async () => {
  const gate = deferred<LanguageDetectionResult>();
  let calls = 0;
  const detection = createSourceLanguageDetection({
    detect: () => {
      calls += 1;
      return gate.promise;
    },
  });

  const controller = new AbortController();
  const waiting = detection.detect("Bonjour", snapshot(), controller.signal);
  controller.abort();
  expect(await waiting).toBe(null);

  gate.resolve({ ok: true, language: "fr" });
  expect(await detection.detect("Bonjour", snapshot())).toEqual({
    ok: true,
    language: "fr",
  });
  expect(calls).toBe(1);
});

test("source detection: unconfigured and blank input never call the detector", async () => {
  let calls = 0;
  const detection = createSourceLanguageDetection({
    detect: async () => {
      calls += 1;
      return { ok: true, language: "fr" };
    },
  });

  expect(await detection.detect("Bonjour", snapshot({ detectors: [] }))).toEqual({
    ok: false,
    code: "unconfigured",
  });
  expect(await detection.detect("   ", snapshot())).toEqual({
    ok: false,
    code: "blank_input",
  });
  expect(calls).toBe(0);
});

test("source detection: dispose aborts the run and ignores its late answer", async () => {
  const gate = deferred<LanguageDetectionResult>();
  let signal: AbortSignal | undefined;
  const detection = createSourceLanguageDetection({
    detect: (_text, _detectors, options) => {
      signal = options?.signal;
      return gate.promise;
    },
  });

  const waiting = detection.detect("Bonjour", snapshot());
  detection.dispose();
  expect(signal?.aborted).toBe(true);

  gate.resolve({ ok: true, language: "fr" });
  expect(await waiting).toBe(null);
});

test("source detection: an already aborted caller leaves a fresh input and the current run untouched", async () => {
  const gate = deferred<LanguageDetectionResult>();
  let calls = 0;
  let runSignal: AbortSignal | undefined;
  const detection = createSourceLanguageDetection({
    detect: (_text, _detectors, options) => {
      calls += 1;
      runSignal = options?.signal;
      return gate.promise;
    },
  });

  const waiting = detection.detect("Bonjour", snapshot());
  const controller = new AbortController();
  controller.abort();
  expect(await detection.detect("Bonsoir", snapshot(), controller.signal)).toBe(null);
  expect(calls).toBe(1);
  expect(runSignal?.aborted).toBe(false);

  gate.resolve({ ok: true, language: "fr" });
  expect(await waiting).toEqual({ ok: true, language: "fr" });
  expect(calls).toBe(1);
});

function listenerCounterSignal() {
  let added = 0;
  let removed = 0;
  const listeners = new Set<() => void>();
  const signal = {
    aborted: false,
    addEventListener: (_type: string, listener: () => void) => {
      added += 1;
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      removed += 1;
      listeners.delete(listener);
    },
  } as unknown as AbortSignal;
  return {
    signal,
    counts: () => ({ added, removed, active: listeners.size }),
    fireAbort: () => {
      for (const listener of listeners) listener();
    },
  };
}

test("source detection: a joined waiter removes its abort listener when the shared run settles", async () => {
  const gate = deferred<LanguageDetectionResult>();
  const detection = createSourceLanguageDetection({ detect: () => gate.promise });
  const counter = listenerCounterSignal();

  const waiting = detection.detect("Bonjour", snapshot(), counter.signal);
  gate.resolve({ ok: true, language: "fr" });
  expect(await waiting).toEqual({ ok: true, language: "fr" });
  expect(counter.counts()).toEqual({ added: 1, removed: 1, active: 0 });
});

test("source detection: an aborted waiter removes its listener and leaves the shared run alive", async () => {
  const gate = deferred<LanguageDetectionResult>();
  let calls = 0;
  const detection = createSourceLanguageDetection({
    detect: () => {
      calls += 1;
      return gate.promise;
    },
  });
  const counter = listenerCounterSignal();

  const waiting = detection.detect("Bonjour", snapshot(), counter.signal);
  counter.fireAbort();
  expect(await waiting).toBe(null);
  expect(counter.counts()).toEqual({ added: 1, removed: 1, active: 0 });

  gate.resolve({ ok: true, language: "fr" });
  expect(await detection.detect("Bonjour", snapshot())).toEqual({ ok: true, language: "fr" });
  expect(calls).toBe(1);
});
