import { expect, open, test } from "nsh/test";
import { PADDLE_OCR_MODEL_REVISION } from "../../../src/platform/paddle-ocr-native";
import {
  OCR_CHANNELS_STORAGE_KEY,
  OCR_CREDENTIAL_NAMESPACE,
} from "../../../src/features/ocr/store";
import { IMAGE_HISTORY_STORAGE_KEY } from "../../../src/features/image-translation/history";
import { IMAGE_PREFERENCES_STORAGE_KEY } from "../../../src/features/image-translation/preferences";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/store";

const APP = "./__tests__/page-app.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAAAElFTkSuQmCC";
const CLIPBOARD_URL = `data:image/png;base64,${PNG_BASE64}`;

const WEB_PRESET = {
  id: "web",
  name: "Google Web",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  engine: { kind: "google-web" },
};

const TOKEN = "POST https://aip.baidubce.com/oauth/2.0/token";
const OCR = "POST https://aip.baidubce.com/rest/2.0/ocr/v1/accurate?access_token=fixture-token";
const TRANSLATE = "POST https://translate.googleapis.com/translate_a/t?*";

function baidu(operation = "accurate") {
  return {
    enabled: true,
    configured: true,
    config: { operation },
    credentialRef: "baidu-ref",
  };
}

function seed(
  options: { baidu?: unknown; paddle?: boolean; presets?: unknown[]; googleCloud?: boolean } = {},
) {
  const channels: Record<string, unknown> = {};
  const order: string[] = [];
  const storage: Record<string, string> = {
    "settings.language": "en",
    [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: options.presets ?? [WEB_PRESET] }),
  };
  const baiduBinding = options.baidu === undefined ? baidu() : options.baidu;
  if (baiduBinding !== null) {
    channels.baidu = baiduBinding;
    order.push("baidu");
    storage[`${OCR_CREDENTIAL_NAMESPACE}.baidu-ref`] = JSON.stringify({
      apiKey: "api-key",
      secretKey: "secret-key",
    });
  }
  if (options.paddle) {
    channels.paddle = {
      enabled: true,
      configured: true,
      config: { modelRevision: PADDLE_OCR_MODEL_REVISION },
      credentialRef: null,
    };
    order.push("paddle");
  }
  if (options.googleCloud) {
    channels["google-cloud"] = {
      enabled: true,
      configured: true,
      config: {},
      credentialRef: "google-ref",
    };
    order.unshift("google-cloud");
    storage[`${OCR_CREDENTIAL_NAMESPACE}.google-ref`] = JSON.stringify({ apiKey: "google-key" });
  }
  storage[OCR_CHANNELS_STORAGE_KEY] = JSON.stringify({ version: 1, order, channels });
  return storage;
}

function twoLines(source = ["File", "Edit"]) {
  return {
    words_result: [
      { words: source[0], location: { left: 1, top: 1, width: 8, height: 6 } },
      { words: source[1], location: { left: 1, top: 8, width: 11, height: 6 } },
    ],
    words_result_num: 2,
  };
}

function routes(translations: Record<string, string> = { File: "文件", Edit: "编辑" }) {
  return {
    [TOKEN]: { status: 200, body: { access_token: "fixture-token" } },
    [OCR]: { status: 200, body: twoLines() },
    [TRANSLATE]: (request: { body?: string | null }) => {
      const text = new URLSearchParams(request.body ?? "").get("q") ?? "";
      return { status: 200, body: [translations[text] ?? text] };
    },
  };
}

let suggestedSaveName = "";

const MODULES = {
  "langnext-native": {
    "ImageTranslationNative.analyze": () => ({
      status: "ok",
      format: "png",
      width: 16,
      height: 16,
      png: Uint8Array.from(Buffer.from(PNG_BASE64, "base64")),
    }),
    "ImageTranslationNative.compose": () => ({
      status: "ok",
      bytes: Uint8Array.from(Buffer.from(PNG_BASE64, "base64")),
      width: 16,
      height: 16,
    }),
    "DocumentFilesNative.chooseSavePath": (name: string) => {
      suggestedSaveName = name;
      return "C:\\Out\\menu.en.png";
    },
    "DocumentFilesNative.writeDocument": () => ({ status: "saved" }),
    "AppPathsNative.openFolder": () => true,
    "AppPathsNative.openFile": () => true,
  },
};

function ocrRequests(requests: { url: string }[]): number {
  return requests.filter((request) => request.url.includes("/rest/2.0/ocr/")).length;
}

function translations(requests: { url: string }[]): number {
  return requests.filter((request) => request.url.includes("translate_a/t")).length;
}

async function chooseLanguages(app: {
  press: (target: string) => Promise<void>;
  waitFor: (target: string) => Promise<void>;
}) {
  await app.press("id:image-source");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");
  await app.press("id:image-target");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");
}

test("images page: the empty state offers open and paste and starts nothing", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed(),
    modules: MODULES,
    network: routes(),
  });
  await app.waitFor("id:image-drop");
  expect(app.texts()).toContain("Drop an image here, or paste from the clipboard");
  expect(app.texts()).toContain("PNG, JPG, or WEBP");
  expect(app.texts()).toContain("Open image file");
  expect(app.texts()).toContain("Paste from clipboard (Ctrl+V)");
  expect(app.shows("id:image-open")).toBe(true);
  expect(app.shows("id:image-paste")).toBe(true);
  expect(app.shows("id:image-compare")).toBe(false);
  expect(app.shows("id:image-start")).toBe(false);
  expect(app.requests()).toHaveLength(0);
});

test("images page: switching to PaddleOCR translates local lines without uploading the image", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed({ paddle: true }),
    modules: {
      "langnext-native": {
        ...MODULES["langnext-native"],
        "PaddleOcrNative.runtimeAvailable": () => true,
        "PaddleOcrNative.modelReady": () => true,
        "PaddleOcrNative.recognize": () => ({
          status: "recognized",
          text: "File",
          lines: [{ text: "File", left: 1, top: 1, width: 8, height: 6 }],
        }),
      },
    },
    network: routes(),
  });
  await app.waitFor("id:image-ocr");
  expect(app.shows("id:image-ocr-icon")).toBe(true);
  await app.press("id:image-ocr");
  await app.waitFor("id:image-ocr-paddle");
  expect(app.shows("id:image-ocr-baidu-icon")).toBe(true);
  expect(app.shows("id:image-ocr-paddle-icon")).toBe(true);
  await app.press("id:image-ocr-paddle");
  await chooseLanguages(app);
  await app.press("id:image-paste");
  await app.waitFor("id:image-compare");
  expect(ocrRequests(app.requests())).toBe(0);
  expect(translations(app.requests())).toBe(1);
  expect(app.texts()).toContain("PaddleOCR");
});

test("images page: pasting starts the run and history reopens the comparison offline", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed(),
    modules: MODULES,
    network: routes(),
  });
  await app.waitFor("id:image-paste");
  await chooseLanguages(app);
  expect(app.requests()).toHaveLength(0);

  await app.press("id:image-paste");
  await app.waitFor("id:image-file-name");
  // The import itself starts recognition, translation, and composition.
  await app.waitFor("id:image-compare");
  expect(app.texts().some((text) => text.includes("Clipboard image"))).toBe(true);
  expect(ocrRequests(app.requests())).toBe(1);
  expect(translations(app.requests())).toBe(2);
  expect(app.shows("id:image-copy-original")).toBe(true);
  expect(app.shows("id:image-copy-translated")).toBe(true);

  await app.press("label:Copy original text");
  expect(app.clipboard()).toBe("File\nEdit");
  await app.press("label:Copy translated text");
  expect(app.clipboard()).toBe("文件\n编辑");

  await app.press("id:image-save-copy");
  await app.waitFor("text:Copy saved.");
  // A clipboard name carries no extension: the result format supplies it for the dialog filter.
  expect(suggestedSaveName).toBe("Clipboard image.en.png");

  await app.waitFor("id:image-history-section");
  expect(app.texts()).toContain("1 image");
  const before = app.requests().length;

  // Reopening the row reads the stored comparison and contacts no provider.
  await app.press("label:View comparison: Clipboard image");
  await app.waitFor("id:image-compare");
  expect(app.requests()).toHaveLength(before);
  await app.press("label:Copy original text");
  expect(app.clipboard()).toBe("File\nEdit");
  await app.press("label:Copy translated text");
  expect(app.clipboard()).toBe("文件\n编辑");
});

function historyEntry(id: string, fileName: string, translatedAt: number) {
  return {
    id,
    fileName,
    ocrChannelLabel: "PaddleOCR",
    presetId: "web",
    presetName: "Google Web",
    sourceLanguage: "zh",
    targetLanguage: "en",
    sourcePath: `${IMAGE_HISTORY_STORAGE_KEY}.artifact.${id}.source`,
    resultPath: `${IMAGE_HISTORY_STORAGE_KEY}.artifact.${id}.result`,
    format: "png",
    width: 16,
    height: 16,
    sourceText: "文件\n编辑",
    targetText: "File\nEdit",
    translatedAt: new Date(translatedAt).toISOString(),
  };
}

test("images page: history uses the document-style single cards across light and dark", async () => {
  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  const now = Date.now();
  const entries = [
    historyEntry("vis-1", "剪贴板图片", now - 10 * 60_000),
    historyEntry("vis-2", "Invoice_2026.png", now - 26 * 3_600_000),
  ];
  const artifacts = Object.fromEntries(
    entries.flatMap((entry) => [
      [entry.sourcePath, PNG_BASE64],
      [entry.resultPath, PNG_BASE64],
    ]),
  );

  for (const theme of ["light", "dark"] as const) {
    const app = await open(APP, {
      ...viewport,
      colorScheme: theme,
      storage: {
        ...seed(),
        "settings.language": "zh-CN",
        [IMAGE_HISTORY_STORAGE_KEY]: JSON.stringify({ version: 1, items: entries }),
        ...artifacts,
      },
    });
    await app.waitFor("id:image-history-item-vis-1");

    const section = app.layout("id:image-history-section")!;
    const first = app.layout("id:image-history-item-vis-1")!;
    const second = app.layout("id:image-history-item-vis-2")!;
    expect(first.width).toBe(section.width);
    expect(first.height).toBe(66);
    expect(second.height).toBe(first.height);
    expect(second.y - (first.y + first.height)).toBe(10);
    expect(app.layout("id:image-history-clear")!.height).toBe(24);
    expect(app.texts()).toContain("清空");
    expect(app.spanStyle("text:最近图片翻译记录")).toMatchObject({
      fontSize: 16,
      fontWeight: 600,
    });
    expect(app.spanStyle("text:2 张").fontSize).toBe(12);
    expect(app.spanStyle("id:image-history-item-vis-1 >> text:查看对比")).toMatchObject({
      fontSize: 14,
      fontWeight: 500,
    });

    if (screenshotDir) {
      await app.screenshot(`${screenshotDir}/image-history-${theme}.png`);
    }
  }
});

test("images page: the saved preset and language pair come back after a relaunch", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: {
      ...seed(),
      [IMAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({
        version: 1,
        presetId: "web",
        sourceLanguage: "zh",
        targetLanguage: "en",
      }),
    },
    modules: MODULES,
    network: routes(),
  });
  await app.waitFor("id:image-drop");
  expect(app.texts()).toContain("Chinese");
  expect(app.texts()).toContain("English");
  expect(app.texts()).toContain("Google Web");
  expect(app.requests()).toHaveLength(0);
});

test("images page: a text-only Baidu mode and a missing preset point at their settings", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed({ baidu: baidu("general_basic"), presets: [] }),
    modules: MODULES,
    network: routes(),
  });
  await app.waitFor("id:image-drop");
  expect(app.shows("id:image-ocr-setup")).toBe(true);
  expect(app.shows("id:image-open-presets")).toBe(true);
  expect(app.texts()).toContain("Open OCR");
  expect(app.texts()).toContain("Manage presets");

  await app.press("id:image-paste");
  await app.waitFor("id:image-failure");
  expect(app.texts()).toContain("Add a translation preset before translating an image.");
  expect(app.shows("id:image-open-presets-failure")).toBe(true);
  expect(app.requests()).toHaveLength(0);
});

test("images page: another OCR channel never receives the image", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed({ baidu: null, googleCloud: true }),
    modules: MODULES,
    network: routes(),
  });
  await app.waitFor("id:image-drop");
  expect(app.shows("id:image-ocr-setup")).toBe(true);
  await app.press("id:image-paste");
  await app.waitFor("id:image-failure");
  expect(app.shows("id:image-open-ocr-settings")).toBe(true);
  expect(app.requests()).toHaveLength(0);
});

test("images page: a running import shows the original and can be cancelled", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed(),
    modules: MODULES,
    network: {
      [TOKEN]: { status: 200, body: { access_token: "fixture-token" } },
      [OCR]: { status: 200, delay: 2000, body: twoLines() },
      [TRANSLATE]: { status: 200, body: ["文件"] },
    },
  });
  await app.waitFor("id:image-paste");
  await app.press("id:image-paste");
  await app.waitFor("id:image-processing");
  expect(app.shows("id:image-original")).toBe(true);
  expect(app.shows("id:image-progress")).toBe(true);
  expect(app.shows("id:image-compare")).toBe(false);

  await app.press("id:image-cancel");
  await app.waitFor("id:image-failure");
  expect(app.shows("id:image-processing")).toBe(false);
  expect(app.shows("id:image-compare")).toBe(false);
  expect(app.texts()).toContain("Translation stopped before it finished.");
});

test("images page: unified translating stage advances from indeterminate to percentage without 3-stage labels", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed(),
    modules: MODULES,
    network: {
      [TOKEN]: { status: 200, body: { access_token: "fixture-token" } },
      [OCR]: { status: 200, delay: 180, body: twoLines() },
      [TRANSLATE]: async (request: { body?: string | null }) => {
        await new Promise((resolve) => setTimeout(resolve, 180));
        const text = new URLSearchParams(request.body ?? "").get("q") ?? "";
        return { status: 200, body: [text === "File" ? "文件" : "编辑"] };
      },
    },
  });
  await app.waitFor("id:image-paste");
  await chooseLanguages(app);
  await app.press("id:image-paste");

  await app.waitFor("id:image-processing");
  expect(app.shows("id:image-progress")).toBe(true);
  expect(app.shows("id:image-progress-percent")).toBe(false);
  expect(app.texts()).toContain("Translating");
  expect(app.texts()).not.toContain("Recognizing text");
  expect(app.texts()).not.toContain("Translating text");
  expect(app.texts()).not.toContain("Composing the image");

  await app.waitFor("id:image-progress-percent");
  expect(app.texts()).toContain("Translating");
  expect(app.texts().some((text) => /^\d+%$/.test(text))).toBe(true);
  expect(app.texts()).not.toContain("Recognizing text");
  expect(app.texts()).not.toContain("Translating text");
  expect(app.texts()).not.toContain("Composing the image");

  await app.waitFor("id:image-compare");
  expect(app.shows("id:image-processing")).toBe(false);
  expect(app.shows("id:image-result-preview")).toBe(true);
});
