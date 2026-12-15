import { expect, open, test } from "nsh/test";
import { appInfo } from "nsh";
import { IMAGE_HISTORY_STORAGE_KEY } from "../src/features/image-translation/history";
import { deepLCredentialStorageKey, PRESETS_STORAGE_KEY } from "../src/features/presets/store";

const viewport = { width: 1040, height: 720, platform: "windows" as const };
const transparencySwitch = "role:switch[Transparent title bar]";
const transparencyKey = "settings.transparency";

test("orders the sidebar as documents, images, integrations, then settings", async () => {
  const app = await open("../App.tsx", viewport);
  const documents = app.layout("id:nav-document-translation")!;
  const images = app.layout("id:nav-image-translation")!;
  const integrations = app.layout("id:nav-integrations")!;
  const settings = app.layout("id:nav-settings")!;

  expect(documents.y).toBeLessThan(images.y);
  expect(images.y).toBeLessThan(integrations.y);
  expect(integrations.y).toBeLessThan(settings.y);
});

test("opens the first sidebar destination and switches between destinations", async () => {
  const app = await open("../App.tsx", viewport);
  expect(app.shows("id:document-translation-page")).toBe(true);
  expect(app.shows("id:integrations-page")).toBe(false);
  expect(app.texts()).not.toContain("Appearance");

  await app.press("role:button[Settings]");
  expect(app.shows("id:document-translation-page")).toBe(false);
  expect(app.texts()).toContain("Appearance");

  await app.press("role:button[Integrations]");
  expect(app.shows("id:integrations-page")).toBe(true);
  expect(app.shows("id:models-section")).toBe(true);
  expect(app.texts()).not.toContain("Appearance");

  await app.press("role:button[Integrations]");
  expect(app.count("id:integrations-page")).toBe(1);
});

test("opens About from the app menu and closes it with OK", async () => {
  const app = await open("../App.tsx", viewport);
  expect(app.shows("id:about-dialog")).toBe(false);
  expect(app.shows("role:menuitem[About]")).toBe(false);

  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[About]");
  await app.press("role:menuitem[About]");
  await app.waitFor("role:dialog[About Langnext]");
  expect(app.shows("role:menuitem[About]")).toBe(false);
  expect(app.texts()).toContain("Langnext");
  // The version comes from nsh.json, which release-please bumps on every release.
  expect(app.texts()).toContain(`Version ${appInfo().version}`);

  await app.press("role:button[OK]");
  await app.waitUntil(() => !app.shows("id:about-dialog"));
  expect(app.shows("id:document-translation-page")).toBe(true);
});

test("dismisses the app menu and can reopen About after Escape", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    width: 720,
    height: 520,
    colorScheme: "dark",
    reducedMotion: true,
  });
  await app.press("role:button[App menu]");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("role:menuitem[About]"));
  expect(app.shows("id:about-dialog")).toBe(false);

  for (let attempt = 0; attempt < 2; attempt++) {
    await app.press("role:button[App menu]");
    await app.press("role:menuitem[About]");
    await app.waitFor("id:about-dialog");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:about-dialog"));
  }
  expect(app.shows("id:document-translation-page")).toBe(true);
});

test("lists Check for Updates before About and closes the menu when selected", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  expect(app.shows("id:about-dialog")).toBe(false);
  expect(app.shows("role:menuitem[Check for Updates…]")).toBe(false);

  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[Check for Updates…]");
  await app.waitFor("role:menuitem[About]");

  const texts = app.texts();
  const updateIndex = texts.indexOf("Check for Updates…");
  const aboutIndex = texts.indexOf("About");
  expect(updateIndex).toBeGreaterThanOrEqual(0);
  expect(aboutIndex).toBeGreaterThan(updateIndex);

  const updateLayout = app.layout("role:menuitem[Check for Updates…]");
  const aboutLayout = app.layout("role:menuitem[About]");
  expect(updateLayout).not.toBeNull();
  expect(aboutLayout).not.toBeNull();
  expect(updateLayout!.y).toBeLessThan(aboutLayout!.y);

  await app.keyboard.press("escape");
  await app.waitUntil(
    () => !app.shows("role:menuitem[Check for Updates…]") && !app.shows("role:menuitem[About]"),
  );
  expect(app.shows("id:about-dialog")).toBe(false);

  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[Check for Updates…]");
  await app.keyboard.press("arrowdown");
  await app.keyboard.press("enter");
  await app.waitUntil(
    () => !app.shows("role:menuitem[Check for Updates…]") && !app.shows("role:menuitem[About]"),
  );
  expect(app.shows("id:about-dialog")).toBe(false);
  await app.waitFor("id:update-dialog");
  await app.waitFor("id:update-ok-button");
  expect(app.layout("id:update-dialog-header")!.width).toBeLessThanOrEqual(340);
  await app.press("id:update-ok-button");
  await app.waitUntil(() => !app.shows("id:update-dialog"));

  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[Check for Updates…]");
  await app.press("role:menuitem[Check for Updates…]");
  await app.waitUntil(
    () => !app.shows("role:menuitem[Check for Updates…]") && !app.shows("role:menuitem[About]"),
  );
  expect(app.shows("id:about-dialog")).toBe(false);
  await app.waitFor("id:update-dialog");
  await app.waitFor("id:update-ok-button");
  await app.press("id:update-ok-button");
  await app.waitUntil(() => !app.shows("id:update-dialog"));

  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[About]");
  await app.press("role:menuitem[About]");
  await app.waitFor("role:dialog[About Langnext]");
  await app.press("role:button[OK]");
  await app.waitUntil(() => !app.shows("id:about-dialog"));
});

test("supports keyboard selection and Chinese menu order in the app menu", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    locale: "zh-CN",
    storage: { "settings.language": "zh-CN" },
  });
  await app.press("role:button[应用菜单]");
  await app.waitFor("role:menuitem[检查更新…]");
  await app.waitFor("role:menuitem[关于]");

  const texts = app.texts();
  const updateIndex = texts.indexOf("检查更新…");
  const aboutIndex = texts.indexOf("关于");
  expect(updateIndex).toBeGreaterThanOrEqual(0);
  expect(aboutIndex).toBeGreaterThan(updateIndex);

  const updateLayout = app.layout("role:menuitem[检查更新…]");
  const aboutLayout = app.layout("role:menuitem[关于]");
  expect(updateLayout).not.toBeNull();
  expect(aboutLayout).not.toBeNull();
  expect(updateLayout!.y).toBeLessThan(aboutLayout!.y);

  await app.keyboard.press("escape");
  await app.waitUntil(
    () => !app.shows("role:menuitem[检查更新…]") && !app.shows("role:menuitem[关于]"),
  );
  expect(app.shows("id:about-dialog")).toBe(false);

  await app.press("role:button[应用菜单]");
  await app.waitFor("role:menuitem[检查更新…]");
  await app.keyboard.press("arrowdown");
  await app.keyboard.press("enter");
  await app.waitUntil(
    () => !app.shows("role:menuitem[检查更新…]") && !app.shows("role:menuitem[关于]"),
  );
  expect(app.shows("id:about-dialog")).toBe(false);
  await app.waitFor("id:update-dialog");
  await app.waitFor("role:button[确定]");
  await app.press("role:button[确定]");
  await app.waitUntil(() => !app.shows("id:update-dialog"));

  await app.press("role:button[应用菜单]");
  await app.waitFor("role:menuitem[关于]");
  await app.press("role:menuitem[关于]");
  await app.waitFor("role:dialog[关于 Langnext]");
  await app.press("role:button[确定]");
  await app.waitUntil(() => !app.shows("id:about-dialog"));
});

test("does not switch sidebar destinations with removed keyboard shortcuts", async () => {
  const app = await open("../App.tsx", viewport);
  for (const shortcut of ["mod+,", "mod+1"]) {
    await app.keyboard.press(shortcut);
    expect(app.shows("id:document-translation-page")).toBe(true);
    expect(app.shows("id:integrations-page")).toBe(false);
    expect(app.texts()).not.toContain("Appearance");
  }

  await app.press("id:nav-settings");
  for (const shortcut of ["mod+,", "mod+1"]) {
    await app.keyboard.press(shortcut);
    expect(app.texts()).toContain("Appearance");
    expect(app.shows("id:integrations-page")).toBe(false);
  }
});

test("switches pages at the minimum window size with reduced motion", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    width: 720,
    height: 520,
    reducedMotion: true,
  });
  expect(app.shows("id:document-translation-page")).toBe(true);
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("Appearance");
  await app.press("id:nav-integrations");
  expect(app.shows("id:integrations-page")).toBe(true);
});

test("opens settings from the sidebar", async () => {
  const app = await open("../App.tsx", viewport);
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("Settings");
  expect(app.texts()).toContain("Appearance");
});

test("opens the integrations page from the sidebar", async () => {
  const app = await open("../App.tsx", viewport);
  await app.press("id:nav-settings");
  expect(app.shows("id:integrations-page")).toBe(false);

  await app.press("id:nav-integrations");
  expect(app.shows("id:integrations-page")).toBe(true);
  expect(app.texts()).toContain("Integrations");
  expect(app.texts()).toContain("Models");
  expect(app.texts()).not.toContain("Appearance");
});

test("opens Images between Documents and Presets and keeps each history separate", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [
          {
            id: "account",
            name: "Work",
            enabled: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            engine: {
              kind: "deepl",
              credentialRef: "account-ref",
              documentTranslationEnabled: true,
            },
          },
        ],
      }),
      [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
      [IMAGE_HISTORY_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [
          {
            id: "shot",
            fileName: "menu.png",
            ocrChannelLabel: "Baidu OCR",
            presetId: null,
            presetName: "Work",
            sourceLanguage: "en",
            targetLanguage: "de",
            sourcePath: "C:\\Shots\\menu.png",
            resultPath: "C:\\Shots\\menu.de.png",
            format: "png",
            width: 420,
            height: 190,
            sourceText: "File",
            targetText: "Datei",
            translatedAt: "2026-12-10T09:00:00.000Z",
          },
        ],
      }),
    },
  });
  expect(app.shows("id:document-translation-page")).toBe(true);
  expect(app.shows("id:integrations-page")).toBe(false);
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-translation-page");
  expect(app.shows("id:image-history-section")).toBe(false);
  expect(app.texts()).not.toContain("menu.png");
  await app.press("id:nav-image-translation");
  await app.waitFor("id:image-drop");
  await app.waitFor("id:image-history-section");
  expect(app.texts()).toContain("menu.png");
  expect(app.shows("id:document-translation-page")).toBe(false);
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-translation-page");
  expect(app.shows("id:image-history-section")).toBe(false);
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-section");
  expect(app.shows("id:image-history-section")).toBe(false);
});

test("shows the sidebar tooltip on hover", async () => {
  const app = await open("../App.tsx", viewport);
  await app.press("id:nav-settings");
  await app.hover("id:language-system");
  await app.hover("id:nav-settings");
  await app.waitFor("id:settings-tooltip");
  expect(app.texts().filter((text) => text === "Settings")).toHaveLength(2);
  expect(app.shows("id:settings-tooltip >> text:/Ctrl/")).toBe(false);
  await app.hover("id:language-system");
  await app.waitUntil(() => !app.shows("id:settings-tooltip"));
});

test("switches themes and keeps the selected preference", async () => {
  const app = await open("../App.tsx", viewport);
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  await app.press("id:theme-dark");
  expect(app.storage()["settings.appearance"]).toBe("dark");
  await app.press("id:nav-integrations");
  expect(app.shows("id:integrations-page")).toBe(true);
  await app.press("id:nav-settings");
  expect(app.storage()["settings.appearance"]).toBe("dark");
  const dark = app.spanStyle("text:Settings").color;

  await app.setColorScheme("light");
  expect(app.spanStyle("text:Settings").color).toBe(dark);

  await app.press("id:theme-light");
  expect(app.spanStyle("text:Settings").color).not.toBe(dark);
  expect(app.storage()["settings.appearance"]).toBe("light");

  await app.press("id:theme-system");
  await app.setColorScheme("dark");
  expect(app.spanStyle("text:Settings").color).toBe(dark);
  await app.setColorScheme("light");
  expect(app.spanStyle("text:Settings").color).not.toBe(dark);
  expect(app.storage()["settings.appearance"]).toBe("system");
});

test("restores the saved appearance before showing settings", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    colorScheme: "light",
    storage: { "settings.appearance": "dark" },
  });
  const light = await open("../App.tsx", { ...viewport, colorScheme: "light" });
  await light.press("id:nav-settings");

  expect(app.shows("id:document-translation-page")).toBe(true);
  await app.press("id:nav-settings");
  expect(app.spanStyle("text:Settings").color).not.toBe(light.spanStyle("text:Settings").color);
});

test("toggles transparency and keeps the choice across pages and theme changes", async () => {
  const app = await open("../App.tsx", viewport);
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  expect(app.shows(transparencySwitch)).toBe(true);

  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("false");
  await app.press("id:theme-dark");
  expect(app.storage()[transparencyKey]).toBe("false");
  await app.press("id:nav-integrations");
  await app.press("id:nav-settings");

  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("true");
  expect(app.storage()["settings.appearance"]).toBe("dark");

  const reopened = await open("../App.tsx", { ...viewport, storage: app.storage() });
  await reopened.press("id:nav-settings");
  await reopened.press("id:settings-nav-appearance");
  await reopened.press(transparencySwitch);
  expect(reopened.storage()[transparencyKey]).toBe("false");
});

test("restores disabled transparency at the minimum size with reduced motion", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    width: 720,
    height: 520,
    reducedMotion: true,
    storage: { [transparencyKey]: "false" },
  });
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("true");
  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("false");
});

test("enables transparency when the saved value is invalid", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    storage: { [transparencyKey]: "invalid" },
  });
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("false");
});

test("follows the user's language until one is picked", async () => {
  const app = await open("../App.tsx", { ...viewport, locale: "zh-CN" });
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).toContain("外观");
  expect(app.texts()).toContain("语言");
});

test("switches the interface language and keeps the choice", async () => {
  const app = await open("../App.tsx", viewport);
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("Settings");

  await app.press("id:language-zh-CN");
  expect(app.storage()["settings.language"]).toBe("zh-CN");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).not.toContain("Settings");

  await app.press("id:nav-integrations");
  expect(app.texts()).toContain("集成");
  expect(app.texts()).toContain("模型服务");

  const reopened = await open("../App.tsx", { ...viewport, storage: app.storage() });
  expect(reopened.shows("id:document-translation-page")).toBe(true);
  expect(reopened.texts()).toContain("文档翻译");

  await reopened.press("id:nav-settings");
  expect(reopened.texts()).toContain("语言");

  await reopened.press("id:language-en");
  expect(reopened.storage()["settings.language"]).toBe("en");
  expect(reopened.texts()).toContain("Settings");
  expect(reopened.texts()).not.toContain("设置");
});

test("uses the system appearance when the saved value is invalid", async () => {
  const dark = await open("../App.tsx", { ...viewport, colorScheme: "dark" });
  await dark.press("id:nav-settings");

  const app = await open("../App.tsx", {
    ...viewport,
    colorScheme: "dark",
    storage: { "settings.appearance": "invalid" },
  });
  await app.press("id:nav-settings");
  expect(app.spanStyle("text:Settings").color).toBe(dark.spanStyle("text:Settings").color);
});

test("integrations nav: opens the workspace from the first destination", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  expect(app.shows("id:document-translation-page")).toBe(true);
  expect(app.shows("id:integrations-page")).toBe(false);

  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.shows("id:document-translation-page")).toBe(false);
  expect(app.count("id:integrations-page")).toBe(1);
  expect(app.texts()).toContain("Integrations");
  expect(app.shows("id:models-section")).toBe(true);

  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-section");
  expect(app.texts()).toContain("Presets");
  expect(app.shows("id:empty-add-preset-button")).toBe(true);

  await app.press("id:nav-integrations");
  expect(app.count("id:integrations-page")).toBe(1);
});

test("page surface: keeps work-area background opaque across destination switches", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    storage: { "settings.language": "en" },
  });

  const startSurface = app.viewStyle("id:document-translation-page");
  expect(startSurface?.backgroundColor).toBeDefined();
  expect(startSurface?.opacity).toBe(1);
  expect(startSurface?.effectiveOpacity).toBe(1);

  await app.press("id:nav-image-translation");
  await app.waitFor("id:image-translation-page");
  const imageSurface = app.viewStyle("id:image-translation-page");
  expect(imageSurface?.backgroundColor).toBe(startSurface?.backgroundColor);
  expect(imageSurface?.opacity).toBe(1);
  expect(imageSurface?.effectiveOpacity).toBe(1);

  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-section");
  const integrationsSurface = app.viewStyle("id:integrations-page");
  expect(integrationsSurface?.backgroundColor).toBe(startSurface?.backgroundColor);
  expect(integrationsSurface?.opacity).toBe(1);
  expect(integrationsSurface?.effectiveOpacity).toBe(1);

  await app.press("id:nav-settings");
  await app.waitFor("id:settings-page");
  const settingsSurface = app.viewStyle("id:settings-page");
  expect(settingsSurface?.backgroundColor).toBe(startSurface?.backgroundColor);
  expect(settingsSurface?.opacity).toBe(1);
  expect(settingsSurface?.effectiveOpacity).toBe(1);
  expect(app.texts()).toContain("Appearance");

  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.viewStyle("id:integrations-page")).toEqual(startSurface);
});

test("keeps the app running in the background when the main window closes", async () => {
  const app = await open("../App.tsx", viewport);
  const main = app.window("main");
  expect(main.state()?.visible).toBe(true);

  await main.pressClose();
  await app.waitUntil(() => main.state()?.visible === false);

  // Still open behind the tray icon: hiding is not closing, and the app goes on.
  expect(main.state()).not.toBeNull();
  expect(app.shows("id:integrations-page")).toBe(false);

  await main.pressClose();
  expect(main.state()?.visible).toBe(false);
});
const NO_WORDBOOK_ENTRY = "./app/__tests__/app-without-wordbook.tsx";

/** One saved, enabled Anki destination; no credential reference, so no key is read. */
const SAVED_ANKI_TARGET = JSON.stringify({
  version: 1,
  enabled: true,
  profile: "User 1",
  deckId: "1550000000000",
  deckName: "Vocabulary",
  noteTypeId: "1550000000003",
  noteTypeName: "Basic",
  sourceField: "Front",
  translationField: "Back",
});

/** Play storage and keep every key the app reads or removes, so a test proves neither happened. */
function recordingStorage(initial: Record<string, string>) {
  const backing: Record<string, string> = { ...initial };
  const reads: string[] = [];
  const removals: string[] = [];
  return {
    backing,
    reads,
    removals,
    modules: {
      nsh: {
        "Storage.getItem": (key: string) => {
          reads.push(key);
          return backing[key] ?? null;
        },
        "Storage.setItem": (key: string, value: string) => {
          backing[key] = value;
        },
        "Storage.removeItem": (key: string) => {
          removals.push(key);
          delete backing[key];
        },
      },
    },
  };
}

test("integrations: a rejected Wordbook loader shows the startup error instead of the shell", async () => {
  const app = await open("./app/__tests__/app-with-failing-wordbook.tsx", viewport);
  await app.waitFor("text:Destination loader failed");
  expect(app.shows("id:startup-error")).toBe(true);
  expect(app.shows("id:integrations-page")).toBe(false);
});

test("integrations: a build without Wordbook destinations starts, hides them, and never reads the record", async () => {
  const storage = recordingStorage({
    "settings.language": "en",
    "settings.wordbook.anki.v1": SAVED_ANKI_TARGET,
  });
  const app = await open(NO_WORDBOOK_ENTRY, {
    ...viewport,
    storage: storage.backing,
    modules: storage.modules,
  });
  expect(app.shows("id:document-translation-page")).toBe(true);

  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.shows("id:integrations-nav-ocr")).toBe(true);
  expect(app.shows("id:integrations-nav-wordbook")).toBe(false);
  expect(app.texts()).not.toContain("Wordbook");
  expect(storage.reads).not.toContain("settings.wordbook.anki.v1");
  expect(storage.reads.some((key) => key.startsWith("settings.wordbook.anki.credentials."))).toBe(
    false,
  );
  expect(storage.removals.some((key) => key.startsWith("settings.wordbook.anki."))).toBe(false);
  expect(storage.backing["settings.wordbook.anki.v1"]).toBe(SAVED_ANKI_TARGET);
});

test("integrations: registering Anki restores a saved Wordbook target without another check", async () => {
  const storage = recordingStorage({
    "settings.language": "en",
    "settings.wordbook.anki.v1": SAVED_ANKI_TARGET,
  });
  const app = await open("../App.tsx", {
    ...viewport,
    storage: storage.backing,
    modules: storage.modules,
  });
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-detail-card");

  expect(storage.reads).toContain("settings.wordbook.anki.v1");
  expect(storage.backing["settings.wordbook.anki.v1"]).toBe(SAVED_ANKI_TARGET);
  expect(app.texts()).toContain("Vocabulary");
  expect(app.texts()).toContain("Basic");
  expect(app.texts()).toContain("Front");
  expect(app.texts()).toContain("Back");
  expect(app.requests()).toEqual([]);
});

test("document translation: opening the page does not read a DeepL key or start a job", async () => {
  const preset = JSON.stringify({
    version: 1,
    items: [
      {
        id: "account",
        name: "Work",
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        engine: {
          kind: "deepl",
          credentialRef: "account-ref",
          documentTranslationEnabled: true,
        },
      },
    ],
  });
  const key = "presets.v1.deeplKeys.account-ref";
  for (const entry of ["../App.tsx", "./app/__tests__/app-without-wordbook.tsx"]) {
    const storage = recordingStorage({
      "settings.language": "en",
      "presets.v1.items": preset,
      [key]: "test-key:fx",
    });
    const app = await open(entry, {
      ...viewport,
      storage: storage.backing,
      modules: storage.modules,
    });
    await app.waitFor("id:document-translation-page");
    expect(app.texts()).toContain("Drop or choose a document");
    expect(storage.reads).not.toContain(key);
    expect(app.requests().some((item) => item.url.includes("/v2/document"))).toBe(false);
  }
});
