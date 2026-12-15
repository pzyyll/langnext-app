import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import {
  createDocumentPreferencesStore,
  DOCUMENT_PREFERENCES_STORAGE_KEY,
} from "../../../src/features/document-translation/preferences";
import {
  createImagePreferencesStore,
  IMAGE_PREFERENCES_STORAGE_KEY,
} from "../../../src/features/image-translation/preferences";
import {
  createLanguageDetectionPreferencesStore,
  LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
} from "../../../src/features/language-detection/preferences";
import {
  DETECT_COLLECTION_STORAGE_KEY,
  detectChannels,
} from "../../../src/features/language-detection/store";
import { MODELS_STORAGE_KEY, PROVIDERS_STORAGE_KEY } from "../../../src/features/models/persistence";
import { loadModelsState, saveChannelDraft } from "../../../src/features/models/store";
import { PRESETS_STORAGE_KEY, createPresetsStore } from "../../../src/features/presets/store";
import {
  createQuickTranslatePreferencesStore,
  QUICK_TRANSLATE_PREFERENCES_KEY,
} from "../../../src/features/quick-translate/preferences";
import { APPEARANCE_STORAGE_KEY, selectAppearance } from "../../../src/features/settings/appearance";
import { LANGUAGE_STORAGE_KEY, selectLanguage } from "../../../src/features/settings/language";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";

initializeIntegrations();
const registry = getIntegrationRegistry();

const READ_ORDER = [
  LANGUAGE_STORAGE_KEY,
  APPEARANCE_STORAGE_KEY,
  LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
  PRESETS_STORAGE_KEY,
  DETECT_COLLECTION_STORAGE_KEY,
  "integrations.ocr.v1",
  "integrations.tts.v1",
  DICTIONARY_CHANNELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
  MODELS_STORAGE_KEY,
  QUICK_TRANSLATE_PREFERENCES_KEY,
  IMAGE_PREFERENCES_STORAGE_KEY,
  DOCUMENT_PREFERENCES_STORAGE_KEY,
];

async function editStored(key: string, edit: (parsed: any) => void): Promise<void> {
  const raw = await Storage.getItem(key);
  if (raw === null) throw new Error(`missing key ${key}`);
  const parsed = JSON.parse(raw);
  edit(parsed);
  await Storage.setItem(key, JSON.stringify(parsed));
}

async function storageFingerprint(): Promise<string> {
  const keys = (await Storage.keys()).sort();
  const entries: Array<[string, string | null]> = [];
  for (const key of keys) entries.push([key, await Storage.getItem(key)]);
  return JSON.stringify(entries);
}

test("configuration isolation: records written by the real stores never leak local markers or unknown fields", async () => {
  const credentialMarker = "RAW-CREDENTIAL-MARKER-7f3a";
  const credentialRefMarker = "CREDENTIAL-REFERENCE-MARKER-7f3a";
  const unknownMarker = "UNCLASSIFIED-FIELD-MARKER-7f3a";
  const localPathMarker = "C:\\LOCAL-PATH-MARKER-7f3a\\dictionary";
  const historyMarker = "HISTORY-CONTENT-MARKER-7f3a";
  const syncErrorMessage = "SYNC-ERROR-MARKER-7f3a";
  const markers = [
    credentialMarker,
    credentialRefMarker,
    unknownMarker,
    localPathMarker,
    historyMarker,
    syncErrorMessage,
  ];
  const adapter = {
    getItem: (key: string) => Storage.getItem(key),
    setItem: (key: string, value: string) => Storage.setItem(key, value),
    removeItem: (key: string) => Storage.removeItem(key),
  };

  await Storage.clear();
  try {
    await loadModelsState();
    await selectLanguage("zh-CN");
    await selectAppearance("dark");
    const detection = createLanguageDetectionPreferencesStore(adapter, {
      channels: { order: () => [], binding: () => null },
    });
    await detection.load();
    await detection.setPreference("nativeLanguage", "zh");
    await detection.setPreference("preferredTranslationLanguage", "en");

    const stagedModel: ProviderModel = {
      id: "m-iso",
      providerId: "ch-iso",
      modelKey: "iso-model",
      origin: "manual",
      syncStatus: "active",
      enabled: true,
      keepWhenUnused: true,
      displayName: "Iso Model",
      displayNameOverride: "Iso Model Override",
      apiOverride: null,
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 32000,
      maxTokens: 4096,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: false,
      customThinkingLevelMap: null,
      lastSeenAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const channel = await saveChannelDraft({
      id: "ch-iso",
      presetId: "openai",
      displayName: "Isolated OpenAI",
      defaultApi: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      credential: credentialMarker,
      enabled: true,
      allowInsecureHttp: false,
      models: [stagedModel],
    });
    expect(channel.id).toBe("ch-iso");

    const presets = createPresetsStore(adapter, () => [{ id: "m-iso" }]);
    await presets.load();
    const aiPreset = await presets.save({
      name: "Isolated AI Preset",
      enabled: true,
      engine: {
        kind: "ai",
        modelIds: ["m-iso"],
        thinkingLevelsByModelId: { "m-iso": "high" },
        templates: [
          {
            id: "tpl-iso",
            name: "Default",
            systemTemplate: "Translate carefully.",
            userTemplate: "{{text}}",
          },
        ],
        defaultTemplateId: "tpl-iso",
      },
    });
    await presets.save({
      name: "Isolated DeepL",
      enabled: true,
      engine: { kind: "deepl", apiKey: credentialMarker },
    });

    await detectChannels.load();
    const savedDetect = await detectChannels.save(
      "ai",
      { modelIds: ["m-iso"], thinkingLevelsByModelId: { "m-iso": "low" } },
      { mode: "replace", value: { apiKey: credentialMarker } },
    );
    expect(savedDetect.ok).toBe(true);

    const quick = createQuickTranslatePreferencesStore(adapter);
    await quick.load();
    await quick.savePopupState({
      autoTranslate: true,
      markdownEnabled: true,
      sourceLanguage: "en",
      targetLanguage: "zh",
      cards: [
        { id: "card-iso", presetId: aiPreset.id, templateId: "tpl-iso", collapsed: false },
      ],
    });
    const image = createImagePreferencesStore(adapter);
    await image.load();
    await image.setPreset(aiPreset.id);
    await image.setOcr("paddle");
    await image.setSource("zh");
    await image.setTarget("en");
    const document = createDocumentPreferencesStore(adapter);
    await document.load();
    await document.remember({
      presetId: aiPreset.id,
      route: "local",
      sourceLanguage: "en",
      targetLanguage: "ja",
    });

    // Inject unclassified fields, local references and local-only records after the real saves.
    await editStored(PROVIDERS_STORAGE_KEY, (list: any[]) => {
      list[0].extraField = unknownMarker;
      list[0].modelsLastSyncError = syncErrorMessage;
      list[0].modelsLastSyncedAt = "2026-02-02T00:00:00.000Z";
      list[0].credentialRef = credentialRefMarker;
    });
    await editStored(MODELS_STORAGE_KEY, (list: any[]) => {
      list[0].extraField = unknownMarker;
      list[0].capabilities.extra = unknownMarker;
    });
    await editStored(PRESETS_STORAGE_KEY, (data: any) => {
      for (const item of data.items) item.engine.extraField = unknownMarker;
      const deepl = data.items.find((item: any) => item.engine.kind === "deepl");
      deepl.engine.credentialRef = credentialRefMarker;
    });
    await editStored(DETECT_COLLECTION_STORAGE_KEY, (data: any) => {
      data.channels.ai.extraField = unknownMarker;
      data.channels.ai.config.extraField = unknownMarker;
      data.channels.ai.credentialRef = credentialRefMarker;
    });
    await editStored(LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY, (data: any) => {
      data.extraField = unknownMarker;
    });
    await editStored(QUICK_TRANSLATE_PREFERENCES_KEY, (data: any) => {
      data.extraField = unknownMarker;
      data.cards[0].extraField = unknownMarker;
    });
    await editStored(IMAGE_PREFERENCES_STORAGE_KEY, (data: any) => {
      data.extraField = unknownMarker;
    });
    await editStored(DOCUMENT_PREFERENCES_STORAGE_KEY, (data: any) => {
      data.extraField = unknownMarker;
    });
    await Storage.setItem(
      DICTIONARY_CHANNELS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        order: ["local"],
        channels: {
          local: {
            enabled: true,
            configured: true,
            config: { dictionaryPaths: [localPathMarker], installedRevision: 9 },
            credentialRef: null,
          },
        },
      }),
    );
    await Storage.setItem("imageTranslation.history.v1", JSON.stringify([{ text: historyMarker }]));
    await Storage.setItem("sync.state.v1", historyMarker);

    const before = await storageFingerprint();
    const reads: string[] = [];
    const allowed = new Set(READ_ORDER);
    const reader = {
      getItem: async (key: string) => {
        reads.push(key);
        if (!allowed.has(key)) throw new Error(`forbidden key ${key}`);
        return Storage.getItem(key);
      },
    };
    const result = await readConfiguration(reader, registry);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(reads).toEqual(READ_ORDER);
    expect(await storageFingerprint()).toBe(before);

    const serialized = JSON.stringify(result);
    for (const marker of markers) expect(serialized).not.toContain(marker);
    expect(result.value.general.language).toBe("zh-CN");
    expect(result.value.models.providers.map((entry) => entry.id)).toContain("ch-iso");
    expect(result.value.models.items.map((entry) => entry.id)).toContain("m-iso");
    expect(result.value.presets.items.map((entry) => entry.id)).toContain(aiPreset.id);
    expect(result.value.channels.detect.map((entry) => entry.id)).toEqual(["ai"]);
    expect(result.value.channels.dictionary).toEqual([]);
    expect(result.value.translation.quick.cards.map((card) => card.id)).toEqual(["card-iso"]);
    expect(result.value.translation.image.presetId).toBe(aiPreset.id);
    expect(result.value.translation.document.presetId).toBe(aiPreset.id);

    // A corrupt record reports only its fixed issue and never copies the bad value.
    await Storage.setItem(LANGUAGE_STORAGE_KEY, `invalid-${unknownMarker}`);
    const corrupt = await readConfiguration(reader, registry);
    expect(corrupt).toEqual({ ok: false, issue: { section: "general", code: "malformed" } });
    expect(JSON.stringify(corrupt)).not.toContain(unknownMarker);
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
  } finally {
    await Storage.clear();
  }
});
