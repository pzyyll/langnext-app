import { expect, open, test } from "nsh/test";

const APP_ENTRY = "./__tests__/dictionary-api-settings-app.tsx";

test("dictionary-api settings: switches API version, normalizes base URL on blur, and rejects invalid origins", async () => {
  const app = await open(APP_ENTRY, {
    width: 720,
    height: 540,
    platform: "windows",
    storage: { "settings.language": "en", "settings.appearance": "light" },
  });

  await app.waitFor("id:settings-dictionary-api-version");
  await app.waitFor("id:settings-dictionary-api-base-url");

  expect(app.texts().join(" ")).toContain("Dictionary API v2");
  expect(app.value("id:settings-dictionary-api-base-url")).toBe("https://api.opendictionary.dev");
  expect(app.texts().join(" ")).toContain("Dictionary API v2 uses the dictionaryapi.dev response.");
  expect(app.texts().join(" ")).not.toContain("Save");

  await app.press("id:settings-dictionary-api-version");
  await app.waitFor("Open Dictionary v3");
  await app.press("Open Dictionary v3");
  await app.waitUntil(() => app.texts().includes("draft:v3|https://api.opendictionary.dev"));

  await app.clear("id:settings-dictionary-api-base-url");
  await app.type("id:settings-dictionary-api-base-url", "https://api.dictionaryapi.dev/");
  await app.press("id:dictionary-api-draft-box");
  await app.waitUntil(() => app.texts().includes("draft:v3|https://api.dictionaryapi.dev"));
  expect(app.value("id:settings-dictionary-api-base-url")).toBe("https://api.dictionaryapi.dev");

  await app.clear("id:settings-dictionary-api-base-url");
  await app.type(
    "id:settings-dictionary-api-base-url",
    "https://api.dictionaryapi.dev/api/v2/entries/en",
  );
  await app.press("id:dictionary-api-draft-box");
  await app.waitFor("Enter an HTTP or HTTPS origin, such as https://api.opendictionary.dev.");
  expect(app.texts()).toContain("draft:v3|https://api.dictionaryapi.dev");

  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  if (screenshotDir) {
    await app.screenshot(`${screenshotDir}/dictionary-api-settings-light-error.png`);
    await app.clear("id:settings-dictionary-api-base-url");
    await app.type("id:settings-dictionary-api-base-url", "https://api.opendictionary.dev");
    await app.press("id:dictionary-api-draft-box");
    await app.waitUntil(() => app.texts().includes("draft:v3|https://api.opendictionary.dev"));
    await app.screenshot(`${screenshotDir}/dictionary-api-settings-light.png`);
  }
});

test("dictionary-api settings: renders dark mode Chinese layout cleanly", async () => {
  const app = await open(APP_ENTRY, {
    width: 720,
    height: 540,
    platform: "windows",
    storage: { "settings.language": "zh-CN", "settings.appearance": "dark" },
  });
  await app.waitFor("id:settings-dictionary-api-version");
  await app.waitFor("id:settings-dictionary-api-base-url");
  expect(app.texts().join(" ")).toContain("Dictionary API v2 使用 dictionaryapi.dev 的返回格式。");
  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  if (screenshotDir) {
    await app.screenshot(`${screenshotDir}/dictionary-api-settings-dark-zh.png`);
    await app.press("id:settings-dictionary-api-version");
    await app.waitFor("Open Dictionary v3");
    await app.screenshot(`${screenshotDir}/dictionary-api-settings-dark-open.png`);
  }
});
