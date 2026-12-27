import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import type {
  ChannelBinding,
  CredentialRecord,
  HostModels,
  HostServices,
  ResolvedModelRoute,
} from "../../../../src/framework/integrations";
import type { FetchLike, HttpResponseLike } from "../../../../src/services/http";
import { createLogger } from "../../../../src/services/log";
import { ProviderProtocolError } from "../../../../src/modules/ai/contracts/errors";
import type { ModelFacts } from "../../../../src/modules/ai/contracts/model";
import { aiOcrChannel } from "../../../../src/integrations/ocr/channels/ai";
import { baiduOcrChannel } from "../../../../src/integrations/ocr/channels/baidu";
import { googleCloudOcrChannel } from "../../../../src/integrations/ocr/channels/google-cloud";
import {
  createPaddleOcrChannel,
  paddleOcrChannel,
} from "../../../../src/integrations/ocr/channels/paddle";
import {
  PADDLE_OCR_MODEL_REVISION,
  type PaddleOcrNativePort,
} from "../../../../src/platform/paddle-ocr-native";
import { ocrChannelDefinitions } from "../../../../src/integrations/ocr/index";

const MODEL_ROUTE: ResolvedModelRoute = {
  ok: true,
  modelId: "m-vision",
  modelKey: "gpt-4.1",
  connection: {
    providerTypeId: "openai",
    api: "openai-responses",
    baseUrl: "https://vision.example.com/v1",
    credential: "sk-vision",
  },
};

function jsonResponse(value: unknown, status = 200): HttpResponseLike {
  const text = JSON.stringify(value);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    text: async () => text,
    json: async () => value,
  };
}

function recordingFetch(respond: (url: string, index: number) => HttpResponseLike) {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    return respond(url, urls.length - 1);
  };
  return { urls, fetchImpl };
}

const UNUSED_MODELS: HostModels = {
  resolveSaved: async () => ({ ok: false, reason: "no saved model" }),
  generateText: async () => "",
  generateTextFromImage: async () => "",
};

function services(
  options: {
    credential?: CredentialRecord | null;
    fetchImpl?: FetchLike;
    models?: Partial<HostModels>;
  } = {},
): HostServices {
  return {
    credential: options.credential ?? null,
    models: { ...UNUSED_MODELS, ...options.models },
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    log: createLogger("test/ocr"),
  };
}

function bindingOf<C>(config: C, credentialRef: string | null = null): ChannelBinding<C> {
  return { enabled: true, configured: true, config, credentialRef };
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      const mask = (crc & 1) === 1 ? 0xedb88320 : 0;
      crc = (crc >>> 1) ^ mask;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const crcInput = new Uint8Array(typeBytes.length + data.length);
  crcInput.set(typeBytes, 0);
  crcInput.set(data, typeBytes.length);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(crcInput));
  return out;
}

/** A 16x16 PNG, above Baidu's 15px minimum side. */
function syntheticPng(width: number, height: number): Uint8Array {
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  const header = pngChunk("IHDR", ihdr);
  const iend = pngChunk("IEND", new Uint8Array());
  const png = new Uint8Array(signature.length + header.length + iend.length);
  png.set(signature, 0);
  png.set(header, signature.length);
  png.set(iend, signature.length + header.length);
  return png;
}

const PNG = syntheticPng(16, 16);

const BAIDU_TOKEN_URL = "https://aip.baidubce.com/oauth/2.0/token";
const GOOGLE_ANNOTATE_URL = "https://vision.googleapis.com/v1/images:annotate";

test("ocr channel: registers the four channels in catalog order", () => {
  expect(ocrChannelDefinitions.map((definition) => definition.id)).toEqual([
    "ai",
    "baidu",
    "google-cloud",
    "paddle",
  ]);
  for (const definition of ocrChannelDefinitions) {
    expect(definition.capability).toBe("ocr");
    expect(definition.configurable).toBe(true);
  }
  expect(aiOcrChannel.labelKey).toBe("settings.ocr.ai");
  expect(baiduOcrChannel.labelKey).toBe("settings.ocr.baidu");
  expect(googleCloudOcrChannel.labelKey).toBe("settings.ocr.google-cloud");
  expect(paddleOcrChannel.labelKey).toBe("settings.ocr.paddle");
  expect(aiOcrChannel.credential).toBeNull();
  expect(baiduOcrChannel.credential?.map((field) => field.key)).toEqual(["apiKey", "secretKey"]);
  expect(googleCloudOcrChannel.credential?.map((field) => field.key)).toEqual(["apiKey"]);
  expect(paddleOcrChannel.credential).toBeNull();
  expect(paddleOcrChannel.settingsSave).toBe("automatic");
});

test("ocr channel: parses an ordered AI image-model chain and rejects other shapes", () => {
  expect(aiOcrChannel.config.parse({ modelIds: ["m-vision", "m-extra"] })).toEqual({
    modelIds: ["m-vision", "m-extra"],
  });
  expect(aiOcrChannel.config.parse({ modelIds: [] })).toEqual({ modelIds: [] });
  expect(aiOcrChannel.config.parse({ modelId: "m-vision" })).toBeNull();
  expect(aiOcrChannel.config.parse({ modelIds: [7] })).toBeNull();
  expect(aiOcrChannel.config.parse(null)).toBeNull();
  expect(aiOcrChannel.config.defaults()).toEqual({ modelIds: [] });

  expect(baiduOcrChannel.config.parse({ operation: "accurate_basic" })).toEqual({
    operation: "accurate_basic",
  });
  expect(baiduOcrChannel.config.parse({ operation: "premium" })).toBeNull();
  expect(baiduOcrChannel.config.parse({})).toBeNull();
  expect(baiduOcrChannel.config.defaults()).toEqual({ operation: "accurate" });

  expect(googleCloudOcrChannel.config.parse({})).toEqual({});
  expect(googleCloudOcrChannel.config.parse("vision")).toBeNull();
  expect(googleCloudOcrChannel.config.defaults()).toEqual({});
});

test("ocr channel: validate returns the legacy error keys for missing input", () => {
  expect(
    aiOcrChannel.validate!({
      config: { modelIds: [] },
      credentialDraft: {},
      savedCredential: false,
    }),
  ).toEqual({ ok: false, key: "settings.ocr.error.modelIdBlank" });
  expect(
    aiOcrChannel.validate!({
      config: { modelIds: ["m-vision"] },
      credentialDraft: {},
      savedCredential: false,
    }),
  ).toEqual({ ok: true });

  const baiduDraft = (apiKey: string, secretKey: string, savedCredential = false) =>
    baiduOcrChannel.validate!({
      config: { operation: "accurate" },
      credentialDraft: { apiKey, secretKey },
      savedCredential,
    });
  expect(baiduDraft("", "")).toEqual({ ok: false, key: "settings.ocr.error.baiduKeysRequired" });
  expect(baiduDraft("key", "  ")).toEqual({
    ok: false,
    key: "settings.ocr.error.baiduKeysRequired",
  });
  expect(baiduDraft("key", "secret")).toEqual({ ok: true });
  expect(baiduDraft("", "", true)).toEqual({ ok: true });

  const googleDraft = (apiKey: string, savedCredential = false) =>
    googleCloudOcrChannel.validate!({ config: {}, credentialDraft: { apiKey }, savedCredential });
  expect(googleDraft("")).toEqual({ ok: false, key: "settings.ocr.error.googleCloudKeyRequired" });
  expect(googleDraft("AIza-synthetic")).toEqual({ ok: true });
  expect(googleDraft("", true)).toEqual({ ok: true });
});

test("ocr channel: Baidu runs through the host credential and fetch", async () => {
  const fetcher = recordingFetch((_url, index) =>
    index === 0
      ? jsonResponse({ access_token: "fixture-token" })
      : jsonResponse({
          words_result: [{ words: "First line" }, { words: "\u7b2c\u4e8c\u884c" }],
          words_result_num: 2,
        }),
  );
  const binding = bindingOf({ operation: "accurate" as const }, "baidu-ref");
  const live = services({
    credential: { apiKey: "api-key", secretKey: "secret-key" },
    fetchImpl: fetcher.fetchImpl,
  });

  expect(await baiduOcrChannel.readiness(binding, services())).toEqual({
    ready: false,
    reason: t("ocr.failure.unconfigured"),
  });
  expect(await baiduOcrChannel.readiness(binding, live)).toEqual({ ready: true });
  expect(await baiduOcrChannel.execute(binding, { png: PNG }, live)).toEqual({
    status: "recognized",
    text: "First line\n\u7b2c\u4e8c\u884c",
  });
  expect(fetcher.urls[0]).toBe(BAIDU_TOKEN_URL);
  expect(fetcher.urls[1]).toContain("/rest/2.0/ocr/v1/accurate");
  expect(fetcher.urls[1]).toContain("access_token=fixture-token");

  expect(await baiduOcrChannel.execute(binding, { png: PNG }, services())).toEqual({
    status: "unavailable",
    reason: t("ocr.failure.unconfigured"),
  });
});

test("ocr channel: Google Cloud runs through the host credential and fetch", async () => {
  const fetcher = recordingFetch(() =>
    jsonResponse({ responses: [{ fullTextAnnotation: { text: "Hello\n\u4f60\u597d" } }] }),
  );
  const binding = bindingOf({}, "vision-ref");
  const live = services({
    credential: { apiKey: "AIza-synthetic" },
    fetchImpl: fetcher.fetchImpl,
  });

  expect(await googleCloudOcrChannel.readiness(binding, services())).toEqual({
    ready: false,
    reason: t("ocr.failure.unconfigured"),
  });
  expect(await googleCloudOcrChannel.readiness(binding, live)).toEqual({ ready: true });
  expect(await googleCloudOcrChannel.execute(binding, { png: PNG }, live)).toEqual({
    status: "recognized",
    text: "Hello\n\u4f60\u597d",
  });
  expect(fetcher.urls).toEqual([GOOGLE_ANNOTATE_URL]);
});

test("ocr channel: AI resolves the saved image model and transcribes its answer", async () => {
  const resolutions: Array<[string, string]> = [];
  const requests: Array<{ modelId: string; image: { mimeType: string; base64: string } }> = [];
  const models: Partial<HostModels> = {
    resolveSaved: async (modelId, purpose) => {
      resolutions.push([modelId, purpose]);
      return MODEL_ROUTE;
    },
    generateTextFromImage: async (_connection, request) => {
      requests.push(request);
      return JSON.stringify({ text: "first line" });
    },
  };
  const binding = bindingOf({ modelIds: ["m-vision"] });
  const live = services({ models });

  expect(await aiOcrChannel.readiness(binding, live)).toEqual({ ready: true });
  expect(await aiOcrChannel.execute(binding, { png: PNG }, live)).toEqual({
    status: "recognized",
    text: "first line",
  });
  expect(resolutions).toEqual([
    ["m-vision", "image"],
    ["m-vision", "image"],
  ]);
  expect(requests[0]!.modelId).toBe("gpt-4.1");
  expect(requests[0]!.image).toEqual({
    mimeType: "image/png",
    base64: Buffer.from(PNG).toString("base64"),
  });
});

test("ocr channel: AI reports an ineligible model, an unreadable answer, and a timeout", async () => {
  const ineligible = services({
    models: { resolveSaved: async () => ({ ok: false, reason: "not image-capable" }) },
  });
  const binding = bindingOf({ modelIds: ["m-vision"] });
  expect(await aiOcrChannel.readiness(binding, ineligible)).toEqual({
    ready: false,
    reason: "not image-capable",
  });
  expect(await aiOcrChannel.execute(binding, { png: PNG }, ineligible)).toEqual({
    status: "unavailable",
    reason: "not image-capable",
  });

  const prose = services({
    models: {
      resolveSaved: async () => MODEL_ROUTE,
      generateTextFromImage: async () => "Here is the text: first line",
    },
  });
  expect(await aiOcrChannel.execute(binding, { png: PNG }, prose)).toEqual({
    status: "failed",
    failure: "malformed_answer",
  });

  const blankModel = bindingOf({ modelIds: [] });
  expect(await aiOcrChannel.readiness(blankModel, prose)).toEqual({
    ready: false,
    reason: t("settings.ocr.error.modelIdBlank"),
  });

  const timedOut = services({
    models: {
      resolveSaved: async () => MODEL_ROUTE,
      generateTextFromImage: async () => {
        throw new ProviderProtocolError("timeout", "slow");
      },
    },
  });
  expect(await aiOcrChannel.execute(binding, { png: PNG }, timedOut)).toEqual({
    status: "failed",
    failure: "timeout",
  });
});

test("ocr channel: AI skips an unavailable model and retries only transient failures", async () => {
  const attempts: string[] = [];
  const routeFor = async (modelId: string) => {
    if (modelId === "m-gone") return { ok: false as const, reason: "deleted" };
    return { ...MODEL_ROUTE, modelId, modelKey: `key-${modelId}` };
  };

  const skipped = services({
    models: {
      resolveSaved: routeFor,
      generateTextFromImage: async (_connection, request) => {
        attempts.push(request.modelId);
        return JSON.stringify({ text: "first line" });
      },
    },
  });
  expect(
    await aiOcrChannel.execute(
      bindingOf({ modelIds: ["m-gone", "m-vision"] }),
      { png: PNG },
      skipped,
    ),
  ).toEqual({ status: "recognized", text: "first line" });
  expect(attempts).toEqual(["key-m-vision"]);

  attempts.length = 0;
  const rateLimited = services({
    models: {
      resolveSaved: routeFor,
      generateTextFromImage: async (_connection, request) => {
        attempts.push(request.modelId);
        if (request.modelId === "key-m-1") {
          throw new ProviderProtocolError("rate_limited", "429", 429);
        }
        return JSON.stringify({ text: "second model" });
      },
    },
  });
  expect(
    await aiOcrChannel.execute(bindingOf({ modelIds: ["m-1", "m-2"] }), { png: PNG }, rateLimited),
  ).toEqual({ status: "recognized", text: "second model" });
  expect(attempts).toEqual(["key-m-1", "key-m-2"]);

  attempts.length = 0;
  const denied = services({
    models: {
      resolveSaved: routeFor,
      generateTextFromImage: async (_connection, request) => {
        attempts.push(request.modelId);
        throw new ProviderProtocolError("auth", "bad key", 401);
      },
    },
  });
  expect(
    await aiOcrChannel.execute(bindingOf({ modelIds: ["m-1", "m-2"] }), { png: PNG }, denied),
  ).toEqual({ status: "failed", failure: "failed" });
  expect(attempts).toEqual(["key-m-1"]);
});

test("ocr channel: failureKey maps every vendor failure code", () => {
  const baidu: Record<string, string> = {
    invalid_image: "ocr.failure.invalidImage",
    image_too_small: "ocr.failure.imageTooSmall",
    image_too_large: "ocr.failure.imageTooLarge",
    credentials: "ocr.failure.baiduCredentials",
    rate_limited: "ocr.failure.baiduLater",
    quota: "ocr.failure.baiduQuota",
    malformed: "ocr.failure.baiduResponse",
    service: "ocr.failure.failed",
    timeout: "ocr.failure.timeout",
  };
  for (const [code, key] of Object.entries(baidu)) {
    expect(baiduOcrChannel.failureKey(code)).toBe(key);
  }
  expect(baiduOcrChannel.failureKey("mystery")).toBeNull();

  const google: Record<string, string> = {
    image_too_large: "ocr.failure.imageTooLarge",
    setup: "ocr.failure.googleSetup",
    quota: "ocr.failure.googleQuota",
    malformed: "ocr.failure.googleResponse",
    service: "ocr.failure.googleFailed",
    timeout: "ocr.failure.timeout",
  };
  for (const [code, key] of Object.entries(google)) {
    expect(googleCloudOcrChannel.failureKey(code)).toBe(key);
  }
  expect(googleCloudOcrChannel.failureKey("mystery")).toBeNull();

  expect(aiOcrChannel.failureKey("malformed_answer")).toBe("ocr.failure.malformedAnswer");
  expect(aiOcrChannel.failureKey("timeout")).toBe("ocr.failure.timeout");
  expect(aiOcrChannel.failureKey("failed")).toBe("ocr.failure.failed");
  expect(aiOcrChannel.failureKey("mystery")).toBeNull();
});

test("ocr channel: describe names the saved configuration", () => {
  expect(baiduOcrChannel.describe(bindingOf({ operation: "accurate_basic" as const }))).toBe(
    t("settings.ocr.operation.accurate_basic"),
  );
  expect(googleCloudOcrChannel.describe(bindingOf({}))).toBe(t("settings.ocr.configured"));
  expect(aiOcrChannel.describe(bindingOf({ modelIds: ["m-vision"] }))).toBe("m-vision");
  expect(
    aiOcrChannel.describe(bindingOf({ modelIds: ["m-vision"] }), {
      resolveModelBinding: () => ({ ok: true, label: "OpenAI Main · gpt-4.1" }),
    }),
  ).toBe("OpenAI Main · gpt-4.1");
  expect(
    aiOcrChannel.describe(bindingOf({ modelIds: ["m-removed"] }), {
      resolveModelBinding: () => ({
        ok: false,
        reason: "deleted",
        label: t("presets.model.unavailableLabel"),
      }),
    }),
  ).toBe(t("presets.model.unavailableLabel"));
  expect(aiOcrChannel.describe(bindingOf({ modelIds: [] }))).toBe(t("settings.ocr.notConfigured"));
});

test("ocr channel: forwards resolved channel maxTokens to image generation", async () => {
  const seenMaxTokens: Array<number | null | undefined> = [];
  const live = services({
    models: {
      resolveSaved: async () => ({
        ...MODEL_ROUTE,
        ok: true,
        maxTokens: 65_536,
      }),
      generateTextFromImage: async (_connection, request) => {
        seenMaxTokens.push(request.maxOutputTokens);
        return JSON.stringify({ text: "hello" });
      },
    },
  });

  expect(
    await aiOcrChannel.execute(bindingOf({ modelIds: ["m-vision"] }), { png: PNG }, live),
  ).toEqual({
    status: "recognized",
    text: "hello",
  });
  expect(seenMaxTokens).toEqual([65_536]);
});

test("ocr channel: parses, sanitizes, and forwards per-model thinking levels across fallback", async () => {
  expect(
    aiOcrChannel.config.parse({
      modelIds: ["m-vision", "m-backup"],
      thinkingLevelsByModelId: { "m-vision": "high", "m-backup": "minimal", "m-orphan": "low" },
    }),
  ).toEqual({
    modelIds: ["m-vision", "m-backup"],
    thinkingLevelsByModelId: { "m-vision": "high", "m-backup": "minimal" },
  });
  expect(
    aiOcrChannel.config.parse({
      modelIds: ["m-vision"],
      thinkingLevelsByModelId: { "m-orphan": "low" },
    }),
  ).toEqual({ modelIds: ["m-vision"] });
  expect(
    aiOcrChannel.config.parse({
      modelIds: ["m-vision"],
      thinkingLevelsByModelId: { "m-vision": "bad" },
    }),
  ).toBeNull();

  const sanitized = aiOcrChannel.sanitizeForSave!({
    config: {
      modelIds: ["m-vision", "m-backup"],
      thinkingLevelsByModelId: { "m-vision": "max", "m-backup": "low" },
    },
    credentialDraft: {},
    savedBinding: bindingOf({ modelIds: [] }),
    credentialReadable: false,
    resolveModelThinkingLevels: (modelId) =>
      modelId === "m-vision"
        ? { known: true, levels: ["low", "high"] }
        : { known: true, levels: ["low", "high"] },
  });
  expect(sanitized).toEqual({
    modelIds: ["m-vision", "m-backup"],
    thinkingLevelsByModelId: { "m-backup": "low" },
  });

  const makeFacts = (levels: readonly ("off" | "low" | "medium" | "high")[]): ModelFacts => ({
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: null,
    maxTokens: null,
    reasoning: levels.length > 0,
    thinkingLevels: [...levels],
    thinkingLevelMap: null,
  });

  const seen: Array<{ modelId: string; thinkingLevel: string | undefined }> = [];
  const live = services({
    models: {
      resolveSaved: async (modelId) => ({
        ...MODEL_ROUTE,
        ok: true,
        modelId,
        modelKey: `key-${modelId}`,
        facts: modelId === "m-vision" ? makeFacts(["low"]) : makeFacts(["medium", "high"]),
      }),
      generateTextFromImage: async (_connection, request) => {
        seen.push({ modelId: request.modelId, thinkingLevel: request.thinkingLevel });
        if (request.modelId === "key-m-vision") {
          throw new ProviderProtocolError("timeout", "slow");
        }
        return JSON.stringify({ text: "recognized line" });
      },
    },
  });

  expect(
    await aiOcrChannel.execute(
      bindingOf({
        modelIds: ["m-vision", "m-backup"],
        thinkingLevelsByModelId: { "m-vision": "high", "m-backup": "medium" },
      }),
      { png: PNG },
      live,
    ),
  ).toEqual({ status: "recognized", text: "recognized line" });
  expect(seen).toEqual([
    { modelId: "key-m-vision", thinkingLevel: undefined },
    { modelId: "key-m-backup", thinkingLevel: "medium" },
  ]);
});

test("PaddleOCR keeps the line rectangles only for image translation", async () => {
  const line = { text: "Local", left: 12, top: 20, width: 42, height: 18 };
  const channel = createPaddleOcrChannel({
    currentOs: () => "windows",
    native: fakePaddleNative({
      modelReady: async () => true,
      recognize: async () => ({ status: "recognized", text: line.text, lines: [line] }),
    }),
  });
  const binding = bindingOf({ modelRevision: PADDLE_OCR_MODEL_REVISION });
  expect(await channel.execute(binding, { png: PNG, layout: true }, services())).toEqual({
    status: "recognized_layout",
    text: line.text,
    lines: [{ ...line, id: "0" }],
  });
  expect(await channel.execute(binding, { png: PNG }, services())).toEqual({
    status: "recognized",
    text: line.text,
  });
});

function fakePaddleNative(overrides: Partial<PaddleOcrNativePort> = {}): PaddleOcrNativePort {
  return {
    runtimeAvailable: () => true,
    modelAssets: () => [],
    modelReady: async () => true,
    appendModelChunk: async () => {},
    finishModelAsset: async () => {},
    publishModelDownload: async () => {},
    cleanModelDownload: async () => {},
    openModelFolder: () => true,
    removeModel: async () => {},
    recognize: async () => ({ status: "recognized", text: "Local OCR line" }),
    ...overrides,
  };
}

test("ocr channel: PaddleOCR checks readiness, maps outcomes, and discards late cancelled results", async () => {
  const configured = bindingOf({ modelRevision: PADDLE_OCR_MODEL_REVISION });
  const unconfigured = bindingOf({ modelRevision: null });

  let ready = false;
  let releaseRecognize!: (value: { status: "recognized" | "noText"; text?: string }) => void;
  let recognizeCalls = 0;

  const channel = createPaddleOcrChannel({
    currentOs: () => "windows",
    native: fakePaddleNative({
      modelReady: async () => ready,
      recognize: async () => {
        recognizeCalls += 1;
        return await new Promise((resolve) => {
          releaseRecognize = resolve;
        });
      },
    }),
  });

  expect(await channel.readiness(unconfigured, services())).toEqual({
    ready: false,
    reason: t("ocr.failure.unconfigured"),
  });
  expect(await channel.readiness(configured, services())).toEqual({
    ready: false,
    reason: t("ocr.failure.paddleUnavailable"),
  });

  ready = true;
  expect(await channel.readiness(configured, services())).toEqual({ ready: true });

  // A host without ONNX Runtime reports unsupported without running native OCR.
  const noRuntime = createPaddleOcrChannel({
    currentOs: () => "macos",
    native: fakePaddleNative({ runtimeAvailable: () => false }),
  });
  expect(await noRuntime.readiness(configured, services())).toEqual({
    ready: false,
    reason: t("ocr.failure.paddleUnsupported"),
  });

  // Linux never runs local OCR.
  const linux = createPaddleOcrChannel({
    currentOs: () => "linux",
    native: fakePaddleNative(),
  });
  expect(await linux.readiness(configured, services())).toEqual({
    ready: false,
    reason: t("ocr.failure.paddleUnsupported"),
  });

  // macOS has the runtime, so it runs native OCR.
  let macRecognized = 0;
  const macChannel = createPaddleOcrChannel({
    currentOs: () => "macos",
    native: fakePaddleNative({
      modelReady: async () => true,
      recognize: async () => {
        macRecognized += 1;
        return { status: "recognized", text: "macOS text" };
      },
    }),
  });
  expect(await macChannel.readiness(configured, services())).toEqual({ ready: true });
  expect(await macChannel.execute(configured, { png: PNG }, services())).toEqual({
    status: "recognized",
    text: "macOS text",
  });
  expect(macRecognized).toBe(1);

  // Cancel aborts caller immediately, blocks concurrent overlap with busy, discards late text, then recovers.
  const abort = new AbortController();
  const cancelledCall = channel.execute(configured, { png: PNG, signal: abort.signal }, services());
  for (let i = 0; i < 10 && recognizeCalls < 1; i += 1) {
    await Promise.resolve();
  }
  expect(recognizeCalls).toBe(1);
  abort.abort();
  expect(await cancelledCall).toEqual({ status: "cancelled" });

  expect(await channel.execute(configured, { png: PNG }, services())).toEqual({
    status: "failed",
    failure: "busy",
  });
  expect(recognizeCalls).toBe(1);

  releaseRecognize({ status: "recognized", text: "Late text should be discarded" });
  await Promise.resolve();
  await Promise.resolve();

  const nextCall = channel.execute(configured, { png: PNG }, services());
  for (let i = 0; i < 10 && recognizeCalls < 2; i += 1) {
    await Promise.resolve();
  }
  expect(recognizeCalls).toBe(2);
  releaseRecognize({ status: "recognized", text: "Fresh local text" });
  expect(await nextCall).toEqual({ status: "recognized", text: "Fresh local text" });

  expect(channel.failureKey("invalid_image")).toBe("ocr.failure.invalidImage");
  expect(channel.failureKey("timeout")).toBe("ocr.failure.timeout");
  expect(channel.failureKey("busy")).toBe("ocr.failure.paddleBusy");
  expect(channel.failureKey("failed")).toBe("ocr.failure.paddleFailed");
});
