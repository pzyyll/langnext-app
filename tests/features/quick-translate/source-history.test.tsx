import { expect, open, test } from "nsh/test";

const HARNESS = "./__tests__/popup-harness.tsx";
const MODE_KEY = "__test.qt.popupMode";
const viewport = { width: 520, height: 520, platform: "windows" as const };
const source = "id:quick-translate-source";

test("quick source history: undo and redo shortcuts edit the draft and clearing stays undoable", async () => {
  const app = await open(HARNESS, {
    ...viewport,
    clock: {},
    storage: { [MODE_KEY]: "source-history" },
  });
  await app.waitFor(source);

  await app.type(source, "draft");
  expect(app.texts()).toContain("draft");

  await app.keyboard.press("mod+z");
  await app.waitUntil(() => !app.texts().includes("draft"));
  expect(app.shows(source)).toBe(true);

  await app.keyboard.press("mod+y");
  await app.waitUntil(() => app.texts().includes("draft"));
  expect(app.texts()).toContain("draft");

  await app.keyboard.press("mod+z");
  await app.waitUntil(() => !app.texts().includes("draft"));
  await app.keyboard.press("shift+mod+z");
  await app.waitUntil(() => app.texts().includes("draft"));

  await app.clock!.runFor(600);
  await app.press("id:quick-translate-clear");
  await app.waitUntil(() => !app.texts().includes("draft"));
  expect(app.shows(source)).toBe(true);

  await app.keyboard.press("mod+z");
  await app.waitUntil(() => app.texts().includes("draft"));
  expect(app.texts()).toContain("draft");
});

test("quick source history: an OCR delivery collapses the source into a preview", async () => {
  const app = await open(HARNESS, {
    ...viewport,
    clock: {},
    storage: { [MODE_KEY]: "source-history" },
  });
  await app.waitFor(source);

  await app.type(source, "Old draft");
  await app.press("id:harness-deliver-ocr");
  await app.waitFor("id:quick-translate-source-preview");

  expect(app.shows(source)).toBe(false);
  expect(app.texts()).toContain("Captured sentence");
  expect(app.texts()).not.toContain("Old draft");
});

test("quick source history: new deliveries clear old undo steps and keep focus for editing", async () => {
  const app = await open(HARNESS, {
    ...viewport,
    clock: {},
    storage: { [MODE_KEY]: "source-history" },
  });
  await app.waitFor(source);

  await app.type(source, "Old draft");
  expect(app.texts()).toContain("Old draft");
  await app.press("id:harness-deliver-ocr");
  await app.waitFor("id:quick-translate-source-preview");
  expect(app.shows(source)).toBe(false);
  expect(app.texts()).toContain("Captured sentence");
  expect(app.texts()).not.toContain("Old draft");

  // Expanding the delivered preview returns focus to the editor and keeps a fresh baseline.
  await app.press("id:quick-translate-source-preview");
  await app.waitFor(source);

  // The new translation is the baseline: undo and redo cannot reach the old draft.
  await app.keyboard.press("mod+z");
  await app.wait(50);
  expect(app.texts()).toContain("Captured sentence");
  expect(app.texts()).not.toContain("Old draft");
  await app.keyboard.press("mod+y");
  await app.wait(50);
  expect(app.texts()).toContain("Captured sentence");

  // Edits to the expanded editor are undoable.
  await app.keyboard.press("x");
  await app.waitUntil(() => app.texts().includes("Captured sentencex"));
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => !app.texts().includes("Captured sentencex"));
  expect(app.texts()).toContain("Captured sentence");
  await app.keyboard.press("mod+y");
  await app.waitUntil(() => app.texts().includes("Captured sentencex"));

  // A delivered clipboard translation also gets a fresh history after expanding its preview.
  await app.press("id:harness-deliver-clipboard");
  await app.waitFor("id:quick-translate-source-preview");
  expect(app.texts()).toContain("Incoming clipboard");
  await app.keyboard.press("mod+z");
  await app.wait(50);
  expect(app.texts()).toContain("Incoming clipboard");
  expect(app.texts()).not.toContain("Captured sentencex");

  await app.press("id:quick-translate-source-preview");
  await app.waitFor(source);
  await app.type(source, "!");
  await app.waitUntil(() => app.texts().includes("Incoming clipboard!"));
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => !app.texts().includes("Incoming clipboard!"));
  expect(app.texts()).toContain("Incoming clipboard");
  await app.keyboard.press("mod+z");
  await app.wait(50);
  expect(app.texts()).toContain("Incoming clipboard");
  expect(app.texts()).not.toContain("Captured sentencex");
});
