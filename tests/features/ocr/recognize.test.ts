import { t } from "nsh/i18n";
import { expect, open, test } from "nsh/test";
import type { BaiduOcrOperation } from "../../../src/integrations/ocr/vendor/baidu";
import { PADDLE_OCR_MODEL_REVISION } from "../../../src/platform/paddle-ocr-native";
import { makeChannel, makeModel, makeSeedStorage } from "../models/__tests__/fixtures";
import {
  OCR_MAX_IMAGE_BYTES,
  recognizeScreenshot,
  type OcrChannelEntry,
} from "../../../src/features/ocr/recognize";
import {
  OCR_CHANNELS_STORAGE_KEY,
  OCR_CREDENTIAL_NAMESPACE,
} from "../../../src/features/ocr/store";

/** Smallest valid PNG payload (1x1); recognition treats the bytes as opaque. */
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
const PNG_BYTES = Uint8Array.from(Buffer.from(PNG_BASE64, "base64"));
const VISION_MODEL_ID = "vision-model";
const BAIDU_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAAAElFTkSuQmCC";
const BAIDU_REF = "baidu-ref";
const GOOGLE_REF = "google-ref";
const GOOGLE_KEY = "synthetic-vision-key";
const GOOGLE_ANNOTATE = "https://vision.googleapis.com/v1/images:annotate";

const BAIDU_TOKEN = "POST https://aip.baidubce.com/oauth/2.0/token";
const BAIDU_OCR =
  "POST https://aip.baidubce.com/rest/2.0/ocr/v1/accurate?access_token=fixture-token";

const BAIDU_PAIR = { apiKey: "synthetic-api-key", secretKey: "synthetic-secret-key" };

interface SeedSpec {
  ai?: { modelId: string; enabled?: boolean };
  baidu?: {
    operation?: BaiduOcrOperation;
    credentialRef: string;
    enabled?: boolean;
    /** The vault record; `null` seeds no record, so the credential reads as missing. */
    secret?: Record<string, unknown> | null;
  };
  googleCloud?: {
    credentialRef: string;
    enabled?: boolean;
    secret?: Record<string, unknown> | null;
  };
  paddle?: {
    modelRevision?: string | null;
    enabled?: boolean;
    configured?: boolean;
  };
}

/** Seeds the OCR collection record plus the vault records its bindings point at. */
function ocrSeed(spec: SeedSpec, order?: readonly string[]): Record<string, string> {
  const channels: Record<string, unknown> = {};
  const extra: Record<string, string> = {};
  if (spec.ai) {
    channels.ai = {
      enabled: spec.ai.enabled ?? true,
      configured: true,
      config: { modelIds: [spec.ai.modelId] },
      credentialRef: null,
    };
  }
  if (spec.baidu) {
    const secret = spec.baidu.secret === undefined ? BAIDU_PAIR : spec.baidu.secret;
    channels.baidu = {
      enabled: spec.baidu.enabled ?? true,
      configured: true,
      config: { operation: spec.baidu.operation ?? "accurate" },
      credentialRef: spec.baidu.credentialRef,
    };
    if (secret !== null) {
      extra[`${OCR_CREDENTIAL_NAMESPACE}.${spec.baidu.credentialRef}`] = JSON.stringify(secret);
    }
  }
  if (spec.googleCloud) {
    const secret =
      spec.googleCloud.secret === undefined ? { apiKey: GOOGLE_KEY } : spec.googleCloud.secret;
    channels["google-cloud"] = {
      enabled: spec.googleCloud.enabled ?? true,
      configured: true,
      config: {},
      credentialRef: spec.googleCloud.credentialRef,
    };
    if (secret !== null) {
      extra[`${OCR_CREDENTIAL_NAMESPACE}.${spec.googleCloud.credentialRef}`] =
        JSON.stringify(secret);
    }
  }
  if (spec.paddle) {
    const modelRevision =
      spec.paddle.modelRevision === undefined
        ? PADDLE_OCR_MODEL_REVISION
        : spec.paddle.modelRevision;
    channels.paddle = {
      enabled: spec.paddle.enabled ?? true,
      configured: spec.paddle.configured ?? modelRevision !== null,
      config: { modelRevision },
      credentialRef: null,
    };
  }
  const ids = order ?? Object.keys(channels);
  return {
    [OCR_CHANNELS_STORAGE_KEY]: JSON.stringify({ version: 1, order: [...ids], channels }),
    ...extra,
  };
}

/** One AI channel saved with `modelId`; the harness probes a model without saving the store. */
function aiEntry(modelId: string): OcrChannelEntry {
  return {
    id: "ai",
    binding: {
      enabled: true,
      configured: true,
      config: { modelIds: [modelId] },
      credentialRef: null,
    },
  };
}

function googleLines(text: string): unknown {
  return { responses: [{ fullTextAnnotation: { text } }] };
}

function baiduNetwork(ocrBody: unknown) {
  return {
    [BAIDU_TOKEN]: { status: 200, body: { access_token: "fixture-token" } },
    [BAIDU_OCR]: { status: 200, body: ocrBody },
  };
}

/** Vision-capable reply: one JSON object with the transcribed lines. */
function recognitionBody(text: string): unknown {
  return {
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify({ text }) }],
      },
    ],
  };
}

function visionSeedStorage(extra: Record<string, string> = {}, imageCapable = true) {
  const channel = makeChannel({
    id: "ch-vision",
    presetId: "openai",
    defaultApi: "openai-responses",
    baseUrl: "https://vision.example.com/v1",
  });
  const model = makeModel({
    id: VISION_MODEL_ID,
    providerId: "ch-vision",
    modelKey: "gpt-4.1",
    enabled: true,
    capabilities: { text: true, image: imageCapable, pdf: false, video: false },
  });
  return makeSeedStorage({
    channels: [channel],
    models: [model],
    credentials: { "ch-vision": "sk-vision" },
    extra,
  });
}

function googleStorage(
  googleCloud: { credentialRef: string; secret?: Record<string, unknown> | null } = {
    credentialRef: GOOGLE_REF,
  },
) {
  return makeSeedStorage({ extra: ocrSeed({ googleCloud }, ["google-cloud"]) });
}

test("ocr recognize: returns the recognized lines from a saved image model", async () => {
  const app = await open("./__tests__/recognize-app.tsx", {
    storage: visionSeedStorage(ocrSeed({ ai: { modelId: VISION_MODEL_ID } })),
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("first line\n\u7b2c\u4e8c\u884c"),
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({
    status: "recognized",
    text: "first line\n\u7b2c\u4e8c\u884c",
  });

  const requests = app.requests();
  expect(requests).toHaveLength(1);
  expect(requests[0]!.headers?.authorization).toBe("Bearer sk-vision");
  const sent = JSON.parse(requests[0]!.body!);
  expect(sent.model).toBe("gpt-4.1");
  expect(sent.input[1].content[1]).toEqual({
    type: "input_image",
    detail: "auto",
    image_url: `data:image/png;base64,${PNG_BASE64}`,
  });
});

test("ocr recognize: an incomplete image model reply is failed, not recognized", async () => {
  const app = await open("./__tests__/recognize-app.tsx", {
    storage: visionSeedStorage(ocrSeed({ ai: { modelId: VISION_MODEL_ID } })),
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: JSON.stringify({ text: "half" }) }],
            },
          ],
        },
      },
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!) as {
    outcomes: Array<{ status: string; text?: string }>;
  };
  expect(result.outcomes[0]).toMatchObject({ status: "failed" });
  expect(result.outcomes[0]?.text).toBeUndefined();
});
test("ocr recognize: an ineligible binding uploads nothing", async () => {
  const chOpen = makeChannel({
    id: "ch-open",
    presetId: "openai",
    defaultApi: "openai-responses",
    baseUrl: "https://vision.example.com/v1",
  });
  const chDisabled = makeChannel({
    id: "ch-disabled",
    presetId: "openai",
    defaultApi: "openai-responses",
    baseUrl: "https://disabled.example.com/v1",
    enabled: false,
  });
  const chBadProtocol = makeChannel({
    id: "ch-bad-proto",
    presetId: "anthropic",
    defaultApi: "openai-completions",
    baseUrl: "https://bad-proto.example.com/v1",
  });
  const chHttp = makeChannel({
    id: "ch-http",
    presetId: "custom",
    defaultApi: "openai-responses",
    baseUrl: "http://insecure.example.com/v1",
    insecureHttpConfirmedAt: null,
  });

  const models = [
    makeModel({
      id: "m-image-override",
      providerId: "ch-open",
      modelKey: "gpt-4.1",
      enabled: true,
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
    makeModel({
      id: "m-text-only",
      providerId: "ch-open",
      modelKey: "gpt-4.1-mini",
      enabled: true,
      capabilities: { text: true, image: false, pdf: false, video: false },
    }),
    makeModel({
      id: "m-disabled",
      providerId: "ch-open",
      modelKey: "gpt-4.1-nano",
      enabled: false,
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
    makeModel({
      id: "m-missing",
      providerId: "ch-open",
      modelKey: "gpt-4o",
      enabled: true,
      syncStatus: "missing",
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
    makeModel({
      id: "m-channel-disabled",
      providerId: "ch-disabled",
      modelKey: "gpt-4.1",
      enabled: true,
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
    makeModel({
      id: "m-bad-protocol",
      providerId: "ch-bad-proto",
      modelKey: "claude-sonnet-4",
      enabled: true,
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
    makeModel({
      id: "m-http-no-consent",
      providerId: "ch-http",
      modelKey: "gpt-4.1",
      enabled: true,
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
  ];

  const storage = makeSeedStorage({
    channels: [chOpen, chDisabled, chBadProtocol, chHttp],
    models,
    credentials: { "ch-open": "sk-open" },
    extra: ocrSeed({ ai: { modelId: "m-image-override" } }),
  });

  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: {
      params: {
        pngBase64: PNG_BASE64,
        modelIds: [
          "m-image-override",
          "m-text-only",
          "m-disabled",
          "m-missing",
          "m-deleted",
          "m-channel-disabled",
          "m-bad-protocol",
          "m-http-no-consent",
        ],
      },
    },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("overridden"),
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);

  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "overridden" });
  expect(result.outcomes[1]).toEqual({
    status: "unavailable",
    reason: t("presets.model.reasonNotImageCapable"),
  });
  expect(result.outcomes[2]).toEqual({
    status: "unavailable",
    reason: t("presets.model.reasonModelDisabled"),
  });
  expect(result.outcomes[3]).toEqual({
    status: "unavailable",
    reason: t("presets.model.reasonMissing"),
  });
  expect(result.outcomes[4]).toEqual({
    status: "unavailable",
    reason: t("presets.model.reasonDeleted"),
  });
  expect(result.outcomes[5]).toEqual({
    status: "unavailable",
    reason: t("presets.model.reasonChannelDisabled"),
  });
  expect(result.outcomes[6]).toEqual({
    status: "unavailable",
    reason: t("presets.model.reasonUnsupported"),
  });
  expect(result.outcomes[7]).toEqual({
    status: "unavailable",
    reason: t("models.error.confirmInsecureRequest"),
  });

  expect(app.requests()).toHaveLength(1);
});

test("ocr recognize: a valid no-text answer reports no text", async () => {
  const app = await open("./__tests__/recognize-app.tsx", {
    storage: visionSeedStorage(ocrSeed({ ai: { modelId: VISION_MODEL_ID } })),
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody(""),
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "no_text" });
});

test("ocr recognize: refuses prose and Markdown instead of importing them as text", async () => {
  const storage = visionSeedStorage(ocrSeed({ ai: { modelId: VISION_MODEL_ID } }));
  const answers = ["Here is the text: first line", '```json\n{"text":"first line"}\n```'];

  for (const answer of answers) {
    const app = await open("./__tests__/recognize-app.tsx", {
      storage,
      host: { params: { pngBase64: PNG_BASE64 } },
      network: {
        "POST https://vision.example.com/v1/responses": {
          status: 200,
          body: {
            output: [{ type: "message", content: [{ type: "output_text", text: answer }] }],
          },
        },
      },
    });

    await app.waitUntil(() => app.texts()[0] !== "running");
    const result = JSON.parse(app.texts()[1]!);
    expect(result.outcomes[0]).toEqual({
      status: "failed",
      message: t("ocr.failure.malformedAnswer"),
    });
  }
});

test("ocr recognize: rejects an invalid or oversized PNG before resolving a model", async () => {
  const invalid = await recognizeScreenshot([aiEntry("any-model")], new Uint8Array([1, 2, 3]));
  expect(invalid).toEqual({ status: "failed", message: t("ocr.failure.invalidImage") });

  const oversized = new Uint8Array(OCR_MAX_IMAGE_BYTES + 1);
  oversized.set(PNG_BYTES);
  const tooLarge = await recognizeScreenshot([aiEntry("any-model")], oversized);
  expect(tooLarge).toEqual({ status: "failed", message: t("ocr.failure.imageTooLarge") });
});

test("ocr recognize: an empty channel list is unavailable without a request", async () => {
  const outcome = await recognizeScreenshot([], PNG_BYTES);
  expect(outcome).toEqual({ status: "unavailable", reason: t("ocr.failure.unconfigured") });
});

test("ocr recognize: reports a timeout without importing text", async () => {
  const app = await open("./__tests__/recognize-app.tsx", {
    storage: visionSeedStorage(ocrSeed({ ai: { modelId: VISION_MODEL_ID } })),
    host: { params: { pngBase64: PNG_BASE64, timeoutMs: 30 } },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("late"),
        delay: 2_000,
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "failed", message: t("ocr.failure.timeout") });
});

test("ocr recognize: a cancelled request reports cancellation without text", async () => {
  const app = await open("./__tests__/recognize-app.tsx", {
    storage: visionSeedStorage(ocrSeed({ ai: { modelId: VISION_MODEL_ID } })),
    host: { params: { pngBase64: PNG_BASE64, abortAfterMs: 20 } },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("cancelled away"),
        delay: 2_000,
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "cancelled" });
});

test("ocr recognize: a saved Baidu binding is ready without requests and returns the lines", async () => {
  const storage = makeSeedStorage({
    extra: ocrSeed({ baidu: { operation: "accurate", credentialRef: BAIDU_REF } }),
  });
  const ready = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64, readinessOnly: true } },
  });
  await ready.waitUntil(() => ready.texts()[0] !== "running");
  const readyResult = JSON.parse(ready.texts()[1]!);
  expect(readyResult.readiness).toEqual({ ready: true, reason: null });
  expect(ready.requests()).toHaveLength(0);

  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({
      words_result: [{ words: "First line" }, { words: "\u7b2c\u4e8c\u884c" }],
      words_result_num: 2,
    }),
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({
    status: "recognized",
    text: "First line\n\u7b2c\u4e8c\u884c",
  });
  const requests = app.requests();
  expect(requests).toHaveLength(2);
  expect(requests[0]!.url).toBe("https://aip.baidubce.com/oauth/2.0/token");
  expect(requests[1]!.url).toContain("/rest/2.0/ocr/v1/accurate");
  expect(new URLSearchParams(requests[1]!.body ?? "").get("language_type")).toBe("auto_detect");
});

test("ocr recognize: Baidu cancellation, empty text, and bad responses stay out of the draft", async () => {
  const storage = makeSeedStorage({
    extra: ocrSeed({ baidu: { operation: "accurate", credentialRef: BAIDU_REF } }),
  });
  const cancelled = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64, abortAfterMs: 20 } },
    network: {
      [BAIDU_TOKEN]: { status: 200, body: { access_token: "fixture-token" }, delay: 2_000 },
    },
  });
  await cancelled.waitUntil(() => cancelled.texts()[0] !== "running");
  expect(JSON.parse(cancelled.texts()[1]!).outcomes[0]).toEqual({ status: "cancelled" });

  const empty = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ words_result: [{ words: "  " }], words_result_num: 1 }),
  });
  await empty.waitUntil(() => empty.texts()[0] !== "running");
  expect(JSON.parse(empty.texts()[1]!).outcomes[0]).toEqual({ status: "no_text" });

  const malformed = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ error_msg: "SENTINEL-SECRET", words_result: "Nope" }),
  });
  await malformed.waitUntil(() => malformed.texts()[0] !== "running");
  const malformedResult = JSON.parse(malformed.texts()[1]!).outcomes[0];
  expect(malformedResult).toEqual({ status: "failed", message: t("ocr.failure.baiduResponse") });
  expect(JSON.stringify(malformedResult).includes("SENTINEL-SECRET")).toBe(false);

  const credentials = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: {
      [BAIDU_TOKEN]: {
        status: 401,
        body: { error: "invalid_client", error_description: "SENTINEL-SECRET" },
      },
    },
  });
  await credentials.waitUntil(() => credentials.texts()[0] !== "running");
  const credentialResult = JSON.parse(credentials.texts()[1]!).outcomes[0];
  expect(credentialResult).toEqual({
    status: "failed",
    message: t("ocr.failure.baiduCredentials"),
  });
  expect(JSON.stringify(credentialResult).includes("SENTINEL-SECRET")).toBe(false);
  expect(credentials.requests()).toHaveLength(1);
});

test("ocr recognize: unreadable Baidu keys and a disabled binding send nothing", async () => {
  const broken = makeSeedStorage({
    extra: ocrSeed({
      baidu: { operation: "accurate", credentialRef: BAIDU_REF, secret: { apiKey: 1 } },
    }),
  });
  const unreadable = await open("./__tests__/recognize-app.tsx", {
    storage: broken,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ words_result: [{ words: "Nope" }] }),
  });
  await unreadable.waitUntil(() => unreadable.texts()[0] !== "running");
  expect(JSON.parse(unreadable.texts()[1]!).readiness).toEqual({
    ready: false,
    reason: t("ocr.failure.unconfigured"),
  });
  expect(JSON.parse(unreadable.texts()[1]!).outcomes[0]).toEqual({
    status: "unavailable",
    reason: t("ocr.failure.unconfigured"),
  });
  expect(unreadable.requests()).toHaveLength(0);

  const disabled = await open("./__tests__/recognize-app.tsx", {
    storage: makeSeedStorage({
      extra: ocrSeed({ baidu: { operation: "accurate", credentialRef: BAIDU_REF } }),
    }),
    host: { params: { pngBase64: BAIDU_PNG_BASE64, disableBaiduBeforeRecognize: true } },
    network: baiduNetwork({ words_result: [{ words: "Nope" }] }),
  });
  await disabled.waitUntil(() => disabled.texts()[0] !== "running");
  expect(JSON.parse(disabled.texts()[1]!).outcomes[0]).toEqual({
    status: "unavailable",
    reason: t("ocr.failure.unconfigured"),
  });
  expect(disabled.requests()).toHaveLength(0);
});

test("ocr recognize: falls back from primary Baidu failure to backup AI", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        baidu: { operation: "accurate", credentialRef: BAIDU_REF },
      },
      ["baidu", "ai"],
    ),
  );
  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: {
      ...baiduNetwork({ error_code: 17, error_msg: "quota exceeded" }),
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("fallback ai text"),
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "fallback ai text" });
  expect(app.requests().map((req) => req.url)).toEqual([
    "https://aip.baidubce.com/oauth/2.0/token",
    "https://aip.baidubce.com/rest/2.0/ocr/v1/accurate?access_token=fixture-token",
    "https://vision.example.com/v1/responses",
  ]);
});

test("ocr recognize: falls back from primary AI failure to backup Baidu", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        baidu: { operation: "accurate", credentialRef: BAIDU_REF },
      },
      ["ai", "baidu"],
    ),
  );
  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 500,
        body: { error: "upstream error" },
      },
      ...baiduNetwork({
        words_result: [{ words: "backup baidu text" }],
        words_result_num: 1,
      }),
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "backup baidu text" });
  expect(app.requests().map((req) => req.url)).toEqual([
    "https://vision.example.com/v1/responses",
    "https://aip.baidubce.com/oauth/2.0/token",
    "https://aip.baidubce.com/rest/2.0/ocr/v1/accurate?access_token=fixture-token",
  ]);
});

test("ocr recognize: skips unavailable primary AI model and succeeds via backup Baidu", async () => {
  const storage = makeSeedStorage({
    extra: ocrSeed(
      {
        ai: { modelId: "deleted-model" },
        baidu: { operation: "accurate", credentialRef: BAIDU_REF },
      },
      ["ai", "baidu"],
    ),
  });
  const ready = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64, readinessOnly: true } },
  });
  await ready.waitUntil(() => ready.texts()[0] !== "running");
  expect(JSON.parse(ready.texts()[1]!).readiness).toEqual({ ready: true, reason: null });
  expect(ready.requests()).toHaveLength(0);

  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({
      words_result: [{ words: "baidu backup" }],
      words_result_num: 1,
    }),
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "baidu backup" });
  expect(app.requests()).toHaveLength(2);
});

test("ocr recognize: skips disabled first channel and runs enabled backup directly", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        baidu: { operation: "accurate", credentialRef: BAIDU_REF, enabled: false },
      },
      ["baidu", "ai"],
    ),
  );
  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: {
      ...baiduNetwork({ words_result: [{ words: "should not run" }] }),
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("direct ai"),
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "direct ai" });
  expect(app.requests().map((req) => req.url)).toEqual(["https://vision.example.com/v1/responses"]);
});

test("ocr recognize: stops on primary no_text or cancellation without calling backup", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        baidu: { operation: "accurate", credentialRef: BAIDU_REF },
      },
      ["baidu", "ai"],
    ),
  );

  const noText = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: {
      ...baiduNetwork({ words_result: [], words_result_num: 0 }),
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("should not run"),
      },
    },
  });
  await noText.waitUntil(() => noText.texts()[0] !== "running");
  expect(JSON.parse(noText.texts()[1]!).outcomes[0]).toEqual({ status: "no_text" });
  expect(noText.requests().some((req) => req.url.includes("vision.example.com"))).toBe(false);

  const cancelled = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64, abortAfterMs: 20 } },
    network: {
      [BAIDU_TOKEN]: { status: 200, body: { access_token: "fixture-token" }, delay: 2_000 },
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("should not run"),
      },
    },
  });
  await cancelled.waitUntil(() => cancelled.texts()[0] !== "running");
  expect(JSON.parse(cancelled.texts()[1]!).outcomes[0]).toEqual({ status: "cancelled" });
  expect(cancelled.requests().some((req) => req.url.includes("vision.example.com"))).toBe(false);
});

test("ocr recognize: falls back past Baidu local dimension failure to AI and surfaces final failure when all fail", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        baidu: { operation: "accurate", credentialRef: BAIDU_REF },
      },
      ["baidu", "ai"],
    ),
  );

  // 1x1 PNG is below Baidu's 15px minimum side, so Baidu fails locally and AI succeeds.
  const tinyFallback = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      ...baiduNetwork({ words_result: [{ words: "unreachable" }] }),
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("tiny image recognized by ai"),
      },
    },
  });
  await tinyFallback.waitUntil(() => tinyFallback.texts()[0] !== "running");
  expect(JSON.parse(tinyFallback.texts()[1]!).outcomes[0]).toEqual({
    status: "recognized",
    text: "tiny image recognized by ai",
  });
  expect(tinyFallback.requests().map((req) => req.url)).toEqual([
    "https://vision.example.com/v1/responses",
  ]);

  // Both fail -> returns failed without text.
  const bothFail = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: {
      ...baiduNetwork({ error_code: 17, error_msg: "quota" }),
      "POST https://vision.example.com/v1/responses": {
        status: 500,
        body: { error: "busy" },
      },
    },
  });
  await bothFail.waitUntil(() => bothFail.texts()[0] !== "running");
  expect(JSON.parse(bothFail.texts()[1]!).outcomes[0].status).toBe("failed");

  // Baidu fails with quota, backup AI model is deleted -> preserves Baidu's quota failure.
  const baiduFailsAiUnavailable = await open("./__tests__/recognize-app.tsx", {
    storage: makeSeedStorage({
      extra: ocrSeed(
        {
          ai: { modelId: "deleted-model" },
          baidu: { operation: "accurate", credentialRef: BAIDU_REF },
        },
        ["baidu", "ai"],
      ),
    }),
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ error_code: 17, error_msg: "quota" }),
  });
  await baiduFailsAiUnavailable.waitUntil(() => baiduFailsAiUnavailable.texts()[0] !== "running");
  expect(JSON.parse(baiduFailsAiUnavailable.texts()[1]!).outcomes[0]).toEqual({
    status: "failed",
    message: t("ocr.failure.baiduQuota"),
  });
});

test("ocr recognize: a saved Vision binding is ready without requests and returns the lines", async () => {
  const storage = googleStorage();
  const ready = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64, readinessOnly: true } },
  });
  await ready.waitUntil(() => ready.texts()[0] !== "running");
  expect(JSON.parse(ready.texts()[1]!).readiness).toEqual({ ready: true, reason: null });
  expect(ready.requests()).toHaveLength(0);

  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      ["POST " + GOOGLE_ANNOTATE]: { status: 200, body: googleLines("Hello\n\u4f60\u597d") },
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(JSON.parse(app.texts()[1]!).outcomes[0]).toEqual({
    status: "recognized",
    text: "Hello\n\u4f60\u597d",
  });
  const requests = app.requests();
  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  expect(request.method).toBe("POST");
  expect(request.url).toBe(GOOGLE_ANNOTATE);
  expect(request.url).not.toContain(GOOGLE_KEY);
  expect(request.headers?.["x-goog-api-key"]).toBe(GOOGLE_KEY);
  expect(JSON.parse(request.body ?? "")).toEqual({
    requests: [
      {
        image: { content: PNG_BASE64 },
        features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
      },
    ],
  });
});

test("ocr recognize: a missing Vision key or a disabled channel sends nothing", async () => {
  const missing = await open("./__tests__/recognize-app.tsx", {
    storage: googleStorage({ credentialRef: GOOGLE_REF, secret: null }),
    host: { params: { pngBase64: PNG_BASE64 } },
    network: { ["POST " + GOOGLE_ANNOTATE]: { status: 200, body: googleLines("Nope") } },
  });
  await missing.waitUntil(() => missing.texts()[0] !== "running");
  const missingResult = JSON.parse(missing.texts()[1]!);
  expect(missingResult.readiness).toEqual({
    ready: false,
    reason: t("ocr.failure.unconfigured"),
  });
  expect(missingResult.outcomes[0]).toEqual({
    status: "unavailable",
    reason: t("ocr.failure.unconfigured"),
  });
  expect(missing.requests()).toHaveLength(0);

  const disabled = await open("./__tests__/recognize-app.tsx", {
    storage: googleStorage(),
    host: { params: { pngBase64: PNG_BASE64, disableGoogleCloudBeforeRecognize: true } },
    network: { ["POST " + GOOGLE_ANNOTATE]: { status: 200, body: googleLines("Nope") } },
  });
  await disabled.waitUntil(() => disabled.texts()[0] !== "running");
  expect(JSON.parse(disabled.texts()[1]!).readiness).toEqual({ ready: true, reason: null });
  expect(JSON.parse(disabled.texts()[1]!).outcomes[0]).toEqual({
    status: "unavailable",
    reason: t("ocr.failure.unconfigured"),
  });
  expect(disabled.requests()).toHaveLength(0);
});

test("ocr recognize: maps Vision failures without exposing provider text", async () => {
  const cases: { body: unknown; status: number; message: string }[] = [
    {
      status: 403,
      body: {
        error: {
          code: 403,
          message: "SENTINEL-SECRET",
          details: [{ reason: "API_KEY_INVALID", domain: "googleapis.com" }],
        },
      },
      message: t("ocr.failure.googleSetup"),
    },
    {
      status: 429,
      body: { error: { code: 429, message: "SENTINEL-SECRET", status: "RESOURCE_EXHAUSTED" } },
      message: t("ocr.failure.googleQuota"),
    },
    {
      status: 413,
      body: { error: { code: 413, message: "SENTINEL-SECRET" } },
      message: t("ocr.failure.imageTooLarge"),
    },
    {
      status: 500,
      body: { error: { code: 500, message: "SENTINEL-SECRET" } },
      message: t("ocr.failure.googleFailed"),
    },
    {
      status: 200,
      body: { responses: [{ error: { message: "SENTINEL-SECRET" } }] },
      message: t("ocr.failure.googleResponse"),
    },
  ];
  for (const entry of cases) {
    const app = await open("./__tests__/recognize-app.tsx", {
      storage: googleStorage(),
      host: { params: { pngBase64: PNG_BASE64 } },
      network: { ["POST " + GOOGLE_ANNOTATE]: { status: entry.status, body: entry.body } },
    });
    await app.waitUntil(() => app.texts()[0] !== "running");
    const result = JSON.parse(app.texts()[1]!).outcomes[0];
    expect(result).toEqual({ status: "failed", message: entry.message });
    expect(JSON.stringify(result).includes("SENTINEL-SECRET")).toBe(false);
    expect(app.requests()).toHaveLength(1);
  }
});

test("ocr recognize: falls back from primary Vision failure to backup AI", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        googleCloud: { credentialRef: GOOGLE_REF },
      },
      ["google-cloud", "ai"],
    ),
  );
  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      ["POST " + GOOGLE_ANNOTATE]: {
        status: 500,
        body: { error: { code: 500, message: "SENTINEL-SECRET" } },
      },
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("fallback ai text"),
      },
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(JSON.parse(app.texts()[1]!).outcomes[0]).toEqual({
    status: "recognized",
    text: "fallback ai text",
  });
  expect(app.requests().map((request) => request.url)).toEqual([
    GOOGLE_ANNOTATE,
    "https://vision.example.com/v1/responses",
  ]);
});

test("ocr recognize: falls back from primary AI failure to backup Vision", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        googleCloud: { credentialRef: GOOGLE_REF },
      },
      ["ai", "google-cloud"],
    ),
  );
  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      "POST https://vision.example.com/v1/responses": { status: 500, body: { error: "busy" } },
      ["POST " + GOOGLE_ANNOTATE]: { status: 200, body: googleLines("vision fallback") },
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(JSON.parse(app.texts()[1]!).outcomes[0]).toEqual({
    status: "recognized",
    text: "vision fallback",
  });
  expect(app.requests().map((request) => request.url)).toEqual([
    "https://vision.example.com/v1/responses",
    GOOGLE_ANNOTATE,
  ]);
});

test("ocr recognize: Vision no-text and cancellation do not call the backup", async () => {
  const storage = visionSeedStorage(
    ocrSeed(
      {
        ai: { modelId: VISION_MODEL_ID },
        googleCloud: { credentialRef: GOOGLE_REF },
      },
      ["google-cloud", "ai"],
    ),
  );
  const noText = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      ["POST " + GOOGLE_ANNOTATE]: { status: 200, body: googleLines("  \n") },
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("should not run"),
      },
    },
  });
  await noText.waitUntil(() => noText.texts()[0] !== "running");
  expect(JSON.parse(noText.texts()[1]!).outcomes[0]).toEqual({ status: "no_text" });
  expect(noText.requests().some((request) => request.url.includes("vision.example.com"))).toBe(
    false,
  );

  const cancelled = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64, abortAfterMs: 20 } },
    network: {
      ["POST " + GOOGLE_ANNOTATE]: { status: 200, body: googleLines("late"), delay: 2_000 },
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("should not run"),
      },
    },
  });
  await cancelled.waitUntil(() => cancelled.texts()[0] !== "running");
  expect(JSON.parse(cancelled.texts()[1]!).outcomes[0]).toEqual({ status: "cancelled" });
  expect(cancelled.requests().some((request) => request.url.includes("vision.example.com"))).toBe(
    false,
  );
});

test("ocr recognize: an ineligible AI model falls through to the Baidu chain", async () => {
  const channel = makeChannel({
    id: "ch-vision",
    presetId: "openai",
    defaultApi: "openai-responses",
    baseUrl: "https://vision.example.com/v1",
  });
  const textOnly = makeModel({
    id: "m-text-only",
    providerId: "ch-vision",
    modelKey: "gpt-4.1-mini",
    enabled: true,
    capabilities: { text: true, image: false, pdf: false, video: false },
  });
  const storage = makeSeedStorage({
    channels: [channel],
    models: [textOnly],
    credentials: { "ch-vision": "sk-vision" },
    extra: ocrSeed(
      {
        ai: { modelId: "m-text-only" },
        baidu: { operation: "accurate", credentialRef: BAIDU_REF },
      },
      ["ai", "baidu"],
    ),
  });

  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: {
      "POST https://vision.example.com/v1/responses": {
        status: 200,
        body: recognitionBody("should not run"),
      },
      ...baiduNetwork({ words_result: [{ words: "baidu wins" }], words_result_num: 1 }),
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.readiness).toEqual({ ready: true, reason: null });
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "baidu wins" });
  expect(app.requests().some((request) => request.url.includes("vision.example.com"))).toBe(false);
  expect(app.requests().map((request) => request.url)).toEqual([
    "https://aip.baidubce.com/oauth/2.0/token",
    "https://aip.baidubce.com/rest/2.0/ocr/v1/accurate?access_token=fixture-token",
  ]);
});

test("ocr recognize: Anthropic image model sends channel maxTokens instead of fallback default", async () => {
  const channel = makeChannel({
    id: "ch-ant",
    presetId: "anthropic",
    defaultApi: "anthropic-messages",
    baseUrl: "https://vision.example.com/claude",
  });
  const model = makeModel({
    id: VISION_MODEL_ID,
    providerId: "ch-ant",
    modelKey: "claude-sonnet-4",
    enabled: true,
    contextLimit: 200_000,
    maxTokens: 128_000,
    capabilities: { text: true, image: true, pdf: false, video: false },
  });
  const storage = makeSeedStorage({
    channels: [channel],
    models: [model],
    credentials: { "ch-ant": "sk-ant-vision" },
    extra: ocrSeed({ ai: { modelId: VISION_MODEL_ID } }),
  });

  const app = await open("./__tests__/recognize-app.tsx", {
    storage,
    host: { params: { pngBase64: PNG_BASE64 } },
    network: {
      "POST https://vision.example.com/claude/v1/messages": {
        status: 200,
        body: {
          stop_reason: "end_turn",
          content: [{ type: "text", text: JSON.stringify({ text: "recognized line" }) }],
        },
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "recognized line" });
  const sent = JSON.parse(app.requests()[0]!.body!) as { max_tokens?: number };
  expect(sent.max_tokens).toBe(128_000);
});

test("ocr recognize: PaddleOCR runs verified local runtime with zero HTTP requests", async () => {
  let recognizedCalls = 0;
  let answer: { status: string; text?: string } = {
    status: "recognized",
    text: "Line one\nLine two",
  };
  const app = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed({ paddle: {} }),
    host: { params: { pngBase64: PNG_BASE64 } },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => true,
        "PaddleOcrNative.recognize": async () => {
          recognizedCalls += 1;
          return answer;
        },
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.readiness).toEqual({ ready: true, reason: null });
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "Line one\nLine two" });
  expect(recognizedCalls).toBe(1);
  expect(app.requests()).toEqual([]);

  answer = { status: "noText" };
  const noTextApp = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed({ paddle: {} }),
    host: { params: { pngBase64: PNG_BASE64 } },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => true,
        "PaddleOcrNative.recognize": async () => answer,
      },
    },
  });
  await noTextApp.waitUntil(() => noTextApp.texts()[0] !== "running");
  const noTextResult = JSON.parse(noTextApp.texts()[1]!);
  expect(noTextResult.outcomes[0]).toEqual({ status: "no_text" });
  expect(noTextApp.requests()).toEqual([]);
});

test("ocr recognize: PaddleOCR missing or corrupt model fails readiness and falls back to Baidu", async () => {
  let modelReady = false;
  let recognizeCalls = 0;
  const app = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed(
      {
        paddle: {},
        baidu: { credentialRef: "baidu-ref" },
      },
      ["paddle", "baidu"],
    ),
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ words_result: [{ words: "Baidu backup line" }] }),
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => modelReady,
        "PaddleOcrNative.recognize": async () => {
          recognizeCalls += 1;
          return { status: "unavailable" };
        },
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!);
  expect(result.readiness).toEqual({ ready: true, reason: null });
  expect(result.outcomes[0]).toEqual({ status: "recognized", text: "Baidu backup line" });
  expect(recognizeCalls).toBe(0);
  expect(app.requests().map((request) => new URL(request.url).hostname)).toEqual([
    "aip.baidubce.com",
    "aip.baidubce.com",
  ]);

  // Also test PaddleOCR alone with missing files reports recovery message without HTTP downloads.
  const solo = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed({ paddle: {} }),
    host: { params: { pngBase64: PNG_BASE64 } },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => false,
        "PaddleOcrNative.recognize": async () => ({ status: "unavailable" }),
      },
    },
  });
  await solo.waitUntil(() => solo.texts()[0] !== "running");
  const soloResult = JSON.parse(solo.texts()[1]!);
  expect(soloResult.readiness).toEqual({
    ready: false,
    reason: t("ocr.failure.paddleUnavailable"),
  });
  expect(soloResult.outcomes[0]).toEqual({
    status: "unavailable",
    reason: t("ocr.failure.paddleUnavailable"),
  });
  expect(solo.requests()).toEqual([]);
});

test("ocr recognize: PaddleOCR falls back on native failure, timeout, or unsupported OS", async () => {
  // Timeout falls back to Baidu cleanly without waiting for the slow native response.
  const timedOutApp = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed(
      {
        paddle: {},
        baidu: { credentialRef: "baidu-ref" },
      },
      ["paddle", "baidu"],
    ),
    host: { params: { pngBase64: BAIDU_PNG_BASE64, timeoutMs: 20 } },
    network: baiduNetwork({ words_result: [{ words: "Baidu after timeout" }] }),
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => true,
        "PaddleOcrNative.recognize": async () =>
          await new Promise<{ status: string; text?: string }>((resolve) => {
            setTimeout(() => resolve({ status: "recognized", text: "Late native text" }), 300);
          }),
      },
    },
  });
  await timedOutApp.waitUntil(() => timedOutApp.texts()[0] !== "running");
  const timedOutResult = JSON.parse(timedOutApp.texts()[1]!);
  expect(timedOutResult.outcomes[0]).toEqual({ status: "recognized", text: "Baidu after timeout" });

  // Native failure falls back to Baidu cleanly.
  const failedBackupApp = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed(
      {
        paddle: {},
        baidu: { credentialRef: "baidu-ref" },
      },
      ["paddle", "baidu"],
    ),
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ words_result: [{ words: "Baidu after failure" }] }),
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => true,
        "PaddleOcrNative.recognize": async () => ({ status: "failed" }),
      },
    },
  });
  await failedBackupApp.waitUntil(() => failedBackupApp.texts()[0] !== "running");
  const failedBackupResult = JSON.parse(failedBackupApp.texts()[1]!);
  expect(failedBackupResult.outcomes[0]).toEqual({
    status: "recognized",
    text: "Baidu after failure",
  });

  // An Intel Mac without ONNX Runtime marks PaddleOCR unsupported without probing native models.
  let macModelChecks = 0;
  const macFallbackApp = await open("./__tests__/recognize-app.tsx", {
    platform: "macos",
    storage: ocrSeed(
      {
        paddle: {},
        baidu: { credentialRef: "baidu-ref" },
      },
      ["paddle", "baidu"],
    ),
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ words_result: [{ words: "Baidu on macOS" }] }),
    modules: {
      "langnext-native": {
        "PaddleOcrNative.runtimeAvailable": () => false,
        "PaddleOcrNative.modelReady": async () => {
          macModelChecks += 1;
          return true;
        },
      },
    },
  });
  await macFallbackApp.waitUntil(() => macFallbackApp.texts()[0] !== "running");
  const macResult = JSON.parse(macFallbackApp.texts()[1]!);
  expect(macResult.outcomes[0]).toEqual({ status: "recognized", text: "Baidu on macOS" });
  expect(macModelChecks).toBe(0);

  // An Intel Mac with ONNX Runtime runs native OCR like an Apple Silicon Mac.
  const intelApp = await open("./__tests__/recognize-app.tsx", {
    platform: "macos",
    storage: ocrSeed(
      {
        paddle: {},
        baidu: { credentialRef: "baidu-ref" },
      },
      ["paddle", "baidu"],
    ),
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ words_result: [{ words: "Should not run" }] }),
    modules: {
      "langnext-native": {
        "PaddleOcrNative.runtimeAvailable": () => true,
        "PaddleOcrNative.modelReady": async () => true,
        "PaddleOcrNative.recognize": async () => ({ status: "recognized", text: "Intel text" }),
      },
    },
  });
  await intelApp.waitUntil(() => intelApp.texts()[0] !== "running");
  const intelResult = JSON.parse(intelApp.texts()[1]!);
  expect(intelResult.outcomes[0]).toEqual({ status: "recognized", text: "Intel text" });
});

test("ocr recognize: PaddleOCR stops on no_text or cancellation without calling backup", async () => {
  // Cancellation stops the chain without falling back to Baidu.
  const cancelledApp = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed(
      {
        paddle: {},
        baidu: { credentialRef: "baidu-ref" },
      },
      ["paddle", "baidu"],
    ),
    host: { params: { pngBase64: BAIDU_PNG_BASE64, abortAfterMs: 20 } },
    network: baiduNetwork({ words_result: [{ words: "Should not run" }] }),
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => true,
        "PaddleOcrNative.recognize": async () =>
          await new Promise<{ status: string; text?: string }>((resolve) => {
            setTimeout(() => resolve({ status: "recognized", text: "Late cancelled text" }), 300);
          }),
      },
    },
  });
  await cancelledApp.waitUntil(() => cancelledApp.texts()[0] !== "running");
  const cancelledResult = JSON.parse(cancelledApp.texts()[1]!);
  expect(cancelledResult.outcomes[0]).toEqual({ status: "cancelled" });
  expect(cancelledApp.requests()).toEqual([]);

  // no_text stops immediately without calling backup Baidu.
  const noTextBackupApp = await open("./__tests__/recognize-app.tsx", {
    platform: "windows",
    storage: ocrSeed(
      {
        paddle: {},
        baidu: { credentialRef: "baidu-ref" },
      },
      ["paddle", "baidu"],
    ),
    host: { params: { pngBase64: BAIDU_PNG_BASE64 } },
    network: baiduNetwork({ words_result: [{ words: "Should not run" }] }),
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelReady": async () => true,
        "PaddleOcrNative.recognize": async () => ({ status: "noText" }),
      },
    },
  });
  await noTextBackupApp.waitUntil(() => noTextBackupApp.texts()[0] !== "running");
  const noTextBackupResult = JSON.parse(noTextBackupApp.texts()[1]!);
  expect(noTextBackupResult.outcomes[0]).toEqual({ status: "no_text" });
  expect(noTextBackupApp.requests()).toEqual([]);
});
