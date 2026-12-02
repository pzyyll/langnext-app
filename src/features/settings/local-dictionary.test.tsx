import { expect, open, test } from "nsh/test";
import { LOCAL_DICTIONARY_TEST_STORAGE_KEY } from "./__tests__/local-dictionary-app";

const APP_ENTRY = "./__tests__/local-dictionary-app.tsx";
const VIEWPORT = { width: 900, height: 1000 };

function storageChannels(app: { storage: () => Record<string, string> }) {
  const raw = app.storage()[LOCAL_DICTIONARY_TEST_STORAGE_KEY];
  return raw ? JSON.parse(raw) : null;
}

test("local dictionary settings: shows no Save button and keeps the previous setting on a write failure", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === LOCAL_DICTIONARY_TEST_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");
  expect(app.shows("id:settings-local-save")).toBe(false);
  await app.press("id:settings-dictionary-local-remove-folder-/dicts");
  await app.waitFor("id:settings-local-error");
  expect(app.texts()).toContain("Demo dictionary");
  expect(storageChannels(app).channels.local.config.directories).toEqual(["/dicts"]);
});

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
  expect(app.shows("id:settings-local-save")).toBe(false);

  await app.type("id:settings-dictionary-local-folder-input", "/dicts");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.texts().some((text) => text.includes("7 entries")), {
    timeout: 3000,
  });
  expect(app.texts()).toContain("Demo dictionary");
  expect(app.texts().some((text) => text.includes("resources"))).toBe(true);
  expect(storageChannels(app).channels.local).toMatchObject({
    enabled: true,
    configured: true,
    config: { directories: ["/dicts"] },
  });

  // Browse on Windows adds the selected file without a typed path.
  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitUntil(() => app.shows("id:settings-dictionary-local-source-1"), { timeout: 3000 });
  expect(app.texts().some((text) => text.includes("/picked/one.mdx"))).toBe(true);

  // A read failure is a preview row, not a silent drop.
  await app.type("id:settings-dictionary-local-folder-input", "/bad");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.texts().includes("The file is damaged."), { timeout: 3000 });

  // The preview follows the saved sources.
  await app.type("id:settings-dictionary-local-folder-input", "/slow");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.texts().includes("Slow dictionary"), { timeout: 3000 });
  await app.press("id:settings-dictionary-local-remove-folder-/slow");
  await app.waitUntil(() => app.enabled("id:settings-dictionary-local-add-folder"));
  expect(app.texts()).not.toContain("Slow dictionary");
  await app.type("id:settings-dictionary-local-folder-input", "/fast");
  await app.press("id:settings-dictionary-local-add-folder");
  await app.waitUntil(() => app.shows("id:settings-dictionary-local-source-3"), { timeout: 3000 });
  expect(app.texts().some((text) => text.includes("Slow dictionary"))).toBe(false);

  // The last removal also saves; reopening would not restore the sources.
  for (const source of ["folder-/dicts", "folder-/bad", "folder-/fast", "file-/picked/one.mdx"]) {
    const remove = `id:settings-dictionary-local-remove-${source}`;
    await app.waitUntil(() => app.enabled(remove));
    await app.press(remove);
  }
  await app.waitFor("Add a folder or an MDX file.");

  expect(storageChannels(app)).toMatchObject({
    version: 1,
    order: ["local"],
    channels: {
      local: {
        enabled: false,
        configured: false,
        config: { directories: [], files: [] },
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

test("local dictionary settings: rejects an empty import path", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");
  await app.press("id:settings-dictionary-local-add-folder");
  expect(app.texts()).toContain("Enter a path.");
  expect(storageChannels(app).channels.local.config.directories).toEqual([]);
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

test("local dictionary settings: sorts by entry count and restores lookup priority", async () => {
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
  expect(titles()).toEqual(["Bilingual dictionary", "Demo dictionary"]);

  await app.press("id:settings-dictionary-local-sort");
  await app.press("role:option[By entry count]");
  expect(titles()).toEqual(["Demo dictionary", "Bilingual dictionary"]);
  expect(app.shows("role:button[Reorder Demo dictionary]")).toBe(false);

  await app.press("id:settings-dictionary-local-sort");
  await app.press("role:option[Lookup priority]");
  expect(titles()).toEqual(["Bilingual dictionary", "Demo dictionary"]);
});

test("local dictionary settings: drags a dictionary up, keeps its lookup priority after reopening, and reorders by keyboard", async () => {
  const initial = seededLocalStorage();
  const record = JSON.parse(initial[LOCAL_DICTIONARY_TEST_STORAGE_KEY]!);
  record.channels.local.config.recursive = true;
  initial[LOCAL_DICTIONARY_TEST_STORAGE_KEY] = JSON.stringify(record);
  const options = { ...VIEWPORT, platform: "windows" as const };
  const local = "id:settings-local-open-local";
  const second = "id:settings-dictionary-local-source-1";
  const order = ["/dicts/subfolder/nested.mdx", "/dicts"];
  const app = await open(APP_ENTRY, { ...options, storage: initial });
  await app.press(local);
  await app.waitFor(second);
  const firstY = app.layout("id:settings-dictionary-local-source-0")!.y;
  await app.drag(second, { y: firstY - app.layout(second)!.y });
  await app.waitUntil(
    () =>
      JSON.stringify(storageChannels(app).channels.local.config.priority) === JSON.stringify(order),
  );

  // The Linux headless host routes raw keys to the focused grip, as the desktop host does.
  const reopened = await open(APP_ENTRY, { ...options, platform: "linux", storage: app.storage() });
  await reopened.press(local);
  await reopened.waitFor(second);
  expect(reopened.layout(second)!.y).toBeLessThan(
    reopened.layout("id:settings-dictionary-local-source-0")!.y,
  );
  await reopened.press("role:button[Reorder Nested dictionary]");
  await reopened.keyboard.press("arrowdown");
  await reopened.waitUntil(
    () => storageChannels(reopened).channels.local.config.priority[0] === "/dicts",
  );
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
  expect(storageChannels(app).channels.local.config.recursive).toBe(true);

  const reopened = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: app.storage(),
  });
  await reopened.press(details);
  await reopened.waitFor("Nested dictionary");
  expect(reopened.accessibility(recursive)?.checked).toBe("true");
  await reopened.press(recursive);
  await reopened.waitUntil(
    () => storageChannels(reopened).channels.local.config.recursive === false,
  );
  await reopened.waitFor("Demo dictionary");
  expect(reopened.texts()).not.toContain("Nested dictionary");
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
  await app.waitUntil(
    () => storageChannels(app)?.channels?.local?.config?.disabled?.includes("/dicts") === true,
    { timeout: 3000 },
  );
});

test("local dictionary settings: reopening keeps the list visible while checking for changes", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage({
      "__test.scanDelay": "550",
      "__test.changeOnRescan": "yes",
    }),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Checking sources…");
  await app.waitFor("Demo dictionary");
  await app.press("id:settings-local-back");
  await app.press("id:settings-local-open-local");
  expect(app.texts()).toContain("Demo dictionary");
  expect(app.texts()).not.toContain("Checking sources…");
  expect(app.enabled("id:settings-dictionary-local-enabled-0")).toBe(true);
  await app.waitFor("Updated dictionary");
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
  expect(app.shows("id:settings-local-save")).toBe(false);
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
