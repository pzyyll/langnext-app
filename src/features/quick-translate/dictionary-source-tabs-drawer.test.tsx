import { expect, open, test } from "nsh/test";

const APP_ENTRY = "./__tests__/dictionary-multi-drawer-app.tsx";

test("dictionary drawer: pressing a dictionary tab switches to it", async () => {
  const app = await open(APP_ENTRY, {
    width: 720,
    height: 760,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:multi-drawer-status");
  await app.waitFor("id:quick-translate-dictionary-drawer-source-1");

  expect(app.texts().join(" ")).toContain("a style sheet language");

  await app.press("id:quick-translate-dictionary-drawer-source-1");

  const shown = app.texts().join(" ");
  expect(shown).toContain("This line should appear red");
  expect(shown).not.toContain("a style sheet language");
});
