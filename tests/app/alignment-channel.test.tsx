import { expect, open, test } from "nsh/test";
import { makeChannel, makeModel, makeSeedStorage } from "../features/models/__tests__/fixtures";

test("alignment: selecting a channel model stores the choice without confirmation or a local download", async () => {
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
  await app.press("id:settings-alignment-choice");
  await app.waitFor("id:settings-alignment-option-emb");
  expect(app.shows("id:settings-alignment-option-m-1")).toBe(false);
  expect(app.shows("id:settings-alignment-option-off")).toBe(false);
  await app.press("id:settings-alignment-option-emb");
  await app.waitUntil(() => app.storage()[key]?.includes("emb") === true);
  expect(app.shows("id:settings-alignment-consent-dialog")).toBe(false);
  expect(app.shows("id:settings-alignment-download")).toBe(false);
  expect(app.shows("id:settings-alignment-status")).toBe(false);
  expect(app.texts()).toContain("OpenAI Main");
  expect(app.texts().some((line) => line.includes("Charges may apply"))).toBe(false);
  expect(app.texts().some((line) => line.includes("on this device"))).toBe(false);
  await app.press("id:settings-sentence-alignment-switch");
  await app.waitUntil(() => JSON.parse(app.storage()[key] ?? "null")?.enabled === true);
  expect(app.requests()).toHaveLength(0);
});

test("alignment picker: offline model uses the grouped picker and links to channel models", async () => {
  let openFolderCalls = 0;
  let openFolderResult = true;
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
    modules: {
      "langnext-native": {
        "SentenceAlignmentNative.modelReady": () => true,
        "SentenceAlignmentNative.openSemanticModelFolder": () => {
          openFolderCalls += 1;
          return openFolderResult;
        },
      },
    },
  });
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  await app.waitFor("id:settings-alignment-model");
  expect(app.texts()).toContain("Semantic model");
  expect(app.texts()).toContain("Multilingual E5 Small");
  expect(app.texts()).toContain("Offline model");
  expect(app.texts()).not.toContain("Processed only on this device");
  await app.waitFor("id:settings-alignment-remove");
  expect(app.shows("id:settings-alignment-choice")).toBe(true);
  await app.waitFor("id:settings-alignment-open-folder");
  await app.press("id:settings-alignment-open-folder");
  await app.waitUntil(() => openFolderCalls === 1);
  expect(app.shows("id:toast-destructive")).toBe(false);
  openFolderResult = false;
  await app.press("id:settings-alignment-open-folder");
  await app.waitFor("id:toast-destructive");
  expect(app.texts()).toContain("Could not open the model folder.");

  await app.press("id:settings-alignment-choice");
  await app.waitFor("id:settings-alignment-option-local");
  await app.waitFor("id:settings-alignment-option-emb");
  expect(app.texts()).toContain("OpenAI");
  expect(app.texts()).toContain("text-embedding-3-small");
  const option = app.layout("id:settings-alignment-option-local")!;
  const manage = app.layout("id:settings-alignment-manage-models")!;
  expect(option.x).toBe(manage.x);
  expect(option.width).toBe(manage.width);
  await app.press("id:settings-alignment-manage-models");
  await app.waitFor("id:models-section");
  expect(app.shows("id:settings-page")).toBe(false);
  expect(app.shows("id:channel-item-ch-openai")).toBe(true);
});

test("alignment picker: long model and channel names truncate inside the trigger without overlapping the chevron", async () => {
  const key = "settings.quickTranslate.sentenceAlignment";
  const app = await open("./__tests__/quick-translate-harness.tsx", {
    width: 1040,
    height: 720,
    platform: "windows",
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-lmtech", displayName: "LMTech Enterprise" })],
      models: [
        makeModel({
          id: "emb-long",
          providerId: "ch-lmtech",
          modelKey: "@cf/qwen/qwen3-embedding-0.6b",
          enabled: true,
        }),
      ],
      credentials: { "ch-lmtech": "test-only" },
    }),
    modules: { "langnext-native": { "SentenceAlignmentNative.modelReady": () => false } },
  });
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  await app.press("id:settings-alignment-choice");
  await app.waitFor("id:settings-alignment-option-emb-long");
  await app.press("id:settings-alignment-option-emb-long");
  await app.waitUntil(() => app.storage()[key]?.includes("emb-long") === true);

  const choice = app.layout("id:settings-alignment-choice")!;
  const title = app.layout("id:settings-alignment-choice-title")!;
  const source = app.layout("id:settings-alignment-choice-source")!;
  const chevron = app.layout("id:settings-alignment-choice-chevron")!;

  expect(title.x).toBeGreaterThanOrEqual(choice.x);
  expect(title.x + title.width).toBeLessThanOrEqual(source.x);
  expect(source.x + source.width).toBeLessThanOrEqual(chevron.x);
  expect(chevron.x + chevron.width).toBeLessThanOrEqual(choice.x + choice.width);
});
