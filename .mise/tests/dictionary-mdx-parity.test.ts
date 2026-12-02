import { expect, open, test } from "nsh/test";

const APP = "../../src/features/quick-translate/__tests__/dictionary-mdx-parity-app.tsx";

async function openEntry(entry: string) {
  const app = await open(APP, {
    width: 900,
    height: 900,
    platform: "windows",
    storage: { "settings.language": "en", "__test.entry": entry },
  });
  await app.waitFor("id:parity-status", { timeout: 15_000 });
  await waitForText(app, "ready");
  return app;
}

async function waitForText(app: Awaited<ReturnType<typeof open>>, text: string, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (app.texts().includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`never showed ${text}; saw ${app.texts().join(" | ")}`);
}

test("entry-navigation: a fragment link scrolls the outer drawer", async () => {
  const app = await openEntry("start-local");
  await waitForText(app, "deep");
  expect(app.texts()).toContain("start-local");
  expect(app.texts()).toContain("Navigation Test Dictionary");
});

test("entry-navigation: a cross-entry anchor scrolls after the target loads", async () => {
  const app = await openEntry("start-entry");
  await waitForText(app, "long");
  await waitForText(app, "deep");
  expect(app.texts()).toContain("Navigation Test Dictionary");
});

test("entry-navigation: entry scheme without a key stays in the entry", async () => {
  const app = await openEntry("start-entry-fragment");
  await waitForText(app, "deep");
  expect(app.texts()).toContain("start-entry-fragment");
});

test("entry-navigation: a script-created entry link follows", async () => {
  const app = await openEntry("start-dynamic");
  await waitForText(app, "long");
  await waitForText(app, "deep");
});

test("entry-navigation: bword uses an enabled local source", async () => {
  const app = await openEntry("start-bword");
  await waitForText(app, "Navigation Other Dictionary");
  expect(app.texts()).toContain("cross");
});

test("entry-navigation: a missing target leaves the entry in place", async () => {
  const app = await openEntry("start-missing");
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(app.texts()).toContain("start-missing");
  expect(app.texts()).not.toContain("Navigation Other Dictionary");
});

test("entry-navigation: back restores the source and position", async () => {
  const app = await openEntry("start-local-cross");
  await waitForText(app, "Navigation Other Dictionary", 20_000);
  await app.press("id:quick-translate-dictionary-drawer-back");
  await waitForText(app, "restored");
  expect(app.texts()).toContain("start-local-cross");
  expect(app.texts()).toContain("Navigation Test Dictionary");
});
