import { expect, test } from "nsh/test";
import type { TranslationKey } from "nsh/i18n";
import {
  assembleFeatureModules,
  loadFeatureModules,
  type FeatureModule,
  type FeatureSettingsSection,
  type WordbookFeatureService,
} from "./feature-modules";

const sectionTitle: TranslationKey = "settings.sections.wordbook";

/** A loader that records every call, so a test sees when startup ran it. */
function loadedModule(id: string, loaded: string[]): FeatureModule {
  return {
    id,
    load: async () => {
      loaded.push(id);
    },
  };
}

function wordbookSection(): FeatureSettingsSection {
  return { titleKey: sectionTitle, Component: () => null };
}

function wordbookService(): WordbookFeatureService {
  return {
    ankiEnabled: () => false,
    currentAnkiBinding: () => null,
    addToAnki: async () => ({ ok: false, failure: "blank" }),
  };
}

test("feature modules: an empty list assembles nothing and loads nothing", async () => {
  const assembled = assembleFeatureModules([]);
  expect(assembled.modules).toEqual([]);
  expect(assembled.settingsSections).toEqual([]);
  expect(assembled.wordbook).toBeNull();
  await expect(loadFeatureModules([])).resolves.toMatchObject({ modules: [] });
});

test("feature modules: assembly keeps the list order and never runs a loader", () => {
  const loaded: string[] = [];
  const assembled = assembleFeatureModules([
    loadedModule("first", loaded),
    loadedModule("second", loaded),
  ]);
  expect(assembled.modules.map((module) => module.id)).toEqual(["first", "second"]);
  expect(loaded).toEqual([]);
});

test("feature modules: each module loads once per startup", async () => {
  const loaded: string[] = [];
  const assembled = await loadFeatureModules([
    loadedModule("first", loaded),
    loadedModule("second", loaded),
  ]);
  expect(loaded).toEqual(["first", "second"]);
  expect(assembled.modules.map((module) => module.id)).toEqual(["first", "second"]);
});

test("feature modules: a duplicate ID fails before any loader runs", async () => {
  const loaded: string[] = [];
  const run = () =>
    loadFeatureModules([loadedModule("duplicate", loaded), loadedModule("duplicate", loaded)]);
  await expect(run()).rejects.toMatchObject({ name: "FeatureModuleError", id: "duplicate" });
  expect(loaded).toEqual([]);
});

test("feature modules: a section ID the core settings own fails before any loader runs", async () => {
  const loaded: string[] = [];
  const run = () =>
    loadFeatureModules([
      {
        id: "ocr",
        settingsSection: wordbookSection(),
        load: async () => {
          loaded.push("ocr");
        },
      },
    ]);
  await expect(run()).rejects.toMatchObject({ name: "FeatureModuleError", id: "ocr" });
  expect(loaded).toEqual([]);
});

test("feature modules: two Wordbook services fail before any loader runs", async () => {
  const loaded: string[] = [];
  const run = () =>
    loadFeatureModules([
      {
        id: "one",
        wordbook: wordbookService(),
        load: async () => {
          loaded.push("one");
        },
      },
      {
        id: "two",
        wordbook: wordbookService(),
        load: async () => {
          loaded.push("two");
        },
      },
    ]);
  await expect(run()).rejects.toMatchObject({ name: "FeatureModuleError", id: "two" });
  expect(loaded).toEqual([]);
});

test("feature modules: a rejected loader reaches the startup caller", async () => {
  const failure = new Error("loader failed");
  const run = () =>
    loadFeatureModules([
      {
        id: "failing",
        load: async () => {
          throw failure;
        },
      },
    ]);
  await expect(run()).rejects.toThrow("loader failed");
});

test("feature modules: sections and the Wordbook service come from the same ordered list", () => {
  const service = wordbookService();
  const assembled = assembleFeatureModules([
    { id: "alpha", settingsSection: wordbookSection() },
    { id: "wordbook", settingsSection: wordbookSection(), wordbook: service },
  ]);
  expect(assembled.settingsSections.map((section) => section.id)).toEqual(["alpha", "wordbook"]);
  expect(assembled.settingsSections[0]!.titleKey).toBe(sectionTitle);
  expect(assembled.wordbook).toBe(service);
});
