import { expect, test } from "nsh/test";
import type { FetchLike, HttpResponseLike } from "../../../../src/services/http";
import {
  DEEPSEEK_TTS_MAX_BILLING_CHARACTERS,
  createDeepSeekTtsClient,
  deepSeekBillingCharacters,
  type DeepSeekTtsSynthesizeInput,
} from "../../../../src/integrations/tts/vendor/deepseek-tts";

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  redirect?: string;
  signal?: AbortSignal;
}

const API_KEY = "deepseek-tts-key+secret=";
const WAV = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);

function bytesResponse(bytes: Uint8Array, status = 200): HttpResponseLike {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    body,
    json: async () => {
      throw new Error("audio bytes are not json");
    },
  };
}

function createHarness(
  respond: (request: RecordedRequest) => HttpResponseLike | Promise<HttpResponseLike>,
) {
  const requests: RecordedRequest[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const request: RecordedRequest = {
      url,
      method: init.method,
      headers: init.headers,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      ...(init.redirect !== undefined ? { redirect: init.redirect } : {}),
      signal: init.signal,
    };
    requests.push(request);
    return respond(request);
  };
  return { requests, client: createDeepSeekTtsClient({ fetchImpl }) };
}

const SPEECH: DeepSeekTtsSynthesizeInput = {
  apiKey: API_KEY,
  text: "Hello from DeepSeek.",
  voice: "stella",
};

test("deepseek tts: counts a Han character as two billing characters", () => {
  expect(deepSeekBillingCharacters("A")).toBe(1);
  expect(deepSeekBillingCharacters("你")).toBe(2);
  expect(deepSeekBillingCharacters("你好，world!")).toBe(11);
  expect(deepSeekBillingCharacters("日本のアニメ")).toBe(8);
});

test("deepseek tts: posts wav speech and returns the bytes", async () => {
  const harness = createHarness(() => bytesResponse(WAV));
  const result = await harness.client.synthesize(SPEECH);

  expect(result).toEqual({ status: "synthesized", audio: WAV, container: "wav" });
  expect(harness.requests).toHaveLength(1);
  const request = harness.requests[0]!;
  expect(request.method).toBe("POST");
  expect(request.url).toBe("https://api.deepseek.com/v1/tools/tts");
  expect(new URL(request.url).search).toBe("");
  expect(request.url.includes(API_KEY)).toBe(false);
  expect(request.redirect).toBe("error");
  expect(request.headers.Authorization).toBe(`Bearer ${API_KEY}`);
  expect(request.headers["Content-Type"]).toBe("application/json");
  expect(JSON.parse(request.body ?? "")).toEqual({
    text: "Hello from DeepSeek.",
    voice_id: "stella",
    format: "wav",
  });
  expect(JSON.stringify(result).includes(API_KEY)).toBe(false);
});

test("deepseek tts: rejects blank text, an unknown voice, and over-limit text before fetch", async () => {
  for (const text of ["", "   ", "\n\t "]) {
    const harness = createHarness(() => bytesResponse(WAV));
    expect(await harness.client.synthesize({ ...SPEECH, text })).toEqual({
      status: "failed",
      failure: "text_blank",
    });
    expect(harness.requests).toHaveLength(0);
  }

  const kept = createHarness(() => bytesResponse(WAV));
  expect(await kept.client.synthesize({ ...SPEECH, text: "  Hello  ", voice: "tide" })).toEqual({
    status: "synthesized",
    audio: WAV,
    container: "wav",
  });
  expect(JSON.parse(kept.requests[0]?.body ?? "")).toEqual({
    text: "  Hello  ",
    voice_id: "tide",
    format: "wav",
  });

  const unknown = createHarness(() => bytesResponse(WAV));
  expect(await unknown.client.synthesize({ ...SPEECH, voice: "marin" })).toEqual({
    status: "failed",
    failure: "invalid_voice",
  });
  expect(unknown.requests).toHaveLength(0);

  const han = "你".repeat(DEEPSEEK_TTS_MAX_BILLING_CHARACTERS / 2);
  expect(deepSeekBillingCharacters(han)).toBe(DEEPSEEK_TTS_MAX_BILLING_CHARACTERS);
  const within = createHarness(() => bytesResponse(WAV));
  expect(await within.client.synthesize({ ...SPEECH, text: han })).toEqual({
    status: "synthesized",
    audio: WAV,
    container: "wav",
  });

  const over = createHarness(() => bytesResponse(WAV));
  expect(await over.client.synthesize({ ...SPEECH, text: `${han}A` })).toEqual({
    status: "failed",
    failure: "text_too_long",
  });
  expect(over.requests).toHaveLength(0);
});

test("deepseek tts: maps auth, rate limit, and other http failures", async () => {
  const cases: Array<[number, "auth" | "rate_limited" | "timeout" | "rejected"]> = [
    [401, "auth"],
    [403, "auth"],
    [429, "rate_limited"],
    [504, "timeout"],
    [400, "rejected"],
    [503, "rejected"],
  ];
  for (const [status, failure] of cases) {
    const harness = createHarness(() => bytesResponse(WAV, status));
    expect(await harness.client.synthesize(SPEECH)).toEqual({ status: "failed", failure });
  }
});

test("deepseek tts: a cancelled call does not fetch", async () => {
  const harness = createHarness(() => bytesResponse(WAV));
  const signal = AbortSignal.abort();
  expect(await harness.client.synthesize(SPEECH, { signal })).toEqual({ status: "cancelled" });
  expect(harness.requests).toHaveLength(0);
});
