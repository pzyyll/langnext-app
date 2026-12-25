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

  await app.type("id:settings-dictionary-local-path-input", "/dicts");
  await app.press("id:settings-dictionary-local-add");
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

  // Browse menu on Windows adds the selected file without a typed path.
  await app.press("id:settings-dictionary-local-browse");
  await app.waitFor("id:settings-dictionary-local-browse-file");
  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitUntil(() => app.shows("id:settings-dictionary-local-source-1"), { timeout: 3000 });
  expect(app.texts().some((text) => text.includes("/picked/one.mdx"))).toBe(true);

  // A read failure is a preview row, not a silent drop.
  await app.type("id:settings-dictionary-local-path-input", "/bad");
  await app.press("id:settings-dictionary-local-add");
  await app.waitUntil(() => app.texts().includes("The file is damaged."), { timeout: 3000 });

  // The preview follows the saved sources.
  await app.type("id:settings-dictionary-local-path-input", "/slow");
  await app.press("id:settings-dictionary-local-add");
  await app.waitUntil(() => app.texts().includes("Slow dictionary"), { timeout: 3000 });
  await app.press("id:settings-dictionary-local-remove-folder-/slow");
  await app.waitUntil(() => app.enabled("id:settings-dictionary-local-add"));
  expect(app.texts()).not.toContain("Slow dictionary");
  await app.type("id:settings-dictionary-local-path-input", "/fast");
  await app.press("id:settings-dictionary-local-add");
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

test("local dictionary settings: macOS offers the native picker too", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "macos",
    storage: { "settings.language": "en" },
  });

  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");

  await app.press("id:settings-dictionary-local-browse");
  await app.waitFor("id:settings-dictionary-local-browse-file");
  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitUntil(() => app.texts().some((text) => text.includes("/picked/one.mdx")), {
    timeout: 3000,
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

  await app.type("id:settings-dictionary-local-path-input", "/scripted/dicts");
  await app.press("id:settings-dictionary-local-add");
  await app.waitFor("id:settings-dictionary-local-script-dialog");
  expect(app.texts()).toContain("This dictionary runs scripts");
  expect(app.texts()).toContain("Demo dictionary");
  // Nothing is added until the risk is acknowledged.
  expect(app.shows("id:settings-dictionary-local-source-0")).toBe(false);

  await app.press("id:settings-dictionary-local-script-cancel");
  await app.waitUntil(() => !app.shows("id:settings-dictionary-local-script-dialog"));
  expect(app.shows("id:settings-dictionary-local-source-0")).toBe(false);

  await app.press("id:settings-dictionary-local-add");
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
  await app.press("id:settings-dictionary-local-add");
  expect(app.texts()).toContain("Enter a path.");
  const input = app.layout("id:settings-dictionary-local-path-input")!;
  const error = app.layout("id:settings-dictionary-local-error")!;
  const card = app.layout("id:settings-dictionary-local-import")!;
  const recursive = app.layout("id:settings-dictionary-local-recursive")!;
  expect(error.y).toBeGreaterThanOrEqual(input.y + input.height);
  expect(error.y).toBeLessThan(recursive.y);
  expect(error.x).toBeGreaterThanOrEqual(card.x);
  expect(error.x + error.width).toBeLessThanOrEqual(card.x + card.width);
  expect(error.y + error.height).toBeLessThanOrEqual(card.y + card.height);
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

  await app.press("id:settings-dictionary-local-browse");
  await app.waitFor("id:settings-dictionary-local-browse-file");
  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitUntil(() => !app.enabled("id:settings-dictionary-local-browse"), {
    timeout: 1000,
  });
  expect(app.texts()).toContain("Opening…");

  await app.waitUntil(() => app.enabled("id:settings-dictionary-local-browse"), {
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

  await app.type("id:settings-dictionary-local-path-input", "/toomany");
  await app.press("id:settings-dictionary-local-add");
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
  await app.press("id:settings-dictionary-local-browse");
  await app.waitFor("id:settings-dictionary-local-browse-file");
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

test("local dictionary settings: unified import card adapts cleanly across wide and narrow panes", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("Demo dictionary");
  const card = () => app.layout("id:settings-dictionary-local-import")!;
  const pathField = () => app.layout("id:settings-dictionary-local-path-input")!;
  expect(app.texts()).toContain("1 dictionary");
  expect(pathField().x).toBeGreaterThanOrEqual(card().x);
  expect(pathField().x + pathField().width).toBeLessThanOrEqual(card().x + card().width);
  expect(pathField().y + pathField().height).toBeLessThan(card().y + card().height);

  await app.setViewport(460, VIEWPORT.height);
  await app.waitUntil(() => card().width <= 460);
  expect(pathField().x).toBeGreaterThanOrEqual(card().x);
  expect(pathField().x + pathField().width).toBeLessThanOrEqual(card().x + card().width);
  expect(pathField().y + pathField().height).toBeLessThan(card().y + card().height);
});

test("local dictionary settings: smart path input classifies folders, quoted MDX files, and rejects unsupported files", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");

  await app.type("id:settings-dictionary-local-path-input", "/dicts");
  await app.press("id:settings-dictionary-local-add");
  await app.waitFor("Demo dictionary");

  await app.type("id:settings-dictionary-local-path-input", '"/picked/one.mdx"');
  await app.press("id:settings-dictionary-local-add");
  await app.waitFor("Bilingual dictionary");

  expect(storageChannels(app).channels.local.config).toMatchObject({
    directories: ["/dicts"],
    files: ["/picked/one.mdx"],
  });

  await app.type("id:settings-dictionary-local-path-input", "/notes/readme.txt");
  await app.press("id:settings-dictionary-local-add");
  await app.waitFor("Only folders and MDX files are supported.");
  expect(storageChannels(app).channels.local.config).toMatchObject({
    directories: ["/dicts"],
    files: ["/picked/one.mdx"],
  });
});

test("local dictionary settings: browse menu adds both folders and MDX files", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");

  await app.press("id:settings-dictionary-local-browse");
  await app.waitFor("id:settings-dictionary-local-browse-folder");
  await app.press("id:settings-dictionary-local-browse-folder");
  await app.waitFor("Demo dictionary");
  await app.waitUntil(() => app.enabled("id:settings-dictionary-local-browse"));

  await app.press("id:settings-dictionary-local-browse");
  await app.waitFor("id:settings-dictionary-local-browse-file");
  await app.press("id:settings-dictionary-local-browse-file");
  await app.waitFor("Bilingual dictionary");

  expect(storageChannels(app).channels.local.config).toMatchObject({
    directories: ["/picked/folder"],
    files: ["/picked/one.mdx"],
  });
});

test("local dictionary settings: drag-and-drop imports mixed folders and MDX files and rejects unsupported drops", async () => {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.press("id:settings-local-add");
  await app.waitFor("id:settings-local-add-dialog");
  await app.press("id:settings-local-option-local");
  await app.waitFor("id:settings-local-detail-card");

  await app.dropFiles("id:settings-dictionary-local-import", [
    "file:///dicts",
    "file:///picked/one.mdx",
    "file:///notes/readme.txt",
  ]);
  await app.waitFor("Demo dictionary");
  await app.waitFor("Bilingual dictionary");
  expect(storageChannels(app).channels.local.config).toMatchObject({
    directories: ["/dicts"],
    files: ["/picked/one.mdx"],
  });

  await app.dropFiles("id:settings-dictionary-local-import", ["file:///notes/readme.txt"]);
  await app.waitFor("Only folders and MDX files are supported.");
});

test("local dictionary settings: uses a same-name PNG as the dictionary icon", async () => {
  const initial = seededLocalStorage({ "__test.cover": "yes" });
  const record = JSON.parse(initial[LOCAL_DICTIONARY_TEST_STORAGE_KEY]!) as {
    channels: { local: { config: { recursive?: boolean } } };
  };
  record.channels.local.config.recursive = true;
  initial[LOCAL_DICTIONARY_TEST_STORAGE_KEY] = JSON.stringify(record);
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: initial,
  });
  const nested = "id:settings-dictionary-local-cover-/dicts/subfolder/nested.mdx";
  await app.press("id:settings-local-open-local");
  await app.waitFor("Nested dictionary");
  await app.waitFor(nested);
  expect(app.shows("id:settings-dictionary-local-cover-/dicts")).toBe(false);
  const mark = app.layout("id:settings-dictionary-local-mark-/dicts/subfolder/nested.mdx")!;
  const image = app.layout(nested)!;
  expect(image.x).toBe(mark.x);
  expect(image.y).toBe(mark.y);
  expect(image.width).toBe(mark.width);
  expect(image.height).toBe(mark.height);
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
  // The progress state belongs with the preview heading, above the dictionary rows.
  const header = app.layout("id:settings-dictionary-local-preview-header")!;
  const status = app.layout("id:settings-dictionary-local-index-status")!;
  expect(status.y).toBeGreaterThanOrEqual(header.y);
  expect(status.y + status.height).toBeLessThanOrEqual(header.y + header.height);
  await app.waitFor("Demo dictionary");
  expect(status.y).toBeLessThan(app.layout("id:settings-dictionary-local-source-0")!.y);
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
  await app.type("id:settings-dictionary-local-path-input", "/missing");
  await app.press("id:settings-dictionary-local-add");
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
  const header = app.layout("id:settings-dictionary-local-preview-header")!;
  const failed = app.layout("id:settings-dictionary-local-index-failed")!;
  expect(failed.y).toBeGreaterThanOrEqual(header.y);
  expect(failed.y + failed.height).toBeLessThanOrEqual(header.y + header.height);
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

test("local dictionary settings: opens the dictionary folder for a folder or an MDX file", async () => {
  const opened: string[] = [];
  const storage = seededLocalStorage();
  const record = JSON.parse(storage[LOCAL_DICTIONARY_TEST_STORAGE_KEY]);
  record.channels.local.config.files = ["/picked/one.mdx"];
  storage[LOCAL_DICTIONARY_TEST_STORAGE_KEY] = JSON.stringify(record);

  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage,
    modules: {
      "langnext-native": {
        "AppPathsNative.openFolder": (path: string) => {
          opened.push(path);
          return true;
        },
      },
    },
  });
  await app.press("id:settings-local-open-local");
  await app.waitFor("id:settings-dictionary-local-open-folder-/dicts");
  const openFolder = app.layout("id:settings-dictionary-local-open-folder-/dicts")!;
  const removeFolder = app.layout("id:settings-dictionary-local-remove-folder-/dicts")!;
  expect(openFolder.x + openFolder.width).toBeLessThanOrEqual(removeFolder.x);
  expect(app.texts()).toContain("Open folder");

  await app.press("id:settings-dictionary-local-open-folder-/dicts");
  await app.waitUntil(() => opened.includes("/dicts"));
  expect(app.shows("id:settings-dictionary-local-error")).toBe(false);

  await app.press("id:settings-dictionary-local-open-file-/picked/one.mdx");
  await app.waitUntil(() => opened.includes("/picked"));

  const failed = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "windows",
    storage: seededLocalStorage(),
    modules: {
      "langnext-native": { "AppPathsNative.openFolder": () => false },
    },
  });
  await failed.press("id:settings-local-open-local");
  await failed.waitFor("id:settings-dictionary-local-open-folder-/dicts");
  await failed.press("id:settings-dictionary-local-open-folder-/dicts");
  await failed.waitFor("id:settings-dictionary-local-error");
  expect(failed.texts()).toContain("Could not open this dictionary folder.");

  // Finder opens the folder too, so macOS keeps the action.
  const mac = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: "macos",
    storage: seededLocalStorage(),
    modules: {
      "langnext-native": { "AppPathsNative.openFolder": () => true },
    },
  });
  await mac.press("id:settings-local-open-local");
  await mac.waitFor("id:settings-dictionary-local-import");
  expect(mac.shows("id:settings-dictionary-local-open-folder-/dicts")).toBe(true);
  expect(mac.shows("id:settings-dictionary-local-remove-folder-/dicts")).toBe(true);
});
