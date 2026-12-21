import { createHttpFetch, type FetchLike } from "../../../services/http";
import type { TtsFailure, TtsSynthesis } from "../types";
import { discardBody, readBoundedBody, trackAbort } from "./read-response-body";

/** Official Seed TTS 3.0 host. There is no base-URL override. */
export const DOUBAO_TTS_ORIGIN = "https://voice.cn-beijing.volces.com";

export const DOUBAO_TTS_MODEL = "doubao-seed-tts-3.0";

/** Voice used when a new channel has no saved id. It is the documented 3.0 example. */
export const DOUBAO_TTS_DEFAULT_VOICE_ID = "multi_female_tuanzi_v3_uranus_bigtts";

/** The HTTP text field accepts at most this many Unicode scalar values. */
export const DOUBAO_TTS_MAX_CHARACTERS = 10_000;

/** 30 minutes of 64 kbps MP3 is about 14 MB. */
export const DOUBAO_TTS_RESPONSE_BYTE_LIMIT = 20 * 1024 * 1024;

export const DOUBAO_TTS_TIMEOUT_MS = 60_000;

const FINAL_REASON = "TTS_STREAM_FINAL_REASON_CLOSED";

const VOICE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const AUDIO_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface DoubaoTtsSynthesizeInput {
  apiKey: string;
  text: string;
  voiceId: string;
}

export interface DoubaoTtsSynthesizeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DoubaoTtsClient {
  synthesize(
    input: DoubaoTtsSynthesizeInput,
    options?: DoubaoTtsSynthesizeOptions,
  ): Promise<TtsSynthesis>;
}

function failed(failure: TtsFailure): TtsSynthesis {
  return { status: "failed", failure };
}

/** One path segment. Slashes, spaces, and queries stay out of the URL. */
export function parseDoubaoVoiceId(value: string): string | null {
  const voiceId = value.trim();
  return VOICE_ID.test(voiceId) ? voiceId : null;
}

function textCharacters(text: string): number {
  let count = 0;
  for (const _char of text) count += 1;
  return count;
}

function failureForStatus(status: number): TtsFailure {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limited";
  if (status === 504) return "timeout";
  return "rejected";
}

function decodeAudio(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length === 0 || !AUDIO_BASE64.test(value)) return null;
  const bytes = Uint8Array.from(Buffer.from(value, "base64"));
  return bytes.byteLength === 0 ? null : bytes;
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function assemble(bytes: Uint8Array): TtsSynthesis {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return failed("malformed");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  let closed = false;
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return failed("malformed");
    }
    if (typeof event !== "object" || event === null || Array.isArray(event)) {
      return failed("malformed");
    }
    const record = event as { event?: unknown; audio?: unknown; reason?: unknown };
    if (record.event === "error") return failed("rejected");
    if (closed) return failed("malformed");
    if (record.event === "audio") {
      const audio = decodeAudio(record.audio);
      if (audio === null) return failed("malformed");
      total += audio.byteLength;
      chunks.push(audio);
    } else if (record.event === "final") {
      if (record.reason !== FINAL_REASON) return failed("malformed");
      closed = true;
    } else if (record.event !== "ready" && record.event !== "alignment") {
      return failed("malformed");
    }
  }
  if (!closed || total === 0) return failed("malformed");
  return { status: "synthesized", audio: concatBytes(chunks, total) };
}

function speechUrl(voiceId: string): string {
  return `${DOUBAO_TTS_ORIGIN}/api/v3/text-to-speech/${encodeURIComponent(voiceId)}/streaming`;
}

/** `fetchImpl` is the only I/O boundary. */
export function createDoubaoTtsClient(options: { fetchImpl?: FetchLike } = {}): DoubaoTtsClient {
  const fetchImpl = createHttpFetch({
    fetchImpl: options.fetchImpl,
    scope: "tts/doubao",
    logLabel: "/api/v3/text-to-speech/{voice_id}/streaming",
  });

  return {
    synthesize: async (input, callOptions) => {
      if (callOptions?.signal?.aborted) return { status: "cancelled" };
      if (input.text.trim().length === 0) return failed("text_blank");
      const voiceId = parseDoubaoVoiceId(input.voiceId);
      if (voiceId === null) return failed("invalid_voice");
      if (textCharacters(input.text) > DOUBAO_TTS_MAX_CHARACTERS) return failed("text_too_long");

      const controller = new AbortController();
      const external = callOptions?.signal;
      let timedOut = false;
      const onExternalAbort = () => controller.abort();
      external?.addEventListener("abort", onExternalAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, callOptions?.timeoutMs ?? DOUBAO_TTS_TIMEOUT_MS);
      const abort = trackAbort(controller.signal);
      const stopped = (): TtsSynthesis => (timedOut ? failed("timeout") : { status: "cancelled" });

      try {
        let response;
        try {
          const pending = fetchImpl(speechUrl(voiceId), {
            method: "POST",
            headers: {
              "X-Api-Key": input.apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              text: input.text,
              model_id: DOUBAO_TTS_MODEL,
              language_code: "auto",
              output_format: { format: "mp3", sample_rate: 24000, bit_rate: 64000 },
            }),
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

        const body = await readBoundedBody(
          response,
          DOUBAO_TTS_RESPONSE_BYTE_LIMIT,
          abort.promise,
          controller.signal,
        );
        if (body === "aborted") return stopped();
        if (body === "too_large" || body === "empty") return failed("malformed");
        return assemble(body);
      } finally {
        clearTimeout(timer);
        external?.removeEventListener("abort", onExternalAbort);
        abort.stop();
      }
    },
  };
}
