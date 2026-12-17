import { expect, open, test } from "nsh/test";

// Run with --target windows: this exercises the real native index and SQLite.
test("native dictionary index builds, reports ready, and serves a lookup", async () => {
  const app = await open("../../tests/features/settings/__tests__/dictionary-index-app.tsx", {
    width: 900,
    height: 600,
    platform: "windows",
  });
  await app.waitUntil(() => !app.texts().includes("loading"), { timeout: 30_000 });
  const text = app.texts().join("|");
  expect(text).toContain('"state":"ready"');
  expect(text).toContain('"term":"css"');
  expect(text).toContain('"indexPending":false');
  expect(text).toContain("green");
});
