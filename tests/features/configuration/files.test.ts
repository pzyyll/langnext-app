import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import type { HistorySnapshot } from "langnext-native";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import {
  readConfiguration,
  type ConfigurationV1,
} from "../../../src/features/configuration/snapshot";
import { decodePayload } from "../../../src/features/configuration/payload";
import {
  ConfigurationFileError,
  exportConfiguration,
  inspectFile,
  inspectPickedConfigurationFile,
  pickConfigurationFile,
} from "../../../src/features/configuration/files";
import type { ConfigurationFilePorts } from "../../../src/platform/configuration-files";
import { LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY } from "../../../src/features/language-detection/preferences";
import {
  DETECT_COLLECTION_STORAGE_KEY,
  detectChannels,
} from "../../../src/features/language-detection/store";
import { OCR_CHANNELS_STORAGE_KEY, ocrChannels } from "../../../src/features/ocr/store";
import { TTS_CHANNELS_STORAGE_KEY, ttsChannels } from "../../../src/features/tts/store";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
  loadModelsState,
} from "../../../src/features/models/store";
import { PRESETS_STORAGE_KEY, presetsStore } from "../../../src/features/presets/store";
import { QUICK_TRANSLATE_PREFERENCES_KEY } from "../../../src/features/quick-translate/preferences";
import { IMAGE_PREFERENCES_STORAGE_KEY } from "../../../src/features/image-translation/preferences";
import { DOCUMENT_PREFERENCES_STORAGE_KEY } from "../../../src/features/document-translation/preferences";
import { APPEARANCE_STORAGE_KEY } from "../../../src/features/settings/appearance";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";

initializeIntegrations();
const registry = getIntegrationRegistry();
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: "ch-openai",
    presetId: "openai",
    displayName: "OpenAI Main",
    defaultApi: "openai-completions",
    baseUrl: "https://api.example.test/v1",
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

function template(id: string) {
  return {
    id,
    name: `Template ${id}`,
    systemTemplate: "translate — 翻译",
    userTemplate: "{{text}}",
  };
}

function storedPreset(id: string, engine: Record<string, unknown>) {
  return {
    id,
    name: `Preset ${id}`,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine,
  };
}

function collection(order: string[], channels: Record<string, unknown>): string {
  return JSON.stringify({ version: 1, order, channels });
}

function storedChannel(config: unknown, credentialRef: string | null) {
  return { enabled: true, configured: true, config, credentialRef };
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
      model({ id: "m-fallback", modelKey: "gpt-4.1", enabled: false }),
    ]),
    [PRESETS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      items: [
        storedPreset("p-ai", {
          kind: "ai",
          modelIds: ["m-main"],
          templates: [template("t1")],
          defaultTemplateId: "t1",
        }),
        storedPreset("p-deepl", { kind: "deepl", credentialRef: "ref-deepl" }),
      ],
    }),
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["ai"], {
      ai: storedChannel({ modelIds: ["m-main", "m-fallback"] }, null),
    }),
    [OCR_CHANNELS_STORAGE_KEY]: collection(["baidu"], {
      baidu: storedChannel({ operation: "accurate" }, "baidu-ref"),
    }),
    [TTS_CHANNELS_STORAGE_KEY]: collection([], {}),
    [DICTIONARY_CHANNELS_STORAGE_KEY]: collection([], {}),
    [QUICK_TRANSLATE_PREFERENCES_KEY]: JSON.stringify({
      version: 1,
      doubleCopyEnabled: false,
      autoTranslate: false,
      markdownEnabled: false,
      sourceLanguage: "en",
      targetLanguage: "zh",
      cards: [],
    }),
    [IMAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      presetId: null,
      sourceLanguage: "auto",
      targetLanguage: "auto",
    }),
    [DOCUMENT_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      presetId: null,
      route: null,
      sourceLanguage: "auto",
      targetLanguage: "auto",
    }),
    "models.v2.credentials.ch-openai": "sk-provider-secret",
    "presets.v1.deeplKeys.ref-deepl": "deepl-secret",
    "secret.ocr.baidu-ref": JSON.stringify({ apiKey: "baidu-api", secretKey: "baidu-secret" }),
  };
}

async function seed(): Promise<{
  snapshot: ConfigurationV1;
  reader: { getItem(key: string): Promise<string | null> };
}> {
  await Storage.clear();
  for (const [key, value] of Object.entries(baseStorage())) await Storage.setItem(key, value);
  await loadModelsState();
  await presetsStore.load();
  await detectChannels.load();
  await ocrChannels.load();
  await ttsChannels.load();
  const reader = { getItem: (key: string) => Storage.getItem(key) };
  const result = await readConfiguration(reader, registry);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("fixture must be valid");
  return { snapshot: result.value, reader };
}

interface SavedFile {
  kind: string;
  name: string;
  bytes: Uint8Array;
}

function savePorts(status: string, saved: SavedFile[]): ConfigurationFilePorts {
  return {
    pick: async () => ({ status: "cancelled" }),
    save: async (kind, name, bytes) => {
      saved.push({ kind, name, bytes });
      return { status: status as never };
    },
  };
}

function filePorts(file: { name: string; bytes: Uint8Array } | null): ConfigurationFilePorts {
  return {
    pick: async () =>
      file === null
        ? { status: "cancelled" }
        : { status: "read", name: file.name, bytes: file.bytes },
    save: async () => ({ status: "failed" }),
  };
}

test("configuration files: backup preserves Google Cloud TTS without credentials", async () => {
  const preferences = {
    voiceTier: "standard",
    voiceGender: "female",
    voiceOverrides: { en: "en-US-Standard-A" },
    speakingRate: 1.25,
    pitch: 2,
  };
  const storage: Record<string, string> = {
    ...baseStorage(),
    [TTS_CHANNELS_STORAGE_KEY]: collection(["google-cloud"], {
      "google-cloud": {
        enabled: true,
        configured: true,
        config: { preferences },
        credentialRef: "secret.tts",
      },
    }),
  };
  const saved: SavedFile[] = [];
  await exportConfiguration({
    reader: { getItem: async (key) => storage[key] ?? null },
    registry,
    includeCredentials: false,
    ports: savePorts("saved", saved),
  });
  expect(saved[0]!.kind).toBe("json");
  const { payload } = await inspectFile({ registry, ports: filePorts(saved[0]!) });
  expect(payload.credentials).toBeUndefined();
  expect(payload.configuration.channels.tts).toEqual([
    { id: "google-cloud", enabled: true, config: { preferences } },
  ]);
});

test("configuration files: backup preserves Dictionary API channel settings", async () => {
  const storage: Record<string, string> = {
    ...baseStorage(),
    [DICTIONARY_CHANNELS_STORAGE_KEY]: collection(["local", "dictionary-api"], {
      local: {
        enabled: true,
        configured: true,
        config: { filePath: "C:\\private\\dict.mdx" },
        credentialRef: null,
      },
      "dictionary-api": {
        enabled: true,
        configured: true,
        config: { api: "v3", baseUrl: "https://api.opendictionary.dev" },
        credentialRef: null,
      },
    }),
  };
  const saved: SavedFile[] = [];
  await exportConfiguration({
    reader: { getItem: async (key) => storage[key] ?? null },
    registry,
    includeCredentials: false,
    ports: savePorts("saved", saved),
  });
  expect(saved[0]!.kind).toBe("json");
  const { payload } = await inspectFile({ registry, ports: filePorts(saved[0]!) });
  expect(payload.configuration.channels.dictionary).toEqual([
    {
      id: "dictionary-api",
      enabled: true,
      config: { api: "v3", baseUrl: "https://api.opendictionary.dev" },
    },
  ]);
});

test("configuration files: exports plain JSON by default and respects cancel and exists", async () => {
  try {
    const { reader } = await seed();
    const saved: SavedFile[] = [];
    const cancelled = await exportConfiguration({
      reader,
      registry,
      includeCredentials: false,
      ports: savePorts("cancelled", saved),
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(cancelled).toMatchObject({ code: "cancelled" });
    expect(cancelled instanceof ConfigurationFileError).toBe(true);
    expect(saved).toHaveLength(1);

    const exists = await exportConfiguration({
      reader,
      registry,
      includeCredentials: false,
      ports: savePorts("exists", saved),
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(exists).toMatchObject({ code: "exists" });

    const ok = await exportConfiguration({
      reader,
      registry,
      includeCredentials: false,
      ports: savePorts("saved", saved),
    });
    expect(ok).toEqual({ format: "json" });
    const last = saved[saved.length - 1]!;
    expect(last.kind).toBe("json");
    expect(last.name).toBe("langnext-configuration.json");
    const text = decoder.decode(last.bytes);
    expect(text.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["configuration", "format", "version"]);
    expect((await decodePayload(text, registry)).ok).toBe(true);
  } finally {
    await Storage.clear();
  }
});

test("configuration files: credentials and history export as plain JSON without a password", async () => {
  try {
    const { reader } = await seed();
    const actions: HistorySnapshot[] = [
      {
        id: crypto.randomUUID(),
        sourceText: "private source text",
        results: [
          {
            position: 0,
            presetName: "Preset",
            sourceLanguage: "en",
            targetLanguage: "zh",
            text: "完整译文",
          },
        ],
      },
    ];
    let historyReads = 0;
    const readHistory = async () => {
      historyReads += 1;
      return actions;
    };
    const saved: SavedFile[] = [];
    const exported = await exportConfiguration({
      reader,
      registry,
      includeCredentials: true,
      includeHistory: true,
      suggestedName: "langnext-backup",
      readHistory,
      ports: savePorts("saved", saved),
    });
    expect(exported).toEqual({ format: "json" });
    expect(historyReads).toBe(1);
    const file = saved[saved.length - 1]!;
    expect(file.kind).toBe("json");
    expect(file.name).toBe("langnext-backup.json");
    const text = decoder.decode(file.bytes);
    expect(text).toContain("sk-provider-secret");
    expect(text).toContain("baidu-secret");
    expect(text).toContain("private source text");
    expect(text).toContain("完整译文");

    const decoded = await decodePayload(text, registry, { allowHistory: true });
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.credentials).toHaveLength(3);
    expect(decoded.value.history).toEqual(actions);
    expect((await decodePayload(text, registry)).ok).toBe(false);

    const source = await pickConfigurationFile(filePorts({ name: file.name, bytes: file.bytes }));
    expect(source.name).toBe("langnext-backup.json");
    const inspected = await inspectPickedConfigurationFile({ source, registry });
    expect(inspected.format).toBe("json");
    expect(inspected.payload.history).toEqual(actions);
    expect(inspected.payload.credentials).toHaveLength(3);
  } finally {
    await Storage.clear();
  }
});

test("configuration files: inspection never writes and rejects old, wrong and malformed files", async () => {
  try {
    const { reader } = await seed();
    const saved: SavedFile[] = [];
    await exportConfiguration({
      reader,
      registry,
      includeCredentials: true,
      ports: savePorts("saved", saved),
    });
    const plain = saved[saved.length - 1]!;
    expect(plain.kind).toBe("json");

    const originalSet = Storage.setItem;
    Storage.setItem = async () => {
      throw new Error("inspect must not write");
    };
    try {
      const inspected = await inspectFile({
        registry,
        ports: filePorts({ name: plain.name, bytes: plain.bytes }),
      });
      expect(inspected.format).toBe("json");
      expect(inspected.payload.credentials).toHaveLength(3);
    } finally {
      Storage.setItem = originalSet;
    }

    await expect(
      inspectFile({ registry, ports: filePorts({ name: "notes.txt", bytes: plain.bytes }) }),
    ).rejects.toMatchObject({ code: "unsupported" });
    await expect(
      pickConfigurationFile(filePorts({ name: "old.langnext", bytes: plain.bytes })),
    ).rejects.toMatchObject({ code: "unsupported" });
    await expect(
      inspectFile({
        registry,
        ports: filePorts({ name: "bad.json", bytes: encoder.encode("{not json") }),
      }),
    ).rejects.toMatchObject({ code: "malformed" });
    await expect(
      inspectFile({
        registry,
        ports: filePorts({
          name: "history.json",
          bytes: encoder.encode(
            JSON.stringify({ format: "langnext.quickHistory", version: 1, actions: [] }),
          ),
        }),
      }),
    ).rejects.toMatchObject({ code: "unsupported_kind" });
    await expect(inspectFile({ registry, ports: filePorts(null) })).rejects.toMatchObject({
      code: "cancelled",
    });
  } finally {
    await Storage.clear();
  }
});
