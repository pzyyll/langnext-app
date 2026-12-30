import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import { expect, open, test, type App } from "nsh/test";
import { makeChannel, makeModel, makeSeedStorage } from "../models/__tests__/fixtures";
import {
  googleCloudUsageStorageKey,
  nextUsageReset,
  usageMonthKey,
} from "../../../src/features/presets/google-cloud-usage";
import {
  deepLCredentialStorageKey,
  DEEPLX_TOKEN_KEY_PREFIX,
  deeplxTokenStorageKey,
  googleCloudCredentialStorageKey,
  PRESETS_STORAGE_KEY,
} from "../../../src/features/presets/store";
import type { AiPresetEngine, TranslationPreset } from "../../../src/features/presets/types";

const DEEPL_USAGE_ROUTE = "GET https://api-free.deepl.com/v2/usage";

function makeDeepLPresetRecord(id: string, name: string, credentialRef: string): TranslationPreset {
  return {
    id,
    name,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "deepl", credentialRef },
  };
}

function makeGoogleCloudPresetRecord(
  id: string,
  name: string,
  credentialRef: string,
): TranslationPreset {
  return {
    id,
    name,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "google-cloud", credentialRef },
  };
}

async function choosePresetType(
  app: App,
  kind: "ai" | "deepl" | "deeplx" | "google-cloud" | "google-web",
) {
  await app.waitFor("id:add-preset-dialog");
  await app.press(`id:preset-type-${kind}`);
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
}

async function waitForPresetEditor(app: App) {
  await app.waitFor("id:preset-title");
}

async function goToPresets(app: App) {
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-section");
}

function presetTitle(app: App): string {
  return app.accessibility("id:preset-title")?.name ?? "";
}

/** Renames the selected preset in the header, which persists at once. */
async function renamePreset(app: App, name: string) {
  await app.press("id:rename-preset-button");
  await app.waitFor("id:rename-preset-input");
  await app.clear("id:rename-preset-input");
  await app.type("id:rename-preset-input", name);
  await app.press("id:confirm-rename-preset");
  await app.waitUntil(() => !app.shows("id:rename-preset-input"));
}

function aiEngine(preset: TranslationPreset): AiPresetEngine {
  if (preset.engine.kind !== "ai") throw new Error("expected an AI preset");
  return preset.engine;
}

const APP_ENTRY = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

test("presets ui: saves a new preset", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({
        id: "m-1",
        providerId: "ch-openai",
        modelKey: "gpt-4.1-mini",
        enabled: true,
      }),
    ],
  });

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: seed,
  });

  await goToPresets(app);

  await app.press("id:empty-add-preset-button");
  await choosePresetType(app, "ai");
  await app.waitFor("id:preset-name");

  // Name field takes focus automatically when creating a new draft.
  await app.keyboard.press("a");
  expect(app.value("id:preset-name")).toBe("a");
  await app.clear("id:preset-name");
  await app.type("id:preset-name", "Technical EN to ZH");

  await app.press("id:preset-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1-mini]");
  await app.press("role:option[OpenAI Main · gpt-4.1-mini]");

  await app.press("id:preset-enabled");
  await app.press("id:preset-save");

  await app.waitUntil(() => Boolean(app.storage()[PRESETS_STORAGE_KEY]));
  expect(app.requests()).toHaveLength(0);

  const persisted = app.storage();
  const parsed = JSON.parse(persisted[PRESETS_STORAGE_KEY]!) as {
    version: number;
    items: TranslationPreset[];
  };
  expect(parsed.version).toBe(1);
  expect(parsed.items).toHaveLength(1);
  expect(parsed.items[0]).toMatchObject({
    name: "Technical EN to ZH",
    enabled: false,
    engine: {
      kind: "ai",
      modelIds: ["m-1"],
    },
  });
  expect(app.shows("id:preset-temperature")).toBe(false);
  expect(app.shows("id:preset-max-output-tokens")).toBe(false);
  const savedEngine = aiEngine(parsed.items[0]!);
  expect(savedEngine.templates).toHaveLength(1);
  expect(savedEngine.defaultTemplateId).toBe(savedEngine.templates[0]!.id);

  // Reopen the app from persisted storage and confirm fields reload faithfully.
  const reopened = await open(APP_ENTRY, {
    ...viewport,
    storage: persisted,
  });
  await goToPresets(reopened);
  await reopened.press("text:Technical EN to ZH");
  await waitForPresetEditor(reopened);
  expect(presetTitle(reopened)).toBe("Technical EN to ZH");
  expect(reopened.texts()).toContain("OpenAI Main · gpt-4.1-mini");

  // With zero eligible models, Save is blocked on a new draft and Manage Models offers recovery.
  const emptyModelsApp = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await goToPresets(emptyModelsApp);
  await emptyModelsApp.press("id:empty-add-preset-button");
  await choosePresetType(emptyModelsApp, "ai");
  await emptyModelsApp.waitFor("id:preset-name");
  expect(emptyModelsApp.enabled("id:preset-save")).toBe(false);
  expect(emptyModelsApp.shows("id:preset-manage-models")).toBe(true);

  await emptyModelsApp.press("id:preset-manage-models");
  await emptyModelsApp.waitFor("id:models-section");
});

test("presets ui: no languages", async () => {
  const savedPreset = makePresetRecord("p-language-free", "Language Free", ["m-1"]);
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-1",
          providerId: "ch-openai",
          modelKey: "gpt-4.1",
          enabled: true,
        }),
      ],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [savedPreset] }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-language-free");
  await waitForPresetEditor(app);

  // A saved AI preset shows its engine configuration only.
  expect(presetTitle(app)).toBe("Language Free");
  expect(app.shows("id:preset-source-language")).toBe(false);
  expect(app.shows("id:preset-target-language")).toBe(false);
  expect(app.texts()).not.toContain("Languages");
  expect(app.shows("id:preset-enabled")).toBe(true);
  expect(app.shows("id:preset-model-row-0")).toBe(true);
  expect(app.shows("id:preset-model-select-0")).toBe(false);
  expect(app.shows("id:preset-template-name")).toBe(true);

  // Return to the list and verify a new AI draft saves engine configuration without a language selection.
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:add-preset-button");
  await choosePresetType(app, "ai");
  await app.waitFor("id:preset-name");
  expect(app.shows("id:preset-source-language")).toBe(false);
  expect(app.shows("id:preset-target-language")).toBe(false);
  await app.type("id:preset-name", "No Languages Draft");
  await app.press("id:preset-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1]");
  await app.press("role:option[OpenAI Main · gpt-4.1]");
  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = JSON.parse(raw) as { items: TranslationPreset[] };
    return saved.items.some((item) => item.name === "No Languages Draft");
  });
});

test("presets ui: preset type", async () => {
  const preset = makePresetRecord("p-type", "Type Preset", ["m-1"]);
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1", enabled: true }),
      ],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
      },
    }),
  });

  await goToPresets(app);
  await app.waitFor("id:presets-list");
  expect(app.shows("id:preset-item-p-type")).toBe(true);
  expect(app.shows("id:preset-title")).toBe(false);

  // Header Add keeps the list behind the picker until a preset type is chosen.
  await app.press("id:add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  expect(app.shows("id:presets-list")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  expect(app.shows("id:presets-list")).toBe(true);
  expect(app.shows("id:preset-title")).toBe(false);

  // Dismissing the picker via Cancel also keeps the list untouched.
  await app.press("id:add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  await app.press("id:preset-type-cancel");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  expect(app.shows("id:presets-list")).toBe(true);

  // A dirty editor guards breadcrumb return: Keep Editing preserves the edit, Discard returns to list.
  await app.press("id:preset-item-p-type");
  await waitForPresetEditor(app);
  expect(presetTitle(app)).toBe("Type Preset");
  expect(app.shows("id:preset-name")).toBe(false);
  await app.press("id:preset-enabled");
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-keep-editing");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(presetTitle(app)).toBe("Type Preset");
  expect(app.accessibility("id:preset-enabled")?.checked).toBe("false");

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  await app.waitFor("id:presets-list");

  // Starting an AI draft opens the editor with the name focused and no language controls.
  await app.press("id:add-preset-button");
  await choosePresetType(app, "ai");
  await app.waitFor("id:preset-name");
  expect(app.shows("id:presets-breadcrumb")).toBe(true);
  expect(app.value("id:preset-name")).toBe("");
  // A new draft types its title in the body; only a saved preset renames in the header.
  expect(app.shows("id:rename-preset-button")).toBe(false);
  expect(app.shows("id:preset-source-language")).toBe(false);
  expect(app.shows("id:preset-target-language")).toBe(false);
  await app.keyboard.press("a");
  expect(app.value("id:preset-name")).toBe("a");

  // The empty-state entry point uses the same picker.
  const emptyApp = await open(APP_ENTRY, { ...viewport, storage: makeSeedStorage({}) });
  await goToPresets(emptyApp);
  await emptyApp.waitFor("id:empty-add-preset-button");
  await emptyApp.press("id:empty-add-preset-button");
  await emptyApp.waitFor("id:add-preset-dialog");
  expect(emptyApp.shows("id:preset-type-ai")).toBe(true);
  expect(emptyApp.shows("id:preset-type-deepl")).toBe(true);
  expect(emptyApp.shows("id:preset-type-google-cloud")).toBe(true);
  expect(emptyApp.shows("id:preset-type-google-web")).toBe(true);
  await emptyApp.press("id:preset-type-cancel");
  await emptyApp.waitUntil(() => !emptyApp.shows("id:add-preset-dialog"));
  expect(emptyApp.shows("id:empty-add-preset-button")).toBe(true);
});

test("presets ui: renames a preset in the header and saves at once", async () => {
  const preset = makePresetRecord("p-rename", "Original Name", ["m-1"]);
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1", enabled: true }),
      ],
      extra: { [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }) },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-rename");
  await waitForPresetEditor(app);
  expect(presetTitle(app)).toBe("Original Name");

  // Cancel leaves the stored title untouched.
  await app.press("id:rename-preset-button");
  await app.waitFor("id:rename-preset-input");
  expect(app.value("id:rename-preset-input")).toBe("Original Name");
  await app.clear("id:rename-preset-input");
  await app.type("id:rename-preset-input", "Discarded Name");
  await app.press("id:cancel-rename-preset");
  await app.waitUntil(() => !app.shows("id:rename-preset-input"));
  expect(presetTitle(app)).toBe("Original Name");

  // An empty title cannot be saved.
  await app.press("id:rename-preset-button");
  await app.waitFor("id:rename-preset-input");
  await app.clear("id:rename-preset-input");
  expect(app.enabled("id:confirm-rename-preset")).toBe(false);
  await app.press("id:cancel-rename-preset");
  await app.waitUntil(() => !app.shows("id:rename-preset-input"));

  // Saving the title writes at once: no form save follows, and the editor stays clean.
  await renamePreset(app, "Renamed Preset");
  expect(presetTitle(app)).toBe("Renamed Preset");
  expect(app.shows("id:preset-save")).toBe(false);
  expect(app.shows("id:preset-delete")).toBe(true);
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  expect(app.shows("id:preset-item-p-rename >> text:Renamed Preset")).toBe(true);
  const stored = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as {
    items: TranslationPreset[];
  };
  expect(stored.items[0]!.name).toBe("Renamed Preset");

  // A rename survives a restart.
  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await goToPresets(reopened);
  await reopened.press("id:preset-item-p-rename");
  await waitForPresetEditor(reopened);
  expect(presetTitle(reopened)).toBe("Renamed Preset");
});

test("presets ui: DeepL editor", async () => {
  const usageBody = { character_count: 180118, character_limit: 1250000 };
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({}),
    network: { [DEEPL_USAGE_ROUTE]: { status: 200, body: usageBody } },
  });
  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  await app.press("id:preset-type-deepl");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  await app.waitFor("id:preset-deepl-api-key");

  // A DeepL preset needs no AI model and shows no languages, models, or prompts.
  expect(app.shows("id:preset-source-language")).toBe(false);
  expect(app.shows("id:preset-target-language")).toBe(false);
  expect(app.shows("id:preset-model-row-0")).toBe(false);
  expect(app.shows("id:preset-model-select-0")).toBe(false);
  expect(app.shows("id:preset-model-thinking-level-0")).toBe(false);
  expect(app.shows("id:preset-temperature")).toBe(false);
  expect(app.shows("id:preset-template-name")).toBe(false);
  expect(app.shows("id:preset-manage-models")).toBe(false);
  expect(app.value("id:preset-deepl-api-key")).toBe("");
  expect(app.texts()).toContain(t("presets.deepl.keyLabel"));
  // Usage needs a stored key, so a new draft shows no usage section.
  expect(app.shows("id:preset-deepl-usage")).toBe(false);

  await app.type("id:preset-name", "DeepL Free");

  // A missing key fails with the localized field error and focuses the key input.
  await app.press("id:preset-save");
  await app.waitUntil(() => app.texts().includes(t("presets.error.deeplKeyRequired")));
  expect(app.storage()[PRESETS_STORAGE_KEY]).toBeUndefined();
  await app.keyboard.press("d");
  expect(app.value("id:preset-deepl-api-key")).toBe("d");
  await app.clear("id:preset-deepl-api-key");
  await app.type("id:preset-deepl-api-key", "deepl-test:fx");

  await app.press("id:preset-save");
  await app.waitUntil(() => Boolean(app.storage()[PRESETS_STORAGE_KEY]));
  await app.waitUntil(() => app.shows("id:preset-deepl-usage-count"));
  expect(app.requests()).toHaveLength(1);
  expect(app.requests()[0]!.method).toBe("GET");
  expect(app.requests()[0]!.url).toBe("https://api-free.deepl.com/v2/usage");
  expect(app.requests()[0]!.headers.authorization).toBe("DeepL-Auth-Key deepl-test:fx");
  expect(app.texts()).toContain("180,118");
  const raw = app.storage()[PRESETS_STORAGE_KEY]!;
  expect(raw).not.toContain("deepl-test:fx");
  expect(raw).not.toContain("thinkingLevelsByModelId");
  const savedItems = JSON.parse(raw).items as TranslationPreset[];
  expect(savedItems[0]!.engine.kind).toBe("deepl");
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  expect(app.texts()).toContain("DeepL API");

  // Reopening shows the stored-key placeholder state, not the key; a replacement is dirty.
  const reopened = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: app.storage(),
    network: { [DEEPL_USAGE_ROUTE]: { status: 200, body: usageBody } },
  });
  await goToPresets(reopened);
  await reopened.waitFor("id:presets-list");
  expect(reopened.texts()).toContain("DeepL API");
  await reopened.press("text:DeepL Free");
  await reopened.waitFor("id:preset-deepl-api-key");
  expect(reopened.value("id:preset-deepl-api-key")).toBe("");
  expect(reopened.shows("id:preset-save")).toBe(false);
  await reopened.waitUntil(() => reopened.shows("id:preset-deepl-usage-count"));
  expect(reopened.requests()).toHaveLength(1);
  expect(reopened.shows("text:••••••••••••••••••••")).toBe(true);
  expect(reopened.shows("id:preset-deepl-api-key-toggle")).toBe(true);
  await reopened.press("id:preset-deepl-api-key-toggle");
  await reopened.waitUntil(() => reopened.value("id:preset-deepl-api-key") === "deepl-test:fx");
  expect(reopened.shows("id:preset-save")).toBe(false);
  await reopened.press("id:preset-deepl-api-key-toggle");
  await reopened.waitUntil(() => reopened.value("id:preset-deepl-api-key") === "");
  await reopened.type("id:preset-deepl-api-key", "deepl-replacement:fx");
  expect(reopened.enabled("id:preset-save")).toBe(true);
  expect(reopened.storage()[PRESETS_STORAGE_KEY]).not.toContain("deepl-replacement:fx");

  // Replacing the key reads usage again with the new key.
  await reopened.press("id:preset-save");
  await reopened.waitUntil(() => reopened.requests().length === 2);
  expect(reopened.requests()[1]!.headers.authorization).toBe("DeepL-Auth-Key deepl-replacement:fx");
});

test("presets ui: document translation switch is DeepL-only and cancel keeps the saved value", async () => {
  const deepl = makeDeepLPresetRecord("p-deepl", "DeepL Free", "ref-docs");
  if (deepl.engine.kind === "deepl") deepl.engine.documentTranslationEnabled = true;
  const google = makeGoogleCloudPresetRecord("p-google", "Google Cloud", "ref-google");
  const ai = makePresetRecord("p-ai", "AI Preset", ["m-1"]);
  const deeplx: TranslationPreset = {
    id: "p-deeplx",
    name: "DeepLX Local",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "deeplx", endpointUrl: "http://localhost:1188/translate", credentialRef: null },
  };
  const stored = JSON.stringify({ version: 1, items: [deepl, ai, google, deeplx] });
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-1",
          providerId: "ch-openai",
          modelKey: "gpt-4.1-mini",
          enabled: true,
        }),
      ],
      extra: {
        [PRESETS_STORAGE_KEY]: stored,
        [deepLCredentialStorageKey("ref-docs")]: "deepl-test:fx",
        [googleCloudCredentialStorageKey("ref-google")]: "google-test-key",
      },
    }),
    network: {
      [DEEPL_USAGE_ROUTE]: { status: 200, body: { character_count: 1, character_limit: 10 } },
    },
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-deepl");
  await app.waitFor("id:preset-document-translation");
  expect(app.texts()).toContain(t("presets.deepl.documentTranslation"));
  expect(app.accessibility("id:preset-document-translation")?.checked).toBe("true");

  await app.press("id:preset-document-translation");
  expect(app.accessibility("id:preset-document-translation")?.checked).toBe("false");
  await app.press("id:preset-cancel");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(app.accessibility("id:preset-document-translation")?.checked).toBe("true");
  expect(app.storage()[PRESETS_STORAGE_KEY]).toBe(stored);

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-ai");
  await app.waitFor("id:preset-model-row-0");
  expect(app.shows("id:preset-document-translation")).toBe(false);

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-google");
  await app.waitFor("id:preset-google-cloud-api-key");
  expect(app.shows("id:preset-document-translation")).toBe(false);

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-deeplx");
  await app.waitFor("id:preset-deeplx-endpoint");
  expect(app.shows("id:preset-document-translation")).toBe(false);

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:add-preset-button");
  await choosePresetType(app, "deepl");
  await app.waitFor("id:preset-document-translation");
  expect(app.accessibility("id:preset-document-translation")?.checked).toBe("false");
  expect(app.requests().every((request) => !request.url.includes("/v2/document"))).toBe(true);
});

test("presets ui: DeepL usage", async () => {
  const preset = makeDeepLPresetRecord("p-deepl", "DeepL Free", "ref-usage");
  let reads = 0;
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
        [deepLCredentialStorageKey("ref-usage")]: "deepl-test:fx",
      },
    }),
    network: {
      [DEEPL_USAGE_ROUTE]: () => {
        reads += 1;
        return {
          status: 200,
          body:
            reads === 1
              ? { character_count: 180118, character_limit: 1250000 }
              : {
                  character_count: 5947223,
                  character_limit: 1000000000000,
                  api_key_character_count: 636,
                  end_time: "2026-02-15T12:00:00Z",
                },
        };
      },
    },
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-deepl");
  await app.waitFor("id:preset-deepl-usage-count");
  expect(app.requests()).toHaveLength(1);
  expect(app.requests()[0]!.method).toBe("GET");
  expect(app.requests()[0]!.url).toBe("https://api-free.deepl.com/v2/usage");
  expect(app.requests()[0]!.headers.authorization).toBe("DeepL-Auth-Key deepl-test:fx");
  expect(app.texts()).toContain("180,118");
  expect(app.texts()).toContain("/ 1,250,000 characters");
  expect(app.shows("id:preset-deepl-usage-bar")).toBe(true);
  expect(app.shows("id:preset-deepl-usage-reset")).toBe(false);
  expect(app.shows("id:preset-deepl-usage-key")).toBe(false);

  // Refresh reads again and renders a Pro account with no limit and a key count.
  await app.press("id:preset-deepl-usage-refresh");
  await app.waitUntil(() => app.texts().includes("5,947,223"));
  expect(app.requests()).toHaveLength(2);
  expect(app.texts()).toContain("characters");
  expect(app.texts()).toContain("Key: 636 characters");
  expect(app.shows("id:preset-deepl-usage-bar")).toBe(false);
  expect(app.shows("id:preset-deepl-usage-reset")).toBe(true);
});

test("presets ui: DeepL usage reports a rejected key and retries", async () => {
  const preset = makeDeepLPresetRecord("p-deepl", "DeepL Free", "ref-error");
  let reads = 0;
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
        [deepLCredentialStorageKey("ref-error")]: "deepl-test:fx",
      },
    }),
    network: {
      [DEEPL_USAGE_ROUTE]: () => {
        reads += 1;
        return reads === 1
          ? { status: 403 }
          : { status: 200, body: { character_count: 42, character_limit: 500000 } };
      },
    },
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-deepl");
  await app.waitFor("id:preset-deepl-usage-error");
  expect(app.texts()).toContain(t("deepl.error.auth"));
  expect(app.shows("id:preset-deepl-usage-bar")).toBe(false);
  expect(app.enabled("id:preset-deepl-usage-refresh")).toBe(true);

  await app.press("id:preset-deepl-usage-refresh");
  await app.waitUntil(() => app.texts().includes("/ 500,000 characters"));
  expect(app.requests()).toHaveLength(2);
  expect(app.shows("id:preset-deepl-usage-error")).toBe(false);
  expect(app.shows("id:preset-deepl-usage-bar")).toBe(true);
  expect(app.texts()).toContain("42");
});

test("presets ui: Google Cloud character usage counts the current month only", async () => {
  const preset = makeGoogleCloudPresetRecord("p-google", "Google Cloud", "ref-google-usage");
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
        [googleCloudUsageStorageKey("p-google")]: JSON.stringify({
          version: 1,
          month: usageMonthKey(),
          characters: 123456,
        }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-google");
  await app.waitFor("id:preset-google-cloud-usage-count");
  expect(app.accessibility("id:preset-google-cloud-usage-count")?.name).toBe("123,456");
  expect(app.accessibility("id:preset-google-cloud-usage-scope")?.name).toBe(
    t("presets.googleCloud.usage.scope"),
  );
  expect(app.enabled("id:preset-google-cloud-usage-refresh")).toBe(true);
  const reset = t("presets.googleCloud.usage.resets", {
    date: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
      nextUsageReset(),
    ),
  });
  expect(app.accessibility("id:preset-google-cloud-usage-reset")?.name).toBe(reset);

  // A record from an earlier month starts the count over at zero.
  const stale = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
        [googleCloudUsageStorageKey("p-google")]: JSON.stringify({
          version: 1,
          month: "2000-01",
          characters: 42,
        }),
      },
    }),
  });
  await goToPresets(stale);
  await stale.press("id:preset-item-p-google");
  await stale.waitFor("id:preset-google-cloud-usage-count");
  expect(stale.accessibility("id:preset-google-cloud-usage-count")?.name).toBe("0");
});

test("presets ui: picker and DeepL editor fit compact dark zh-CN with reduced motion", async () => {
  const app = await open(APP_ENTRY, {
    width: 720,
    height: 520,
    platform: "windows",
    colorScheme: "dark",
    reducedMotion: true,
    storage: { ...makeSeedStorage({}), "settings.language": "zh-CN" },
  });

  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  expect(app.shows("id:preset-type-ai >> text:AI 翻译")).toBe(true);
  expect(app.shows("id:preset-type-deepl >> text:DeepL API")).toBe(true);
  expect(app.shows("id:preset-type-google-cloud >> text:Google Cloud 翻译")).toBe(true);

  await app.press("id:preset-type-deepl");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  await app.waitFor("id:preset-deepl-api-key");
  expect(app.value("id:preset-name")).toBe("");
  expect(app.enabled("id:preset-save")).toBe(true);
  expect(app.texts()).toContain("API 密钥");
  expect(app.shows("id:preset-source-language")).toBe(false);
  expect(app.shows("id:preset-model-row-0")).toBe(false);
  expect(app.shows("id:preset-template-name")).toBe(false);
  expect(app.shows("id:preset-deepl-usage")).toBe(false);
});

test("presets ui: does not promote a fallback into an empty primary slot", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel()],
      models: [
        makeModel({ id: "m-1", modelKey: "gpt-4o", enabled: true }),
        makeModel({ id: "m-2", modelKey: "gpt-4.1", enabled: true }),
      ],
    }),
  });
  await goToPresets(app);
  await app.press("id:empty-add-preset-button");
  await choosePresetType(app, "ai");
  await app.type("id:preset-name", "Fallback only");
  await app.press("id:preset-add-model");
  await app.waitFor("id:preset-model-select-1");
  await app.press("id:preset-model-select-1");
  await app.press("role:option[OpenAI Main · gpt-4o]");
  await app.press("id:preset-save");
  expect(app.storage()[PRESETS_STORAGE_KEY]).toBeUndefined();
  expect(app.shows("id:preset-model-select-1")).toBe(true);
  expect(app.texts()).toContain("Select a primary model.");
});

test("presets ui: reorders model list, promotes primary, and restores order", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-a", providerId: "ch-openai", modelKey: "model-a", enabled: true }),
      makeModel({ id: "m-b", providerId: "ch-openai", modelKey: "model-b", enabled: true }),
      makeModel({ id: "m-c", providerId: "ch-openai", modelKey: "model-c", enabled: true }),
    ],
  });

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: seed,
  });

  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await choosePresetType(app, "ai");
  await app.waitFor("id:preset-name");
  await app.type("id:preset-name", "Ordered Chain");

  // New draft starts with row 0 expanded and cannot delete the only row.
  expect(app.enabled("id:preset-model-remove-0")).toBe(false);
  await app.press("id:preset-model-select-0");
  await app.waitFor("role:option[OpenAI Main · model-a]");
  await app.press("role:option[OpenAI Main · model-a]");
  // Picking a model keeps the row expanded and shows the Primary badge on row 0.
  expect(app.shows("id:preset-model-select-0")).toBe(true);
  expect(app.shows("id:preset-model-row-0 >> id:preset-model-primary-badge")).toBe(true);

  // Add second model (B) and confirm duplicate exclusion of A.
  await app.press("id:preset-add-model");
  await app.waitFor("id:preset-model-select-1");
  expect(app.enabled("id:preset-model-remove-0")).toBe(true);
  await app.press("id:preset-model-select-1");
  await app.waitFor("role:option[OpenAI Main · model-b]");
  expect(app.shows("role:option[OpenAI Main · model-a]")).toBe(false);
  await app.press("role:option[OpenAI Main · model-b]");

  // Add third model (C) and confirm duplicate exclusion of A and B.
  await app.press("id:preset-add-model");
  await app.waitFor("id:preset-model-select-2");
  await app.press("id:preset-model-select-2");
  await app.waitFor("role:option[OpenAI Main · model-c]");
  expect(app.shows("role:option[OpenAI Main · model-a]")).toBe(false);
  expect(app.shows("role:option[OpenAI Main · model-b]")).toBe(false);
  await app.press("role:option[OpenAI Main · model-c]");

  // All 3 models are assigned, so Add model disables.
  expect(app.enabled("id:preset-add-model")).toBe(false);

  // Drag C up from index 2 -> 1 so order is A, C, B.
  const row1Y = app.layout("id:preset-model-row-1")!.y;
  const header2Y = app.layout("id:preset-model-header-2")!.y;
  await app.drag("id:preset-model-header-2", { y: row1Y - header2Y });
  await app.waitUntil(() => app.shows("id:preset-model-row-1 >> text:OpenAI Main · model-c"));

  await app.press("id:preset-save");
  await app.waitUntil(() => Boolean(app.storage()[PRESETS_STORAGE_KEY]));

  const savedStorage = app.storage();
  const parsed = JSON.parse(savedStorage[PRESETS_STORAGE_KEY]!) as {
    version: number;
    items: TranslationPreset[];
  };
  expect(parsed.items[0]!.engine).toMatchObject({
    modelIds: ["m-a", "m-c", "m-b"],
  });

  // Reopen app: saved rows start collapsed with controls hidden, and order reloads faithfully.
  const reopened = await open(APP_ENTRY, {
    ...viewport,
    storage: savedStorage,
  });
  await goToPresets(reopened);
  await reopened.press("text:Ordered Chain");
  await reopened.waitFor("id:preset-model-row-0");
  expect(reopened.shows("id:preset-model-row-1")).toBe(true);
  expect(reopened.shows("id:preset-model-row-2")).toBe(true);
  expect(reopened.shows("id:preset-model-select-0")).toBe(false);
  expect(reopened.shows("id:preset-model-thinking-level-0")).toBe(false);

  // Dragging row 1 (C) to top promotes it to primary (index 0) with the Primary badge.
  const firstY = reopened.layout("id:preset-model-row-0")!.y;
  const secondY = reopened.layout("id:preset-model-header-1")!.y;
  await reopened.drag("id:preset-model-header-1", { y: firstY - secondY });
  await reopened.waitUntil(() =>
    reopened.shows("id:preset-model-row-0 >> text:OpenAI Main · model-c"),
  );
  expect(reopened.shows("id:preset-model-row-0 >> id:preset-model-primary-badge")).toBe(true);
  expect(reopened.shows("id:preset-model-row-1 >> id:preset-model-primary-badge")).toBe(false);

  // Removing row 0 (C) promotes A back to primary and re-enables Add model.
  await reopened.press("id:preset-model-remove-0");
  await reopened.waitUntil(() => !reopened.shows("id:preset-model-row-2"));
  expect(reopened.shows("id:preset-model-row-0 >> text:OpenAI Main · model-a")).toBe(true);
  expect(reopened.enabled("id:preset-add-model")).toBe(true);

  // Expand row 1 (B), replace with C, and save.
  await reopened.press("id:preset-model-toggle-1");
  await reopened.waitFor("id:preset-model-select-1");
  await reopened.press("id:preset-model-select-1");
  await reopened.waitFor("role:option[OpenAI Main · model-c]");
  await reopened.press("role:option[OpenAI Main · model-c]");
  await reopened.press("id:preset-save");

  await reopened.waitUntil(() => {
    const raw = reopened.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const data = JSON.parse(raw) as { items: TranslationPreset[] };
    return aiEngine(data.items[0]!).modelIds.join(",") === "m-a,m-c";
  });
});

function makePresetRecord(
  id: string,
  name: string,
  modelIds: string[],
  thinkingLevelsByModelId?: Record<string, ModelThinkingLevel>,
): TranslationPreset {
  return {
    id,
    name,
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds,
      ...(thinkingLevelsByModelId === undefined ? {} : { thinkingLevelsByModelId }),
      templates: [
        {
          id: `${id}-tpl-1`,
          name: "Default",
          systemTemplate: "Translate {{source_language}} to {{target_language}}.",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: `${id}-tpl-1`,
    },
  };
}

test("presets ui: saves the AI preset without a reasoning switch", async () => {
  const preset = makePresetRecord("preset-a", "Reasoning", ["m-1"]);
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-1",
          providerId: "ch-openai",
          modelKey: "gpt-4.1-mini",
          enabled: true,
        }),
      ],
      extra: { [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }) },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-preset-a");
  await waitForPresetEditor(app);
  expect(app.shows("id:preset-disable-reasoning")).toBe(false);
  expect(app.shows("id:preset-temperature")).toBe(false);
  expect(app.shows("id:preset-max-output-tokens")).toBe(false);
  await app.press("id:preset-enabled");
  await app.press("id:preset-save");

  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const data = JSON.parse(raw) as { items: TranslationPreset[] };
    const engine = aiEngine(data.items[0]!);
    return engine.modelIds[0] === "m-1" && !("disableReasoning" in engine);
  });
  const saved = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as {
    items: TranslationPreset[];
  };
  expect("disableReasoning" in aiEngine(saved.items[0]!)).toBe(false);
});

test("presets ui: retains unavailable bindings", async () => {
  const chEnabled = makeChannel({ id: "ch-ok", displayName: "OpenAI Ready", enabled: true });
  const chDisabled = makeChannel({ id: "ch-off", displayName: "OpenAI Off", enabled: false });
  const chDeepSeek = makeChannel({
    id: "ch-ds",
    presetId: "deepseek",
    displayName: "DeepSeek",
    defaultApi: "openai-completions",
    enabled: true,
  });

  const mOk = makeModel({ id: "m-ok", providerId: "ch-ok", modelKey: "gpt-4.1", enabled: true });
  const mChOff = makeModel({
    id: "m-ch-off",
    providerId: "ch-off",
    modelKey: "gpt-4o",
    enabled: true,
  });
  const mDisabled = makeModel({
    id: "m-disabled",
    providerId: "ch-ok",
    modelKey: "gpt-4-disabled",
    enabled: false,
  });
  const mMissing = makeModel({
    id: "m-missing",
    providerId: "ch-ok",
    modelKey: "gpt-4-missing",
    enabled: true,
    syncStatus: "missing",
  });
  const mUnsupported = makeModel({
    id: "m-unsupported",
    providerId: "ch-ds",
    modelKey: "deepseek-chat",
    apiOverride: "gemini-interactions",
    enabled: true,
  });

  const presets = [
    makePresetRecord("p-ch-off", "Disabled Channel Preset", ["m-ch-off", "m-raw-deleted"]),
    makePresetRecord("p-disabled", "Disabled Model Preset", ["m-disabled"]),
    makePresetRecord("p-missing", "Missing Model Preset", ["m-missing"]),
    makePresetRecord("p-unsupported", "Unsupported Proto Preset", ["m-unsupported"]),
  ];

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [chEnabled, chDisabled, chDeepSeek],
      models: [mOk, mChOff, mDisabled, mMissing, mUnsupported],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: presets }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-ch-off");
  await waitForPresetEditor(app);

  // 1. Disabled channel primary + deleted fallback without exposing raw missing ID.
  expect(app.shows("id:preset-manage-models")).toBe(true);
  expect(app.texts()).toContain("OpenAI Off · gpt-4o");
  expect(app.texts()).toContain("Owning channel is disabled.");
  expect(app.texts()).toContain("Deleted model");
  expect(app.texts()).toContain("Model no longer exists in Models.");
  expect(app.texts().join("\n")).not.toContain("m-raw-deleted");

  // 2. Disabled model, missing model, unsupported protocol each show exact reasons.
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-disabled");
  await app.waitUntil(() => presetTitle(app) === "Disabled Model Preset");
  expect(app.texts()).toContain("Model is disabled.");

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-missing");
  await app.waitUntil(() => presetTitle(app) === "Missing Model Preset");
  expect(app.texts()).toContain("Model was missing in the last channel sync.");

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-unsupported");
  await app.waitUntil(() => presetTitle(app) === "Unsupported Proto Preset");
  expect(app.texts()).toContain("Provider or API protocol is unsupported in this build.");

  // 3. Returning to p-ch-off: renaming keeps the unavailable bindings intact.
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-ch-off");
  await app.waitUntil(() => presetTitle(app) === "Disabled Channel Preset");
  await renamePreset(app, "Renamed Stale Preset");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = JSON.parse(raw) as { items: TranslationPreset[] };
    return saved.items[0]?.name === "Renamed Stale Preset";
  });
  const afterRename = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as {
    items: TranslationPreset[];
  };
  expect(aiEngine(afterRename.items[0]!).modelIds).toEqual(["m-ch-off", "m-raw-deleted"]);

  // 4. Expand primary to replace it and remove deleted fallback -> warnings clear cleanly.
  await app.press("id:preset-model-toggle-0");
  await app.waitFor("id:preset-model-select-0");
  await app.press("id:preset-model-select-0");
  await app.waitFor("role:option[OpenAI Ready · gpt-4.1]");
  await app.press("role:option[OpenAI Ready · gpt-4.1]");
  expect(app.shows("id:preset-model-unavailable-0")).toBe(false);

  await app.press("id:preset-model-remove-1");
  await app.waitUntil(() => !app.shows("id:preset-model-row-1"));
  expect(app.shows("id:preset-model-unavailable-1")).toBe(false);
  expect(app.shows("id:preset-manage-models")).toBe(false);

  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = JSON.parse(raw) as { items: TranslationPreset[] };
    return aiEngine(saved.items[0]!).modelIds.join(",") === "m-ok";
  });
});

test("presets ui: saves multiple prompts and the chosen default", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
    ],
  });

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: seed,
  });

  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await choosePresetType(app, "ai");
  await app.waitFor("id:preset-name");
  await app.type("id:preset-name", "Multi Prompt Preset");
  await app.press("id:preset-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1-mini]");
  await app.press("role:option[OpenAI Main · gpt-4.1-mini]");

  // Rename and edit the initial prompt template with multi-line Enter/Return input.
  await app.waitFor("id:preset-template-name");
  await app.clear("id:preset-template-name");
  await app.type("id:preset-template-name", "Standard");

  await app.clear("id:preset-template-system");
  await app.type(
    "id:preset-template-system",
    "Line 1\nTranslate {{source_language}} to {{target_language}}.",
  );
  await app.clear("id:preset-template-user");
  await app.type("id:preset-template-user", "Source:\n{{text}}");
  expect(app.value("id:preset-template-system")).toBe(
    "Line 1\nTranslate {{source_language}} to {{target_language}}.",
  );
  expect(app.value("id:preset-template-user")).toBe("Source:\n{{text}}");

  // Add a second template, edit it, and ensure unsaved edits survive template switches.
  await app.press("id:preset-add-template");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Template 2");
  await app.clear("id:preset-template-name");
  await app.type("id:preset-template-name", "Formal");
  await app.clear("id:preset-template-system");
  await app.type("id:preset-template-system", "Formal tone\nNo slang.");

  await app.press("id:preset-template-item-0");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Standard");
  expect(app.value("id:preset-template-system")).toBe(
    "Line 1\nTranslate {{source_language}} to {{target_language}}.",
  );

  await app.press("id:preset-template-item-1");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Formal");
  expect(app.value("id:preset-template-system")).toBe("Formal tone\nNo slang.");

  // Mark Formal as default; only one Default badge appears.
  await app.press("id:preset-template-set-default");
  expect(app.count("id:preset-template-default-badge")).toBe(1);
  expect(app.shows("id:preset-template-default-badge >> text:Default")).toBe(true);

  // Validation error in a non-active template selects it and focuses its invalid field.
  await app.press("id:preset-template-item-0");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Standard");
  await app.clear("id:preset-template-user");
  await app.type("id:preset-template-user", "Missing placeholder");
  await app.press("id:preset-template-item-1");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Formal");

  await app.press("id:preset-save");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Standard");
  expect(app.texts()).toContain("User prompt must contain {{text}} once.");

  // Fix Standard user prompt while verifying focus landed on preset-template-user.
  await app.keyboard.press("x");
  expect(app.value("id:preset-template-user")).toBe("Missing placeholderx");
  await app.clear("id:preset-template-user");
  await app.type("id:preset-template-user", "Source:\n{{text}}");

  await app.press("id:preset-save");
  await app.waitUntil(() => Boolean(app.storage()[PRESETS_STORAGE_KEY]));

  const persisted = app.storage();
  const parsed = JSON.parse(persisted[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] };
  expect(aiEngine(parsed.items[0]!).templates).toHaveLength(2);
  const formalTpl = aiEngine(parsed.items[0]!).templates.find((tpl) => tpl.name === "Formal");
  expect(formalTpl).toBeDefined();
  expect(aiEngine(parsed.items[0]!).defaultTemplateId).toBe(formalTpl!.id);

  // Reopen app and confirm templates, multi-line bodies, and single Default badge persist.
  const reopened = await open(APP_ENTRY, {
    ...viewport,
    storage: persisted,
  });
  await goToPresets(reopened);
  await reopened.press("text:Multi Prompt Preset");
  await reopened.waitFor("id:preset-template-name");
  expect(reopened.count("id:preset-template-default-badge")).toBe(1);
  await reopened.press("id:preset-template-item-0");
  await reopened.waitUntil(() => reopened.value("id:preset-template-name") === "Standard");
  expect(reopened.value("id:preset-template-system")).toBe(
    "Line 1\nTranslate {{source_language}} to {{target_language}}.",
  );
  expect(reopened.value("id:preset-template-user")).toBe("Source:\n{{text}}");
  await reopened.press("id:preset-template-item-1");
  await reopened.waitUntil(() => reopened.value("id:preset-template-name") === "Formal");
  expect(reopened.value("id:preset-template-system")).toBe("Formal tone\nNo slang.");
});

test("presets ui: removes only a nondefault prompt", async () => {
  const seedPreset: TranslationPreset = {
    id: "p-templates",
    name: "Template Removal",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds: ["m-1"],
      templates: [
        {
          id: "tpl-1",
          name: "Primary",
          systemTemplate: "Primary system",
          userTemplate: "{{text}}",
        },
        {
          id: "tpl-2",
          name: "Concise",
          systemTemplate: "Concise system",
          userTemplate: "{{text}}",
        },
      ],
      defaultTemplateId: "tpl-1",
    },
  };

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
      ],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [seedPreset] }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-templates");
  await app.waitFor("id:preset-template-name");
  expect(app.value("id:preset-template-name")).toBe("Primary");
  expect(app.enabled("id:preset-template-remove")).toBe(false);

  // Switch to Concise and make it the default.
  await app.press("id:preset-template-item-1");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Concise");
  await app.press("id:preset-template-set-default");
  expect(app.count("id:preset-template-default-badge")).toBe(1);

  // Former default Primary is now removable, and removing it stays draft-only until Save.
  await app.press("id:preset-template-item-0");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Primary");
  expect(app.enabled("id:preset-template-remove")).toBe(true);
  await app.press("id:preset-template-remove");
  await app.waitUntil(() => app.value("id:preset-template-name") === "Concise");
  expect(app.shows("id:preset-template-item-1")).toBe(false);

  // Storage still retains both templates before Save.
  const beforeSave = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as {
    items: TranslationPreset[];
  };
  expect(aiEngine(beforeSave.items[0]!).templates).toHaveLength(2);
  expect(aiEngine(beforeSave.items[0]!).defaultTemplateId).toBe("tpl-1");

  // Single remaining default template cannot be removed.
  expect(app.enabled("id:preset-template-remove")).toBe(false);

  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = JSON.parse(raw) as { items: TranslationPreset[] };
    return aiEngine(saved.items[0]!).templates.length === 1;
  });

  const savedData = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as {
    items: TranslationPreset[];
  };
  expect(aiEngine(savedData.items[0]!).templates[0]!.id).toBe("tpl-2");
  expect(aiEngine(savedData.items[0]!).defaultTemplateId).toBe("tpl-2");
});

test("presets ui: guards dirty navigation", async () => {
  const chOk = makeChannel({ id: "ch-ok", displayName: "OpenAI Ready", enabled: true });
  const chOff = makeChannel({ id: "ch-off", displayName: "OpenAI Off", enabled: false });
  const mOk = makeModel({ id: "m-1", providerId: "ch-ok", modelKey: "gpt-4.1", enabled: true });
  const mOff = makeModel({ id: "m-off", providerId: "ch-off", modelKey: "gpt-4o", enabled: true });

  const p1 = makePresetRecord("p-1", "Preset One", ["m-off"]);
  const p2 = makePresetRecord("p-2", "Preset Two", ["m-1"]);

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [chOk, chOff],
      models: [mOk, mOff],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [p1, p2] }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-1");
  await waitForPresetEditor(app);

  // Clean saved editor switches/navigates with no confirmation prompt.
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-2");
  await app.waitUntil(() => presetTitle(app) === "Preset Two");
  expect(app.shows("id:preset-discard-dialog")).toBe(false);

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-1");
  await app.waitUntil(() => presetTitle(app) === "Preset One");

  await app.press("id:nav-settings");
  await app.waitFor("text:Appearance");
  expect(app.shows("id:preset-discard-dialog")).toBe(false);

  await goToPresets(app);
  await app.press("id:preset-item-p-1");
  await waitForPresetEditor(app);
  await app.press("id:preset-manage-models");
  await app.waitFor("id:models-section");
  expect(app.shows("id:preset-discard-dialog")).toBe(false);

  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-1");
  await waitForPresetEditor(app);

  // 1. Cancel guard: Escape keeps the edits; Discard reverts them.
  await app.press("id:preset-enabled");
  expect(app.enabled("id:preset-save")).toBe(true);
  await app.press("id:preset-cancel");
  await app.waitFor("id:preset-discard-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(presetTitle(app)).toBe("Preset One");
  expect(app.accessibility("id:preset-enabled")?.checked).toBe("false");

  await app.press("id:preset-cancel");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(app.accessibility("id:preset-enabled")?.checked).toBe("true");
  expect(app.shows("id:preset-save")).toBe(false);

  // 2. Breadcrumb return guard: Keep Editing keeps the edits; Discard returns to list.
  await app.press("id:preset-enabled");
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-keep-editing");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(presetTitle(app)).toBe("Preset One");
  expect(app.accessibility("id:preset-enabled")?.checked).toBe("false");

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-2");
  await app.waitUntil(() => presetTitle(app) === "Preset Two");

  // 3. Clean draft Cancel: returns to the list without a discard prompt.
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  await app.press("id:add-preset-button");
  await choosePresetType(app, "ai");
  await app.waitFor("id:preset-name");
  expect(app.value("id:preset-name")).toBe("");
  await app.press("id:preset-cancel");
  await app.waitFor("id:presets-list");
  expect(app.shows("id:preset-discard-dialog")).toBe(false);

  // 4. Sidebar & integration rail nav guard.
  await app.press("id:preset-item-p-1");
  await app.waitUntil(() => presetTitle(app) === "Preset One");
  await app.press("id:preset-enabled");
  await app.press("id:nav-settings");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-keep-editing");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(app.shows("id:presets-section")).toBe(true);
  await app.press("id:integrations-nav-models");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitFor("id:models-section");

  // 5. Manage Models guard.
  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-list");
  await app.press("id:preset-item-p-1");
  await waitForPresetEditor(app);
  expect(presetTitle(app)).toBe("Preset One");
  await app.press("id:preset-enabled");
  await app.press("id:preset-manage-models");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitFor("id:models-section");
});

test("presets ui: confirms delete and returns to presets list", async () => {
  const chOk = makeChannel({ id: "ch-ok", displayName: "OpenAI Main", enabled: true });
  const mOk = makeModel({ id: "m-1", providerId: "ch-ok", modelKey: "gpt-4.1", enabled: true });
  const p1 = makePresetRecord("p-1", "Alpha", ["m-1"]);
  const p2 = makePresetRecord("p-2", "Beta", ["m-1"]);
  const p3 = makePresetRecord("p-3", "Gamma", ["m-1"]);

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [chOk],
      models: [mOk],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [p1, p2, p3] }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-1");
  await waitForPresetEditor(app);
  expect(presetTitle(app)).toBe("Alpha");

  // A dirty preset swaps Delete for Cancel/Save, as a channel does.
  await app.press("id:preset-enabled");
  expect(app.shows("id:preset-delete")).toBe(false);
  expect(app.enabled("id:preset-save")).toBe(true);
  await app.press("id:preset-cancel");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(app.shows("id:preset-delete")).toBe(true);

  // Cancelling Delete keeps the saved preset.
  await app.press("id:preset-delete");
  await app.waitFor("id:preset-delete-dialog");
  await app.press("id:preset-delete-cancel");
  await app.waitUntil(() => !app.shows("id:preset-delete-dialog"));
  expect(presetTitle(app)).toBe("Alpha");

  // Confirming deletion of first row returns to list without p-1.
  await app.press("id:preset-delete");
  await app.waitFor("id:preset-delete-dialog");
  await app.press("id:preset-delete-confirm");
  await app.waitUntil(() => !app.shows("id:preset-delete-dialog"));
  await app.waitFor("id:presets-list");
  expect(app.shows("id:preset-item-p-1")).toBe(false);
  expect(app.shows("id:preset-item-p-2")).toBe(true);

  // Confirming deletion of the last row (Gamma) returns to list without p-3.
  await app.press("id:preset-item-p-3");
  await app.waitUntil(() => presetTitle(app) === "Gamma");
  await app.press("id:preset-delete");
  await app.waitFor("id:preset-delete-dialog");
  await app.press("id:preset-delete-confirm");
  await app.waitUntil(() => !app.shows("id:preset-delete-dialog"));
  await app.waitFor("id:presets-list");
  expect(app.shows("id:preset-item-p-3")).toBe(false);
  expect(app.shows("id:preset-item-p-2")).toBe(true);

  // Reopen app to verify remaining preset persists, then delete last preset to empty state.
  const persisted = app.storage();
  const parsed = JSON.parse(persisted[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] };
  expect(parsed.items.map((item) => item.id)).toEqual(["p-2"]);

  const reopened = await open(APP_ENTRY, {
    ...viewport,
    storage: persisted,
  });
  await goToPresets(reopened);
  await reopened.press("id:preset-item-p-2");
  await waitForPresetEditor(reopened);
  expect(presetTitle(reopened)).toBe("Beta");

  await reopened.press("id:preset-delete");
  await reopened.waitFor("id:preset-delete-dialog");
  await reopened.press("id:preset-delete-confirm");
  await reopened.waitUntil(() => !reopened.shows("id:preset-delete-dialog"));
  await reopened.waitUntil(() => reopened.shows("id:empty-add-preset-button"));
  expect(reopened.texts()).toContain("No presets yet");

  await reopened.press("id:empty-add-preset-button");
  await choosePresetType(reopened, "ai");
  await reopened.waitFor("id:preset-name");
  await reopened.keyboard.press("x");
  expect(reopened.value("id:preset-name")).toBe("x");
});

test("presets ui: toggles enabled inline on list and restores row focus via breadcrumb", async () => {
  const chOk = makeChannel({ id: "ch-ok", displayName: "OpenAI Main", enabled: true });
  const mOk = makeModel({ id: "m-1", providerId: "ch-ok", modelKey: "gpt-4.1", enabled: true });
  const p1 = makePresetRecord("p-1", "Primary Preset", ["m-1"]);
  const p2 = makePresetRecord("p-2", "Secondary Preset", ["m-1"]);

  const app = await open(APP_ENTRY, {
    ...viewport,
    platform: "linux",
    storage: makeSeedStorage({
      channels: [chOk],
      models: [mOk],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [p1, p2] }),
      },
    }),
  });

  await goToPresets(app);
  await app.waitFor("id:presets-list");

  await app.press("id:preset-toggle-p-2");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = JSON.parse(raw) as { items: TranslationPreset[] };
    return saved.items.find((item) => item.id === "p-2")?.enabled === false;
  });
  expect(app.shows("id:presets-list")).toBe(true);
  expect(app.shows("id:preset-editor")).toBe(false);

  await app.press("id:preset-item-p-2");
  await app.waitFor("id:presets-breadcrumb");
  await waitForPresetEditor(app);
  expect(presetTitle(app)).toBe("Secondary Preset");

  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  expect(app.shows("id:preset-editor")).toBe(false);

  // Returning via breadcrumb restores focus to the opened preset row.
  await app.keyboard.press("enter");
  await waitForPresetEditor(app);
  expect(presetTitle(app)).toBe("Secondary Preset");
});

test("presets ui: Google Cloud", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({}),
  });
  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  expect(app.shows("id:preset-type-google-cloud")).toBe(true);
  await app.press("id:preset-type-google-cloud");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  await app.waitFor("id:preset-google-cloud-api-key");

  // A Google Cloud preset needs no model, language, or prompt input.
  expect(app.shows("id:preset-model-row-0")).toBe(false);
  expect(app.shows("id:preset-temperature")).toBe(false);
  expect(app.shows("id:preset-template-name")).toBe(false);
  expect(app.shows("id:preset-source-language")).toBe(false);
  // Usage needs a saved preset, so a new draft shows no usage section.
  expect(app.shows("id:preset-google-cloud-usage")).toBe(false);
  expect(app.value("id:preset-google-cloud-api-key")).toBe("");
  expect(app.requests()).toHaveLength(0);

  await app.type("id:preset-name", "Google Cloud");

  // Saving without a key focuses the key field and writes no preset.
  await app.press("id:preset-save");
  await app.waitUntil(() => app.texts().includes(t("presets.error.googleCloudKeyRequired")));
  expect(app.storage()[PRESETS_STORAGE_KEY]).toBeUndefined();
  await app.keyboard.press("g");
  expect(app.value("id:preset-google-cloud-api-key")).toBe("g");
  await app.clear("id:preset-google-cloud-api-key");
  await app.type("id:preset-google-cloud-api-key", "google-test-key");

  await app.press("id:preset-save");
  await app.waitUntil(() => Boolean(app.storage()[PRESETS_STORAGE_KEY]));
  expect(app.requests()).toHaveLength(0);
  await app.waitFor("id:preset-google-cloud-usage-count");
  expect(app.accessibility("id:preset-google-cloud-usage-count")?.name).toBe("0");
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  expect(app.texts()).toContain("Google Cloud Translation");
  const raw = app.storage()[PRESETS_STORAGE_KEY]!;
  expect(raw).not.toContain("google-test-key");
  const items = JSON.parse(raw).items as TranslationPreset[];
  expect(items[0]!.engine.kind).toBe("google-cloud");
  const ref = items[0]!.engine.kind === "google-cloud" ? items[0]!.engine.credentialRef : null;
  expect(ref).not.toBeNull();
  if (ref === null) return;
  expect(ref.length).toBeGreaterThan(0);
  expect(app.storage()[googleCloudCredentialStorageKey(ref)]).toBe("google-test-key");

  // Reopening shows the stored-key state, not the key, and stays clean.
  const reopened = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: app.storage(),
  });
  await goToPresets(reopened);
  await reopened.waitFor("id:presets-list");
  expect(reopened.texts()).toContain("Google Cloud Translation");
  await reopened.press("text:Google Cloud");
  await reopened.waitFor("id:preset-google-cloud-api-key");
  expect(reopened.value("id:preset-google-cloud-api-key")).toBe("");
  expect(reopened.shows("id:preset-save")).toBe(false);
  expect(reopened.requests()).toHaveLength(0);
});

test("presets ui: Google Web", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({}),
  });
  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  expect(app.shows("id:preset-type-google-cloud")).toBe(true);
  expect(app.shows("id:preset-type-google-web")).toBe(true);
  await app.press("id:preset-type-google-web");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  await app.waitFor("id:preset-name");

  // Google Web has no key, model, template, language, or usage control.
  expect(app.shows("id:preset-google-cloud-api-key")).toBe(false);
  expect(app.shows("id:preset-deepl-api-key")).toBe(false);
  expect(app.shows("id:preset-model-row-0")).toBe(false);
  expect(app.shows("id:preset-temperature")).toBe(false);
  expect(app.shows("id:preset-template-name")).toBe(false);
  expect(app.shows("id:preset-source-language")).toBe(false);
  expect(app.shows("id:preset-google-cloud-usage")).toBe(false);
  expect(app.texts()).toContain(t("presets.googleWeb.disclosure"));
  expect(app.requests()).toHaveLength(0);

  await app.type("id:preset-name", "Google Web");
  await app.press("id:preset-save");
  await app.waitUntil(() => Boolean(app.storage()[PRESETS_STORAGE_KEY]));
  expect(app.requests()).toHaveLength(0);

  const items = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!).items as TranslationPreset[];
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ name: "Google Web", enabled: true });
  expect(items[0]!.engine).toEqual({ kind: "google-web" });
  expect(app.texts()).toContain("Google Web");
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  expect(app.shows(`id:preset-item-${items[0]!.id} >> id:preset-item-mark-google-web`)).toBe(true);

  // Reopening loads the name, the enabled switch, and the same engine without a request.
  const reopened = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: app.storage(),
  });
  await goToPresets(reopened);
  await reopened.press(`id:preset-item-${items[0]!.id}`);
  await reopened.waitFor("id:preset-google-web-disclosure");
  expect(presetTitle(reopened)).toBe("Google Web");
  expect(reopened.accessibility("id:preset-enabled")?.checked).toBe("true");
  expect(reopened.shows("id:preset-save")).toBe(false);
  expect(reopened.texts()).toContain(t("presets.googleWeb.disclosure"));
  expect(reopened.requests()).toHaveLength(0);
});

test("presets ui: Google Web localizes the engine label and disclosure", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "zh-CN",
    storage: makeSeedStorage({ extra: { "settings.language": "zh-CN" } }),
  });
  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  expect(app.shows("id:preset-type-google-web >> text:Google 网页翻译")).toBe(true);
  await app.press("id:preset-type-google-web");
  await app.waitUntil(() => !app.shows("id:add-preset-dialog"));
  await app.waitFor("id:preset-google-web-disclosure");
  expect(app.texts()).toContain("使用谷歌网页版未公开的翻译接口，不保证稳定性");
  expect(app.requests()).toHaveLength(0);
});

test("presets ui: rail summaries lead with the channel mark", async () => {
  const deepseek = makeChannel({
    id: "ch-deepseek",
    presetId: "deepseek",
    displayName: "DeepSeek",
    enabled: true,
  });
  const deepseekModel = makeModel({
    id: "m-deepseek",
    providerId: "ch-deepseek",
    modelKey: "deepseek-chat",
    enabled: true,
  });
  const googlePreset: TranslationPreset = {
    id: "p-google",
    name: "Google Cloud",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: { kind: "google-cloud", credentialRef: "ref-google" },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [deepseek],
      models: [deepseekModel],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({
          version: 1,
          items: [
            makePresetRecord("p-ai", "AI DeepSeek", ["m-deepseek"]),
            makeDeepLPresetRecord("p-deepl", "DeepL Free", "ref-deepl"),
            googlePreset,
            makePresetRecord("p-missing", "Removed Model", ["m-gone"]),
          ],
        }),
      },
    }),
  });

  await goToPresets(app);
  await app.waitFor("id:presets-list");

  // An AI preset leads with its primary model channel; DeepL and Google Cloud with their service.
  expect(app.shows("id:preset-item-p-ai >> id:preset-item-mark")).toBe(true);
  expect(app.shows("id:preset-item-p-deepl >> id:preset-item-mark")).toBe(true);
  expect(app.shows("id:preset-item-p-google >> id:preset-item-mark")).toBe(true);
  // A binding this build cannot resolve keeps the summary text and shows no mark.
  expect(app.shows("id:preset-item-p-missing >> id:preset-item-mark")).toBe(false);

  // Saving a new AI preset with a DeepSeek model renders the DeepSeek mark on the list.
  await app.press("id:add-preset-button");
  await choosePresetType(app, "ai");
  await app.type("id:preset-name", "DeepSeek AI");
  await app.press("id:preset-model-select-0");
  await app.waitFor("role:option[DeepSeek · deepseek-chat]");
  await app.press("role:option[DeepSeek · deepseek-chat]");
  await app.press("id:preset-save");
  await app.waitUntil(() => app.shows("id:rename-preset-button"));
  await app.press("id:presets-breadcrumb-root");
  await app.waitFor("id:presets-list");
  const savedItems = (
    JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as {
      items: TranslationPreset[];
    }
  ).items;
  const created = savedItems.find((item) => item.name === "DeepSeek AI")!;
  expect(app.shows(`id:preset-item-${created.id} >> id:preset-item-mark`)).toBe(true);
});

test("presets ui: DeepLX editor saves an endpoint without a token or network request", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({}),
  });
  await goToPresets(app);
  await app.waitFor("id:empty-add-preset-button");
  await app.press("id:empty-add-preset-button");
  await app.waitFor("id:add-preset-dialog");
  expect(app.shows("id:preset-type-deeplx")).toBe(true);
  await choosePresetType(app, "deeplx");
  await app.waitFor("id:preset-deeplx-endpoint");

  // A DeepLX preset needs no model, prompt, usage, or server contact.
  expect(app.shows("id:preset-model-row-0")).toBe(false);
  expect(app.shows("id:preset-temperature")).toBe(false);
  expect(app.shows("id:preset-template-name")).toBe(false);
  expect(app.shows("id:preset-manage-models")).toBe(false);
  expect(app.shows("id:preset-deepl-usage")).toBe(false);
  expect(app.shows("id:preset-google-cloud-usage")).toBe(false);
  expect(app.value("id:preset-deeplx-endpoint")).toBe("");
  expect(app.value("id:preset-deeplx-token")).toBe("");
  expect(app.shows("id:preset-deeplx-remove-token")).toBe(false);
  expect(app.texts()).toContain(t("presets.deeplx.endpointLabel"));
  expect(app.texts()).toContain(t("presets.deeplx.tokenLabel"));
  expect(app.shows("id:preset-deeplx-disclosure")).toBe(false);

  await app.type("id:preset-name", "DeepLX Local");

  // A non-loopback HTTP URL fails, saves nothing, and focuses the endpoint field.
  await app.type("id:preset-deeplx-endpoint", "http://example.com/translate");
  await app.press("id:preset-save");
  await app.waitUntil(() => app.texts().includes(t("presets.error.deeplxEndpointInvalid")));
  expect(app.storage()[PRESETS_STORAGE_KEY]).toBeUndefined();
  await app.keyboard.press("x");
  expect(app.value("id:preset-deeplx-endpoint")).toBe("http://example.com/translatex");

  // A fresh window types the canonical URL once, saves it, and reopens the record.
  const saved = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({}),
  });
  await goToPresets(saved);
  await saved.waitFor("id:empty-add-preset-button");
  await saved.press("id:empty-add-preset-button");
  await choosePresetType(saved, "deeplx");
  await saved.waitFor("id:preset-deeplx-endpoint");
  await saved.type("id:preset-name", "DeepLX Local");
  await saved.type("id:preset-deeplx-endpoint", "http://localhost:1188/translate");
  await saved.press("id:preset-save");
  await saved.waitUntil(() => Boolean(saved.storage()[PRESETS_STORAGE_KEY]));
  expect(saved.requests()).toHaveLength(0);

  const items = JSON.parse(saved.storage()[PRESETS_STORAGE_KEY]!).items as TranslationPreset[];
  expect(items[0]!.engine).toEqual({
    kind: "deeplx",
    endpointUrl: "http://localhost:1188/translate",
    credentialRef: null,
  });
  expect(Object.keys(saved.storage()).some((key) => key.startsWith(DEEPLX_TOKEN_KEY_PREFIX))).toBe(
    false,
  );
  await saved.press("id:presets-breadcrumb-root");
  await saved.waitFor("id:presets-list");
  expect(saved.texts()).toContain(t("presets.engine.deeplx"));

  const reopened = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: saved.storage(),
  });
  await goToPresets(reopened);
  await reopened.press("text:DeepLX Local");
  await reopened.waitFor("id:preset-deeplx-endpoint");
  expect(reopened.value("id:preset-deeplx-endpoint")).toBe("http://localhost:1188/translate");
  expect(reopened.value("id:preset-deeplx-token")).toBe("");
  expect(reopened.shows("id:preset-deeplx-remove-token")).toBe(false);
  expect(reopened.requests()).toHaveLength(0);
});

test("presets ui: DeepLX endpoint change warns and Cancel discards a token removal", async () => {
  const preset: TranslationPreset = {
    id: "p-deeplx",
    name: "DeepLX Local",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "deeplx",
      endpointUrl: "http://localhost:1188/translate",
      credentialRef: "dlx-ref",
    },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
        [deeplxTokenStorageKey("dlx-ref")]: "stored-token",
      },
    }),
  });
  await goToPresets(app);
  await app.press("id:preset-item-p-deeplx");
  await app.waitFor("id:preset-deeplx-endpoint");

  // A stored token shows only its placeholder state and never the value.
  expect(app.value("id:preset-deeplx-token")).toBe("");
  expect(app.texts()).not.toContain("stored-token");
  expect(app.shows("id:preset-deeplx-remove-token")).toBe(true);

  await app.clear("id:preset-deeplx-endpoint");
  await app.type("id:preset-deeplx-endpoint", "http://127.0.0.1:1188/translate");
  await app.waitFor("id:preset-deeplx-token-warning");
  expect(app.texts()).toContain(t("presets.deeplx.tokenWillBeRemoved"));

  // Cancel restores the saved endpoint and drops the pending change.
  await app.press("id:preset-cancel");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitUntil(() => !app.shows("id:preset-discard-dialog"));
  expect(app.value("id:preset-deeplx-endpoint")).toBe("http://localhost:1188/translate");
  expect(app.shows("id:preset-deeplx-token-warning")).toBe(false);

  // Removing the token changes the draft; Cancel commits nothing.
  await app.press("id:preset-deeplx-remove-token");
  await app.waitUntil(() => !app.shows("id:preset-deeplx-remove-token"));
  await app.press("id:preset-cancel");
  await app.waitFor("id:preset-discard-dialog");
  await app.press("id:preset-discard-confirm");
  await app.waitUntil(() => app.shows("id:preset-deeplx-remove-token"));
  expect(app.storage()[deeplxTokenStorageKey("dlx-ref")]).toBe("stored-token");
  expect(app.requests()).toHaveLength(0);
});

test("presets ui: DeepLX token removal, replacement, and endpoint change persist", async () => {
  const preset: TranslationPreset = {
    id: "p-deeplx",
    name: "DeepLX Local",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "deeplx",
      endpointUrl: "http://localhost:1188/translate",
      credentialRef: "dlx-ref",
    },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "en-US",
    storage: makeSeedStorage({
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
        [deeplxTokenStorageKey("dlx-ref")]: "stored-token",
      },
    }),
  });
  await goToPresets(app);
  await app.press("id:preset-item-p-deeplx");
  await app.waitFor("id:preset-deeplx-endpoint");

  // Remove saved token commits the record first, then drops the stored token.
  await app.press("id:preset-deeplx-remove-token");
  await app.press("id:preset-save");
  await app.waitUntil(() => app.storage()[deeplxTokenStorageKey("dlx-ref")] === undefined);
  let saved = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!).items as TranslationPreset[];
  expect(saved[0]!.engine).toEqual({
    kind: "deeplx",
    endpointUrl: "http://localhost:1188/translate",
    credentialRef: null,
  });
  expect(app.shows("id:preset-deeplx-remove-token")).toBe(false);

  // A new token gets its own storage entry; the preset record keeps only the reference.
  await app.type("id:preset-deeplx-token", "replacement-token");
  await app.press("id:preset-save");
  await app.waitUntil(() =>
    Object.keys(app.storage()).some((key) => key.startsWith(DEEPLX_TOKEN_KEY_PREFIX)),
  );
  saved = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!).items as TranslationPreset[];
  const firstEngine = saved[0]!.engine as { credentialRef: string | null };
  expect(firstEngine.credentialRef).not.toBeNull();
  expect(app.storage()[deeplxTokenStorageKey(firstEngine.credentialRef!)]).toBe(
    "replacement-token",
  );
  expect(app.storage()[PRESETS_STORAGE_KEY]).not.toContain("replacement-token");

  // Typing another token replaces the entry after the commit.
  await app.type("id:preset-deeplx-token", "second-token");
  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const keys = Object.keys(app.storage()).filter((key) =>
      key.startsWith(DEEPLX_TOKEN_KEY_PREFIX),
    );
    return keys.length === 1 && app.storage()[keys[0]!] === "second-token";
  });

  // A changed endpoint clears the stored token after the record commits.
  await app.clear("id:preset-deeplx-endpoint");
  await app.type("id:preset-deeplx-endpoint", "http://127.0.0.1:1188/translate");
  await app.waitFor("id:preset-deeplx-token-warning");
  await app.press("id:preset-save");
  await app.waitUntil(() =>
    Object.keys(app.storage()).every((key) => !key.startsWith(DEEPLX_TOKEN_KEY_PREFIX)),
  );
  saved = JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!).items as TranslationPreset[];
  expect(saved[0]!.engine).toEqual({
    kind: "deeplx",
    endpointUrl: "http://127.0.0.1:1188/translate",
    credentialRef: null,
  });
  expect(app.requests()).toHaveLength(0);
});

test("presets ui: each model picks its own thinking level", async () => {
  const channels = [
    makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true }),
    makeChannel({
      id: "ch-alt",
      presetId: "openai",
      displayName: "OpenAI Alt",
      defaultApi: "openai-responses",
      enabled: true,
    }),
  ];
  const models = [
    makeModel({
      id: "m-a",
      providerId: "ch-openai",
      modelKey: "gpt-4.1",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["off", "low", "high"],
    }),
    makeModel({
      id: "m-b",
      providerId: "ch-openai",
      modelKey: "gpt-4o",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["minimal", "medium"],
    }),
    makeModel({
      id: "m-c",
      providerId: "ch-openai",
      modelKey: "gpt-4o-mini",
      enabled: true,
      reasoning: false,
      thinkingLevels: [],
    }),
    makeModel({
      id: "m-alt",
      providerId: "ch-alt",
      modelKey: "gpt-4.1",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["low", "max"],
      thinkingLevelMap: { low: "low", max: "max" },
    }),
  ];
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels,
      models,
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({
          version: 1,
          items: [makePresetRecord("p-levels", "Per-model Levels", ["m-a", "m-b", "m-c"])],
        }),
      },
    }),
  });
  const primary = "id:preset-model-thinking-level-0";
  const firstFallback = "id:preset-model-thinking-level-1";
  const secondFallback = "id:preset-model-thinking-level-2";
  const levelOf = (target: App, testID: string) => target.accessibility(testID)?.value ?? "";
  const readEngine = (target: App): AiPresetEngine =>
    aiEngine(
      (JSON.parse(target.storage()[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] })
        .items[0]!,
    );

  await goToPresets(app);
  await app.press("id:preset-item-p-levels");
  await waitForPresetEditor(app);
  expect(presetTitle(app)).toBe("Per-model Levels");

  // Saved rows start collapsed with model and thinking controls hidden until expanded.
  expect(app.shows(primary)).toBe(false);
  expect(app.shows(firstFallback)).toBe(false);
  expect(app.shows(secondFallback)).toBe(false);
  expect(app.shows("id:preset-model-thinking-badge-0")).toBe(false);

  // Expanding each bound model reveals its own control; a model without levels offers Default only.
  await app.press("id:preset-model-toggle-0");
  await app.press("id:preset-model-toggle-1");
  await app.press("id:preset-model-toggle-2");
  await app.waitFor(primary);
  await app.waitFor(firstFallback);
  await app.waitFor(secondFallback);
  expect(levelOf(app, primary)).toBe(t("common.thinkingLevels.default"));
  expect(levelOf(app, firstFallback)).toBe(t("common.thinkingLevels.default"));
  expect(levelOf(app, secondFallback)).toBe(t("common.thinkingLevels.default"));
  expect(app.enabled(primary)).toBe(true);
  expect(app.enabled(firstFallback)).toBe(true);
  expect(app.enabled(secondFallback)).toBe(false);

  // The primary lists only m-a's levels, not every model's union or intersection.
  await app.press(primary);
  await app.waitFor("role:option[high]");
  expect(app.shows(`role:option[${t("common.thinkingLevels.default")}]`)).toBe(true);
  expect(app.shows("role:option[off]")).toBe(true);
  expect(app.shows("role:option[low]")).toBe(true);
  expect(app.shows("role:option[minimal]")).toBe(false);
  expect(app.shows("role:option[medium]")).toBe(false);
  expect(app.shows("role:option[max]")).toBe(false);
  await app.press("role:option[high]");
  expect(levelOf(app, primary)).toBe("high");
  expect(app.shows("id:preset-model-thinking-badge-0 >> text:high")).toBe(true);

  // Each fallback lists its own model's levels.
  await app.press(firstFallback);
  await app.waitFor("role:option[medium]");
  expect(app.shows("role:option[minimal]")).toBe(true);
  expect(app.shows("role:option[low]")).toBe(false);
  expect(app.shows("role:option[high]")).toBe(false);
  await app.press("role:option[medium]");
  expect(levelOf(app, firstFallback)).toBe("medium");
  expect(app.shows("id:preset-model-thinking-badge-1 >> text:medium")).toBe(true);

  await app.press("id:preset-save");
  await app.waitUntil(() => readEngine(app).thinkingLevelsByModelId?.["m-b"] === "medium");
  expect(readEngine(app).modelIds).toEqual(["m-a", "m-b", "m-c"]);
  expect(readEngine(app).thinkingLevelsByModelId).toEqual({ "m-a": "high", "m-b": "medium" });

  // Reload starts collapsed and displays non-default thinking badges in the collapsed header.
  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await goToPresets(reopened);
  await reopened.press("id:preset-item-p-levels");
  await waitForPresetEditor(reopened);
  expect(reopened.shows("id:preset-model-thinking-badge-0 >> text:high")).toBe(true);
  expect(reopened.shows("id:preset-model-thinking-badge-1 >> text:medium")).toBe(true);
  expect(reopened.shows("id:preset-model-thinking-badge-2")).toBe(false);

  // Reordering keeps each selection and badge with its local model ID.
  const row2Y = reopened.layout("id:preset-model-row-2")!.y;
  const header1Y = reopened.layout("id:preset-model-header-1")!.y;
  await reopened.drag("id:preset-model-header-1", { y: row2Y - header1Y });
  await reopened.waitUntil(() => reopened.shows("id:preset-model-thinking-badge-2 >> text:medium"));
  expect(reopened.shows("id:preset-model-thinking-badge-1")).toBe(false);
  await reopened.press("id:preset-save");
  await reopened.waitUntil(() => readEngine(reopened).modelIds.join(",") === "m-a,m-c,m-b");
  expect(readEngine(reopened).thinkingLevelsByModelId).toEqual({
    "m-a": "high",
    "m-b": "medium",
  });

  // Expand row 0 and pick a same-key model from another channel: starts Default and lists its own levels.
  await reopened.press("id:preset-model-toggle-0");
  await reopened.waitFor("id:preset-model-select-0");
  await reopened.press("id:preset-model-select-0");
  await reopened.waitFor("role:option[OpenAI Alt · gpt-4.1]");
  await reopened.press("role:option[OpenAI Alt · gpt-4.1]");
  await reopened.waitUntil(() => levelOf(reopened, primary) === t("common.thinkingLevels.default"));
  await reopened.press(primary);
  await reopened.waitFor("role:option[max]");
  expect(reopened.shows("role:option[low]")).toBe(true);
  expect(reopened.shows("role:option[high]")).toBe(false);
  expect(reopened.shows("role:option[off]")).toBe(false);
  await reopened.press("role:option[max]");
  await reopened.press("id:preset-save");
  await reopened.waitUntil(() => readEngine(reopened).thinkingLevelsByModelId?.["m-alt"] === "max");
  expect(reopened.shows("id:preset-model-thinking-badge-0 >> text:max")).toBe(true);
  expect(readEngine(reopened).modelIds).toEqual(["m-alt", "m-c", "m-b"]);
  expect(readEngine(reopened).thinkingLevelsByModelId).toEqual({
    "m-alt": "max",
    "m-b": "medium",
  });

  // Removing a model clears its binding; the remaining rows keep theirs.
  await reopened.press("id:preset-model-remove-2");
  await reopened.waitUntil(() => !reopened.shows("id:preset-model-row-2"));
  await reopened.press("id:preset-save");
  await reopened.waitUntil(() => readEngine(reopened).modelIds.join(",") === "m-alt,m-c");
  expect(readEngine(reopened).thinkingLevelsByModelId).toEqual({ "m-alt": "max" });
  await reopened.press("id:preset-model-toggle-1");
  await reopened.waitFor(firstFallback);
  expect(levelOf(reopened, firstFallback)).toBe(t("common.thinkingLevels.default"));
  expect(reopened.enabled(firstFallback)).toBe(false);

  // Adding a model auto-expands an empty row; with no model to resolve, its thinking control is disabled.
  await reopened.press("id:preset-add-model");
  await reopened.waitUntil(() => reopened.shows(secondFallback));
  expect(reopened.enabled(secondFallback)).toBe(false);
});

test("presets ui: a removed thinking level falls back to Default and saves cleared", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-a",
          providerId: "ch-openai",
          modelKey: "gpt-4.1",
          enabled: true,
          reasoning: true,
          thinkingLevels: ["low", "high"],
        }),
      ],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({
          version: 1,
          items: [makePresetRecord("p-stale", "Stale Level", ["m-a"], { "m-a": "max" })],
        }),
      },
    }),
  });
  const primary = "id:preset-model-thinking-level-0";
  await goToPresets(app);
  await app.press("id:preset-item-p-stale");
  await waitForPresetEditor(app);

  // The stale hint shows even while collapsed, without a stale badge.
  expect(app.texts()).toContain(t("presets.model.thinkingLevelStale"));
  expect(app.shows("id:preset-model-thinking-badge-0")).toBe(false);
  await app.press("id:preset-model-toggle-0");
  await app.waitFor(primary);
  expect(app.accessibility(primary)?.value).toBe(t("common.thinkingLevels.default"));
  await app.press(primary);
  await app.waitFor("role:option[high]");
  expect(app.shows("role:option[max]")).toBe(false);

  // Choosing Default is a real change: it clears the draft, then saves the sparse map away.
  await app.press(`role:option[${t("common.thinkingLevels.default")}]`);
  expect(app.shows("id:preset-save")).toBe(true);
  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const engine = aiEngine((JSON.parse(raw) as { items: TranslationPreset[] }).items[0]!);
    return engine.thinkingLevelsByModelId === undefined;
  });
  expect(app.texts()).not.toContain(t("presets.model.thinkingLevelStale"));
});

test("presets ui: thinking choices respect the model protocol override and mapped values", async () => {
  const channel = makeChannel({
    presetId: "gemini",
    defaultApi: "google-generative-ai",
    baseUrl: null,
  });
  const model = makeModel({
    providerId: channel.id,
    modelKey: "gemini-3.1-pro-preview",
    apiOverride: "gemini-interactions",
    reasoning: true,
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { off: "", low: "minimal", medium: "high" },
  });
  const storage = makeSeedStorage({
    channels: [channel],
    models: [model],
    extra: {
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [makePresetRecord("p-gem", "Gemini", [model.id])],
      }),
    },
  });
  const app = await open(APP_ENTRY, { ...viewport, storage });
  await goToPresets(app);
  await app.press("id:preset-item-p-gem");
  await waitForPresetEditor(app);
  await app.press("id:preset-model-toggle-0");
  await app.waitFor("id:preset-model-thinking-level-0");
  await app.press("id:preset-model-thinking-level-0");
  await app.waitFor("role:option[medium]");
  expect(app.shows("role:option[off]")).toBe(false);
  expect(app.shows("role:option[low]")).toBe(false);
});

test("presets ui: DeepSeek Messages offers its saved positive thinking levels", async () => {
  const explicitChannel = makeChannel({
    id: "ch-ds-explicit",
    presetId: "deepseek",
    displayName: "DeepSeek Explicit",
    defaultApi: "openai-completions",
    baseUrl: null,
    enabled: true,
  });
  const inheritedChannel = makeChannel({
    id: "ch-ds-inherit",
    presetId: "deepseek",
    displayName: "DeepSeek Inherit",
    defaultApi: "anthropic-messages",
    baseUrl: null,
    enabled: true,
  });
  const snapshot = {
    reasoning: true,
    thinkingLevels: ["off", "low", "high", "max"] as const,
    thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
  };
  const explicitModel = makeModel({
    id: "m-ds-explicit",
    providerId: explicitChannel.id,
    modelKey: "deepseek-flash",
    apiOverride: "anthropic-messages",
    enabled: true,
    ...snapshot,
  });
  const inheritedModel = makeModel({
    id: "m-ds-inherited",
    providerId: inheritedChannel.id,
    modelKey: "deepseek-flash",
    apiOverride: null,
    enabled: true,
    ...snapshot,
  });
  const preset = makePresetRecord(
    "p-ds-messages",
    "DeepSeek Messages",
    ["m-ds-explicit", "m-ds-inherited"],
    { "m-ds-explicit": "high", "m-ds-inherited": "max" },
  );
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [explicitChannel, inheritedChannel],
      models: [explicitModel, inheritedModel],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
      },
    }),
  });
  await goToPresets(app);
  await app.press("id:preset-item-p-ds-messages");
  await waitForPresetEditor(app);
  const primary = "id:preset-model-thinking-level-0";
  const fallback = "id:preset-model-thinking-level-1";

  // Collapsed badges show saved positive thinking levels.
  expect(app.shows("id:preset-model-thinking-badge-0 >> text:high")).toBe(true);
  expect(app.shows("id:preset-model-thinking-badge-1 >> text:max")).toBe(true);
  expect(app.texts()).not.toContain(t("presets.model.thinkingLevelStale"));

  await app.press("id:preset-model-toggle-0");
  await app.press("id:preset-model-toggle-1");
  await app.waitFor(primary);
  await app.waitFor(fallback);

  // Both the explicit override and the inherited channel default keep their saved level.
  expect(app.accessibility(primary)?.value).toBe("high");
  expect(app.accessibility(fallback)?.value).toBe("max");

  await app.press(primary);
  await app.waitFor("role:option[low]");
  expect(app.shows("role:option[high]")).toBe(true);
  expect(app.shows("role:option[max]")).toBe(true);
  expect(app.shows("role:option[off]")).toBe(true);
  expect(app.shows(`role:option[${t("common.thinkingLevels.default")}]`)).toBe(true);
  await app.press("role:option[max]");
  expect(app.accessibility(primary)?.value).toBe("max");

  await app.press(fallback);
  await app.waitFor("role:option[low]");
  expect(app.shows("role:option[high]")).toBe(true);
  await app.press("role:option[off]");
  expect(app.accessibility(fallback)?.value).toBe("off");

  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const engine = aiEngine((JSON.parse(raw) as { items: TranslationPreset[] }).items[0]!);
    return (
      engine.thinkingLevelsByModelId?.["m-ds-explicit"] === "max" &&
      engine.thinkingLevelsByModelId?.["m-ds-inherited"] === "off"
    );
  });
});

test("presets ui: an invalid official Chat mapping is stale until corrected", async () => {
  const channel = makeChannel({
    id: "ch-openai-chat",
    presetId: "openai",
    displayName: "OpenAI Chat",
    defaultApi: "openai-responses",
    baseUrl: null,
    enabled: true,
  });
  const model = makeModel({
    id: "m-openai-chat",
    providerId: channel.id,
    modelKey: "gpt-5.2",
    apiOverride: "openai-completions",
    enabled: true,
    reasoning: true,
    thinkingLevels: ["off", "medium", "high"],
    thinkingLevelMap: { off: "none", medium: "high", high: "bogus" },
  });
  const preset = makePresetRecord("p-openai-stale", "OpenAI Chat", ["m-openai-chat"], {
    "m-openai-chat": "high",
  });
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [channel],
      models: [model],
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
      },
    }),
  });
  const primary = "id:preset-model-thinking-level-0";
  await goToPresets(app);
  await app.press("id:preset-item-p-openai-stale");
  await waitForPresetEditor(app);

  expect(app.texts()).toContain(t("presets.model.thinkingLevelStale"));
  await app.press("id:preset-model-toggle-0");
  await app.waitFor(primary);
  expect(app.accessibility(primary)?.value).toBe(t("common.thinkingLevels.default"));
  await app.press(primary);
  await app.waitFor("role:option[medium]");
  expect(app.shows("role:option[high]")).toBe(false);
  expect(app.shows("role:option[off]")).toBe(true);
  await app.press("role:option[medium]");
  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const engine = aiEngine((JSON.parse(raw) as { items: TranslationPreset[] }).items[0]!);
    return engine.thinkingLevelsByModelId?.["m-openai-chat"] === "medium";
  });
});

test("presets ui: official OpenAI Chat enforces model-specific off support across override and channel default", async () => {
  const overrideChannel = makeChannel({
    id: "ch-openai-override",
    presetId: "openai",
    displayName: "OpenAI Override",
    defaultApi: "openai-responses",
    baseUrl: null,
    enabled: true,
    sortOrder: 0,
  });
  const chatDefaultChannel = makeChannel({
    id: "ch-openai-default-chat",
    presetId: "openai",
    displayName: "OpenAI Chat Default",
    defaultApi: "openai-completions",
    baseUrl: null,
    enabled: true,
    sortOrder: 1,
  });
  const models = [
    makeModel({
      id: "m-gpt5-override",
      providerId: overrideChannel.id,
      modelKey: "gpt-5",
      apiOverride: "openai-completions",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "none", high: "high" },
    }),
    makeModel({
      id: "m-gpt52-override",
      providerId: overrideChannel.id,
      modelKey: "gpt-5.2",
      apiOverride: "openai-completions",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { off: "none", medium: "high" },
    }),
    makeModel({
      id: "m-gpt5-default",
      providerId: chatDefaultChannel.id,
      modelKey: "gpt-5",
      apiOverride: null,
      enabled: true,
      reasoning: true,
      thinkingLevels: ["off", "high"],
      thinkingLevelMap: { off: "none", high: "high" },
    }),
    makeModel({
      id: "m-gpt52-default",
      providerId: chatDefaultChannel.id,
      modelKey: "gpt-5.2",
      apiOverride: null,
      enabled: true,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { off: "none", medium: "high" },
    }),
  ];
  const preset = makePresetRecord(
    "p-openai-models",
    "OpenAI Chat Models",
    ["m-gpt5-override", "m-gpt52-override", "m-gpt5-default", "m-gpt52-default"],
    {
      "m-gpt5-override": "off",
      "m-gpt52-override": "off",
      "m-gpt5-default": "off",
      "m-gpt52-default": "medium",
    },
  );
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [overrideChannel, chatDefaultChannel],
      models,
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
      },
    }),
  });
  const primary = "id:preset-model-thinking-level-0";
  const fallback0 = "id:preset-model-thinking-level-1";
  const fallback1 = "id:preset-model-thinking-level-2";
  const fallback2 = "id:preset-model-thinking-level-3";

  await goToPresets(app);
  await app.press("id:preset-item-p-openai-models");
  await waitForPresetEditor(app);

  // gpt-5 stale off displays stale hint while collapsed; gpt-5.2 displays valid level badges.
  expect(app.texts()).toContain(t("presets.model.thinkingLevelStale"));
  expect(app.shows("id:preset-model-thinking-badge-1 >> text:off")).toBe(true);
  expect(app.shows("id:preset-model-thinking-badge-3 >> text:medium")).toBe(true);
  await app.press("id:preset-model-toggle-0");
  await app.press("id:preset-model-toggle-1");
  await app.press("id:preset-model-toggle-2");
  await app.press("id:preset-model-toggle-3");
  await app.waitFor(primary);
  await app.waitFor(fallback0);
  await app.waitFor(fallback1);
  await app.waitFor(fallback2);
  expect(app.accessibility(primary)?.value).toBe(t("common.thinkingLevels.default"));
  expect(app.accessibility(fallback0)?.value).toBe("off");
  expect(app.accessibility(fallback1)?.value).toBe(t("common.thinkingLevels.default"));
  expect(app.accessibility(fallback2)?.value).toBe("medium");

  await app.press(primary);
  await app.waitFor("role:option[high]");
  expect(app.shows("role:option[off]")).toBe(false);
  await app.press(`role:option[${t("common.thinkingLevels.default")}]`);

  await app.press(fallback0);
  await app.waitFor("role:option[off]");
  expect(app.shows("role:option[medium]")).toBe(true);
  await app.press("role:option[off]");

  await app.press(fallback1);
  await app.waitFor("role:option[high]");
  expect(app.shows("role:option[off]")).toBe(false);
  await app.press("id:preset-enabled");

  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = (JSON.parse(raw) as { items: TranslationPreset[] }).items[0]!;
    return !saved.enabled;
  });
  const savedEngine = aiEngine(
    (JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] }).items[0]!,
  );
  // Saving cleans both stale gpt-5 off bindings while leaving valid gpt-5.2 bindings intact.
  expect(savedEngine.thinkingLevelsByModelId).toEqual({
    "m-gpt52-override": "off",
    "m-gpt52-default": "medium",
  });
});

test("presets ui: uncataloged model with custom thinking table toggles between Default/medium and Default only", async () => {
  const channel = makeChannel({ id: "ch-custom", displayName: "Custom GW", enabled: true });
  const uncatalogedCustomOn = makeModel({
    id: "m-uncat",
    providerId: "ch-custom",
    modelKey: "uncataloged-reasoner",
    enabled: true,
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { medium: "high" },
  });
  const seedEnabled = makeSeedStorage({
    channels: [channel],
    models: [uncatalogedCustomOn],
    extra: {
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [makePresetRecord("p-uncat", "Uncataloged Preset", ["m-uncat"])],
      }),
    },
  });

  const primary = "id:preset-model-thinking-level-0";
  const app = await open(APP_ENTRY, { ...viewport, storage: seedEnabled });
  await goToPresets(app);
  await app.press("id:preset-item-p-uncat");
  await waitForPresetEditor(app);
  await app.press("id:preset-model-toggle-0");
  await app.waitFor(primary);

  // Customization ON: dropdown is enabled and lists Default and medium.
  expect(app.enabled(primary)).toBe(true);
  await app.press(primary);
  await app.waitFor("role:option[medium]");
  expect(app.shows(`role:option[${t("common.thinkingLevels.default")}]`)).toBe(true);
  expect(app.shows("role:option[high]")).toBe(false);
  expect(app.shows("role:option[low]")).toBe(false);
  await app.press("role:option[medium]");
  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const engine = aiEngine((JSON.parse(raw) as { items: TranslationPreset[] }).items[0]!);
    return engine.thinkingLevelsByModelId?.["m-uncat"] === "medium";
  });

  // Customization OFF (built-in reasoning=false): dropdown is disabled and offers Default only.
  const seedDisabled = makeSeedStorage({
    channels: [channel],
    models: [{ ...uncatalogedCustomOn, thinkingLevelsCustomized: false }],
    extra: {
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [makePresetRecord("p-uncat", "Uncataloged Preset", ["m-uncat"])],
      }),
    },
  });
  const appDisabled = await open(APP_ENTRY, { ...viewport, storage: seedDisabled });
  await goToPresets(appDisabled);
  await appDisabled.press("id:preset-item-p-uncat");
  await waitForPresetEditor(appDisabled);
  await appDisabled.press("id:preset-model-toggle-0");
  await appDisabled.waitFor(primary);
  expect(appDisabled.enabled(primary)).toBe(false);
  expect(appDisabled.accessibility(primary)?.value).toBe(t("common.thinkingLevels.default"));

  // Customization re-enabled: medium is offered again.
  const appReenabled = await open(APP_ENTRY, { ...viewport, storage: seedEnabled });
  await goToPresets(appReenabled);
  await appReenabled.press("id:preset-item-p-uncat");
  await waitForPresetEditor(appReenabled);
  await appReenabled.press("id:preset-model-toggle-0");
  await appReenabled.waitFor(primary);
  expect(appReenabled.enabled(primary)).toBe(true);
  await appReenabled.press(primary);
  await appReenabled.waitFor("role:option[medium]");
});

test("presets ui: expandable model list aligns rows and headers across viewports", async () => {
  const channel = makeChannel({
    id: "ch-ds",
    presetId: "deepseek",
    displayName: "DeepSeek",
    enabled: true,
  });
  const models = [
    makeModel({
      id: "m-flash",
      providerId: "ch-ds",
      modelKey: "deepseek-flash",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["off", "low", "medium", "high"],
    }),
    makeModel({
      id: "m-pro",
      providerId: "ch-ds",
      modelKey: "deepseek-v4-pro",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["low", "high"],
    }),
  ];
  const preset = makePresetRecord("p-layout", "Layout Check", ["m-flash", "m-pro"]);
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [channel],
      models,
      extra: {
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-layout");
  await waitForPresetEditor(app);

  // Temperature and max output tokens fields are absent.
  expect(app.shows("id:preset-temperature")).toBe(false);
  expect(app.shows("id:preset-max-output-tokens")).toBe(false);

  // Saved rows start collapsed and toggle expand/collapse state cleanly.
  expect(app.shows("id:preset-model-select-0")).toBe(false);
  expect(app.shows("id:preset-model-thinking-level-0")).toBe(false);
  expect(app.accessibility("id:preset-model-toggle-0")?.expanded).toBe(false);
  expect(app.shows("id:preset-model-row-0 >> id:preset-model-primary-badge")).toBe(true);
  expect(app.shows("id:preset-model-row-1 >> id:preset-model-primary-badge")).toBe(false);

  // Collapsed header controls align along one horizontal band.
  const centerY = (b: { y: number; height: number }) => b.y + b.height / 2;
  const grip0 = app.layout("id:preset-model-grip-0")!;
  const toggle0 = app.layout("id:preset-model-toggle-0")!;
  const remove0 = app.layout("id:preset-model-remove-0")!;
  expect(Math.abs(centerY(grip0) - centerY(toggle0))).toBeLessThan(1);
  expect(Math.abs(centerY(toggle0) - centerY(remove0))).toBeLessThan(1);

  // Expand row 0, collapse it, then expand both rows to inspect expanded controls.
  await app.press("id:preset-model-toggle-0");
  await app.waitFor("id:preset-model-select-0");
  expect(app.accessibility("id:preset-model-toggle-0")?.expanded).toBe(true);
  await app.press("id:preset-model-toggle-0");
  await app.waitUntil(() => !app.shows("id:preset-model-select-0"));
  expect(app.accessibility("id:preset-model-toggle-0")?.expanded).toBe(false);

  await app.press("id:preset-model-toggle-0");
  await app.press("id:preset-model-toggle-1");
  await app.waitFor("id:preset-model-select-0");
  await app.waitFor("id:preset-model-select-1");

  // Expanded model and thinking level sit on the same row for both row 0 and row 1.
  const row0Model = app.layout("id:preset-model-select-0")!;
  const row0Thinking = app.layout("id:preset-model-thinking-level-0")!;
  expect(row0Model).not.toBeNull();
  expect(row0Thinking).not.toBeNull();
  expect(Math.abs(row0Model.y - row0Thinking.y)).toBeLessThan(1);
  expect(Math.abs(row0Model.height - row0Thinking.height)).toBeLessThan(1);
  expect(row0Thinking.x).toBeGreaterThan(row0Model.x + row0Model.width);

  const row1Model = app.layout("id:preset-model-select-1")!;
  const row1Thinking = app.layout("id:preset-model-thinking-level-1")!;
  expect(row1Model).not.toBeNull();
  expect(row1Thinking).not.toBeNull();
  expect(Math.abs(row1Model.y - row1Thinking.y)).toBeLessThan(1);
  expect(Math.abs(row1Model.height - row1Thinking.height)).toBeLessThan(1);
  expect(row1Thinking.x).toBeGreaterThan(row1Model.x + row1Model.width);

  // Template name input aligns on the same row as Set as default and Remove buttons.
  const tplName = app.layout("id:preset-template-name")!;
  const tplDefaultBtn = app.layout("id:preset-template-set-default")!;
  const tplRemoveBtn = app.layout("id:preset-template-remove")!;
  expect(Math.abs(centerY(tplName) - centerY(tplDefaultBtn))).toBeLessThan(1);
  expect(Math.abs(tplDefaultBtn.y - tplRemoveBtn.y)).toBeLessThan(1);
  expect(Math.abs(tplDefaultBtn.height - tplRemoveBtn.height)).toBeLessThan(1);
  expect(tplDefaultBtn.x).toBeGreaterThan(tplName.x + tplName.width);
  expect(tplRemoveBtn.x).toBeGreaterThan(tplDefaultBtn.x + tplDefaultBtn.width);

  // Template variable chips are shown.
  expect(app.texts()).toContain("{{source_language}}");
  expect(app.texts()).toContain("{{target_language}}");
  expect(app.texts()).toContain("{{text}}");

  // Minimum desktop width (720x520) keeps expanded model and thinking level on one row without clipping.
  await app.setViewport(720, 520);
  const compactRow0Model = app.layout("id:preset-model-select-0")!;
  const compactRow0Thinking = app.layout("id:preset-model-thinking-level-0")!;
  expect(Math.abs(compactRow0Model.y - compactRow0Thinking.y)).toBeLessThan(1);
  expect(compactRow0Thinking.x).toBeGreaterThan(compactRow0Model.x + compactRow0Model.width);
  const compactRow1Model = app.layout("id:preset-model-select-1")!;
  const compactRow1Thinking = app.layout("id:preset-model-thinking-level-1")!;
  expect(Math.abs(compactRow1Model.y - compactRow1Thinking.y)).toBeLessThan(1);
  expect(compactRow1Thinking.x).toBeGreaterThan(compactRow1Model.x + compactRow1Model.width);
});

test("presets ui: keyboard reorder promotes primary, keeps expanded state, and works in dark zh-CN with reduced motion", async () => {
  const channel = makeChannel({
    id: "ch-ds",
    presetId: "deepseek",
    displayName: "DeepSeek",
    enabled: true,
  });
  const models = [
    makeModel({
      id: "m-flash",
      providerId: "ch-ds",
      modelKey: "deepseek-flash",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["low", "high"],
    }),
    makeModel({
      id: "m-pro",
      providerId: "ch-ds",
      modelKey: "deepseek-v4-pro",
      enabled: true,
      reasoning: true,
      thinkingLevels: ["medium", "high"],
    }),
  ];
  const preset = makePresetRecord("p-kbd", "Keyboard Reorder", ["m-flash", "m-pro"], {
    "m-flash": "low",
    "m-pro": "medium",
  });

  // The Linux headless host routes raw keys to the focused grip, as the desktop host does.
  const app = await open(APP_ENTRY, {
    ...viewport,
    platform: "linux",
    colorScheme: "dark",
    reducedMotion: true,
    storage: makeSeedStorage({
      channels: [channel],
      models,
      extra: {
        "settings.language": "zh-CN",
        [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
      },
    }),
  });

  await goToPresets(app);
  await app.press("id:preset-item-p-kbd");
  await waitForPresetEditor(app);

  // Dark zh-CN copy renders localized Primary badge and Add model button.
  expect(app.shows("id:preset-model-row-0 >> text:主模型")).toBe(true);
  expect(app.shows("id:preset-add-model >> text:添加模型")).toBe(true);

  // Expand row 1; with reducedMotion it opens immediately and stays expanded across reorder.
  await app.press("id:preset-model-toggle-1");
  await app.waitFor("id:preset-model-select-1");

  // Keyboard arrowup on row 1's grip promotes it to primary (row 0), preserving its expanded state and level.
  await app.press("id:preset-model-grip-1");
  await app.keyboard.press("arrowup");
  await app.waitUntil(() => app.shows("id:preset-model-row-0 >> text:DeepSeek · deepseek-v4-pro"));
  expect(app.shows("id:preset-model-select-0")).toBe(true);
  expect(app.shows("id:preset-model-select-1")).toBe(false);
  expect(app.shows("id:preset-model-row-0 >> id:preset-model-primary-badge")).toBe(true);
  expect(app.shows("id:preset-model-thinking-badge-0 >> text:medium")).toBe(true);
  expect(app.shows("id:preset-model-thinking-badge-1 >> text:low")).toBe(true);

  // Dragging expanded row 0 down below collapsed row 1 returns m-flash to primary.
  const row1Y = app.layout("id:preset-model-row-1")!.y;
  const header0Y = app.layout("id:preset-model-header-0")!.y;
  await app.drag("id:preset-model-header-0", { y: row1Y - header0Y + 30 });
  await app.waitUntil(() => app.shows("id:preset-model-row-0 >> text:DeepSeek · deepseek-flash"));

  // Move row 1 back up with keyboard, save, and verify persisted order and thinking levels.
  await app.press("id:preset-model-grip-1");
  await app.keyboard.press("arrowup");
  await app.waitUntil(() => app.shows("id:preset-model-row-0 >> text:DeepSeek · deepseek-v4-pro"));
  await app.press("id:preset-save");
  await app.waitUntil(() => {
    const raw = app.storage()[PRESETS_STORAGE_KEY];
    if (!raw) return false;
    const saved = (JSON.parse(raw) as { items: TranslationPreset[] }).items[0]!;
    return aiEngine(saved).modelIds.join(",") === "m-pro,m-flash";
  });
  const savedEngine = aiEngine(
    (JSON.parse(app.storage()[PRESETS_STORAGE_KEY]!) as { items: TranslationPreset[] }).items[0]!,
  );
  expect(savedEngine.thinkingLevelsByModelId).toEqual({
    "m-flash": "low",
    "m-pro": "medium",
  });
});
