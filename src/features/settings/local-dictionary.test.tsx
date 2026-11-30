import { expect, open, test } from "nsh/test";
import { LOCAL_DICTIONARY_TEST_STORAGE_KEY } from "./__tests__/local-dictionary-app";

const APP_ENTRY = "./__tests__/local-dictionary-app.tsx";
const VIEWPORT = { width: 900, height: 760 };

function storageChannels(app: { storage: () => Record<string, string> }) {
  const raw = app.storage()[LOCAL_DICTIONARY_TEST_STORAGE_KEY];
  return raw ? JSON.parse(raw) : null;
}

test("local dictionary settings: adds, previews, removes, and persists sources", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });

  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");
  expect(app.enabled("id:settings-local-save")).toBe(false);

  await app.type("id:settings-dictionary-local-folder-input", "/dicts");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.texts().some((text) => text.includes("7 entries")), {
    timeout: 3000,
  });
  expect(app.texts()).toContain("Demo dictionary");
  expect(app.texts().some((text) => text.includes("resources"))).toBe(true);
  expect(app.enabled("id:settings-local-save")).toBe(true);

  // Browse on Windows adds the selected file without a typed path.
  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitUntil(() => app.shows("id:settings-dictionary-local-source-1"), { timeout: 3000 });
  expect(app.texts().some((text) => text.includes("/picked/one.mdx"))).toBe(true);

  // A read failure is a preview row, not a silent drop.
  await app.type("id:settings-dictionary-local-folder-input", "/bad");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.texts().includes("The file is damaged."), { timeout: 3000 });

  // The preview follows the draft: a removed source disappears and a new one is scanned.
  await app.type("id:settings-dictionary-local-folder-input", "/slow");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.texts().includes("Slow dictionary"), { timeout: 3000 });
  await app.press("id:settings-dictionary-local-remove-folder-/slow");
  await app.waitUntil(() => !app.texts().includes("Slow dictionary"), { timeout: 3000 });
  await app.type("id:settings-dictionary-local-folder-input", "/fast");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.shows("id:settings-dictionary-local-source-3"), { timeout: 3000 });
  expect(app.texts().some((text) => text.includes("Slow dictionary"))).toBe(false);

  // Removing every source disables Save again.
  await app.press("id:settings-dictionary-local-remove-folder-/dicts");
  await app.press("id:settings-dictionary-local-remove-folder-/bad");
  await app.press("id:settings-dictionary-local-remove-folder-/fast");
  await app.press("id:settings-dictionary-local-remove-file-/picked/one.mdx");
  await app.waitUntil(() => !app.enabled("id:settings-local-save"), { timeout: 3000 });

  await app.type("id:settings-dictionary-local-folder-input", "/dicts");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.enabled("id:settings-local-save"), { timeout: 3000 });
  await app.press("id:settings-local-save");
  await app.waitUntil(() => storageChannels(app)?.channels?.local !== undefined, { timeout: 3000 });

  expect(storageChannels(app)).toMatchObject({
    version: 1,
    order: ["local"],
    channels: {
      local: {
        enabled: true,
        configured: true,
        config: { directories: ["/dicts"], files: [] },
      },
    },
  });
});

test("local dictionary settings: an empty draft cannot be saved", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");
  expect(app.enabled("id:settings-local-save")).toBe(false);
  await app.press("id:settings-dictionary-local-add-folder");
  expect(app.texts()).toContain("Enter a path.");
  expect(app.enabled("id:settings-local-save")).toBe(false);
});

test("local dictionary settings: Browse is disabled and labelled while its picker is open", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });

  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");

  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitUntil(() => !app.enabled("id:settings-dictionary-local-browse-file"), {
    timeout: 1000,
  });
  expect(app.texts()).toContain("Opening…");

  await app.waitUntil(() => app.enabled("id:settings-dictionary-local-browse-file"), {
    timeout: 3000,
  });
  expect(app.texts()).toContain("/picked/one.mdx");
  expect(app.shows("id:settings-dictionary-local-error")).toBe(false);
});

test("local dictionary settings: a dictionary with too many entries explains the entry limit", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });

  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");

  await app.type("id:settings-dictionary-local-folder-input", "/toomany");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(
    () => app.texts().includes("The dictionary has too many entries for this version."),
    { timeout: 3000 },
  );
});
