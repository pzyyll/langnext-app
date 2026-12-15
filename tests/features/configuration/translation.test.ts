import { expect, test } from "nsh/test";
import { readTranslationPreferences } from "../../../src/features/configuration/translation";
import {
  createDocumentPreferencesStore,
  DOCUMENT_PREFERENCES_STORAGE_KEY,
} from "../../../src/features/document-translation/preferences";
import {
  createImagePreferencesStore,
  IMAGE_PREFERENCES_STORAGE_KEY,
} from "../../../src/features/image-translation/preferences";
import {
  createQuickTranslatePreferencesStore,
  QUICK_TRANSLATE_PREFERENCES_KEY,
} from "../../../src/features/quick-translate/preferences";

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

function memoryStorage() {
  const backing = new Map<string, string>();
  return {
    backing,
    storage: {
      getItem: async (key: string) => backing.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        backing.set(key, value);
      },
    },
  };
}

function quickRecord(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    doubleCopyEnabled: false,
    autoTranslate: true,
    markdownEnabled: true,
    sourceLanguage: "en",
    targetLanguage: "zh",
    cards: [
      { id: "card-b", presetId: "p-b", templateId: null, collapsed: false },
      { id: "card-a", presetId: "p-a", templateId: "t-1", collapsed: true },
    ],
    ...overrides,
  });
}

function imageRecord(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    presetId: "preset-image",
    ocrId: "paddle",
    sourceLanguage: "zh",
    targetLanguage: "en",
    ...overrides,
  });
}

function documentRecord(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    presetId: "preset-doc",
    route: "local",
    sourceLanguage: "en",
    targetLanguage: "ja",
    ...overrides,
  });
}

function allRecords() {
  return {
    [QUICK_TRANSLATE_PREFERENCES_KEY]: quickRecord(),
    [IMAGE_PREFERENCES_STORAGE_KEY]: imageRecord(),
    [DOCUMENT_PREFERENCES_STORAGE_KEY]: documentRecord(),
  };
}

test("translation preferences: projects all three sections without local fields", async () => {
  const { reader, reads } = readerOf(allRecords());

  const result = await readTranslationPreferences(reader);

  expect(result).toEqual({
    ok: true,
    value: {
      quick: {
        sourceLanguage: "en",
        targetLanguage: "zh",
        autoTranslate: true,
        markdownEnabled: true,
        cards: [
          { id: "card-b", presetId: "p-b", templateId: null },
          { id: "card-a", presetId: "p-a", templateId: "t-1" },
        ],
      },
      image: { sourceLanguage: "zh", targetLanguage: "en", presetId: "preset-image" },
      document: {
        sourceLanguage: "en",
        targetLanguage: "ja",
        presetId: "preset-doc",
        route: "local",
      },
    },
  });
  expect(reads).toEqual([
    QUICK_TRANSLATE_PREFERENCES_KEY,
    IMAGE_PREFERENCES_STORAGE_KEY,
    DOCUMENT_PREFERENCES_STORAGE_KEY,
  ]);
  const json = JSON.stringify(result);
  expect(json).not.toContain("doubleCopyEnabled");
  expect(json).not.toContain("collapsed");
  expect(json).not.toContain("ocrId");
  expect(JSON.stringify(result.ok && result.value.quick)).toBe(
    '{"sourceLanguage":"en","targetLanguage":"zh","autoTranslate":true,"markdownEnabled":true,"cards":[{"id":"card-b","presetId":"p-b","templateId":null},{"id":"card-a","presetId":"p-a","templateId":"t-1"}]}',
  );
});

test("translation preferences: local-only changes leave the portable result identical", async () => {
  const first = await readTranslationPreferences(readerOf(allRecords()).reader);
  const local = {
    [QUICK_TRANSLATE_PREFERENCES_KEY]: quickRecord({
      doubleCopyEnabled: true,
      cards: [
        { id: "card-b", presetId: "p-b", templateId: null, collapsed: true },
        { id: "card-a", presetId: "p-a", templateId: "t-1", collapsed: false },
      ],
    }),
    [IMAGE_PREFERENCES_STORAGE_KEY]: imageRecord({ ocrId: "baidu" }),
    [DOCUMENT_PREFERENCES_STORAGE_KEY]: documentRecord(),
  };
  const second = await readTranslationPreferences(readerOf(local).reader);
  expect(JSON.stringify(second)).toBe(JSON.stringify(first));
});

test("translation preferences: local saves still round-trip excluded fields", async () => {
  const memory = memoryStorage();
  memory.backing.set(
    QUICK_TRANSLATE_PREFERENCES_KEY,
    quickRecord({
      doubleCopyEnabled: true,
      cards: [{ id: "c1", presetId: "p1", templateId: "t1", collapsed: true }],
    }),
  );
  memory.backing.set(IMAGE_PREFERENCES_STORAGE_KEY, imageRecord({ ocrId: "paddle" }));
  memory.backing.set(DOCUMENT_PREFERENCES_STORAGE_KEY, documentRecord());

  const quick = createQuickTranslatePreferencesStore(memory.storage);
  await quick.load();
  await quick.savePopupState({ autoTranslate: false });
  const savedQuick = JSON.parse(memory.backing.get(QUICK_TRANSLATE_PREFERENCES_KEY)!);
  expect(savedQuick.doubleCopyEnabled).toBe(true);
  expect(savedQuick.cards[0].collapsed).toBe(true);
  expect(savedQuick.sourceLanguage).toBe("en");

  const image = createImagePreferencesStore(memory.storage);
  await image.load();
  await image.setOcr("baidu");
  const savedImage = JSON.parse(memory.backing.get(IMAGE_PREFERENCES_STORAGE_KEY)!);
  expect(savedImage.ocrId).toBe("baidu");
  expect(savedImage.presetId).toBe("preset-image");
  expect(savedImage.sourceLanguage).toBe("zh");

  const document = createDocumentPreferencesStore(memory.storage);
  await document.load();
  await document.remember({ ...document.snapshot(), route: "deepl" });
  const savedDocument = JSON.parse(memory.backing.get(DOCUMENT_PREFERENCES_STORAGE_KEY)!);
  expect(savedDocument.route).toBe("deepl");
  expect(savedDocument.targetLanguage).toBe("ja");

  const result = await readTranslationPreferences(
    readerOf(Object.fromEntries(memory.backing)).reader,
  );
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.quick.cards).toEqual([{ id: "c1", presetId: "p1", templateId: "t1" }]);
  expect(result.value.image).toEqual({
    sourceLanguage: "zh",
    targetLanguage: "en",
    presetId: "preset-image",
  });
  expect(result.value.document.route).toBe("deepl");
  expect(JSON.stringify(result)).not.toContain("ocrId");
});

test("translation preferences: missing storage and missing optional fields keep store defaults", async () => {
  const expected = {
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
  };
  expect(await readTranslationPreferences(readerOf({}).reader)).toEqual({
    ok: true,
    value: expected,
  });

  const minimal = {
    [QUICK_TRANSLATE_PREFERENCES_KEY]: JSON.stringify({ version: 1, doubleCopyEnabled: false }),
    [IMAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 1 }),
    [DOCUMENT_PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 1 }),
  };
  expect(await readTranslationPreferences(readerOf(minimal).reader)).toEqual({
    ok: true,
    value: expected,
  });
});

test("translation preferences: rejects repeated cards, invalid routes, unknown languages and bad versions", async () => {
  const malformed = { ok: false, issue: { section: "translation", code: "malformed" } };
  const unsupported = { ok: false, issue: { section: "translation", code: "unsupported_version" } };
  const readKey = (key: string, raw: string) =>
    readTranslationPreferences(readerOf({ [key]: raw }).reader);

  expect(
    await readKey(
      QUICK_TRANSLATE_PREFERENCES_KEY,
      quickRecord({
        cards: [
          { id: "dup", presetId: "p-1", templateId: null, collapsed: false },
          { id: "dup", presetId: "p-2", templateId: null, collapsed: false },
        ],
      }),
    ),
  ).toEqual(malformed);
  expect(
    await readKey(QUICK_TRANSLATE_PREFERENCES_KEY, quickRecord({ sourceLanguage: "xx" })),
  ).toEqual(malformed);
  expect(
    await readKey(QUICK_TRANSLATE_PREFERENCES_KEY, quickRecord({ targetLanguage: "xx" })),
  ).toEqual(malformed);
  expect(await readKey(QUICK_TRANSLATE_PREFERENCES_KEY, quickRecord({ version: 2 }))).toEqual(
    unsupported,
  );
  expect(await readKey(QUICK_TRANSLATE_PREFERENCES_KEY, "not json")).toEqual(malformed);

  expect(
    await readKey(IMAGE_PREFERENCES_STORAGE_KEY, imageRecord({ sourceLanguage: "xx" })),
  ).toEqual(malformed);
  expect(
    await readKey(IMAGE_PREFERENCES_STORAGE_KEY, imageRecord({ sourceLanguage: null })),
  ).toEqual(malformed);
  expect(await readKey(IMAGE_PREFERENCES_STORAGE_KEY, imageRecord({ presetId: "" }))).toEqual(
    malformed,
  );
  expect(await readKey(IMAGE_PREFERENCES_STORAGE_KEY, imageRecord({ ocrId: "future" }))).toEqual(
    malformed,
  );
  expect(await readKey(IMAGE_PREFERENCES_STORAGE_KEY, imageRecord({ version: 2 }))).toEqual(
    unsupported,
  );
  expect(await readKey(IMAGE_PREFERENCES_STORAGE_KEY, "not json")).toEqual(malformed);

  expect(
    await readKey(DOCUMENT_PREFERENCES_STORAGE_KEY, documentRecord({ route: "cloud" })),
  ).toEqual(malformed);
  expect(
    await readKey(DOCUMENT_PREFERENCES_STORAGE_KEY, documentRecord({ targetLanguage: "xx" })),
  ).toEqual(malformed);
  expect(await readKey(DOCUMENT_PREFERENCES_STORAGE_KEY, documentRecord({ presetId: 7 }))).toEqual(
    malformed,
  );
  expect(await readKey(DOCUMENT_PREFERENCES_STORAGE_KEY, documentRecord({ version: 2 }))).toEqual(
    unsupported,
  );
});

test("translation preferences: thrown reads are read_failed and only exact keys are read", async () => {
  const ok = readerOf({});
  await readTranslationPreferences(ok.reader);
  expect(ok.reads).toEqual([
    QUICK_TRANSLATE_PREFERENCES_KEY,
    IMAGE_PREFERENCES_STORAGE_KEY,
    DOCUMENT_PREFERENCES_STORAGE_KEY,
  ]);

  for (const key of [
    QUICK_TRANSLATE_PREFERENCES_KEY,
    IMAGE_PREFERENCES_STORAGE_KEY,
    DOCUMENT_PREFERENCES_STORAGE_KEY,
  ]) {
    const { reader, failReadOf } = readerOf(allRecords());
    failReadOf(key);
    expect(await readTranslationPreferences(reader)).toEqual({
      ok: false,
      issue: { section: "translation", code: "read_failed" },
    });
  }
});
