import { PdfiumRuntimeNative, type PdfiumModelAsset } from "langnext-native";
import { platform } from "nsh";
import type { FetchLike } from "../services/http";
import { createModelDownload, type ModelDownloadNative } from "../services/model-download";

export const PDFIUM_RUNTIME_REVISION = "chromium-8206";

export interface PdfiumRuntimeNativePort {
  runtimeSupported: () => boolean;
  modelAssets: () => PdfiumModelAsset[] | Promise<PdfiumModelAsset[]>;
  modelReady: () => boolean | Promise<boolean>;
  loadStatus?: () => string;
  appendModelChunk: (id: number, offset: number, chunk: Uint8Array) => void | Promise<void>;
  finishModelAsset: (id: number) => void | Promise<void>;
  publishModelDownload: () => void | Promise<void>;
  cleanModelDownload: () => void | Promise<void>;
}

/** PDFium is pinned for Windows and macOS only; Linux stays unsupported. */
export function canUsePdfium(os: string): boolean {
  return os === "windows" || os === "macos";
}

/** Creates an explicit, cancellable downloader for the pinned PDFium runtime. */
export function createPdfiumRuntime(
  options: {
    native?: PdfiumRuntimeNativePort;
    fetchImpl?: FetchLike;
    currentOs?: () => string;
    timeoutMs?: number;
    errorMessage?: string;
  } = {},
) {
  const port: PdfiumRuntimeNativePort = options.native ?? PdfiumRuntimeNative;
  const native: ModelDownloadNative = {
    modelAssets: async () => {
      if (!port.runtimeSupported()) return [];
      return await port.modelAssets();
    },
    modelReady: async () => await port.modelReady(),
    appendModelChunk: async (id, offset, chunk) => {
      await port.appendModelChunk(id, offset, chunk);
    },
    finishModelAsset: async (id) => {
      await port.finishModelAsset(id);
    },
    publishModelDownload: async () => {
      await port.publishModelDownload();
    },
    cleanModelDownload: async () => {
      await port.cleanModelDownload();
    },
  };
  return createModelDownload({
    scope: "document-translation/pdfium",
    native,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    currentOs: options.currentOs ?? (() => platform.os),
    canRun: canUsePdfium,
    initialTotalBytes: 0,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.errorMessage ? { errorMessage: options.errorMessage } : {}),
  });
}

export const defaultPdfiumRuntimeNative: PdfiumRuntimeNativePort = PdfiumRuntimeNative;
