import { expect, open, test } from "nsh/test";

test("html entry: the read-only WebView renders the fixture entry", async () => {
  const app = await open(
    "../../tests/features/quick-translate/__tests__/dictionary-html-entry-app.tsx",
    {
      width: 900,
      height: 700,
      platform: "windows",
    },
  );
  await app.waitFor("id:html-entry-status", { timeout: 15_000 });
  expect(app.texts()).toContain("ready");
  await app.waitFor("id:quick-translate-dictionary-full-entry-webview", { timeout: 15_000 });
  expect(app.shows("id:quick-translate-dictionary-full-entry-loading")).toBe(false);
});
