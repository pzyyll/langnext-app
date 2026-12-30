import { expect, open, test, type App } from "nsh/test";
import { GOOGLE_DETECTION_URL } from "../../../src/integrations/detect";
import { LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY } from "../../../src/features/language-detection/preferences";
import { DETECT_COLLECTION_STORAGE_KEY } from "../../../src/features/language-detection/store";
import {
  deepLCredentialStorageKey,
  PRESETS_STORAGE_KEY,
} from "../../../src/features/presets/store";
import { DOCUMENT_PREFERENCES_STORAGE_KEY } from "../../../src/features/document-translation/preferences";
import {
  credentialStorageKey,
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/store";
import { makeChannel, makeModel } from "../models/__tests__/fixtures";
import { decodeBase64, Q3_REPORT_PDF_BASE64 } from "./agent/__tests__/office-fixtures";

const APP = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46]);

interface TestHistoryEntry {
  id: string;
  fileName: string;
  savedPath: string;
  sourceLanguage: string;
  targetLanguage: string;
  billedCharacters: number | null;
  fileBytes: number;
  translatedAt: string;
}

function testHistory(initial: TestHistoryEntry[] = []) {
  const rows = [...initial];
  return {
    rows,
    modules: {
      "DocumentHistoryNative.listRecent": () => rows,
      "DocumentHistoryNative.record": (entry: TestHistoryEntry) => {
        rows.unshift(entry);
      },
      "DocumentHistoryNative.remove": (id: string) => {
        const index = rows.findIndex((item) => item.id === id);
        if (index >= 0) rows.splice(index, 1);
      },
      "DocumentHistoryNative.clear": () => {
        rows.length = 0;
      },
    },
  };
}

const ACCOUNT = {
  id: "account",
  name: "Work",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  engine: { kind: "deepl", credentialRef: "account-ref", documentTranslationEnabled: true },
};

const GOOGLE_WEB = {
  id: "web",
  name: "Google Web",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  engine: { kind: "google-web" },
};

const AI_PRESET = {
  id: "ai",
  name: "AI Translation",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  engine: {
    kind: "ai",
    modelIds: ["m-1"],
    templates: [
      {
        id: "ai-tpl-1",
        name: "Default",
        systemTemplate: "Translate from {{source_language}} to {{target_language}}.",
        userTemplate: "{{text}}",
      },
    ],
    defaultTemplateId: "ai-tpl-1",
  },
};

function accountStorage() {
  return {
    "settings.language": "en",
    [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [ACCOUNT] }),
    [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
  };
}

function textPresetStorage() {
  return {
    "settings.language": "en",
    [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [GOOGLE_WEB, AI_PRESET] }),
  };
}

function documentUploads(app: App): number {
  return app
    .requests()
    .filter((item) => item.method === "POST" && item.url.endsWith("/v2/document")).length;
}

function documentDownloads(app: App): number {
  return app.requests().filter((item) => item.url.endsWith("/result")).length;
}

test("document page: without an account, start is absent and presets opens", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [] }),
    },
  });
  // Launch opens the first rail destination, document translation itself.
  await app.waitFor("id:nav-document-translation");
  expect(app.shows("id:document-translation-page")).toBe(true);
  expect(app.shows("id:title-bar-title")).toBe(true);
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-open-presets");
  expect(app.texts()).toContain("Set up a DeepL account");
  expect(app.shows("id:document-start")).toBe(false);
  await app.press("id:document-open-presets");
  await app.waitFor("id:presets-section");
});

test("document page: a DeepL account with document translation off still unlocks the local route", async () => {
  const textOnly = {
    ...ACCOUNT,
    engine: { kind: "deepl", credentialRef: "account-ref" },
  };
  const app = await open(APP, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [textOnly] }),
      [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  expect(app.shows("id:document-onboarding")).toBe(false);
  expect(app.shows("id:document-route")).toBe(true);
  expect(app.shows("id:document-quota")).toBe(false);
  expect(app.shows("id:document-route-note")).toBe(false);
  expect(app.shows("id:document-detection-note")).toBe(false);
  expect(app.enabled("id:document-start")).toBe(false);
  expect(documentUploads(app)).toBe(0);
});

test("document page: start is explicit, one job survives navigation, and save can be retried", async () => {
  let polls = 0;
  const savePaths: (string | null)[] = [null, "C:\\Out\\notes.en.pdf", "C:\\Out\\notes.en.pdf"];
  const saveResults = ["failed", "saved"];
  let savePath = 0;
  let saveResult = 0;
  const history = testHistory();
  const phase = (status: string, billed?: number) => ({
    headers: { "Retry-After": "0" },
    body: { document_id: "doc-1", status, billed_characters: billed },
  });

  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    modules: {
      "langnext-native": {
        ...history.modules,
        "DocumentFilesNative.chooseSavePath": () => savePaths[savePath++] ?? null,
        "DocumentFilesNative.writeDocument": () => ({
          status: saveResults[saveResult++] ?? "failed",
        }),
        "AppPathsNative.openFolder": () => true,
        "AppPathsNative.openFile": () => true,
      },
    },
    network: {
      "POST https://api-free.deepl.com/v2/document": () => ({
        body: { document_id: "doc-1", document_key: "doc-key" },
      }),
      "POST https://api-free.deepl.com/v2/document/doc-1": () => {
        polls += 1;
        if (polls === 1) return phase("queued");
        if (polls === 2) return phase("translating");
        return phase("done", 12);
      },
      "POST https://api-free.deepl.com/v2/document/doc-1/result": () => ({
        headers: { "content-type": "application/pdf" },
        body: "%PDF-1",
      }),
    },
  });

  await app.waitFor("id:nav-document-translation");
  expect(app.shows("id:document-translation-page")).toBe(true);
  expect(app.shows("id:title-bar-title")).toBe(true);
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-preset");
  expect(app.texts()).toContain("Drop or choose a document");
  expect(app.texts()).toContain("Check quota");
  expect(app.texts()).toContain("Automatic");
  expect(app.texts()).not.toContain("PDF");
  expect(app.shows("id:document-history-section")).toBe(false);

  let rejected = false;
  try {
    await app.press("id:document-start");
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);
  expect(documentUploads(app)).toBe(0);

  await app.press("id:document-preset");
  await app.waitFor("role:option[Work]");
  await app.press("role:option[Work]");
  await app.press("id:document-target");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");
  rejected = false;
  try {
    await app.press("id:document-start");
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);

  app.onPick(() => [{ name: "notes.pdf", type: "application/pdf", data: PDF }]);
  await app.press("id:document-open");
  await app.waitFor("text:notes.pdf");
  expect(documentUploads(app)).toBe(0);

  await app.press("id:document-start");
  await app.waitFor("text:Ready");
  expect(documentUploads(app)).toBe(1);
  expect(documentDownloads(app)).toBe(1);
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.press("id:nav-document-translation");
  await app.waitFor("text:Ready");
  expect(documentUploads(app)).toBe(1);
  expect(documentDownloads(app)).toBe(1);

  await app.press("id:document-save");
  await app.waitUntil(() => !app.texts().includes("Saving"));
  expect(app.texts()).not.toContain("The file was not saved. Try Save as again.");
  await app.press("id:document-save");
  await app.waitFor("text:The file was not saved. Try Save as again.");
  expect(documentUploads(app)).toBe(1);
  expect(documentDownloads(app)).toBe(1);
  await app.press("id:document-save");
  await app.waitFor("text:Saved");
  expect(app.texts()).toContain("1 document");
  await app.press("id:document-open-folder");
  await app.press("id:document-open-result");
  await app.press("id:document-another");
  await app.waitFor("text:Drop or choose a document");
  expect(documentUploads(app)).toBe(1);
});

test("document page: a dropped file is shown and not uploaded", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    modules: {
      "langnext-native": {
        "DocumentFilesNative.readDocument": () => ({
          status: "read",
          name: "dropped.pdf",
          bytes: PDF,
        }),
      },
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-drop");
  await app.dropFiles("id:document-drop", ["file:///C:/Docs/dropped.pdf"]);
  await app.waitFor("text:dropped.pdf");
  expect(documentUploads(app)).toBe(0);
});

test("document page: quick DeepL setup creates a preset and unlocks the workspace", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-onboarding");
  expect(app.texts()).not.toContain("PDF");
  expect(app.shows("id:document-locked-hint")).toBe(false);
  expect(app.shows("id:document-onboarding-steps")).toBe(false);

  await app.press("id:document-setup-deepl");
  await app.waitFor("id:document-setup-dialog");
  await app.type("id:document-setup-key", "new-key:fx");
  await app.press("id:document-setup-save");
  await app.waitFor("id:document-workspace");
  expect(app.texts()).toContain("Drop or choose a document");
});

test("document page: existing DeepL preset can be opted in directly from the dialog", async () => {
  const offAccount = {
    ...ACCOUNT,
    engine: { kind: "deepl", credentialRef: "account-ref", documentTranslationEnabled: false },
  };
  const app = await open(APP, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [offAccount] }),
      [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-setup-deepl");
  await app.press("id:document-setup-deepl");
  await app.waitFor("id:document-setup-enable-submit");
  await app.press("id:document-setup-enable-submit");
  await app.waitFor("id:document-workspace");
});

test("document page: quota chip, language swap, PPTX drop, and post-save history clear work", async () => {
  const pptxBytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);
  let polls = 0;
  const history = testHistory();
  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    modules: {
      "langnext-native": {
        ...history.modules,
        "DocumentFilesNative.readDocument": () => ({
          status: "read",
          name: "deck.pptx",
          bytes: pptxBytes,
        }),
        "DocumentFilesNative.chooseSavePath": () => "C:\\Out\\deck.zh.pptx",
        "DocumentFilesNative.writeDocument": () => ({ status: "saved" }),
        "AppPathsNative.openFolder": () => true,
        "AppPathsNative.openFile": () => true,
      },
    },
    network: {
      "GET https://api-free.deepl.com/v2/usage": () => ({
        body: { character_count: 50, character_limit: 50_000 },
      }),
      "POST https://api-free.deepl.com/v2/document": () => ({
        body: { document_id: "doc-pptx", document_key: "doc-key" },
      }),
      "POST https://api-free.deepl.com/v2/document/doc-pptx": () => {
        polls += 1;
        return polls === 1
          ? { body: { document_id: "doc-pptx", status: "translating" } }
          : { body: { document_id: "doc-pptx", status: "done", billed_characters: 420 } };
      },
      "POST https://api-free.deepl.com/v2/document/doc-pptx/result": () => ({
        headers: {
          "content-type":
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        },
        body: "PK-out",
      }),
    },
  });

  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-quota");
  expect(app.requests().some((item) => item.url.endsWith("/v2/usage"))).toBe(false);

  await app.press("id:document-quota");
  await app.waitFor("text:49,950 chars left");

  await app.press("id:document-source");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");
  await app.press("id:document-target");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");

  await app.press("id:document-swap-languages");
  expect(app.texts()).toContain("Chinese");
  expect(app.texts()).toContain("English");
  await app.press("id:document-swap-languages");

  await app.dropFiles("id:document-drop", ["file:///C:/Docs/deck.pptx"]);
  await app.waitFor("text:deck.pptx");
  expect(app.texts()).toContain("PPTX");

  await app.press("id:document-start");
  await app.waitFor("text:Ready");
  await app.press("id:document-save");
  await app.waitFor("text:Saved");
  expect(app.texts()).toContain("1 document");

  await app.press("id:document-history-clear");
  await app.waitUntil(() => !app.shows("id:document-history-section"));
});

test("document page: seeded history entry opens file, reveals folder, and removes cleanly", async () => {
  const openedFiles: string[] = [];
  const openedFolders: string[] = [];
  const history = [
    {
      id: "hist-1",
      fileName: "Quarterly.pdf",
      savedPath: "C:\\Out\\Quarterly.zh.pdf",
      sourceLanguage: "en",
      targetLanguage: "zh",
      billedCharacters: 18_420,
      fileBytes: 4096,
      translatedAt: "2026-12-10T03:00:00.000Z",
    },
  ];
  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    modules: {
      "langnext-native": {
        "DocumentHistoryNative.listRecent": () => history,
        "DocumentHistoryNative.remove": (id: string) => {
          const index = history.findIndex((item) => item.id === id);
          if (index >= 0) history.splice(index, 1);
        },
        "DocumentHistoryNative.clear": () => {
          history.length = 0;
        },
        "AppPathsNative.openFile": (path: string) => {
          openedFiles.push(path);
          return true;
        },
        "AppPathsNative.openFolder": (path: string) => {
          openedFolders.push(path);
          return true;
        },
      },
    },
  });

  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-history-item-hist-1");
  await app.press("id:document-history-open-hist-1");
  expect(openedFiles).toEqual(["C:\\Out\\Quarterly.zh.pdf"]);

  await app.press("id:document-history-menu-hist-1");
  await app.waitFor("id:document-history-folder-hist-1");
  await app.press("id:document-history-folder-hist-1");
  expect(openedFolders).toEqual(["C:\\Out"]);

  await app.press("id:document-history-menu-hist-1");
  await app.waitFor("id:document-history-remove-hist-1");
  await app.press("id:document-history-remove-hist-1");
  await app.waitUntil(() => !app.shows("id:document-history-section"));
});

test("document page: auto target detects document language and resolves like Quick Translate", async () => {
  const txtBytes = new TextEncoder().encode("Bonjour le monde");
  let savedName = "";
  const missingPrefApp = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    modules: {
      "langnext-native": {
        "DocumentFilesNative.readDocument": () => ({
          status: "read",
          name: "bonjour.txt",
          bytes: txtBytes,
        }),
      },
    },
  });
  await missingPrefApp.waitFor("id:nav-document-translation");
  await missingPrefApp.press("id:nav-document-translation");
  await missingPrefApp.waitFor("id:document-drop");
  await missingPrefApp.dropFiles("id:document-drop", ["file:///C:/Docs/bonjour.txt"]);
  await missingPrefApp.waitFor("text:bonjour.txt");
  await missingPrefApp.press("id:document-start");
  await missingPrefApp.waitFor("id:document-failure");
  expect(missingPrefApp.texts()).toContain(
    "Set your primary language, or choose a concrete target language.",
  );
  expect(documentUploads(missingPrefApp)).toBe(0);

  const autoApp = await open(APP, {
    ...viewport,
    storage: {
      ...accountStorage(),
      [DETECT_COLLECTION_STORAGE_KEY]: JSON.stringify({
        version: 1,
        order: ["google"],
        channels: {
          google: { enabled: true, configured: true, config: {}, credentialRef: null },
        },
      }),
      [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: JSON.stringify({
        version: 1,
        nativeLanguage: "zh",
        preferredTranslationLanguage: "en",
      }),
    },
    modules: {
      "langnext-native": {
        ...testHistory().modules,
        "DocumentFilesNative.readDocument": () => ({
          status: "read",
          name: "bonjour.txt",
          bytes: txtBytes,
        }),
        "DocumentFilesNative.chooseSavePath": (suggested: string) => {
          savedName = suggested;
          return `C:\\Out\\${suggested}`;
        },
        "DocumentFilesNative.writeDocument": () => ({ status: "saved" }),
      },
    },
    network: {
      [`POST ${GOOGLE_DETECTION_URL}`]: () => ({
        body: [["Bonjour le monde", "fr"]],
      }),
      "POST https://api-free.deepl.com/v2/document": () => ({
        body: { document_id: "doc-auto", document_key: "key-auto" },
      }),
      "POST https://api-free.deepl.com/v2/document/doc-auto": () => ({
        body: { document_id: "doc-auto", status: "done", billed_characters: 16 },
      }),
      "POST https://api-free.deepl.com/v2/document/doc-auto/result": () => ({
        headers: { "content-type": "text/plain" },
        body: "你好，世界",
      }),
    },
  });

  await autoApp.waitFor("id:nav-document-translation");
  await autoApp.press("id:nav-document-translation");
  await autoApp.waitFor("id:document-drop");
  await autoApp.dropFiles("id:document-drop", ["file:///C:/Docs/bonjour.txt"]);
  await autoApp.waitFor("text:bonjour.txt");
  await autoApp.press("id:document-start");
  await autoApp.waitFor("text:Ready");
  expect(autoApp.texts()).toContain("Auto (French)");
  expect(autoApp.texts()).toContain("Chinese");

  await autoApp.press("id:document-save");
  await autoApp.waitFor("text:Saved");
  expect(savedName).toBe("bonjour.zh.txt");
  expect(autoApp.texts()).toContain("French → Chinese · 16 chars · Just now");
});

test("document page: turning off DeepL document translation keeps the local workspace available", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    network: {
      "GET https://api-free.deepl.com/v2/usage": () => ({
        body: { character_count: 100, character_limit: 500_000 },
      }),
    },
  });

  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  expect(app.shows("id:document-preset")).toBe(true);

  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-presets");
  await app.press("id:preset-item-account");
  await app.waitFor("id:preset-document-translation");
  await app.press("id:preset-document-translation");
  await app.press("id:preset-save");

  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  expect(app.shows("id:document-onboarding")).toBe(false);
  expect(app.shows("id:document-quota")).toBe(false);

  await app.press("id:nav-integrations");
  await app.press("id:preset-item-account");
  await app.waitFor("id:preset-document-translation");
  await app.press("id:preset-document-translation");
  await app.press("id:preset-save");

  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
});

test("document page: compact dark zh-CN layout renders cleanly with reducedMotion", async () => {
  const compactDark = {
    width: 720,
    height: 520,
    platform: "windows" as const,
    colorScheme: "dark" as const,
    locale: "zh-CN",
    reducedMotion: true,
  };

  const onboardingApp = await open(APP, {
    ...compactDark,
    storage: { "settings.language": "zh-CN" },
  });
  await onboardingApp.waitFor("id:nav-document-translation");
  await onboardingApp.press("id:nav-document-translation");
  await onboardingApp.waitFor("id:document-onboarding");
  expect(onboardingApp.texts()).toContain("先设置 DeepL 账户");
  expect(onboardingApp.texts()).not.toContain("PDF");

  const workspaceApp = await open(APP, {
    ...compactDark,
    storage: {
      ...accountStorage(),
      "settings.language": "zh-CN",
    },
  });
  await workspaceApp.waitFor("id:nav-document-translation");
  await workspaceApp.press("id:nav-document-translation");
  await workspaceApp.waitFor("id:document-workspace");
  expect(workspaceApp.texts()).toContain("文档翻译 API");
  expect(workspaceApp.texts()).toContain("查看额度");
  expect(workspaceApp.texts()).toContain("自动");
  expect(workspaceApp.shows("id:document-history-section")).toBe(false);
});

test("document page: onboarding and workspace align cleanly across light and dark themes", async () => {
  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  for (const theme of ["light", "dark"] as const) {
    const onboarding = await open(APP, {
      ...viewport,
      storage: { "settings.language": "zh-CN", "settings.appearance": theme },
    });
    await onboarding.waitFor("id:nav-document-translation");
    await onboarding.press("id:nav-document-translation");
    await onboarding.waitFor("id:document-onboarding-card");

    const titleBar = onboarding.layout("id:title-bar")!;
    const onboardingCard = onboarding.layout("id:document-onboarding-card")!;
    expect(onboardingCard.y).toBeGreaterThanOrEqual(titleBar.y + titleBar.height);
    expect(onboardingCard.width).toBeLessThanOrEqual(viewport.width);
    if (screenshotDir) {
      await onboarding.screenshot(`${screenshotDir}/doc-onboarding-${theme}.png`);
    }

    const visualHistory = [
      {
        id: "vis-1",
        fileName: "Q4_Product_Roadmap.pdf",
        savedPath: "C:\\Out\\Q4_Product_Roadmap.zh.pdf",
        sourceLanguage: "en",
        targetLanguage: "zh",
        billedCharacters: 18_420,
        fileBytes: 245_760,
        translatedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      },
      {
        id: "vis-2",
        fileName: "API_Integration_Guide.docx",
        savedPath: "C:\\Out\\API_Integration_Guide.zh.docx",
        sourceLanguage: "en",
        targetLanguage: "zh",
        billedCharacters: 9_150,
        fileBytes: 98_304,
        translatedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
      },
    ];
    const workspace = await open(APP, {
      ...viewport,
      storage: {
        ...accountStorage(),
        "settings.language": "zh-CN",
        "settings.appearance": theme,
      },
      modules: {
        "langnext-native": {
          "DocumentHistoryNative.listRecent": () => visualHistory,
        },
      },
      network: {
        "GET https://api-free.deepl.com/v2/usage": () => ({
          body: { character_count: 0, character_limit: 50_000 },
        }),
      },
    });
    await workspace.waitFor("id:nav-document-translation");
    await workspace.press("id:nav-document-translation");
    await workspace.waitFor("id:document-history-item-vis-1");
    await workspace.press("id:document-quota");
    await workspace.waitFor("text:剩余额度 50,000 字符");

    const pageBounds = workspace.layout("id:document-translation-page")!;
    const preset = workspace.layout("id:document-preset")!;
    const route = workspace.layout("id:document-route")!;
    const quota = workspace.layout("id:document-quota")!;
    const langs = workspace.layout("id:document-language-bar")!;
    const card = workspace.layout("id:document-card")!;
    const drop = workspace.layout("id:document-drop")!;
    const history = workspace.layout("id:document-history-section")!;
    expect(Math.abs(card.x - pageBounds.x - 25)).toBeLessThanOrEqual(1);
    expect(preset.x).toBeGreaterThanOrEqual(card.x);
    expect(route.x).toBeGreaterThanOrEqual(preset.x + preset.width);
    expect(quota.x).toBeGreaterThanOrEqual(route.x + route.width);
    expect(langs.x).toBeGreaterThanOrEqual(quota.x + quota.width);
    expect(langs.y).toBeGreaterThanOrEqual(card.y);
    expect(drop.y).toBeGreaterThanOrEqual(langs.y + langs.height);
    expect(history.y).toBeGreaterThanOrEqual(card.y + card.height);
    if (screenshotDir) {
      await workspace.screenshot(`${screenshotDir}/doc-workspace-${theme}.png`);
    }
  }
});

test("document page: text presets translate DOCX locally without DeepL and disclose route and body scope", async () => {
  const docxBytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);
  const renderedBytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x05]);
  let savedName = "";
  const savedHistory: Array<{ billedCharacters: number | null }> = [];
  const app = await open(APP, {
    ...viewport,
    storage: textPresetStorage(),
    modules: {
      "langnext-native": {
        "DocumentHistoryNative.listRecent": () => savedHistory,
        "DocumentHistoryNative.record": (entry: { billedCharacters: number | null }) => {
          savedHistory.unshift(entry);
        },
        "LocalDocumentNative.prepare": () => ({
          status: "ready",
          handle: 11,
          segments: [{ id: "p1", text: "Hello document" }],
        }),
        "LocalDocumentNative.render": () => ({ status: "ready", bytes: renderedBytes }),
        "LocalDocumentNative.release": () => {},
        "DocumentFilesNative.chooseSavePath": (suggested: string) => {
          savedName = suggested;
          return `C:\\Out\\${suggested}`;
        },
        "DocumentFilesNative.writeDocument": () => ({ status: "saved" }),
      },
    },
    network: {
      "POST https://translate.googleapis.com/translate_a/t?client=gtx&sl=en&tl=zh-CN": () => ({
        body: ["译文"],
      }),
    },
  });

  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  expect(app.shows("id:document-onboarding")).toBe(false);
  expect(app.shows("id:document-quota")).toBe(false);
  expect(app.shows("id:document-route")).toBe(true);

  await app.press("id:document-preset");
  await app.waitFor("role:option[AI Translation]");
  await app.press("role:option[Google Web]");
  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  expect(app.accessibility("role:option[Document API]")).toBeNull();
  await app.keyboard.press("escape");

  await app.press("id:document-source");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");
  await app.press("id:document-target");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");

  app.onPick(() => [
    {
      name: "body.docx",
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      data: docxBytes,
    },
  ]);
  await app.press("id:document-open");
  await app.waitFor("text:body.docx");
  expect(app.texts()).toContain(
    "Only body text and table cells are translated. Headers, footers, comments, notes, fields, revisions, and drawing text stay unchanged.",
  );
  expect(documentUploads(app)).toBe(0);

  await app.press("id:document-start");
  await app.waitFor("text:Ready");
  expect(
    app
      .requests()
      .filter(
        (item) =>
          item.method === "POST" &&
          item.url.startsWith("https://translate.googleapis.com/translate_a/t"),
      ),
  ).toHaveLength(1);
  expect(documentUploads(app)).toBe(0);

  await app.press("id:document-save");
  await app.waitFor("text:Saved");
  expect(savedName).toBe("body.zh.docx");
  await app.waitUntil(() => savedHistory[0]?.billedCharacters === null);
});

test("document page: selecting a real Markdown file makes DeepL whole-file upload unavailable", async () => {
  const markdownBytes = new TextEncoder().encode("# Heading\n\n[Link](https://example.com)\n");
  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
  });

  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  await app.press("role:option[Local parsing]");

  app.onPick(() => [{ name: "real.md", type: "text/markdown", data: markdownBytes }]);
  await app.press("id:document-open");
  await app.waitFor("text:real.md");

  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  const deeplRoute = app.accessibility("role:option[Document API]");
  expect(deeplRoute === null || deeplRoute.disabled).toBe(true);
  expect(documentUploads(app)).toBe(0);
});

test("document page: the saved preset, route, and language pair come back after a relaunch", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: {
      ...accountStorage(),
      [DOCUMENT_PREFERENCES_STORAGE_KEY]: JSON.stringify({
        version: 1,
        presetId: "account",
        route: "local",
        sourceLanguage: "ja",
        targetLanguage: "th",
      }),
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  // An available DeepL account would make the local route the non-default one.
  expect(app.texts()).toContain("Local parsing");
  expect(app.texts()).toContain("Work");
  expect(app.texts()).toContain("Japanese");
  expect(app.texts()).toContain("Thai");
  expect(app.requests()).toHaveLength(0);
});

test("document page: toolbar picks are stored whole, keeping the other choices", async () => {
  const personal = {
    ...ACCOUNT,
    id: "personal",
    name: "Personal",
    engine: { kind: "deepl", credentialRef: "personal-ref", documentTranslationEnabled: true },
  };
  const app = await open(APP, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [ACCOUNT, personal] }),
      [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
    },
  });
  const stored = () => JSON.parse(app.storage()[DOCUMENT_PREFERENCES_STORAGE_KEY] ?? "{}");
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");

  await app.press("id:document-preset");
  await app.waitFor("role:option[Personal]");
  await app.press("role:option[Personal]");
  await app.waitUntil(() => stored().presetId === "personal");

  await app.press("id:document-target");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");
  await app.waitUntil(() => stored().targetLanguage === "en");

  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  await app.press("role:option[Local parsing]");
  await app.waitUntil(() => stored().route === "local");
  expect(stored()).toEqual({
    version: 1,
    presetId: "personal",
    route: "local",
    sourceLanguage: "auto",
    targetLanguage: "en",
  });
});

test("document page: preset list stays complete and route options follow document-translation support", async () => {
  const textOnlyDeepL = {
    ...ACCOUNT,
    id: "deepl-text-only",
    name: "DeepL Text Only",
    engine: { kind: "deepl", credentialRef: "text-ref", documentTranslationEnabled: false },
  };
  const app = await open(APP, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        items: [ACCOUNT, textOnlyDeepL, GOOGLE_WEB, AI_PRESET],
      }),
      [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
      [deepLCredentialStorageKey("text-ref")]: "text-key:fx",
    },
    modules: {
      "langnext-native": {
        ...testHistory().modules,
        "DocumentFilesNative.chooseSavePath": () => "C:\\Out\\notes.en.pdf",
        "DocumentFilesNative.writeDocument": () => ({ status: "saved" }),
      },
    },
    network: {
      "POST https://api-free.deepl.com/v2/document": () => ({
        body: { document_id: "doc-mixed", document_key: "doc-key" },
      }),
      "POST https://api-free.deepl.com/v2/document/doc-mixed": () => ({
        body: { document_id: "doc-mixed", status: "done", billed_characters: 20 },
      }),
      "POST https://api-free.deepl.com/v2/document/doc-mixed/result": () => ({
        headers: { "content-type": "application/pdf" },
        body: "%PDF-1",
      }),
    },
  });

  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");

  // All enabled presets stay visible in the preset selector even on Document API.
  // Every channel leads with its icon beside its name, in the trigger and in its option.
  expect(app.shows("id:document-preset >> id:document-preset-mark")).toBe(true);
  await app.press("id:document-preset");
  await app.waitFor("role:option[Work]");
  expect(app.accessibility("role:option[DeepL Text Only]")).not.toBeNull();
  expect(app.accessibility("role:option[Google Web]")).not.toBeNull();
  expect(app.accessibility("role:option[AI Translation]")).not.toBeNull();
  expect(app.shows("role:option[Work] >> id:document-preset-option-mark-account")).toBe(true);
  expect(app.shows("role:option[Google Web] >> id:document-preset-option-mark-web")).toBe(true);
  expect(app.shows("role:option[AI Translation] >> id:document-preset-option-mark-ai")).toBe(true);
  await app.keyboard.press("escape");

  // Document-capable preset shows both Local parsing and Document API.
  await app.press("id:document-route");
  await app.waitFor("role:option[Document API]");
  expect(app.accessibility("role:option[Local parsing]")).not.toBeNull();
  expect(app.shows("role:option[Local parsing] >> id:document-route-option-icon-local")).toBe(true);
  expect(app.shows("role:option[Document API] >> id:document-route-option-icon-deepl")).toBe(true);
  await app.keyboard.press("escape");

  // Switching to Google Web moves to Local parsing with only 1 route option, while keeping all presets.
  await app.press("id:document-preset");
  await app.waitFor("role:option[Google Web]");
  await app.press("role:option[Google Web]");
  await app.waitUntil(() => app.texts().includes("Local parsing"));
  expect(app.shows("id:document-quota")).toBe(false);
  expect(app.shows("id:document-setup-deepl")).toBe(false);
  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  expect(app.accessibility("role:option[Document API]")).toBeNull();
  await app.keyboard.press("escape");

  await app.press("id:document-preset");
  await app.waitFor("role:option[DeepL Text Only]");
  expect(app.accessibility("role:option[Work]")).not.toBeNull();
  expect(app.accessibility("role:option[AI Translation]")).not.toBeNull();
  await app.press("role:option[DeepL Text Only]");
  await app.waitFor("id:document-setup-deepl");
  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  expect(app.accessibility("role:option[Document API]")).toBeNull();
  await app.keyboard.press("escape");

  // Switching back to Work restores both options and Document API triggers the DeepL upload flow.
  await app.press("id:document-preset");
  await app.waitFor("role:option[Work]");
  await app.press("role:option[Work]");
  await app.press("id:document-route");
  await app.waitFor("role:option[Document API]");
  await app.press("role:option[Document API]");
  await app.waitFor("id:document-quota");

  await app.press("id:document-target");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");

  app.onPick(() => [{ name: "notes.pdf", type: "application/pdf", data: PDF }]);
  await app.press("id:document-open");
  await app.waitFor("text:notes.pdf");

  await app.press("id:document-start");
  await app.waitFor("text:Ready");
  expect(documentUploads(app)).toBe(1);

  // Selecting an AI model defaults to AI parsing even from the Document API route.
  await app.press("id:document-another");
  await app.waitFor("text:Drop or choose a document");
  app.onPick(() => [{ name: "notes.pdf", type: "application/pdf", data: PDF }]);
  await app.press("id:document-open");
  await app.waitFor("text:notes.pdf");
  await app.press("id:document-preset");
  await app.waitFor("role:option[AI Translation]");
  await app.press("role:option[AI Translation]");
  await app.waitUntil(() => app.texts().includes("AI parsing"));
  expect(app.texts()).not.toContain("Local parsing");

  // The AI preset can still be combined explicitly with Local parsing, which rejects PDF.
  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  await app.press("role:option[Local parsing]");
  await app.waitFor("id:document-format-warning");
  expect(app.texts()).toContain("Local parsing");
  expect(app.enabled("id:document-start")).toBe(false);
  expect(documentUploads(app)).toBe(1);
});

const AI_PAGE_BASE_URL = "https://ai-page-model.example.test/v1";

function aiPagePreset() {
  return {
    ...AI_PRESET,
    id: "ai-page",
    engine: { ...AI_PRESET.engine, modelIds: ["m-ai"] },
  };
}

function aiPageStorage(
  options: {
    image?: boolean;
    documentPreferences?: Record<string, unknown>;
    providerPresetId?: string;
    defaultApi?: string;
    baseUrl?: string;
    modelKey?: string;
  } = {},
) {
  const channel = makeChannel({
    id: "ch-ai",
    presetId: options.providerPresetId ?? "openai",
    defaultApi: (options.defaultApi ?? "openai-completions") as never,
    baseUrl: options.baseUrl ?? AI_PAGE_BASE_URL,
  });
  const model = makeModel({
    id: "m-ai",
    providerId: channel.id,
    modelKey: options.modelKey ?? "vision-model",
    enabled: true,
    capabilities: {
      text: true,
      image: options.image ?? true,
      pdf: false,
      video: false,
    },
  });
  return {
    "settings.language": "en",
    [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [aiPagePreset()] }),
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([channel]),
    [MODELS_STORAGE_KEY]: JSON.stringify([model]),
    [credentialStorageKey(channel.id)]: "sk-page-ai-private",
    ...(options.documentPreferences
      ? { [DOCUMENT_PREFERENCES_STORAGE_KEY]: JSON.stringify(options.documentPreferences) }
      : {}),
  };
}

function pdfiumRuntimeModules(options?: {
  getInstalled?: () => boolean;
  setInstalled?: (value: boolean) => void;
}) {
  const installed = options?.getInstalled ?? (() => true);
  return {
    "PdfiumRuntimeNative.runtimeSupported": () => true,
    "PdfiumRuntimeNative.modelAssets": () => [
      {
        id: 0,
        bytes: 4,
        sha256: "a".repeat(64),
        url: "https://pdfium-page.example.test/pdfium.tgz",
      },
    ],
    "PdfiumRuntimeNative.modelReady": () => installed(),
    "PdfiumRuntimeNative.appendModelChunk": () => {},
    "PdfiumRuntimeNative.finishModelAsset": () => {},
    "PdfiumRuntimeNative.publishModelDownload": () => {
      options?.setInstalled?.(true);
    },
    "PdfiumRuntimeNative.cleanModelDownload": () => {},
  };
}

function toolSse(payloads: readonly string[]) {
  return {
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: payloads.map((payload) => `data: ${payload}\n\n`).join(""),
  };
}

function pageToolRound(name: string, args: unknown) {
  return toolSse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call-page",
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    "[DONE]",
  ]);
}

function pageAnswerRound() {
  return toolSse([
    JSON.stringify({ choices: [{ delta: { content: "done" } }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ]);
}

function pageTimeline(
  entries: Array<{
    id: string;
    title: string;
    status?: "pending" | "in_progress" | "completed";
    note?: string | null;
    progress?: {
      unit: "section" | "sheet" | "slide" | "page";
      completed: number;
      total: number;
    } | null;
  }>,
  currentId: string | null = null,
) {
  const steps = entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    status: entry.status ?? "pending",
    note: entry.note ?? null,
    progress: entry.progress ?? null,
  }));
  const active = steps.findIndex((step) => step.status === "in_progress");
  return {
    uiLocale: "en",
    steps,
    currentId,
    nextAction:
      active >= 0
        ? active === steps.length - 1
          ? "finalize"
          : "update"
        : steps.some((step) => step.status === "pending")
          ? "start"
          : "none",
    operation: { status: "idle" },
    revision: 1,
  };
}

function rectanglesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function expectInside(
  child: { x: number; y: number; width: number; height: number },
  parent: { x: number; y: number; width: number; height: number },
) {
  expect(child.width).toBeGreaterThan(0);
  expect(child.height).toBeGreaterThan(0);
  expect(child.x).toBeGreaterThanOrEqual(parent.x - 1);
  expect(child.y).toBeGreaterThanOrEqual(parent.y - 1);
  expect(child.x + child.width).toBeLessThanOrEqual(parent.x + parent.width + 1);
  expect(child.y + child.height).toBeLessThanOrEqual(parent.y + parent.height + 1);
}

test("document page: choosing an AI model preset defaults the route to AI parsing", async () => {
  const storage = aiPageStorage({ image: true });
  storage[PRESETS_STORAGE_KEY] = JSON.stringify({
    version: 1,
    items: [GOOGLE_WEB, aiPagePreset()],
  });
  const app = await open(APP, { ...viewport, storage });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  expect(app.texts()).toContain("Google Web");
  expect(app.texts()).toContain("Local parsing");

  await app.press("id:document-preset");
  await app.waitFor("role:option[AI Translation]");
  await app.press("role:option[AI Translation]");
  await app.waitUntil(() => app.texts().includes("AI parsing"));
  expect(app.texts()).toContain("AI Translation");
  await app.waitUntil(() => {
    const raw = app.storage()[DOCUMENT_PREFERENCES_STORAGE_KEY];
    return raw !== undefined && JSON.parse(raw).route === "ai";
  });

  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  await app.press("role:option[Local parsing]");
  await app.waitUntil(() => app.texts().includes("Local parsing"));
  await app.waitUntil(() => {
    const raw = app.storage()[DOCUMENT_PREFERENCES_STORAGE_KEY];
    return raw !== undefined && JSON.parse(raw).route === "local";
  });
});

test("document page: chooses the AI route, shows six formats and allows all languages", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: aiPageStorage(),
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  await app.press("id:document-route");
  await app.waitFor("role:option[AI parsing]");
  expect(app.shows("role:option[AI parsing] >> id:document-route-option-icon-ai")).toBe(true);
  await app.press("role:option[AI parsing]");
  await app.waitUntil(() => app.texts().includes("PDF · DOCX · XLSX · PPTX · MD · TXT"));
  expect(app.texts()).toContain("AI parsing");
  expect(documentUploads(app)).toBe(0);

  await app.press("id:document-source");
  await app.waitFor("role:option[Bengali]");
  expect(app.accessibility("role:option[Bengali]")).not.toBeNull();
  await app.keyboard.press("escape");
  await app.press("id:document-target");
  await app.waitFor("role:option[Bengali]");
  expect(app.accessibility("role:option[Bengali]")).not.toBeNull();
  await app.keyboard.press("escape");
});

test("document page: warns about a text-only AI preset before Start and opens presets", async () => {
  const visionStorage = aiPageStorage({
    image: false,
    documentPreferences: {
      version: 1,
      presetId: "ai-page",
      route: "ai",
      sourceLanguage: "en",
      targetLanguage: "zh",
    },
  });
  const visionModels = JSON.parse(visionStorage[MODELS_STORAGE_KEY]!) as unknown[];
  visionModels.push(
    makeModel({
      id: "m-vision",
      providerId: "ch-ai",
      modelKey: "vision-model-2",
      enabled: true,
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
  );
  const visionPresets = JSON.parse(visionStorage[PRESETS_STORAGE_KEY]!) as {
    items: Array<{ id: string; name: string; engine: { modelIds: string[] } }>;
  };
  visionPresets.items.push({
    ...visionPresets.items[0]!,
    id: "ai-vision",
    name: "AI Vision",
    engine: { ...visionPresets.items[0]!.engine, modelIds: ["m-vision"] },
  });
  visionStorage[MODELS_STORAGE_KEY] = JSON.stringify(visionModels);
  visionStorage[PRESETS_STORAGE_KEY] = JSON.stringify(visionPresets);
  const visionApp = await open(APP, {
    ...viewport,
    storage: visionStorage,
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await visionApp.waitFor("id:nav-document-translation");
  await visionApp.press("id:nav-document-translation");
  await visionApp.waitFor("id:document-workspace");
  expect(visionApp.shows("id:document-vision-warning")).toBe(true);
  expect(visionApp.texts()).toContain(
    "The selected preset model does not support images. Choose a vision model.",
  );
  expect(visionApp.shows("id:document-failure")).toBe(false);
  visionApp.onPick(() => [
    { name: "notes.txt", type: "text/plain", data: new TextEncoder().encode("Sun") },
  ]);
  await visionApp.press("id:document-open");
  await visionApp.waitFor("text:notes.txt");
  expect(visionApp.shows("id:document-vision-warning")).toBe(true);
  expect(visionApp.enabled("id:document-start")).toBe(false);

  await visionApp.press("id:document-open-presets");
  await visionApp.waitFor("id:integrations-page");

  await visionApp.press("id:nav-document-translation");
  await visionApp.waitFor("text:notes.txt");
  await visionApp.press("id:document-preset");
  await visionApp.waitFor("role:option[AI Vision]");
  await visionApp.press("role:option[AI Vision]");
  await visionApp.waitUntil(() => !visionApp.shows("id:document-vision-warning"));
  expect(visionApp.enabled("id:document-start")).toBe(true);

  const protocolApp = await open(APP, {
    ...viewport,
    storage: aiPageStorage({
      providerPresetId: "gemini",
      defaultApi: "gemini-interactions",
      baseUrl: "https://generativelanguage.googleapis.com",
      modelKey: "gemini-2.5-pro",
    }),
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await protocolApp.waitFor("id:nav-document-translation");
  await protocolApp.press("id:nav-document-translation");
  await protocolApp.waitFor("id:document-workspace");
  await protocolApp.press("id:document-route");
  await protocolApp.waitFor("role:option[AI parsing]");
  await protocolApp.press("role:option[AI parsing]");
  protocolApp.onPick(() => [
    { name: "notes.txt", type: "text/plain", data: new TextEncoder().encode("Sun") },
  ]);
  await protocolApp.press("id:document-open");
  await protocolApp.waitFor("text:notes.txt");
  await protocolApp.press("id:document-start");
  await protocolApp.waitFor("id:document-failure");
  expect(protocolApp.texts()).toContain(
    "The selected preset model is unavailable or its protocol is not supported. Check Models or choose another preset.",
  );
});

test("document page: allows switching a workbook to Local, names supported formats, and blocks Start", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: aiPageStorage({
      image: true,
      documentPreferences: {
        version: 1,
        presetId: "ai-page",
        route: "ai",
        sourceLanguage: "en",
        targetLanguage: "zh",
      },
    }),
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-workspace");
  app.onPick(() => [
    {
      name: "Budget_2026.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      data: Uint8Array.from([1, 2, 3]),
    },
  ]);
  await app.press("id:document-open");
  await app.waitFor("text:Budget_2026.xlsx");
  expect(app.enabled("id:document-start")).toBe(true);
  const requestsBefore = app.requests().length;
  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  expect(app.accessibility("role:option[Local parsing]")?.disabled).toBe(false);
  await app.press("role:option[Local parsing]");
  await app.waitFor("id:document-format-warning");
  expect(app.texts()).toContain("Local parsing supports TXT, Markdown and DOCX documents.");
  expect(app.texts()).toContain("Budget_2026.xlsx");
  expect(app.enabled("id:document-start")).toBe(false);
  expect(app.requests().length).toBe(requestsBefore);

  await app.press("id:document-route");
  await app.waitFor("role:option[AI parsing]");
  await app.press("role:option[AI parsing]");
  await app.waitUntil(() => !app.shows("id:document-format-warning"));
  expect(app.texts()).toContain("Budget_2026.xlsx");
  expect(app.enabled("id:document-start")).toBe(true);
  expect(app.requests().length).toBe(requestsBefore);
});

test("document page: restored AI route offers the PDFium download without fetching automatically", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: aiPageStorage({
      documentPreferences: {
        version: 1,
        presetId: "ai-page",
        route: "ai",
        sourceLanguage: "en",
        targetLanguage: "zh",
      },
    }),
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules({ getInstalled: () => false }),
        ...testHistory().modules,
      },
    },
    network: {
      "GET https://pdfium-page.example.test/pdfium.tgz": () => {
        throw new Error("download must wait for the user");
      },
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-pdfium-download");
  expect(app.texts().some((text) => text.includes("needs a rendering component"))).toBe(true);
  expect(app.requests().filter((item) => item.url.includes("pdfium"))).toHaveLength(0);
});

test("document page: PDFium download unblocks Start for a selected PDF", async () => {
  let installed = false;
  const app = await open(APP, {
    ...viewport,
    storage: aiPageStorage({
      documentPreferences: {
        version: 1,
        presetId: "ai-page",
        route: "ai",
        sourceLanguage: "en",
        targetLanguage: "zh",
      },
    }),
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules({
          getInstalled: () => installed,
          setInstalled: (value) => {
            installed = value;
          },
        }),
        ...testHistory().modules,
      },
    },
    network: {
      "GET https://pdfium-page.example.test/pdfium.tgz": () => ({
        status: 200,
        body: "abcd",
        delay: 120,
      }),
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-pdfium-download");
  app.onPick(() => [
    {
      name: "Q3_Report.pdf",
      type: "application/pdf",
      data: decodeBase64(Q3_REPORT_PDF_BASE64),
    },
  ]);
  await app.press("id:document-open");
  await app.waitFor("text:Q3_Report.pdf");
  expect(app.enabled("id:document-start")).toBe(false);

  await app.press("id:document-pdfium-download");
  await app.waitFor("id:document-pdfium-progress");
  await app.waitUntil(() => app.enabled("id:document-start"));
  expect(app.shows("id:document-pdfium-notice")).toBe(false);
});

test("document page: cancels a PDFium transfer, retries an error, and survives switching to a workbook", async () => {
  let installed = false;
  let attempts = 0;
  const app = await open(APP, {
    ...viewport,
    storage: aiPageStorage({
      documentPreferences: {
        version: 1,
        presetId: "ai-page",
        route: "ai",
        sourceLanguage: "en",
        targetLanguage: "zh",
      },
    }),
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules({
          getInstalled: () => installed,
          setInstalled: (value) => {
            installed = value;
          },
        }),
        ...testHistory().modules,
      },
    },
    network: {
      "GET https://pdfium-page.example.test/pdfium.tgz": () => {
        attempts += 1;
        if (attempts === 1) {
          return { status: 200, body: "ab", parts: [{ body: "cd", delay: 5_000 }] };
        }
        if (attempts === 2) return { status: 500, body: "" };
        return { status: 200, body: "abcd" };
      },
    },
  });
  await app.waitFor("id:nav-document-translation");
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-pdfium-download");
  await app.press("id:document-pdfium-download");
  await app.waitFor("id:document-pdfium-cancel");
  await app.press("id:document-pdfium-cancel");
  await app.waitFor("id:document-pdfium-download");

  await app.press("id:document-pdfium-download");
  await app.waitFor("id:document-pdfium-retry");
  await app.press("id:document-pdfium-retry");
  await app.waitUntil(() => !app.shows("id:document-pdfium-notice"));
  expect(installed).toBe(true);

  // A non-PDF file on the AI route never shows or needs the PDFium prompt.
  installed = false;
  await app.press("id:document-route");
  await app.waitFor("role:option[AI parsing]");
  await app.keyboard.press("escape");
  app.onPick(() => [
    {
      name: "Budget_2026.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      data: Uint8Array.from([0x50, 0x4b, 0x03, 0x04]),
    },
  ]);
  await app.press("id:document-open");
  await app.waitFor("text:Budget_2026.xlsx");
  expect(app.shows("id:document-pdfium-notice")).toBe(false);
  expect(app.enabled("id:document-start")).toBe(true);
});

test("document page: renders AI progress and cancels a running job without offering Save", async () => {
  let modelCalls = 0;
  const app = await open("./__tests__/ai-progress-app.tsx", {
    ...viewport,
    storage: aiPageStorage({
      documentPreferences: {
        version: 1,
        presetId: "ai-page",
        route: "ai",
        sourceLanguage: "en",
        targetLanguage: "zh",
      },
    }),
    host: {
      params: {
        dataDirectory: `${process.dataDir ?? "target/agent-test-data"}/ai-page-progress-${crypto.randomUUID()}`,
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
    network: {
      [`POST ${AI_PAGE_BASE_URL}/chat/completions`]: () => {
        modelCalls += 1;
        if (modelCalls === 1) {
          return pageToolRound("timeline", {
            action: "create",
            uiLocale: "en",
            steps: [{ id: "work", title: "Translate spreadsheet content" }],
          });
        }
        if (modelCalls === 2) {
          return pageToolRound("timeline", {
            action: "update",
            uiLocale: "en",
            stepId: "work",
            status: "in_progress",
            note: "Translating sheet rows",
            progress: { unit: "sheet", completed: 1, total: 2 },
          });
        }
        return { ...pageAnswerRound(), delay: 1_000 };
      },
    },
  });
  await app.waitFor("id:document-workspace");
  await app.waitFor("text:Sun.txt");
  await app.press("id:document-start");
  await app.waitFor("text:Translating sheet rows · sheet 1/2");
  expect(app.shows("id:document-ai-timeline")).toBe(true);
  expect(app.shows("id:document-ai-progress")).toBe(false);
  expect(app.shows("id:document-cancel-ai")).toBe(true);
  expect(app.shows("id:document-save")).toBe(false);
  await app.press("id:document-cancel-ai");
  await app.waitUntil(() => !app.shows("id:document-cancel-ai"));
  expect(app.texts()).not.toContain("Translating sheet rows · sheet 1/2");
  expect(app.texts()).toContain("Stopped");
  expect(app.texts()).toContain("Translation cancelled");
  expect(app.texts()).toContain("Sun.txt");
  expect(app.shows("id:document-save")).toBe(false);
  expect(app.enabled("id:document-start")).toBe(true);
});

test("document page: explains an uncertain AI send and only confirms an explicit retry for the same task", async () => {
  const app = await open("./__tests__/ai-confirmation-app.tsx", {
    ...viewport,
    storage: aiPageStorage(),
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitUntil(() => app.shows("id:document-start") || app.shows("id:document-retry"));
  expect(app.texts()).toContain(
    "The request may have reached the provider. Retrying can incur another charge.",
  );
  expect(app.shows("id:document-retry")).toBe(true);
  expect(app.shows("id:document-cancel-ai")).toBe(true);
  expect(app.texts()).toContain("resumes:0:");

  await app.press("id:document-cancel-ai");
  await app.waitFor("id:document-start");
  expect(app.shows("id:document-retry")).toBe(false);
  expect(app.texts()).toContain("resumes:0:");

  await app.press("id:document-start");
  await app.waitUntil(() => app.shows("id:document-retry"));
  expect(app.texts()).toContain("resumes:0:");

  await app.press("id:document-target");
  await app.waitFor("role:option[German]");
  await app.press("role:option[German]");
  await app.waitUntil(() => app.shows("id:document-start"));
  expect(app.shows("id:document-retry")).toBe(false);
  expect(app.texts()).toContain("resumes:0:");

  await app.press("id:document-target");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");
  await app.waitUntil(() => app.shows("id:document-start"));
  await app.press("id:document-start");
  await app.waitUntil(() => app.shows("id:document-retry"));
  expect(app.texts()).toContain("resumes:0:");

  await app.press("id:document-retry");
  await app.waitFor("id:document-save");
  expect(app.texts()).toContain("resumes:1:confirm");
});

test("document page: previews the resolved output name and keeps it across a cancelled save", async () => {
  const app = await open("./__tests__/ai-preview-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: { params: { cancelFirstSave: true } },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-save");
  expect(app.texts()).toContain("Will save as Budget_2026.zh.xlsx");
  expect(app.shows("id:document-footer-hint")).toBe(true);

  await app.press("id:document-save");
  await app.waitUntil(() => app.enabled("id:document-save"));
  expect(app.texts()).toContain("Will save as Budget_2026.zh.xlsx");
  expect(app.texts()).not.toContain("Saved to C:\\Out\\Budget_2026.zh.xlsx");

  await app.press("id:document-save");
  await app.waitFor("text:Saved");
  expect(app.texts()).toContain("Saved to C:\\Out\\Budget_2026.zh.xlsx");
  expect(app.texts()).not.toContain("Will save as Budget_2026.zh.xlsx");
});

test("document page: shows Timeline reading and planning states, dynamic steps, windows, and independent disclosures", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({
      documentPreferences: {
        version: 1,
        presetId: "ai-page",
        route: "ai",
        sourceLanguage: "en",
        targetLanguage: "zh",
      },
    }),
    host: { params: { fileName: "Q3_Report.pdf", mediaType: "application/pdf" } },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-ai-timeline");
  expect(app.texts()).toContain("Reading document");
  expect(app.shows("id:document-timeline-completed")).toBe(false);
  expect(app.shows("id:document-timeline-steps")).toBe(false);
  expect(app.shows("id:document-ai-progress")).toBe(false);

  await app.host.send("activity", {
    id: "read-result",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: '{"ok":true}',
  });
  await app.waitFor("text:Planning translation");
  expect(app.shows("id:document-timeline-completed")).toBe(false);

  const pendingPlan = [
    { id: "terms", title: "Align budget terms" },
    { id: "headers", title: "Translate category headers" },
    { id: "notes", title: "Translate department notes" },
    { id: "sheets", title: "Adjust sheet names and widths" },
    { id: "review", title: "Check formulas and references" },
    { id: "output", title: "Validate the budget workbook" },
  ];
  await app.host.send("timeline", pageTimeline(pendingPlan));
  await app.waitFor("text:Plan ready");
  expect(app.texts()).toContain("0 of 6 complete");
  expect(app.texts()).toContain("Process");
  for (const title of pendingPlan.map((step) => step.title)) {
    expect(app.texts()).toContain(title);
  }
  expect(app.shows("id:document-timeline-all-toggle")).toBe(false);
  expect(app.texts()).not.toContain("Collapse section");
  expect(app.shows("id:document-timeline-details")).toBe(false);

  await app.host.send(
    "timeline",
    pageTimeline(
      [
        { ...pendingPlan[0]!, status: "completed" },
        { ...pendingPlan[1]!, status: "completed" },
        { ...pendingPlan[2]!, status: "completed" },
        { ...pendingPlan[3]!, status: "completed" },
        {
          ...pendingPlan[4]!,
          status: "in_progress",
          note: "Checking expense references",
          progress: { unit: "sheet", completed: 5, total: 6 },
        },
        pendingPlan[5]!,
      ],
      "review",
    ),
  );
  await app.waitFor("text:Step 5 of 6 · Check formulas and references");
  expect(app.texts()).toContain("4 of 6 complete");
  expect(app.texts()).toContain("Checking expense references · sheet 5/6");
  expect(app.texts()).toContain("Completed");
  expect(app.texts()).toContain("In progress");
  expect(app.texts()).toContain("Pending");
  expect(app.texts()).not.toContain("Align budget terms");
  expect(app.texts()).not.toContain("Translate category headers");
  expect(app.texts()).not.toContain("Translate department notes");
  expect(app.texts()).toContain("Adjust sheet names and widths");
  expect(app.texts()).toContain("Validate the budget workbook");
  expect(app.texts()).toContain("Expand all");
  expect(app.shows("id:document-timeline-segment-terms")).toBe(true);
  expect(app.shows("id:document-timeline-segment-output")).toBe(true);
  expect(app.shows("id:document-cancel-ai")).toBe(true);
  expect(app.shows("id:document-save")).toBe(false);

  await app.host.send("activity", { id: "call-1", kind: "tool-call", tool: "doc_extract" });
  await app.host.send("activity", {
    id: "result-1",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: '{"ok":true}',
  });
  expect(app.texts()).not.toContain("Running content extraction…");

  await app.press("id:document-timeline-all-toggle");
  await app.waitFor("text:Translate department notes");
  expect(app.texts()).toContain("Collapse section");
  expect(app.shows("id:document-timeline-details")).toBe(false);

  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-timeline-details");
  expect(app.texts()).toContain("Hide details");
  expect(app.texts()).toContain("Running content extraction…");
  expect(app.texts()).toContain("Completed: content extraction");
  expect(app.texts()).not.toContain("doc_extract");
  expect(app.texts()).not.toContain('{"ok":true}');
  expect(app.texts()).toContain("Translate department notes");

  await app.press("id:document-timeline-details-toggle");
  await app.waitUntil(() => !app.shows("id:document-timeline-details"));
  expect(app.texts()).toContain("Translate department notes");

  await app.press("id:document-timeline-all-toggle");
  await app.waitUntil(() => !app.shows("text:Translate department notes"));
  expect(app.shows("id:document-timeline-details")).toBe(false);

  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-timeline-details");
  expect(app.texts()).not.toContain("Translate department notes");
});

test("document page: localizes a short workbook Timeline with provided sheet counts", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    locale: "zh-CN",
    storage: {
      ...aiPageStorage({ image: true }),
      "settings.language": "zh-CN",
    },
    host: {
      params: {
        fileName: "Budget_2026.xlsx",
        mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("text:正在读取文档");
  await app.host.send("activity", {
    id: "read-result",
    kind: "tool-result",
    tool: "doc_extract",
    failed: false,
    detail: '{"ok":true}',
  });
  await app.waitFor("text:正在规划翻译");
  await app.host.send(
    "timeline",
    pageTimeline(
      [
        { id: "cells", title: "翻译工作表内容", status: "completed" },
        {
          id: "check",
          title: "校验并生成工作簿",
          status: "in_progress",
          note: "正在核对公式",
          progress: { unit: "sheet", completed: 2, total: 4 },
        },
      ],
      "check",
    ),
  );
  await app.waitFor("text:第 2 / 2 步 · 校验并生成工作簿");
  expect(app.texts()).toContain("已完成 1 / 2");
  expect(app.texts()).toContain("正在核对公式 · 工作表 2/4");
  expect(app.texts()).toContain("已完成");
  expect(app.texts()).toContain("进行中");
  expect(app.texts()).toContain("翻译工作表内容");
  expect(app.texts()).toContain("处理过程");
  expect(app.shows("id:document-timeline-all-toggle")).toBe(false);
  expect(app.texts()).toContain("查看详细日志");
  expect(app.texts()).not.toContain("正在分析 PDF 版面");
  expect(app.texts()).not.toContain("Reviewing PDF layout");
});

test("document page: localizes the longer Timeline process and its expand and collapse labels", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    locale: "zh-CN",
    storage: {
      ...aiPageStorage({ image: true }),
      "settings.language": "zh-CN",
    },
    host: {
      params: {
        fileName: "Q3_Report.pdf",
        mediaType: "application/pdf",
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-ai-timeline");
  await app.host.send(
    "timeline",
    pageTimeline(
      [
        { id: "extract", title: "提取文档内容", status: "completed" },
        { id: "layout", title: "分析文档版面", status: "completed" },
        { id: "translate", title: "翻译文档内容", status: "in_progress" },
        { id: "typeset", title: "排版中文页面", status: "pending" },
        { id: "preview", title: "预览译文版式", status: "pending" },
        { id: "publish", title: "发布译文文档", status: "pending" },
      ],
      "translate",
    ),
  );
  await app.waitFor("text:第 3 / 6 步 · 翻译文档内容");
  expect(app.texts()).toContain("处理过程");
  expect(app.texts()).toContain("展开全部");
  expect(app.texts()).not.toContain("收起部分");
  expect(app.texts()).not.toContain("发布译文文档");

  await app.press("id:document-timeline-all-toggle");
  await app.waitFor("text:发布译文文档");
  expect(app.texts()).toContain("收起部分");
  expect(app.texts()).not.toContain("展开全部");

  await app.press("id:document-timeline-all-toggle");
  await app.waitFor("text:展开全部");
  expect(app.texts()).not.toContain("发布译文文档");
  expect(app.texts()).not.toContain("收起部分");
});

test("document page: keeps details collapsed, bounds activity, and shows only safe failure data", async () => {
  const activities = [
    ...Array.from({ length: 48 }, (_, index) => ({
      id: `old-${index}`,
      kind: "tool-result" as const,
      tool: "doc_extract",
      failed: false,
      detail: '{"ok":true}',
    })),
    { id: "call-compile", kind: "tool-call" as const, tool: "pdf_compile_typst" },
    {
      id: "result-compile",
      kind: "tool-result" as const,
      tool: "pdf_compile_typst",
      failed: true,
      detail:
        '{"ok":false,"pageCount":4,"diagnostic":{"severity":"error","line":12,"column":3},"omittedDiagnostics":1}',
    },
    { id: "attempt-2", kind: "attempt" as const, attempt: 2 },
    { id: "call-finalize", kind: "tool-call" as const, tool: "doc_finalize" },
  ];
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "Q3_Report.pdf",
        mediaType: "application/pdf",
        activities,
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.host.send(
    "timeline",
    pageTimeline([{ id: "layout", title: "Validate PDF layout", status: "in_progress" }], "layout"),
  );
  await app.waitFor("text:Step 1 of 1 · Validate PDF layout");
  expect(app.shows("id:document-timeline-details")).toBe(false);
  expect(app.texts()).not.toContain("Running translated layout compilation…");
  expect(app.texts()).not.toContain("earlier events omitted");
  expect(app.texts()).not.toContain("Failure code");

  await app.host.send("documentEvent", {
    type: "operation-start",
    operation: "compile",
    stepId: "layout",
  });
  await app.host.send("documentEvent", {
    type: "operation-rejected",
    operation: "compile",
    stepId: "layout",
    reason: "native",
  });
  await app.waitFor("text:Issue detected");
  expect(app.texts()).toContain("The PDF layout could not be generated.");
  await app.host.send("result", {
    ok: false,
    cancelled: false,
    code: "model",
    reason: "model_error",
    detail: "raw provider body confidential",
  });
  await app.waitFor("id:document-failure");
  expect(app.texts()).toContain(
    "The selected preset model is unavailable or its protocol is not supported. Check Models or choose another preset.",
  );
  expect(app.texts()).toContain("Failed");
  expect(app.texts()).not.toContain("raw provider body confidential");
  expect(app.texts()).not.toContain("model_error");
  expect(app.texts()).not.toContain("Automatic correction failed");
  expect(app.shows("id:document-start")).toBe(true);
  expect(app.shows("id:document-cancel-ai")).toBe(false);
  expect(app.shows("id:document-failure-detail")).toBe(false);

  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-timeline-details");
  expect(app.texts()).toContain("Failure code: model");
  expect(app.texts()).toContain("2 earlier events omitted");
  expect(app.texts()).toContain("Running translated layout compilation…");
  expect(app.texts()).toContain(
    "translated layout compilation failed · 4 pages · line 12, column 3 · 1 more diagnostic",
  );
  expect(app.texts()).toContain("Retry attempt 2");
  expect(app.texts()).toContain("Running translation validation and publishing…");
  expect(app.texts()).not.toContain("pdf_compile_typst");
  expect(app.texts()).not.toContain("doc_finalize");
  expect(app.texts()).not.toContain("pageCount");
  expect(app.texts()).not.toContain("omittedDiagnostics");
  expect(app.texts()).not.toContain("raw provider body confidential");
});
test("document page: explains retries and automatic recovery only after real layout failures", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: { params: { fileName: "Q3_Report.pdf", mediaType: "application/pdf" } },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.host.send(
    "timeline",
    pageTimeline(
      [{ id: "work", title: "Translate and lay out PDF", status: "in_progress" }],
      "work",
    ),
  );
  await app.waitFor("text:Step 1 of 1 · Translate and lay out PDF");

  const rejected = async () => {
    await app.host.send("documentEvent", {
      type: "operation-rejected",
      operation: "compile",
      stepId: "work",
      reason: "native",
    });
  };
  const startCompile = async () => {
    await app.host.send("documentEvent", {
      type: "operation-start",
      operation: "compile",
      stepId: "work",
    });
  };
  const editSource = async () => {
    await app.host.send("documentEvent", {
      type: "workspace-write",
      stepId: "work",
      target: "typst-source",
      correction: true,
    });
  };

  await startCompile();
  expect(app.texts()).not.toContain("Issue detected");
  await rejected();
  await app.waitFor("text:Issue detected");
  expect(app.texts()).toContain("The PDF layout could not be generated.");
  expect(app.texts()).not.toContain("Automatic correction failed");

  await editSource();
  await app.waitFor("text:Correcting automatically");
  await startCompile();
  await app.waitFor("text:Retrying · attempt 1");
  await rejected();
  await app.waitFor("text:Issue detected");
  await editSource();
  await startCompile();
  await app.waitFor("text:Retrying · attempt 2");
  await rejected();
  await app.waitFor("text:Issue detected");
  await editSource();
  await startCompile();
  await app.waitFor("text:Retrying · attempt 3");
  await app.host.send("documentEvent", {
    type: "operation-succeeded",
    operation: "compile",
    stepId: "work",
  });
  await app.waitFor("text:Corrected automatically · 3 retries");
  expect(app.texts()).toContain(
    "The PDF layout could not be generated. Corrected automatically after 3 retries.",
  );
  expect(app.texts()).not.toContain("Automatic correction failed");

  await app.host.send("result", {
    ok: true,
    bytes: [1, 2, 3],
    format: "pdf",
    byteLength: 3,
    targetLanguage: "zh",
    sourceLanguage: "en",
  });
  await app.waitFor("id:document-save");
  expect(app.texts()).toContain("Translation complete");
  expect(app.texts()).toContain("1 of 1 complete");
  expect(app.texts()).toContain("Corrected automatically · 3 retries");
  expect(app.shows("id:document-cancel-ai")).toBe(false);
});

test("document page: offers operation-specific Retry actions and marks manual recovery", async () => {
  const validation = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "notes.txt",
        mediaType: "text/plain",
        resume: true,
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await validation.waitFor("id:document-start");
  await validation.press("id:document-start");
  await validation.host.send(
    "timeline",
    pageTimeline(
      [{ id: "work", title: "Translate and validate text", status: "in_progress" }],
      "work",
    ),
  );
  await validation.host.send("documentEvent", {
    type: "operation-start",
    operation: "validate-output",
    stepId: "work",
  });
  await validation.host.send("documentEvent", {
    type: "operation-rejected",
    operation: "validate-output",
    stepId: "work",
    reason: "native",
  });
  await validation.host.send("documentEvent", {
    type: "workspace-write",
    stepId: "work",
    target: "candidate-output",
    correction: true,
  });
  await validation.waitFor("text:Correcting automatically");
  await validation.host.send("result", {
    ok: false,
    cancelled: false,
    code: "invalid-output",
  });
  await validation.waitFor("id:document-retry");
  expect(validation.texts()).toContain("Retry validation");
  expect(validation.texts()).toContain("Failed");
  expect(validation.texts()).not.toContain("Automatic correction failed");
  expect(validation.shows("id:document-cancel-ai")).toBe(true);

  await validation.press("id:document-retry");
  await validation.waitFor("text:Correcting automatically");
  await validation.host.send("documentEvent", {
    type: "operation-start",
    operation: "validate-output",
    stepId: "work",
  });
  await validation.waitFor("text:Retrying · attempt 1");
  await validation.host.send("documentEvent", {
    type: "operation-succeeded",
    operation: "validate-output",
    stepId: "work",
  });
  await validation.waitFor("text:Retry succeeded");
  expect(validation.texts()).not.toContain("Corrected automatically");
  await validation.host.send("resumeResult", {
    ok: true,
    bytes: [1, 2, 3],
    format: "txt",
    byteLength: 3,
    targetLanguage: "zh",
    sourceLanguage: "en",
  });
  await validation.waitFor("id:document-save");
  expect(validation.texts()).toContain("Translation complete");
  expect(validation.texts()).toContain("1 of 1 complete");
  expect(validation.texts()).toContain("Retry succeeded");

  const office = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "letter.docx",
        mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        resume: true,
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await office.waitFor("id:document-start");
  await office.press("id:document-start");
  await office.host.send(
    "timeline",
    pageTimeline(
      [{ id: "work", title: "Translate and edit document", status: "in_progress" }],
      "work",
    ),
  );
  await office.host.send("documentEvent", {
    type: "operation-start",
    operation: "apply-edits",
    stepId: "work",
  });
  await office.host.send("documentEvent", {
    type: "operation-rejected",
    operation: "apply-edits",
    stepId: "work",
    reason: "native",
  });
  await office.waitFor("text:Issue detected");
  expect(office.texts()).toContain("The document edits could not be applied.");
  await office.host.send("result", {
    ok: false,
    cancelled: false,
    code: "empty-response",
  });
  await office.waitFor("id:document-retry");
  expect(office.texts()).toContain("Retry edits");
  expect(office.texts()).not.toContain("Retry validation");
  await office.press("id:document-cancel-ai");
  await office.waitFor("id:document-start");
  expect(office.shows("id:document-retry")).toBe(false);
  expect(office.texts()).toContain("Stopped");
  expect(office.texts()).not.toContain("In progress");
  expect(office.enabled("id:document-start")).toBe(true);

  const pdf = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "Q3_Report.pdf",
        mediaType: "application/pdf",
        resume: true,
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await pdf.waitFor("id:document-start");
  await pdf.press("id:document-start");
  await pdf.host.send(
    "timeline",
    pageTimeline(
      [{ id: "work", title: "Translate and lay out PDF", status: "in_progress" }],
      "work",
    ),
  );
  await pdf.host.send("documentEvent", {
    type: "operation-start",
    operation: "compile",
    stepId: "work",
  });
  await pdf.host.send("documentEvent", {
    type: "operation-rejected",
    operation: "compile",
    stepId: "work",
    reason: "native",
  });
  await pdf.waitFor("text:Issue detected");
  await pdf.host.send("result", {
    ok: false,
    cancelled: false,
    code: "empty-response",
  });
  await pdf.waitFor("id:document-retry");
  expect(pdf.texts()).toContain("Retry layout");
  expect(pdf.texts()).toContain("The PDF layout could not be generated.");
  expect(pdf.texts()).not.toContain("Automatic correction failed");
});
test("document page: prominent agent failure names its stage and exact exception message", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "notes.txt",
        mediaType: "text/plain",
        fail: {
          code: "model",
          failureCategory: "agentError",
          failureTechnical: {
            stage: "await-model",
            reason: "exception",
            errorName: "SessionFailed",
            message: "Session failed after a storage error; close and reopen it",
            lastActivity: "doc_inspect:completed",
            stack: "at SessionFailed (bundle.js:46126:3)",
            causes: [
              {
                errorName: "Error",
                message: "database is locked",
                stack: "at commit (bundle.js:56000:13)",
              },
            ],
          },
        },
      },
    },
    modules: { "langnext-native": testHistory().modules },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-failure");
  expect(app.texts()).toContain(
    "The translation agent stopped during Waiting for the model response: Error: database is locked. Expand details for the error stack.",
  );
  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-failure-technical");
  expect(app.texts()).toContain("Failing stage: Waiting for the model response");
  expect(app.texts()).toContain("Last agent activity: doc_inspect:completed");
  expect(app.texts()).toContain("Session failed after a storage error; close and reopen it");
  expect(app.texts()).toContain("Caused by 1: Error");
  expect(app.texts()).toContain("database is locked");
  expect(app.texts()).toContain("at commit (bundle.js:56000:13)");
});

test("document page: shows actionable categorized model failure without exposing raw provider detail", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "Invoice.pdf",
        mediaType: "application/pdf",
        fail: {
          code: "model",
          reason: "provider reason marker",
          detail: "raw provider body confidential",
          failureCategory: "authentication",
          httpStatus: 401,
          failureTechnical: {
            stage: "await-model",
            reason: "model_error",
            errorName: "ProviderError",
            message: "Authentication failed (HTTP 401).",
            stack: "at runJob (src/features/document-translation/agent/ai-job.ts:123:9)",
            lastActivity: "doc_inspect:completed",
          },
        },
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-failure");
  expect(app.texts()).toContain(
    "The provider rejected authentication (HTTP 401). Check the API key and account permissions in Models.",
  );
  expect(app.texts()).not.toContain("raw provider body confidential");
  expect(app.texts()).not.toContain("provider reason marker");
  expect(app.shows("id:document-timeline-details")).toBe(false);
  expect(app.enabled("id:document-start")).toBe(true);
  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-failure-technical");
  expect(app.texts()).toContain("Failing stage: Waiting for the model response");
  expect(app.texts()).toContain("Reason: model_error");
  expect(app.texts()).toContain("Error: ProviderError");
  expect(app.texts()).toContain("Last agent activity: doc_inspect:completed");
  expect(app.texts()).toContain("Authentication failed (HTTP 401).");
  expect(app.texts()).toContain(
    "at runJob (src/features/document-translation/agent/ai-job.ts:123:9)",
  );
  expect(app.texts()).not.toContain("raw provider body confidential");
});

test("document page: translates PDF activity identifiers into readable Chinese progress text", async () => {
  const repeated = [
    { id: "call-render-1", kind: "tool-call" as const, tool: "pdf_render" },
    {
      id: "result-render-1",
      kind: "tool-result" as const,
      tool: "pdf_render",
      failed: false,
      detail: '{"ok":true,"stepOrdinal":2}',
    },
    { id: "call-overlay-1", kind: "tool-call" as const, tool: "pdf_overlay_page" },
    {
      id: "result-overlay-1",
      kind: "tool-result" as const,
      tool: "pdf_overlay_page",
      failed: false,
      detail: '{"ok":true,"stepOrdinal":2}',
    },
    { id: "call-render-2", kind: "tool-call" as const, tool: "pdf_render" },
    {
      id: "result-render-2",
      kind: "tool-result" as const,
      tool: "pdf_render",
      failed: false,
      detail: '{"ok":true,"stepOrdinal":2,"counts":{"completed":0,"total":1}}',
    },
    { id: "call-overlay-2", kind: "tool-call" as const, tool: "pdf_overlay_page" },
    {
      id: "result-overlay-2",
      kind: "tool-result" as const,
      tool: "pdf_overlay_page",
      failed: false,
      detail: '{"ok":true,"stepOrdinal":2,"counts":{"completed":0,"total":1}}',
    },
    { id: "call-render-3", kind: "tool-call" as const, tool: "pdf_render" },
    {
      id: "result-render-3",
      kind: "tool-result" as const,
      tool: "pdf_render",
      failed: false,
      detail: '{"ok":true,"stepOrdinal":2,"counts":{"completed":0,"total":1}}',
    },
    { id: "call-ocr", kind: "tool-call" as const, tool: "ocr_region" },
    {
      id: "result-ocr",
      kind: "tool-result" as const,
      tool: "ocr_region",
      failed: false,
      detail: '{"ok":true,"stepOrdinal":2,"counts":{"completed":0,"total":1}}',
    },
    { id: "call-unknown", kind: "tool-call" as const, tool: "not_a_known_tool" },
  ];
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    locale: "zh-CN",
    storage: { ...aiPageStorage({ image: true }), "settings.language": "zh-CN" },
    host: {
      params: {
        fileName: "Invoice.pdf",
        mediaType: "application/pdf",
        activities: repeated,
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.host.send(
    "timeline",
    pageTimeline([{ id: "translate", title: "翻译文档", status: "in_progress" }], "translate"),
  );
  await app.waitFor("text:第 1 / 1 步 · 翻译文档");
  expect(app.texts()).not.toContain("正在渲染 PDF 预览…");
  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-timeline-details");
  const texts = app.texts();
  expect(texts.filter((text) => text === "正在渲染 PDF 预览…")).toHaveLength(3);
  expect(texts.filter((text) => text === "正在生成译文页面…")).toHaveLength(2);
  expect(texts.filter((text) => text === "已完成：渲染 PDF 预览 · 进度 0/1")).toHaveLength(2);
  expect(texts.filter((text) => text === "已完成：生成译文页面 · 进度 0/1")).toHaveLength(1);
  expect(texts).toContain("已完成：渲染 PDF 预览");
  expect(texts).toContain("正在识别图片文字…");
  expect(texts).toContain("已完成：识别图片文字 · 进度 0/1");
  expect(texts).toContain("正在处理文档…");
  for (const raw of [
    "pdf_render",
    "pdf_overlay_page",
    "ocr_region",
    "not_a_known_tool",
    "stepOrdinal",
    "counts",
    '{"ok":true',
  ]) {
    expect(texts.join("\n")).not.toContain(raw);
  }
});

test("document page: active Timeline segment exposes slanted sweep and rests under reduced motion", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    width: 1040,
    height: 960,
    platform: "windows",
    clock: {},
    reducedMotion: false,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "notes.txt",
        mediaType: "text/plain",
      },
    },
  });
  app.clock!.pause();
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.host.send(
    "timeline",
    pageTimeline(
      [
        { id: "done", title: "Extract source content", status: "completed" },
        { id: "work", title: "Translate the document", status: "in_progress" },
        { id: "next", title: "Review the result", status: "pending" },
      ],
      "work",
    ),
  );
  await app.waitFor("text:Step 2 of 3 · Translate the document");
  expect(app.shows("id:document-timeline-segment-sweep-work")).toBe(true);
  expect(app.shows("id:document-timeline-segment-sweep-done")).toBe(false);
  const segment = app.layout("id:document-timeline-segment-work")!;
  const sweep = app.layout("id:document-timeline-segment-sweep-work")!;
  expect(sweep.width).toBeGreaterThan(segment.width + 20);
  expect(sweep.x).toBeLessThan(segment.x);
  if (process.env.LANGNEXT_VISUAL_DIR) {
    await app.screenshot(`${process.env.LANGNEXT_VISUAL_DIR}/timeline-stripe-motion-start.png`);
  }
  await app.clock!.runFor(450);
  expect(app.layout("id:document-timeline-segment-sweep-work")!.width).toBe(sweep.width);
  if (process.env.LANGNEXT_VISUAL_DIR) {
    await app.screenshot(`${process.env.LANGNEXT_VISUAL_DIR}/timeline-stripe-motion-mid.png`);
  }
  await app.clock!.runFor(450);
  expect(app.layout("id:document-timeline-segment-sweep-work")!.width).toBe(sweep.width);

  const still = await open("./__tests__/ai-stage-app.tsx", {
    width: 1040,
    height: 960,
    platform: "windows",
    clock: {},
    reducedMotion: true,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "notes.txt",
        mediaType: "text/plain",
      },
    },
  });
  still.clock!.pause();
  await still.waitFor("id:document-start");
  await still.press("id:document-start");
  await still.host.send(
    "timeline",
    pageTimeline(
      [
        { id: "done", title: "Extract source content", status: "completed" },
        { id: "work", title: "Translate the document", status: "in_progress" },
        { id: "next", title: "Review the result", status: "pending" },
      ],
      "work",
    ),
  );
  await still.waitFor("text:Step 2 of 3 · Translate the document");
  expect(still.shows("id:document-timeline-segment-sweep-work")).toBe(true);
  const staticSweep = still.layout("id:document-timeline-segment-sweep-work")!;
  await still.clock!.runFor(450);
  expect(still.layout("id:document-timeline-segment-sweep-work")!.width).toBe(staticSweep.width);
  if (process.env.LANGNEXT_VISUAL_DIR) {
    await still.screenshot(`${process.env.LANGNEXT_VISUAL_DIR}/timeline-stripe-motion-reduced.png`);
  }
});

test("document page: Timeline layout 1040 uses one aligned desktop card hierarchy", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    width: 1040,
    height: 960,
    platform: "windows",
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "Annual-Budget-2026.xlsx",
        mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-ai-timeline");
  const pendingPlan = [
    { id: "terms", title: "Align budget terms" },
    { id: "headers", title: "Translate category headers" },
    { id: "notes", title: "Translate department notes" },
    { id: "sheets", title: "Adjust sheet names and widths" },
    { id: "review", title: "Check formulas and references" },
    { id: "output", title: "Validate the budget workbook" },
  ];
  await app.host.send(
    "timeline",
    pageTimeline(
      [
        ...pendingPlan.slice(0, 4).map((step) => ({ ...step, status: "completed" as const })),
        {
          ...pendingPlan[4]!,
          status: "in_progress",
          note: "Checking expense references",
          progress: { unit: "sheet", completed: 5, total: 6 },
        },
        pendingPlan[5]!,
      ],
      "review",
    ),
  );
  await app.waitFor("text:Step 5 of 6 · Check formulas and references");
  const header = app.layout("id:document-file-header")!;
  const icon = app.layout("id:document-file-icon")!;
  const name = app.layout("id:document-file-name")!;
  const meta = app.layout("id:document-file-meta")!;
  const badge = app.layout("id:document-status-badge")!;
  const summary = app.layout("id:document-timeline-summary")!;
  const heading = app.layout("id:document-timeline-heading")!;
  const count = app.layout("id:document-timeline-completed")!;
  const segments = app.layout("id:document-timeline-segments")!;
  const processPanel = app.layout("id:document-timeline-process")!;
  const processTitle = app.layout("id:document-timeline-process-title")!;
  const details = app.layout("id:document-timeline-details-toggle")!;
  const title = app.layout("id:document-timeline-step-title-review")!;
  const status = app.layout("id:document-timeline-step-status-review")!;
  expect(name.x).toBeGreaterThanOrEqual(icon.x + icon.width);
  expect(meta.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
  expectInside(badge, header);
  expect(header.x + header.width - (badge.x + badge.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(header.width - processPanel.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(header.x - processPanel.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(segments.width - processPanel.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(segments.x - processPanel.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(summary.width - processPanel.width)).toBeLessThanOrEqual(1);
  expect(heading.x).toBeLessThan(count.x);
  expectInside(heading, summary);
  expectInside(count, summary);
  expectInside(processTitle, processPanel);
  expectInside(details, processPanel);
  expect(rectanglesOverlap(processTitle, details)).toBe(false);
  expect(rectanglesOverlap(heading, details)).toBe(false);
  expect(Math.abs(title.y - status.y)).toBeLessThan(20);
  expect(status.x).toBeGreaterThanOrEqual(title.x + title.width - 1);
  const cancel = app.layout("id:document-cancel-ai")!;
  expect(cancel.y).toBeGreaterThanOrEqual(processPanel.y + processPanel.height);
  if (process.env.LANGNEXT_VISUAL_DIR) {
    await app.screenshot(`${process.env.LANGNEXT_VISUAL_DIR}/timeline-followup-1040-en-light.png`);
  }
});

test("document page: Timeline layout 375 wraps the summary, disclosures, statuses, and footer without overlap", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    width: 375,
    height: 960,
    platform: "windows",
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "Annual-Budget-2026.xlsx",
        mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-ai-timeline");
  const pendingPlan = [
    { id: "terms", title: "Align budget terms" },
    { id: "headers", title: "Translate category headers" },
    { id: "notes", title: "Translate department notes" },
    { id: "sheets", title: "Adjust sheet names and widths" },
    { id: "review", title: "Check formulas and references" },
    { id: "output", title: "Validate the budget workbook" },
  ];
  await app.host.send(
    "timeline",
    pageTimeline(
      [
        ...pendingPlan.slice(0, 4).map((step) => ({ ...step, status: "completed" as const })),
        {
          ...pendingPlan[4]!,
          status: "in_progress",
          note: "Checking expense references",
          progress: { unit: "sheet", completed: 5, total: 6 },
        },
        pendingPlan[5]!,
      ],
      "review",
    ),
  );
  await app.waitFor("text:Step 5 of 6 · Check formulas and references");
  const card = app.layout("id:document-card")!;
  const header = app.layout("id:document-file-header")!;
  const icon = app.layout("id:document-file-icon")!;
  const name = app.layout("id:document-file-name")!;
  const badge = app.layout("id:document-status-badge")!;
  const summary = app.layout("id:document-timeline-summary")!;
  const heading = app.layout("id:document-timeline-heading")!;
  const count = app.layout("id:document-timeline-completed")!;
  const processPanel = app.layout("id:document-timeline-process")!;
  const processTitle = app.layout("id:document-timeline-process-title")!;
  const details = app.layout("id:document-timeline-details-toggle")!;
  const allToggle = app.layout("id:document-timeline-all-toggle")!;
  const title = app.layout("id:document-timeline-step-title-review")!;
  const status = app.layout("id:document-timeline-step-status-review")!;
  const detail = app.layout("id:document-timeline-step-detail-review")!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(376);
  expectInside(header, card);
  expect(name.x).toBeGreaterThanOrEqual(icon.x + icon.width);
  expectInside(badge, header);
  expectInside(summary, card);
  expectInside(heading, summary);
  expectInside(count, summary);
  expectInside(processPanel, card);
  expectInside(processTitle, processPanel);
  expectInside(details, processPanel);
  expectInside(allToggle, processPanel);
  expectInside(title, processPanel);
  expectInside(status, processPanel);
  expectInside(detail, processPanel);
  expect(rectanglesOverlap(heading, details)).toBe(false);
  expect(rectanglesOverlap(heading, allToggle)).toBe(false);
  expect(rectanglesOverlap(processTitle, details)).toBe(false);
  expect(rectanglesOverlap(allToggle, details)).toBe(false);
  expect(rectanglesOverlap(title, status)).toBe(false);
  expect(rectanglesOverlap(status, detail)).toBe(false);
  expect(status.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
  expect(status.x).toBeLessThanOrEqual(title.x + 1);
  expect(detail.y).toBeGreaterThanOrEqual(status.y + status.height - 1);
  expect(detail.x).toBeLessThanOrEqual(title.x + 1);
  expect(app.shows("id:document-timeline-step-review")).toBe(true);
  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-timeline-details");
  expect(app.shows("id:document-timeline-step-review")).toBe(true);
  expect(app.shows("id:document-cancel-ai")).toBe(true);
  await app.press("id:document-timeline-all-toggle");
  await app.waitFor("text:Align budget terms");
  expect(app.shows("id:document-timeline-step-review")).toBe(true);
  expect(app.shows("id:document-timeline-details")).toBe(true);
  const cancel = app.layout("id:document-cancel-ai")!;
  expect(cancel.width).toBeGreaterThan(0);
  expect(cancel.height).toBeGreaterThan(0);
  expect(cancel.x).toBeGreaterThanOrEqual(card.x);
  expect(cancel.x + cancel.width).toBeLessThanOrEqual(card.x + card.width + 1);
  expect(cancel.y).toBeGreaterThanOrEqual(0);
  expect(cancel.y + cancel.height).toBeLessThanOrEqual(961);
  if (process.env.LANGNEXT_VISUAL_DIR) {
    await app.screenshot(`${process.env.LANGNEXT_VISUAL_DIR}/timeline-followup-375-en-light.png`);
  }
});

test("document page: Timeline layout variants wrap long localized content under reduced motion", async () => {
  const longTitle = "a".repeat(17) + "📊" + "b".repeat(15);
  const longNote =
    "Checking expense references, formulas, and balances for every department before publishing the translated workbook."
      .slice(0, 120)
      .padEnd(120, "y");
  const longDetail = JSON.stringify({ ok: true, note: "x".repeat(180) });
  for (const [width, theme] of [
    [375, "dark"],
    [1040, "light"],
  ] as const) {
    const app = await open("./__tests__/ai-stage-app.tsx", {
      width,
      height: 960,
      platform: "windows",
      locale: "zh-CN",
      colorScheme: theme,
      reducedMotion: true,
      storage: {
        ...aiPageStorage({ image: true }),
        "settings.language": "zh-CN",
      },
      host: {
        params: {
          fileName: "Annual-Budget-2026.xlsx",
          mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          activities: [
            { id: "call", kind: "tool-call", tool: "doc_extract" },
            {
              id: "result",
              kind: "tool-result",
              tool: "doc_extract",
              failed: false,
              detail: longDetail,
            },
          ],
        },
      },
    });
    await app.waitFor("id:document-start");
    await app.press("id:document-start");
    await app.waitFor("id:document-ai-timeline");
    const steps = Array.from({ length: 24 }, (_, index) => ({
      id: `step${index + 1}`,
      title: index === 23 ? longTitle : `翻译步骤 ${index + 1}`,
      status: index < 23 ? ("completed" as const) : ("in_progress" as const),
      ...(index === 23
        ? { note: longNote, progress: { unit: "sheet" as const, completed: 24, total: 24 } }
        : {}),
    }));
    await app.host.send("timeline", pageTimeline(steps, "step24"));
    await app.waitFor(`text:${longTitle}`);
    expect(app.texts()).toContain(longTitle);
    const card = app.layout("id:document-card")!;
    const heading = app.layout("id:document-timeline-heading")!;
    const summary = app.layout("id:document-timeline-summary")!;
    const processPanel = app.layout("id:document-timeline-process")!;
    const title = app.layout("id:document-timeline-step-title-step24")!;
    const status = app.layout("id:document-timeline-step-status-step24")!;
    const detail = app.layout("id:document-timeline-step-detail-step24")!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(width + 1);
    expectInside(heading, summary);
    expectInside(processPanel, card);
    expectInside(title, processPanel);
    expectInside(status, processPanel);
    expectInside(detail, processPanel);
    expect(heading.height).toBeGreaterThanOrEqual(20);
    expect(title.height).toBeGreaterThanOrEqual(20);
    expect(detail.height).toBeGreaterThanOrEqual(16);
    if (width === 375) {
      expect(heading.height).toBeGreaterThan(20);
      expect(title.height).toBeGreaterThanOrEqual(20);
      expect(detail.height).toBeGreaterThan(20);
    }
    expect(rectanglesOverlap(title, status)).toBe(false);
    if (width === 375) {
      expect(status.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    }
    await app.press("id:document-timeline-details-toggle");
    await app.waitFor("id:document-timeline-details");
    expect(app.shows("id:document-timeline-step-step24")).toBe(true);
    await app.waitUntil(() => {
      const panel = app.layout("id:document-timeline-details");
      const currentProcess = app.layout("id:document-timeline-process");
      return (
        panel !== null &&
        currentProcess !== null &&
        panel.y + panel.height <= currentProcess.y + currentProcess.height + 1
      );
    });
    const detailPanel = app.layout("id:document-timeline-details")!;
    expectInside(detailPanel, app.layout("id:document-timeline-process")!);
    expect(app.texts()).toContain("正在提取文档内容…");
    expect(app.texts()).toContain("已完成：提取文档内容");
    expect(app.texts()).not.toContain("doc_extract");
    expect(app.texts()).not.toContain("x".repeat(40));
    expect(app.texts()).not.toContain("note");
    expect(app.shows("id:document-cancel-ai")).toBe(true);
    if (process.env.LANGNEXT_VISUAL_DIR) {
      await app.screenshot(
        `${process.env.LANGNEXT_VISUAL_DIR}/timeline-followup-${width}-zh-${theme}.png`,
      );
    }
    await app.host.send("documentEvent", {
      type: "operation-start",
      operation: "validate-output",
      stepId: "step24",
    });
    await app.host.send("documentEvent", {
      type: "operation-rejected",
      operation: "validate-output",
      stepId: "step24",
      reason: "native",
    });
    await app.waitFor("text:检测到问题");
    if (process.env.LANGNEXT_VISUAL_DIR) {
      await app.screenshot(
        `${process.env.LANGNEXT_VISUAL_DIR}/timeline-followup-${width}-zh-${theme}-warning.png`,
      );
    }
  }
});

test("document page: a new run resets both disclosures and hides the toggle for three or fewer steps", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "notes.txt",
        mediaType: "text/plain",
        activities: [{ id: "call-1", kind: "tool-call", tool: "doc_extract" }],
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-ai-timeline");
  const fourSteps = [
    { id: "one", title: "First step" },
    { id: "two", title: "Second step" },
    { id: "three", title: "Third step" },
    { id: "four", title: "Fourth step" },
  ];
  await app.host.send("timeline", pageTimeline(fourSteps));
  await app.waitFor("text:Plan ready");
  expect(app.texts()).toContain("Fourth step");
  expect(app.shows("id:document-timeline-all-toggle")).toBe(false);
  const running = pageTimeline(
    [
      { ...fourSteps[0]!, status: "completed" },
      { ...fourSteps[1]!, status: "in_progress" },
      fourSteps[2]!,
      fourSteps[3]!,
    ],
    "two",
  );
  await app.host.send("timeline", running);
  await app.waitFor("text:Step 2 of 4 · Second step");
  expect(app.texts()).not.toContain("Fourth step");
  expect(app.texts()).toContain("Expand all");
  expect(app.shows("id:document-timeline-all-toggle")).toBe(true);
  await app.press("id:document-timeline-all-toggle");
  await app.waitFor("text:Fourth step");
  await app.press("id:document-timeline-details-toggle");
  await app.waitFor("id:document-timeline-details");
  expect(app.texts()).toContain("Running content extraction…");

  await app.press("id:document-cancel-ai");
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("text:Reading document");
  expect(app.shows("id:document-timeline-details")).toBe(false);
  await app.host.send("timeline", pageTimeline(fourSteps));
  await app.waitFor("text:Plan ready");
  expect(app.texts()).toContain("Fourth step");
  expect(app.shows("id:document-timeline-all-toggle")).toBe(false);
  expect(app.shows("id:document-timeline-details")).toBe(false);
  await app.host.send("timeline", running);
  await app.waitFor("text:Step 2 of 4 · Second step");
  expect(app.texts()).not.toContain("Fourth step");
  expect(app.texts()).toContain("Expand all");
  expect(app.shows("id:document-timeline-all-toggle")).toBe(true);
});

test("document page: a planning failure offers Start again without fabricated progress or technical detail", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: {
      params: {
        fileName: "notes.txt",
        mediaType: "text/plain",
        fail: { code: "timeline-required" },
      },
    },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-failure");
  expect(app.texts()).toContain(
    "The translation plan was not created. Start again to plan this document.",
  );
  expect(app.shows("id:document-ai-timeline")).toBe(false);
  expect(app.shows("id:document-timeline-completed")).toBe(false);
  expect(app.texts()).not.toContain("Failure code");
  expect(app.texts()).not.toContain("Step 1");
  expect(app.shows("id:document-save")).toBe(false);
  expect(app.enabled("id:document-start")).toBe(true);
});

test("document page: completed AI Timeline offers Retranslate and starts a fresh job without old steps", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: { params: { fileName: "notes.txt", mediaType: "text/plain" } },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.host.send(
    "timeline",
    pageTimeline([{ id: "old", title: "Old translation", status: "in_progress" }], "old"),
  );
  await app.waitFor("text:Step 1 of 1 · Old translation");
  await app.host.send("result", {
    ok: true,
    bytes: [1, 2, 3],
    format: "txt",
    byteLength: 3,
    targetLanguage: "zh",
    sourceLanguage: "en",
  });
  await app.waitFor("id:document-save");
  expect(app.shows("id:document-retranslate")).toBe(true);
  expect(app.texts()).toContain("Retranslate");
  expect(app.shows("id:document-another")).toBe(true);

  await app.press("id:document-retranslate");
  await app.waitFor("id:document-cancel-ai");
  expect(app.shows("id:document-save")).toBe(false);
  expect(app.texts()).not.toContain("Old translation");
  expect(app.texts()).not.toContain("Translation complete");

  await app.host.send(
    "timeline",
    pageTimeline([{ id: "fresh", title: "Fresh translation", status: "in_progress" }], "fresh"),
  );
  await app.waitFor("text:Step 1 of 1 · Fresh translation");
  await app.host.send("result", {
    ok: true,
    bytes: [4, 5, 6],
    format: "txt",
    byteLength: 3,
    targetLanguage: "zh",
    sourceLanguage: "en",
  });
  await app.waitFor("id:document-save");
  expect(app.texts()).toContain("Translation complete");
  expect(app.texts()).toContain("Fresh translation");
  expect(app.texts()).not.toContain("Old translation");
});

test("document page: switching parser mode keeps the completed AI Timeline state", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: { params: { fileName: "notes.txt", mediaType: "text/plain" } },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.host.send(
    "timeline",
    pageTimeline([{ id: "work", title: "Translate text", status: "in_progress" }], "work"),
  );
  await app.waitFor("text:Step 1 of 1 · Translate text");
  await app.host.send("result", {
    ok: true,
    bytes: [1, 2, 3],
    format: "txt",
    byteLength: 3,
    targetLanguage: "zh",
    sourceLanguage: "en",
  });
  await app.waitFor("id:document-save");
  expect(app.texts()).toContain("Translation complete");
  expect(app.shows("id:document-ai-timeline")).toBe(true);

  await app.press("id:document-route");
  await app.waitFor("role:option[Local parsing]");
  await app.press("role:option[Local parsing]");
  await app.waitFor("text:Local parsing");
  expect(app.shows("id:document-save")).toBe(false);
  expect(app.shows("id:document-ai-timeline")).toBe(false);
  expect(app.shows("id:document-start")).toBe(true);

  await app.press("id:document-route");
  await app.waitFor("role:option[AI parsing]");
  await app.press("role:option[AI parsing]");
  await app.waitFor("id:document-save");
  expect(app.texts()).toContain("Translation complete");
  expect(app.shows("id:document-ai-timeline")).toBe(true);
  expect(app.texts()).toContain("Translate text");
  expect(app.texts()).toContain("1 of 1 complete");
});

test("document page: completed AI Timeline can discard its result and translate another document", async () => {
  const app = await open("./__tests__/ai-stage-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: { params: { fileName: "notes.txt", mediaType: "text/plain" } },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.host.send(
    "timeline",
    pageTimeline([{ id: "work", title: "Translate text", status: "in_progress" }], "work"),
  );
  await app.waitFor("text:Step 1 of 1 · Translate text");
  await app.host.send("result", {
    ok: true,
    bytes: [1, 2, 3],
    format: "txt",
    byteLength: 3,
    targetLanguage: "zh",
    sourceLanguage: "en",
  });
  await app.waitFor("id:document-save");
  expect(app.shows("id:document-another")).toBe(true);
  expect(app.texts()).toContain("Translate another");
  await app.press("id:document-another");
  await app.waitFor("id:document-open");
  expect(app.shows("id:document-ai-timeline")).toBe(false);
  expect(app.shows("id:document-save")).toBe(false);
  expect(app.enabled("id:document-start")).toBe(false);
  expect(app.texts()).not.toContain("notes.txt");
});

test("document page: completed cached output shows completion without fabricating a historical plan", async () => {
  const app = await open("./__tests__/ai-preview-app.tsx", {
    ...viewport,
    storage: aiPageStorage({ image: true }),
    host: { params: {} },
    modules: {
      "langnext-native": {
        ...pdfiumRuntimeModules(),
        ...testHistory().modules,
      },
    },
  });
  await app.waitFor("id:document-start");
  await app.press("id:document-start");
  await app.waitFor("id:document-save");
  expect(app.texts()).toContain("Translation complete");
  expect(app.shows("id:document-timeline-completed")).toBe(false);
  expect(app.shows("id:document-timeline-steps")).toBe(false);
  expect(app.texts()).not.toContain("Step 1 of 1");
});
