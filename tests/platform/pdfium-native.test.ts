import { expect, test } from "nsh/test";
import type { FetchLike } from "../../src/services/http";
import {
  canUsePdfium,
  createPdfiumRuntime,
  type PdfiumRuntimeNativePort,
} from "../../src/platform/pdfium-native";

const ASSET = {
  id: 0,
  bytes: 8,
  sha256: "a".repeat(64),
  url: "https://example.test/pdfium.tgz",
};

async function flushUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let index = 0; index < 100 && !predicate(); index += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  if (!predicate()) throw new Error(`Timed out waiting for: ${label}`);
}

function fakePort(options: { supported?: boolean; publishSucceeds?: boolean } = {}) {
  let installed = false;
  const staged = new Map<number, number>();
  const log: string[] = [];
  const port: PdfiumRuntimeNativePort = {
    runtimeSupported: () => options.supported ?? true,
    modelAssets: () => [ASSET],
    modelReady: () => {
      log.push("ready");
      return installed;
    },
    loadStatus: () => (installed ? "ready" : "missing"),
    appendModelChunk: (id, offset, chunk) => {
      log.push(`append:${id}:${offset}:${chunk.byteLength}`);
      const expected = staged.get(id) ?? 0;
      if (offset !== expected) throw new Error("offset mismatch");
      staged.set(id, offset + chunk.byteLength);
    },
    finishModelAsset: (id) => {
      log.push(`finish:${id}`);
      if (staged.get(id) !== ASSET.bytes) throw new Error("archive mismatch");
    },
    publishModelDownload: () => {
      log.push("publish");
      if (options.publishSucceeds === false) throw new Error("publish rejected");
      installed = true;
      staged.clear();
    },
    cleanModelDownload: () => {
      log.push("clean");
      staged.clear();
    },
  };
  return { port, log, isInstalled: () => installed };
}

test("pdfium runtime: checks installed state offline without a transfer", async () => {
  expect(canUsePdfium("windows")).toBe(true);
  expect(canUsePdfium("macos")).toBe(true);
  expect(canUsePdfium("linux")).toBe(false);

  const { port } = fakePort();
  let requests = 0;
  const fetchImpl: FetchLike = async () => {
    requests += 1;
    throw new Error("checkInstalled must not download");
  };
  const runtime = createPdfiumRuntime({
    native: port,
    fetchImpl,
    currentOs: () => "windows",
  });
  expect(await runtime.checkInstalled()).toBe(false);
  expect(requests).toBe(0);
  expect(runtime.status()).toBe("missing");
  expect(runtime.progress()).toBe(0);
  expect(runtime.downloadedBytes()).toBe(0);
  expect(runtime.totalBytes()).toBe(ASSET.bytes);

  const unsupportedPort = fakePort({ supported: false });
  const unsupported = createPdfiumRuntime({
    native: unsupportedPort.port,
    fetchImpl,
    currentOs: () => "windows",
  });
  expect(await unsupported.checkInstalled()).toBe(false);
  expect(requests).toBe(0);
  expect(unsupported.status()).toBe("missing");

  const linux = createPdfiumRuntime({
    native: fakePort().port,
    fetchImpl,
    currentOs: () => "linux",
  });
  expect(await linux.checkInstalled()).toBe(false);
  expect(requests).toBe(0);
});

test("pdfium runtime: cancelling a transfer cleans staging and never reports partial bytes ready", async () => {
  const fake = fakePort();
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  const fetchImpl: FetchLike = async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(new Uint8Array(4));
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-length": String(ASSET.bytes) },
    });
  };
  const runtime = createPdfiumRuntime({
    native: fake.port,
    fetchImpl,
    currentOs: () => "windows",
  });
  const pending = runtime.download();
  await flushUntil(() => runtime.downloadedBytes() === 4 && streamController !== null, "progress");
  expect(runtime.status()).toBe("downloading");
  runtime.cancel();
  expect(await pending).toBe("cancelled");
  expect(runtime.status()).toBe("missing");
  expect(runtime.ready()).toBe(false);
  expect(runtime.downloadedBytes()).toBe(0);
  expect(runtime.progress()).toBe(0);
  expect(fake.log).toContain("clean");
  expect(fake.log).not.toContain("publish");
  expect(fake.isInstalled()).toBe(false);
  expect(await runtime.checkInstalled()).toBe(false);
});

test("pdfium runtime: retries after an error and reports ready only after verified publication", async () => {
  const fake = fakePort();
  let attempts = 0;
  const fetchImpl: FetchLike = async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response(new Uint8Array(0), { status: 500 });
    }
    return new Response(new Uint8Array(ASSET.bytes), {
      status: 200,
      headers: { "content-length": String(ASSET.bytes) },
    });
  };
  const runtime = createPdfiumRuntime({
    native: fake.port,
    fetchImpl,
    currentOs: () => "windows",
    errorMessage: "PDFium download failed.",
  });
  expect(await runtime.download()).toBe("error");
  expect(runtime.status()).toBe("error");
  expect(runtime.errorMessage()).toBe("PDFium download failed.");
  expect(attempts).toBe(1);
  expect(fake.log).toContain("clean");
  expect(fake.isInstalled()).toBe(false);

  expect(await runtime.download()).toBe("ready");
  expect(attempts).toBe(2);
  expect(runtime.status()).toBe("ready");
  expect(runtime.ready()).toBe(true);
  expect(runtime.progress()).toBe(100);
  expect(runtime.downloadedBytes()).toBe(ASSET.bytes);
  expect(runtime.errorMessage()).toBeNull();
  expect(fake.log).toContain("publish");
  expect(fake.isInstalled()).toBe(true);
  expect(await runtime.checkInstalled()).toBe(true);
  expect(attempts).toBe(2);

  // Publication that does not pass the local readiness check is not reported ready.
  const failing = fakePort({ publishSucceeds: true });
  let failingAttempts = 0;
  const neverReadyPort: PdfiumRuntimeNativePort = {
    ...failing.port,
    modelReady: () => false,
  };
  const failingRuntime = createPdfiumRuntime({
    native: neverReadyPort,
    fetchImpl: async () => {
      failingAttempts += 1;
      return new Response(new Uint8Array(ASSET.bytes), {
        status: 200,
        headers: { "content-length": String(ASSET.bytes) },
      });
    },
    currentOs: () => "windows",
  });
  expect(await failingRuntime.download()).toBe("error");
  expect(failingAttempts).toBe(1);
  expect(failingRuntime.status()).toBe("error");
  expect(failingRuntime.ready()).toBe(false);
});
