import { platform, signal } from "nsh";
import { createHttpFetch, type FetchLike } from "./http";
import { createLogger } from "./log";

const CHUNK_BYTES = 1024 * 1024;
const BYTES_PER_MEGABYTE = 1_000_000;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

/** Formats a model transfer byte count in decimal megabytes with one decimal place. */
export function formatModelMegabytes(bytes: number): string {
  return (Math.max(0, bytes) / BYTES_PER_MEGABYTE).toFixed(1);
}

export type ModelDownloadStatus = "checking" | "missing" | "downloading" | "ready" | "error";
export type ModelDownloadOutcome = "ready" | "cancelled" | "error";

export interface ModelAssetDescriptor {
  id: number;
  bytes: number;
  sha256?: string;
  url: string;
}

export interface ModelDownloadNative {
  modelAssets: () => ModelAssetDescriptor[] | Promise<ModelAssetDescriptor[]>;
  modelReady: () => Promise<boolean>;
  appendModelChunk: (id: number, offset: number, chunk: Uint8Array) => Promise<void>;
  finishModelAsset: (id: number) => Promise<void>;
  publishModelDownload?: () => Promise<void>;
  cleanModelDownload: () => Promise<void>;
}

export interface CreateModelDownloadOptions {
  scope: string;
  native: ModelDownloadNative;
  fetchImpl?: FetchLike;
  currentOs?: () => string;
  canRun?: (os: string) => boolean;
  timeoutMs?: number;
  initialTotalBytes?: number;
  errorMessage?: string;
}

function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    return Promise.reject(new Error("Model download stopped."));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("Model download stopped."));
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (chunk) => {
        signal.removeEventListener("abort", onAbort);
        resolve(chunk);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Creates an explicit, cancellable model downloader shared by local native features. */
export function createModelDownload(options: CreateModelDownloadOptions) {
  const native = options.native;
  const log = createLogger(options.scope);
  const request = createHttpFetch({
    scope: options.scope,
    logBodies: false,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const currentOs = options.currentOs ?? (() => platform.os);
  // Each caller owns the platform gate; a downloader without one runs anywhere.
  const canRun = options.canRun ?? (() => true);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const status = signal<ModelDownloadStatus>("checking");
  const progress = signal(0);
  const downloadedBytes = signal(0);
  const totalBytes = signal(options.initialTotalBytes ?? 0);
  const errorMessage = signal<string | null>(null);

  interface Transfer {
    cancelled: boolean;
    cancel: () => void;
    promise: Promise<ModelDownloadOutcome>;
  }

  let activeTransfer: Transfer | null = null;
  let settlingTransfer: Promise<void> = Promise.resolve();
  let pendingCheck: Promise<boolean> | null = null;

  async function probeInstalled(): Promise<{ ok: boolean; ready: boolean }> {
    try {
      const assets = await Promise.resolve(native.modelAssets());
      totalBytes.set(assets.reduce((sum, asset) => sum + asset.bytes, 0));
      if (!canRun(currentOs()) || assets.length === 0) {
        return { ok: true, ready: false };
      }
      return { ok: true, ready: await native.modelReady() };
    } catch {
      return { ok: false, ready: false };
    }
  }

  async function checkInstalled(): Promise<boolean> {
    if (!canRun(currentOs())) {
      if (!activeTransfer) {
        status.set("missing");
        downloadedBytes.set(0);
        progress.set(0);
      }
      return false;
    }
    if (activeTransfer && !activeTransfer.cancelled) {
      return false;
    }
    await settlingTransfer;
    if (activeTransfer && !activeTransfer.cancelled) {
      return false;
    }
    if (pendingCheck) return pendingCheck;

    const run = (async () => {
      const result = await probeInstalled();
      if (!activeTransfer) {
        if (!result.ok) {
          status.set("error");
          downloadedBytes.set(0);
          progress.set(0);
          errorMessage.set(options.errorMessage ?? null);
        } else if (result.ready) {
          const total = totalBytes();
          status.set("ready");
          downloadedBytes.set(total);
          progress.set(100);
          errorMessage.set(null);
        } else {
          status.set("missing");
          downloadedBytes.set(0);
          progress.set(0);
        }
      }
      return result.ok && result.ready;
    })();
    pendingCheck = run;
    try {
      return await run;
    } finally {
      if (pendingCheck === run) pendingCheck = null;
    }
  }

  function download(): Promise<ModelDownloadOutcome> {
    if (activeTransfer && !activeTransfer.cancelled) {
      return activeTransfer.promise;
    }

    const abort = new AbortController();
    const transfer: Transfer = {
      cancelled: false,
      cancel: () => {
        transfer.cancelled = true;
        abort.abort();
      },
      promise: undefined!,
    };
    activeTransfer = transfer;
    const prevSettle = settlingTransfer;

    transfer.promise = (async (): Promise<ModelDownloadOutcome> => {
      await prevSettle;
      let files: ModelAssetDescriptor[];
      try {
        files = await Promise.resolve(native.modelAssets());
      } catch (error) {
        status.set("error");
        errorMessage.set(options.errorMessage ?? null);
        log.warn("Could not read model manifest.", error);
        return "error";
      }
      const total = files.reduce((sum, asset) => sum + asset.bytes, 0);
      totalBytes.set(total);

      if (transfer.cancelled) {
        const check = await probeInstalled();
        if (activeTransfer === transfer) {
          status.set(check.ok && check.ready ? "ready" : "missing");
          downloadedBytes.set(check.ok && check.ready ? total : 0);
          progress.set(check.ok && check.ready ? 100 : 0);
        }
        return "cancelled";
      }

      const initial = await probeInstalled();
      if (!canRun(currentOs()) || files.length === 0) {
        if (!initial.ok) {
          status.set("error");
          errorMessage.set(options.errorMessage ?? null);
        } else {
          status.set("missing");
          errorMessage.set(null);
        }
        return "error";
      }
      if (initial.ok && initial.ready) {
        status.set("ready");
        downloadedBytes.set(total);
        progress.set(100);
        errorMessage.set(null);
        return "ready";
      }
      if (transfer.cancelled) {
        status.set("missing");
        downloadedBytes.set(0);
        progress.set(0);
        return "cancelled";
      }

      errorMessage.set(null);
      status.set("downloading");
      downloadedBytes.set(0);
      progress.set(0);
      const timeout = setTimeout(() => abort.abort(), timeoutMs);

      try {
        let installed = 0;
        for (const asset of files) {
          if (transfer.cancelled || abort.signal.aborted) {
            throw new Error("Model download stopped.");
          }
          const response = await request(asset.url, {
            method: "GET",
            headers: {},
            signal: abort.signal,
          });
          if (!response.ok || !response.body) {
            throw new Error(`HTTP ${response.status} downloading model asset.`);
          }
          const contentLength = response.headers?.get("content-length") ?? null;
          if (contentLength !== null) {
            const parsedLength = Number(contentLength);
            if (!Number.isFinite(parsedLength) || parsedLength !== asset.bytes) {
              throw new Error("Unexpected Content-Length for model asset.");
            }
          }

          const reader = response.body.getReader();
          let offset = 0;
          try {
            while (true) {
              if (transfer.cancelled || abort.signal.aborted) {
                throw new Error("Model download stopped.");
              }
              const next = await readChunkWithAbort(reader, abort.signal);
              if (next.done) break;
              if (next.value.byteLength === 0) continue;
              if (offset + next.value.byteLength > asset.bytes) {
                throw new Error("Downloaded bytes exceeded expected size.");
              }
              for (let start = 0; start < next.value.byteLength; start += CHUNK_BYTES) {
                const part = next.value.slice(start, start + CHUNK_BYTES);
                await native.appendModelChunk(asset.id, offset, part);
                offset += part.byteLength;
                downloadedBytes.set(installed + offset);
                progress.set(total > 0 ? Math.floor(((installed + offset) * 100) / total) : 0);
              }
            }
          } finally {
            reader.cancel().catch(() => {});
          }

          if (offset !== asset.bytes) {
            throw new Error("Model asset stream ended early.");
          }
          await native.finishModelAsset(asset.id);
          installed += offset;
        }

        if (transfer.cancelled || abort.signal.aborted) {
          throw new Error("Model download stopped.");
        }
        if (native.publishModelDownload) {
          await native.publishModelDownload();
        }
        const verified = await probeInstalled();
        if (!verified.ok || !verified.ready) {
          throw new Error("Installed model failed verification.");
        }

        status.set("ready");
        downloadedBytes.set(total);
        progress.set(100);
        errorMessage.set(null);
        return "ready";
      } catch (error) {
        await native.cleanModelDownload().catch(() => {});
        downloadedBytes.set(0);
        progress.set(0);
        if (transfer.cancelled) {
          const check = await probeInstalled();
          const alreadyReady = check.ok && check.ready;
          status.set(alreadyReady ? "ready" : "missing");
          downloadedBytes.set(alreadyReady ? total : 0);
          progress.set(alreadyReady ? 100 : 0);
          errorMessage.set(null);
          return "cancelled";
        }
        status.set("error");
        errorMessage.set(options.errorMessage ?? null);
        log.warn("Could not install model.", error);
        return "error";
      } finally {
        clearTimeout(timeout);
        if (activeTransfer === transfer) {
          activeTransfer = null;
        }
      }
    })();

    settlingTransfer = transfer.promise.then(
      () => undefined,
      () => undefined,
    );
    return transfer.promise;
  }

  return {
    status: () => status(),
    ready: () => status() === "ready",
    progress: () => progress(),
    downloadedBytes: () => downloadedBytes(),
    totalBytes: () => totalBytes(),
    errorMessage: () => errorMessage(),
    checkInstalled,
    download,
    cancel: () => {
      activeTransfer?.cancel();
    },
  };
}
