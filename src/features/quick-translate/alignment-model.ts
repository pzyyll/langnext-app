// ABOUTME: Downloads the Windows offline semantic alignment model on explicit user request.
// ABOUTME: Streams Hugging Face files in bounded chunks without logging payloads or auto-downloading.
import { SentenceAlignmentNative, type SemanticModelAsset } from "langnext-native";
import { platform } from "nsh";
import { createModelDownload } from "../../services/model-download";
import type { FetchLike } from "../../services/http";

export type AlignmentModelStatus = "checking" | "missing" | "downloading" | "ready" | "error";
export type AlignmentModelDownloadOutcome = "ready" | "cancelled" | "error";

export interface AlignmentModelNative {
  modelAssets: () => SemanticModelAsset[];
  modelReady: () => Promise<boolean>;
  appendModelChunk: (id: number, offset: number, chunk: Uint8Array) => Promise<void>;
  finishModelAsset: (id: number) => Promise<void>;
  cleanModelDownload: () => Promise<void>;
}

export interface CreateAlignmentModelOptions {
  native?: AlignmentModelNative;
  fetchImpl?: FetchLike;
  platformOs?: string | (() => string);
  timeoutMs?: number;
}

/** Creates an isolated downloader state controller for tests and desktop UI. */
export function createAlignmentModel(options: CreateAlignmentModelOptions = {}) {
  const currentOs =
    typeof options.platformOs === "function"
      ? options.platformOs
      : options.platformOs !== undefined
        ? () => options.platformOs as string
        : () => platform.os;

  const downloader = createModelDownload({
    scope: "quick-translate/alignment-model",
    native: options.native ?? SentenceAlignmentNative,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    currentOs,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });

  return {
    status: downloader.status,
    ready: downloader.ready,
    progress: downloader.progress,
    checkInstalled: downloader.checkInstalled,
    download: downloader.download,
    cancel: downloader.cancel,
  };
}

export const alignmentModel = createAlignmentModel();
