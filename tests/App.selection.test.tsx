import { expect, open, test } from "nsh/test";

// The surface is declarative: no window exists until a capture asks for one.
test("shell: no selection surface is up until a capture asks for one", async () => {
  const app = await open("../App.tsx", {
    width: 1040,
    height: 720,
    platform: "macos",
    storage: { "settings.language": "en" },
  });
  // Launch opens the documents page, so the shell is up before this page shows.
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.texts().some((line) => line.includes("Drag to select"))).toBe(false);
});
