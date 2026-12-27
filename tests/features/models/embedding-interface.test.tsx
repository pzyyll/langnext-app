import { expect, open, test } from "nsh/test";
import { MODELS_STORAGE_KEY } from "../../../src/features/models/store";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";
import { makeChannel, makeModel, makeSeedStorage } from "./__tests__/fixtures";

const APP_ENTRY = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

async function openModels(options?: Parameters<typeof open>[1]) {
  const app = await open(APP_ENTRY, options);
  await app.press("id:nav-integrations");
  await app.waitFor("id:models-section");
  return app;
}

test("embedding models show OpenAI Embeddings instead of chat API choices", async () => {
  const channel = makeChannel({
    id: "ch-local",
    presetId: "custom",
    displayName: "LM Studio",
    defaultApi: "openai-completions",
    baseUrl: "http://localhost:1234/v1",
    hasCredential: false,
  });
  const embedding = makeModel({
    id: "m-embed",
    providerId: "ch-local",
    modelKey: "mxbai-embed-large",
    modelType: "embedding",
    enabled: true,
    apiOverride: "openai-completions",
  });
  const app = await openModels({
    ...viewport,
    storage: makeSeedStorage({ channels: [channel], models: [embedding] }),
  });

  await app.press("id:channel-item-ch-local");
  await app.waitFor("id:model-row-mxbai-embed-large");
  expect(app.shows("id:model-row-mxbai-embed-large >> text:OpenAI Embeddings")).toBe(true);
  expect(app.shows("id:model-row-mxbai-embed-large >> text:OpenAI Chat Completions")).toBe(false);
  expect(app.shows("id:model-row-mxbai-embed-large >> text:Embedding")).toBe(false);
  expect(app.shows("id:model-row-mxbai-embed-large >> label:Text")).toBe(true);
  expect(app.shows("id:model-row-mxbai-embed-large >> label:Image")).toBe(true);

  await app.press("id:configure-model-mxbai-embed-large");
  await app.waitFor("id:edit-model-dialog");
  expect(app.shows("id:edit-model-dialog >> text:OpenAI Embeddings")).toBe(true);
  expect(app.shows("id:edit-model-api-select")).toBe(false);
  expect(app.shows("id:edit-model-cap-text")).toBe(true);
  expect(app.shows("id:edit-model-cap-image")).toBe(true);
  expect(app.shows("id:edit-model-thinking-levels-switch")).toBe(false);

  await app.press("id:edit-model-type-select");
  await app.waitFor("role:option[Generation]");
  await app.press("role:option[Generation]");
  await app.waitFor("id:edit-model-api-select");
  expect(app.shows("id:edit-model-cap-text")).toBe(true);
  await app.press("id:edit-model-api-select");
  await app.waitFor("role:option[OpenAI Chat Completions]");
  await app.press("role:option[OpenAI Chat Completions]");
  await app.press("id:edit-model-type-select");
  await app.waitFor("role:option[Embedding]");
  await app.press("role:option[Embedding]");
  expect(app.shows("id:edit-model-api-select")).toBe(false);

  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => {
    const stored = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
    return stored.find((model) => model.id === "m-embed")?.apiOverride === null;
  });
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  await app.press("id:add-model-button");
  await app.waitFor("id:add-model-dialog");
  await app.type("id:add-model-key-input", "bge-m3");
  expect(app.shows("id:add-model-api-select")).toBe(false);
  expect(app.shows("id:add-model-dialog >> text:OpenAI Embeddings")).toBe(true);
  await app.press("id:confirm-add-model");
  await app.waitUntil(() => !app.shows("id:add-model-dialog"));
  const stored = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const added = stored.find((model) => model.modelKey === "bge-m3")!;
  expect(added.apiOverride).toBeNull();
  expect(app.shows("id:model-row-bge-m3 >> text:OpenAI Embeddings")).toBe(true);
});
