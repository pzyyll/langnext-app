import { expect, open, test } from "nsh/test";
import { LOCAL_DICTIONARY_TEST_STORAGE_KEY } from "./__tests__/local-dictionary-app";

const APP_ENTRY = "./__tests__/local-dictionary-app.tsx";
const VIEWPORT = { width: 900, height: 1000 };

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

test("local dictionary settings: a dictionary with scripts asks before it is imported", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");

  await app.type("id:settings-dictionary-local-folder-input", "/scripted/dicts");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitFor("id:settings-dictionary-local-script-dialog");
  expect(app.texts()).toContain("This dictionary runs scripts");
  expect(app.texts()).toContain("Demo dictionary");
  // Nothing is added until the risk is acknowledged.
  expect(app.shows("id:settings-dictionary-local-source-0")).toBe(false);

  await app.press("id:settings-dictionary-local-script-cancel");
  await app.waitUntil(() => !app.shows("id:settings-dictionary-local-script-dialog"));
  expect(app.shows("id:settings-dictionary-local-source-0")).toBe(false);

  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitFor("id:settings-dictionary-local-script-dialog");
  await app.press("id:settings-dictionary-local-script-continue");
  await app.waitUntil(() => app.shows("id:settings-dictionary-local-source-0"), { timeout: 3000 });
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
  expect(app.texts()).toContain("one.mdx");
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

function seededLocalStorage(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "settings.language": "en",
    [LOCAL_DICTIONARY_TEST_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["local"],
      channels: {
        local: {
          enabled: true,
          configured: true,
          credentialRef: null,
          config: { directories: ["/dicts"], files: [] },
        },
      },
    }),
    ...extra,
  };
}

test("local dictionary settings: filters scanned dictionaries by path without changing the draft", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");
  const saved = storageChannels(app);

  await app.type("id:settings-dictionary-local-search", "no match");
  await app.waitFor("No matching dictionaries.");
  expect(app.texts()).not.toContain("Demo dictionary");
  expect(app.texts()).toContain("/dicts");

  await app.press("role:button[Clear input]");
  await app.waitFor("Demo dictionary");
  await app.type("id:settings-dictionary-local-search", "/DICTS");
  expect(app.texts()).toContain("Demo dictionary");
  expect(storageChannels(app)).toEqual(saved);
});

test("local dictionary settings: sorts by entry count and restores scan order", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");
  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitFor("Bilingual dictionary");

  const titles = () =>
    app.texts().filter((text) => text === "Demo dictionary" || text === "Bilingual dictionary");
  expect(titles()).toEqual(["Demo dictionary", "Bilingual dictionary"]);

  await app.press("id:settings-dictionary-local-sort");
  await app.press("role:option[By entry count]");
  expect(titles()).toEqual(["Bilingual dictionary", "Demo dictionary"]);

  await app.press("id:settings-dictionary-local-sort");
  await app.press("role:option[Scan order]");
  expect(titles()).toEqual(["Demo dictionary", "Bilingual dictionary"]);
});

test("local dictionary settings: separates import folders and files on wide and narrow panes", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");
  const folders = () => app.layout("id:settings-dictionary-local-import-folder")!;
  const files = () => app.layout("id:settings-dictionary-local-import-file")!;
  expect(folders().y).toBe(files().y);
  expect(files().x).toBeGreaterThan(folders().x + folders().width);
  expect(app.texts()).toContain("1 dictionary");

  await app.setViewport(460, VIEWPORT.height);
  await app.waitUntil(() => folders().x === files().x);
  expect(files().y).toBeGreaterThan(folders().y + folders().height);
  const pathField = app.layout("id:settings-dictionary-local-folder-input")!;
  expect(pathField.y + pathField.height).toBeLessThan(folders().y + folders().height);
});

test("local dictionary settings: includes subfolders only when enabled and saves the choice", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
  });
  const details = "id:settings-local-open-local";
  const recursive = "role:switch[Include subfolders]";
  await app.press(details);
  await app.waitFor("Demo dictionary");
  expect(app.accessibility(recursive)?.checked).toBe("false");
  expect(app.texts()).not.toContain("Nested dictionary");

  await app.press(recursive);
  await app.waitFor("Nested dictionary");
  expect(storageChannels(app)?.channels.local.config.recursive).toBeUndefined();

  await app.press("id:settings-local-save");
  await app.waitUntil(() => storageChannels(app)?.channels.local.config.recursive === true);

  const reopened = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: app.storage(),
  });
  await reopened.press(details);
  await reopened.waitFor("Nested dictionary");
  expect(reopened.accessibility(recursive)?.checked).toBe("true");
  await reopened.press(recursive);
  await reopened.waitUntil(() => !reopened.texts().includes("Nested dictionary"));
  expect(reopened.texts()).toContain("Demo dictionary");
  await reopened.press("id:settings-local-save");
  await reopened.waitUntil(
    () => storageChannels(reopened)?.channels.local.config.recursive !== true,
  );
});

test("local dictionary settings: asks before including scripted dictionaries from subfolders", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    reducedMotion: true,
    storage: seededLocalStorage({ "__test.nestedScripts": "yes" }),
  });
  const recursive = "role:switch[Include subfolders]";
  const dialog = "id:settings-dictionary-local-script-dialog";
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");

  await app.press(recursive);
  await app.waitFor(dialog);
  expect(app.texts()).toContain("Nested dictionary");
  await app.press("id:settings-dictionary-local-script-cancel");
  await app.waitUntil(() => !app.shows(dialog));
  expect(app.accessibility(recursive)?.checked).toBe("false");
  expect(app.texts()).not.toContain("Nested dictionary");

  await app.press(recursive);
  await app.waitFor(dialog);
  await app.press("id:settings-dictionary-local-script-continue");
  await app.waitUntil(() => !app.shows(dialog));
  await app.waitFor("Nested dictionary");
  expect(app.accessibility(recursive)?.checked).toBe("true");
});

test("local dictionary settings: a source switch disables that dictionary", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("id:settings-dictionary-local-enabled-0");
  await app.press("id:settings-dictionary-local-enabled-0");
  await app.waitUntil(() => app.enabled("id:settings-local-save"), { timeout: 3000 });
  await app.press("id:settings-local-save");
  await app.waitUntil(
    () => storageChannels(app)?.channels?.local?.config?.disabled?.includes("/dicts") === true,
    { timeout: 3000 },
  );
});

test("local dictionary settings: shows and clears the index status", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage({ "__test.indexStatus": "importing" }),
  });

  await app.press("id:settings-local-open-local");
  await app.waitFor("id:settings-local-detail-card");
  await app.waitFor("id:settings-dictionary-local-index-status");
  await app.waitUntil(() => !app.shows("id:settings-dictionary-local-index-status"), {
    timeout: 4000,
  });
});

test("local dictionary settings: shows Indexed after a new source finishes indexing", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage({ "__test.indexStatus": "pending" }),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");
  expect(app.texts()).not.toContain("Indexed");
  await app.waitFor("Indexed", { timeout: 3000 });
});

test("local dictionary settings: an unreadable folder does not hide other dictionaries", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");
  await app.type("id:settings-dictionary-local-folder-input", "/missing");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitFor("Could not open the file.");
  expect(app.texts()).toContain("Demo dictionary");
});

test("local dictionary settings: a failed index explains the fallback", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage({ "__test.indexStatus": "failed" }),
  });

  await app.press("id:settings-local-open-local");
  await app.waitFor("id:settings-local-detail-card");
  await app.waitFor("id:settings-dictionary-local-index-failed");
  expect(app.texts()).toContain("Some sources could not be indexed. The dictionaries still work.");
  expect(app.shows("id:settings-local-save")).toBe(true);
});

test("local dictionary settings: indexing waits for the source preview", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage({
      "__test.indexStatus": "importing",
      "__test.scanDelay": "2000",
    }),
  });

  await app.press("id:settings-local-open-local");
  await app.waitFor("id:settings-local-detail-card");
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(app.storage()["__test.indexCalls"]).toBeUndefined();
  await app.waitUntil(() => app.storage()["__test.indexCalls"] === "1", { timeout: 5000 });
});
