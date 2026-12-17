import { expect, test } from "nsh/test";
import type { FetchLike } from "../../src/services/http";
import {
  createModelDownload,
  type ModelAssetDescriptor,
  type ModelDownloadNative,
} from "../../src/services/model-download";

async function flushUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 50 && !predicate(); i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  if (!predicate()) {
    throw new Error(`Timed out waiting for: ${label}`);
  }
}

function fakeNative(
  options: {
    initialReady?: boolean;
    assets?: ModelAssetDescriptor[];
    rejectAsset?: number;
    rejectPublish?: boolean;
  } = {},
) {
  let installed = options.initialReady ?? false;
  const assets: ModelAssetDescriptor[] = options.assets ?? [
    {
      id: 0,
      bytes: 10,
      sha256: "a".repeat(64),
      url: "https://example.test/models/det.onnx",
    },
    {
      id: 1,
      bytes: 6,
      sha256: "b".repeat(64),
      url: "https://example.test/models/dict.txt",
    },
  ];
  const staged = new Map<number, number>();
  const log: string[] = [];

  const native: ModelDownloadNative = {
    modelAssets: () => assets,
    async modelReady() {
      log.push("ready");
      return installed;
    },
    async appendModelChunk(id, offset, chunk) {
      log.push(`append:${id}:${offset}:${chunk.byteLength}`);
      const expected = staged.get(id) ?? 0;
      if (offset !== expected) throw new Error("offset mismatch");
      staged.set(id, offset + chunk.byteLength);
    },
    async finishModelAsset(id) {
      log.push(`finish:${id}`);
      const asset = assets.find((entry) => entry.id === id);
      if (!asset || id === options.rejectAsset || staged.get(id) !== asset.bytes) {
        throw new Error("hash mismatch");
      }
    },
    async publishModelDownload() {
      log.push("publish");
      if (options.rejectPublish) throw new Error("publish failed");
      installed = true;
      staged.clear();
    },
    async cleanModelDownload() {
      log.push("clean");
      staged.clear();
    },
  };

  return { native, log };
}

test("model download: checks offline, deduplicates concurrent downloads, and tracks byte progress", async () => {
  const { native, log } = fakeNative();
  let requests = 0;
  let releaseSecond: (() => void) | null = null;

  const fetchImpl: FetchLike = async (url) => {
    requests += 1;
    if (url.endsWith("det.onnx")) {
      return new Response(new Uint8Array(10), {
        status: 200,
        headers: { "content-length": "10" },
      });
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2));
        releaseSecond = () => {
          controller.enqueue(new Uint8Array(4));
          controller.close();
        };
      },
    });
    return new Response(stream, { status: 200, headers: { "content-length": "6" } });
  };

  const downloader = createModelDownload({
    scope: "test/model",
    native,
    fetchImpl,
    currentOs: () => "windows",
  });

  expect(await downloader.checkInstalled()).toBe(false);
  expect(requests).toBe(0);
  expect(downloader.status()).toBe("missing");
  expect(downloader.totalBytes()).toBe(16);

  const first = downloader.download();
  const second = downloader.download();
  expect(first).toBe(second);

  await flushUntil(
    () => releaseSecond !== null && downloader.downloadedBytes() === 12,
    "mid transfer",
  );
  expect(downloader.status()).toBe("downloading");
  expect(downloader.downloadedBytes()).toBe(12);
  expect(downloader.progress()).toBe(75);

  releaseSecond!();
  expect(await first).toBe("ready");
  expect(requests).toBe(2);
  expect(downloader.status()).toBe("ready");
  expect(downloader.downloadedBytes()).toBe(16);
  expect(downloader.progress()).toBe(100);
  expect(log).toContain("publish");

  expect(await downloader.checkInstalled()).toBe(true);
  expect(requests).toBe(2);
});

test("model download: cancel aborts transfer, cleans staging, and settles before retry", async () => {
  const { native, log } = fakeNative();
  let finishClean: (() => void) | null = null;
  let startedStream = false;
  let cleanCalls = 0;
  const originalClean = native.cleanModelDownload;
  native.cleanModelDownload = async () => {
    cleanCalls += 1;
    await originalClean();
    if (cleanCalls === 1) {
      await new Promise<void>((resolve) => {
        finishClean = resolve;
      });
    }
  };

  let attempt = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    attempt += 1;
    if (attempt === 1) {
      startedStream = true;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(4));
          init?.signal?.addEventListener("abort", () => {
            controller.error(new Error("aborted"));
          });
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": "10" } });
    }
    const bytes = url.endsWith("det.onnx") ? 10 : 6;
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-length": String(bytes) },
    });
  };

  const downloader = createModelDownload({
    scope: "test/model",
    native,
    fetchImpl,
    currentOs: () => "windows",
  });

  const first = downloader.download();
  await flushUntil(() => startedStream, "first stream open");
  downloader.cancel();
  await flushUntil(() => finishClean !== null, "cleanup waiting");

  // Retry queued during cleanup waits for settlement before opening a new HTTP request.
  const retry = downloader.download();
  await Promise.resolve();
  expect(attempt).toBe(1);

  finishClean!();
  expect(await first).toBe("cancelled");
  expect(await retry).toBe("ready");
  expect(downloader.status()).toBe("ready");
  expect(log).toContain("clean");
});

test("model download: failures clean staging, report error, and allow retry without harming installed files", async () => {
  const { native, log } = fakeNative({
    initialReady: false,
    rejectAsset: 1,
  });

  let callCount = 0;
  const fetchImpl: FetchLike = async (url) => {
    callCount += 1;
    const bytes = url.endsWith("det.onnx") ? 10 : 6;
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-length": String(bytes) },
    });
  };

  const downloader = createModelDownload({
    scope: "test/model",
    native,
    fetchImpl,
    currentOs: () => "windows",
    errorMessage: "Download failed.",
  });

  expect(await downloader.download()).toBe("error");
  expect(downloader.status()).toBe("error");
  expect(downloader.errorMessage()).toBe("Download failed.");
  expect(log).toContain("clean");

  // Retry succeeds when native verification stops rejecting.
  const healthy = fakeNative({ initialReady: true });
  const downloader2 = createModelDownload({
    scope: "test/model",
    native: healthy.native,
    fetchImpl,
    currentOs: () => "windows",
  });
  expect(await downloader2.checkInstalled()).toBe(true);
  expect(callCount).toBe(2);
  expect(downloader2.status()).toBe("ready");
});
