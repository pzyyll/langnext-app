import { expect, test } from "nsh/test";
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
  const preview = previewReplacement({
    current,
    next,
    credentials: [credential],
    localExclusions: 4,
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
  });
  expect(again.digest).toBe(preview.digest);
  const changedBaseline = emptyConfiguration();
  changedBaseline.general.appearance = "dark";
  expect(previewReplacement({ current: changedBaseline, next }).digest).not.toBe(preview.digest);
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
  let error: unknown;
  try {
    previewReplacement({ current, next });
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code: "duplicate_id" });
  expect(error instanceof ReplacementPreviewError).toBe(true);
  error = null;
  try {
    previewReplacement({ current, next: current, pendingRestore: true });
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
  const credential = { kind: "provider", id: "ch-local", key: "sk-a" } as const;
  const omitted = previewReplacement({ current, next });
  const explicitEmpty = previewReplacement({ current, next, credentials: [] });
  expect(omitted.digest).not.toBe(explicitEmpty.digest);
  const before = previewReplacement({ current, next, credentials: [credential] });
  const keyOnly = previewReplacement({
    current,
    next,
    credentials: [{ ...credential, key: "sk-b" }],
  });
  expect(before.digest).not.toBe(keyOnly.digest);
  expect(explicitEmpty.flags).toContain("credential_change");
});
