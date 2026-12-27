import { expect, open, test } from "nsh/test";
import { makeChannel, makeModel, makeSeedStorage } from "../features/models/__tests__/fixtures";

test("alignment: consent precedes channel activation without a local download", async () => {
  const key = "settings.quickTranslate.sentenceAlignment";
  const app = await open("./__tests__/quick-translate-harness.tsx", {
    width: 1040,
    height: 720,
    platform: "windows",
    storage: makeSeedStorage({
      channels: [makeChannel()],
      models: [
        makeModel({ enabled: true }),
        makeModel({ id: "emb", modelKey: "text-embedding-3-small", enabled: true }),
        makeModel({ id: "off", modelKey: "text-embedding-3-large" }),
      ],
      credentials: { "ch-openai": "test-only" },
    }),
    modules: { "langnext-native": { "SentenceAlignmentNative.modelReady": () => false } },
  });
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  const choose = async () => {
    await app.press("id:settings-alignment-choice");
    await app.waitFor("id:settings-alignment-option-emb");
    expect(app.shows("id:settings-alignment-option-m-1")).toBe(false);
    expect(app.shows("id:settings-alignment-option-off")).toBe(false);
    await app.press("id:settings-alignment-option-emb");
    await app.waitFor("id:settings-alignment-consent-dialog");
  };
  await choose();
  await app.press("id:settings-alignment-consent-cancel");
  expect(app.storage()[key] ?? "false").toBe("false");
  await choose();
  await app.press("id:settings-alignment-consent-confirm");
  await app.waitUntil(() => app.storage()[key]?.includes("emb") === true);
  expect(app.shows("id:settings-alignment-download")).toBe(false);
  await app.press("id:settings-sentence-alignment-switch");
  await app.waitUntil(() => JSON.parse(app.storage()[key] ?? "null")?.enabled === true);
  expect(app.requests()).toHaveLength(0);
});

test("alignment picker: built-in model uses the grouped picker and links to channel models", async () => {
  const app = await open("./__tests__/quick-translate-harness.tsx", {
    width: 1040,
    height: 720,
    platform: "windows",
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI" })],
      models: [
        makeModel({
          id: "emb",
          providerId: "ch-openai",
          modelKey: "text-embedding-3-small",
          enabled: true,
        }),
      ],
    }),
    modules: { "langnext-native": { "SentenceAlignmentNative.modelReady": () => true } },
  });
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  await app.waitFor("id:settings-alignment-model");
  expect(app.texts()).toContain("Semantic model");
  expect(app.texts()).toContain("Multilingual E5 Small");
  expect(app.texts()).toContain("Built-in");
  expect(app.texts()).toContain("Processed only on this device");
  await app.waitFor("id:settings-alignment-remove");
  expect(app.shows("id:settings-alignment-choice")).toBe(true);

  await app.press("id:settings-alignment-choice");
  await app.waitFor("id:settings-alignment-option-local");
  await app.waitFor("id:settings-alignment-option-emb");
  expect(app.texts()).toContain("OpenAI");
  expect(app.texts()).toContain("text-embedding-3-small");
  await app.press("id:settings-alignment-manage-models");
  await app.waitFor("id:models-section");
  expect(app.shows("id:settings-page")).toBe(false);
  expect(app.shows("id:channel-item-ch-openai")).toBe(true);
});
