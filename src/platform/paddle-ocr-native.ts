import { PaddleOcrNative, type PaddleOcrModelAsset, type PaddleOcrResult } from "langnext-native";
import { platform } from "nsh";
import type { FetchLike } from "../services/http";
import { createModelDownload } from "../services/model-download";

export const PADDLE_OCR_MODEL_REVISION = "pp-ocrv6-small-v1";
export const PADDLE_OCR_TOTAL_BYTES = 31_114_837;

export interface PaddleOcrNativePort {
  modelAssets: () => PaddleOcrModelAsset[] | Promise<PaddleOcrModelAsset[]>;
  modelReady: () => Promise<boolean>;
  appendModelChunk: (id: number, offset: number, chunk: Uint8Array) => Promise<void>;
  finishModelAsset: (id: number) => Promise<void>;
  publishModelDownload: () => Promise<void>;
  cleanModelDownload: () => Promise<void>;
  recognize: (png: Uint8Array) => Promise<PaddleOcrResult>;
}

/** The process's architecture, or "" where the runtime does not report one. */
function hostArch(): string {
  try {
    return (globalThis as { process?: { arch?: string } }).process?.arch ?? "";
  } catch {
    return "";
  }
}

/**
 * Local PaddleOCR needs an ONNX Runtime build: every Windows target has one, and
 * macOS only Apple Silicon does.
 */
export function canUsePaddleOcr(os: string, arch: string = hostArch()): boolean {
  if (os === "windows") return true;
  return os === "macos" && arch === "arm64";
}

/** Creates an explicit, cancellable downloader controller for PaddleOCR's PP-OCRv6 Small assets. */
export function createPaddleOcrModel(
  options: {
    native?: PaddleOcrNativePort;
    fetchImpl?: FetchLike;
    currentOs?: () => string;
    platformArch?: string;
    timeoutMs?: number;
    errorMessage?: string;
  } = {},
) {
  return createModelDownload({
    scope: "ocr/paddle",
    native: options.native ?? PaddleOcrNative,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    currentOs: options.currentOs ?? (() => platform.os),
    canRun: (os) => canUsePaddleOcr(os, options.platformArch),
    initialTotalBytes: PADDLE_OCR_TOTAL_BYTES,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.errorMessage ? { errorMessage: options.errorMessage } : {}),
  });
}

export const defaultPaddleOcrNative: PaddleOcrNativePort = PaddleOcrNative;
