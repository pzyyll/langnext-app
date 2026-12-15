import { expect, test } from "nsh/test";
import { getLanguageLabel } from "../../framework/languages";
import type { AiClientInput, AiClientStreamOptions } from "../ai/runtime/client";
import type { TextGenerationRequest } from "../ai/contracts/generation";
import { createPresetTranslator, resolvePresetTemplate } from "./execute";
import type { PresetTranslatorDefaults, TranslationPreset } from "./types";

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
    ok: true,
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
    ok: true,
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
