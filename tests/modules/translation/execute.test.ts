import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import { ProviderProtocolError } from "../../../src/modules/ai/contracts/errors";
import { getLanguageLabel } from "../../../src/framework/languages";
import type { AiClientInput, AiClientStreamOptions } from "../../../src/modules/ai/runtime/client";
import type { TextGenerationRequest } from "../../../src/modules/ai/contracts/generation";
import {
  createPresetTranslator,
  resolvePresetTemplate,
} from "../../../src/modules/translation/execute";
import type {
  PresetTranslatorDefaults,
  TranslationPreset,
} from "../../../src/modules/translation/types";

function makePreset(overrides: Partial<TranslationPreset> = {}): TranslationPreset {
  return {
    id: "preset-1",
    name: "Default EN to ZH",
    enabled: true,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds: ["model-1", "model-2"],
      templates: [
        {
          id: "tpl-default",
          name: "Default",
          systemTemplate: "Default {{source_language}} -> {{target_language}}",
          userTemplate: "Default: {{text}}",
        },
        {
          id: "tpl-selected",
          name: "Selected",
          systemTemplate: "Selected {{source_language}} -> {{target_language}}",
          userTemplate: "Selected: {{text}}",
        },
      ],
      defaultTemplateId: "tpl-default",
    },
    ...overrides,
  };
}

function makeDefaults(overrides: Partial<PresetTranslatorDefaults> = {}): PresetTranslatorDefaults {
  return {
    resolveModelRequest: async () => ({ ok: false, reason: "no model configured" }),
    readDeepLCredential: async () => null,
    readDeepLXToken: async () => null,
    readGoogleCloudCredential: async () => null,
    recordGoogleCloudUsage: () => {},
    countUsageCharacters: (text) => [...text].length,
    ...overrides,
  };
}

const readyConnection: AiClientInput = {
  providerTypeId: "openai",
  api: "openai-completions",
  baseUrl: "https://api.openai.com/v1",
  credential: "sk-test",
};

test("createPresetTranslator: skips an unavailable model and uses the next model key with the resolved pair and selected template", async () => {
  const asked: string[] = [];
  const calls: Array<{
    connection: AiClientInput;
    request: TextGenerationRequest;
    options: AiClientStreamOptions;
  }> = [];
  let credentialReads = 0;
  const translate = createPresetTranslator(
    makeDefaults({
      resolveModelRequest: async (modelId) => {
        asked.push(modelId);
        if (modelId === "model-1") return { ok: false, reason: "first is unavailable" };
        return {
          ok: true,
          modelId: "model-2",
          modelKey: "remote-key-2",
          connection: readyConnection,
        };
      },
      readDeepLCredential: async () => {
        credentialReads += 1;
        return null;
      },
      readDeepLXToken: async () => {
        credentialReads += 1;
        return null;
      },
      readGoogleCloudCredential: async () => {
        credentialReads += 1;
        return null;
      },
    }),
  );

  const result = await translate(
    {
      preset: makePreset(),
      sourceText: "Hello {{text}}",
      sourceLanguage: "en",
      targetLanguage: "zh",
      templateId: "tpl-selected",
    },
    {
      streamText: async (connection, request, options) => {
        calls.push({ connection, request, options });
        options.onText("你好");
        return "你好";
      },
    },
  );

  expect(asked).toEqual(["model-1", "model-2"]);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  expect(call.connection).toBe(readyConnection);
  expect(call.request.modelId).toBe("remote-key-2");
  expect(call.request.system).toBe(
    `Selected ${getLanguageLabel("en")} -> ${getLanguageLabel("zh")}`,
  );
  expect(call.request.user).toBe("Selected: Hello {{text}}");
  expect(result).toEqual({
    status: "success",
    text: "你好",
    modelId: "model-2",
    templateId: "tpl-selected",
  });
  expect(credentialReads).toBe(0);
});

test("createPresetTranslator: an omitted per-call option keeps the factory default", async () => {
  const asked: string[] = [];
  const translate = createPresetTranslator(
    makeDefaults({
      resolveModelRequest: async (modelId) => {
        asked.push(modelId);
        return {
          ok: true,
          modelId: "model-2",
          modelKey: "remote-key-2",
          connection: readyConnection,
        };
      },
    }),
  );

  const result = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      streamText: async (_connection, _request, options) => {
        options.onText("你好");
        return "你好";
      },
    },
  );

  expect(asked).toEqual(["model-1"]);
  expect(result).toEqual({
    status: "success",
    text: "你好",
    modelId: "model-2",
    templateId: "tpl-default",
  });
});

test("resolvePresetTemplate: a missing override falls back to the saved default", () => {
  const preset = makePreset();
  expect(resolvePresetTemplate(preset, "tpl-selected")).toEqual({
    template: preset.engine.kind === "ai" ? preset.engine.templates[1] : undefined,
    fellBackToDefault: false,
  });
  const fallback = resolvePresetTemplate(preset, "tpl-deleted");
  expect(fallback?.fellBackToDefault).toBe(true);
  expect(fallback?.template.id).toBe("tpl-default");
});

test("createPresetTranslator: an already aborted signal is cancelled without dependency calls", async () => {
  let calls = 0;
  const translate = createPresetTranslator(
    makeDefaults({
      resolveModelRequest: async () => {
        calls += 1;
        return { ok: true, modelId: "model-1", modelKey: "key-1", connection: readyConnection };
      },
      readDeepLCredential: async () => {
        calls += 1;
        return "key";
      },
      readDeepLXToken: async () => {
        calls += 1;
        return "token";
      },
      readGoogleCloudCredential: async () => {
        calls += 1;
        return "key";
      },
      recordGoogleCloudUsage: () => {
        calls += 1;
      },
      countUsageCharacters: () => {
        calls += 1;
        return 0;
      },
    }),
  );
  const controller = new AbortController();
  controller.abort();
  const result = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      signal: controller.signal,
      streamText: async () => {
        calls += 1;
        return "never";
      },
    },
  );
  expect(result).toEqual({ status: "cancelled" });
  expect(calls).toBe(0);
});

test("createPresetTranslator: disabled presets, missing templates and blank text carry their stable categories", async () => {
  const translate = createPresetTranslator(makeDefaults());
  const disabled = await translate(
    {
      preset: makePreset({ enabled: false }),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    { streamText: async () => "never" },
  );
  expect(disabled).toEqual({
    status: "failed",
    error: { kind: "preset", message: t("quickTranslate.error.presetDisabled") },
  });

  const blank = await translate(
    { preset: makePreset(), sourceText: "   ", sourceLanguage: "en", targetLanguage: "zh" },
    { streamText: async () => "never" },
  );
  expect(blank).toEqual({
    status: "failed",
    error: { kind: "input", message: t("quickTranslate.error.blankInput") },
  });

  const missing = makePreset();
  if (missing.engine.kind === "ai") missing.engine.defaultTemplateId = "gone";
  const missingTemplate = await translate(
    { preset: missing, sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    { streamText: async () => "never" },
  );
  expect(missingTemplate).toEqual({
    status: "failed",
    error: { kind: "preset", message: t("quickTranslate.error.missingTemplate") },
  });
});

test("createPresetTranslator: no resolved model is the unavailable category", async () => {
  let sends = 0;
  const translate = createPresetTranslator(
    makeDefaults({
      resolveModelRequest: async (modelId) => ({ ok: false, reason: `missing ${modelId}` }),
    }),
  );
  const result = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      streamText: async () => {
        sends += 1;
        return "never";
      },
    },
  );
  expect(sends).toBe(0);
  expect(result).toEqual({
    status: "failed",
    error: {
      kind: "unavailable",
      message: t("quickTranslate.error.translationFailed", { detail: "missing model-1" }),
    },
  });
});

test("createPresetTranslator: cancellation during Google Cloud usage recording keeps the charge but not the result", async () => {
  const controller = new AbortController();
  const recorded: number[] = [];
  const translate = createPresetTranslator(
    makeDefaults({
      readGoogleCloudCredential: async () => "test-key",
      recordGoogleCloudUsage: async (_, characters) => {
        recorded.push(characters);
        controller.abort();
      },
    }),
  );

  const result = await translate(
    {
      preset: makePreset({ engine: { kind: "google-cloud", credentialRef: "ref-1" } }),
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    { signal: controller.signal, googleCloudTranslate: async () => "你好" },
  );

  expect(recorded).toEqual([5]);
  expect(result).toEqual({ status: "cancelled" });
});

test("createPresetTranslator: a missing DeepL credential is the credential category", async () => {
  const translate = createPresetTranslator(makeDefaults());
  const result = await translate(
    {
      preset: { ...makePreset(), engine: { kind: "deepl", credentialRef: "ref-1" } },
      sourceText: "Hello",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
    { deepLTranslate: async () => "never" },
  );
  expect(result).toEqual({
    status: "failed",
    error: { kind: "credential", message: t("deepl.error.missingKey") },
  });
});

test("createPresetTranslator: an authentication failure is a provider failure for ordinary and private calls", async () => {
  const translate = createPresetTranslator(makeDefaults());
  for (const privacy of [undefined, "document"] as const) {
    const result = await translate(
      { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
      {
        ...(privacy ? { privacy } : {}),
        resolveModelRequest: async (modelId) => ({
          ok: true,
          modelId,
          modelKey: `key-${modelId}`,
          connection: readyConnection,
        }),
        streamText: async () => {
          throw new ProviderProtocolError("auth", t("protocol.error.auth", { status: 401 }), 401);
        },
      },
    );
    expect(result).toEqual({
      status: "failed",
      error: { kind: "provider", code: "auth", message: t("protocol.error.auth", { status: 401 }) },
    });
  }
});

test("createPresetTranslator: provider cancellation and a rejection after abort are cancelled", async () => {
  const translate = createPresetTranslator(makeDefaults());
  const resolved = async (modelId: string) => ({
    ok: true as const,
    modelId,
    modelKey: `key-${modelId}`,
    connection: readyConnection,
  });

  const cancelled = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: resolved,
      streamText: async () => {
        throw new ProviderProtocolError("cancelled", t("protocol.error.cancelled"));
      },
    },
  );
  expect(cancelled).toEqual({ status: "cancelled" });

  const controller = new AbortController();
  const rejectedAfterAbort = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      signal: controller.signal,
      resolveModelRequest: resolved,
      streamText: async () => {
        controller.abort();
        throw new Error("transport rejected after abort");
      },
    },
  );
  expect(rejectedAfterAbort).toEqual({ status: "cancelled" });
});

test("createPresetTranslator: an unclassified transport rejection is a provider network failure", async () => {
  const translate = createPresetTranslator(makeDefaults());
  const result = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      resolveModelRequest: async (modelId) => ({
        ok: true,
        modelId,
        modelKey: `key-${modelId}`,
        connection: readyConnection,
      }),
      streamText: async () => {
        throw new Error("socket closed");
      },
    },
  );
  expect(result).toEqual({
    status: "failed",
    error: { kind: "provider", code: "network", message: t("protocol.error.networkDefault") },
  });
});

test("createPresetTranslator: a failed request keeps its cause when the fallback is unavailable", async () => {
  const translate = createPresetTranslator(
    makeDefaults({
      resolveModelRequest: async (modelId) =>
        modelId === "model-1"
          ? { ok: true, modelId, modelKey: "key-model-1", connection: readyConnection }
          : { ok: false, reason: "backup resolver said no" },
    }),
  );
  for (const privacy of [undefined, "document"] as const) {
    let sends = 0;
    const result = await translate(
      { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
      {
        ...(privacy ? { privacy } : {}),
        streamText: async () => {
          sends += 1;
          throw new ProviderProtocolError("timeout", t("protocol.error.timeout"));
        },
      },
    );
    expect(sends).toBe(1);
    expect(result).toEqual({
      status: "failed",
      error: {
        kind: "provider",
        code: "timeout",
        message: t("quickTranslate.error.translationFailed", {
          detail: t("protocol.error.timeout"),
        }),
      },
    });
  }
});

test("createPresetTranslator: an all-unavailable chain reports the first resolver reason without sending", async () => {
  const asked: string[] = [];
  let sends = 0;
  const translate = createPresetTranslator(
    makeDefaults({
      resolveModelRequest: async (modelId) => {
        asked.push(modelId);
        return { ok: false, reason: `unavailable ${modelId}` };
      },
    }),
  );
  const result = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      streamText: async () => {
        sends += 1;
        return "never";
      },
    },
  );
  expect(asked).toEqual(["model-1", "model-2"]);
  expect(sends).toBe(0);
  expect(result).toEqual({
    status: "failed",
    error: {
      kind: "unavailable",
      message: t("quickTranslate.error.translationFailed", { detail: "unavailable model-1" }),
    },
  });
});

test("createPresetTranslator: an unclassified transport rejection stops without trying the next model", async () => {
  const asked: string[] = [];
  const translate = createPresetTranslator(
    makeDefaults({
      resolveModelRequest: async (modelId) => {
        asked.push(modelId);
        return { ok: true, modelId, modelKey: `key-${modelId}`, connection: readyConnection };
      },
    }),
  );
  const result = await translate(
    { preset: makePreset(), sourceText: "Hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      streamText: async () => {
        throw new Error("socket closed");
      },
    },
  );
  expect(asked).toEqual(["model-1"]);
  expect(result).toEqual({
    status: "failed",
    error: { kind: "provider", code: "network", message: t("protocol.error.networkDefault") },
  });
});
