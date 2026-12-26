import { signal } from "nsh";
import { expect, test } from "nsh/test";
import type {
  AlignmentModelDownloadOutcome,
  AlignmentModelStatus,
} from "../../../src/features/quick-translate/alignment-model";
import {
  createSentenceAlignmentController,
  SENTENCE_ALIGNMENT_STORAGE_KEY,
  type SentenceAlignmentModelPort,
  type SentenceAlignmentStorage,
} from "../../../src/features/settings/quick-translate";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitUntil(predicate: () => boolean, limitMs = 1000) {
  const deadline = Date.now() + limitMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

function createFixture(
  options: {
    initialStatus?: AlignmentModelStatus;
    installed?: boolean;
    initialStored?: string | null;
  } = {},
) {
  const status = signal<AlignmentModelStatus>(options.initialStatus ?? "missing");
  const progress = signal(0);
  let installed = options.installed ?? false;
  let downloadCalls = 0;
  let cancelCalls = 0;
  let checkCalls = 0;
  let checkGate: Deferred<boolean> | null = null;
  let activeDownload: Deferred<AlignmentModelDownloadOutcome> | null = null;
  const store = new Map<string, string>();
  if (options.initialStored != null) {
    store.set(SENTENCE_ALIGNMENT_STORAGE_KEY, options.initialStored);
  }
  const setCalls: Array<{ key: string; value: string }> = [];
  let setGate: Deferred<void> | null = null;
  let setError: Error | null = null;
  let prepareCalls = 0;
  let prepareGate: Deferred<boolean> | null = null;
  let prepareResult = true;
  let prepareError: Error | null = null;
  let releaseCalls = 0;
  let releaseGate: Deferred<void> | null = null;

  const model: SentenceAlignmentModelPort = {
    status: () => status(),
    ready: () => status() === "ready",
    progress: () => progress(),
    checkInstalled: async () => {
      checkCalls += 1;
      const result = checkGate ? await checkGate.promise : installed;
      if (status() !== "downloading") {
        status.set(result ? "ready" : "missing");
      }
      return result;
    },
    download: async () => {
      downloadCalls += 1;
      if (installed) {
        status.set("ready");
        return "ready";
      }
      if (activeDownload) return activeDownload.promise;
      status.set("downloading");
      activeDownload = deferred<AlignmentModelDownloadOutcome>();
      const outcome = await activeDownload.promise;
      activeDownload = null;
      return outcome;
    },
    cancel: () => {
      cancelCalls += 1;
      if (!activeDownload) return;
      const pending = activeDownload;
      activeDownload = null;
      status.set(installed ? "ready" : "missing");
      pending.resolve("cancelled");
    },
  };

  const storage: SentenceAlignmentStorage = {
    getItem: async (key) => store.get(key) ?? null,
    setItem: async (key, value) => {
      setCalls.push({ key, value });
      if (setGate) await setGate.promise;
      if (setError) throw setError;
      store.set(key, value);
    },
  };

  const controller = createSentenceAlignmentController({
    model,
    storage,
    platformOs: "windows",
    prepareSemanticModel: async () => {
      prepareCalls += 1;
      if (prepareGate) return prepareGate.promise;
      if (prepareError) throw prepareError;
      return prepareResult;
    },
    releaseSemanticModel: async () => {
      releaseCalls += 1;
      if (releaseGate) await releaseGate.promise;
    },
  });

  return {
    controller,
    model,
    storage,
    store,
    setCalls,
    setInstalled: (value: boolean) => {
      installed = value;
    },
    resolveDownload: (outcome: AlignmentModelDownloadOutcome) => {
      if (outcome === "ready") {
        installed = true;
        status.set("ready");
      } else if (outcome === "error") {
        status.set("error");
      } else {
        status.set(installed ? "ready" : "missing");
      }
      const pending = activeDownload;
      activeDownload = null;
      pending?.resolve(outcome);
    },
    setSetGate: (gate: Deferred<void> | null) => {
      setGate = gate;
    },
    setCheckGate: (gate: Deferred<boolean> | null) => {
      checkGate = gate;
    },
    setSetError: (error: Error | null) => {
      setError = error;
    },
    setPrepareGate: (gate: Deferred<boolean> | null) => {
      prepareGate = gate;
    },
    setPrepareResult: (value: boolean) => {
      prepareResult = value;
    },
    setPrepareError: (error: Error | null) => {
      prepareError = error;
    },
    setReleaseGate: (gate: Deferred<void> | null) => {
      releaseGate = gate;
    },
    counts: () => ({ downloadCalls, cancelCalls, checkCalls, prepareCalls, releaseCalls }),
  };
}

test("alignment activation: asks before downloading and waits for the storage write", async () => {
  const fixture = createFixture({ installed: false });

  expect(await fixture.controller.selectSentenceAlignment(true)).toBe("needs-download");
  expect(fixture.counts().downloadCalls).toBe(0);
  expect(fixture.store.has(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe(false);
  expect(fixture.setCalls).toHaveLength(0);
  expect(fixture.controller.enabled()).toBe(false);

  const storageGate = deferred<void>();
  fixture.setSetGate(storageGate);

  const confirmPromise = fixture.controller.confirmDownloadAndEnable();
  expect(fixture.counts().downloadCalls).toBe(1);
  expect(fixture.controller.pendingEnable()).toBe(true);
  expect(fixture.controller.enabled()).toBe(false);

  fixture.resolveDownload("ready");
  await waitUntil(() => fixture.setCalls.length === 1);

  expect(fixture.model.status()).toBe("ready");
  expect(fixture.setCalls).toEqual([{ key: SENTENCE_ALIGNMENT_STORAGE_KEY, value: "true" }]);
  expect(fixture.controller.enabled()).toBe(false);

  storageGate.resolve();
  expect(await confirmPromise).toBe("enabled");
  expect(fixture.controller.enabled()).toBe(true);
  expect(fixture.controller.pendingEnable()).toBe(false);
  expect(fixture.store.get(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe("true");
  expect(fixture.counts().prepareCalls).toBe(0);
  expect(fixture.controller.modelReady()).toBe(false);
});

test("alignment activation: manual download and retry never inherit pending enable intent", async () => {
  const fixture = createFixture({ installed: false });

  const manual = fixture.controller.downloadModel();
  expect(fixture.controller.pendingEnable()).toBe(false);
  expect(fixture.controller.enabled()).toBe(false);
  fixture.resolveDownload("ready");
  expect(await manual).toBe("ready");
  expect(fixture.controller.enabled()).toBe(false);
  expect(fixture.counts().prepareCalls).toBe(0);
  expect(fixture.store.has(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe(false);

  const retryFixture = createFixture({ installed: false });
  const failedConfirm = retryFixture.controller.confirmDownloadAndEnable();
  expect(retryFixture.controller.pendingEnable()).toBe(true);
  retryFixture.resolveDownload("error");
  expect(await failedConfirm).toBe("failed");
  expect(retryFixture.controller.pendingEnable()).toBe(false);
  expect(retryFixture.controller.enabled()).toBe(false);

  const retryDownload = retryFixture.controller.downloadModel();
  expect(retryFixture.controller.pendingEnable()).toBe(false);
  retryFixture.resolveDownload("ready");
  expect(await retryDownload).toBe("ready");
  expect(retryFixture.controller.enabled()).toBe(false);
  expect(retryFixture.counts().prepareCalls).toBe(0);
  expect(retryFixture.store.has(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe(false);
});

test("alignment activation: cancel discards the pending transfer and never leaves switch enabled", async () => {
  const fixture = createFixture({ installed: false });
  const pendingTransfer = fixture.controller.confirmDownloadAndEnable();
  expect(fixture.controller.pendingEnable()).toBe(true);
  fixture.controller.cancelDownload();
  expect(await pendingTransfer).toBe("cancelled");
  expect(fixture.controller.pendingEnable()).toBe(false);
  expect(fixture.controller.enabled()).toBe(false);
  expect(fixture.controller.modelReady()).toBe(false);
  expect(fixture.setCalls).toHaveLength(0);
  expect(fixture.counts().cancelCalls).toBe(1);
});

test("alignment activation: a failed save keeps the switch off and turning it off releases the runtime", async () => {
  const saveFail = createFixture({ installed: true, initialStatus: "ready" });
  saveFail.setSetError(new Error("disk full"));
  expect(await saveFail.controller.selectSentenceAlignment(true)).toBe("failed");
  expect(saveFail.controller.enabled()).toBe(false);
  expect(saveFail.controller.saveFailed()).toBe(true);
  expect(saveFail.controller.prepareFailed()).toBe(false);
  expect(saveFail.store.has(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe(false);

  const turnOffFixture = createFixture({
    installed: true,
    initialStatus: "ready",
    initialStored: "false",
  });
  expect(await turnOffFixture.controller.selectSentenceAlignment(true)).toBe("enabled");
  expect(turnOffFixture.controller.enabled()).toBe(true);
  expect(await turnOffFixture.controller.ensureModel()).toBe(true);
  expect(turnOffFixture.controller.modelReady()).toBe(true);
  expect(await turnOffFixture.controller.selectSentenceAlignment(false)).toBe("disabled");
  expect(turnOffFixture.controller.enabled()).toBe(false);
  await waitUntil(() => turnOffFixture.counts().releaseCalls === 1);
  expect(turnOffFixture.controller.modelReady()).toBe(false);
  expect(turnOffFixture.counts().cancelCalls).toBe(0);
  expect(turnOffFixture.model.status()).toBe("ready");
  expect(turnOffFixture.store.get(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe("false");
});

test("alignment startup: missing assets stay off without blocking launch and clear stored preference", async () => {
  const fixture = createFixture({
    initialStatus: "checking",
    installed: false,
    initialStored: "true",
  });
  const checkGate = deferred<boolean>();
  fixture.setCheckGate(checkGate);

  await fixture.controller.loadSentenceAlignment();
  expect(fixture.controller.enabled()).toBe(false);
  expect(fixture.controller.pendingEnable()).toBe(false);
  expect(fixture.counts().downloadCalls).toBe(0);

  await waitUntil(() => fixture.counts().checkCalls === 1);
  expect(fixture.counts().downloadCalls).toBe(0);
  expect(fixture.counts().prepareCalls).toBe(0);
  expect(fixture.controller.enabled()).toBe(false);

  checkGate.resolve(false);
  await waitUntil(() => fixture.setCalls.length === 1);

  expect(fixture.controller.enabled()).toBe(false);
  expect(fixture.controller.pendingEnable()).toBe(false);
  expect(fixture.counts().downloadCalls).toBe(0);
  expect(fixture.counts().prepareCalls).toBe(0);
  expect(fixture.store.get(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe("false");
});

test("alignment startup: a verified model restores enabled without loading the runtime", async () => {
  const valid = createFixture({
    initialStatus: "checking",
    installed: true,
    initialStored: "true",
  });
  await valid.controller.loadSentenceAlignment();
  await waitUntil(() => valid.controller.enabled());
  expect(valid.counts().downloadCalls).toBe(0);
  expect(valid.counts().prepareCalls).toBe(0);
  expect(valid.controller.modelReady()).toBe(false);
  expect(valid.controller.pendingEnable()).toBe(false);
  expect(valid.store.get(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe("true");
  expect(valid.setCalls).toHaveLength(0);

  const saveFail = createFixture({
    initialStatus: "checking",
    installed: false,
    initialStored: "true",
  });
  saveFail.setSetError(new Error("read only"));
  await saveFail.controller.loadSentenceAlignment();
  await waitUntil(() => saveFail.controller.saveFailed());
  expect(saveFail.controller.enabled()).toBe(false);
  expect(saveFail.counts().downloadCalls).toBe(0);
});

test("alignment runtime: the first ensure loads the model once and later calls reuse it", async () => {
  const fixture = createFixture({
    initialStatus: "ready",
    installed: true,
    initialStored: "true",
  });
  await fixture.controller.loadSentenceAlignment();
  await waitUntil(() => fixture.controller.enabled());
  expect(fixture.counts().prepareCalls).toBe(0);
  expect(fixture.controller.modelReady()).toBe(false);

  const gate = deferred<boolean>();
  fixture.setPrepareGate(gate);
  const first = fixture.controller.ensureModel();
  const second = fixture.controller.ensureModel();
  gate.resolve(true);
  expect(await first).toBe(true);
  expect(await second).toBe(true);
  expect(fixture.counts().prepareCalls).toBe(1);
  expect(fixture.controller.modelReady()).toBe(true);

  expect(await fixture.controller.ensureModel()).toBe(true);
  expect(fixture.counts().prepareCalls).toBe(1);

  await fixture.controller.releaseModel();
  expect(fixture.counts().releaseCalls).toBe(1);
  expect(fixture.controller.modelReady()).toBe(false);

  expect(await fixture.controller.ensureModel()).toBe(true);
  expect(fixture.counts().prepareCalls).toBe(2);
  expect(fixture.controller.modelReady()).toBe(true);
});

test("alignment runtime: a failed load keeps the model unloaded and retries on the next ensure", async () => {
  const fixture = createFixture({
    initialStatus: "ready",
    installed: true,
    initialStored: "true",
  });
  await fixture.controller.loadSentenceAlignment();
  await waitUntil(() => fixture.controller.enabled());

  fixture.setPrepareResult(false);
  expect(await fixture.controller.ensureModel()).toBe(false);
  expect(fixture.controller.modelReady()).toBe(false);
  expect(fixture.controller.prepareFailed()).toBe(true);
  expect(fixture.counts().releaseCalls).toBe(0);

  fixture.setPrepareResult(true);
  expect(await fixture.controller.ensureModel()).toBe(true);
  expect(fixture.controller.prepareFailed()).toBe(false);
  expect(fixture.controller.modelReady()).toBe(true);
});

test("alignment runtime: a release during a load drops the model after the load settles", async () => {
  const fixture = createFixture({
    initialStatus: "ready",
    installed: true,
    initialStored: "true",
  });
  await fixture.controller.loadSentenceAlignment();
  await waitUntil(() => fixture.controller.enabled());

  const gate = deferred<boolean>();
  fixture.setPrepareGate(gate);
  const loading = fixture.controller.ensureModel();
  const releasing = fixture.controller.releaseModel();
  expect(fixture.controller.modelReady()).toBe(false);

  gate.resolve(true);
  expect(await loading).toBe(true);
  await releasing;
  expect(fixture.counts().prepareCalls).toBe(1);
  expect(fixture.counts().releaseCalls).toBe(1);
  expect(fixture.controller.modelReady()).toBe(false);
});

test("alignment runtime: disabled alignment never loads the model", async () => {
  const fixture = createFixture({ installed: true, initialStatus: "ready" });
  await fixture.controller.loadSentenceAlignment();
  expect(fixture.controller.enabled()).toBe(false);
  expect(await fixture.controller.ensureModel()).toBe(false);
  expect(fixture.counts().prepareCalls).toBe(0);
  expect(fixture.controller.modelReady()).toBe(false);
});

test("alignment startup: explicit choice discards late startup restore and never restores pending intent", async () => {
  const disableRace = createFixture({
    initialStatus: "checking",
    installed: true,
    initialStored: "true",
  });
  const restoreGate = deferred<boolean>();
  disableRace.setCheckGate(restoreGate);

  await disableRace.controller.loadSentenceAlignment();
  await waitUntil(() => disableRace.counts().checkCalls === 1);
  expect(disableRace.controller.enabled()).toBe(false);

  expect(await disableRace.controller.selectSentenceAlignment(false)).toBe("disabled");
  expect(disableRace.controller.enabled()).toBe(false);
  expect(disableRace.store.get(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe("false");

  restoreGate.resolve(true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(disableRace.controller.enabled()).toBe(false);
  expect(disableRace.counts().prepareCalls).toBe(0);
  expect(disableRace.store.get(SENTENCE_ALIGNMENT_STORAGE_KEY)).toBe("false");

  const downloadRace = createFixture({
    initialStatus: "checking",
    installed: false,
    initialStored: "true",
  });
  const checkGate = deferred<boolean>();
  downloadRace.setCheckGate(checkGate);

  await downloadRace.controller.loadSentenceAlignment();
  await waitUntil(() => downloadRace.counts().checkCalls === 1);
  const manual = downloadRace.controller.downloadModel();
  expect(downloadRace.controller.pendingEnable()).toBe(false);

  checkGate.resolve(true);
  downloadRace.resolveDownload("ready");
  expect(await manual).toBe("ready");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(downloadRace.counts().prepareCalls).toBe(0);
  expect(downloadRace.controller.enabled()).toBe(false);
});

const remote = {
  id: "m1",
  name: "embed",
  endpoint: "https://example.org/embeddings",
  channel: "Work",
};

test("remote alignment restores without ONNX and pauses when consent no longer matches", async () => {
  const fixture = createFixture();
  let choices = [remote];
  const create = () =>
    createSentenceAlignmentController({
      platformOs: "linux",
      model: fixture.model,
      storage: fixture.storage,
      choices: () => choices,
    });
  const controller = create();
  expect(await controller.confirmChoice(remote)).toBe(true);
  expect(controller.enabled()).toBe(false);
  expect(await controller.selectSentenceAlignment(true)).toBe("enabled");
  const restored = create();
  choices = [];
  await restored.loadSentenceAlignment();
  expect(restored.modelReady()).toBe(false);
  choices = [remote];
  expect(restored.choice()).toEqual(remote);
  expect(await restored.ensureModel()).toBe(true);
  expect(restored.modelReady()).toBe(true);
  for (const change of [
    { id: "m2" },
    { name: "other" },
    { endpoint: "https://other.org/embeddings" },
  ]) {
    choices = [{ ...remote, ...change }];
    expect(restored.choice()).toBe(null);
    expect(restored.modelReady()).toBe(false);
    expect(await restored.ensureModel()).toBe(false);
    expect(await restored.confirmChoice(remote)).toBe(false);
  }
  expect(fixture.counts().checkCalls).toBe(0);
});

test("removing installed assets disables local alignment but preserves channel consent", async () => {
  for (const useRemote of [false, true]) {
    const fixture = createFixture({ installed: true, initialStatus: "ready" });
    const events: string[] = [];
    const controller = createSentenceAlignmentController({
      storage: fixture.storage,
      model: fixture.model,
      platformOs: "windows",
      choices: () => [remote],
      prepareSemanticModel: async () => true,
      releaseSemanticModel: async () => {
        events.push("release");
      },
      removeSemanticModel: async () => {
        events.push("remove");
        fixture.setInstalled(false);
      },
    });
    if (useRemote) await controller.confirmChoice(remote);
    await controller.selectSentenceAlignment(true);
    await controller.ensureModel();
    await controller.removeModel();
    expect(events).toEqual(useRemote ? ["remove"] : ["release", "remove"]);
    expect(fixture.model.ready()).toBe(false);
    expect(controller.enabled()).toBe(useRemote);
    expect(controller.modelReady()).toBe(useRemote);
    await controller.loadSentenceAlignment();
    expect(controller.enabled()).toBe(useRemote);
  }
});
