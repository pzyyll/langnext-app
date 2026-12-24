import { expect, test } from "nsh/test";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { readChannelConfiguration } from "../../../src/features/configuration/channels";
import { decodePayload, encodePayload } from "../../../src/features/configuration/payload";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { DOUBAO_TTS_DEFAULT_VOICE_ID } from "../../../src/integrations/tts/vendor/doubao-tts";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import { DETECT_COLLECTION_STORAGE_KEY } from "../../../src/features/language-detection/store";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import { OCR_CHANNELS_STORAGE_KEY } from "../../../src/features/ocr/store";
import { TTS_CHANNELS_STORAGE_KEY } from "../../../src/features/tts/store";
import {
  createIntegrationRegistry,
  getIntegrationRegistry,
} from "../../../src/framework/integrations";

initializeIntegrations();
const registry = getIntegrationRegistry();

function collection(order: string[], channels: Record<string, unknown>): string {
  return JSON.stringify({ version: 1, order, channels });
}

function channel(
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

function readerOf(storage: Record<string, string>) {
  const reads: string[] = [];
  let failKey: string | null = null;
  return {
    reads,
    failReadOf: (key: string) => {
      failKey = key;
    },
    reader: {
      getItem: async (key: string) => {
        reads.push(key);
        if (key === failKey) throw new Error("read failed");
        return storage[key] ?? null;
      },
    },
  };
}

const GOOGLE_PREFERENCES = {
  voiceTier: "standard",
  voiceGender: "female",
  voiceOverrides: { fr: "fr-FR-Standard-A", en: "en-US-Standard-A" },
  speakingRate: 1.25,
  pitch: 2,
};

test("channel configuration: ordered OCR channels drop local Paddle without touching its payload", async () => {
  const marker = "C:\\device-private\\paddle-model";
  const storage = {
    [OCR_CHANNELS_STORAGE_KEY]: collection(["google-cloud", "paddle", "baidu"], {
      "google-cloud": channel({}, { credentialRef: "secret.ocr.google" }),
      paddle: channel(
        { installedRevision: 12, modelPath: marker },
        { credentialRef: "secret.paddle" },
      ),
      baidu: channel(
        { operation: "accurate" },
        { enabled: false, credentialRef: "secret.ocr.baidu" },
      ),
    }),
  };
  const { reader, reads } = readerOf(storage);

  const result = await readChannelConfiguration(reader, registry);

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.ocr).toEqual([
    { id: "google-cloud", enabled: true, config: {} },
    { id: "baidu", enabled: false, config: { operation: "accurate" } },
  ]);
  expect(JSON.stringify(result.value)).not.toContain(marker);
  expect(JSON.stringify(result.value)).not.toContain("secret.ocr");
  expect(JSON.stringify(result.value)).not.toContain("credentialRef");
  expect(reads).toEqual([
    DETECT_COLLECTION_STORAGE_KEY,
    OCR_CHANNELS_STORAGE_KEY,
    TTS_CHANNELS_STORAGE_KEY,
    DICTIONARY_CHANNELS_STORAGE_KEY,
  ]);
});

test("channel configuration: projects all four capabilities by type and keeps order", async () => {
  const marker = "PRIVATE-LOCAL-DICTIONARY";
  const storage = {
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["google", "ai", "google-cloud"], {
      google: channel({}),
      ai: channel({
        modelIds: ["m-z", "m-a"],
        thinkingLevelsByModelId: { "m-z": "high", "m-a": "low" },
      }),
      "google-cloud": channel({}, { enabled: false, credentialRef: "secret.detect" }),
    }),
    [TTS_CHANNELS_STORAGE_KEY]: collection(["azure", "google-cloud"], {
      azure: channel({ region: "eastus" }),
      "google-cloud": channel({ preferences: GOOGLE_PREFERENCES }, { credentialRef: "secret.tts" }),
    }),
    [DICTIONARY_CHANNELS_STORAGE_KEY]: collection(["ai", "local"], {
      ai: channel({ modelIds: ["m-1"] }),
      local: channel({ entries: marker, filePath: marker }, { credentialRef: "secret.dict" }),
    }),
  };
  const { reader } = readerOf(storage);

  const result = await readChannelConfiguration(reader, registry);

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.detect.map((entry) => entry.id)).toEqual(["google", "ai", "google-cloud"]);
  const detectAi = result.value.detect[1]!;
  expect(detectAi.config).toEqual({
    modelIds: ["m-z", "m-a"],
    thinkingLevelsByModelId: { "m-a": "low", "m-z": "high" },
  });
  expect(JSON.stringify(detectAi.config)).toContain(
    '"thinkingLevelsByModelId":{"m-a":"low","m-z":"high"}',
  );
  expect(result.value.detect[0]!.config).toEqual({});
  expect(result.value.tts).toEqual([
    { id: "azure", enabled: true, config: { region: "eastus" } },
    {
      id: "google-cloud",
      enabled: true,
      config: { preferences: GOOGLE_PREFERENCES },
    },
  ]);
  expect(JSON.stringify(result.value.tts[1]!.config)).toContain(
    '"voiceOverrides":{"en":"en-US-Standard-A","fr":"fr-FR-Standard-A"}',
  );
  expect(result.value.dictionary.map((entry) => entry.id)).toEqual(["ai"]);
  expect(result.value.dictionary[0]!.config).toEqual({ modelIds: ["m-1"] });
  expect(JSON.stringify(result.value)).not.toContain(marker);
});

test("channel configuration: projects DeepSeek and Doubao speech voices", async () => {
  const storage = {
    [TTS_CHANNELS_STORAGE_KEY]: collection(["azure", "deepseek", "doubao"], {
      azure: channel({ region: "eastasia" }),
      deepseek: channel(
        { voice: "tide", note: "drop-me" },
        { enabled: false, credentialRef: "secret.tts.deepseek" },
      ),
      doubao: channel(
        { voiceId: DOUBAO_TTS_DEFAULT_VOICE_ID },
        { enabled: false, configured: false },
      ),
    }),
  };
  const { reader } = readerOf(storage);

  const result = await readChannelConfiguration(reader, registry);

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.tts).toEqual([
    { id: "azure", enabled: true, config: { region: "eastasia" } },
    { id: "deepseek", enabled: false, config: { voice: "tide" } },
    { id: "doubao", enabled: false, config: null },
  ]);
  expect(JSON.stringify(result.value)).not.toContain("drop-me");
  expect(JSON.stringify(result.value)).not.toContain("secret.tts");
});

test("channel configuration: projects Dictionary API settings and strips extra fields", async () => {
  const storage = {
    [DICTIONARY_CHANNELS_STORAGE_KEY]: collection(["local", "ai", "dictionary-api"], {
      local: channel({ filePath: "C:\\private\\dict.mdx" }),
      ai: channel({ modelIds: ["m-1"] }),
      "dictionary-api": channel({
        api: "v3",
        baseUrl: "https://api.opendictionary.dev/",
        extra: "drop-me",
      }),
    }),
  };
  const { reader } = readerOf(storage);

  const result = await readChannelConfiguration(reader, registry);

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.dictionary).toEqual([
    { id: "ai", enabled: true, config: { modelIds: ["m-1"] } },
    {
      id: "dictionary-api",
      enabled: true,
      config: { api: "v3", baseUrl: "https://api.opendictionary.dev" },
    },
  ]);
  expect(JSON.stringify(result.value)).not.toContain("drop-me");
});

test("channel configuration: unconfigured choices become disabled placeholders with null config", async () => {
  const storage = {
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["ai"], {
      ai: channel({ notAChain: true }, { enabled: true, configured: false, credentialRef: "ref" }),
    }),
    [TTS_CHANNELS_STORAGE_KEY]: collection(["azure"], {
      azure: channel({ region: "eastus" }, { enabled: false, configured: false }),
    }),
  };
  const { reader } = readerOf(storage);
  const result = await readChannelConfiguration(reader, registry);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.detect).toEqual([{ id: "ai", enabled: false, config: null }]);
  expect(result.value.tts).toEqual([{ id: "azure", enabled: false, config: null }]);
  expect(JSON.stringify(result.value)).not.toContain("configured");
});

test("channel configuration: rejects unclassified ids, unregistered definitions and malformed envelopes", async () => {
  const unsupported = { ok: false, issue: { section: "channels", code: "unsupported_kind" } };
  const malformed = { ok: false, issue: { section: "channels", code: "malformed" } };

  const unknownId = readerOf({
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["mystery"], { mystery: channel({}) }),
  });
  expect(await readChannelConfiguration(unknownId.reader, registry)).toEqual(unsupported);

  const wrongCapability = readerOf({
    [TTS_CHANNELS_STORAGE_KEY]: collection(["ai"], { ai: channel({ modelIds: ["m-1"] }) }),
  });
  expect(await readChannelConfiguration(wrongCapability.reader, registry)).toEqual(unsupported);

  const emptyRegistry = createIntegrationRegistry();
  const missingDefinition = readerOf({
    [OCR_CHANNELS_STORAGE_KEY]: collection(["google-cloud"], { "google-cloud": channel({}) }),
  });
  expect(await readChannelConfiguration(missingDefinition.reader, emptyRegistry)).toEqual(
    unsupported,
  );

  const duplicateOrder = readerOf({
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["google", "google"], { google: channel({}) }),
  });
  expect(await readChannelConfiguration(duplicateOrder.reader, registry)).toEqual(malformed);

  const missingRecord = readerOf({
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["google"], {}),
  });
  expect(await readChannelConfiguration(missingRecord.reader, registry)).toEqual(malformed);

  const futureVersion = readerOf({
    [DETECT_COLLECTION_STORAGE_KEY]: JSON.stringify({ version: 2, order: [], channels: {} }),
  });
  expect(await readChannelConfiguration(futureVersion.reader, registry)).toEqual({
    ok: false,
    issue: { section: "channels", code: "unsupported_version" },
  });

  const notJson = readerOf({ [OCR_CHANNELS_STORAGE_KEY]: "not json" });
  expect(await readChannelConfiguration(notJson.reader, registry)).toEqual(malformed);
});

test("channel configuration: invalid configured payloads fail capture instead of falling back", async () => {
  const malformed = { ok: false, issue: { section: "channels", code: "malformed" } };
  const cases: Array<[string, string, unknown]> = [
    [
      OCR_CHANNELS_STORAGE_KEY,
      "ai",
      { modelIds: ["m-1"], thinkingLevelsByModelId: { "m-9": "high" } },
    ],
    [OCR_CHANNELS_STORAGE_KEY, "ai", { modelIds: ["m-1", "m-1"] }],
    [OCR_CHANNELS_STORAGE_KEY, "baidu", { operation: "bogus" }],
    [TTS_CHANNELS_STORAGE_KEY, "azure", { region: 5 }],
    [TTS_CHANNELS_STORAGE_KEY, "deepseek", { voice: "nope" }],
    [TTS_CHANNELS_STORAGE_KEY, "doubao", { voiceId: "voice_1" }],
    [DICTIONARY_CHANNELS_STORAGE_KEY, "dictionary-api", { api: "v4" }],
    [
      DICTIONARY_CHANNELS_STORAGE_KEY,
      "dictionary-api",
      { api: "v3", baseUrl: "https://user:pass@api.opendictionary.dev" },
    ],
    [
      DICTIONARY_CHANNELS_STORAGE_KEY,
      "dictionary-api",
      { api: "v3", baseUrl: "https://api.opendictionary.dev/api" },
    ],
    [
      TTS_CHANNELS_STORAGE_KEY,
      "google-cloud",
      { preferences: { ...GOOGLE_PREFERENCES, speakingRate: 99 } },
    ],
    [OCR_CHANNELS_STORAGE_KEY, "google-cloud", "not-an-object"],
    [DETECT_COLLECTION_STORAGE_KEY, "google", null],
  ];
  for (const [key, id, config] of cases) {
    const { reader } = readerOf({ [key]: collection([id], { [id]: channel(config) }) });
    expect(await readChannelConfiguration(reader, registry)).toEqual(malformed);
  }
});

test("channel configuration: empty storage is complete defaults and thrown reads are read_failed", async () => {
  const empty = await readChannelConfiguration(readerOf({}).reader, registry);
  expect(empty).toEqual({
    ok: true,
    value: { detect: [], ocr: [], tts: [], dictionary: [] },
  });

  for (const key of [
    DETECT_COLLECTION_STORAGE_KEY,
    OCR_CHANNELS_STORAGE_KEY,
    TTS_CHANNELS_STORAGE_KEY,
    DICTIONARY_CHANNELS_STORAGE_KEY,
  ]) {
    const { reader, failReadOf } = readerOf({});
    failReadOf(key);
    expect(await readChannelConfiguration(reader, registry)).toEqual({
      ok: false,
      issue: { section: "channels", code: "read_failed" },
    });
  }
});

test("channel configuration: every registered capability channel satisfies its portability and payload round-trip contract", async () => {
  expect(registry.diagnostics()).toEqual([]);
  const EPOCH = "2026-01-01T00:00:00.000Z";
  const storageKeys = {
    detect: DETECT_COLLECTION_STORAGE_KEY,
    ocr: OCR_CHANNELS_STORAGE_KEY,
    tts: TTS_CHANNELS_STORAGE_KEY,
    dictionary: DICTIONARY_CHANNELS_STORAGE_KEY,
  } as const;
  const sentinel = "__PRIVATE_SENTINEL_DROP_ME__";
  const modelStorage = {
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "p-contract",
        presetId: "openai",
        displayName: "Contract Provider",
        defaultApi: "openai-completions",
        baseUrl: "https://api.example.test/v1",
        hasCredential: false,
        enabled: true,
        sortOrder: 0,
        revision: 0,
        insecureHttpConfirmedAt: null,
        modelsLastSyncedAt: null,
        modelsLastSyncError: null,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
    ]),
    [MODELS_STORAGE_KEY]: JSON.stringify([
      {
        id: "m-contract",
        providerId: "p-contract",
        modelKey: "gpt-4.1-mini",
        origin: "manual",
        syncStatus: "active",
        enabled: true,
        keepWhenUnused: true,
        displayName: null,
        displayNameOverride: null,
        apiOverride: null,
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
        thinkingLevelsCustomized: false,
        customThinkingLevelMap: null,
        lastSeenAt: null,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
    ]),
  };

  for (const capability of ["detect", "ocr", "tts", "dictionary"] as const) {
    const definitions = registry.capabilities(capability);
    expect(definitions.length).toBeGreaterThan(0);
    for (const definition of definitions) {
      if (definition.portability.kind === "local-only") {
        const storage = {
          [storageKeys[capability]]: collection([definition.id], {
            [definition.id]: channel(
              { localPath: sentinel },
              { credentialRef: `secret.${capability}.${definition.id}` },
            ),
          }),
        };
        const result = await readChannelConfiguration(readerOf(storage).reader, registry);
        expect(result.ok).toBe(true);
        if (!result.ok) continue;
        expect(result.value[capability]).toEqual([]);
        expect(JSON.stringify(result.value)).not.toContain(sentinel);
        continue;
      }

      const unconfigured = {
        [storageKeys[capability]]: collection([definition.id], {
          [definition.id]: channel(
            { garbage: sentinel },
            { enabled: true, configured: false, credentialRef: "secret.unconfigured" },
          ),
        }),
      };
      const unconfiguredResult = await readChannelConfiguration(
        readerOf(unconfigured).reader,
        registry,
      );
      expect(unconfiguredResult.ok).toBe(true);
      if (unconfiguredResult.ok) {
        expect(unconfiguredResult.value[capability]).toEqual([
          { id: definition.id, enabled: false, config: null },
        ]);
      }

      const defaults = definition.config.defaults();
      const validConfig =
        typeof defaults === "object" &&
        defaults !== null &&
        !Array.isArray(defaults) &&
        Array.isArray((defaults as { modelIds?: unknown }).modelIds)
          ? { ...(defaults as Record<string, unknown>), modelIds: ["m-contract"] }
          : (defaults as Record<string, unknown>);
      const storage = {
        ...modelStorage,
        [storageKeys[capability]]: collection([definition.id], {
          [definition.id]: channel(
            { ...validConfig, __localOnlySentinel: sentinel },
            { enabled: true, configured: true, credentialRef: "secret.contract" },
          ),
        }),
      };
      const snapshot = await readConfiguration(readerOf(storage).reader, registry);
      expect(snapshot.ok).toBe(true);
      if (!snapshot.ok) continue;
      expect(snapshot.value.channels[capability].map((item) => item.id)).toEqual([definition.id]);
      const encoded = encodePayload(snapshot.value);
      expect(encoded).not.toContain(sentinel);
      expect(encoded).not.toContain("secret.contract");
      expect(encoded).not.toContain("credentialRef");
      const decoded = await decodePayload(encoded, registry);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) continue;
      expect(decoded.value.configuration.channels[capability]).toEqual(
        snapshot.value.channels[capability],
      );
    }
  }
});
