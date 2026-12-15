import { expect, open, test } from "nsh/test";
import { t } from "nsh/i18n";
import { makeChannel, makeModel, makeSeedStorage } from "../models/__tests__/fixtures";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/store";
import type { AiPresetEngine, TranslationPreset } from "../../../src/features/presets/types";

function aiEngine(preset: TranslationPreset): AiPresetEngine {
  if (preset.engine.kind !== "ai") throw new Error("expected an AI preset");
  return preset.engine;
}

const APP_ENTRY = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

async function goToPresets(app: Awaited<ReturnType<typeof open>>) {
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-section");
}

function makeSamplePreset(overrides: Partial<TranslationPreset> = {}): TranslationPreset {
  return {
    id: "preset-1",
    name: "Saved Preset",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds: ["m-1"],
      templates: [
        {
          id: "tpl-1",
          name: "Default",
          systemTemplate: "Translate from {{source_language}} to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-1",
    },
    ...overrides,
  };
}

test("presets storage UI: retries a failed load", async () => {
  const sample = makeSamplePreset();
  const backing: Record<string, string> = {
    "settings.language": "en",
    [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [sample] }),
  };
  let failPresetsRead = true;

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: backing,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => {
          if (key === PRESETS_STORAGE_KEY && failPresetsRead) {
            throw new Error("Storage read unavailable");
          }
          return backing[key] ?? null;
        },
        "Storage.setItem": async (key: string, value: string) => {
          backing[key] = value;
        },
        "Storage.removeItem": async (key: string) => {
          delete backing[key];
        },
      },
    },
  });

  await goToPresets(app);

  await app.waitFor("id:presets-retry-button");
  expect(app.texts()).not.toContain("No presets yet");
  expect(app.texts().some((text) => text.includes("Storage read unavailable"))).toBe(true);
  expect(app.shows("id:add-preset-button")).toBe(false);
  expect(app.shows("id:empty-add-preset-button")).toBe(false);

  failPresetsRead = false;
  await app.press("id:presets-retry-button");
  await app.waitUntil(() => !app.shows("id:presets-retry-button"));

  expect(app.shows("id:add-preset-button")).toBe(true);
  expect(app.enabled("id:add-preset-button")).toBe(true);
  expect(app.texts()).toContain("Saved Preset");
});

test("preset recovery UI: can add a preset when all saved entries were skipped", async () => {
  const legacy = { ...makeSamplePreset(), name: "Unreadable Preset", enabled: "yes" };
  const raw = JSON.stringify({ version: 1, items: [legacy] });
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-ok", displayName: "OpenAI Main", enabled: true })],
      models: [makeModel({ id: "m-1", providerId: "ch-ok", modelKey: "gpt-4.1", enabled: true })],
      extra: { [PRESETS_STORAGE_KEY]: raw },
    }),
  });

  await goToPresets(app);
  await app.waitFor("id:presets-skipped-notice");
  expect(app.texts()).toContain("Skipped 1 unreadable preset. Its data was kept.");
  expect(app.shows("id:presets-retry-button")).toBe(false);
  expect(app.shows("id:preset-item-preset-1")).toBe(false);
  expect(app.shows("id:empty-add-preset-button")).toBe(true);
  expect(app.storage()[PRESETS_STORAGE_KEY]).toBe(raw);

  await app.press("id:empty-add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  await app.press("id:preset-type-ai");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  await app.waitFor("id:preset-name");
  await app.type("id:preset-name", "Replacement Preset");
  await app.press("id:preset-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1]");
  await app.press("role:option[OpenAI Main · gpt-4.1]");
  await app.press("id:preset-save");
  await app.waitUntil(() => app.storage()[PRESETS_STORAGE_KEY] !== raw);
  const saved = app.storage();
  const [unreadable, created] = JSON.parse(saved[PRESETS_STORAGE_KEY]!).items;
  expect(unreadable.enabled).toBe("yes");
  expect(unreadable.sourceLanguage).toBeUndefined();
  expect(created.name).toBe("Replacement Preset");
  expect(created.sourceLanguage).toBeUndefined();
  expect(created.targetLanguage).toBeUndefined();

  const reopened = await open(APP_ENTRY, { ...viewport, storage: saved });
  await goToPresets(reopened);
  await reopened.waitFor("id:presets-list");
  expect(reopened.shows("id:presets-skipped-notice")).toBe(true);
  expect(reopened.shows("id:preset-item-preset-1")).toBe(false);
  await reopened.press("text:Replacement Preset");
  await reopened.waitFor("id:preset-title");
  expect(reopened.accessibility("id:preset-title")?.name).toBe("Replacement Preset");
});

test("preset recovery UI: dismisses the skipped notice across navigation and restart", async () => {
  const raw = JSON.stringify({
    version: 1,
    items: [{ ...makeSamplePreset({ id: "legacy" }), enabled: "yes" }, makeSamplePreset()],
  });
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en", [PRESETS_STORAGE_KEY]: raw },
  });
  await goToPresets(app);
  await app.waitFor("id:presets-skipped-notice");
  await app.press("role:button[Dismiss skipped presets notice]");
  expect(app.shows("id:presets-skipped-notice")).toBe(false);
  expect(app.shows("id:preset-item-preset-1")).toBe(true);

  await app.press("id:integrations-nav-models");
  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:preset-item-preset-1");
  expect(app.shows("id:presets-skipped-notice")).toBe(false);

  const saved = app.storage();
  expect(saved[PRESETS_STORAGE_KEY]).toBe(raw);
  const reopened = await open(APP_ENTRY, { ...viewport, storage: saved });
  await goToPresets(reopened);
  await reopened.waitFor("id:preset-item-preset-1");
  expect(reopened.shows("id:presets-skipped-notice")).toBe(false);
});

test("presets storage UI: preserves edits after a failed write", async () => {
  const sample = makeSamplePreset();
  const backing: Record<string, string> = makeSeedStorage({
    channels: [makeChannel({ id: "ch-ok", displayName: "OpenAI Main", enabled: true })],
    models: [makeModel({ id: "m-1", providerId: "ch-ok", modelKey: "gpt-4.1", enabled: true })],
    extra: {
      [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [sample] }),
    },
  });
  let writeError: Error | null = new Error("DISK_FULL");

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: backing,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => backing[key] ?? null,
        "Storage.setItem": async (key: string, value: string) => {
          if (key === PRESETS_STORAGE_KEY && writeError) {
            throw writeError;
          }
          backing[key] = value;
        },
        "Storage.removeItem": async (key: string) => {
          delete backing[key];
        },
      },
    },
  });

  await goToPresets(app);
  await app.press("id:preset-item-preset-1");
  await app.waitFor("id:preset-title");
  expect(app.accessibility("id:preset-title")?.name).toBe("Saved Preset");

  // Failed save keeps draft edits and lets the user retry cleanly.
  await app.press("id:preset-enabled");
  await app.press("id:preset-save");

  await app.waitFor("id:preset-error-banner");
  expect(app.texts()).toContain("Could not save translation presets (DISK_FULL).");
  expect(app.accessibility("id:preset-enabled")?.checked).toBe("false");
  expect(app.enabled("id:preset-save")).toBe(true);
  expect(
    (JSON.parse(backing[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] }).items[0]!.enabled,
  ).toBe(true);

  writeError = null;
  await app.press("id:preset-save");
  await app.waitUntil(() => !app.shows("id:preset-error-banner"));
  expect(
    (JSON.parse(backing[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] }).items[0]!.enabled,
  ).toBe(false);

  // Failed delete keeps record, keeps confirmation open with error, and succeeds on retry.
  writeError = new Error("DISK_LOCKED");
  await app.press("id:preset-delete");
  await app.waitFor("id:preset-delete-dialog");
  await app.press("id:preset-delete-confirm");

  await app.waitUntil(() =>
    app.texts().some((text) => text.includes("Could not delete preset (DISK_LOCKED).")),
  );
  expect(app.shows("id:preset-delete-dialog")).toBe(true);
  expect(app.shows("id:preset-editor")).toBe(true);
  expect(
    (JSON.parse(backing[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] }).items,
  ).toHaveLength(1);

  writeError = null;
  await app.press("id:preset-delete-confirm");
  await app.waitUntil(() => !app.shows("id:preset-delete-dialog"));
  await app.waitFor("id:empty-add-preset-button");
  expect(
    (JSON.parse(backing[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] }).items,
  ).toHaveLength(0);
});

test("presets storage UI: retains bindings on Models load error", async () => {
  const sample = makeSamplePreset({
    id: "p-err",
    name: "Saved During Error",
    engine: {
      ...aiEngine(makeSamplePreset()),
      modelIds: ["m-ch-off", "m-ok"],
    },
  });
  const seededOnError = makeSeedStorage({
    extra: {
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [sample],
      }),
    },
  });
  const errApp = await open(APP_ENTRY, {
    ...viewport,
    storage: seededOnError,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => {
          if (key === "models.v2.providers") {
            throw new Error("Models storage failed");
          }
          return seededOnError[key] ?? null;
        },
        "Storage.setItem": async (key: string, value: string) => {
          seededOnError[key] = value;
        },
        "Storage.removeItem": async (key: string) => {
          delete seededOnError[key];
        },
      },
    },
  });

  await goToPresets(errApp);
  await errApp.press("id:preset-item-p-err");
  await errApp.waitFor("id:preset-title");
  expect(errApp.texts()).toContain("Models could not be loaded. Existing bindings are preserved.");
  expect(errApp.texts()).not.toContain("Model no longer exists in Models.");
  expect(errApp.texts().join("\n")).not.toContain("m-ch-off");
  expect(errApp.shows("id:preset-manage-models")).toBe(true);

  await errApp.press("id:rename-preset-button");
  await errApp.waitFor("id:rename-preset-input");
  await errApp.clear("id:rename-preset-input");
  await errApp.type("id:rename-preset-input", "Renamed Under Models Error");
  await errApp.press("id:confirm-rename-preset");
  await errApp.waitUntil(() => {
    const raw = seededOnError[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = JSON.parse(raw) as { items: TranslationPreset[] };
    return saved.items[0]?.name === "Renamed Under Models Error";
  });
  const savedAfterErrRename = JSON.parse(seededOnError[PRESETS_STORAGE_KEY]!) as {
    items: TranslationPreset[];
  };
  expect(aiEngine(savedAfterErrRename.items[0]!).modelIds).toEqual(["m-ch-off", "m-ok"]);

  await errApp.press("id:preset-manage-models");
  await errApp.waitFor("id:models-section");
});

test("presets storage UI: blocks leaving during a pending write", async () => {
  let resolveSlowWrite!: () => void;
  const slowBacking: Record<string, string> = makeSeedStorage({
    channels: [makeChannel({ id: "ch-ok", displayName: "OpenAI Ready", enabled: true })],
    models: [makeModel({ id: "m-1", providerId: "ch-ok", modelKey: "gpt-4.1", enabled: true })],
    extra: {
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [makeSamplePreset({ id: "p-2", name: "Preset Two" })],
      }),
    },
  });
  let presetWrites = 0;

  const slowApp = await open(APP_ENTRY, {
    ...viewport,
    storage: slowBacking,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => slowBacking[key] ?? null,
        "Storage.setItem": async (key: string, value: string) => {
          if (key === PRESETS_STORAGE_KEY) {
            presetWrites += 1;
            await new Promise<void>((resolve) => {
              resolveSlowWrite = resolve;
            });
          }
          slowBacking[key] = value;
        },
        "Storage.removeItem": async (key: string) => {
          delete slowBacking[key];
        },
      },
    },
  });

  await goToPresets(slowApp);
  await slowApp.press("id:preset-item-p-2");
  await slowApp.waitFor("id:preset-title");
  await slowApp.press("id:preset-enabled");
  const saveOp = slowApp.press("id:preset-save");
  await slowApp.waitUntil(() => presetWrites === 1);

  expect(slowApp.enabled("id:preset-save")).toBe(false);
  expect(slowApp.enabled("id:preset-cancel")).toBe(false);
  await slowApp.press("id:integrations-nav-models");
  expect(slowApp.shows("id:presets-section")).toBe(true);
  expect(slowApp.shows("id:models-section")).toBe(false);
  expect(slowApp.shows("id:preset-discard-dialog")).toBe(false);

  resolveSlowWrite();
  await saveOp;
  await slowApp.waitUntil(() => !slowApp.shows("id:preset-cancel"));

  await slowApp.press("id:integrations-nav-models");
  await slowApp.waitFor("id:models-section");
});

test("presets storage UI: model mapping changes drive thinking level options and cleanup", async () => {
  const channels = [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })];
  const select = "id:preset-model-thinking-level-0";
  const toggle = "id:preset-model-toggle-0";
  const preset = makeSamplePreset({
    id: "p-mapped",
    name: "Mapped Levels",
    engine: {
      ...aiEngine(makeSamplePreset()),
      modelIds: ["m-a"],
      thinkingLevelsByModelId: { "m-a": "medium" },
    },
  });
  const presetRaw = JSON.stringify({ version: 1, items: [preset] });
  const openWith = (model: ReturnType<typeof makeModel>, raw = presetRaw) =>
    open(APP_ENTRY, {
      ...viewport,
      locale: "en-US",
      storage: makeSeedStorage({
        channels,
        models: [model],
        extra: { [PRESETS_STORAGE_KEY]: raw },
      }),
    });
  const model = (overrides: Parameters<typeof makeModel>[0] = {}) =>
    makeModel({
      id: "m-a",
      providerId: "ch-openai",
      modelKey: "gpt-4.1",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["low"],
      ...overrides,
    });

  // The custom table supplies medium; the stored selection uses it.
  const custom = await openWith(
    model({ thinkingLevelsCustomized: true, customThinkingLevelMap: { medium: "high" } }),
  );
  await goToPresets(custom);
  await custom.press("id:preset-item-p-mapped");
  await custom.waitFor("id:preset-title");
  await custom.press(toggle);
  await custom.waitFor(select);
  expect(custom.accessibility(select)?.value).toBe("medium");
  await custom.press(select);
  await custom.waitFor("role:option[medium]");
  expect(custom.shows("role:option[low]")).toBe(false);
  await custom.press("role:option[medium]");

  // Changing only the mapped API value keeps the level and survives save.
  const remapped = await openWith(
    model({ thinkingLevelsCustomized: true, customThinkingLevelMap: { medium: "low" } }),
  );
  await goToPresets(remapped);
  await remapped.press("id:preset-item-p-mapped");
  await remapped.waitFor("id:preset-title");
  await remapped.press(toggle);
  await remapped.waitFor(select);
  expect(remapped.accessibility(select)?.value).toBe("medium");
  await remapped.press("id:preset-enabled");
  await remapped.press("id:preset-save");
  await remapped.waitUntil(() => {
    const raw = remapped.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = JSON.parse(raw) as { items: TranslationPreset[] };
    return (
      saved.items[0]!.enabled === false &&
      aiEngine(saved.items[0]!).thinkingLevelsByModelId?.["m-a"] === "medium"
    );
  });
  const remappedSaved = JSON.parse(remapped.storage()[PRESETS_STORAGE_KEY]!) as {
    items: TranslationPreset[];
  };
  expect(aiEngine(remappedSaved.items[0]!).thinkingLevelsByModelId).toEqual({ "m-a": "medium" });

  // Turning customization off removes medium: Default plus the stale hint, and save clears it.
  const builtIn = await openWith(model({ thinkingLevelsCustomized: false }));
  await goToPresets(builtIn);
  await builtIn.press("id:preset-item-p-mapped");
  await builtIn.waitFor("id:preset-title");
  expect(builtIn.texts()).toContain(t("presets.model.thinkingLevelStale"));
  await builtIn.press(toggle);
  await builtIn.waitFor(select);
  expect(builtIn.accessibility(select)?.value).toBe(t("common.thinkingLevels.default"));
  await builtIn.press(select);
  await builtIn.waitFor("role:option[low]");
  expect(builtIn.shows("role:option[medium]")).toBe(false);
  await builtIn.press(`role:option[${t("common.thinkingLevels.default")}]`);
  await builtIn.press("id:preset-save");
  await builtIn.waitUntil(() => {
    const raw = builtIn.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const engine = aiEngine((JSON.parse(raw) as { items: TranslationPreset[] }).items[0]!);
    return engine.thinkingLevelsByModelId === undefined;
  });
  const cleanedRaw = builtIn.storage()[PRESETS_STORAGE_KEY]!;

  // Re-enabling the custom table lists medium again, while the cleaned preset stays Default.
  const restored = await openWith(
    model({ thinkingLevelsCustomized: true, customThinkingLevelMap: { medium: "high" } }),
    cleanedRaw,
  );
  await goToPresets(restored);
  await restored.press("id:preset-item-p-mapped");
  await restored.waitFor("id:preset-title");
  expect(restored.texts()).not.toContain(t("presets.model.thinkingLevelStale"));
  await restored.press(toggle);
  await restored.waitFor(select);
  expect(restored.accessibility(select)?.value).toBe(t("common.thinkingLevels.default"));
  await restored.press(select);
  await restored.waitFor("role:option[medium]");
  expect(restored.shows("role:option[low]")).toBe(false);
});
