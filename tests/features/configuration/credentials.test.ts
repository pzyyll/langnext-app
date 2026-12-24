import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { ConfigurationJournalNative } from "langnext-native";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import {
  readConfiguration,
  type ConfigurationV1,
} from "../../../src/features/configuration/snapshot";
import { decodePayload, encodePayload } from "../../../src/features/configuration/payload";
import { previewReplacement } from "../../../src/features/configuration/replacement";
import {
  applyPreparedConfigurationReplacement,
  stageConfigurationReplacement,
} from "../../../src/features/configuration/replacement-application";
import { removeRecovery } from "../../../src/platform/configuration-crypto";
import {
  collectCredentials,
  collectLocalCredentialBindings,
  credentialDestinationMatches,
  parsePortableCredentials,
  planBindings,
  sortPortableCredentials,
  type PortableCredential,
} from "../../../src/features/configuration/credentials";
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
  getSavedChannelCredential,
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
const reader = { getItem: (key: string) => Storage.getItem(key) };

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
  return { id, name: `Template ${id}`, systemTemplate: "translate", userTemplate: "{{text}}" };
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
        storedPreset("p-deeplx", {
          kind: "deeplx",
          endpointUrl: "https://dlx.example/translate",
          credentialRef: "ref-deeplx",
        }),
      ],
    }),
    [DETECT_COLLECTION_STORAGE_KEY]: collection(["ai"], {
      ai: storedChannel({ modelIds: ["m-main", "m-fallback"] }, null),
    }),
    [OCR_CHANNELS_STORAGE_KEY]: collection(["baidu"], {
      baidu: storedChannel({ operation: "accurate" }, "baidu-ref"),
    }),
    [TTS_CHANNELS_STORAGE_KEY]: collection(["azure"], {
      azure: storedChannel({ region: "eastus" }, "azure-ref"),
    }),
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
    "presets.v1.deeplxTokens.ref-deeplx": "deeplx-secret",
    "secret.ocr.baidu-ref": JSON.stringify({ apiKey: "baidu-api", secretKey: "baidu-secret" }),
    "secret.tts.azure-ref": JSON.stringify({ apiKey: "azure-secret" }),
  };
}

async function seed(): Promise<ConfigurationV1> {
  await Storage.clear();
  for (const [key, value] of Object.entries(baseStorage())) {
    await Storage.setItem(key, value);
  }
  await loadModelsState();
  await presetsStore.load();
  await detectChannels.load();
  await ocrChannels.load();
  await ttsChannels.load();
  const snapshot = await readConfiguration(
    { getItem: (key: string) => Storage.getItem(key) },
    registry,
  );
  expect(snapshot.ok).toBe(true);
  if (!snapshot.ok) throw new Error("fixture must be valid");
  return snapshot.value;
}

function clone(value: ConfigurationV1): ConfigurationV1 {
  return JSON.parse(JSON.stringify(value)) as ConfigurationV1;
}

test("configuration credentials: collects opt-in provider, preset and Baidu pair without exposing other data", async () => {
  try {
    const snapshot = await seed();
    const collected = await collectCredentials(snapshot, { include: true, registry });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    expect(collected.value).toEqual(
      sortPortableCredentials([
        { kind: "provider", id: "ch-openai", key: "sk-provider-secret" },
        { kind: "preset", id: "p-deepl", engine: "deepl", value: "deepl-secret" },
        { kind: "preset", id: "p-deeplx", engine: "deeplx", value: "deeplx-secret" },
        {
          kind: "channel",
          capability: "ocr",
          id: "baidu",
          fields: { apiKey: "baidu-api", secretKey: "baidu-secret" },
        },
        { kind: "channel", capability: "tts", id: "azure", fields: { apiKey: "azure-secret" } },
      ]),
    );

    const decoded = await decodePayload(encodePayload(snapshot, collected.value), registry);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.credentials).toEqual(collected.value);
  } finally {
    await Storage.clear();
  }
});

test("configuration credentials: a key-only local edit after preview is rejected and counted as replacement", async () => {
  try {
    const source = await seed();
    const collected = await collectCredentials(source, { include: true, registry });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    const preview = previewReplacement({
      current: source,
      next: source,
      credentials: collected.value,
      localCredentials: collected.value,
      registry,
    });
    expect(preview.credentialChanges.replacements).toBe(0);
    await Storage.setItem("models.v2.credentials.ch-openai", "sk-changed-locally");
    const changed = await collectCredentials(source, { include: true, registry });
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    const afterEdit = previewReplacement({
      current: source,
      next: source,
      credentials: collected.value,
      localCredentials: changed.value,
      registry,
    });
    expect(afterEdit.credentialChanges.replacements).toBe(1);
    await expect(
      stageConfigurationReplacement({
        previous: source,
        next: source,
        reader,
        registry,
        credentials: collected.value,
        localCredentials: collected.value,
        approvalDigest: preview.digest,
        now: "2026-06-01T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "stale_preview" });
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("configuration credentials: an explicit empty set clears local credential bindings", async () => {
  try {
    const source = await seed();
    const preview = previewReplacement({
      current: source,
      next: source,
      credentials: [],
      registry,
    });
    const staged = await stageConfigurationReplacement({
      previous: source,
      next: source,
      reader,
      registry,
      credentials: [],
      approvalDigest: preview.digest,
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;
    await applyPreparedConfigurationReplacement();
    await loadModelsState();
    await presetsStore.load();
    await detectChannels.load();
    await ocrChannels.load();
    await ttsChannels.load();
    expect(await getSavedChannelCredential("ch-openai")).toBeNull();
    expect(await presetsStore.readDeepLCredential("p-deepl")).toBeNull();
    const deepl = presetsStore.records().find((item) => item.id === "p-deepl");
    expect(deepl?.engine.kind).toBe("deepl");
    if (deepl?.engine.kind === "deepl") expect(deepl.engine.credentialRef).toBeNull();
    expect(await Storage.getItem("secret.ocr.baidu-ref")).toBeNull();
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
    if (after.ok)
      expect(await collectCredentials(after.value, { include: true, registry })).toEqual({
        ok: true,
        value: [],
      });
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("configuration credentials: credentials-off export calls no credential reader", async () => {
  try {
    const snapshot = await seed();
    const original = Storage.getItem;
    let reads = 0;
    Storage.getItem = async (key: string) => {
      reads += 1;
      return original.call(Storage, key);
    };
    try {
      const result = await collectCredentials(snapshot, { include: false, registry });
      expect(result).toEqual({ ok: true, value: [] });
      expect(reads).toBe(0);
    } finally {
      Storage.getItem = original;
    }
  } finally {
    await Storage.clear();
  }
});

test("configuration credentials: rejects injected, mismatched, extra and duplicate entries without echoing text", async () => {
  try {
    const snapshot = await seed();
    const providerCredential = { kind: "provider", id: "ch-openai", key: "sk-secret-marker" };
    const cases: unknown[] = [
      [{ kind: "oauth", id: "ch-openai", value: "token" }],
      [{ ...providerCredential, id: "missing-provider" }],
      [{ ...providerCredential, refreshToken: "extra-secret-marker" }],
      [{ kind: "preset", id: "p-ai", engine: "deepl", value: "x" }],
      [{ kind: "channel", capability: "ocr", id: "baidu", fields: { apiKey: "only-one" } }],
      [
        {
          kind: "channel",
          capability: "ocr",
          id: "baidu",
          fields: { apiKey: "a", secretKey: "b", token: "extra-secret-marker" },
        },
      ],
      [providerCredential, providerCredential],
      [{ kind: "provider", id: "ch-openai", key: "" }],
    ];
    for (const value of cases) {
      const result = parsePortableCredentials(value, snapshot, registry);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(JSON.stringify(result.issue)).not.toContain("secret-marker");
    }
  } finally {
    await Storage.clear();
  }
});

test("configuration credentials: unreadable declared channel bindings fail closed and orphans are not read", async () => {
  try {
    const snapshot = await seed();
    await Storage.setItem("secret.ocr.baidu-ref", "not json");
    const unreadable = await collectCredentials(snapshot, { include: true, registry });
    expect(unreadable).toEqual({ ok: false, issue: { section: "channels", code: "read_failed" } });

    const fresh = await seed();
    expect(fresh.models.providers.some((item) => item.id === "orphan-provider")).toBe(false);
    await Storage.setItem("models.v2.credentials.orphan-provider", "sk-orphan");
    await loadModelsState();
    expect(await getSavedChannelCredential("orphan-provider")).toBeNull();

    const original = Storage.getItem;
    Storage.getItem = async (key: string) => {
      if (key === "secret.ocr.baidu-ref") throw new Error("disk read failed");
      return original.call(Storage, key);
    };
    try {
      const failed = await collectCredentials(fresh, { include: true, registry });
      expect(failed).toEqual({ ok: false, issue: { section: "channels", code: "read_failed" } });
    } finally {
      Storage.getItem = original;
    }
  } finally {
    await Storage.clear();
  }
});

test("configuration credentials: destination changes never reuse a local binding", async () => {
  try {
    const previous = await seed();
    const same = clone(previous);
    const providerCredential: PortableCredential = {
      kind: "provider",
      id: "ch-openai",
      key: "sk-provider-secret",
    };
    expect(planBindings(previous, same, [providerCredential]).preserved).toHaveLength(1);

    const changedProvider = clone(previous);
    changedProvider.models.providers[0]!.baseUrl = "https://api.example.test/v2";
    expect(credentialDestinationMatches(previous, changedProvider, providerCredential)).toBe(false);
    expect(planBindings(previous, changedProvider, [providerCredential]).replacements).toHaveLength(
      1,
    );

    const changedApi = clone(previous);
    changedApi.models.providers[0]!.defaultApi = "openai-responses";
    expect(credentialDestinationMatches(previous, changedApi, providerCredential)).toBe(false);

    const deeplxCredential: PortableCredential = {
      kind: "preset",
      id: "p-deeplx",
      engine: "deeplx",
      value: "deeplx-secret",
    };
    expect(credentialDestinationMatches(previous, same, deeplxCredential)).toBe(true);
    const changedEndpoint = clone(previous);
    const deeplx = changedEndpoint.presets.items.find((item) => item.id === "p-deeplx")!;
    if (deeplx.engine.kind === "deeplx")
      deeplx.engine.endpointUrl = "https://dlx.example/other/translate";
    expect(credentialDestinationMatches(previous, changedEndpoint, deeplxCredential)).toBe(false);

    const azureCredential: PortableCredential = {
      kind: "channel",
      capability: "tts",
      id: "azure",
      fields: { apiKey: "azure-secret" },
    };
    expect(credentialDestinationMatches(previous, same, azureCredential)).toBe(true);
    const changedRegion = clone(previous);
    const azure = changedRegion.channels.tts.find((item) => item.id === "azure")!;
    (azure.config as { region: string }).region = "westus";
    expect(credentialDestinationMatches(previous, changedRegion, azureCredential)).toBe(false);
    expect(planBindings(previous, changedRegion, [azureCredential]).replacements).toHaveLength(1);
  } finally {
    await Storage.clear();
  }
});

async function cleanupJournal(): Promise<void> {
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (record !== null) {
    await ConfigurationJournalNative.clearConfigurationJournal(record.transactionId);
    try {
      await removeRecovery(record.transactionId);
    } catch {
      // test cleanup
    }
  }
}

test("configuration credentials: approved export restores provider, preset and channel secrets", async () => {
  try {
    const source = await seed();
    const collected = await collectCredentials(source, { include: true, registry });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    await Storage.clear();
    const empty = await readConfiguration(reader, registry);
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    const preview = previewReplacement({
      current: empty.value,
      next: source,
      credentials: collected.value,
      registry,
    });
    const staged = await stageConfigurationReplacement({
      previous: empty.value,
      next: source,
      reader,
      registry,
      credentials: collected.value,
      approvalDigest: preview.digest,
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;
    expect(await Storage.getItem("models.v2.credentials.ch-openai")).toBeNull();
    expect(await Storage.getItem("presets.v1.deeplKeys.ref-deepl")).toBeNull();
    expect(await applyPreparedConfigurationReplacement()).toEqual({
      status: "committed",
      transactionId: staged.transactionId,
      origin: "file",
    });
    await loadModelsState();
    await presetsStore.load();
    await detectChannels.load();
    await ocrChannels.load();
    await ttsChannels.load();
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.value).toEqual(source);
    const restored = await collectCredentials(after.value, { include: true, registry });
    expect(restored).toEqual(collected);
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("configuration credentials: unconfigured channel config never matches a local destination", () => {
  const unconfigured = emptyTestConfigWithTts(null);
  expect(
    credentialDestinationMatches(unconfigured, unconfigured, {
      kind: "channel",
      capability: "tts",
      id: "azure",
      fields: { apiKey: "secret" },
    }),
  ).toBe(false);
});

function emptyTestConfigWithTts(config: unknown): ConfigurationV1 {
  return {
    version: 1,
    general: {
      language: "en",
      appearance: "system",
      nativeLanguage: "zh",
      preferredTranslationLanguage: "en",
    },
    models: { providers: [], items: [] },
    presets: { items: [] },
    channels: {
      detect: [],
      ocr: [],
      tts: [{ id: "azure", enabled: false, config }],
      dictionary: [],
    },
    translation: {
      quick: {
        autoTranslate: false,
        markdownEnabled: false,
        sourceLanguage: "en",
        targetLanguage: "zh",
        cards: [],
      },
      image: { sourceLanguage: "auto", targetLanguage: "auto", presetId: null },
      document: { sourceLanguage: "auto", targetLanguage: "auto", presetId: null, route: null },
    },
  };
}

test("configuration credentials: plain destination changes, [] removals, explicit replacements and key-only invalidation match owner readers", async () => {
  try {
    // 1. Plain import with unchanged DeepL destination and changed DeepLX endpoint removes only DeepLX secret.
    const source = await seed();
    const local = await collectCredentials(source, { include: true, registry });
    expect(local.ok).toBe(true);
    if (!local.ok) return;

    const changedDest = clone(source);
    changedDest.presets.items = changedDest.presets.items.map((preset) =>
      preset.id === "p-deeplx"
        ? { ...preset, engine: { kind: "deeplx", endpointUrl: "https://changed.dlx/translate" } }
        : preset,
    );
    const plainPreview = previewReplacement({
      current: source,
      next: changedDest,
      localCredentials: local.value,
      registry,
    });
    expect(plainPreview.credentialChanges).toEqual({
      additions: 0,
      replacements: 0,
      removals: 1,
      missing: 0,
      destinations: ["Preset p-deeplx"],
    });
    const plainStaged = await stageConfigurationReplacement({
      previous: source,
      next: changedDest,
      reader,
      registry,
      localCredentials: local.value,
      approvalDigest: plainPreview.digest,
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(plainStaged.status).toBe("staged");
    await applyPreparedConfigurationReplacement();
    await cleanupJournal();
    await loadModelsState();
    await presetsStore.load();
    await detectChannels.load();
    await ocrChannels.load();
    await ttsChannels.load();
    expect(await getSavedChannelCredential("ch-openai")).toBe("sk-provider-secret");
    expect(await presetsStore.readDeepLCredential("p-deepl")).toBe("deepl-secret");
    const changedPreset = presetsStore.records().find((item) => item.id === "p-deeplx");
    expect(changedPreset?.engine.kind).toBe("deeplx");
    if (changedPreset?.engine.kind === "deeplx") {
      expect(changedPreset.engine.credentialRef).toBeNull();
    }
    expect(await Storage.getItem("presets.v1.deeplxTokens.ref-deeplx")).toBeNull();
    expect(
      await ocrChannels.readCredential(ocrChannels.binding("baidu")?.credentialRef ?? null),
    ).toEqual({ apiKey: "baidu-api", secretKey: "baidu-secret" });

    // 2. Explicit [] removing an owner and clearing remaining owners deletes all listed secrets.
    const fresh = await seed();
    const freshLocal = await collectCredentials(fresh, { include: true, registry });
    expect(freshLocal.ok).toBe(true);
    if (!freshLocal.ok) return;
    const pruned = clone(fresh);
    pruned.channels.tts = [];
    const emptyPreview = previewReplacement({
      current: fresh,
      next: pruned,
      credentials: [],
      localCredentials: freshLocal.value,
      registry,
    });
    expect(emptyPreview.credentialChanges.removals).toBe(5);
    expect(emptyPreview.credentialChanges.missing).toBe(0);
    const emptyStaged = await stageConfigurationReplacement({
      previous: fresh,
      next: pruned,
      reader,
      registry,
      credentials: [],
      localCredentials: freshLocal.value,
      approvalDigest: emptyPreview.digest,
      now: "2026-06-02T00:00:00.000Z",
    });
    expect(emptyStaged.status).toBe("staged");
    await applyPreparedConfigurationReplacement();
    await cleanupJournal();
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();
    await ttsChannels.load();
    expect(await getSavedChannelCredential("ch-openai")).toBeNull();
    expect(await presetsStore.readDeepLCredential("p-deepl")).toBeNull();
    expect(
      await ocrChannels.readCredential(ocrChannels.binding("baidu")?.credentialRef ?? null),
    ).toBeNull();
    expect(await Storage.getItem("secret.tts.azure-ref")).toBeNull();

    // 3. Explicit replacement updates only listed secret, keeps unchanged binding, removes omitted owner,
    //    and a key-only local edit between preview and staging rejects stale_preview.
    const seededAgain = await seed();
    const againLocal = await collectCredentials(seededAgain, { include: true, registry });
    expect(againLocal.ok).toBe(true);
    if (!againLocal.ok) return;
    const replacementCreds: PortableCredential[] = [
      { kind: "provider", id: "ch-openai", key: "sk-provider-secret" },
      { kind: "preset", id: "p-deepl", engine: "deepl", value: "deepl-rotated" },
      {
        kind: "channel",
        capability: "ocr",
        id: "baidu",
        fields: { apiKey: "baidu-new-api", secretKey: "baidu-new-secret" },
      },
    ];
    const replacePreview = previewReplacement({
      current: seededAgain,
      next: seededAgain,
      credentials: replacementCreds,
      localCredentials: againLocal.value,
      registry,
    });
    expect(replacePreview.credentialChanges).toEqual({
      additions: 0,
      replacements: 2,
      removals: 2,
      missing: 0,
      destinations: ["Preset p-deepl", "Preset p-deeplx", "ocr: baidu", "tts: azure"],
    });

    await Storage.setItem("models.v2.credentials.ch-openai", "sk-edited-mid-review");
    let keyEditError: unknown = null;
    try {
      await stageConfigurationReplacement({
        previous: seededAgain,
        next: seededAgain,
        reader,
        registry,
        credentials: replacementCreds,
        localCredentials: againLocal.value,
        approvalDigest: replacePreview.digest,
        now: "2026-06-03T00:00:00.000Z",
      });
    } catch (caught) {
      keyEditError = caught;
    }
    expect(keyEditError).toMatchObject({ code: "stale_preview" });
    await Storage.setItem("models.v2.credentials.ch-openai", "sk-provider-secret");

    const replaceStaged = await stageConfigurationReplacement({
      previous: seededAgain,
      next: seededAgain,
      reader,
      registry,
      credentials: replacementCreds,
      localCredentials: againLocal.value,
      approvalDigest: replacePreview.digest,
      now: "2026-06-03T00:00:00.000Z",
    });
    expect(replaceStaged.status).toBe("staged");
    await applyPreparedConfigurationReplacement();
    await cleanupJournal();
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();
    await ttsChannels.load();
    expect(await getSavedChannelCredential("ch-openai")).toBe("sk-provider-secret");
    expect(await presetsStore.readDeepLCredential("p-deepl")).toBe("deepl-rotated");
    expect(
      await ocrChannels.readCredential(ocrChannels.binding("baidu")?.credentialRef ?? null),
    ).toEqual({ apiKey: "baidu-new-api", secretKey: "baidu-new-secret" });
    expect(
      await ttsChannels.readCredential(ttsChannels.binding("azure")?.credentialRef ?? null),
    ).toBeNull();
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("configuration credentials: collectLocalCredentialBindings reads metadata only, fails closed, and detects binding shifts without secret access", async () => {
  try {
    const source = await seed();
    const secretReads: string[] = [];
    const strictReader = {
      getItem: async (key: string) => {
        if (
          key.startsWith("models.v2.credentials.") ||
          key.startsWith("presets.v1.deeplKeys.") ||
          key.startsWith("presets.v1.googleCloudKeys.") ||
          key.startsWith("presets.v1.deeplxTokens.") ||
          key.startsWith("secret.")
        ) {
          secretReads.push(key);
          throw new Error("secret read forbidden");
        }
        return Storage.getItem(key);
      },
    };
    const bindings = await collectLocalCredentialBindings(source, strictReader, registry);
    expect(bindings).toEqual({
      ok: true,
      value: [
        { kind: "channel", capability: "ocr", id: "baidu", credentialRef: "baidu-ref" },
        { kind: "channel", capability: "tts", id: "azure", credentialRef: "azure-ref" },
        { kind: "preset", id: "p-deepl", engine: "deepl", credentialRef: "ref-deepl" },
        { kind: "preset", id: "p-deeplx", engine: "deeplx", credentialRef: "ref-deeplx" },
        { kind: "provider", id: "ch-openai" },
      ],
    });
    expect(secretReads).toEqual([]);

    // Unreadable metadata storage fails closed instead of returning an empty binding list.
    const failingReader = {
      getItem: async (key: string) => {
        if (key === PRESETS_STORAGE_KEY) throw new Error("metadata disk error");
        return Storage.getItem(key);
      },
    };
    expect(await collectLocalCredentialBindings(source, failingReader, registry)).toEqual({
      ok: false,
      issue: { section: "presets", code: "read_failed" },
    });

    // Plain config keeping bindings unchanged previews zero removals and stages with zero secret reads.
    if (!bindings.ok) return;
    const sameBindingsNext = clone(source);
    sameBindingsNext.general.language = "en";
    const keepPreview = previewReplacement({
      current: source,
      next: sameBindingsNext,
      localBindings: bindings.value,
      registry,
    });
    expect(keepPreview.credentialChanges.removals).toBe(0);
    const keepStaged = await stageConfigurationReplacement({
      previous: source,
      next: sameBindingsNext,
      reader: strictReader,
      registry,
      localBindings: bindings.value,
      approvalDigest: keepPreview.digest,
      origin: "sync",
      now: "2026-06-04T00:00:00.000Z",
    });
    expect(keepStaged.status).toBe("staged");
    expect(secretReads).toEqual([]);

    // Flipping a local hasCredential flag between preview and staging invalidates the review without secret reads.
    const providers = JSON.parse((await Storage.getItem(PROVIDERS_STORAGE_KEY))!) as Array<
      Record<string, unknown>
    >;
    providers[0]!.hasCredential = false;
    await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify(providers));
    let staleErr: unknown = null;
    try {
      await stageConfigurationReplacement({
        previous: source,
        next: sameBindingsNext,
        reader: strictReader,
        registry,
        localBindings: bindings.value,
        approvalDigest: keepPreview.digest,
        origin: "sync",
        now: "2026-06-04T00:00:00.000Z",
      });
    } catch (caught) {
      staleErr = caught;
    }
    expect(staleErr).toMatchObject({ code: "stale_preview" });
    expect(secretReads).toEqual([]);
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});
