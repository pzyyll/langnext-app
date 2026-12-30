import { readFile } from "fs/promises";
import { expect, open, test } from "nsh/test";
import { appInfo } from "nsh";
import { ConfigurationJournalNative, TranslationHistoryNative } from "langnext-native";
import { sharedNativeJournalModules } from "./helpers/shared-native-journal";
import { initializeIntegrations } from "../src/app/integrations-setup";
import { getIntegrationRegistry } from "../src/framework/integrations";
import { encodePayload } from "../src/features/configuration/payload";
import { previewReplacement } from "../src/features/configuration/replacement";
import { readConfigurationJournalPayload } from "../src/features/configuration/recovery";
import { stageConfigurationReplacement } from "../src/features/configuration/replacement-application";
import { readConfiguration } from "../src/features/configuration/snapshot";
import { IMAGE_HISTORY_STORAGE_KEY } from "../src/features/image-translation/history";
import { MODELS_STORAGE_KEY, PROVIDERS_STORAGE_KEY } from "../src/features/models/persistence";
import { credentialStorageKey as providerCredentialStorageKey } from "../src/features/models/store";
import { deepLCredentialStorageKey, PRESETS_STORAGE_KEY } from "../src/features/presets/store";
import { LANGUAGE_STORAGE_KEY } from "../src/features/settings/language";
import { logFile } from "../src/services/log";
import {
  cancelSyncReplacement,
  stageSyncReplacement,
  type SyncEngineContext,
} from "../src/features/sync/engine";
import { encodeSyncHead, syncPayloadDigest, type SyncHead } from "../src/features/sync/head";
import {
  clearSyncLedger,
  emptySyncLedger,
  loadSyncLedger,
  saveSyncLedger,
  type SyncLedgerState,
} from "../src/features/sync/ledger";
import { SYNC_ACCOUNT_STORAGE_KEY } from "../src/features/sync/preferences";
import {
  SyncProviderError,
  type SyncFileContents,
  type SyncFileEntry,
  type SyncProvider,
  type SyncWriteResult,
} from "../src/features/sync/provider";
import { removeRecovery, sealRecovery } from "../src/platform/configuration-crypto";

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

test("keeps a transparent hairline on unselected sidebar tiles so selection never flashes black", async () => {
  const app = await open("../App.tsx", viewport);
  for (const id of [
    "nav-document-translation",
    "nav-image-translation",
    "nav-integrations",
    "nav-settings",
  ]) {
    expect(app.viewStyle(`id:${id}`)?.borderWidths).toEqual([1, 1, 1, 1]);
  }
  expect(app.viewStyle("id:nav-document-translation")?.borderColors).toEqual([
    "#0000001f",
    "#0000001f",
    "#0000001f",
    "#0000001f",
  ]);
  expect(app.viewStyle("id:nav-image-translation")?.borderColors).toEqual([
    "#00000000",
    "#00000000",
    "#00000000",
    "#00000000",
  ]);

  await app.waitFor("id:nav-image-translation");
  await app.press("id:nav-image-translation");
  await app.wait(200);
  expect(app.viewStyle("id:nav-image-translation")?.borderColors).toEqual([
    "#0000001f",
    "#0000001f",
    "#0000001f",
    "#0000001f",
  ]);
  expect(app.viewStyle("id:nav-document-translation")?.borderColors).toEqual([
    "#00000000",
    "#00000000",
    "#00000000",
    "#00000000",
  ]);
});

test("renders one active sidebar indicator bar aligned to the rail edge", async () => {
  const app = await open("../App.tsx", viewport);
  await app.waitUntil(() => app.viewStyle("id:nav-active-indicator")?.opacity === 1);
  expect(app.count("id:nav-active-indicator")).toBe(1);
  expect(app.accessibility("id:nav-active-indicator")).toBeNull();
  for (const id of [
    "nav-document-translation-indicator",
    "nav-image-translation-indicator",
    "nav-integrations-indicator",
    "nav-settings-indicator",
  ]) {
    expect(app.shows(`id:${id}`)).toBe(false);
  }
  const sidebar = app.layout("id:sidebar")!;
  const indicator = app.layout("id:nav-active-indicator")!;
  expect(indicator.x).toBe(sidebar.x);
  expect(indicator.width).toBe(4);
  expect(indicator.height).toBe(20);
  expect(app.viewStyle("id:nav-active-indicator")?.backgroundColor).toBe("#0d0d0dff");

  await app.press("id:nav-settings");
  await app.waitUntil(() => app.shows("id:settings-page"));
  expect(app.count("id:nav-active-indicator")).toBe(1);
  expect(app.viewStyle("id:nav-active-indicator")?.opacity).toBe(1);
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

  await app.waitFor("id:nav-settings");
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
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("Appearance");
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  expect(app.shows("id:integrations-page")).toBe(true);
});

test("opens settings from the sidebar", async () => {
  const app = await open("../App.tsx", viewport);
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("Settings");
  expect(app.texts()).toContain("Appearance");
});

test("opens the integrations page from the sidebar", async () => {
  const app = await open("../App.tsx", viewport);
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  expect(app.shows("id:integrations-page")).toBe(false);

  await app.waitFor("id:nav-integrations");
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
  await app.waitFor("id:nav-document-translation");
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
  await app.waitFor("id:nav-settings");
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
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  await app.press("id:theme-dark");
  expect(app.storage()["settings.appearance"]).toBe("dark");
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  expect(app.shows("id:integrations-page")).toBe(true);
  await app.waitFor("id:nav-settings");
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
  await light.waitFor("id:nav-settings");
  await light.press("id:nav-settings");

  expect(app.shows("id:document-translation-page")).toBe(true);
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  expect(app.spanStyle("text:Settings").color).not.toBe(light.spanStyle("text:Settings").color);
});

test("toggles transparency and keeps the choice across pages and theme changes", async () => {
  const app = await open("../App.tsx", viewport);
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  expect(app.shows(transparencySwitch)).toBe(true);

  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("false");
  await app.press("id:theme-dark");
  expect(app.storage()[transparencyKey]).toBe("false");
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");

  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("true");
  expect(app.storage()["settings.appearance"]).toBe("dark");

  const reopened = await open("../App.tsx", { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-settings");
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
  await app.waitFor("id:nav-settings");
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
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  await app.press(transparencySwitch);
  expect(app.storage()[transparencyKey]).toBe("false");
});

test("follows the user's language until one is picked", async () => {
  const app = await open("../App.tsx", { ...viewport, locale: "zh-CN" });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).toContain("外观");
  expect(app.texts()).toContain("语言");
});

test("switches the interface language and keeps the choice", async () => {
  const app = await open("../App.tsx", viewport);
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  expect(app.texts()).toContain("Settings");

  await app.press("id:language-zh-CN");
  expect(app.storage()["settings.language"]).toBe("zh-CN");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).not.toContain("Settings");

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  expect(app.texts()).toContain("集成");
  expect(app.texts()).toContain("模型服务");

  const reopened = await open("../App.tsx", { ...viewport, storage: app.storage() });
  expect(reopened.shows("id:document-translation-page")).toBe(true);
  expect(reopened.texts()).toContain("文档翻译");

  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  expect(reopened.texts()).toContain("语言");

  await reopened.press("id:language-en");
  expect(reopened.storage()["settings.language"]).toBe("en");
  expect(reopened.texts()).toContain("Settings");
  expect(reopened.texts()).not.toContain("设置");
});

test("uses the system appearance when the saved value is invalid", async () => {
  const dark = await open("../App.tsx", { ...viewport, colorScheme: "dark" });
  await dark.waitFor("id:nav-settings");
  await dark.press("id:nav-settings");

  const app = await open("../App.tsx", {
    ...viewport,
    colorScheme: "dark",
    storage: { "settings.appearance": "invalid" },
  });
  await app.waitFor("id:nav-settings");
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

  await app.waitFor("id:nav-integrations");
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

  await app.waitFor("id:nav-image-translation");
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

  await app.waitFor("id:nav-integrations");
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
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-detail-card");
  expect(app.shows("id:settings-wordbook-saved")).toBe(true);
  expect(app.shows("id:settings-wordbook-deck")).toBe(false);
  expect(app.texts("id:settings-wordbook-status-badge")).toContain("Enabled");
  const summary = app.texts("id:settings-wordbook-saved").join(" ");
  expect(summary).toContain("Deck");
  expect(summary).toContain("Note type");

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

async function cleanupRecoveryJournal(): Promise<void> {
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (record !== null) {
    await ConfigurationJournalNative.clearConfigurationJournal(record.transactionId);
    try {
      await removeRecovery(record.transactionId);
    } catch {
      // test fixture cleanup
    }
  }
}

test("startup recovery: cancels a stale sync proposal without contacting Google and retains it on exit alone", async () => {
  await cleanupRecoveryJournal();
  initializeIntegrations();
  const registry = getIntegrationRegistry();
  const account = `app-sync-stale-${crypto.randomUUID()}`;
  const writer = crypto.randomUUID();
  const remoteWriter = crypto.randomUUID();

  const initialStorage: Record<string, string> = {
    [LANGUAGE_STORAGE_KEY]: "en",
    [SYNC_ACCOUNT_STORAGE_KEY]: account,
  };
  const memoryReader = { getItem: async (key: string) => initialStorage[key] ?? null };
  try {
    await clearSyncLedger(account);
    const baseSnapshot = await readConfiguration(memoryReader, registry);
    expect(baseSnapshot.ok).toBe(true);
    if (!baseSnapshot.ok) return;
    const baseDigest = syncPayloadDigest({ configuration: baseSnapshot.value });
    const remoteConfig = JSON.parse(
      JSON.stringify(baseSnapshot.value),
    ) as typeof baseSnapshot.value;
    remoteConfig.general.language = "system";
    const remoteHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [writer]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: remoteConfig },
    };
    const sealedRemote = new TextDecoder().decode(
      new TextEncoder().encode(encodeSyncHead(remoteHead)),
    );
    const files = new Map<string, { version: string; bytes: Uint8Array }>([
      ["remote-file-1", { version: "1", bytes: new TextEncoder().encode(sealedRemote) }],
    ]);
    const provider: SyncProvider = {
      account,
      listFiles: async (): Promise<SyncFileEntry[]> =>
        [...files.entries()].map(([id, file]) => ({
          id,
          version: file.version,
          size: file.bytes.byteLength,
        })),
      reserveFileId: async () => {
        throw new SyncProviderError("forbidden");
      },
      readFile: async (fileId): Promise<SyncFileContents> => {
        const entry = files.get(fileId);
        if (!entry) throw new SyncProviderError("not_found");
        return { fileId, version: entry.version, bytes: entry.bytes.slice() };
      },
      createFile: async (): Promise<SyncWriteResult> => {
        throw new SyncProviderError("forbidden");
      },
      updateFile: async (): Promise<SyncWriteResult> => {
        throw new SyncProviderError("forbidden");
      },
    };
    const baselineLedger: SyncLedgerState = {
      ...emptySyncLedger(account),
      writer,

      includeCredentials: false,
      acceptedClock: { [writer]: 1 },
      acceptedDigest: baseDigest,
      knownHeads: [
        {
          fileId: "remote-file-1",
          writer: remoteWriter,
          version: "1",
          clock: { [writer]: 1, [remoteWriter]: 1 },
          includeCredentials: false,
          payloadDigest: syncPayloadDigest(remoteHead.payload),
        },
      ],
    };
    await saveSyncLedger(account, baselineLedger);
    const context: SyncEngineContext = {
      account,
      writer,

      provider,
      registry,
      reader: memoryReader,
      now: () => 1700000000000,
    };
    const staged = await stageSyncReplacement({
      context,
      ledger: baselineLedger,
      reviewed: [
        {
          fileId: "remote-file-1",
          writer: remoteWriter,
          clock: { [writer]: 1, [remoteWriter]: 1 },
          includeCredentials: false,
          payloadDigest: syncPayloadDigest(remoteHead.payload),
        },
      ],
      chosenFileId: "remote-file-1",
      localDigest: baseDigest,
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;

    const networkCalls: string[] = [];
    const network = {
      "*": (req: { url: string }) => {
        networkCalls.push(req.url);
        return { status: 500, body: "{}" };
      },
    };
    const staleStorage = { ...initialStorage, [LANGUAGE_STORAGE_KEY]: "zh-CN" };

    // Exit alone retains both the prepared journal and pending sync transfer.
    const sharedJournal = sharedNativeJournalModules();
    const app1 = await open("../App.tsx", {
      ...viewport,
      storage: staleStorage,
      network,
      modules: { "langnext-native": sharedJournal },
    });
    await app1.waitFor("id:startup-error");
    expect(app1.shows("role:button[Cancel pending change]")).toBe(true);
    expect(app1.shows("id:document-translation-page")).toBe(false);
    await app1.press("role:button[Exit]");
    expect(app1.quit()).toBe(true);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.transactionId).toBe(
      staged.transactionId,
    );
    expect((await loadSyncLedger(account))?.pendingTransferId).toBe(staged.transactionId);
    expect(networkCalls).toEqual([]);

    // Cancelling through StartupError clears both without calling Google, keeping the current settings.
    const app2 = await open("../App.tsx", {
      ...viewport,
      storage: app1.storage(),
      network,
      modules: { "langnext-native": sharedJournal },
    });
    await app2.waitFor("id:startup-error");
    await app2.press("role:button[Cancel pending change]");
    await app2.waitUntil(() => !app2.shows("role:button[Cancel pending change]"));
    expect(networkCalls).toEqual([]);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    const afterCancel = await loadSyncLedger(account);
    expect(afterCancel?.pendingTransferId).toBeNull();
    expect(afterCancel?.pendingTransfer).toBeNull();
    expect(afterCancel?.acceptedClock).toEqual({ [writer]: 1 });
    expect(afterCancel?.acceptedDigest).toBe(baseDigest);
    await app2.press("role:button[Exit]");
    expect(app2.quit()).toBe(true);

    // Reopening twice reaches the shell with the later language and no remote writes.
    const app3 = await open("../App.tsx", {
      ...viewport,
      storage: app2.storage(),
      network,
      modules: { "langnext-native": sharedJournal },
    });
    await app3.waitFor("id:document-translation-page");
    expect(app3.storage()[LANGUAGE_STORAGE_KEY]).toBe("zh-CN");
    expect(app3.texts()).toContain("文档翻译");
    expect(networkCalls).toEqual([]);

    const app4 = await open("../App.tsx", {
      ...viewport,
      storage: app3.storage(),
      network,
      modules: { "langnext-native": sharedJournal },
    });
    await app4.waitFor("id:document-translation-page");
    expect(app4.storage()[LANGUAGE_STORAGE_KEY]).toBe("zh-CN");
    expect(networkCalls).toEqual([]);
    expect((await loadSyncLedger(account))?.acceptedClock).toEqual({ [writer]: 1 });
  } finally {
    await clearSyncLedger(account);
    await cleanupRecoveryJournal();
  }
});

test("startup recovery: read failure hides cancel, failed cancel stays retryable, and wrong states stay intact", async () => {
  await cleanupRecoveryJournal();
  initializeIntegrations();
  const registry = getIntegrationRegistry();
  const baseStorage: Record<string, string> = { [LANGUAGE_STORAGE_KEY]: "en" };
  const memoryReader = { getItem: async (key: string) => baseStorage[key] ?? null };
  try {
    const current = await readConfiguration(memoryReader, registry);
    expect(current.ok).toBe(true);
    if (!current.ok) return;
    const next = JSON.parse(JSON.stringify(current.value)) as typeof current.value;
    next.general.language = "system";
    const preview = previewReplacement({ current: current.value, next, registry });
    const staged = await stageConfigurationReplacement({
      previous: current.value,
      next,
      reader: memoryReader,
      registry,
      approvalDigest: preview.digest,
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;

    // A storage read failure during recovery must not expose the cancel action.
    const sharedJournal = sharedNativeJournalModules();
    const readFailApp = await open("../App.tsx", {
      ...viewport,
      storage: baseStorage,
      modules: {
        "langnext-native": sharedJournal,
        nsh: {
          "Storage.getItem": (key: string) => {
            if (key === LANGUAGE_STORAGE_KEY) throw new Error("disk read failure");
            return baseStorage[key] ?? null;
          },
        },
      },
    });
    await readFailApp.waitFor("id:startup-error");
    expect(readFailApp.shows("role:button[Cancel pending change]")).toBe(false);
    expect(readFailApp.shows("role:button[Exit]")).toBe(true);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");

    // Failed cancellation keeps the button retryable and succeeds on retry.
    const staleStorage = { [LANGUAGE_STORAGE_KEY]: "zh-CN" };
    let clearAttempts = 0;
    const retryApp = await open("../App.tsx", {
      ...viewport,
      storage: staleStorage,
      modules: {
        "langnext-native": {
          ...sharedJournal,
          "ConfigurationJournalNative.clearConfigurationJournal": async (id: string) => {
            clearAttempts += 1;
            if (clearAttempts === 1) throw new Error("journal locked");
            return ConfigurationJournalNative.clearConfigurationJournal(id);
          },
        },
      },
    });
    await retryApp.waitFor("id:startup-error");
    await retryApp.press("role:button[Cancel pending change]");
    await retryApp.waitFor("id:startup-error-cancel-error");
    expect(retryApp.shows("role:button[Cancel pending change]")).toBe(true);
    expect(retryApp.enabled("id:startup-error-cancel-pending")).toBe(true);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.transactionId).toBe(
      staged.transactionId,
    );

    // While the startup window holds staged.transactionId, it must refuse to clear different,
    // applying, unreadable, or committed rows.
    const loadedStaged = await readConfigurationJournalPayload();
    expect(loadedStaged).not.toBeNull();
    if (loadedStaged === null) return;
    const originalEnvelope = loadedStaged.record.envelope;

    // 1. Applying state
    await ConfigurationJournalNative.writeConfigurationJournal(
      staged.transactionId,
      "applying",
      originalEnvelope,
    );
    await retryApp.press("role:button[Cancel pending change]");
    await retryApp.waitFor("id:startup-error-cancel-error");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("applying");

    // 2. Committed state
    await ConfigurationJournalNative.writeConfigurationJournal(
      staged.transactionId,
      "committed",
      originalEnvelope,
    );
    await retryApp.press("role:button[Cancel pending change]");
    await retryApp.waitFor("id:startup-error-cancel-error");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("committed");

    // 3. Unreadable prepared row
    await ConfigurationJournalNative.writeConfigurationJournal(
      staged.transactionId,
      "prepared",
      "tampered-ciphertext",
    );
    await retryApp.press("role:button[Cancel pending change]");
    await retryApp.waitFor("id:startup-error-cancel-error");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.envelope).toBe(
      "tampered-ciphertext",
    );

    // 4. Different transaction ID
    await ConfigurationJournalNative.clearConfigurationJournal(staged.transactionId);
    const otherId = crypto.randomUUID();
    const otherEnvelope = await sealRecovery(
      otherId,
      new TextEncoder().encode(JSON.stringify({ ...loadedStaged.payload, transactionId: otherId })),
    );
    await ConfigurationJournalNative.writeConfigurationJournal(otherId, "prepared", otherEnvelope);
    await retryApp.press("role:button[Cancel pending change]");
    await retryApp.waitFor("id:startup-error-cancel-error");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.transactionId).toBe(
      otherId,
    );
    await ConfigurationJournalNative.clearConfigurationJournal(otherId);
    await removeRecovery(otherId);

    // 5. Restore the matching prepared row and complete the retryable cancellation.
    await ConfigurationJournalNative.writeConfigurationJournal(
      staged.transactionId,
      "prepared",
      originalEnvelope,
    );
    await retryApp.press("role:button[Cancel pending change]");
    await retryApp.waitUntil(() => !retryApp.shows("role:button[Cancel pending change]"));
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await retryApp.press("role:button[Exit]");
    expect(retryApp.quit()).toBe(true);

    const recovered = await open("../App.tsx", {
      ...viewport,
      storage: retryApp.storage(),
      modules: { "langnext-native": sharedJournal },
    });
    await recovered.waitFor("id:document-translation-page");
    expect(recovered.storage()[LANGUAGE_STORAGE_KEY]).toBe("zh-CN");

    // Also verify cancelSyncReplacement refuses a non-sync origin row.
    const fileStaged = await stageConfigurationReplacement({
      previous: current.value,
      next,
      reader: memoryReader,
      registry,
      approvalDigest: preview.digest,
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(fileStaged.status).toBe("staged");
    if (fileStaged.status === "staged") {
      const remoteW = crypto.randomUUID();
      const fakeLedger: SyncLedgerState = {
        ...emptySyncLedger("acct-origin-check"),
        writer: crypto.randomUUID(),
        pendingTransferId: fileStaged.transactionId,
        pendingTransfer: {
          transactionId: fileStaged.transactionId,
          reviewed: [
            {
              fileId: "f1",
              writer: remoteW,
              clock: { [remoteW]: 1 },
              includeCredentials: false,
              payloadDigest: "d1",
            },
          ],
          chosenFileId: "f1",
          chosenVersion: "1",
        },
      };
      expect(await cancelSyncReplacement(fakeLedger)).toEqual({
        cancelled: false,
        ledger: fakeLedger,
      });
      expect((await ConfigurationJournalNative.loadConfigurationJournal())?.transactionId).toBe(
        fileStaged.transactionId,
      );
    }
  } finally {
    await cleanupRecoveryJournal();
  }
});

test("final validation: immediate import applies locale and secret live without restart or undo, preserves history, and never logs secrets", async () => {
  await cleanupRecoveryJournal();
  initializeIntegrations();
  const registry = getIntegrationRegistry();
  const secretOld = "sk-synthetic-old-sentinel-9f2a";
  const secretNew = "sk-synthetic-new-sentinel-4c1b";
  const quickMarker = `FINAL-VALIDATION-QT-${crypto.randomUUID()}`;
  const qtHistoryId = crypto.randomUUID();
  const imageHistoryJson = JSON.stringify([{ id: "img-keep", source: "unchanged-img-history" }]);
  await TranslationHistoryNative.record(qtHistoryId, quickMarker, {
    position: 0,
    presetName: "preset-final",
    sourceLanguage: "en",
    targetLanguage: "zh-CN",
    text: quickMarker,
  });

  const baseStorage: Record<string, string> = {
    [LANGUAGE_STORAGE_KEY]: "zh-CN",
    [IMAGE_HISTORY_STORAGE_KEY]: imageHistoryJson,
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "ch-final",
        presetId: "openai",
        displayName: "Final Provider",
        defaultApi: "openai-completions",
        baseUrl: "https://final.example.test/v1",
        hasCredential: true,
        enabled: true,
        sortOrder: 0,
        revision: 1,
        insecureHttpConfirmedAt: null,
        modelsLastSyncedAt: null,
        modelsLastSyncError: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]),
    [MODELS_STORAGE_KEY]: JSON.stringify([]),
    [providerCredentialStorageKey("ch-final")]: secretOld,
  };

  const baseCfg = await readConfiguration(
    { getItem: async (k) => baseStorage[k] ?? null },
    registry,
  );
  expect(baseCfg.ok).toBe(true);
  if (!baseCfg.ok) return;
  const nextCfg = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
  nextCfg.general.language = "en";
  const backupBytes = new TextEncoder().encode(
    encodePayload(nextCfg, [{ kind: "provider", id: "ch-final", key: secretNew }]),
  );
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "final-val.json",
        bytes: backupBytes,
      }),
    },
  };

  const capturedLogs: string[] = [];
  const origInfo = console.info;
  const origWarn = console.warn;
  const origError = console.error;
  const origDebug = console.debug;
  const captureLog = (...args: unknown[]) => {
    capturedLogs.push(
      args.map((a) => (typeof a === "string" ? a : (JSON.stringify(a) ?? ""))).join(" "),
    );
  };
  console.info = (...a: unknown[]) => {
    captureLog(...a);
    origInfo(...a);
  };
  console.warn = (...a: unknown[]) => {
    captureLog(...a);
    origWarn(...a);
  };
  console.error = (...a: unknown[]) => {
    captureLog(...a);
    origError(...a);
  };
  console.debug = (...a: unknown[]) => {
    captureLog(...a);
    origDebug(...a);
  };

  try {
    // 1. Open in zh-CN locale, import change directly (Option A), verify immediate live reload & no undo/journal.
    const app1 = await open("../App.tsx", { ...viewport, storage: baseStorage, modules });
    await app1.waitFor("id:nav-settings");
    await app1.press("id:nav-settings");
    await app1.waitFor("id:settings-page");
    await app1.press("id:settings-nav-backup");
    await app1.waitFor("id:settings-backup-import");
    await app1.press("id:settings-backup-import");
    await app1.waitFor("id:settings-backup-import-preview-counts");
    expect(app1.shows("id:settings-backup-import-credential-consent")).toBe(false);
    expect(app1.texts().join(" ")).not.toContain(secretOld);
    expect(app1.texts().join(" ")).not.toContain(secretNew);
    await app1.press("id:settings-backup-import-confirm");
    await app1.waitFor("id:toast-success");
    expect(app1.shows("id:settings-backup-notice")).toBe(false);
    expect(app1.storage()[LANGUAGE_STORAGE_KEY]).toBe("en");
    expect(app1.storage()[providerCredentialStorageKey("ch-final")]).toBe(secretNew);
    expect(app1.storage()[IMAGE_HISTORY_STORAGE_KEY]).toBe(imageHistoryJson);
    expect((await TranslationHistoryNative.read(qtHistoryId))?.sourceText).toBe(quickMarker);
    expect(app1.texts()).toContain("Backup data");
    expect(app1.shows("id:settings-backup-pending")).toBe(false);
    expect(app1.shows("id:settings-backup-undo-row")).toBe(false);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    // 2. Verify neither synthetic secret nor history marker leaked into runtime logs or logFile().
    const joinedConsole = capturedLogs.join("\n");
    expect(joinedConsole).not.toContain(secretOld);
    expect(joinedConsole).not.toContain(secretNew);
    const logPath = logFile();
    if (logPath !== null) {
      const diskLog = await readFile(logPath, "utf8").catch(() => "");
      expect(diskLog).not.toContain(secretOld);
      expect(diskLog).not.toContain(secretNew);
    }
  } finally {
    console.info = origInfo;
    console.warn = origWarn;
    console.error = origError;
    console.debug = origDebug;
    await cleanupRecoveryJournal();
  }
});

test("refined inset canvas: uses 40px contextual title bar, 8px sheet inset, and fits minimum viewport", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [
          {
            id: "work",
            name: "Work",
            enabled: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            engine: {
              kind: "deepl",
              credentialRef: "work-ref",
              documentTranslationEnabled: true,
            },
          },
        ],
      }),
      [deepLCredentialStorageKey("work-ref")]: "test-key:fx",
    },
  });

  await app.waitFor("id:document-translation-page");
  const titleBar = app.layout("id:title-bar")!;
  const context = app.layout("id:title-bar-context")!;
  const docSurface = app.layout("id:document-translation-page")!;
  expect(titleBar.height).toBe(40);
  expect(context.x).toBe(docSurface.x);
  expect(1040 - (docSurface.x + docSurface.width)).toBe(8);
  expect(720 - (docSurface.y + docSurface.height)).toBe(8);
  expect(app.texts()).toContain("Document translation");

  await app.press("id:nav-image-translation");
  await app.waitFor("id:image-translation-page");
  expect(app.texts()).toContain("Images");

  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.shows("id:title-bar-parent")).toBe(true);
  expect(app.texts()).toContain("Integrations");
  expect(app.texts()).toContain("Models");

  await app.press("id:nav-settings");
  await app.waitFor("id:settings-page");
  expect(app.shows("id:title-bar-parent")).toBe(true);
  expect(app.texts()).toContain("Settings");
  expect(app.texts()).toContain("General");

  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-start");
  await app.setViewport(720, 520);
  await app.waitFor("id:document-start");
  const start = app.layout("id:document-start")!;
  expect(start.y + start.height).toBeLessThanOrEqual(520);
});

test("integrations title bar: hosts list actions, count badge, and priority info until entering a detail editor", async () => {
  const app = await open("../App.tsx", {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PROVIDERS_STORAGE_KEY]: JSON.stringify([
        {
          id: "ch-1",
          presetId: "openai",
          displayName: "OpenAI Main",
          defaultApi: "openai-responses",
          baseUrl: "https://api.openai.com/v1",
          hasCredential: false,
          enabled: true,
          sortOrder: 0,
          revision: 1,
          insecureHttpConfirmedAt: null,
          modelsLastSyncedAt: null,
          modelsLastSyncError: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ]),
      [MODELS_STORAGE_KEY]: JSON.stringify([]),
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [
          {
            id: "preset-1",
            name: "Google Web",
            enabled: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            engine: { kind: "google-web" },
          },
        ],
      }),
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.waitFor("id:add-channel-button");
  await app.waitFor("id:integrations-nav-count-models");
  await app.waitFor("id:integrations-nav-count-presets");

  const titleBar = app.layout("id:title-bar")!;
  const rail = app.layout("id:integrations-rail")!;
  const expectInTitleBar = (selector: string) => {
    const box = app.layout(selector)!;
    expect(box.y).toBeGreaterThanOrEqual(titleBar.y);
    expect(box.y + box.height).toBeLessThanOrEqual(titleBar.y + titleBar.height);
  };
  const expectInRail = (selector: string) => {
    const box = app.layout(selector)!;
    expect(box.x).toBeGreaterThanOrEqual(rail.x);
    expect(box.x + box.width).toBeLessThanOrEqual(rail.x + rail.width);
    expect(box.y).toBeGreaterThanOrEqual(rail.y);
    expect(box.y + box.height).toBeLessThanOrEqual(rail.y + rail.height);
  };

  expect(app.shows("id:title-bar-count")).toBe(false);
  expectInTitleBar("id:add-channel-button");
  expectInRail("id:integrations-nav-count-models");
  expectInRail("id:integrations-nav-count-presets");

  await app.press("id:channel-item-ch-1");
  await app.waitFor("id:models-breadcrumb-root");
  expect(app.shows("id:add-channel-button")).toBe(false);
  expect(app.shows("id:title-bar-count")).toBe(false);
  expectInRail("id:integrations-nav-count-models");

  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:add-channel-button");
  expectInTitleBar("id:add-channel-button");
  expectInRail("id:integrations-nav-count-models");

  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:add-preset-button");
  expect(app.count("id:add-preset-button")).toBe(1);
  expect(app.shows("id:title-bar-count")).toBe(false);
  expectInTitleBar("id:add-preset-button");
  expectInRail("id:integrations-nav-count-presets");
  expect(app.texts().filter((text) => text === "Presets")).toHaveLength(2);

  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-priority-info");
  await app.waitFor("id:settings-ocr-add");
  expectInTitleBar("id:settings-ocr-priority-info");
  expectInTitleBar("id:settings-ocr-add");
});
