import { createHttpFetch, type FetchLike } from "../../../services/http";
import type { LanguageId } from "../../../framework/languages";
import type { TtsFailure, TtsSynthesis } from "../types";
import { discardBody, readBoundedBody, trackAbort } from "./read-response-body";

/** Official speech endpoint. There is no base-URL override. */
export const DEEPSEEK_TTS_URL = "https://api.deepseek.com/v1/tools/tts";

/** DeepSeek bills at most this many characters on one request. */
export const DEEPSEEK_TTS_MAX_BILLING_CHARACTERS = 10_000;

/** 30 minutes of 24 kHz 16-bit mono WAV is about 86 MB. */
export const DEEPSEEK_TTS_RESPONSE_BYTE_LIMIT = 96 * 1024 * 1024;

/** Deadline for the request and the body read. */
export const DEEPSEEK_TTS_TIMEOUT_MS = 60_000;

const DEEPSEEK_VOICES = ["stella", "tide"] as const;

const DEEPSEEK_LANGUAGES = new Set<LanguageId>([
  "ar",
  "en",
  "id",
  "ja",
  "ko",
  "ms",
  "th",
  "vi",
  "zh",
]);

export type DeepSeekTtsVoice = (typeof DEEPSEEK_VOICES)[number];

export interface DeepSeekTtsSynthesizeInput {
  apiKey: string;
  text: string;
  voice: string;
}

export interface DeepSeekTtsSynthesizeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DeepSeekTtsClient {
  synthesize(
    input: DeepSeekTtsSynthesizeInput,
    options?: DeepSeekTtsSynthesizeOptions,
  ): Promise<TtsSynthesis>;
}

function failed(failure: TtsFailure): TtsSynthesis {
  return { status: "failed", failure };
}

function isHan(code: number): boolean {
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x20000 && code <= 0x2a6df) ||
    (code >= 0x2a700 && code <= 0x2b73f) ||
    (code >= 0x2b740 && code <= 0x2b81f) ||
    (code >= 0x2b820 && code <= 0x2ceaf) ||
    (code >= 0x2ceb0 && code <= 0x2ebef) ||
    (code >= 0x30000 && code <= 0x3134f) ||
    (code >= 0x31350 && code <= 0x323af)
  );
}

/** Han characters count as 2. Every other Unicode scalar value counts as 1. */
export function deepSeekBillingCharacters(text: string): number {
  let count = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    count += code !== undefined && isHan(code) ? 2 : 1;
  }
  return count;
}

export function parseDeepSeekTtsVoice(value: string): DeepSeekTtsVoice | null {
  const voice = value.trim().toLowerCase();
  return voice === "stella" || voice === "tide" ? voice : null;
}

/** DeepSeek speaks these app languages. It detects the language from the text. */
export function deepSeekTtsSupports(language: LanguageId): boolean {
  return DEEPSEEK_LANGUAGES.has(language);
}

function failureForStatus(status: number): TtsFailure {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limited";
  if (status === 504) return "timeout";
  return "rejected";
}

/** `fetchImpl` is the only I/O boundary. */
export function createDeepSeekTtsClient(
  options: { fetchImpl?: FetchLike } = {},
): DeepSeekTtsClient {
  const fetchImpl = createHttpFetch({
    fetchImpl: options.fetchImpl,
    scope: "tts/deepseek",
    logLabel: "/v1/tools/tts",
  });

  return {
    synthesize: async (input, callOptions) => {
      if (callOptions?.signal?.aborted) return { status: "cancelled" };
      if (input.text.trim().length === 0) return failed("text_blank");
      const voice = parseDeepSeekTtsVoice(input.voice);
      if (voice === null) return failed("invalid_voice");
      if (deepSeekBillingCharacters(input.text) > DEEPSEEK_TTS_MAX_BILLING_CHARACTERS) {
        return failed("text_too_long");
      }

      const controller = new AbortController();
      const external = callOptions?.signal;
      let timedOut = false;
      const onExternalAbort = () => controller.abort();
      external?.addEventListener("abort", onExternalAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, callOptions?.timeoutMs ?? DEEPSEEK_TTS_TIMEOUT_MS);
      const abort = trackAbort(controller.signal);
      const stopped = (): TtsSynthesis => (timedOut ? failed("timeout") : { status: "cancelled" });

      try {
        let response;
        try {
          const pending = fetchImpl(DEEPSEEK_TTS_URL, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${input.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text: input.text, voice_id: voice, format: "wav" }),
            redirect: "error",
            signal: controller.signal,
          });
          pending.catch(() => {});
          response = await Promise.race([pending, abort.promise]);
        } catch {
          return controller.signal.aborted ? stopped() : failed("network");
        }
        if (controller.signal.aborted) return stopped();
        if (response.status !== 200) {
          discardBody(response.body);
          return failed(failureForStatus(response.status));
        }

        const audio = await readBoundedBody(
          response,
          DEEPSEEK_TTS_RESPONSE_BYTE_LIMIT,
          abort.promise,
          controller.signal,
        );
        if (audio === "aborted") return stopped();
        if (audio === "too_large" || audio === "empty") return failed("malformed");
        return { status: "synthesized", audio, container: "wav" };
      } finally {
        clearTimeout(timer);
        external?.removeEventListener("abort", onExternalAbort);
        abort.stop();
      }
    },
  };
}
