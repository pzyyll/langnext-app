import { expect, test } from "nsh/test";
import { AUTO_LANGUAGE } from "../../../src/framework/languages";
import {
  IMAGE_PREFERENCES_STORAGE_KEY,
  createImagePreferencesStore,
  type ImagePreferencesStorage,
} from "../../../src/features/image-translation/preferences";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: ImagePreferencesStorage & { values: Map<string, string> } = {
    values,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
  };
  return storage;
}

test("image preferences: an empty store starts on the defaults", async () => {
  const storage = memoryStorage();
  const store = createImagePreferencesStore(storage);
  await store.load();
  expect(store.snapshot()).toEqual({
    presetId: null,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  });
});

test("image preferences: choices survive a relaunch through storage", async () => {
  const storage = memoryStorage();
  const first = createImagePreferencesStore(storage);
  await first.load();
  await first.setOcr("paddle");
  await first.setPreset("llm");
  await first.setSource("zh");
  await first.setTarget("en");

  const relaunched = createImagePreferencesStore(storage);
  await relaunched.load();
  expect(relaunched.snapshot()).toEqual({
    ocrId: "paddle",
    presetId: "llm",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });
  expect(JSON.parse(storage.values.get(IMAGE_PREFERENCES_STORAGE_KEY) ?? "{}")).toEqual({
    version: 1,
    ocrId: "paddle",
    presetId: "llm",
    sourceLanguage: "zh",
    targetLanguage: "en",
  });
});

test("image preferences: a partial change keeps the other choices", async () => {
  const storage = memoryStorage({
    [IMAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      presetId: "llm",
      sourceLanguage: "ja",
      targetLanguage: "zh",
    }),
  });
  const store = createImagePreferencesStore(storage);
  await store.load();
  await store.setTarget("en");
  expect(store.snapshot()).toEqual({
    presetId: "llm",
    sourceLanguage: "ja",
    targetLanguage: "en",
  });
});

test("image preferences: unreadable records and unknown languages fall back", async () => {
  const broken = memoryStorage({ [IMAGE_PREFERENCES_STORAGE_KEY]: "{not json" });
  const brokenStore = createImagePreferencesStore(broken);
  await brokenStore.load();
  expect(brokenStore.snapshot()).toEqual({
    presetId: null,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  });

  const unknown = memoryStorage({
    [IMAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({
      version: 1,
      presetId: 7,
      sourceLanguage: "xx",
      targetLanguage: "auto",
    }),
  });
  const unknownStore = createImagePreferencesStore(unknown);
  await unknownStore.load();
  expect(unknownStore.snapshot()).toEqual({
    presetId: null,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  });
});

test("image preferences: a failed write keeps the last choice in memory", async () => {
  const storage: ImagePreferencesStorage = {
    getItem: async () => null,
    setItem: async () => {
      throw new Error("disk full");
    },
  };
  const store = createImagePreferencesStore(storage);
  await store.load();
  await store.setSource("zh");
  expect(store.snapshot().sourceLanguage).toBe("zh");
});
