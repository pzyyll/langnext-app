import { expect, test } from "nsh/test";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import {
  createPresetsStore,
  supportsNativeDocumentTranslation,
} from "../../../src/features/presets/store";
import {
  PRESETS_STORAGE_KEY,
  readPresetConfiguration,
} from "../../../src/features/presets/persistence";
import { translateWithPreset } from "../../../src/features/presets/translate";
import type { ConfigurationV1 } from "../../../src/features/configuration/snapshot";
import {
  ReplacementPreviewError,
  previewReplacement,
} from "../../../src/features/configuration/replacement";

function memory(initial: Record<string, string>) {
  const data = { ...initial };
  return {
    getItem: async (key: string) => data[key] ?? null,
    setItem: async (key: string, value: string) => {
      data[key] = value;
    },
    removeItem: async (key: string) => {
      delete data[key];
    },
  };
}

const RESTORED = JSON.stringify({
  version: 1,
  items: [
    {
      id: "p-restored",
      name: "Restored DeepL",
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      engine: { kind: "deepl", credentialRef: null, documentTranslationEnabled: true },
    },
    {
      id: "p-restored-gc",
      name: "Restored Google Cloud",
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      engine: { kind: "google-cloud", credentialRef: null },
    },
  ],
});

test("replacement: a restored credential-free preset survives reload and stays editable but cannot run", async () => {
  const storage = memory({ [PRESETS_STORAGE_KEY]: RESTORED });
  const store = createPresetsStore(storage, () => []);
  await store.load();
  expect(store.status().kind).toBe("ready");
  expect(store.records().map((item) => item.id)).toEqual(["p-restored", "p-restored-gc"]);
  const restored = store.records()[0]!;
  expect(restored.engine.kind).toBe("deepl");
  if (restored.engine.kind !== "deepl") return;
  expect(restored.engine.credentialRef).toBeNull();
  expect(supportsNativeDocumentTranslation(restored)).toBe(false);
  expect(await store.readDeepLCredential("p-restored")).toBeNull();
  expect(await store.readGoogleCloudCredential("p-restored-gc")).toBeNull();

  const renamed = await store.rename("p-restored", "Restored renamed");
  expect(renamed.name).toBe("Restored renamed");
  const reloaded = createPresetsStore(storage, () => []);
  await reloaded.load();
  expect(reloaded.records().map((item) => item.name)).toEqual([
    "Restored renamed",
    "Restored Google Cloud",
  ]);

  const portable = await readPresetConfiguration({
    getItem: async (key: string) => (key === PRESETS_STORAGE_KEY ? storage.getItem(key) : null),
  });
  expect(portable.ok).toBe(true);

  let transportCalled = false;
  const result = await translateWithPreset(
    { preset: restored, sourceText: "hello", sourceLanguage: "en", targetLanguage: "zh" },
    {
      readDeepLCredential: async () => null,
      deepLTranslate: async () => {
        transportCalled = true;
        return "never";
      },
    },
  );
  expect(result.status).toBe("failed");
  if (result.status === "failed") expect(result.error.kind).toBe("credential");
  expect(transportCalled).toBe(false);
});

test("replacement: a malformed non-null restored reference is still rejected", async () => {
  const raw = JSON.parse(RESTORED) as {
    version: number;
    items: Array<{ engine: Record<string, unknown> }>;
  };
  raw.items[0]!.engine.credentialRef = "   ";
  const storage = memory({ [PRESETS_STORAGE_KEY]: JSON.stringify(raw) });
  const store = createPresetsStore(storage, () => []);
  await store.load();
  expect(store.records().map((item) => item.id)).toEqual(["p-restored-gc"]);
  expect(store.status()).toMatchObject({ kind: "ready", skippedCount: 1 });
});

function emptyConfiguration(): ConfigurationV1 {
  return {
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
      document: { sourceLanguage: "auto", targetLanguage: "auto", presetId: null, route: null },
    },
  };
}

test("replacement preview: counts changes, flags risky routes and binds the digest to the baseline", () => {
  const current = emptyConfiguration();
  const next = emptyConfiguration();
  next.general.language = "zh-CN";
  next.models.providers.push({
    id: "ch-local",
    presetId: "openai",
    displayName: "Local model",
    defaultApi: "openai-completions",
    baseUrl: "http://localhost:11434/v1",
    enabled: true,
  });
  next.presets.items.push({
    id: "p-ai",
    name: "AI",
    enabled: true,
    engine: { kind: "ai", modelIds: ["m-1"], templates: [], defaultTemplateId: "t" },
  });
  next.channels.tts.push({ id: "azure", enabled: true, config: { region: "eastus" } });
  next.translation.quick.autoTranslate = true;

  const credential = { kind: "provider", id: "ch-local", key: "sk-local" } as const;
  initializeIntegrations();
  const registry = getIntegrationRegistry();
  const preview = previewReplacement({
    current,
    next,
    credentials: [credential],
    localExclusions: 4,
    registry,
  });
  expect(preview.counts.general).toEqual({ added: 0, changed: 1, removed: 0 });
  expect(preview.counts.models).toEqual({ added: 1, changed: 0, removed: 0 });
  expect(preview.counts.presets).toEqual({ added: 1, changed: 0, removed: 0 });
  expect(preview.counts.channels).toEqual({ added: 1, changed: 0, removed: 0 });
  expect(preview.counts.translation).toEqual({ added: 0, changed: 1, removed: 0 });
  expect(preview.pendingCredentials).toBe(1);
  expect(preview.localExclusions).toBe(4);
  expect(preview.flags).toContain("custom_endpoint");
  expect(preview.flags).toContain("loopback_endpoint");
  expect(preview.flags).toContain("automatic_sending");
  expect(preview.flags).toContain("enabled_service");
  expect(preview.flags).toContain("credential_change");

  const again = previewReplacement({
    current,
    next,
    credentials: [credential],
    localExclusions: 4,
    registry,
  });
  expect(again.digest).toBe(preview.digest);
  const changedBaseline = emptyConfiguration();
  changedBaseline.general.appearance = "dark";
  expect(previewReplacement({ current: changedBaseline, next, registry }).digest).not.toBe(
    preview.digest,
  );
});

test("replacement preview: duplicate ids and another pending restore never preview", () => {
  const current = emptyConfiguration();
  const next = emptyConfiguration();
  next.models.providers.push(
    {
      id: "ch-dup",
      presetId: "openai",
      displayName: "One",
      defaultApi: "openai-completions",
      baseUrl: null,
      enabled: true,
    },
    {
      id: "ch-dup",
      presetId: "openai",
      displayName: "Two",
      defaultApi: "openai-completions",
      baseUrl: null,
      enabled: true,
    },
  );
  initializeIntegrations();
  const registry = getIntegrationRegistry();
  let error: unknown;
  try {
    previewReplacement({ current, next, registry });
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code: "duplicate_id" });
  expect(error instanceof ReplacementPreviewError).toBe(true);
  error = null;
  try {
    previewReplacement({ current, next: current, pendingRestore: true, registry });
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code: "pending_restore" });
});

test("replacement preview: omitted credentials differ from an explicit empty set and key-only edits invalidate approval", () => {
  const current = emptyConfiguration();
  const next = emptyConfiguration();
  next.models.providers.push({
    id: "ch-local",
    presetId: "openai",
    displayName: "Local model",
    defaultApi: "openai-completions",
    baseUrl: "https://api.example.test/v1",
    enabled: true,
  });
  initializeIntegrations();
  const registry = getIntegrationRegistry();
  const credential = { kind: "provider", id: "ch-local", key: "sk-a" } as const;
  const omitted = previewReplacement({ current, next, registry });
  const explicitEmpty = previewReplacement({ current, next, credentials: [], registry });
  expect(omitted.digest).not.toBe(explicitEmpty.digest);
  const before = previewReplacement({ current, next, credentials: [credential], registry });
  const keyOnly = previewReplacement({
    current,
    next,
    credentials: [{ ...credential, key: "sk-b" }],
    registry,
  });
  expect(before.digest).not.toBe(keyOnly.digest);
  expect(explicitEmpty.flags).toContain("credential_change");
});

test("replacement preview: matches actual credential effects for plain removals, [] clears, registry channels and no-ops", () => {
  initializeIntegrations();
  const registry = getIntegrationRegistry();
  const base = emptyConfiguration();
  base.models.providers.push({
    id: "ch-main",
    presetId: "openai",
    displayName: "OpenAI Main",
    defaultApi: "openai-completions",
    baseUrl: "https://api.example.test/v1",
    enabled: true,
  });
  base.presets.items.push({
    id: "p-dlx",
    name: "DeepLX Custom",
    enabled: true,
    engine: { kind: "deeplx", endpointUrl: "https://dlx.example/translate" },
  });
  base.channels.detect.push(
    { id: "ai", enabled: true, config: { modelIds: [] } },
    { id: "google", enabled: true, config: {} },
    { id: "google-cloud", enabled: false, config: null },
  );
  base.channels.ocr.push(
    { id: "ai", enabled: false, config: null },
    { id: "baidu", enabled: true, config: { operation: "general" } },
  );
  const localCredentials = [
    { kind: "provider", id: "ch-main", key: "sk-main" },
    { kind: "preset", id: "p-dlx", engine: "deeplx", value: "tok-dlx" },
    { kind: "channel", capability: "ocr", id: "baidu", fields: { apiKey: "bk", secretKey: "bs" } },
  ] as const;

  // No-op with explicit matching credentials and registry-filtered non-credential channels: zero changes.
  const noOpExplicit = previewReplacement({
    current: base,
    next: base,
    credentials: [...localCredentials],
    localCredentials,
    registry,
  });
  expect(noOpExplicit.credentialChanges).toEqual({
    additions: 0,
    replacements: 0,
    removals: 0,
    missing: 0,
    destinations: [],
  });

  // No-op with omitted credentials: zero changes.
  const noOpPlain = previewReplacement({
    current: base,
    next: base,
    localCredentials,
    registry,
  });
  expect(noOpPlain.credentialChanges).toEqual({
    additions: 0,
    replacements: 0,
    removals: 0,
    missing: 0,
    destinations: [],
  });

  // No-op when an unkeyed provider already exists locally and credentials is [].
  const unkeyed = emptyConfiguration();
  unkeyed.models.providers.push({ ...base.models.providers[0]! });
  expect(
    previewReplacement({
      current: unkeyed,
      next: unkeyed,
      credentials: [],
      localCredentials: [],
      registry,
    }).credentialChanges,
  ).toEqual({
    additions: 0,
    replacements: 0,
    removals: 0,
    missing: 0,
    destinations: [],
  });

  // Plain import deleting a keyed provider and changing DeepLX endpoint reports 2 removals and skips detect/ai/google/null.
  const changedEndpoint = JSON.parse(JSON.stringify(base)) as ConfigurationV1;
  changedEndpoint.models.providers = [];
  changedEndpoint.presets.items = [
    {
      id: "p-dlx",
      name: "DeepLX Custom",
      enabled: true,
      engine: { kind: "deeplx", endpointUrl: "https://other.example/translate" },
    },
  ];
  const plainRemoval = previewReplacement({
    current: base,
    next: changedEndpoint,
    localCredentials,
    registry,
  });
  expect(plainRemoval.credentialChanges).toEqual({
    additions: 0,
    replacements: 0,
    removals: 2,
    missing: 0,
    destinations: ["DeepLX Custom", "OpenAI Main"],
  });
  expect(plainRemoval.flags).toContain("credential_change");

  // Explicit [] counts existing keys as removals (3), never missing and never double counted.
  const clearedAll = previewReplacement({
    current: base,
    next: base,
    credentials: [],
    localCredentials,
    registry,
  });
  expect(clearedAll.credentialChanges).toEqual({
    additions: 0,
    replacements: 0,
    removals: 3,
    missing: 0,
    destinations: ["DeepLX Custom", "OpenAI Main", "ocr: baidu"],
  });

  // Explicit replacement deleting provider & channel while updating DeepLX key at unchanged destination.
  const replaced = previewReplacement({
    current: base,
    next: changedEndpoint,
    credentials: [{ kind: "preset", id: "p-dlx", engine: "deeplx", value: "tok-updated" }],
    localCredentials,
    registry,
  });
  expect(replaced.credentialChanges).toEqual({
    additions: 0,
    replacements: 1,
    removals: 2,
    missing: 0,
    destinations: ["DeepLX Custom", "OpenAI Main", "ocr: baidu"],
  });
});
