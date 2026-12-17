import { expect, open, test } from "nsh/test";

test("html drawer: a local hit opens the read-only HTML entry", async () => {
  const app = await open(
    "../../tests/features/quick-translate/__tests__/dictionary-html-drawer-app.tsx",
    {
      width: 900,
      height: 900,
      platform: "windows",
    },
  );
  await app.waitFor("id:html-drawer-status", { timeout: 15_000 });
  expect(app.texts()).toContain("ready");
  await app.waitFor("id:quick-translate-dictionary-drawer-source", { timeout: 20_000 });
  expect(app.texts()).toContain("Langnext Test Dictionary");
  await app.waitFor("id:quick-translate-dictionary-full-entry-webview", { timeout: 20_000 });
  expect(app.shows("id:quick-translate-dictionary-drawer-entry")).toBe(false);
});
