import type { Api, Model } from "@earendil-works/pi-ai";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import { createProvider } from "@earendil-works/pi-ai/models";
import { expect, open, test } from "nsh/test";
import { t } from "nsh/i18n";
import { createAiClient } from "../../../src/modules/ai/runtime/client";
import { createJsonHttpClient } from "../../../src/modules/ai/runtime/http";
import { createAiRegistry } from "../../../src/modules/ai/runtime/registry";
import type { FetchLike } from "../../../src/services/http";
import { ProviderProtocolError } from "../../../src/modules/ai/contracts/errors";
import { aiRegistry } from "../../../src/modules/ai/runtime/registry";
import { initializeAiModules } from "../../../src/app/ai-setup";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";
import { makeChannel, makeModel, makeSeedStorage } from "../models/__tests__/fixtures";
import type { SavedModelRequestResolution } from "../../../src/modules/ai/runtime/client";
import {
  googleCloudCredentialStorageKey,
  PRESETS_STORAGE_KEY,
} from "../../../src/features/presets/store";
import { getLanguageLabel } from "../../../src/framework/languages";
import type { AiPresetEngine, TranslationPreset } from "../../../src/features/presets/types";
import { resolvePresetTemplate } from "../../../src/modules/translation/execute";
import type { TranslateWithPresetOptions } from "../../../src/modules/translation/types";
import { translateWithPreset } from "../../../src/features/presets/translate";

initializeAiModules();

function makePreset(overrides: Partial<TranslationPreset> = {}): TranslationPreset {
  return {
    id: "preset-1",
    name: "Default EN to ZH",
    enabled: true,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds: ["model-uuid-1"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate:
            "Translate from {{source_language}} to {{target_language}}. Preserve formatting.",
          userTemplate: "Text:\n{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
    ...overrides,
  };
}

function aiEngineOf(preset: TranslationPreset): AiPresetEngine {
  if (preset.engine.kind !== "ai") throw new Error("expected an AI preset");
  return preset.engine;
}

function makeReadyResolution(modelId: string, modelKey: string): SavedModelRequestResolution {
  return {
    ok: true,
    modelId,
    modelKey,
    connection: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: "https://api.openai.com/v1",
      credential: "sk-test",
    },
  };
}

test("preset translation: saved preset sends exact prompt, leaves braces literal, and uses model key", async () => {
  const channel = makeChannel({
    id: "ch-1",
    presetId: "openai",
    defaultApi: "openai-completions",
    baseUrl: null,
    hasCredential: true,
    enabled: true,
  });
  const model = makeModel({
    id: "uuid-model-1",
    providerId: "ch-1",
    modelKey: "gpt-4.1-mini",
    maxTokens: 256,
    enabled: true,
  });
  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["uuid-model-1"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "From {{source_language}} to {{target_language}}",
          userTemplate: "Translate: {{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });

  const seed = makeSeedStorage({
    channels: [channel],
    models: [model],
    credentials: { "ch-1": "sk-real-secret" },
  });
  seed[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });

  const app = await open("./__tests__/translate-app.tsx", {
    platform: "windows",
    storage: seed,
    network: {
      "POST https://api.openai.com/v1/chat/completions": {
        status: 200,
        body: {
          choices: [{ message: { content: "你好 {{target_language}}" } }],
        },
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(app.texts()[0]).toBe("done");

  const outcome = JSON.parse(app.texts()[1]!);
  expect(outcome).toEqual({
    status: "success",
    text: "你好 {{target_language}}",
    modelId: "uuid-model-1",
    templateId: "tpl-default",
  });

  const requests = app.requests();
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
  expect(requests[0]!.headers?.authorization).toBe("Bearer sk-real-secret");
  const body = JSON.parse(requests[0]!.body ?? "{}") as {
    model: string;
    temperature?: number;
    max_completion_tokens?: number;
    messages: Array<{ role: string; content: string }>;
  };
  expect(body.model).toBe("gpt-4.1-mini");
  expect(body.temperature).toBeUndefined();
  expect(body.max_completion_tokens).toBe(256);
  expect(body.messages).toEqual([
    {
      role: "system",
      content: `From ${getLanguageLabel("en")} to ${getLanguageLabel("zh")}`,
    },
    {
      role: "user",
      content: "Translate: Hello {{target_language}}",
    },
  ]);
});

test("preset translation: renders the caller's resolved pair and uses its model key", async () => {
  const captured: Array<{ system: string; user: string; modelId: string }> = [];
  const preset = makePreset();

  const result = await translateWithPreset(
    {
      preset,
      sourceText: "Bonjour $& {{text}}",
      sourceLanguage: "ja",
      targetLanguage: "de",
    },
    {
      resolveModelRequest: async (id) => makeReadyResolution(id, "gpt-4.1"),
      streamText: async (_conn, req, options) => {
        captured.push({ system: req.system, user: req.user, modelId: req.modelId });
        options.onText("こんにちは");
        return "こんにちは";
      },
    },
  );

  expect(result).toEqual({
    status: "success",
    text: "こんにちは",
    modelId: "model-uuid-1",
    templateId: "tpl-default",
  });
  expect(captured).toHaveLength(1);
  expect(captured[0]!.modelId).toBe("gpt-4.1");
  expect(captured[0]!.system).toContain(getLanguageLabel("ja"));
  expect(captured[0]!.system).toContain(getLanguageLabel("de"));
  expect(captured[0]!.user).toBe("Text:\nBonjour $& {{text}}");
});

test("preset translation: streams partial text without reasoning fields", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const partials: string[] = [];

  const result = await translateWithPreset(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: async (id) => makeReadyResolution(id, "gpt-4.1"),
      onText: (text) => partials.push(text),
      streamText: async (_conn, req, options) => {
        requests.push({ modelId: req.modelId, temperature: req.temperature });
        options.onText("你");
        options.onText("你好");
        return "你好";
      },
    },
  );

  expect(result).toEqual({
    status: "success",
    text: "你好",
    modelId: "model-uuid-1",
    templateId: "tpl-default",
  });
  expect(partials).toEqual(["你", "你好"]);
  expect(requests).toEqual([{ modelId: "gpt-4.1", temperature: undefined }]);
});

test("preset translation: rejects blank input, disabled preset, and missing template without a request", async () => {
  let calls = 0;
  const deps: TranslateWithPresetOptions = {
    resolveModelRequest: async (id: string) => {
      calls += 1;
      return makeReadyResolution(id, "gpt-4.1");
    },
    streamText: async (_conn, _req, options) => {
      calls += 1;
      options.onText("unexpected");
      return "unexpected";
    },
  };

  const blankRes = await translateWithPreset(
    { preset: makePreset(), sourceText: "   \n\t  ", sourceLanguage: "en", targetLanguage: "zh" },
    deps,
  );
  expect(blankRes).toEqual({
    status: "failed",
    error: { kind: "input", message: t("quickTranslate.error.blankInput") },
  });

  const disabledRes = await translateWithPreset(
    {
      preset: makePreset({ enabled: false }),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    deps,
  );
  expect(disabledRes).toEqual({
    status: "failed",
    error: { kind: "preset", message: t("quickTranslate.error.presetDisabled") },
  });

  const badTemplatePreset = makePreset();
  aiEngineOf(badTemplatePreset).defaultTemplateId = "missing-template";
  const missingTemplateRes = await translateWithPreset(
    { preset: badTemplatePreset, sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    deps,
  );
  expect(missingTemplateRes).toEqual({
    status: "failed",
    error: { kind: "preset", message: t("quickTranslate.error.missingTemplate") },
  });

  expect(calls).toBe(0);
});

test("preset translation: resolveSavedModelRequest skips disabled, missing, non-text, unsupported, and unconfirmed HTTP", async () => {
  const chDisabled = makeChannel({ id: "ch-dis", enabled: false });
  const chOk = makeChannel({
    id: "ch-ok",
    presetId: "openai",
    defaultApi: "openai-completions",
    enabled: true,
  });
  const chBadProtocol = makeChannel({
    id: "ch-bad",
    presetId: "anthropic",
    defaultApi: "openai-completions",
    enabled: true,
  });
  const chHttpUnconfirmed = makeChannel({
    id: "ch-http-no",
    presetId: "custom",
    defaultApi: "openai-completions",
    baseUrl: "http://proxy.example.com/v1",
    insecureHttpConfirmedAt: null,
    enabled: true,
  });
  const chHttpConfirmed = makeChannel({
    id: "ch-http-yes",
    presetId: "custom",
    defaultApi: "openai-completions",
    baseUrl: "http://proxy.example.com/v1",
    insecureHttpConfirmedAt: "2026-11-19T00:00:00.000Z",
    enabled: true,
  });

  const models = [
    makeModel({ id: "m-ch-dis", providerId: "ch-dis", modelKey: "k1", enabled: true }),
    makeModel({ id: "m-dis", providerId: "ch-ok", modelKey: "k2", enabled: false }),
    makeModel({
      id: "m-miss",
      providerId: "ch-ok",
      modelKey: "k3",
      enabled: true,
      syncStatus: "missing",
    }),
    makeModel({
      id: "m-nontext",
      providerId: "ch-ok",
      modelKey: "k4",
      enabled: true,
      capabilities: { text: false, image: true, pdf: false, video: false },
    }),
    makeModel({ id: "m-badproto", providerId: "ch-bad", modelKey: "k5", enabled: true }),
    makeModel({ id: "m-http-no", providerId: "ch-http-no", modelKey: "k6", enabled: true }),
    makeModel({
      id: "m-http-yes",
      providerId: "ch-http-yes",
      modelKey: "k-http-ok",
      enabled: true,
    }),
  ];

  const seed = makeSeedStorage({
    channels: [chDisabled, chOk, chBadProtocol, chHttpUnconfirmed, chHttpConfirmed],
    models,
    credentials: {
      "ch-http-no": "sk-should-not-send",
      "ch-http-yes": "sk-http-ok",
    },
  });

  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: [
        "m-deleted",
        "m-ch-dis",
        "m-dis",
        "m-miss",
        "m-nontext",
        "m-badproto",
        "m-http-no",
        "m-http-yes",
      ],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "{{source_language}}->{{target_language}}",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });
  seed[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });

  const app = await open("./__tests__/translate-app.tsx", {
    platform: "windows",
    storage: seed,
    network: {
      "POST http://proxy.example.com/v1/chat/completions": {
        status: 200,
        body: { choices: [{ message: { content: "已翻译" } }] },
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  const outcome = JSON.parse(app.texts()[1]!);
  expect(outcome).toEqual({
    status: "success",
    text: "已翻译",
    modelId: "m-http-yes",
    templateId: "tpl-default",
  });
  const requests = app.requests();
  expect(requests).toHaveLength(1);
  expect(requests[0]!.headers?.authorization).toBe("Bearer sk-http-ok");
});

test("preset translation: follows fallback chain unavailable -> 429 -> success and stops on 401 and abort", async () => {
  const attempted: string[] = [];
  const presetChain = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["m-unavail", "m-429", "m-ok"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "{{source_language}}->{{target_language}}",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });

  const chainRes = await translateWithPreset(
    { preset: presetChain, sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: async (id) => {
        if (id === "m-unavail") {
          return { ok: false, reason: t("presets.model.reasonModelDisabled") };
        }
        return makeReadyResolution(id, `key-${id}`);
      },
      streamText: async (_conn, req, options) => {
        attempted.push(req.modelId);
        if (req.modelId === "key-m-429") {
          throw new ProviderProtocolError(
            "rate_limited",
            t("protocol.error.rateLimited", { status: 429 }),
            429,
          );
        }
        options.onText("Salut");
        return "Salut";
      },
    },
  );

  expect(chainRes).toEqual({
    status: "success",
    text: "Salut",
    modelId: "m-ok",
    templateId: "tpl-default",
  });
  expect(attempted).toEqual(["key-m-429", "key-m-ok"]);

  const authAttempted: string[] = [];
  const authRes = await translateWithPreset(
    { preset: presetChain, sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: async (id) => makeReadyResolution(id, `key-${id}`),
      streamText: async (_conn, req) => {
        authAttempted.push(req.modelId);
        throw new ProviderProtocolError("auth", t("protocol.error.auth", { status: 401 }), 401);
      },
    },
  );
  expect(authRes).toEqual({
    status: "failed",
    error: {
      kind: "provider",
      code: "auth",
      message: t("protocol.error.auth", { status: 401 }),
    },
  });
  expect(authAttempted).toEqual(["key-m-unavail"]);

  const controller = new AbortController();
  const abortAttempted: string[] = [];
  const abortedRes = await translateWithPreset(
    { preset: presetChain, sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      signal: controller.signal,
      resolveModelRequest: async (id) => makeReadyResolution(id, `key-${id}`),
      streamText: async (_conn, req) => {
        abortAttempted.push(req.modelId);
        controller.abort();
        throw new ProviderProtocolError("cancelled", t("protocol.error.cancelled"));
      },
    },
  );
  expect(abortedRes).toEqual({ status: "cancelled" });
  expect(abortAttempted).toEqual(["key-m-unavail"]);
  expect(aiRegistry.listProviders().length).toBeGreaterThan(0);
});

test("preset translation: returns localized actionable failure when all chain models fail", async () => {
  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["m-timeout", "m-500"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "{{source_language}}->{{target_language}}",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });

  const res = await translateWithPreset(
    { preset, sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: async (id) => makeReadyResolution(id, `key-${id}`),
      streamText: async (_conn, req) => {
        if (req.modelId === "key-m-timeout") {
          throw new ProviderProtocolError("timeout", t("protocol.error.timeout"));
        }
        throw new ProviderProtocolError("server", t("protocol.error.server", { status: 503 }), 503);
      },
    },
  );

  expect(res.status).toBe("failed");
  if (res.status === "failed") {
    expect(res.error).toMatchObject({ kind: "provider", code: "server" });
    expect(res.error.message).toContain(t("protocol.error.server", { status: 503 }));
  }
});

test("template override: executes non-default template verbatim without cross-template leaks and resolves removed override safely", async () => {
  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["model-uuid-1"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "Default {{source_language}}->{{target_language}}",
          userTemplate: "Default: {{text}}",
        },
        {
          id: "tpl-formal",
          name: "Formal",
          systemTemplate: "Formal {{source_language}} to {{target_language}}",
          userTemplate: "FormalText:\n{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });

  const resolvedOverride = resolvePresetTemplate(preset, "tpl-formal");
  expect(resolvedOverride).toMatchObject({
    fellBackToDefault: false,
    template: { id: "tpl-formal" },
  });
  const resolvedFallback = resolvePresetTemplate(preset, "tpl-deleted");
  expect(resolvedFallback).toMatchObject({
    fellBackToDefault: true,
    template: { id: "tpl-default" },
  });

  let capturedSystem = "";
  let capturedUser = "";
  const outcome = await translateWithPreset(
    {
      preset,
      sourceText: "Keep {{target_language}} literal",
      sourceLanguage: "en",
      targetLanguage: "ja",
      templateId: "tpl-formal",
    },
    {
      resolveModelRequest: async (id) => makeReadyResolution(id, "gpt-4o"),
      streamText: async (_conn, req, options) => {
        capturedSystem = req.system;
        capturedUser = req.user;
        options.onText("Keigo result");
        return "Keigo result";
      },
    },
  );

  expect(outcome).toEqual({
    status: "success",
    text: "Keigo result",
    modelId: "model-uuid-1",
    templateId: "tpl-formal",
  });
  expect(capturedSystem).toBe(`Formal ${getLanguageLabel("en")} to ${getLanguageLabel("ja")}`);
  expect(capturedUser).toBe("FormalText:\nKeep {{target_language}} literal");
});

function makeDeepLPreset(overrides: Partial<TranslationPreset> = {}): TranslationPreset {
  return {
    id: "preset-deepl",
    name: "DeepL Preset",
    enabled: true,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:00:00.000Z",
    engine: { kind: "deepl", credentialRef: "deepl-ref-1" },
    ...overrides,
  };
}

function makeGoogleCloudPreset(overrides: Partial<TranslationPreset> = {}): TranslationPreset {
  return {
    id: "preset-google",
    name: "Google Cloud Preset",
    enabled: true,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:00:00.000Z",
    engine: { kind: "google-cloud", credentialRef: "google-ref-1" },
    ...overrides,
  };
}

const GOOGLE_TRANSLATE_REQUEST = "POST https://translation.googleapis.com/language/translate/v2";

test("Google Cloud preset: uses the stored key and supplied pair without AI work or streaming", async () => {
  const seed = makeSeedStorage({
    extra: {
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [makeGoogleCloudPreset()],
      }),
      [googleCloudCredentialStorageKey("google-ref-1")]: "test-google-key",
    },
  });

  const app = await open("./__tests__/translate-app.tsx", {
    platform: "windows",
    storage: seed,
    network: {
      [GOOGLE_TRANSLATE_REQUEST]: {
        status: 200,
        body: { data: { translations: [{ translatedText: "你好 {{target_language}}" }] } },
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(app.texts()[0]).toBe("done");
  expect(JSON.parse(app.texts()[1]!)).toEqual({
    status: "success",
    text: "你好 {{target_language}}",
    modelId: null,
    templateId: null,
  });

  const requests = app.requests();
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://translation.googleapis.com/language/translate/v2");
  expect(requests[0]!.headers?.["x-goog-api-key"]).toBe("test-google-key");
  expect(JSON.parse(requests[0]!.body!)).toEqual({
    q: ["Hello {{target_language}}"],
    source: "en",
    target: "zh-CN",
    format: "text",
  });
});

test("Google Cloud preset: reports a missing key and can cancel a pending key read", async () => {
  let calls = 0;
  const translate = async () => {
    calls += 1;
    return "unexpected";
  };

  const missing = await translateWithPreset(
    {
      preset: makeGoogleCloudPreset(),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    { readGoogleCloudCredential: async () => null, googleCloudTranslate: translate },
  );
  expect(missing).toEqual({
    status: "failed",
    error: { kind: "credential", message: t("googleCloud.error.missingKey") },
  });

  let releaseKey!: (key: string | null) => void;
  const keyRead = new Promise<string | null>((resolve) => {
    releaseKey = resolve;
  });
  const controller = new AbortController();
  const call = translateWithPreset(
    {
      preset: makeGoogleCloudPreset(),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    {
      signal: controller.signal,
      readGoogleCloudCredential: () => keyRead,
      googleCloudTranslate: translate,
    },
  );
  controller.abort();
  releaseKey("test-google-key");
  expect(await call).toEqual({ status: "cancelled" });
  expect(calls).toBe(0);
});

test("Google Cloud preset: records the source characters after a successful translation", async () => {
  const recorded: Array<{ presetId: string; characters: number }> = [];
  const recordGoogleCloudUsage = (presetId: string, characters: number) => {
    recorded.push({ presetId, characters });
  };

  const result = await translateWithPreset(
    {
      preset: makeGoogleCloudPreset(),
      sourceText: "Hello 😀",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    {
      readGoogleCloudCredential: async () => "test-google-key",
      googleCloudTranslate: async () => "你好 😀",
      recordGoogleCloudUsage,
    },
  );
  expect(result).toEqual({
    status: "success",
    text: "你好 😀",
    modelId: null,
    templateId: null,
  });
  expect(recorded).toEqual([{ presetId: "preset-google", characters: 7 }]);

  // A failed request bills nothing, so it is not recorded.
  const failed = await translateWithPreset(
    {
      preset: makeGoogleCloudPreset(),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    {
      readGoogleCloudCredential: async () => "test-google-key",
      googleCloudTranslate: async () => {
        throw new ProviderProtocolError("server", "upstream down");
      },
      recordGoogleCloudUsage,
    },
  );
  expect(failed).toEqual({
    status: "failed",
    error: { kind: "provider", code: "server", message: "upstream down" },
  });
  expect(recorded).toHaveLength(1);

  // A recorder failure never turns a delivered translation into an error.
  const brokenRecorder = await translateWithPreset(
    {
      preset: makeGoogleCloudPreset(),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    {
      readGoogleCloudCredential: async () => "test-google-key",
      googleCloudTranslate: async () => "你好",
      recordGoogleCloudUsage: async () => {
        throw new Error("storage unavailable");
      },
    },
  );
  expect(brokenRecorder).toEqual({
    status: "success",
    text: "你好",
    modelId: null,
    templateId: null,
  });
});

test("DeepL preset: uses the supplied pair and stored key without AI work or streaming", async () => {
  const calls: Array<{
    apiKey: string;
    text: string;
    sourceLanguage: string;
    targetLanguage: string;
  }> = [];
  let modelLookups = 0;
  let streams = 0;

  const result = await translateWithPreset(
    {
      preset: makeDeepLPreset(),
      sourceText: "Good morning\nTeam",
      sourceLanguage: "en",
      targetLanguage: "zh",
      // A stale AI template override is ignored for a DeepL preset.
      templateId: "tpl-old",
    },
    {
      readDeepLCredential: async (presetId) =>
        presetId === "preset-deepl" ? "deepl-key:fx" : null,
      deepLTranslate: async (input) => {
        calls.push({
          apiKey: input.apiKey,
          text: input.text,
          sourceLanguage: input.sourceLanguage,
          targetLanguage: input.targetLanguage,
        });
        return "早上好\n团队";
      },
      resolveModelRequest: async () => {
        modelLookups += 1;
        throw new Error("must not resolve an AI model");
      },
      streamText: async () => {
        streams += 1;
        throw new Error("must not stream");
      },
      onText: () => {
        streams += 1;
      },
    },
  );

  expect(result).toEqual({
    status: "success",
    text: "早上好\n团队",
    modelId: null,
    templateId: null,
  });
  expect(calls).toEqual([
    {
      apiKey: "deepl-key:fx",
      text: "Good morning\nTeam",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
  ]);
  expect(modelLookups).toBe(0);
  expect(streams).toBe(0);
});

test("DeepL preset: reports a missing or unreadable key without calling DeepL", async () => {
  let calls = 0;
  const translate = async () => {
    calls += 1;
    return "unexpected";
  };

  const missing = await translateWithPreset(
    { preset: makeDeepLPreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "de" },
    { readDeepLCredential: async () => null, deepLTranslate: translate },
  );
  expect(missing).toEqual({
    status: "failed",
    error: { kind: "credential", message: t("deepl.error.missingKey") },
  });

  const unreadable = await translateWithPreset(
    { preset: makeDeepLPreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "de" },
    {
      readDeepLCredential: async () => {
        throw new Error("Preset storage read failed.");
      },
      deepLTranslate: translate,
    },
  );
  expect(unreadable).toEqual({
    status: "failed",
    error: { kind: "credential", message: "Preset storage read failed." },
  });
  expect(calls).toBe(0);
});

test("DeepL preset: keeps localized provider failures and cancellation without retrying", async () => {
  const rateLimited = await translateWithPreset(
    { preset: makeDeepLPreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "de" },
    {
      readDeepLCredential: async () => "deepl-key",
      deepLTranslate: async () => {
        throw new ProviderProtocolError("rate_limited", t("deepl.error.rateLimited"), 429);
      },
    },
  );
  expect(rateLimited).toEqual({
    status: "failed",
    error: { kind: "provider", code: "rate_limited", message: t("deepl.error.rateLimited") },
  });

  const controller = new AbortController();
  const cancelled = await translateWithPreset(
    { preset: makeDeepLPreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "de" },
    {
      signal: controller.signal,
      readDeepLCredential: async () => "deepl-key",
      deepLTranslate: async () => {
        controller.abort();
        throw new ProviderProtocolError("cancelled", t("protocol.error.cancelled"));
      },
    },
  );
  expect(cancelled).toEqual({ status: "cancelled" });
});

test("DeepL preset: rejects disabled, blank, and aborted actions before reading the key", async () => {
  let reads = 0;
  const readDeepLCredential = async () => {
    reads += 1;
    return "deepl-key";
  };
  const deepLTranslate = async () => "unexpected";

  const disabled = await translateWithPreset(
    {
      preset: makeDeepLPreset({ enabled: false }),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "de",
    },
    { readDeepLCredential, deepLTranslate },
  );
  expect(disabled).toEqual({
    status: "failed",
    error: { kind: "preset", message: t("quickTranslate.error.presetDisabled") },
  });

  const blank = await translateWithPreset(
    { preset: makeDeepLPreset(), sourceText: "  ", sourceLanguage: "en", targetLanguage: "de" },
    { readDeepLCredential, deepLTranslate },
  );
  expect(blank).toEqual({
    status: "failed",
    error: { kind: "input", message: t("quickTranslate.error.blankInput") },
  });

  const controller = new AbortController();
  controller.abort();
  const aborted = await translateWithPreset(
    { preset: makeDeepLPreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "de" },
    { signal: controller.signal, readDeepLCredential, deepLTranslate },
  );
  expect(aborted).toEqual({ status: "cancelled" });
  expect(reads).toBe(0);
});

test("back-translation purpose: ignores preset templates, returns templateId null, and keeps fallback chain and thinking levels", async () => {
  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["m-fail", "m-ok"],
      thinkingLevelsByModelId: { "m-ok": "low" },
      templates: [
        {
          id: "tpl-grammar",
          name: "Grammar",
          systemTemplate: "GRAMMAR_TEMPLATE_MUST_NOT_BE_USED",
          userTemplate: "Grammar {{text}}",
        },
      ],
      defaultTemplateId: "tpl-grammar",
    },
  });

  const attempted: Array<{ modelId: string; system: string; user: string }> = [];
  const result = await translateWithPreset(
    {
      preset,
      sourceText: "Bonjour {{target_language}}",
      sourceLanguage: "fr",
      targetLanguage: "en",
      templateId: "tpl-grammar",
      purpose: "back-translation",
    },
    {
      resolveModelRequest: async (id) => ({
        ok: true,
        modelId: id,
        modelKey: `key-${id}`,
        maxTokens: 300,
        facts: {
          capabilities: { text: true, image: false, pdf: false, video: false },
          contextLimit: 100_000,
          maxTokens: 300,
          reasoning: true,
          thinkingLevels: ["low", "high"],
          thinkingLevelMap: { low: "low", high: "high" },
        },
        connection: {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: "https://api.openai.com/v1",
          credential: "sk-test",
        },
      }),
      streamText: async (_conn, req) => {
        attempted.push({ modelId: req.modelId, system: req.system, user: req.user });
        expect(req.maxOutputTokens).toBe(300);
        if (req.modelId === "key-m-ok") {
          expect(req.thinkingLevel).toBe("low");
        }
        if (req.modelId === "key-m-fail") {
          throw new ProviderProtocolError(
            "rate_limited",
            t("protocol.error.rateLimited", { status: 429 }),
            429,
          );
        }
        return "Hello {{target_language}}";
      },
    },
  );

  expect(result).toEqual({
    status: "success",
    text: "Hello {{target_language}}",
    modelId: "m-ok",
    templateId: null,
  });
  expect(attempted).toHaveLength(2);
  expect(attempted[1]!.system).not.toContain("GRAMMAR_TEMPLATE_MUST_NOT_BE_USED");
  expect(attempted[1]!.system).toContain(getLanguageLabel("fr"));
  expect(attempted[1]!.system).toContain(getLanguageLabel("en"));
  expect(attempted[1]!.user).toBe("Bonjour {{target_language}}");
});

test("preset translation: forwards channel maxTokens as maxOutputTokens", async () => {
  const channel = makeChannel({
    id: "ch-ds",
    presetId: "deepseek",
    defaultApi: "anthropic-messages",
    baseUrl: "https://api.deepseek.com/anthropic",
    hasCredential: true,
    enabled: true,
  });
  const model = makeModel({
    id: "uuid-ds-flash",
    providerId: "ch-ds",
    modelKey: "deepseek-flash",
    contextLimit: 1_000_000,
    maxTokens: 393_216,
    enabled: true,
  });
  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["uuid-ds-flash"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "From {{source_language}} to {{target_language}}",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });

  const seed = makeSeedStorage({
    channels: [channel],
    models: [model],
    credentials: { "ch-ds": "sk-ds-secret" },
  });
  seed[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });

  const app = await open("./__tests__/translate-app.tsx", {
    platform: "windows",
    storage: seed,
    network: {
      "POST https://api.deepseek.com/anthropic/v1/messages": {
        status: 200,
        body: {
          stop_reason: "end_turn",
          content: [{ type: "text", text: "你好" }],
        },
      },
    },
  });

  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(app.texts()[0]).toBe("done");
  const body = JSON.parse(app.requests()[0]!.body ?? "{}") as { max_tokens?: number };
  expect(body.max_tokens).toBe(393_216);
});
test("preset translation: partial text is not committed when the model stops incomplete", async () => {
  const partials: string[] = [];
  const result = await translateWithPreset(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: async (id) => makeReadyResolution(id, "gpt-4.1"),
      onText: (text) => partials.push(text),
      streamText: async (_conn, _req, options) => {
        options.onText("半");
        throw new ProviderProtocolError("invalid_response", t("protocol.error.outputTruncated"));
      },
    },
  );
  expect(result).toEqual({
    status: "failed",
    error: {
      kind: "provider",
      code: "invalid_response",
      message: t("protocol.error.outputTruncated"),
    },
  });
  expect(partials).toEqual(["半"]);
});
test("preset translation app: a length-stopped reply is not returned as a successful translation", async () => {
  const channel = makeChannel({
    id: "ch-length",
    presetId: "openai",
    displayName: "Length",
    defaultApi: "openai-completions",
    baseUrl: "https://length.example.com/v1",
    hasCredential: true,
    enabled: true,
  });
  const model = makeModel({
    id: "m-length",
    providerId: "ch-length",
    modelKey: "gpt-4.1",
    enabled: true,
  });
  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["m-length"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "From {{source_language}} to {{target_language}}",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });
  const seed = makeSeedStorage({
    channels: [channel],
    models: [model],
    credentials: { "ch-length": "sk-length" },
  });
  seed[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });
  const app = await open("./__tests__/translate-app.tsx", {
    platform: "windows",
    storage: seed,
    network: {
      "POST https://length.example.com/v1/chat/completions": {
        status: 200,
        body: {
          choices: [{ message: { content: "半" }, finish_reason: "length" }],
        },
      },
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  expect(app.texts()[0]).toBe("done");
  const result = JSON.parse(app.texts()[1]!) as {
    status: string;
    error?: { message?: string };
  };
  expect(result.status).toBe("failed");
  expect(result.error?.message).toBe(t("protocol.error.outputTruncated"));
  expect(app.requests()).toHaveLength(1);
});

test("preset translation: each fallback model uses its own preset thinking level", async () => {
  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["m-high", "m-low"],
      thinkingLevelsByModelId: { "m-high": "high", "m-low": "low" },
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "Translate.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
  });
  const calls: Array<{ id: string; level?: string }> = [];
  const result = await translateWithPreset(
    { preset, sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: async (id) =>
        ({
          ok: true,
          modelId: id,
          modelKey: `key-${id}`,
          facts: {
            capabilities: { text: true, image: false, pdf: false, video: false },
            contextLimit: 100_000,
            maxTokens: 512,
            reasoning: true,
            thinkingLevels: ["low", "high"],
            thinkingLevelMap: { low: "low", high: "high" },
          },
          connection: {
            providerTypeId: "custom",
            api: "openai-completions",
            baseUrl: "https://proxy.test/v1",
            credential: "key",
          },
        }) as SavedModelRequestResolution,
      streamText: async (_connection, request) => {
        calls.push({ id: request.modelId, level: request.thinkingLevel });
        if (calls.length === 1) {
          throw new ProviderProtocolError("rate_limited", "retry");
        }
        return "你好";
      },
    },
  );
  expect(result).toMatchObject({ status: "success", text: "你好", modelId: "m-low" });
  expect(calls).toEqual([
    { id: "key-m-high", level: "high" },
    { id: "key-m-low", level: "low" },
  ]);
});

test("preset translation app: primary 429 falls back to backup with independent mapping and Default does not inherit", async () => {
  const primaryBaseUrl = "https://primary-fb.example.test/v1";
  const backupBaseUrl = "https://backup-fb.example.test/v1";
  const primaryUrl = `${primaryBaseUrl}/chat/completions`;
  const backupUrl = `${backupBaseUrl}/chat/completions`;

  const primaryChannel = makeChannel({
    id: "ch-primary-fb",
    presetId: "openai",
    displayName: "Primary fallback",
    defaultApi: "openai-completions",
    baseUrl: primaryBaseUrl,
    hasCredential: true,
    enabled: true,
  });
  const backupChannel = makeChannel({
    id: "ch-backup-fb",
    presetId: "openai",
    displayName: "Backup fallback",
    defaultApi: "openai-completions",
    baseUrl: backupBaseUrl,
    hasCredential: true,
    enabled: true,
  });
  const primaryModel = makeModel({
    id: "m-primary-fb",
    providerId: primaryChannel.id,
    modelKey: "shared-translate-model",
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { medium: "high" },
    enabled: true,
  });
  const backupModel = makeModel({
    id: "m-backup-fb",
    providerId: backupChannel.id,
    modelKey: "shared-translate-model",
    reasoning: true,
    thinkingLevels: ["medium"],
    thinkingLevelMap: { medium: "medium" },
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { medium: "low" },
    enabled: true,
  });

  const runCase = async (thinkingLevelsByModelId: AiPresetEngine["thinkingLevelsByModelId"]) => {
    const preset = makePreset({
      id: "preset-fallback-isolation",
      engine: {
        kind: "ai",
        modelIds: [primaryModel.id, backupModel.id],
        thinkingLevelsByModelId,
        templates: [
          {
            id: "tpl-fallback",
            name: "Default",
            systemTemplate: "Translate to {{target_language}}.",
            userTemplate: "{{text}}",
          },
        ],
        defaultTemplateId: "tpl-fallback",
      },
    });
    const storage = makeSeedStorage({
      channels: [primaryChannel, backupChannel],
      models: [primaryModel, backupModel],
      credentials: {
        [primaryChannel.id]: "sk-primary-fb",
        [backupChannel.id]: "sk-backup-fb",
      },
    });
    storage[PRESETS_STORAGE_KEY] = JSON.stringify({
      version: 1,
      items: [preset],
    });

    const app = await open("./__tests__/translate-app.tsx", {
      platform: "windows",
      storage,
      network: {
        [`POST ${primaryUrl}`]: {
          status: 429,
          body: { error: { message: "rate limited" } },
        },
        [`POST ${backupUrl}`]: {
          status: 200,
          body: { choices: [{ message: { content: "你好" }, finish_reason: "stop" }] },
        },
      },
    });
    await app.waitUntil(() => app.texts()[0] !== "running");
    return {
      status: app.texts()[0],
      result: JSON.parse(app.texts()[1]!) as {
        status: string;
        text?: string;
        modelId?: string;
      },
      requests: app.requests(),
    };
  };

  const mappedRun = await runCase({
    [primaryModel.id]: "medium",
    [backupModel.id]: "medium",
  });
  expect(mappedRun.status).toBe("done");
  expect(mappedRun.result).toMatchObject({
    status: "success",
    text: "你好",
    modelId: backupModel.id,
  });
  expect(mappedRun.requests.map((req) => req.url)).toEqual([primaryUrl, backupUrl]);
  const mappedPrimaryBody = JSON.parse(mappedRun.requests[0]!.body ?? "{}") as Record<
    string,
    unknown
  >;
  const mappedBackupBody = JSON.parse(mappedRun.requests[1]!.body ?? "{}") as Record<
    string,
    unknown
  >;
  expect(mappedPrimaryBody.model).toBe("shared-translate-model");
  expect(mappedBackupBody.model).toBe("shared-translate-model");
  expect(mappedPrimaryBody.reasoning_effort).toBe("high");
  expect(mappedBackupBody.reasoning_effort).toBe("low");

  const defaultBackupRun = await runCase({
    [primaryModel.id]: "medium",
  });
  expect(defaultBackupRun.status).toBe("done");
  expect(defaultBackupRun.result).toMatchObject({
    status: "success",
    text: "你好",
    modelId: backupModel.id,
  });
  expect(defaultBackupRun.requests.map((req) => req.url)).toEqual([primaryUrl, backupUrl]);
  const defaultPrimaryBody = JSON.parse(defaultBackupRun.requests[0]!.body ?? "{}") as Record<
    string,
    unknown
  >;
  const defaultBackupBody = JSON.parse(defaultBackupRun.requests[1]!.body ?? "{}") as Record<
    string,
    unknown
  >;
  expect(defaultPrimaryBody.model).toBe("shared-translate-model");
  expect(defaultBackupBody.model).toBe("shared-translate-model");
  expect(defaultPrimaryBody.reasoning_effort).toBe("high");
  expect(defaultBackupBody.reasoning_effort).toBeUndefined();
  expect(defaultBackupBody.reasoning).toBeUndefined();
  expect(defaultBackupBody.thinking).toBeUndefined();
  expect(defaultBackupBody.enable_thinking).toBeUndefined();
});

test("preset translation: shares one opaque random sessionId across 429 fallback on session-aware provider and isolates tasks", async () => {
  const OFFICIAL_ROOT = "https://session-preset.example.test/go";
  const registry = createAiRegistry();
  registry.registerProvider({
    id: "example:session-provider",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: OFFICIAL_ROOT,
    catalogProviderId: null,
    usesProviderSession: true,
    createPiProvider: () =>
      createProvider<Api>({
        id: "example:session-provider",
        baseUrl: OFFICIAL_ROOT,
        models: [
          {
            id: "primary-model",
            name: "Primary",
            api: "openai-completions",
            provider: "example:session-provider",
            baseUrl: `${OFFICIAL_ROOT}/openai/v1`,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 64_000,
            maxTokens: 4_096,
            reasoning: false,
          },
          {
            id: "backup-model",
            name: "Backup",
            api: "openai-completions",
            provider: "example:session-provider",
            baseUrl: `${OFFICIAL_ROOT}/openai/v1`,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 64_000,
            maxTokens: 4_096,
            reasoning: false,
          },
        ],
        auth: {},
        api: {
          "openai-completions": {
            stream: (model, context, options) =>
              chatStream(
                model as Model<"openai-completions">,
                context,
                options?.sessionId
                  ? {
                      ...options,
                      headers: { ...options.headers, "x-opencode-session": options.sessionId },
                    }
                  : options,
              ),
            streamSimple: (model, context, options) =>
              chatStreamSimple(
                model as Model<"openai-completions">,
                context,
                options?.sessionId
                  ? {
                      ...options,
                      headers: { ...options.headers, "x-opencode-session": options.sessionId },
                    }
                  : options,
              ),
          },
        },
      }),
  });
  registry.registerProvider({
    id: "openai",
    labelKey: "models.preset.openai",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://api.openai.com/v1",
    catalogProviderId: "openai",
  });

  const sent: Array<{ url: string; session: string | null }> = [];
  let attempt = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    attempt += 1;
    sent.push({
      url,
      session: new Headers(init.headers as HeadersInit).get("x-opencode-session"),
    });
    if (attempt === 1) {
      return { ok: false, status: 429, json: async () => ({ error: "rate limited" }) };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ choices: [{ message: { content: "译文" } }] }),
    };
  };
  const client = createAiClient({
    registry,
    http: createJsonHttpClient({ fetchImpl }),
    fetchImpl,
  });

  const sourceSentinel = "SECRET_SOURCE_TEXT_DO_NOT_LEAK";
  const keySentinel = "sk-secret-key-do-not-leak";
  const resolveModelRequest = async (id: string): Promise<SavedModelRequestResolution> => {
    if (id === "plain-openai") {
      return {
        ok: true,
        modelId: id,
        modelKey: "gpt-4o-mini",
        maxTokens: 1024,
        facts: undefined,
        connection: {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: "https://api.openai.com/v1",
          credential: keySentinel,
        },
      };
    }
    return {
      ok: true,
      modelId: id,
      modelKey: id === "m-primary" ? "primary-model" : "backup-model",
      maxTokens: 1024,
      facts: undefined,
      connection: {
        providerTypeId: "example:session-provider",
        api: "openai-completions",
        baseUrl: OFFICIAL_ROOT,
        credential: keySentinel,
      },
    };
  };

  const preset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["m-primary", "m-backup"],
      templates: [{ id: "tpl", name: "Default", systemTemplate: "Sys", userTemplate: "{{text}}" }],
      defaultTemplateId: "tpl",
    },
  });

  const task1 = await translateWithPreset(
    { preset, sourceText: sourceSentinel, sourceLanguage: "en", targetLanguage: "zh" },
    { resolveModelRequest, streamText: client.streamText },
  );
  expect(task1).toMatchObject({ status: "success", text: "译文", modelId: "m-backup" });
  expect(sent).toHaveLength(2);
  const task1Session = sent[0]!.session;
  expect(task1Session).toBeTruthy();
  expect(sent[1]!.session).toBe(task1Session);
  expect(task1Session).not.toContain(sourceSentinel);
  expect(task1Session).not.toContain(keySentinel);
  expect(task1Session).not.toContain("m-primary");

  const task2 = await translateWithPreset(
    { preset, sourceText: sourceSentinel, sourceLanguage: "en", targetLanguage: "zh" },
    { resolveModelRequest, streamText: client.streamText },
  );
  expect(task2).toMatchObject({ status: "success", text: "译文" });
  expect(sent[2]!.session).toBeTruthy();
  expect(sent[2]!.session).not.toBe(task1Session);

  const plainPreset = makePreset({
    engine: {
      kind: "ai",
      modelIds: ["plain-openai"],
      templates: [{ id: "tpl", name: "Default", systemTemplate: "Sys", userTemplate: "{{text}}" }],
      defaultTemplateId: "tpl",
    },
  });
  await translateWithPreset(
    { preset: plainPreset, sourceText: sourceSentinel, sourceLanguage: "en", targetLanguage: "zh" },
    { resolveModelRequest, streamText: client.streamText },
  );
  expect(sent[3]!.session).toBeNull();
});

function chatCompletionsSse(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
}

function anthropicMessagesSse(text: string): string {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [
    {
      type: "message_start",
      payload: {
        type: "message_start",
        message: {
          id: "msg_go",
          type: "message",
          role: "assistant",
          model: "deepseek-v4.1-flash",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
    },
    {
      type: "content_block_start",
      payload: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    },
    {
      type: "content_block_delta",
      payload: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
    },
    { type: "content_block_stop", payload: { type: "content_block_stop", index: 0 } },
    {
      type: "message_delta",
      payload: {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    },
    { type: "message_stop", payload: { type: "message_stop" } },
  ];
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event.payload)}\n\n`)
    .join("");
}
test("preset translation app: OpenCode Go Messages sends adaptive effort for a saved high level", async () => {
  const channel = makeChannel({
    id: "ch-go-messages",
    presetId: "opencode-go",
    displayName: "OpenCode Go",
    defaultApi: "openai-completions",
    baseUrl: "https://opencode.ai/inference/go",
    hasCredential: true,
    enabled: true,
  });
  const model = makeModel({
    id: "m-go-messages",
    providerId: channel.id,
    modelKey: "deepseek-v4.1-flash",
    apiOverride: "anthropic-messages",
    reasoning: true,
    thinkingLevels: ["low", "high", "max"],
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: null,
      max: "max",
    },
    enabled: true,
  });
  const preset = makePreset({
    id: "preset-go-messages",
    engine: {
      kind: "ai",
      modelIds: [model.id],
      thinkingLevelsByModelId: { [model.id]: "high" },
      templates: [
        {
          id: "tpl-go-messages",
          name: "Default",
          systemTemplate: "Translate to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-go-messages",
    },
  });
  const storage = makeSeedStorage({
    channels: [channel],
    models: [model],
    credentials: { [channel.id]: "sk-go" },
  });
  storage[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });
  const url = "https://opencode.ai/inference/go/anthropic/v1/messages";
  const app = await open("./__tests__/translate-app.tsx", {
    platform: "windows",
    storage,
    network: {
      [`POST ${url}`]: () => ({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: anthropicMessagesSse("Go 译文"),
      }),
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!) as { status: string; text?: string; modelId?: string };
  expect(result).toMatchObject({ status: "success", text: "Go 译文", modelId: model.id });
  const requests = app.requests().filter((request) => request.url === url);
  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
  expect(body.model).toBe("deepseek-v4.1-flash");
  expect(body.thinking).toMatchObject({ type: "adaptive" });
  expect((body.thinking as Record<string, unknown>).budget_tokens).toBeUndefined();
  expect(body.output_config).toEqual({ effort: "high" });
  const session = request.headers["x-opencode-session"];
  expect(typeof session === "string" && session.trim().length > 0).toBe(true);
});

test("preset translation app: a stale off binding falls back to Default on Gemini Interactions", async () => {
  const channel = makeChannel({
    id: "ch-gem-interactions",
    presetId: "gemini",
    displayName: "Gemini Interactions",
    defaultApi: "google-generative-ai",
    baseUrl: null,
    hasCredential: true,
    enabled: true,
  });
  const model = makeModel({
    id: "m-gem-interactions",
    providerId: channel.id,
    modelKey: "gemini-3.8-flash",
    apiOverride: "gemini-interactions",
    reasoning: true,
    thinkingLevels: ["off", "high"],
    thinkingLevelMap: { off: "none", high: "high" },
    enabled: true,
  });
  const preset = makePreset({
    id: "preset-stale-off",
    engine: {
      kind: "ai",
      modelIds: [model.id],
      thinkingLevelsByModelId: { [model.id]: "off" },
      templates: [
        {
          id: "tpl-stale",
          name: "Default",
          systemTemplate: "Translate to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-stale",
    },
  });
  const storage = makeSeedStorage({
    channels: [channel],
    models: [model],
    credentials: { [channel.id]: "AIza-gem" },
  });
  storage[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });
  const url = "https://generativelanguage.googleapis.com/v1/interactions";
  const app = await open("./__tests__/translate-app.tsx", {
    platform: "windows",
    storage,
    network: {
      [`POST ${url}`]: () => ({
        status: 200,
        body: {
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Interactions 译文" }] }],
        },
      }),
    },
  });
  await app.waitUntil(() => app.texts()[0] !== "running");
  const result = JSON.parse(app.texts()[1]!) as { status: string; text?: string };
  expect(result).toMatchObject({ status: "success", text: "Interactions 译文" });
  const requests = app.requests().filter((request) => request.url === url);
  expect(requests).toHaveLength(1);
  const body = JSON.parse(requests[0]!.body ?? "{}") as Record<string, unknown>;
  const config = body.generation_config as Record<string, unknown> | undefined;
  expect(config?.thinking_level).toBeUndefined();
  expect(config?.thinking_budget).toBeUndefined();
});

test("preset translation app: official OpenAI Chat sends its saved mapping and skips a stale invalid row", async () => {
  const channel = makeChannel({
    id: "ch-openai-chat",
    presetId: "openai",
    displayName: "OpenAI Chat",
    defaultApi: "openai-responses",
    baseUrl: null,
    hasCredential: true,
    enabled: true,
  });
  const model = makeModel({
    id: "m-openai-chat",
    providerId: channel.id,
    modelKey: "gpt-5.2",
    apiOverride: "openai-completions",
    reasoning: true,
    thinkingLevels: ["off", "medium", "high"],
    thinkingLevelMap: { off: "none", medium: "high", high: "bogus" },
    enabled: true,
  });
  const engine = {
    kind: "ai" as const,
    modelIds: [model.id],
    templates: [
      {
        id: "tpl-openai-chat",
        name: "Default",
        systemTemplate: "Translate to {{target_language}}.",
        userTemplate: "{{text}}",
      },
    ],
    defaultTemplateId: "tpl-openai-chat",
  };
  const storageFor = (level: "medium" | "high") => {
    const preset = makePreset({
      id: `p-openai-${level}`,
      engine: { ...engine, thinkingLevelsByModelId: { [model.id]: level } },
    });
    const storage = makeSeedStorage({
      channels: [channel],
      models: [model],
      credentials: { [channel.id]: "sk-openai" },
    });
    storage[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });
    return storage;
  };
  const url = "https://api.openai.com/v1/chat/completions";
  const run = async (level: "medium" | "high") => {
    const app = await open("./__tests__/translate-app.tsx", {
      platform: "windows",
      storage: storageFor(level),
      network: {
        [`POST ${url}`]: () => ({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: chatCompletionsSse("OpenAI 译文"),
        }),
      },
    });
    await app.waitUntil(() => app.texts()[0] !== "running");
    return {
      result: JSON.parse(app.texts()[1]!) as { status: string; text?: string },
      requests: app.requests().filter((request) => request.url === url),
    };
  };

  const valid = await run("medium");
  expect(valid.result).toMatchObject({ status: "success", text: "OpenAI 译文" });
  expect(valid.requests).toHaveLength(1);
  const validBody = JSON.parse(valid.requests[0]!.body ?? "{}") as Record<string, unknown>;
  expect(validBody.reasoning_effort).toBe("high");

  // The saved high row maps to an invalid effort, so the business layer falls back to Default.
  const stale = await run("high");
  expect(stale.result).toMatchObject({ status: "success", text: "OpenAI 译文" });
  expect(stale.requests).toHaveLength(1);
  const staleBody = JSON.parse(stale.requests[0]!.body ?? "{}") as Record<string, unknown>;
  expect(staleBody.reasoning_effort).toBeUndefined();
  expect(staleBody.thinking).toBeUndefined();
});

test("preset translation app: official OpenAI Chat enforces gpt-5 vs gpt-5.2 across override and channel default without re-saving", async () => {
  const overrideChannel = makeChannel({
    id: "ch-openai-override",
    presetId: "openai",
    displayName: "OpenAI Override",
    defaultApi: "openai-responses",
    baseUrl: null,
    hasCredential: true,
    enabled: true,
  });
  const chatDefaultChannel = makeChannel({
    id: "ch-openai-default-chat",
    presetId: "openai",
    displayName: "OpenAI Chat Default",
    defaultApi: "openai-completions",
    baseUrl: null,
    hasCredential: true,
    enabled: true,
  });
  const models = [
    makeModel({
      id: "m-gpt5-override",
      providerId: overrideChannel.id,
      modelKey: "gpt-5",
      apiOverride: "openai-completions",
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "none", high: "high" },
      enabled: true,
    }),
    makeModel({
      id: "m-gpt52-override",
      providerId: overrideChannel.id,
      modelKey: "gpt-5.2",
      apiOverride: "openai-completions",
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { off: "none", medium: "high" },
      enabled: true,
    }),
    makeModel({
      id: "m-gpt5-default",
      providerId: chatDefaultChannel.id,
      modelKey: "gpt-5",
      apiOverride: null,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "none", high: "high" },
      enabled: true,
    }),
    makeModel({
      id: "m-gpt52-default",
      providerId: chatDefaultChannel.id,
      modelKey: "gpt-5.2",
      apiOverride: null,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { off: "none", medium: "high" },
      enabled: true,
    }),
  ];
  const templates = [
    {
      id: "tpl-openai-models",
      name: "Default",
      systemTemplate: "Translate to {{target_language}}.",
      userTemplate: "{{text}}",
    },
  ];
  const url = "https://api.openai.com/v1/chat/completions";
  const runModel = async (
    modelId: string,
    thinkingLevel: "off" | "medium",
  ): Promise<{ ok: boolean; effort: unknown; thinking: unknown; requestCount: number }> => {
    const preset = makePreset({
      id: `p-${modelId}`,
      engine: {
        kind: "ai",
        modelIds: [modelId],
        thinkingLevelsByModelId: { [modelId]: thinkingLevel },
        templates,
        defaultTemplateId: "tpl-openai-models",
      },
    });
    const storage = makeSeedStorage({
      channels: [overrideChannel, chatDefaultChannel],
      models,
      credentials: {
        [overrideChannel.id]: "sk-override",
        [chatDefaultChannel.id]: "sk-default",
      },
    });
    storage[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });
    const app = await open("./__tests__/translate-app.tsx", {
      platform: "windows",
      storage,
      network: {
        [`POST ${url}`]: () => ({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: chatCompletionsSse("OpenAI 译文"),
        }),
      },
    });
    await app.waitUntil(() => app.texts()[0] !== "running");
    const result = JSON.parse(app.texts()[1]!) as { status: string; text?: string };
    const requests = app.requests().filter((request) => request.url === url);
    const body = JSON.parse(requests[0]?.body ?? "{}") as Record<string, unknown>;
    return {
      ok: result.status === "success",
      effort: body.reasoning_effort,
      thinking: body.thinking,
      requestCount: requests.length,
    };
  };

  // Un-resaved stale off on gpt-5 falls back to Default (one request, no reasoning field) in both modes.
  expect(await runModel("m-gpt5-override", "off")).toEqual({
    ok: true,
    effort: undefined,
    thinking: undefined,
    requestCount: 1,
  });
  expect(await runModel("m-gpt5-default", "off")).toEqual({
    ok: true,
    effort: undefined,
    thinking: undefined,
    requestCount: 1,
  });

  // Valid gpt-5.2 bindings still send their configured Chat values.
  expect(await runModel("m-gpt52-override", "off")).toEqual({
    ok: true,
    effort: "none",
    thinking: undefined,
    requestCount: 1,
  });
  expect(await runModel("m-gpt52-default", "medium")).toEqual({
    ok: true,
    effort: "high",
    thinking: undefined,
    requestCount: 1,
  });
});

test("preset translation app: a repaired DeepSeek Messages max row sends max", async () => {
  const channel = makeChannel({
    id: "ch-ds-max",
    presetId: "deepseek",
    displayName: "DeepSeek Messages",
    defaultApi: "anthropic-messages",
    baseUrl: null,
    hasCredential: true,
    enabled: true,
  });
  const engine = {
    kind: "ai" as const,
    modelIds: ["m-ds-max"],
    thinkingLevelsByModelId: { "m-ds-max": "max" as const },
    templates: [
      {
        id: "tpl-ds-max",
        name: "Default",
        systemTemplate: "Translate to {{target_language}}.",
        userTemplate: "{{text}}",
      },
    ],
    defaultTemplateId: "tpl-ds-max",
  };
  const storageFor = (customThinkingLevelMap: ProviderModel["customThinkingLevelMap"]) => {
    const model = makeModel({
      id: "m-ds-max",
      providerId: channel.id,
      modelKey: "deepseek-flash",
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: true,
      customThinkingLevelMap,
      enabled: true,
    });
    const preset = makePreset({ id: "p-ds-max", engine });
    const storage = makeSeedStorage({
      channels: [channel],
      models: [model],
      credentials: { [channel.id]: "sk-ds" },
    });
    storage[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });
    return storage;
  };
  const url = "https://api.deepseek.com/anthropic/v1/messages";
  const run = async (customThinkingLevelMap: ProviderModel["customThinkingLevelMap"]) => {
    const app = await open("./__tests__/translate-app.tsx", {
      platform: "windows",
      storage: storageFor(customThinkingLevelMap),
      network: {
        [`POST ${url}`]: () => ({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          body: anthropicMessagesSse("DS 译文"),
        }),
      },
    });
    await app.waitUntil(() => app.texts()[0] !== "running");
    return {
      result: JSON.parse(app.texts()[1]!) as { status: string; text?: string },
      requests: app.requests().filter((request) => request.url === url),
    };
  };

  const repaired = await run({ max: "max" });
  expect(repaired.result).toMatchObject({ status: "success", text: "DS 译文" });
  expect(repaired.requests).toHaveLength(1);
  const repairedBody = JSON.parse(repaired.requests[0]!.body ?? "{}") as Record<string, unknown>;
  expect(repairedBody.thinking).toMatchObject({ type: "adaptive" });
  expect((repairedBody.thinking as Record<string, unknown>).budget_tokens).toBeUndefined();
  expect(repairedBody.output_config).toEqual({ effort: "max" });

  // A historical empty extended row is not selectable; the stale binding falls back to Default.
  const historical = await run({ max: "" });
  expect(historical.result).toMatchObject({ status: "success", text: "DS 译文" });
  expect(historical.requests).toHaveLength(1);
  const historicalBody = JSON.parse(historical.requests[0]!.body ?? "{}") as Record<
    string,
    unknown
  >;
  expect(historicalBody.thinking).toBeUndefined();
  expect(historicalBody.output_config).toBeUndefined();
});

test("preset translation app: OpenCode Go primary 429 falls back to backup with shared x-opencode-session and independent thinking", async () => {
  const goPrimaryChannel = makeChannel({
    id: "ch-go-primary",
    presetId: "opencode-go",
    displayName: "OpenCode Go Primary",
    defaultApi: "openai-completions",
    baseUrl: "https://opencode.ai/inference/go",
    hasCredential: true,
    enabled: true,
  });
  const goBackupChannel = makeChannel({
    id: "ch-go-backup",
    presetId: "opencode-go",
    displayName: "OpenCode Go Backup",
    defaultApi: "openai-completions",
    baseUrl: "https://opencode.ai/inference/go",
    hasCredential: true,
    enabled: true,
  });
  const goPrimaryModel = makeModel({
    id: "m-go-primary",
    providerId: goPrimaryChannel.id,
    modelKey: "deepseek-v4.1-flash",
    reasoning: true,
    thinkingLevels: ["low", "medium", "high"],
    thinkingLevelMap: { low: "low", medium: "medium", high: "high" },
    enabled: true,
  });
  const goBackupModel = makeModel({
    id: "m-go-backup",
    providerId: goBackupChannel.id,
    modelKey: "deepseek-v4.1-flash",
    reasoning: true,
    thinkingLevels: ["low", "medium", "high"],
    thinkingLevelMap: { low: "low", medium: "medium", high: "high" },
    enabled: true,
  });
  const preset = makePreset({
    id: "preset-go-app",
    engine: {
      kind: "ai",
      modelIds: [goPrimaryModel.id, goBackupModel.id],
      thinkingLevelsByModelId: { [goPrimaryModel.id]: "high" },
      templates: [
        {
          id: "tpl-go",
          name: "Default",
          systemTemplate: "Translate to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-go",
    },
  });
  const storage = makeSeedStorage({
    channels: [goPrimaryChannel, goBackupChannel],
    models: [goPrimaryModel, goBackupModel],
    credentials: {
      [goPrimaryChannel.id]: "sk-go-1",
      [goBackupChannel.id]: "sk-go-2",
    },
  });
  storage[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: [preset] });

  const goUrl = "https://opencode.ai/inference/go/openai/v1/chat/completions";
  const runOnce = async () => {
    let call = 0;
    const app = await open("./__tests__/translate-app.tsx", {
      platform: "windows",
      storage,
      network: {
        [`POST ${goUrl}`]: () => {
          call += 1;
          if (call === 1) {
            return { status: 429, body: { error: { message: "rate limited" } } };
          }
          return {
            status: 200,
            body: { choices: [{ message: { content: "Go 译文" }, finish_reason: "stop" }] },
          };
        },
      },
    });
    await app.waitUntil(() => app.texts()[0] !== "running");
    return {
      status: app.texts()[0],
      result: JSON.parse(app.texts()[1]!) as { status: string; text?: string; modelId?: string },
      requests: app.requests(),
    };
  };

  const firstRun = await runOnce();
  expect(firstRun.status).toBe("done");
  expect(firstRun.result).toMatchObject({
    status: "success",
    text: "Go 译文",
    modelId: goBackupModel.id,
  });
  expect(firstRun.requests).toHaveLength(2);
  const firstSession = firstRun.requests[0]!.headers["x-opencode-session"];
  expect(typeof firstSession === "string" && firstSession.trim().length > 0).toBe(true);
  expect(firstRun.requests[1]!.headers["x-opencode-session"]).toBe(firstSession);
  expect(firstRun.requests[0]!.headers.authorization).toBe("Bearer sk-go-1");
  expect(firstRun.requests[1]!.headers.authorization).toBe("Bearer sk-go-2");
  const body1 = JSON.parse(firstRun.requests[0]!.body ?? "{}") as Record<string, unknown>;
  const body2 = JSON.parse(firstRun.requests[1]!.body ?? "{}") as Record<string, unknown>;
  expect(body1.reasoning_effort).toBe("high");
  expect(body2.reasoning_effort).toBeUndefined();

  const secondRun = await runOnce();
  expect(secondRun.status).toBe("done");
  const secondSession = secondRun.requests[0]!.headers["x-opencode-session"];
  expect(typeof secondSession === "string" && secondSession.trim().length > 0).toBe(true);
  expect(secondSession).not.toBe(firstSession);
});
