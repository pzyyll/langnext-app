import { expect, test } from "nsh/test";
import type { FetchLike, HttpResponseLike } from "../../../../src/services/http";
import {
  DOUBAO_TTS_MAX_CHARACTERS,
  DOUBAO_TTS_MODEL,
  createDoubaoTtsClient,
  parseDoubaoVoiceId,
  type DoubaoTtsSynthesizeInput,
} from "../../../../src/integrations/tts/vendor/doubao-tts";

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  redirect?: string;
}

const API_KEY = "doubao-tts-key+secret=";
const VOICE = "multi_female_tuanzi_v3_uranus_bigtts";
const FIRST = Uint8Array.from([1, 2, 3]);
const SECOND = Uint8Array.from([4, 5]);

function jsonlResponse(lines: string[], status = 200): HttpResponseLike {
  const bytes = new TextEncoder().encode(`${lines.join("\n")}\n`);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === "content-type" ? "text/plain" : null) },
    body,
    json: async () => {
      throw new Error("the speech stream is jsonl, not one json value");
    },
  };
}

function audioLines(): string[] {
  return [
    JSON.stringify({ event: "ready", session_id: "session-1" }),
    JSON.stringify({ event: "audio", audio: Buffer.from(FIRST).toString("base64") }),
    JSON.stringify({ event: "audio", audio: Buffer.from(SECOND).toString("base64") }),
    JSON.stringify({
      event: "final",
      is_final: true,
      reason: "TTS_STREAM_FINAL_REASON_CLOSED",
    }),
  ];
}

function createHarness(respond: (request: RecordedRequest) => HttpResponseLike) {
  const requests: RecordedRequest[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const request: RecordedRequest = {
      url,
      method: init.method,
      headers: init.headers,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(init.redirect !== undefined ? { redirect: init.redirect } : {}),
    };
    requests.push(request);
    return respond(request);
  };
  return { requests, client: createDoubaoTtsClient({ fetchImpl }) };
}

const SPEECH: DoubaoTtsSynthesizeInput = {
  apiKey: API_KEY,
  text: "你好，欢迎使用语音合成。",
  voiceId: VOICE,
};

test("doubao tts: accepts one safe voice id and rejects a path change", () => {
  expect(parseDoubaoVoiceId(`  ${VOICE}  `)).toBe(VOICE);
  for (const voiceId of ["", "   ", "a/b", "../secret", "voice id", "voice?x=1", "%2e%2e"]) {
    expect(parseDoubaoVoiceId(voiceId)).toBeNull();
  }
});

test("doubao tts: posts seed tts 3 and concatenates mp3 chunks", async () => {
  const harness = createHarness(() => jsonlResponse(audioLines()));
  const result = await harness.client.synthesize(SPEECH);

  expect(result).toEqual({ status: "synthesized", audio: Uint8Array.from([1, 2, 3, 4, 5]) });
  expect(harness.requests).toHaveLength(1);
  const request = harness.requests[0]!;
  expect(request.method).toBe("POST");
  expect(request.url).toBe(
    `https://voice.cn-beijing.volces.com/api/v3/text-to-speech/${VOICE}/streaming`,
  );
  expect(request.url.includes(API_KEY)).toBe(false);
  expect(request.redirect).toBe("error");
  expect(request.headers["X-Api-Key"]).toBe(API_KEY);
  expect(request.headers["Content-Type"]).toBe("application/json");
  expect(JSON.parse(request.body ?? "")).toEqual({
    text: SPEECH.text,
    model_id: DOUBAO_TTS_MODEL,
    language_code: "auto",
    output_format: { format: "mp3", sample_rate: 24000, bit_rate: 64000 },
  });
  expect(JSON.stringify(result).includes(API_KEY)).toBe(false);
});

test("doubao tts: rejects a bad voice id and over-long text before fetch", async () => {
  const badVoice = createHarness(() => jsonlResponse(audioLines()));
  expect(await badVoice.client.synthesize({ ...SPEECH, voiceId: "a/b" })).toEqual({
    status: "failed",
    failure: "invalid_voice",
  });
  expect(badVoice.requests).toHaveLength(0);

  const blank = createHarness(() => jsonlResponse(audioLines()));
  expect(await blank.client.synthesize({ ...SPEECH, text: "  \n" })).toEqual({
    status: "failed",
    failure: "text_blank",
  });
  expect(blank.requests).toHaveLength(0);

  const within = "你".repeat(DOUBAO_TTS_MAX_CHARACTERS);
  const ok = createHarness(() => jsonlResponse(audioLines()));
  expect(await ok.client.synthesize({ ...SPEECH, text: within })).toEqual({
    status: "synthesized",
    audio: Uint8Array.from([1, 2, 3, 4, 5]),
  });

  const over = createHarness(() => jsonlResponse(audioLines()));
  expect(await over.client.synthesize({ ...SPEECH, text: `${within}A` })).toEqual({
    status: "failed",
    failure: "text_too_long",
  });
  expect(over.requests).toHaveLength(0);
});

test("doubao tts: a stream without a closed final event returns no audio", async () => {
  const missing = createHarness(() =>
    jsonlResponse([
      JSON.stringify({ event: "audio", audio: Buffer.from(FIRST).toString("base64") }),
    ]),
  );
  expect(await missing.client.synthesize(SPEECH)).toEqual({
    status: "failed",
    failure: "malformed",
  });

  const errored = createHarness(() =>
    jsonlResponse([
      JSON.stringify({ event: "audio", audio: Buffer.from(FIRST).toString("base64") }),
      JSON.stringify({
        event: "error",
        error: { type: "validation_error", code: "bad_text", message: "do not show" },
      }),
    ]),
  );
  const result = await errored.client.synthesize(SPEECH);
  expect(result).toEqual({ status: "failed", failure: "rejected" });
  expect(JSON.stringify(result).includes("do not show")).toBe(false);
});

test("doubao tts: maps auth and rate limit failures", async () => {
  const auth = createHarness(() => jsonlResponse([], 401));
  expect(await auth.client.synthesize(SPEECH)).toEqual({ status: "failed", failure: "auth" });
  const limited = createHarness(() => jsonlResponse([], 429));
  expect(await limited.client.synthesize(SPEECH)).toEqual({
    status: "failed",
    failure: "rate_limited",
  });
});
