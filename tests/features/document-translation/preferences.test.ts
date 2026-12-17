import { expect, test } from "nsh/test";
import { AUTO_LANGUAGE } from "../../../src/framework/languages";
import {
  DOCUMENT_PREFERENCES_STORAGE_KEY,
  createDocumentPreferencesStore,
  type DocumentPreferencesStorage,
} from "../../../src/features/document-translation/preferences";

const DEFAULTS = {
  presetId: null,
  route: null,
  sourceLanguage: AUTO_LANGUAGE,
  targetLanguage: AUTO_LANGUAGE,
};

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: DocumentPreferencesStorage & { values: Map<string, string> } = {
    values,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
  };
  return storage;
}

test("document preferences: an empty store starts on the defaults", async () => {
  const store = createDocumentPreferencesStore(memoryStorage());
  await store.load();
  expect(store.snapshot()).toEqual(DEFAULTS);
});

test("document preferences: choices survive a relaunch through storage", async () => {
  const storage = memoryStorage();
  const first = createDocumentPreferencesStore(storage);
  await first.load();
  await first.remember({
    presetId: "account",
    route: "deepl",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });

  const relaunched = createDocumentPreferencesStore(storage);
  await relaunched.load();
  expect(relaunched.snapshot()).toEqual({
    presetId: "account",
    route: "deepl",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });
  expect(JSON.parse(storage.values.get(DOCUMENT_PREFERENCES_STORAGE_KEY) ?? "{}")).toEqual({
    version: 1,
    presetId: "account",
    route: "deepl",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });
});

test("document preferences: a record stays whole across a burst of changes", async () => {
  const stored: string[] = [];
  const store = createDocumentPreferencesStore({
    getItem: async () => null,
    setItem: async (_key, value) => {
      // A slow first write must not let a later one overwrite it on disk.
      await new Promise((resolve) => setTimeout(resolve, 1));
      stored.push(value);
    },
  });
  await store.load();
  void store.remember({
    presetId: "account",
    route: "deepl",
    sourceLanguage: "ja",
    targetLanguage: "de",
  });
  await store.remember({
    presetId: "web",
    route: "local",
    sourceLanguage: "ko",
    targetLanguage: "zh",
  });
  expect(JSON.parse(stored[stored.length - 1] ?? "{}")).toEqual({
    version: 1,
    presetId: "web",
    route: "local",
    sourceLanguage: "ko",
    targetLanguage: "zh",
  });
  expect(store.snapshot()).toEqual({
    presetId: "web",
    route: "local",
    sourceLanguage: "ko",
    targetLanguage: "zh",
  });
});

test("document preferences: unreadable records and unknown values fall back", async () => {
  const broken = memoryStorage({ [DOCUMENT_PREFERENCES_STORAGE_KEY]: "{not json" });
  const brokenStore = createDocumentPreferencesStore(broken);
  await brokenStore.load();
  expect(brokenStore.snapshot()).toEqual(DEFAULTS);

  const unknown = memoryStorage({
    [DOCUMENT_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      presetId: 7,
      route: "ftp",
      sourceLanguage: "xx",
      targetLanguage: "xx",
    }),
  });
  const unknownStore = createDocumentPreferencesStore(unknown);
  await unknownStore.load();
  expect(unknownStore.snapshot()).toEqual(DEFAULTS);

  const stale = memoryStorage({
    [DOCUMENT_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 2,
      presetId: "account",
      route: "deepl",
      sourceLanguage: "zh",
      targetLanguage: "en",
    }),
  });
  const staleStore = createDocumentPreferencesStore(stale);
  await staleStore.load();
  expect(staleStore.snapshot()).toEqual(DEFAULTS);
});

test("document preferences: a failed write keeps the last choice in memory", async () => {
  const store = createDocumentPreferencesStore({
    getItem: async () => null,
    setItem: async () => {
      throw new Error("disk full");
    },
  });
  await store.load();
  await store.remember({
    presetId: null,
    route: "local",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });
  expect(store.snapshot()).toEqual({
    presetId: null,
    route: "local",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });
});
