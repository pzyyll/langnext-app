import { expect, test } from "nsh/test";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import {
  readConfiguration,
  type ConfigurationV1,
} from "../../../src/features/configuration/snapshot";
import { decodePayload, encodePayload } from "../../../src/features/configuration/payload";
import { LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY } from "../../../src/features/language-detection/preferences";
import { DETECT_COLLECTION_STORAGE_KEY } from "../../../src/features/language-detection/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../../../src/features/ocr/store";
import { TTS_CHANNELS_STORAGE_KEY } from "../../../src/features/tts/store";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/persistence";
import { QUICK_TRANSLATE_PREFERENCES_KEY } from "../../../src/features/quick-translate/preferences";
import { IMAGE_PREFERENCES_STORAGE_KEY } from "../../../src/features/image-translation/preferences";
import { DOCUMENT_PREFERENCES_STORAGE_KEY } from "../../../src/features/document-translation/preferences";
import { APPEARANCE_STORAGE_KEY } from "../../../src/features/settings/appearance";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";

initializeIntegrations();
const registry = getIntegrationRegistry();

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: "ch-openai",
    presetId: "openai",
    displayName: "OpenAI Main",
    defaultApi: "openai-completions",
    baseUrl: null,
    hasCredential: true,
    enabled: true,
    sortOrder: 0,
    revision: 1,
    insecureHttpConfirmedAt: null,
    modelsLastSyncedAt: null,
    modelsLastSyncError: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function model(overrides: Record<string, unknown> = {}) {
  return {
    id: "m-main",
    providerId: "ch-openai",
    modelKey: "gpt-4o",
    origin: "remote",
    syncStatus: "active",
    enabled: true,
    keepWhenUnused: false,
    displayName: "GPT-4o",
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: null,
    maxTokens: null,
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
    lastSeenAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function template(id: string, text: string) {
  return { id, name: `Template ${id}`, systemTemplate: text, userTemplate: "{{text}}" };
}

function aiPreset(
  id: string,
  modelIds: string[],
  overrides: Record<string, unknown> = {},
  templates: unknown[] = [template("t1", "sys1"), template("t2", "sys2")],
) {
  return {
    id,
    name: `Preset ${id}`,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds,
      templates,
      defaultTemplateId: (templates[0] as { id: string }).id,
      ...overrides,
    },
  };
}

function deeplPreset(id: string) {
  return {
    id,
    name: `Preset ${id}`,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "deepl", credentialRef: "ref-deepl", documentTranslationEnabled: true },
  };
}

function collection(order: string[], channels: Record<string, unknown>): string {
  return JSON.stringify({ version: 1, order, channels });
}

function storedChannel(config: unknown) {
  return { enabled: true, configured: true, config, credentialRef: null };
}

function baseStorage(): Record<string, string> {
  return {
    [LANGUAGE_STORAGE_KEY]: "zh-CN",
    [APPEARANCE_STORAGE_KEY]: "dark",
    [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      nativeLanguage: "zh",
      preferredTranslationLanguage: "en",
    }),
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([provider()]),
    [MODELS_STORAGE_KEY]: JSON.stringify([
      model(),
      model({ id: "m-fallback", modelKey: "gpt-4.1", enabled: false, keepWhenUnused: false }),
    ]),
    [PRESETS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      items: [
        aiPreset("p-ai", ["m-main"], { thinkingLevelsByModelId: { "m-main": "high" } }, [
          template("t1", "请将以下内容翻译为简体中文。"),
          template("t2", "sys2"),
        ]),
        deeplPreset("p-deepl"),
      ],
    }),
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["ai"], {
      ai: storedChannel({
        modelIds: ["m-main", "m-fallback"],
        thinkingLevelsByModelId: { "m-main": "low" },
      }),
    }),
    [OCR_CHANNELS_STORAGE_KEY]: collection(["baidu"], {
      baidu: storedChannel({ operation: "accurate" }),
    }),
    [TTS_CHANNELS_STORAGE_KEY]: collection(["azure"], {
      azure: storedChannel({ region: "eastus" }),
    }),
    [DICTIONARY_CHANNELS_STORAGE_KEY]: collection([], {}),
    [QUICK_TRANSLATE_PREFERENCES_KEY]: JSON.stringify({
      version: 1,
      doubleCopyEnabled: false,
      autoTranslate: true,
      markdownEnabled: false,
      sourceLanguage: "en",
      targetLanguage: "zh",
      cards: [
        { id: "c1", presetId: "p-ai", templateId: "t1", collapsed: false },
        { id: "c2", presetId: "p-ai", templateId: "t2", collapsed: true },
      ],
    }),
    [IMAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      presetId: "p-ai",
      ocrId: "paddle",
      sourceLanguage: "zh",
      targetLanguage: "en",
    }),
    [DOCUMENT_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      presetId: "p-deepl",
      route: "deepl",
      sourceLanguage: "auto",
      targetLanguage: "ja",
    }),
  };
}

function readerOf(storage: Record<string, string>) {
  return { getItem: async (key: string) => storage[key] ?? null };
}

async function fixture(): Promise<ConfigurationV1> {
  const result = await readConfiguration(readerOf(baseStorage()), registry);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("fixture must be valid");
  return result.value;
}

function clone(value: ConfigurationV1): ConfigurationV1 {
  return JSON.parse(JSON.stringify(value)) as ConfigurationV1;
}

test("configuration payload: round-trips the snapshot and strict optional fields", async () => {
  const value = await fixture();
  const text = encodePayload(value);
  expect(text.endsWith("\n")).toBe(true);
  expect(text.startsWith('{\n  "format": "langnext.config"')).toBe(true);
  const decoded = await decodePayload(text, registry);
  expect(decoded.ok).toBe(true);
  if (!decoded.ok) return;
  expect(JSON.stringify(decoded.value.configuration)).toBe(JSON.stringify(value));

  const custom = clone(value);
  const firstModel = custom.models.items[0]!;
  firstModel.apiOverride = "openai-responses";
  firstModel.capabilities = { text: true, image: true, pdf: false, video: false };
  firstModel.contextLimit = 128000;
  firstModel.maxTokens = 4096;
  firstModel.thinkingLevelsCustomized = false;
  firstModel.customThinkingLevelMap = { low: null, high: "high" };
  const fallback = custom.models.items[1]!;
  fallback.keepWhenUnused = true;
  fallback.apiOverride = "openai-completions";
  const preset = custom.presets.items[0]!;
  if (preset.engine.kind === "ai") {
    preset.engine.modelIds = ["m-main", "m-fallback"];
    preset.engine.thinkingLevelsByModelId = { "m-main": "high", "m-fallback": "minimal" };
  }
  const detect = custom.channels.detect[0]!;
  (detect.config as { thinkingLevelsByModelId?: Record<string, string> }).thinkingLevelsByModelId =
    {
      "m-main": "low",
      "m-fallback": "minimal",
    };
  const accepted = await decodePayload(encodePayload(custom), registry);
  expect(accepted.ok).toBe(true);
  if (accepted.ok) expect(accepted.value.configuration).toEqual(custom);
});

test("configuration payload: rejects invalid references, fields and unknown shapes", async () => {
  const value = await fixture();
  const decode = (candidate: unknown) =>
    decodePayload(encodePayload(candidate as ConfigurationV1), registry);

  const unknownTemplate = clone(value);
  const preset = unknownTemplate.presets.items[0]!;
  if (preset.engine.kind === "ai") preset.engine.defaultTemplateId = "t-none";
  expect(await decode(unknownTemplate)).toMatchObject({
    ok: false,
    issue: { section: "presets", code: "malformed" },
  });

  const orphanSelection = clone(value);
  const orphanPreset = orphanSelection.presets.items[0]!;
  if (orphanPreset.engine.kind === "ai")
    orphanPreset.engine.thinkingLevelsByModelId = { "m-gone": "high" };
  expect(await decode(orphanSelection)).toMatchObject({ ok: false });

  const invalidMap = clone(value);
  invalidMap.models.items[0]!.customThinkingLevelMap = { low: "invalid" as never };
  expect(await decode(invalidMap)).toMatchObject({ ok: false, issue: { section: "models" } });

  const brokenEdge = clone(value);
  brokenEdge.models.items[0]!.providerId = "missing-provider";
  expect(await decode(brokenEdge)).toMatchObject({
    ok: false,
    issue: { section: "models", code: "broken_reference" },
  });

  const duplicateId = clone(value);
  duplicateId.models.items[1]!.id = duplicateId.models.items[0]!.id;
  expect(await decode(duplicateId)).toMatchObject({
    ok: false,
    issue: { section: "models", code: "malformed" },
  });

  const staleCard = clone(value);
  staleCard.translation.quick.cards[0]!.templateId = "t-gone";
  expect(await decode(staleCard)).toMatchObject({
    ok: false,
    issue: { section: "translation", code: "malformed" },
  });

  const filteredItem = clone(value);
  filteredItem.models.items.push({
    ...JSON.parse(JSON.stringify(filteredItem.models.items[0]!)),
    id: "m-unused",
    modelKey: "gpt-4.1-mini",
    origin: "remote",
    enabled: false,
    keepWhenUnused: false,
  });
  expect(await decode(filteredItem)).toMatchObject({
    ok: false,
    issue: { section: "models", code: "malformed" },
  });

  const secretInChannel = clone(value);
  (secretInChannel.channels.ocr[0]!.config as Record<string, unknown>).apiKey = "sk-secret";
  expect(await decode(secretInChannel)).toMatchObject({
    ok: false,
    issue: { section: "channels", code: "malformed" },
  });

  const credentialRef = clone(value);
  Object.assign(credentialRef.presets.items[1]!.engine as object, { credentialRef: "stolen" });
  expect(await decode(credentialRef)).toMatchObject({
    ok: false,
    issue: { section: "presets", code: "malformed" },
  });

  const unknownTop = clone(value) as unknown as Record<string, unknown>;
  unknownTop.history = [];
  const unknownText = JSON.stringify({
    format: "langnext.config",
    version: 1,
    configuration: unknownTop,
  });
  expect(await decodePayload(unknownText, registry)).toMatchObject({
    ok: false,
    issue: { code: "malformed" },
  });
});

test("configuration payload: enforces format, version, duplicate names, numeric bounds and optional credentials", async () => {
  const value = await fixture();
  const text = encodePayload(value);
  const parsed = JSON.parse(text) as Record<string, unknown>;

  const future = JSON.stringify({ ...parsed, version: 2 });
  expect(await decodePayload(future, registry)).toMatchObject({
    ok: false,
    issue: { code: "unsupported_version" },
  });
  const wrongFormat = JSON.stringify({ ...parsed, format: "langnext.quickHistory" });
  expect(await decodePayload(wrongFormat, registry)).toMatchObject({ ok: false });
  const withCredentials = JSON.stringify({ ...parsed, credentials: [] });
  expect((await decodePayload(withCredentials, registry)).ok).toBe(true);
  const withHistory = JSON.stringify({
    ...parsed,
    history: [
      {
        id: crypto.randomUUID(),
        sourceText: "source",
        results: [
          {
            position: 0,
            presetName: "Preset",
            sourceLanguage: "en",
            targetLanguage: "zh",
            text: "译文",
          },
        ],
      },
    ],
  });
  expect((await decodePayload(withHistory, registry)).ok).toBe(false);
  expect((await decodePayload(withHistory, registry, { allowHistory: true })).ok).toBe(true);

  const duplicate = text.replace('"version": 1,', '"version": 1,\n  "version": 1,');
  expect(duplicate).not.toBe(text);
  expect(await decodePayload(duplicate, registry)).toMatchObject({
    ok: false,
    issue: { code: "malformed" },
  });
  const unsafe = text
    .replace('"version": 1', '"version": 1.1')
    .replace('"contextLimit": null', '"contextLimit": 9007199254740993');
  expect(await decodePayload(unsafe, registry)).toMatchObject({
    ok: false,
    issue: { code: "malformed" },
  });
  const polluted = text.replace(
    '"format": "langnext.config"',
    '"__proto__": {}, "format": "langnext.config"',
  );
  expect(await decodePayload(polluted, registry)).toMatchObject({
    ok: false,
    issue: { code: "malformed" },
  });
});
