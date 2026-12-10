import { expect, open, test } from "nsh/test";
import { OCR_CHANNELS_STORAGE_KEY, OCR_CREDENTIAL_NAMESPACE } from "../ocr/store";
import { PRESETS_STORAGE_KEY } from "../presets/store";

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

function seed(options: { baidu?: unknown; presets?: unknown[]; googleCloud?: boolean } = {}) {
  const channels: Record<string, unknown> = {};
  const order: string[] = [];
  const storage: Record<string, string> = {
    "settings.language": "en",
    [PRESETS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      items: options.presets ?? [WEB_PRESET],
    }),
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
    "DocumentFilesNative.chooseSavePath": () => "C:\\Out\\menu.en.png",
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

test("images page: the empty state offers open and paste and starts nothing", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed(),
    modules: MODULES,
    network: routes(),
  });
  await app.waitFor("id:image-drop");
  expect(app.texts()).toContain("Drop or paste an image");
  expect(app.texts()).toContain("PNG · JPEG · WebP");
  expect(app.texts()).toContain("Paste (Ctrl+V)");
  expect(app.shows("id:image-start")).toBe(true);
  expect(app.requests()).toHaveLength(0);
  await expect(app.press("id:image-start")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  expect(app.requests()).toHaveLength(0);
});

test("images page: paste imports one image, the run compares both sides, and history reopens it offline", async () => {
  const app = await open(APP, {
    ...viewport,
    host: { params: { clipboardUrl: CLIPBOARD_URL } },
    storage: seed(),
    modules: MODULES,
    network: routes(),
  });
  await app.waitFor("id:image-paste");
  await app.press("id:image-paste");
  await app.waitFor("id:image-file-name");
  expect(app.texts()).toContain("Clipboard image");
  expect(app.requests()).toHaveLength(0);

  await app.press("id:image-source");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");
  await app.press("id:image-target");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");

  await app.press("id:image-start");
  await app.waitFor("text:Translated");
  expect(ocrRequests(app.requests())).toBe(1);
  expect(translations(app.requests())).toBe(2);
  expect(app.shows("id:image-compare")).toBe(true);
  expect(app.shows("id:image-copy-original")).toBe(true);
  expect(app.shows("id:image-copy-translated")).toBe(true);

  await app.press("label:Copy original text");
  expect(app.clipboard()).toBe("File\nEdit");
  await app.press("label:Copy translated text");
  expect(app.clipboard()).toBe("文件\n编辑");

  await app.press("id:image-save-copy");
  await app.waitFor("text:Copy saved.");
  expect(app.requests().some((request) => request.url.includes("aip.baidubce.com"))).toBe(true);

  await app.waitFor("id:image-history-section");
  expect(app.texts()).toContain("1 image");
  const before = app.requests().length;

  await app.press("id:image-discard");
  await app.waitFor("text:Drop or paste an image");
  await app.press("label:View comparison: Clipboard image");
  await app.waitFor("id:image-compare");
  expect(app.requests()).toHaveLength(before);
  await app.press("label:Copy original text");
  expect(app.clipboard()).toBe("File\nEdit");
  await app.press("label:Copy translated text");
  expect(app.clipboard()).toBe("文件\n编辑");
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
  expect(app.texts()).toContain("Open OCR Settings");
  expect(app.texts()).toContain("Manage presets");

  // The missing preset disables the run itself: the guidance is the recovery path.
  await app.press("id:image-paste");
  await app.waitFor("id:image-file-name");
  expect(app.shows("id:image-open-presets")).toBe(true);
  await expect(app.press("id:image-start")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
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
  await app.waitFor("id:image-file-name");
  await app.press("id:image-start");
  await app.waitFor("id:image-failure");
  expect(app.requests()).toHaveLength(0);
});
