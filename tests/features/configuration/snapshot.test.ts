import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY } from "../../../src/features/language-detection/preferences";
import { DETECT_COLLECTION_STORAGE_KEY } from "../../../src/features/language-detection/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../../../src/features/ocr/store";
import { TTS_CHANNELS_STORAGE_KEY } from "../../../src/features/tts/store";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import {
  deleteChannel,
  loadModelsState,
  saveChannelDraft,
} from "../../../src/features/models/store";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/persistence";
import { QUICK_TRANSLATE_PREFERENCES_KEY } from "../../../src/features/quick-translate/preferences";
import { IMAGE_PREFERENCES_STORAGE_KEY } from "../../../src/features/image-translation/preferences";
import { DOCUMENT_PREFERENCES_STORAGE_KEY } from "../../../src/features/document-translation/preferences";
import { APPEARANCE_STORAGE_KEY } from "../../../src/features/settings/appearance";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";
import {
  acknowledgeConfigurationReview,
  beginConfigurationWrite,
  configurationAccessState,
  configurationReviewRequired,
  onConfigurationCommitted,
  runConfigurationWrite,
  type ConfigurationCommittedEvent,
} from "../../../src/framework/configuration-access";
import { createLanguageDetectionPreferencesStore } from "../../../src/features/language-detection/preferences";
import { createImagePreferencesStore } from "../../../src/features/image-translation/preferences";
import { createPresetsStore } from "../../../src/features/presets/store";

initializeIntegrations();
const registry = getIntegrationRegistry();

const READ_ORDER = [
  LANGUAGE_STORAGE_KEY,
  APPEARANCE_STORAGE_KEY,
  LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
  PRESETS_STORAGE_KEY,
  DETECT_COLLECTION_STORAGE_KEY,
  OCR_CHANNELS_STORAGE_KEY,
  TTS_CHANNELS_STORAGE_KEY,
  DICTIONARY_CHANNELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
  MODELS_STORAGE_KEY,
  QUICK_TRANSLATE_PREFERENCES_KEY,
  IMAGE_PREFERENCES_STORAGE_KEY,
  DOCUMENT_PREFERENCES_STORAGE_KEY,
];

function readerOf(storage: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads,
    reader: {
      getItem: async (key: string) => {
        reads.push(key);
        return storage[key] ?? null;
      },
    },
  };
}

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

function storedChannel(
  config: unknown,
  options: { enabled?: boolean; configured?: boolean; credentialRef?: string | null } = {},
) {
  return {
    enabled: options.enabled ?? true,
    configured: options.configured ?? true,
    config,
    credentialRef: options.credentialRef ?? null,
  };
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
      model({
        id: "m-fallback",
        modelKey: "gpt-4.1",
        enabled: false,
        keepWhenUnused: false,
        displayName: "GPT-4.1",
      }),
      model({
        id: "m-unused",
        modelKey: "gpt-4.1-mini",
        enabled: false,
        keepWhenUnused: false,
        displayName: "GPT-4.1 mini",
      }),
    ]),
    [PRESETS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      items: [
        aiPreset("p-ai", ["m-main"], { thinkingLevelsByModelId: { "m-main": "high" } }),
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

test("configuration: a disabled remote model referenced only by a fallback AI channel stays in the graph", async () => {
  const storage = baseStorage();
  const before = JSON.stringify(storage);
  const ok = await readConfiguration(readerOf(storage).reader, registry);
  expect(ok.ok).toBe(true);
  if (!ok.ok) return;
  expect(ok.value.models.items.map((item) => item.id)).toContain("m-fallback");
  expect(ok.value.models.items.find((item) => item.id === "m-fallback")!.enabled).toBe(false);
  expect(ok.value.models.items.map((item) => item.id)).not.toContain("m-unused");
  expect(ok.value.models.providers.map((item) => item.id)).toEqual(["ch-openai"]);
  expect(JSON.stringify(storage)).toBe(before);

  const models = JSON.parse(storage[MODELS_STORAGE_KEY]!) as Array<{ id: string }>;
  storage[MODELS_STORAGE_KEY] = JSON.stringify(models.filter((item) => item.id !== "m-fallback"));
  expect(await readConfiguration(readerOf(storage).reader, registry)).toEqual({
    ok: false,
    issue: { section: "models", code: "broken_reference" },
  });
});

test("configuration: empty installation returns complete defaults in declared field order", async () => {
  const { reader, reads } = readerOf({});
  const result = await readConfiguration(reader, registry);
  expect(result).toEqual({
    ok: true,
    value: {
      version: 1,
      general: {
        language: "system",
        appearance: "system",
        nativeLanguage: null,
        preferredTranslationLanguage: null,
      },
      models: { providers: [], items: [] },
      presets: { items: [] },
      channels: { detect: [], ocr: [], tts: [], dictionary: [] },
      translation: {
        quick: {
          sourceLanguage: null,
          targetLanguage: null,
          autoTranslate: false,
          markdownEnabled: false,
          cards: [],
        },
        image: { sourceLanguage: "auto", targetLanguage: "auto", presetId: null },
        document: {
          sourceLanguage: "auto",
          targetLanguage: "auto",
          presetId: null,
          route: null,
        },
      },
    },
  });
  if (!result.ok) return;
  expect(Object.keys(result.value)).toEqual([
    "version",
    "general",
    "models",
    "presets",
    "channels",
    "translation",
  ]);
  expect(Object.keys(result.value.channels)).toEqual(["detect", "ocr", "tts", "dictionary"]);
  expect(Object.keys(result.value.translation)).toEqual(["quick", "image", "document"]);
  expect(reads).toEqual(READ_ORDER);
});

test("configuration: the complete graph is assembled from live owners", async () => {
  const storage = baseStorage();
  const { reader, reads } = readerOf(storage);
  const result = await readConfiguration(reader, registry);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.general).toEqual({
    language: "zh-CN",
    appearance: "dark",
    nativeLanguage: "zh",
    preferredTranslationLanguage: "en",
  });
  expect(result.value.models.items.map((item) => item.id)).toEqual(["m-fallback", "m-main"]);
  expect(result.value.presets.items.map((item) => item.id)).toEqual(["p-ai", "p-deepl"]);
  expect(result.value.channels.detect[0]).toEqual({
    id: "ai",
    enabled: true,
    config: {
      modelIds: ["m-main", "m-fallback"],
      thinkingLevelsByModelId: { "m-main": "low" },
    },
  });
  expect(result.value.channels.ocr).toEqual([
    { id: "baidu", enabled: true, config: { operation: "accurate" } },
  ]);
  expect(result.value.translation.quick.cards.map((card) => card.id)).toEqual(["c1", "c2"]);
  expect(reads).toEqual(READ_ORDER);
});

test("configuration: reference errors block capture and stale last-used choices are pruned without writes", async () => {
  const storage = baseStorage();
  // Add a second AI preset whose template is not owned by the first preset.
  const presets = JSON.parse(storage[PRESETS_STORAGE_KEY]!) as { items: unknown[] };
  presets.items.push(aiPreset("p-ai-2", ["m-main"], {}, [template("t3", "sys3")]));
  storage[PRESETS_STORAGE_KEY] = JSON.stringify(presets);
  const quick = JSON.parse(storage[QUICK_TRANSLATE_PREFERENCES_KEY]!);
  quick.cards = [
    { id: "keep-t1", presetId: "p-ai", templateId: "t1", collapsed: false },
    { id: "missing-template", presetId: "p-ai", templateId: "t-none", collapsed: false },
    { id: "gone-preset", presetId: "p-gone", templateId: "t1", collapsed: false },
    { id: "deepl-template", presetId: "p-deepl", templateId: "t1", collapsed: false },
    { id: "foreign-template", presetId: "p-ai-2", templateId: "t1", collapsed: false },
  ];
  storage[QUICK_TRANSLATE_PREFERENCES_KEY] = JSON.stringify(quick);
  storage[IMAGE_PREFERENCES_STORAGE_KEY] = JSON.stringify({
    version: 1,
    presetId: "p-gone",
    ocrId: "paddle",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });
  storage[DOCUMENT_PREFERENCES_STORAGE_KEY] = JSON.stringify({
    version: 1,
    presetId: "p-missing",
    route: "local",
    sourceLanguage: "en",
    targetLanguage: "ja",
  });
  const before = JSON.stringify(storage);

  const result = await readConfiguration(readerOf(storage).reader, registry);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.translation.quick.cards).toEqual([
    { id: "keep-t1", presetId: "p-ai", templateId: "t1" },
    { id: "missing-template", presetId: "p-ai", templateId: null },
    { id: "deepl-template", presetId: "p-deepl", templateId: null },
    { id: "foreign-template", presetId: "p-ai-2", templateId: null },
  ]);
  expect(result.value.translation.image.presetId).toBeNull();
  expect(result.value.translation.document.presetId).toBeNull();
  expect(JSON.stringify(storage)).toBe(before);

  const missingModel = baseStorage();
  const presetItems = JSON.parse(missingModel[PRESETS_STORAGE_KEY]!).items as Array<{
    engine: { modelIds?: string[] };
  }>;
  presetItems[0]!.engine.modelIds = ["m-vanished"];
  (presetItems[0]!.engine as { thinkingLevelsByModelId?: unknown }).thinkingLevelsByModelId = {
    "m-vanished": "high",
  };
  missingModel[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: presetItems });
  expect(await readConfiguration(readerOf(missingModel).reader, registry)).toEqual({
    ok: false,
    issue: { section: "models", code: "broken_reference" },
  });

  const badDefault = baseStorage();
  const badItems = JSON.parse(badDefault[PRESETS_STORAGE_KEY]!).items as Array<{
    engine: { defaultTemplateId?: string };
  }>;
  badItems[0]!.engine.defaultTemplateId = "t-missing";
  badDefault[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: badItems });
  expect(await readConfiguration(readerOf(badDefault).reader, registry)).toEqual({
    ok: false,
    issue: { section: "presets", code: "malformed" },
  });
});

test("configuration: deterministic JSON ignores map insertion order and local metadata", async () => {
  const storage = baseStorage();
  const reordered: Record<string, string> = { ...storage };
  const detection = JSON.parse(storage[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]!);
  reordered[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY] = JSON.stringify({
    preferredTranslationLanguage: detection.preferredTranslationLanguage,
    nativeLanguage: detection.nativeLanguage,
    version: detection.version,
  });
  const models = JSON.parse(storage[MODELS_STORAGE_KEY]!) as Array<Record<string, unknown>>;
  models[0]!.displayName = "Renamed by discovery";
  models[0]!.syncStatus = "missing";
  models[0]!.lastSeenAt = "2026-03-01T00:00:00.000Z";
  models[0]!.updatedAt = "2026-03-01T00:00:00.000Z";
  models[0]!.thinkingLevels = ["high"];
  models[0]!.reasoning = true;
  models[0]!.thinkingLevelMap = { high: "high" };
  reordered[MODELS_STORAGE_KEY] = JSON.stringify(models);
  const providers = JSON.parse(storage[PROVIDERS_STORAGE_KEY]!) as Array<Record<string, unknown>>;
  providers[0]!.revision = 9;
  providers[0]!.hasCredential = false;
  providers[0]!.updatedAt = "2026-03-01T00:00:00.000Z";
  providers[0]!.modelsLastSyncedAt = "2026-03-01T00:00:00.000Z";
  reordered[PROVIDERS_STORAGE_KEY] = JSON.stringify(providers);
  const presets = JSON.parse(storage[PRESETS_STORAGE_KEY]!) as {
    items: Array<Record<string, unknown>>;
  };
  presets.items[0]!.updatedAt = "2026-03-01T00:00:00.000Z";
  (presets.items[1] as { engine: Record<string, unknown> }).engine.credentialRef = "another-ref";
  reordered[PRESETS_STORAGE_KEY] = JSON.stringify(presets);
  const quick = JSON.parse(storage[QUICK_TRANSLATE_PREFERENCES_KEY]!);
  quick.doubleCopyEnabled = true;
  quick.cards[0].collapsed = true;
  quick.cards[0].presetId = quick.cards[0].presetId;
  reordered[QUICK_TRANSLATE_PREFERENCES_KEY] = JSON.stringify(quick);
  const image = JSON.parse(storage[IMAGE_PREFERENCES_STORAGE_KEY]!);
  image.ocrId = "baidu";
  reordered[IMAGE_PREFERENCES_STORAGE_KEY] = JSON.stringify(image);

  const first = await readConfiguration(readerOf(storage).reader, registry);
  const second = await readConfiguration(readerOf(reordered).reader, registry);
  expect(first.ok).toBe(true);
  if (!first.ok || !second.ok) return;
  expect(JSON.stringify(second.value)).toBe(JSON.stringify(first.value));

  const changed = (mutate: (copy: typeof storage) => void) => {
    const copy = { ...storage };
    mutate(copy);
    return readConfiguration(readerOf(copy).reader, registry);
  };
  const enabledModel = await changed((copy) => {
    const list = JSON.parse(copy[MODELS_STORAGE_KEY]!) as Array<Record<string, unknown>>;
    list[1]!.enabled = true;
    copy[MODELS_STORAGE_KEY] = JSON.stringify(list);
  });
  const overrideModel = await changed((copy) => {
    const list = JSON.parse(copy[MODELS_STORAGE_KEY]!) as Array<Record<string, unknown>>;
    list[0]!.apiOverride = "openai-responses";
    copy[MODELS_STORAGE_KEY] = JSON.stringify(list);
  });
  const reorderedFallback = await changed((copy) => {
    const data = JSON.parse(copy[PRESETS_STORAGE_KEY]!) as {
      items: Array<{ engine: Record<string, unknown> }>;
    };
    data.items[0]!.engine.modelIds = ["m-fallback", "m-main"];
    copy[PRESETS_STORAGE_KEY] = JSON.stringify(data);
  });
  const changedThinking = await changed((copy) => {
    const data = JSON.parse(copy[PRESETS_STORAGE_KEY]!) as {
      items: Array<{ engine: Record<string, unknown> }>;
    };
    data.items[0]!.engine.thinkingLevelsByModelId = { "m-main": "low" };
    copy[PRESETS_STORAGE_KEY] = JSON.stringify(data);
  });
  const editedPrompt = await changed((copy) => {
    const data = JSON.parse(copy[PRESETS_STORAGE_KEY]!) as {
      items: Array<{ engine: { templates?: Array<{ systemTemplate: string }> } }>;
    };
    data.items[0]!.engine.templates![0]!.systemTemplate = "edited prompt";
    copy[PRESETS_STORAGE_KEY] = JSON.stringify(data);
  });
  const original = JSON.stringify(first.value);
  for (const result of [
    enabledModel,
    overrideModel,
    reorderedFallback,
    changedThinking,
    editedPrompt,
  ]) {
    expect(result.ok).toBe(true);
    if (result.ok) expect(JSON.stringify(result.value)).not.toBe(original);
  }
});

test("configuration: reports the first failure in read order with fixed codes only", async () => {
  const issueOf = async (mutate: (copy: Record<string, string>) => void) => {
    const copy = baseStorage();
    mutate(copy);
    const result = await readConfiguration(readerOf(copy).reader, registry);
    return result.ok ? null : result.issue;
  };
  expect(
    await issueOf((copy) => {
      copy[LANGUAGE_STORAGE_KEY] = "unknown";
      copy[PRESETS_STORAGE_KEY] = "not json";
    }),
  ).toEqual({ section: "general", code: "malformed" });
  expect(
    await issueOf((copy) => {
      copy[PRESETS_STORAGE_KEY] = "not json";
      copy[OCR_CHANNELS_STORAGE_KEY] = "not json";
    }),
  ).toEqual({ section: "presets", code: "malformed" });
  expect(
    await issueOf((copy) => {
      copy[OCR_CHANNELS_STORAGE_KEY] = "not json";
      copy[MODELS_STORAGE_KEY] = "not json";
    }),
  ).toEqual({ section: "channels", code: "malformed" });
  expect(
    await issueOf((copy) => {
      copy[MODELS_STORAGE_KEY] = "not json";
      copy[QUICK_TRANSLATE_PREFERENCES_KEY] = "not json";
    }),
  ).toEqual({ section: "models", code: "malformed" });
  expect(
    await issueOf((copy) => {
      copy[QUICK_TRANSLATE_PREFERENCES_KEY] = "not json";
    }),
  ).toEqual({ section: "translation", code: "malformed" });
});

test("configuration: only exact portable keys are read and markers never leak", async () => {
  const storage = baseStorage();
  const marker = "PRIVATE-SECRET-MARKER";
  storage[`models.v2.credentials.ch-openai`] = marker;
  storage["secret.detect.abc"] = marker;
  storage["imageTranslation.history.v1"] = marker;
  const { reader, reads } = readerOf(storage);
  const result = await readConfiguration(reader, registry);
  expect(result.ok).toBe(true);
  expect(reads).toEqual(READ_ORDER);
  expect(JSON.stringify(result)).not.toContain(marker);

  storage[LANGUAGE_STORAGE_KEY] = "bad-language";
  const failed = await readConfiguration(readerOf(storage).reader, registry);
  expect(JSON.stringify(failed)).not.toContain(marker);
  expect(failed).toEqual({ ok: false, issue: { section: "general", code: "malformed" } });
});

test("configuration: an active writer at entry or a generation change during a read yields busy and recovers", async () => {
  const storage = baseStorage();
  const write = beginConfigurationWrite("models");
  expect(await readConfiguration(readerOf(storage).reader, registry)).toEqual({
    ok: false,
    issue: { section: "snapshot", code: "busy" },
  });
  write.commit();
  expect((await readConfiguration(readerOf(storage).reader, registry)).ok).toBe(true);

  let injected = false;
  const hooked = {
    getItem: async (key: string) => {
      const value = storage[key] ?? null;
      if (!injected && key === PRESETS_STORAGE_KEY) {
        injected = true;
        await runConfigurationWrite("general", async () => {});
      }
      return value;
    },
  };
  expect(await readConfiguration(hooked, registry)).toEqual({
    ok: false,
    issue: { section: "snapshot", code: "busy" },
  });
  expect((await readConfiguration(readerOf(storage).reader, registry)).ok).toBe(true);
  expect(configurationAccessState().activeWriters).toBe(0);
});

test("configuration: one committed event per successful logical save, never for failures", async () => {
  const events: ConfigurationCommittedEvent[] = [];
  const off = onConfigurationCommitted((event) => events.push(event));

  await runConfigurationWrite("presets", async () => {});
  expect(events).toEqual([{ owner: "presets", credentialOnly: false }]);
  expect(Object.keys(events[0]!).sort()).toEqual(["credentialOnly", "owner"]);

  await runConfigurationWrite("models", async () => {}, { credentialOnly: () => true });
  expect(events[1]).toEqual({ owner: "models", credentialOnly: true });

  try {
    await runConfigurationWrite("general", async () => {
      throw new Error("secret-value-should-not-leak");
    });
  } catch {
    // expected failure
  }
  expect(events).toHaveLength(2);
  expect(configurationReviewRequired("general")).toBe(true);
  acknowledgeConfigurationReview("general");
  expect(configurationReviewRequired("general")).toBe(false);

  await runConfigurationWrite("general", async () => {});
  expect(events).toHaveLength(3);
  expect(JSON.stringify(events)).not.toContain("secret-value-should-not-leak");

  off();
  await runConfigurationWrite("presets", async () => {});
  expect(events).toHaveLength(3);
});

test("configuration: a failed real store save requires review until a clean retry emits one event", async () => {
  let failWrite = true;
  const storage = {
    getItem: async (_key: string) => null as string | null,
    setItem: async (_key: string, _value: string) => {
      if (failWrite) throw new Error("disk full");
    },
  };
  const channels = { order: () => [], binding: () => null };
  const store = createLanguageDetectionPreferencesStore(storage, { channels });
  const events: ConfigurationCommittedEvent[] = [];
  const off = onConfigurationCommitted((event) => events.push(event));

  await store.load();
  expect(events).toEqual([]);

  const failed = await store.setPreference("nativeLanguage", "zh");
  expect(failed.ok).toBe(false);
  expect(configurationReviewRequired("general")).toBe(true);
  expect(events).toEqual([]);

  failWrite = false;
  const retried = await store.setPreference("nativeLanguage", "zh");
  expect(retried).toEqual({ ok: true });
  expect(configurationReviewRequired("general")).toBe(false);
  expect(events).toEqual([{ owner: "general", credentialOnly: false }]);
  off();
});

test("configuration: translation and preset store saves emit events once and stay wrapped", async () => {
  const events: ConfigurationCommittedEvent[] = [];
  const off = onConfigurationCommitted((event) => events.push(event));
  const imageBacking = new Map<string, string>();
  const image = createImagePreferencesStore({
    getItem: async (key) => imageBacking.get(key) ?? null,
    setItem: async (key, value) => {
      imageBacking.set(key, value);
    },
  });
  await image.load();
  await image.setPreset("p-1");
  expect(events).toEqual([{ owner: "translation", credentialOnly: false }]);

  events.length = 0;
  const presetBacking = new Map<string, string>();
  const presets = createPresetsStore(
    {
      getItem: async (key) => presetBacking.get(key) ?? null,
      setItem: async (key, value) => {
        presetBacking.set(key, value);
      },
      removeItem: async (key) => {
        presetBacking.delete(key);
      },
    },
    () => [],
  );
  await presets.load();
  expect(events).toEqual([]);
  const saved = await presets.save({
    name: "Google Web Preset",
    enabled: true,
    engine: { kind: "google-web" },
  });
  expect(events).toEqual([{ owner: "presets", credentialOnly: false }]);
  await presets.rename(saved.id, "Renamed Preset");
  expect(events).toHaveLength(2);
  off();
});

test("configuration: a real model draft save paused between provider and model writes returns busy", async () => {
  const originalSetItem = Storage.setItem;
  const originalGetItem = Storage.getItem;
  await Storage.clear();
  try {
    for (const [key, value] of Object.entries(baseStorage())) {
      await originalSetItem.call(Storage, key, value);
    }
    await loadModelsState();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let signalPaused!: () => void;
    const paused = new Promise<void>((resolve) => {
      signalPaused = resolve;
    });
    let hold = true;
    Storage.setItem = async (key: string, value: string) => {
      if (hold && key === MODELS_STORAGE_KEY) {
        hold = false;
        signalPaused();
        await gate;
      }
      return originalSetItem.call(Storage, key, value);
    };

    const saving = saveChannelDraft({
      id: "ch-busy",
      presetId: "openai",
      displayName: "Busy Channel",
      defaultApi: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      credential: "sk-busy",
      enabled: true,
      allowInsecureHttp: false,
      models: [
        model({
          id: "m-busy",
          providerId: "ch-busy",
          modelKey: "busy-model",
          origin: "manual",
          keepWhenUnused: true,
          enabled: true,
        }) as unknown as ProviderModel,
      ],
    });
    await paused;

    const providersStored = JSON.parse(
      (await originalGetItem.call(Storage, PROVIDERS_STORAGE_KEY)) ?? "[]",
    ) as Array<{ id: string }>;
    expect(providersStored.map((entry) => entry.id)).toContain("ch-busy");
    expect(await originalGetItem.call(Storage, MODELS_STORAGE_KEY)).not.toContain("m-busy");

    const reader = { getItem: async (key: string) => originalGetItem.call(Storage, key) };
    expect(await readConfiguration(reader, registry)).toEqual({
      ok: false,
      issue: { section: "snapshot", code: "busy" },
    });

    release();
    await saving;
    const complete = await readConfiguration(reader, registry);
    expect(complete.ok).toBe(true);
    if (!complete.ok) return;
    expect(complete.value.models.providers.map((entry) => entry.id)).toContain("ch-busy");
    expect(complete.value.models.items.map((entry) => entry.modelKey)).toContain("busy-model");
  } finally {
    Storage.setItem = originalSetItem;
    await Storage.clear();
  }
});

test("configuration: a rejected sibling write keeps the guard active until every started write settles", async () => {
  const originalSetItem = Storage.setItem;
  await Storage.clear();
  try {
    for (const [key, value] of Object.entries(baseStorage())) {
      await originalSetItem.call(Storage, key, value);
    }
    // This test verifies write-guard lifetime during deletion, so remove the sole-model preset blocker.
    await Storage.removeItem(PRESETS_STORAGE_KEY);
    await loadModelsState();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    Storage.setItem = async (key: string, value: string) => {
      if (key === PROVIDERS_STORAGE_KEY) throw new Error("provider write failed");
      if (key === MODELS_STORAGE_KEY) {
        signalStarted();
        await gate;
      }
      return originalSetItem.call(Storage, key, value);
    };

    let thrown: unknown = null;
    const deletion = deleteChannel("ch-openai").catch((error: unknown) => {
      thrown = error;
    });
    await started;
    expect(await readConfiguration({ getItem: async () => null }, registry)).toEqual({
      ok: false,
      issue: { section: "snapshot", code: "busy" },
    });
    expect(configurationAccessState().activeWriters).toBe(1);

    release();
    await deletion;
    expect(thrown).not.toBeNull();
    expect(configurationAccessState().activeWriters).toBe(0);
    expect(configurationReviewRequired("models")).toBe(true);
    acknowledgeConfigurationReview("models");
  } finally {
    Storage.setItem = originalSetItem;
    await Storage.clear();
  }
});
