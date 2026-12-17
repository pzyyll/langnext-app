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
import { openFile } from "../../../src/platform/configuration-crypto";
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

test("configuration files: encrypted backup preserves Google Cloud TTS without credentials", async () => {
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
  const password = "backup password";
  await exportConfiguration({
    reader: { getItem: async (key) => storage[key] ?? null },
    registry,
    includeCredentials: false,
    password,
    ports: savePorts("saved", saved),
  });
  const { payload } = await inspectFile({ registry, password, ports: filePorts(saved[0]!) });
  expect(payload.credentials).toBeUndefined();
  expect(payload.configuration.channels.tts).toEqual([
    { id: "google-cloud", enabled: true, config: { preferences } },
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
    expect((await decodePayload(text, "plain", registry)).ok).toBe(true);
  } finally {
    await Storage.clear();
  }
});

test("configuration files: credentials force encryption, and a password alone encrypts without secrets", async () => {
  try {
    const { reader } = await seed();
    const missing = await exportConfiguration({
      reader,
      registry,
      includeCredentials: true,
      ports: savePorts("saved", []),
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(missing).toMatchObject({ code: "password_required" });

    const saved: SavedFile[] = [];
    const withKeys = await exportConfiguration({
      reader,
      registry,
      includeCredentials: true,
      password: "payload password 世界",
      ports: savePorts("saved", saved),
    });
    expect(withKeys).toEqual({ format: "langnext" });
    const file = saved[saved.length - 1]!;
    expect(file.kind).toBe("langnext");
    expect(file.name).toBe("langnext-configuration.langnext");
    const sealedText = decoder.decode(file.bytes);
    expect(sealedText).not.toContain("sk-provider-secret");
    expect(sealedText).not.toContain("baidu-secret");
    expect(sealedText).not.toContain("translate — 翻译");
    const plain = await openFile("file", "payload password 世界", sealedText);
    const decoded = await decodePayload(decoder.decode(plain), "encrypted", registry);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.credentials).toHaveLength(3);

    const sealedOnly: SavedFile[] = [];
    const withoutKeys = await exportConfiguration({
      reader,
      registry,
      includeCredentials: false,
      password: "another password",
      ports: savePorts("saved", sealedOnly),
    });
    expect(withoutKeys).toEqual({ format: "langnext" });
    const text = decoder.decode(sealedOnly[sealedOnly.length - 1]!.bytes);
    const plaintext = await openFile("file", "another password", text);
    const parsed = JSON.parse(decoder.decode(plaintext)) as Record<string, unknown>;
    expect(parsed.credentials).toBeUndefined();
  } finally {
    await Storage.clear();
  }
});

test("configuration files: inspect uses the extension, never writes and rejects bad passwords or tampering", async () => {
  try {
    const { reader } = await seed();
    const saved: SavedFile[] = [];
    await exportConfiguration({
      reader,
      registry,
      includeCredentials: true,
      password: "inspect password",
      ports: savePorts("saved", saved),
    });
    const sealed = saved[saved.length - 1]!;
    const jsonSaved: SavedFile[] = [];
    await exportConfiguration({
      reader,
      registry,
      includeCredentials: false,
      ports: savePorts("saved", jsonSaved),
    });
    const plain = jsonSaved[jsonSaved.length - 1]!;

    const originalSet = Storage.setItem;
    Storage.setItem = async () => {
      throw new Error("inspect must not write");
    };
    try {
      const inspectedPlain = await inspectFile({
        registry,
        ports: filePorts({ name: plain.name, bytes: plain.bytes }),
      });
      expect(inspectedPlain.format).toBe("json");
      expect(inspectedPlain.payload.credentials).toBeUndefined();
      const inspectedSealed = await inspectFile({
        registry,
        password: "inspect password",
        ports: filePorts({ name: sealed.name, bytes: sealed.bytes }),
      });
      expect(inspectedSealed.format).toBe("langnext");
      expect(inspectedSealed.payload.credentials).toHaveLength(3);
    } finally {
      Storage.setItem = originalSet;
    }

    const wrong = await inspectFile({
      registry,
      password: "wrong password",
      ports: filePorts({ name: sealed.name, bytes: sealed.bytes }),
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(wrong).toMatchObject({ code: "authentication_failed" });

    const parsed = JSON.parse(decoder.decode(sealed.bytes)) as { body: string };
    const tampered = JSON.parse(decoder.decode(sealed.bytes)) as Record<string, unknown>;
    tampered.body = (parsed.body[0] === "A" ? "B" : "A") + parsed.body.slice(1);
    await expect(
      inspectFile({
        registry,
        password: "inspect password",
        ports: filePorts({ name: sealed.name, bytes: encoder.encode(JSON.stringify(tampered)) }),
      }),
    ).rejects.toMatchObject({ code: "authentication_failed" });

    await expect(
      inspectFile({ registry, ports: filePorts({ name: plain.name, bytes: sealed.bytes }) }),
    ).rejects.toMatchObject({ code: "unsupported_kind" });
    await expect(
      inspectFile({
        registry,
        password: "inspect password",
        ports: filePorts({ name: sealed.name, bytes: plain.bytes }),
      }),
    ).rejects.toMatchObject({ code: "invalid_envelope" });
    await expect(
      inspectFile({ registry, ports: filePorts({ name: "notes.txt", bytes: plain.bytes }) }),
    ).rejects.toMatchObject({ code: "unsupported" });
    await expect(inspectFile({ registry, ports: filePorts(null) })).rejects.toMatchObject({
      code: "cancelled",
    });
  } finally {
    await Storage.clear();
  }
});

test("configuration files: packages complete history into an encrypted backup and supports two-step inspection", async () => {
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
    const missing = await exportConfiguration({
      reader,
      registry,
      includeCredentials: false,
      includeHistory: true,
      readHistory,
      ports: savePorts("saved", []),
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(missing).toMatchObject({ code: "password_required" });
    expect(historyReads).toBe(0);

    const saved: SavedFile[] = [];
    const exported = await exportConfiguration({
      reader,
      registry,
      includeCredentials: false,
      includeHistory: true,
      password: "backup password",
      suggestedName: "langnext-backup",
      readHistory,
      ports: savePorts("saved", saved),
    });
    expect(exported).toEqual({ format: "langnext" });
    expect(historyReads).toBe(1);
    const file = saved[saved.length - 1]!;
    expect(file.kind).toBe("langnext");
    expect(file.name).toBe("langnext-backup.langnext");
    const sealedText = decoder.decode(file.bytes);
    expect(sealedText).not.toContain("private source text");
    expect(sealedText).not.toContain("完整译文");

    const plaintext = decoder.decode(await openFile("file", "backup password", sealedText));
    const decoded = await decodePayload(plaintext, "encrypted", registry, { allowHistory: true });
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.history).toEqual(actions);
    expect(decoded.value.credentials).toBeUndefined();
    expect((await decodePayload(plaintext, "encrypted", registry)).ok).toBe(false);

    const source = await pickConfigurationFile(filePorts({ name: file.name, bytes: file.bytes }));
    expect(source.encrypted).toBe(true);
    await expect(
      inspectPickedConfigurationFile({ source, registry, password: "wrong password" }),
    ).rejects.toMatchObject({ code: "authentication_failed" });
    await expect(inspectPickedConfigurationFile({ source, registry })).rejects.toMatchObject({
      code: "password_required",
    });
    const inspected = await inspectPickedConfigurationFile({
      source,
      registry,
      password: "backup password",
    });
    expect(inspected.format).toBe("langnext");
    expect(inspected.payload.history).toEqual(actions);
    expect(inspected.payload.credentials).toBeUndefined();
  } finally {
    await Storage.clear();
  }
});
