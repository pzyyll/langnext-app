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
    const option = "role:option[OpenAI Main · text-embedding-3-small]";
    await app.waitFor(option);
    expect(app.shows("role:option[OpenAI Main · gpt-4o]")).toBe(false);
    expect(app.shows("role:option[OpenAI Main · text-embedding-3-large]")).toBe(false);
    await app.press(option);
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
