import type { AUTO_LANGUAGE, LanguageId } from "../../framework/languages";

/** One explicit document translation. The account arrives separately, for this call only. */
export interface DocumentTranslationInput {
  filename: string;
  bytes: Uint8Array;
  sourceLanguage: LanguageId | typeof AUTO_LANGUAGE;
  targetLanguage: LanguageId;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DocumentTranslationCall {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type DocumentTranslationPhase =
  | { status: "queued" | "translating"; retryAfterMs: number | null }
  | { status: "done"; billedCharacters: number | null }
  | { status: "error" };

/**
 * An accepted document job. Status and download reuse the hidden receipt;
 * callers never see the document id or key.
 */
export interface DocumentTranslationJob {
  status(options?: DocumentTranslationCall): Promise<DocumentTranslationPhase>;
  download(options?: DocumentTranslationCall): Promise<Uint8Array>;
}
