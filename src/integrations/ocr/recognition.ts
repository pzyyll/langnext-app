import type { CredentialRecord } from "../../framework/integrations";

/** One recognition budget; screen text is short, so a longer wait is a failure. */
export const OCR_TIMEOUT_MS = 30_000;

/** Largest working PNG one recognition call accepts; a larger image is refused, never shrunk. */
export const OCR_MAX_IMAGE_BYTES = 3 * 1024 * 1024;

/** One screenshot handed to a channel, with the bounds its call runs under. */
export interface OcrRecognizeInput {
  /** The PNG bytes; the feature validated the signature and size once before the chain. */
  png: Uint8Array;
  signal?: AbortSignal;
  timeoutMs?: number;
  /**
   * Ask for positioned lines instead of text alone. Only a channel that returns
   * `recognized_layout` answers it; screenshot OCR never sets it.
   */
  layout?: boolean;
  /** Keep this call's image and text out of the log; the Images workflow sets it. */
  privatePayloads?: boolean;
}

/** One recognized line and the rectangle it occupies in the submitted PNG. */
export interface OcrLayoutLine {
  /** The response index, kept as the region id that carries its translation. */
  id: string;
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** What one channel reports before the feature chooses the user-facing copy. */
export type OcrChannelOutcome =
  | { status: "recognized"; text: string }
  | { status: "recognized_layout"; text: string; lines: readonly OcrLayoutLine[] }
  | { status: "no_text" }
  | { status: "cancelled" }
  /** The channel cannot run right now; `reason` is already user-facing. */
  | { status: "unavailable"; reason: string }
  /** A vendor failure code the channel's `failureKey` maps to copy. */
  | { status: "failed"; failure: string };

export function credentialValue(credential: CredentialRecord | null, key: string): string {
  const value = credential?.[key];
  return typeof value === "string" ? value.trim() : "";
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
