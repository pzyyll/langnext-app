import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import { DETECT_COLLECTION_STORAGE_KEY } from "../../../src/features/language-detection/store";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import {
  deleteChannel,
  deleteModelsBulk,
  loadModelsState,
} from "../../../src/features/models/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../../../src/features/ocr/store";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/persistence";

initializeIntegrations();
const registry = getIntegrationRegistry();
const reader = { getItem: (key: string) => Storage.getItem(key) };
const EPOCH = "2026-01-01T00:00:00.000Z";

function seedFixture(presetModelIds: string[]) {
  return {
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "p-a",
        presetId: "openai",
        displayName: "Provider A",
        defaultApi: "openai-completions",
        baseUrl: "https://api.example.test/v1",
        hasCredential: false,
        enabled: true,
        sortOrder: 0,
        revision: 0,
        insecureHttpConfirmedAt: null,
        modelsLastSyncedAt: null,
        modelsLastSyncError: null,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
      {
        id: "p-b",
        presetId: "deepseek",
        displayName: "Provider B",
        defaultApi: "openai-completions",
        baseUrl: "https://api.deepseek.com",
        hasCredential: false,
        enabled: true,
        sortOrder: 1,
        revision: 0,
        insecureHttpConfirmedAt: null,
        modelsLastSyncedAt: null,
        modelsLastSyncError: null,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
    ]),
    [MODELS_STORAGE_KEY]: JSON.stringify([
      {
        id: "m-a1",
        providerId: "p-a",
        modelKey: "model-a1",
        origin: "manual",
        syncStatus: "active",
        enabled: true,
        keepWhenUnused: true,
        displayName: null,
        displayNameOverride: null,
        apiOverride: null,
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
        thinkingLevelsCustomized: false,
        customThinkingLevelMap: null,
        lastSeenAt: null,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
      {
        id: "m-b1",
        providerId: "p-b",
        modelKey: "deepseek-chat",
        origin: "manual",
        syncStatus: "active",
        enabled: true,
        keepWhenUnused: true,
        displayName: null,
        displayNameOverride: null,
        apiOverride: null,
        capabilities: { text: true, image: true, pdf: false, video: false },
        contextLimit: null,
        maxTokens: null,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
        thinkingLevelsCustomized: false,
        customThinkingLevelMap: null,
        lastSeenAt: null,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
    ]),
    [PRESETS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      items: [
        {
          id: "preset-ai",
          name: "LLM",
          enabled: true,
          createdAt: EPOCH,
          updatedAt: EPOCH,
          engine: {
            kind: "ai",
            modelIds: presetModelIds,
            thinkingLevelsByModelId: { "m-a1": "low" },
            templates: [
              {
                id: "tpl-1",
                name: "Default",
                systemTemplate: "Translate",
                userTemplate: "{{text}}",
              },
            ],
            defaultTemplateId: "tpl-1",
          },
        },
      ],
    }),
    [DETECT_COLLECTION_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-a1", "m-b1"], thinkingLevelsByModelId: { "m-a1": "low" } },
          credentialRef: null,
        },
      },
    }),
    [OCR_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-a1"], thinkingLevelsByModelId: { "m-a1": "low" } },
          credentialRef: null,
        },
      },
    }),
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-a1"] },
          credentialRef: null,
        },
      },
    }),
  };
}

test("model deletion: deleting a provider prunes references and deconfigures empty AI channels", async () => {
  await Storage.clear();
  try {
    for (const [key, value] of Object.entries(seedFixture(["m-a1", "m-b1"]))) {
      await Storage.setItem(key, value);
    }
    await loadModelsState();

    await deleteChannel("p-a");

    const snapshot = await readConfiguration(reader, registry);
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    expect(snapshot.value.models.providers.map((item) => item.id)).toEqual(["p-b"]);
    expect(snapshot.value.presets.items[0]!.engine).toMatchObject({
      kind: "ai",
      modelIds: ["m-b1"],
    });
    expect(
      (snapshot.value.presets.items[0]!.engine as { thinkingLevelsByModelId?: unknown })
        .thinkingLevelsByModelId,
    ).toBeUndefined();
    expect(snapshot.value.channels.detect).toEqual([
      { id: "ai", enabled: true, config: { modelIds: ["m-b1"] } },
    ]);
    expect(snapshot.value.channels.ocr).toEqual([{ id: "ai", enabled: false, config: null }]);
    expect(snapshot.value.channels.dictionary).toEqual([
      { id: "ai", enabled: false, config: null },
    ]);
  } finally {
    await Storage.clear();
  }
});

test("model deletion: blocks deleting models when an AI preset would be left empty", async () => {
  await Storage.clear();
  try {
    for (const [key, value] of Object.entries(seedFixture(["m-a1"]))) {
      await Storage.setItem(key, value);
    }
    await loadModelsState();

    await expect(deleteChannel("p-a")).rejects.toThrow("LLM");
    await expect(deleteModelsBulk("p-a", ["m-a1"])).rejects.toThrow("LLM");

    const snapshot = await readConfiguration(reader, registry);
    expect(snapshot.ok).toBe(true);
    if (!snapshot.ok) return;
    expect(snapshot.value.models.providers.map((item) => item.id)).toEqual(["p-a", "p-b"]);
    expect(snapshot.value.models.items.map((item) => item.id)).toEqual(["m-a1", "m-b1"]);
  } finally {
    await Storage.clear();
  }
});
