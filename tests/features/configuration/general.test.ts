import { expect, test } from "nsh/test";
import { readGeneralSettings } from "../../../src/features/configuration/general";
import { LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY } from "../../../src/features/language-detection/preferences";
import { APPEARANCE_STORAGE_KEY } from "../../../src/features/settings/appearance";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";

function createReader(initial: Record<string, string> = {}) {
  const reads: string[] = [];
  const writes: string[] = [];
  let failKey: string | null = null;
  const reader = {
    getItem: async (key: string) => {
      reads.push(key);
      if (key === failKey) throw new Error("storage read failed");
      return initial[key] ?? null;
    },
    setItem: async (key: string) => {
      writes.push(key);
    },
  };
  return {
    reader,
    reads,
    writes,
    failReadOf: (key: string) => {
      failKey = key;
    },
  };
}

function detectionRecord(
  nativeLanguage: unknown,
  preferredTranslationLanguage: unknown,
  version: unknown = 1,
) {
  return JSON.stringify({ version, nativeLanguage, preferredTranslationLanguage });
}

test("general settings: saved choices win over runtime defaults and no write happens", async () => {
  const { reader, reads, writes } = createReader({
    [LANGUAGE_STORAGE_KEY]: "zh-CN",
    [APPEARANCE_STORAGE_KEY]: "system",
    [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: detectionRecord("zh", "en"),
  });

  const result = await readGeneralSettings(reader);

  expect(result).toEqual({
    ok: true,
    value: {
      language: "zh-CN",
      appearance: "system",
      nativeLanguage: "zh",
      preferredTranslationLanguage: "en",
    },
  });
  expect([...reads].sort()).toEqual(
    [
      LANGUAGE_STORAGE_KEY,
      APPEARANCE_STORAGE_KEY,
      LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
    ].sort(),
  );
  expect(writes).toEqual([]);
});

test("general settings: empty storage returns complete defaults", async () => {
  const { reader } = createReader();

  expect(await readGeneralSettings(reader)).toEqual({
    ok: true,
    value: {
      language: "system",
      appearance: "system",
      nativeLanguage: null,
      preferredTranslationLanguage: null,
    },
  });
});

test("general settings: a missing scalar uses its default while other saved choices survive", async () => {
  const { reader } = createReader({
    [LANGUAGE_STORAGE_KEY]: "en",
    [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: detectionRecord("ja", null),
  });

  expect(await readGeneralSettings(reader)).toEqual({
    ok: true,
    value: {
      language: "en",
      appearance: "system",
      nativeLanguage: "ja",
      preferredTranslationLanguage: null,
    },
  });
});

test("general settings: unknown language and appearance values are malformed, not defaults", async () => {
  for (const [key, value] of [
    [LANGUAGE_STORAGE_KEY, "fr-FR"],
    [LANGUAGE_STORAGE_KEY, " en"],
    [APPEARANCE_STORAGE_KEY, "blue"],
    [APPEARANCE_STORAGE_KEY, ""],
  ] as const) {
    const { reader } = createReader({ [key]: value });
    expect(await readGeneralSettings(reader)).toEqual({
      ok: false,
      issue: { section: "general", code: "malformed" },
    });
  }
});

test("general settings: invalid detection languages, identical choices and malformed records fail", async () => {
  const records = [
    detectionRecord("xx", null),
    detectionRecord("zh", "zh"),
    detectionRecord("auto", null),
    detectionRecord("zh", "en", "1"),
    "not json",
    "[]",
    JSON.stringify({ version: 1, nativeLanguage: "zh" }),
  ];
  for (const raw of records) {
    const { reader } = createReader({ [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: raw });
    expect(await readGeneralSettings(reader)).toEqual({
      ok: false,
      issue: { section: "general", code: "malformed" },
    });
  }
});

test("general settings: an unsupported detection record version is reported separately", async () => {
  const { reader } = createReader({
    [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: detectionRecord("zh", "en", 2),
  });

  expect(await readGeneralSettings(reader)).toEqual({
    ok: false,
    issue: { section: "general", code: "unsupported_version" },
  });
});

test("general settings: a thrown read is read_failed, not an absent key", async () => {
  for (const key of [
    LANGUAGE_STORAGE_KEY,
    APPEARANCE_STORAGE_KEY,
    LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
  ]) {
    const { reader, failReadOf } = createReader({
      [LANGUAGE_STORAGE_KEY]: "en",
      [APPEARANCE_STORAGE_KEY]: "dark",
      [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: detectionRecord("zh", "en"),
    });
    failReadOf(key);
    expect(await readGeneralSettings(reader)).toEqual({
      ok: false,
      issue: { section: "general", code: "read_failed" },
    });
  }
});
