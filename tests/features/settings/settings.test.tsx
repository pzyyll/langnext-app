import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import { t } from "nsh/i18n";
import { SPLIT_RAIL_STORAGE_KEYS } from "../../../src/components/layout/split-rail";
import { googleFamilyPricingLines } from "../../../src/integrations/tts";
import {
  GOOGLE_CLOUD_TTS_URL,
  TTS_SAMPLE_TEXT,
} from "../../../src/integrations/tts/vendor/google-cloud";
import {
  DEFAULT_GOOGLE_VOICE_PREFERENCES,
  type GoogleVoicePreferences,
} from "../../../src/integrations/tts/vendor/google-preferences";
import { googleSampleText } from "../../../src/integrations/tts/vendor/google-samples";
import {
  GOOGLE_VOICE_FAMILIES,
  GOOGLE_VOICE_PRICING,
} from "../../../src/integrations/tts/vendor/google-voices";
import {
  LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
  type LanguageDetectionPreferences,
} from "../../../src/features/language-detection/preferences";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import {
  DETECT_COLLECTION_STORAGE_KEY,
  DETECT_CREDENTIAL_NAMESPACE,
} from "../../../src/features/language-detection/store";
import { makeChannel, makeModel, makeSeedStorage } from "../models/__tests__/fixtures";
import {
  OCR_CHANNELS_STORAGE_KEY,
  OCR_CREDENTIAL_NAMESPACE,
} from "../../../src/features/ocr/store";
import { PADDLE_OCR_MODEL_REVISION } from "../../../src/platform/paddle-ocr-native";
import { FONT_STORAGE_KEY } from "../../../src/features/settings/font";
import { LOG_LEVEL_STORAGE_KEY } from "../../../src/features/settings/log-level";
import { SELECTION_COPY_STORAGE_KEY } from "../../../src/features/settings/selection-copy";
import { SILENT_LAUNCH_STORAGE_KEY } from "../../../src/features/settings/silent-launch";

const TTS_STORAGE_KEY = "integrations.tts.v1";
const TTS_CREDENTIAL_NAMESPACE = "secret.tts";
const OCR_STORAGE_KEY = OCR_CHANNELS_STORAGE_KEY;
const LANGUAGE_DETECTION_STORAGE_KEY = DETECT_COLLECTION_STORAGE_KEY;

function ttsCredentialStorageKey(ref: string): string {
  return `${TTS_CREDENTIAL_NAMESPACE}.${ref}`;
}

function ocrCredentialStorageKey(ref: string): string {
  return `${OCR_CREDENTIAL_NAMESPACE}.${ref}`;
}

/** Presses a list control that a pending save or reorder can briefly disable. */
async function pressWhenEnabled(
  app: Awaited<ReturnType<typeof open>>,
  selector: string,
): Promise<void> {
  await app.waitUntil(() => app.enabled(selector));
  await app.press(selector);
}

function detectionCredentialStorageKey(ref: string): string {
  return `${DETECT_CREDENTIAL_NAMESPACE}.${ref}`;
}

/** One stored channel binding, as the integration framework serializes it. */
interface StoredChannelRecord {
  enabled: boolean;
  configured: boolean;
  config: unknown;
  credentialRef: string | null;
}

/** One version-1 channel collection record with its order and bindings. */
function collectionRecord(
  order: readonly string[],
  channels: Record<string, StoredChannelRecord>,
): string {
  return JSON.stringify({ version: 1, order, channels });
}

/** One saved TTS record; Google always keeps normalized voice preferences. */
function ttsRecord(
  options: {
    googleCloud?: { enabled: boolean; credentialRef: string; preferences?: unknown } | null;
    azure?: { enabled: boolean; credentialRef: string; region: string } | null;
    order?: readonly string[];
  } = {},
): string {
  const order = options.order ?? ["google-cloud", "azure"];
  const channels: Record<string, StoredChannelRecord> = {};
  for (const id of order) {
    if (id === "google-cloud") {
      const google = options.googleCloud ?? null;
      channels[id] =
        google === null
          ? {
              enabled: false,
              configured: false,
              config: { preferences: DEFAULT_GOOGLE_VOICE_PREFERENCES },
              credentialRef: null,
            }
          : {
              enabled: google.enabled,
              configured: true,
              config: { preferences: google.preferences ?? DEFAULT_GOOGLE_VOICE_PREFERENCES },
              credentialRef: google.credentialRef,
            };
    } else if (id === "azure") {
      const azure = options.azure ?? null;
      channels[id] =
        azure === null
          ? { enabled: false, configured: false, config: { region: "" }, credentialRef: null }
          : {
              enabled: azure.enabled,
              configured: true,
              config: { region: azure.region },
              credentialRef: azure.credentialRef,
            };
    }
  }
  return collectionRecord(order, channels);
}

const APP_ENTRY = "../../../App.tsx";
const NO_WORDBOOK_ENTRY = "../../app/__tests__/app-without-wordbook.tsx";
const TEST_WORDBOOK_ENTRY = "../../app/__tests__/app-with-test-wordbook.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };
const COPY_SWITCH_HELP = {
  selectionCopy:
    "When the selection cannot be read directly, try copying it. This can replace your clipboard contents, and a terminal without a selection receives Ctrl+C.",
  doubleCopy:
    "Reads copied text after two quick Ctrl+C presses and translates it with your enabled presets.",
  doubleCopyZh: "连续按两次 Ctrl+C 会读取复制的文本，并使用已启用的预设进行翻译。",
};

const OCR_PRIORITY_HINT = {
  en: "Enabled channels run in order from top to bottom. Later ones act as backups.",
  zh: "已启用的渠道按从上到下的顺序使用，其余作为备用。",
};

const DETECTION_PRIORITY_HINT = {
  en: "Enabled detectors run in order from top to bottom. Later ones act as backups.",
  zh: "已启用的检测器按从上到下的顺序使用，其余作为备用。",
};

const LANGUAGE_DETECTION_HELP = {
  en: {
    native: "With an Automatic target, other languages are translated into your primary language.",
    preferred:
      "With an Automatic target, your primary language is translated into the selected language.",
  },
  zh: {
    native: "目标语言设为自动时，其他语言的内容译为首要语言。",
    preferred: "目标语言设为自动时，首要语言的内容译为所选的语言。",
  },
};

/** One saved v1 detection record; each detector keeps its own enabled state and priority. */
function detectionRecord(
  options: {
    order?: readonly ("ai" | "google" | "google-cloud")[];
    enabled?: Partial<Record<"ai" | "google" | "google-cloud", boolean>>;
    modelId?: string | null;
    credentialRef?: string | null;
  } = {},
): string {
  const order = options.order ?? ["ai", "google", "google-cloud"];
  const channels: Record<string, StoredChannelRecord> = {};
  for (const id of order) {
    if (id === "ai") {
      const modelId = options.modelId ?? null;
      channels[id] = {
        enabled: options.enabled?.ai ?? modelId !== null,
        configured: modelId !== null,
        config: { modelIds: modelId === null ? [] : [modelId] },
        credentialRef: null,
      };
    } else if (id === "google") {
      channels[id] = {
        enabled: options.enabled?.google ?? false,
        configured: true,
        config: {},
        credentialRef: null,
      };
    } else {
      const ref = options.credentialRef ?? null;
      channels[id] = {
        enabled: options.enabled?.["google-cloud"] ?? ref !== null,
        configured: ref !== null,
        config: {},
        credentialRef: ref,
      };
    }
  }
  return collectionRecord(order, channels);
}

/** The Automatic-target preferences record that now lives beside detection channels. */
function detectionPreferencesRecord(options: Partial<LanguageDetectionPreferences> = {}): string {
  return JSON.stringify({
    version: 1,
    nativeLanguage: options.nativeLanguage ?? null,
    preferredTranslationLanguage: options.preferredTranslationLanguage ?? null,
  });
}

/** One saved v1 OCR record; each channel keeps its own config, enabled state, and priority order. */
function ocrRecord(
  options: {
    order?: readonly ("ai" | "baidu" | "google-cloud")[];
    enabled?: Partial<Record<"ai" | "baidu" | "google-cloud", boolean>>;
    modelId?: string;
    baidu?: { operation: string; credentialRef: string };
    googleCloud?: { credentialRef: string };
  } = {},
): string {
  const order = options.order ?? ["ai", "baidu"];
  const channels: Record<string, StoredChannelRecord> = {};
  for (const id of order) {
    if (id === "ai") {
      const modelId = options.modelId ?? null;
      channels[id] = {
        enabled: options.enabled?.ai ?? modelId !== null,
        configured: modelId !== null,
        config: { modelIds: modelId === null ? [] : [modelId] },
        credentialRef: null,
      };
    } else if (id === "baidu") {
      const baidu = options.baidu;
      channels[id] =
        baidu === undefined
          ? {
              enabled: options.enabled?.baidu ?? false,
              configured: false,
              config: { operation: "accurate" },
              credentialRef: null,
            }
          : {
              enabled: options.enabled?.baidu ?? true,
              configured: true,
              config: { operation: baidu.operation },
              credentialRef: baidu.credentialRef,
            };
    } else {
      const googleCloud = options.googleCloud;
      channels[id] =
        googleCloud === undefined
          ? { enabled: false, configured: false, config: {}, credentialRef: null }
          : {
              enabled: options.enabled?.["google-cloud"] ?? true,
              configured: true,
              config: {},
              credentialRef: googleCloud.credentialRef,
            };
    }
  }
  return collectionRecord(order, channels);
}

test("settings ui: groups language under General and theme under Appearance in a split view", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });

  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-page");
  expect(app.shows("id:settings-rail")).toBe(true);
  expect(app.shows("id:settings-detail")).toBe(true);
  expect(app.shows("id:settings-nav-general")).toBe(true);
  expect(app.shows("id:settings-nav-appearance")).toBe(true);
  expect(app.shows("id:settings-nav-shortcuts")).toBe(true);
  expect(app.shows("id:settings-nav-translation")).toBe(true);
  expect(app.shows("role:button[General]")).toBe(true);
  expect(app.shows("role:button[Appearance]")).toBe(true);
  expect(app.shows("role:button[Shortcuts]")).toBe(true);
  expect(app.shows("role:button[Translation]")).toBe(true);
  expect(app.shows("role:button[Quick Translate]")).toBe(false);

  // Settings rail lists flat application categories without group headers.
  expect(app.shows("id:settings-group-application")).toBe(false);
  expect(app.shows("id:settings-group-integrations")).toBe(false);
  expect(app.shows("id:settings-nav-ocr")).toBe(false);
  expect(app.shows("id:settings-nav-tts")).toBe(false);
  expect(app.shows("id:integrations-nav-ocr")).toBe(false);

  // General is active by default and displays Language and Silent launch.
  expect(app.shows("id:settings-general-card")).toBe(true);
  expect(app.shows("id:settings-general-options-card")).toBe(true);
  expect(app.shows("id:language-system")).toBe(true);
  expect(app.shows("id:settings-font-card")).toBe(false);
  expect(app.shows("id:settings-theme-card")).toBe(false);
  expect(app.shows("id:theme-dark")).toBe(false);

  // Switching to Appearance shows Theme, Font and transparency controls without Language.
  await app.press("id:settings-nav-appearance");
  expect(app.shows("id:settings-theme-card")).toBe(true);
  expect(app.shows("id:settings-font-card")).toBe(true);
  expect(app.shows("id:settings-transparency-card")).toBe(true);
  expect(app.shows("id:theme-dark")).toBe(true);
  expect(app.shows("id:settings-general-card")).toBe(false);
  expect(app.texts()).toContain("Theme");
  const themeLabels = app.texts();
  expect(themeLabels.indexOf("System")).toBeLessThan(themeLabels.indexOf("Light"));
  expect(themeLabels.indexOf("Light")).toBeLessThan(themeLabels.indexOf("Dark"));

  // Active category stays selected across sidebar destination switches in the same session.
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-theme-card");
  expect(app.shows("id:theme-dark")).toBe(true);

  // Switching back to General restores Language and verifies zh-CN labels across both categories.
  await app.press("id:settings-nav-general");
  await app.press("id:language-zh-CN");
  expect(app.shows("role:button[通用]")).toBe(true);
  expect(app.shows("role:button[外观]")).toBe(true);
  expect(app.shows("role:button[快捷键]")).toBe(true);
  expect(app.shows("role:button[翻译]")).toBe(true);
  expect(app.texts()).toContain("通用");
  expect(app.texts()).toContain("语言");
  await app.press("id:settings-nav-appearance");
  expect(app.texts()).toContain("外观");
  expect(app.texts()).toContain("主题");
  expect(app.texts()).toContain("字体");
  expect(app.texts()).toContain("透明标题栏");
});

test("translation settings: renames the section and groups the Quick Translate window and capture options", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-page");
  expect(app.shows("role:button[Translation]")).toBe(true);
  expect(app.shows("role:button[Quick Translate]")).toBe(false);

  await app.press("id:settings-nav-translation");
  await app.waitFor("id:settings-translation-window-card");
  await app.waitFor("id:settings-sentence-alignment-switch");
  expect(app.texts()).toContain("Quick Translate window");
  expect(app.texts()).toContain("Auto-translate");
  expect(app.texts()).toContain("Render Markdown");
  expect(app.texts()).toContain("Selection and copy");
  expect(app.shows("id:settings-copy-card")).toBe(true);
  expect(app.shows("id:settings-selection-hint-switch")).toBe(true);

  await app.press("id:settings-nav-general");
  await app.press("id:language-zh-CN");
  await app.press("id:settings-nav-translation");
  await app.waitFor("id:settings-translation-window-card");
  expect(app.shows("role:button[翻译]")).toBe(true);
  expect(app.texts()).toContain("快捷翻译窗口");
  expect(app.texts()).toContain("自动翻译");
  expect(app.texts()).toContain("Markdown 渲染");
  expect(app.texts()).toContain("译文对照");
  expect(app.texts()).toContain("划词与复制");
});

test("translation settings: window switches persist auto-translate and Markdown preferences", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  const auto = "id:settings-auto-translate-switch";
  const markdown = "id:settings-markdown-switch";
  await app.waitFor(auto);
  expect(app.accessibility(auto)?.checked).toBe("false");
  expect(app.accessibility(markdown)?.checked).toBe("false");

  await app.press(auto);
  await app.waitUntil(() => {
    const raw = app.storage()["quickTranslate.preferences.v1"];
    return raw !== undefined && JSON.parse(raw).autoTranslate === true;
  });
  expect(app.accessibility(auto)?.checked).toBe("true");

  await app.press(markdown);
  await app.waitUntil(() => {
    const raw = app.storage()["quickTranslate.preferences.v1"];
    return raw !== undefined && JSON.parse(raw).markdownEnabled === true;
  });
  expect(app.accessibility(markdown)?.checked).toBe("true");

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  await reopened.press("id:settings-nav-translation");
  await reopened.waitFor(auto);
  expect(reopened.accessibility(auto)?.checked).toBe("true");
  expect(reopened.accessibility(markdown)?.checked).toBe("true");
  await reopened.hover("id:settings-auto-translate-label");
  await reopened.waitUntil(() =>
    reopened.texts().includes(t("settings.translation.autoTranslateHelp")),
  );
  await reopened.hover("id:settings-markdown-label");
  await reopened.waitUntil(() => reopened.texts().includes(t("settings.translation.markdownHelp")));
});

test("translation settings: a failed preference write keeps the session state and shows the error", async () => {
  const saved: Record<string, string> = { "settings.language": "en" };
  const app = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => saved[key] ?? null,
        "Storage.setItem": async (key: string, value: string) => {
          if (key === "quickTranslate.preferences.v1") throw new Error("Storage unavailable");
          saved[key] = value;
        },
      },
    },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  await app.waitFor("id:settings-auto-translate-switch");
  await app.press("id:settings-auto-translate-switch");
  await app.waitFor("id:settings-translation-preferences-error");
  expect(app.texts()).toContain(t("quickTranslate.error.savePreferences"));
  expect(saved["quickTranslate.preferences.v1"]).toBeUndefined();
  expect(app.accessibility("id:settings-auto-translate-switch")?.checked).toBe("true");
});
test("launch at login: follows system changes and only displays confirmed writes", async () => {
  let enabled = true;
  let fail = true;
  const app = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      "nsh/desktop": {
        "Application.launchAtLogin": async () => enabled,
        "Application.setLaunchAtLogin": async (value: boolean) => {
          if (fail) throw new Error("Access denied");
          enabled = value;
        },
      },
    },
  });
  const toggle = "id:settings-launch-at-login-switch";
  const checked = () => app.accessibility(toggle)?.checked;
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.waitFor(toggle);
  await app.waitUntil(() => checked() === "true");
  await app.press(toggle);
  await app.waitFor("id:settings-launch-at-login-error");
  expect(checked()).toBe("true");

  fail = false;
  await app.press(toggle);
  await app.waitUntil(() => checked() === "false");
  expect(enabled).toBe(false);
  expect(app.shows("id:settings-launch-at-login-error")).toBe(false);
  await app.press("id:settings-nav-appearance");
  enabled = true;
  await app.press("id:settings-nav-general");
  await app.waitUntil(() => checked() === "true");
  expect(app.storage()[SILENT_LAUNCH_STORAGE_KEY]).toBeUndefined();
});

test("silent launch: saves the switch and starts the next launch in the background", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  expect(app.window("main").state()?.visible).toBe(true);

  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-silent-launch-switch");
  expect(app.texts()).toContain("Silent launch");
  expect(app.storage()[SILENT_LAUNCH_STORAGE_KEY]).toBeUndefined();

  await app.press("id:settings-silent-launch-switch");
  await app.waitUntil(() => app.storage()[SILENT_LAUNCH_STORAGE_KEY] === "true");
  // The switch only says what the next launch does: this window stays open.
  expect(app.window("main").state()?.visible).toBe(true);

  const silent = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  expect(silent.window("main").state()?.visible).toBe(false);

  await app.press("id:settings-silent-launch-switch");
  await app.waitUntil(() => app.storage()[SILENT_LAUNCH_STORAGE_KEY] === "false");
  const visible = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  expect(visible.window("main").state()?.visible).toBe(true);
});

test("silent launch: a failed write keeps the saved state and can be retried", async () => {
  let fail = true;
  const saved: Record<string, string> = { "settings.language": "en" };
  const app = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => saved[key] ?? null,
        "Storage.setItem": async (key: string, value: string) => {
          if (key === SILENT_LAUNCH_STORAGE_KEY && fail) throw new Error("Storage unavailable");
          saved[key] = value;
        },
      },
    },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-silent-launch-switch");
  await app.waitFor("id:settings-silent-launch-error");
  expect(app.texts()).toContain("Could not save silent launch. Try again.");
  expect(saved[SILENT_LAUNCH_STORAGE_KEY]).toBeUndefined();

  fail = false;
  await app.press("id:settings-silent-launch-switch");
  await app.waitUntil(() => saved[SILENT_LAUNCH_STORAGE_KEY] === "true");
  expect(app.shows("id:settings-silent-launch-error")).toBe(false);
});

test("logs: opens the logs folder and reports a folder that cannot open", async () => {
  const opened = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: { "langnext-native": { "AppPathsNative.openLogsFolder": () => true } },
  });
  await opened.waitFor("id:nav-settings");
  await opened.press("id:nav-settings");
  await opened.waitFor("id:settings-general-options-card");
  await opened.press("id:settings-open-logs");
  expect(opened.shows("id:settings-logs-error")).toBe(false);

  const failed = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: { "langnext-native": { "AppPathsNative.openLogsFolder": () => false } },
  });
  await failed.waitFor("id:nav-settings");
  await failed.press("id:nav-settings");
  await failed.press("id:settings-open-logs");
  await failed.waitFor("id:settings-logs-error");
  expect(failed.texts()).toContain("Could not open the logs folder.");

  const narrow = await open(APP_ENTRY, {
    ...viewport,
    width: 720,
    storage: { "settings.language": "en" },
    modules: { "langnext-native": { "AppPathsNative.openLogsFolder": () => true } },
  });
  await narrow.waitFor("id:nav-settings");
  await narrow.press("id:nav-settings");
  expect(narrow.shows("id:settings-open-logs")).toBe(true);

  // Finder opens the folder too, so macOS keeps the action.
  const mac = await open(APP_ENTRY, {
    ...viewport,
    platform: "macos",
    storage: { "settings.language": "en" },
    modules: { "langnext-native": { "AppPathsNative.openLogsFolder": () => true } },
  });
  await mac.waitFor("id:nav-settings");
  await mac.press("id:nav-settings");
  expect(mac.shows("id:settings-general-options-card")).toBe(true);
  expect(mac.shows("id:settings-log-level")).toBe(true);
  expect(mac.shows("id:settings-open-logs")).toBe(true);
});

test("log level: warns by default and keeps the level the user chooses", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-general-options-card");
  expect(app.storage()[LOG_LEVEL_STORAGE_KEY]).toBeUndefined();
  expect(app.texts()).toContain("Log level");
  expect(app.texts()).toContain("Warning");

  await app.press("id:settings-log-level");
  await app.waitFor("role:option[Info]");
  await app.press("role:option[Info]");
  await app.waitUntil(() => app.storage()[LOG_LEVEL_STORAGE_KEY] === "info");

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  await reopened.waitFor("id:settings-general-options-card");
  await reopened.press("id:settings-log-level");
  await reopened.waitFor("role:option[Error]");
  await reopened.press("role:option[Error]");
  await reopened.waitUntil(() => reopened.storage()[LOG_LEVEL_STORAGE_KEY] === "error");
});

test("log level: a failed write keeps the chosen level and asks to try again", async () => {
  const saved: Record<string, string> = { "settings.language": "en" };
  let fail = true;
  const app = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => saved[key] ?? null,
        "Storage.setItem": async (key: string, value: string) => {
          if (key === LOG_LEVEL_STORAGE_KEY && fail) throw new Error("Storage unavailable");
          saved[key] = value;
        },
      },
    },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-log-level");
  await app.waitFor("role:option[Info]");
  await app.press("role:option[Info]");
  await app.waitFor("id:settings-log-level-error");
  expect(app.texts()).toContain(
    "Could not save the log level. Your choice will apply until you close the app.",
  );

  fail = false;
  await app.press("id:settings-log-level");
  await app.waitFor("role:option[Warning]");
  await app.press("role:option[Warning]");
  await app.waitUntil(() => saved[LOG_LEVEL_STORAGE_KEY] === "warn");
  expect(app.shows("id:settings-log-level-error")).toBe(false);
});

test("settings ui: resizes the settings split divider and persists width independently", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [SPLIT_RAIL_STORAGE_KEYS.integrations]: "210",
    },
  });

  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-rail");
  await app.waitFor("label:Resize settings panel");

  await app.drag("label:Resize settings panel", { x: 80 });
  await app.waitUntil(() => Boolean(app.storage()[SPLIT_RAIL_STORAGE_KEYS.settings]));
  const resized = Number(app.storage()[SPLIT_RAIL_STORAGE_KEYS.settings]);
  expect(resized).toBeGreaterThan(240);
  expect(resized).toBeLessThanOrEqual(360);
  expect(app.storage()[SPLIT_RAIL_STORAGE_KEYS.integrations]).toBe("210");

  const reopened = await open(APP_ENTRY, {
    ...viewport,
    storage: app.storage(),
  });
  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  await reopened.waitFor("id:settings-rail");
  expect(reopened.storage()[SPLIT_RAIL_STORAGE_KEYS.settings]).toBe(String(resized));

  await reopened.setViewport(720, 520);
  expect(reopened.shows("id:settings-rail")).toBe(true);
  expect(reopened.shows("id:settings-detail")).toBe(true);
});

test("integrations ui: organizes rail into groups, resizes independently, and fits dark compact viewport", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [SPLIT_RAIL_STORAGE_KEYS.settings]: "215",
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.shows("id:integrations-rail")).toBe(true);
  expect(app.shows("id:integrations-detail")).toBe(true);
  expect(app.shows("id:integrations-group-translation")).toBe(true);
  expect(app.shows("id:integrations-group-capabilities")).toBe(true);
  expect(app.shows("id:integrations-nav-models")).toBe(true);
  expect(app.shows("id:integrations-nav-presets")).toBe(true);
  expect(app.shows("id:integrations-nav-language-detection")).toBe(true);
  expect(app.shows("id:integrations-nav-dictionary")).toBe(true);
  expect(app.shows("id:integrations-nav-ocr")).toBe(true);
  expect(app.shows("id:integrations-nav-tts")).toBe(true);
  expect(app.shows("id:integrations-nav-wordbook")).toBe(true);
  expect(app.shows("id:models-section")).toBe(true);
  expect(app.texts()).toContain("Translation & Models");
  expect(app.texts()).toContain("Capabilities");

  await app.waitFor("label:Resize integrations panel");
  await app.drag("label:Resize integrations panel", { x: 80 });
  await app.waitUntil(() => Boolean(app.storage()[SPLIT_RAIL_STORAGE_KEYS.integrations]));
  const resized = Number(app.storage()[SPLIT_RAIL_STORAGE_KEYS.integrations]);
  expect(resized).toBeGreaterThan(240);
  expect(resized).toBeLessThanOrEqual(360);
  expect(app.storage()[SPLIT_RAIL_STORAGE_KEYS.settings]).toBe("215");

  await app.press("id:integrations-nav-presets");
  await app.waitFor("id:presets-section");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-page");
  await app.press("id:nav-integrations");
  await app.waitFor("id:presets-section");

  const darkCompact = await open(APP_ENTRY, {
    ...viewport,
    width: 720,
    height: 520,
    colorScheme: "dark",
    reducedMotion: true,
    storage: app.storage(),
  });
  await darkCompact.waitFor("id:nav-integrations");
  await darkCompact.press("id:nav-integrations");
  await darkCompact.waitFor("id:integrations-rail");
  expect(darkCompact.storage()[SPLIT_RAIL_STORAGE_KEYS.integrations]).toBe(String(resized));
  expect(darkCompact.shows("id:integrations-detail")).toBe(true);
  await darkCompact.press("id:integrations-nav-ocr");
  await darkCompact.waitFor("id:settings-ocr-add");
});

test("settings ui: renders cleanly at the minimum viewport in dark mode with reduced motion", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    width: 720,
    height: 520,
    colorScheme: "dark",
    reducedMotion: true,
    storage: { "settings.language": "zh-CN" },
  });

  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-general-card");
  expect(app.shows("id:language-zh-CN")).toBe(true);

  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:settings-theme-card");
  expect(app.shows("id:theme-dark")).toBe(true);
  expect(app.shows("id:settings-transparency-card")).toBe(true);

  await app.press("id:settings-nav-shortcuts");
  await app.waitFor("id:settings-translation-shortcuts-card");
  await app.waitFor(
    "id:settings-translation-shortcuts-card >> id:settings-quick-translate-shortcut-row",
  );
  expect(app.texts()).toContain("打开快速翻译");
  expect(app.texts()).toContain("Alt+Shift+D");
  expect(
    app.shows(
      "id:settings-translation-shortcuts-card >> id:settings-screenshot-translate-shortcut-row",
    ),
  ).toBe(true);
  expect(app.texts()).toContain("截图翻译");
  expect(app.texts()).toContain("Alt+S");
  expect(app.shows("id:settings-screenshot-translate-shortcut-reset")).toBe(false);
  expect(app.shows("id:settings-quick-translate-shortcut-reset")).toBe(false);
  expect(app.shows("id:settings-copy-card")).toBe(false);

  await app.press("id:settings-nav-translation");
  await app.waitFor("id:settings-translation-window-card");
  expect(app.texts()).toContain("快捷翻译窗口");
  expect(app.texts()).toContain("翻译");
  expect(app.texts()).toContain("划词与复制");
  expect(app.shows("id:settings-copy-card")).toBe(true);
  expect(app.shows("id:settings-double-copy-switch")).toBe(true);
  expect(app.shows("id:settings-copy-card >> id:settings-selection-copy-switch")).toBe(true);
  expect(app.texts()).toContain("模拟复制获取文本");
});

test("selection copy: defaults off and restores the saved setting", async () => {
  const switchId = "id:settings-selection-copy-switch";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  await app.waitFor(switchId);
  expect(app.texts()).toContain("Simulate Copy to Get Text");
  expect(app.texts()).not.toContain(COPY_SWITCH_HELP.selectionCopy);
  await app.hover("id:settings-selection-copy-label");
  await app.waitUntil(() => app.texts().includes(COPY_SWITCH_HELP.selectionCopy));
  expect(app.storage()[SELECTION_COPY_STORAGE_KEY]).toBeUndefined();

  await app.press(switchId);
  await app.waitUntil(() => app.storage()[SELECTION_COPY_STORAGE_KEY] === "true");
  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  await reopened.press("id:settings-nav-translation");
  await reopened.press(switchId);
  await reopened.waitUntil(() => reopened.storage()[SELECTION_COPY_STORAGE_KEY] === "false");
});

test("selection copy: a failed write keeps the fallback off and can be retried", async () => {
  const switchId = "id:settings-selection-copy-switch";
  let fail = true;
  const saved: Record<string, string> = { "settings.language": "en" };
  const app = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      nsh: {
        "Storage.getItem": async (key: string) => saved[key] ?? null,
        "Storage.setItem": async (key: string, value: string) => {
          if (key === SELECTION_COPY_STORAGE_KEY && fail) throw new Error("Storage unavailable");
          saved[key] = value;
        },
      },
    },
  });
  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-translation");
  await app.press(switchId);
  await app.waitFor("id:settings-selection-copy-error");
  expect(saved[SELECTION_COPY_STORAGE_KEY]).toBeUndefined();

  fail = false;
  await app.press(switchId);
  await app.waitUntil(() => saved[SELECTION_COPY_STORAGE_KEY] === "true");
  expect(app.shows("id:settings-selection-copy-error")).toBe(false);
});

test("selection permission: asks for Accessibility access only where the read needs it", async () => {
  let requests = 0;
  let opened = "";
  const denied = await open(APP_ENTRY, {
    ...viewport,
    platform: "macos",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "SelectionTextNative.permission": () => "denied",
        "SelectionTextNative.requestPermission": () => {
          requests += 1;
          return "denied";
        },
      },
      nsh: {
        openUrl: (url: string) => {
          opened = url;
          return { opened: true };
        },
      },
    },
  });
  await denied.waitFor("id:nav-settings");
  await denied.press("id:nav-settings");
  await denied.press("id:settings-nav-shortcuts");
  await denied.waitFor("id:settings-permissions-card");
  await denied.waitFor("id:settings-selection-permission-denied");
  expect(denied.texts()).toContain(t("settings.selectionPermission.denied"));
  expect(denied.texts()).toContain(t("settings.permissions.notAllowed"));

  await denied.press("id:settings-selection-permission-open");
  await denied.waitUntil(() => requests === 1);
  expect(opened).toBe(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  );

  // Once granted the row stays and says so, with nothing left to fix.
  const granted = await open(APP_ENTRY, {
    ...viewport,
    platform: "macos",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "SelectionTextNative.permission": () => "granted",
        "SystemPermissionsNative.screenRecording": () => "granted",
        "SystemPermissionsNative.inputMonitoring": () => "granted",
      },
    },
  });
  await granted.waitFor("id:nav-settings");
  await granted.press("id:nav-settings");
  await granted.press("id:settings-nav-shortcuts");
  await granted.waitFor("id:settings-permissions-card");
  await granted.waitUntil(() => granted.texts().includes(t("settings.permissions.allowed")));
  expect(granted.shows("id:settings-selection-permission-denied")).toBe(false);
  expect(granted.shows("id:settings-selection-permission-open")).toBe(false);

  // Windows reads the selection without a grant, so it has no permission list.
  const windows = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: { "langnext-native": { "SelectionTextNative.permission": () => "denied" } },
  });
  await windows.waitFor("id:nav-settings");
  await windows.press("id:nav-settings");
  await windows.press("id:settings-nav-shortcuts");
  await windows.waitFor("id:settings-translation-shortcuts-card");
  expect(windows.shows("id:settings-permissions-card")).toBe(false);
});

test("system permissions: ask for the screen and the event stream on macOS only", async () => {
  let opened = "";
  const denied = await open(APP_ENTRY, {
    ...viewport,
    platform: "macos",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "SelectionTextNative.permission": () => "granted",
        "SystemPermissionsNative.screenRecording": () => "denied",
        "SystemPermissionsNative.inputMonitoring": () => "denied",
      },
      nsh: {
        openUrl: (url: string) => {
          opened = url;
          return { opened: true };
        },
      },
    },
  });
  await denied.waitFor("id:nav-settings");
  await denied.press("id:nav-settings");
  await denied.press("id:settings-nav-shortcuts");
  await denied.waitFor("id:settings-screenRecording-permission-denied");
  await denied.waitFor("id:settings-inputMonitoring-permission-denied");
  await denied.press("id:settings-screenRecording-permission-open");
  await denied.waitUntil(() => opened.includes("Privacy_ScreenCapture"));

  const granted = await open(APP_ENTRY, {
    ...viewport,
    platform: "macos",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "SelectionTextNative.permission": () => "granted",
        "SystemPermissionsNative.screenRecording": () => "granted",
        "SystemPermissionsNative.inputMonitoring": () => "granted",
      },
    },
  });
  await granted.waitFor("id:nav-settings");
  await granted.press("id:nav-settings");
  await granted.press("id:settings-nav-shortcuts");
  await granted.waitFor("id:settings-screenRecording-permission-status");
  await granted.waitUntil(() => granted.texts().includes(t("settings.permissions.allowed")));
  expect(granted.shows("id:settings-screenRecording-permission-denied")).toBe(false);
  expect(granted.shows("id:settings-screenRecording-permission-open")).toBe(false);

  // Windows takes both directly, so it has no permission list.
  const windows = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "SystemPermissionsNative.screenRecording": () => "denied",
        "SystemPermissionsNative.inputMonitoring": () => "denied",
      },
    },
  });
  await windows.waitFor("id:nav-settings");
  await windows.press("id:nav-settings");
  await windows.press("id:settings-nav-shortcuts");
  await windows.waitFor("id:settings-translation-shortcuts-card");
  expect(windows.shows("id:settings-permissions-card")).toBe(false);
});

test("permissions card: matches card foreground color across light and dark appearances", async () => {
  const openShortcuts = async (colorScheme: "light" | "dark") => {
    const app = await open(APP_ENTRY, {
      ...viewport,
      platform: "macos",
      colorScheme,
      storage: { "settings.language": "en" },
      modules: {
        "langnext-native": {
          "SelectionTextNative.permission": () => "denied",
          "SystemPermissionsNative.screenRecording": () => "denied",
          "SystemPermissionsNative.inputMonitoring": () => "denied",
        },
      },
    });
    await app.waitFor("id:nav-settings");
    await app.press("id:nav-settings");
    await app.press("id:settings-nav-shortcuts");
    await app.waitFor("id:settings-permissions-card");
    await app.waitFor("id:settings-selection-permission-denied");
    return app;
  };

  const light = await openShortcuts("light");
  const dark = await openShortcuts("dark");
  const referenceSelector = `id:settings-translation-shortcuts-card >> text:${t("settings.shortcuts.quickTranslate")}`;
  const expectedLightCardForeground = light.spanStyle(referenceSelector).color;
  const expectedDarkCardForeground = dark.spanStyle(referenceSelector).color;

  for (const [rowKey, nameKey] of [
    ["selection", "settings.permissions.accessibility"],
    ["screenRecording", "settings.permissions.screenRecording"],
    ["inputMonitoring", "settings.permissions.inputMonitoring"],
  ] as const) {
    const selector = `id:settings-${rowKey}-permission-card >> text:${t(nameKey)}`;
    const darkStyle = dark.spanStyle(selector);
    const lightStyle = light.spanStyle(selector);
    expect(lightStyle.color).toBe(expectedLightCardForeground);
    expect(darkStyle.color).toBe(expectedDarkCardForeground);
    expect(darkStyle.color).not.toBe(lightStyle.color);
  }
});

test("double copy: offers the opt-in off by default and surfaces startup or enable failures", async () => {
  const macApp = await open(APP_ENTRY, {
    ...viewport,
    platform: "macos",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": { "QuickTranslateNative.onDoubleCopy": () => () => {} },
    },
  });
  await macApp.waitFor("id:nav-settings");
  await macApp.press("id:nav-settings");
  await macApp.press("id:settings-nav-shortcuts");
  await macApp.waitFor("id:settings-translation-shortcuts-card");
  expect(macApp.shows("id:settings-quick-translate-shortcut")).toBe(true);
  expect(macApp.shows("id:settings-selection-translate-shortcut")).toBe(true);
  expect(macApp.shows("id:settings-screenshot-translate-shortcut")).toBe(true);
  expect(macApp.shows("id:settings-copy-card")).toBe(false);
  // macOS listens through its event tap, so the opt-in is in Translation settings too.
  await macApp.press("id:settings-nav-translation");
  await macApp.waitFor("id:settings-copy-card");
  expect(macApp.shows("id:settings-double-copy-switch")).toBe(true);

  const winApp = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await winApp.waitFor("id:nav-settings");
  await winApp.press("id:nav-settings");
  await winApp.waitFor("id:settings-general-card");
  expect(winApp.shows("id:settings-copy-card")).toBe(false);
  await winApp.press("id:settings-nav-translation");
  await winApp.waitFor("id:settings-copy-card");
  expect(winApp.shows("id:settings-double-copy-switch")).toBe(true);
  expect(winApp.storage()["quickTranslate.preferences.v1"]).toBeUndefined();
  expect(winApp.texts()).not.toContain(COPY_SWITCH_HELP.doubleCopy);
  await winApp.hover("id:settings-double-copy-label");
  await winApp.waitUntil(() => winApp.texts().includes(COPY_SWITCH_HELP.doubleCopy));

  await winApp.press("id:settings-double-copy-switch");
  await winApp.waitUntil(() => Boolean(winApp.storage()["quickTranslate.preferences.v1"]));
  expect(JSON.parse(winApp.storage()["quickTranslate.preferences.v1"]!)).toMatchObject({
    version: 1,
    doubleCopyEnabled: true,
  });

  // Switch to zh-CN and verify localized copy.
  await winApp.press("id:settings-nav-general");
  await winApp.press("id:language-zh-CN");
  await winApp.press("id:settings-nav-translation");
  await winApp.waitUntil(() => winApp.texts().some((text) => text.includes("双击 Ctrl+C")));
  await winApp.hover("id:settings-double-copy-label");
  await winApp.waitUntil(() => winApp.texts().includes(COPY_SWITCH_HELP.doubleCopyZh));

  // Toggle back off.
  await winApp.press("id:settings-double-copy-switch");
  await winApp.waitUntil(
    () =>
      JSON.parse(winApp.storage()["quickTranslate.preferences.v1"]!).doubleCopyEnabled === false,
  );

  // Enable failure keeps listener inactive and surfaces localized alert without persisting enabled.
  const enableFail = await open("./__tests__/double-copy-settings-harness.tsx", {
    ...viewport,
    storage: {
      "settings.language": "en",
      "__test.dc.failMode": "throw",
    },
  });
  await enableFail.waitFor("id:nav-settings");
  await enableFail.press("id:nav-settings");
  await enableFail.press("id:settings-nav-translation");
  await enableFail.waitFor("id:settings-double-copy-switch");
  expect(enableFail.texts()).toContain("active=false|reads=0");
  await enableFail.press("id:settings-double-copy-switch");
  await enableFail.waitFor("id:settings-double-copy-error");
  expect(enableFail.texts()).toContain("active=false|reads=0");
  expect(enableFail.storage()["quickTranslate.preferences.v1"]).toBeUndefined();
  await enableFail.press("id:dc-harness-trigger");
  expect(enableFail.texts()).toContain("active=false|reads=0");

  // Startup failure with opted-in storage keeps listener inactive and shows localized error.
  const startupFail = await open("./__tests__/double-copy-settings-harness.tsx", {
    ...viewport,
    storage: {
      "settings.language": "en",
      "quickTranslate.preferences.v1": JSON.stringify({ version: 1, doubleCopyEnabled: true }),
      "__test.dc.failMode": "throw",
    },
  });
  await startupFail.waitUntil(() =>
    startupFail.texts().some((text) => text.includes("Windows double-copy listener")),
  );
  await startupFail.waitFor("id:nav-settings");
  await startupFail.press("id:nav-settings");
  await startupFail.press("id:settings-nav-translation");
  await startupFail.waitFor("id:settings-double-copy-error");
  expect(startupFail.texts()).toContain("active=false|reads=0");
  await startupFail.press("id:dc-harness-trigger");
  expect(startupFail.texts()).toContain("active=false|reads=0");
});

test("language detection: starts with the header add button, adds channels via picker, and configures AI", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
      makeModel({ id: "m-2", providerId: "ch-openai", modelKey: "gpt-4.1", enabled: true }),
    ],
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-nav-language-detection");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-add");

  // Default state shows the header add button (no pre-populated channel card).
  expect(app.shows("id:settings-detection-card")).toBe(false);
  expect(app.shows("id:settings-detection-row-ai")).toBe(false);
  expect(app.shows("id:settings-detection-row-google")).toBe(false);
  expect(app.shows("id:settings-detection-row-google-cloud")).toBe(false);
  expect(app.shows("id:settings-detection-empty")).toBe(true);
  expect(app.shows("id:settings-detection-empty-channel-ai")).toBe(true);
  expect(app.shows("id:settings-detection-empty-channel-google")).toBe(true);
  expect(app.shows("id:settings-detection-empty-channel-google-cloud")).toBe(true);
  expect(app.texts()).toContain("No detection channels yet");
  expect(app.texts()).toContain("Available channels");
  expect(app.shows("id:settings-detection-priority-info")).toBe(true);
  // Escape dismisses the picker cleanly without writing.
  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-option-ai");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  expect(app.shows("id:settings-detection-card")).toBe(false);
  expect(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]).toBeUndefined();

  expect(app.texts()).not.toContain(DETECTION_PRIORITY_HINT.en);
  await app.hover("id:settings-detection-priority-info");
  await app.waitUntil(() => app.texts().includes(DETECTION_PRIORITY_HINT.en));
  expect(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]).toBeUndefined();

  // Opening and canceling the picker also leaves the list empty without writing.
  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-add-dialog");
  expect(app.shows("id:settings-detection-option-ai")).toBe(true);
  expect(app.shows("id:settings-detection-option-google")).toBe(true);
  expect(app.shows("id:settings-detection-option-google-cloud")).toBe(true);
  await app.press("id:settings-detection-add-cancel");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  expect(app.shows("id:settings-detection-card")).toBe(false);
  expect(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]).toBeUndefined();

  // Selecting AI adds it to the list and navigates straight to its configuration page.
  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-add-dialog");
  await app.press("id:settings-detection-option-ai");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.shows("id:settings-detection-breadcrumb")).toBe(true);
  expect(app.shows("id:settings-detection-breadcrumb-root")).toBe(true);
  expect(app.shows("id:settings-detection-detail-title")).toBe(true);
  expect(app.shows("id:settings-detection-priority-info")).toBe(false);
  expect(app.shows("id:settings-detection-add")).toBe(false);
  expect(app.enabled("id:settings-detection-save")).toBe(false);

  // Returning without saving still keeps the added AI channel in the list as Not configured.
  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");
  expect(app.shows("id:settings-detection-channel-ai")).toBe(true);
  expect(app.shows("id:settings-detection-grip-ai")).toBe(false);
  expect(app.enabled("id:settings-detection-toggle-ai")).toBe(false);
  expect(app.texts()).toContain("Not configured");
  await app.hover("id:settings-detection-toggle-ai");
  await app.waitUntil(() => app.texts().includes("Configure this channel before enabling it."));

  // Reopen AI from the list and save a model.
  await app.press("id:settings-detection-channel-ai");
  await app.waitFor("id:settings-detection-detail-card");
  await app.press("id:settings-detection-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1-mini]");
  await app.press("role:option[OpenAI Main · gpt-4.1-mini]");
  await app.waitFor("id:settings-detection-save");
  expect(app.enabled("id:settings-detection-save")).toBe(true);

  await app.press("id:settings-detection-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).channels?.ai?.config
        ?.modelIds?.[0] === "m-1",
  );
  expect(JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!)).toEqual({
    version: 1,
    order: ["ai"],
    channels: {
      ai: {
        enabled: true,
        configured: true,
        config: { modelIds: ["m-1"] },
        credentialRef: null,
      },
    },
  });
  expect(app.requests()).toHaveLength(0);

  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");
  expect(app.shows("id:settings-detection-detail-card")).toBe(false);
  expect(app.shows("id:settings-detection-role-ai")).toBe(true);
  expect(app.texts()).toContain("Primary");
  expect(app.accessibility("id:settings-detection-summary-ai")?.name).toBe(
    "OpenAI Main · gpt-4.1-mini",
  );
  expect(app.enabled("id:settings-detection-toggle-ai")).toBe(true);

  // Adding the free Google channel appends, enables, and opens its explanation.
  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-add-dialog");
  expect(app.shows("id:settings-detection-option-ai")).toBe(false);
  expect(app.shows("id:settings-detection-option-google")).toBe(true);
  expect(app.shows("id:settings-detection-option-google-cloud")).toBe(true);
  await app.press("id:settings-detection-option-google");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.shows("id:settings-detection-breadcrumb")).toBe(true);
  expect(app.shows("id:settings-detection-detail-title")).toBe(true);
  expect(app.shows("id:settings-detection-detail-disclosure")).toBe(true);
  expect(app.texts()).toContain(t("settings.languageDetection.googleDisclosure"));
  expect(app.shows("id:settings-detection-save")).toBe(false);
  expect(app.shows("id:settings-detection-add")).toBe(false);
  expect(app.shows("id:settings-detection-priority-info")).toBe(false);
  expect(app.shows("id:settings-detection-channel-google")).toBe(false);
  expect(app.shows("id:settings-detection-open-google")).toBe(false);

  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");
  expect(app.shows("id:settings-detection-detail-card")).toBe(false);
  expect(app.shows("id:settings-detection-channel-google")).toBe(true);
  expect(app.shows("id:settings-detection-open-google")).toBe(true);
  expect(app.shows("id:settings-detection-role-google")).toBe(true);
  expect(app.texts()).toContain("Backup");
  expect(app.texts()).toContain("Free Google Translate endpoint");
  expect(app.shows("id:settings-detection-grip-ai")).toBe(true);
  expect(app.shows("id:settings-detection-grip-google")).toBe(true);

  // Returning from the detail focuses the Google row, so Enter reopens its explanation.
  await app.keyboard.press("enter");
  await app.waitFor("id:settings-detection-detail-card");
  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");
  expect(app.shows("id:settings-detection-detail-card")).toBe(false);
  await app.press("id:settings-detection-open-google");
  await app.waitFor("id:settings-detection-detail-card");
  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");

  await app.press("id:integrations-nav-models");
  await app.waitFor("id:models-section");
  expect(app.shows("id:settings-detection-card")).toBe(false);
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-card");
  expect(app.accessibility("id:settings-detection-summary-ai")?.name).toBe(
    "OpenAI Main · gpt-4.1-mini",
  );

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-language-detection");
  await reopened.waitFor("id:settings-detection-card");
  expect(reopened.accessibility("id:settings-detection-summary-ai")?.name).toBe(
    "OpenAI Main · gpt-4.1-mini",
  );
  expect(reopened.shows("id:settings-detection-role-ai")).toBe(true);
  expect(reopened.shows("id:settings-detection-role-google")).toBe(true);
  expect(reopened.requests()).toHaveLength(0);

  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  await reopened.press("id:settings-nav-general");
  await reopened.press("id:language-zh-CN");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-language-detection");
  await reopened.waitFor("id:settings-detection-card");
  expect(reopened.texts()).toContain("添加渠道");
  expect(reopened.texts()).not.toContain(DETECTION_PRIORITY_HINT.zh);
  await reopened.hover("id:settings-detection-priority-info");
  await reopened.waitUntil(() => reopened.texts().includes(DETECTION_PRIORITY_HINT.zh));
  expect(reopened.texts()).toContain("首选");
  expect(reopened.texts()).toContain("备用");
  await reopened.press("id:settings-detection-channel-ai");
  await reopened.waitFor("id:settings-detection-detail-card");
  expect(reopened.shows("id:settings-detection-model-row-0 >> text:主模型")).toBe(true);
  expect(reopened.shows("id:settings-detection-add-model >> text:添加模型")).toBe(true);
  expect(reopened.shows("id:settings-detection-model-select-0")).toBe(false);
  await reopened.press("id:settings-detection-model-toggle-0");
  await reopened.waitFor("id:settings-detection-model-select-0");
  expect(reopened.texts()).toContain("模型");
});

test("language detection: adds detectors directly from the empty state", async () => {
  const emptyApp = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  await emptyApp.waitFor("id:nav-integrations");
  await emptyApp.press("id:nav-integrations");
  await emptyApp.press("id:integrations-nav-language-detection");
  await emptyApp.waitFor("id:settings-detection-empty");
  expect(emptyApp.shows("id:settings-detection-add")).toBe(true);

  // AI opens its configuration page after it is added.
  await emptyApp.press("id:settings-detection-empty-channel-ai");
  await emptyApp.waitFor("id:settings-detection-detail-card");
  expect(emptyApp.shows("id:settings-detection-breadcrumb")).toBe(true);
  expect(emptyApp.shows("id:settings-detection-model-select-0")).toBe(true);
  expect(JSON.parse(emptyApp.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).order).toEqual(["ai"]);

  // The free Google endpoint enables itself and opens its explanation.
  const googleApp = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  await googleApp.waitFor("id:nav-integrations");
  await googleApp.press("id:nav-integrations");
  await googleApp.press("id:integrations-nav-language-detection");
  await googleApp.waitFor("id:settings-detection-empty");
  await googleApp.press("id:settings-detection-empty-channel-google");
  await googleApp.waitFor("id:settings-detection-detail-card");
  expect(googleApp.shows("id:settings-detection-detail-disclosure")).toBe(true);
  expect(googleApp.texts()).toContain(
    "Google Web's free translation endpoint. Stability is not guaranteed.",
  );
  expect(googleApp.shows("id:settings-detection-save")).toBe(false);
  expect(JSON.parse(googleApp.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).order).toEqual([
    "google",
  ]);
  await googleApp.press("id:settings-detection-breadcrumb-root");
  await googleApp.waitFor("id:settings-detection-card");
  expect(googleApp.shows("id:settings-detection-empty")).toBe(false);
  expect(googleApp.texts()).toContain("Free Google Translate endpoint");
  expect(googleApp.enabled("id:settings-detection-toggle-google")).toBe(true);

  // Google Cloud opens its API key page.
  const cloudApp = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  await cloudApp.waitFor("id:nav-integrations");
  await cloudApp.press("id:nav-integrations");
  await cloudApp.press("id:integrations-nav-language-detection");
  await cloudApp.waitFor("id:settings-detection-empty");
  await cloudApp.press("id:settings-detection-empty-channel-google-cloud");
  await cloudApp.waitFor("id:settings-detection-detail-card");
  expect(cloudApp.shows("id:settings-detection-google-cloud-api-key")).toBe(true);
});

test("language detection: localizes the empty state and the first-channel actions", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "zh-CN" } });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-empty");

  expect(app.texts()).toContain("暂未添加任何语言检测渠道");
  expect(app.texts()).toContain("可添加的渠道");
  expect(app.shows("role:button[添加 多模态模型]")).toBe(true);
  expect(app.shows("role:button[添加 Google]")).toBe(true);
  expect(app.shows("role:button[添加 Google Cloud]")).toBe(true);

  await app.press("id:settings-detection-empty-channel-google");
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.texts()).toContain("Google Web 免费翻译入口，不保证稳定性。");
  expect(app.shows("id:settings-detection-save")).toBe(false);
  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");
  expect(app.texts()).toContain("免费的 Google 翻译接口");
  expect(app.enabled("id:settings-detection-toggle-google")).toBe(true);
});

test("language detection: adds Google Cloud, hides add button when full, and removes channels", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-add");

  // Add Google Cloud via picker and configure its API key on the detail page.
  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-add-dialog");
  await app.press("id:settings-detection-option-google-cloud");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.shows("id:settings-detection-breadcrumb")).toBe(true);
  expect(app.texts()).toContain("API Key");
  expect(app.value("id:settings-detection-google-cloud-api-key")).toBe("");
  expect(app.enabled("id:settings-detection-save")).toBe(false);

  await app.type("id:settings-detection-google-cloud-api-key", "synthetic-cloud-key");
  await app.waitUntil(() => app.enabled("id:settings-detection-save"));
  await app.press("id:settings-detection-save");
  await app.waitUntil(() =>
    Boolean(
      JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).channels?.["google-cloud"]
        ?.credentialRef,
    ),
  );

  const saved = JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!) as {
    version: number;
    order: string[];
    channels: Record<
      string,
      { enabled: boolean; configured: boolean; config: unknown; credentialRef: string | null }
    >;
  };
  expect(saved.version).toBe(1);
  expect(saved.order).toEqual(["google-cloud"]);
  expect(saved.channels.ai).toBeUndefined();
  expect(saved.channels.google).toBeUndefined();
  expect(saved.channels["google-cloud"]).toMatchObject({ enabled: true, configured: true });
  expect(JSON.stringify(saved).includes("synthetic-cloud-key")).toBe(false);
  const credentialRef = saved.channels["google-cloud"]!.credentialRef!;
  expect(app.storage()[detectionCredentialStorageKey(credentialRef)]).toBe(
    JSON.stringify({ apiKey: "synthetic-cloud-key" }),
  );
  expect(app.value("id:settings-detection-google-cloud-api-key")).toBe("");
  expect(app.enabled("id:settings-detection-save")).toBe(true);
  expect(app.requests()).toHaveLength(0);

  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");
  expect(app.shows("id:settings-detection-detail-card")).toBe(false);
  expect(app.shows("id:settings-detection-role-google-cloud")).toBe(true);
  expect(app.texts()).toContain("API key saved");
  expect(app.texts()).toContain("Primary");
  expect(app.enabled("id:settings-detection-toggle-google-cloud")).toBe(true);

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-language-detection");
  await reopened.waitFor("id:settings-detection-card");
  expect(reopened.texts()).toContain("API key saved");
  expect(reopened.shows("id:settings-detection-role-google-cloud")).toBe(true);
  await reopened.press("id:settings-detection-channel-google-cloud");
  await reopened.waitFor("id:settings-detection-detail-card");
  expect(reopened.value("id:settings-detection-google-cloud-api-key")).toBe("");
  expect(reopened.shows("id:settings-detection-google-cloud-key-missing")).toBe(false);
  expect(reopened.requests()).toHaveLength(0);

  // Saving again without a new key keeps the stored one.
  await reopened.press("id:settings-detection-save");
  const resaved = JSON.parse(reopened.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!) as {
    channels: Record<string, { credentialRef: string }>;
  };
  expect(resaved.channels["google-cloud"]!.credentialRef).toBe(credentialRef);

  // Add the remaining two channels; once all 3 are added, the add button hides.
  await reopened.press("id:settings-detection-breadcrumb-root");
  await reopened.waitFor("id:settings-detection-add");
  await reopened.press("id:settings-detection-add");
  await reopened.waitFor("id:settings-detection-add-dialog");
  await reopened.press("id:settings-detection-option-google");
  await reopened.waitUntil(() => !reopened.shows("id:settings-detection-add-dialog"));
  await reopened.waitFor("id:settings-detection-detail-card");
  await reopened.press("id:settings-detection-breadcrumb-root");
  await reopened.waitFor("id:settings-detection-row-google");
  expect(reopened.shows("id:settings-detection-add")).toBe(true);
  expect(reopened.shows("id:settings-detection-card >> id:settings-detection-add")).toBe(false);

  await reopened.press("id:settings-detection-add");
  await reopened.waitFor("id:settings-detection-add-dialog");
  await reopened.press("id:settings-detection-option-ai");
  await reopened.waitUntil(() => !reopened.shows("id:settings-detection-add-dialog"));
  await reopened.waitFor("id:settings-detection-detail-card");
  await reopened.press("id:settings-detection-breadcrumb-root");
  await reopened.waitFor("id:settings-detection-card");
  expect(reopened.shows("id:settings-detection-add")).toBe(false);

  // Unconfigured AI removes directly; the enabled free Google row confirms before removing.
  await reopened.press("id:settings-detection-remove-ai");
  await reopened.waitUntil(() => !reopened.shows("id:settings-detection-row-ai"));
  expect(reopened.shows("id:settings-detection-remove-dialog")).toBe(false);
  expect(reopened.shows("id:settings-detection-add")).toBe(true);
  expect(reopened.shows("id:settings-detection-card >> id:settings-detection-add")).toBe(false);

  await reopened.press("id:settings-detection-remove-google");
  await reopened.waitFor("id:settings-detection-remove-dialog");
  await reopened.press("role:button[Remove]");
  await reopened.waitUntil(() => !reopened.shows("id:settings-detection-row-google"));

  // Configured Google Cloud confirms before removing and cleans up its stored key.
  await reopened.press("id:settings-detection-remove-google-cloud");
  await reopened.waitFor("id:settings-detection-remove-dialog");
  await reopened.press("role:button[Cancel]");
  await reopened.waitUntil(() => !reopened.shows("id:settings-detection-remove-dialog"));
  expect(reopened.shows("id:settings-detection-row-google-cloud")).toBe(true);

  await reopened.press("id:settings-detection-remove-google-cloud");
  await reopened.waitFor("id:settings-detection-remove-dialog");
  await reopened.press("role:button[Remove]");
  await reopened.waitUntil(() => !reopened.shows("id:settings-detection-row-google-cloud"));
  expect(reopened.shows("id:settings-detection-card")).toBe(false);
  expect(reopened.shows("id:settings-detection-add")).toBe(true);
  expect(reopened.storage()[detectionCredentialStorageKey(credentialRef)]).toBeUndefined();
});

test("language detection: applies preference changes immediately and rejects identical languages", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
    ],
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-preferences-card");
  expect(app.shows("id:settings-detection-save")).toBe(false);
  expect(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]).toBeUndefined();
  expect(app.storage()[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]).toBeUndefined();

  await app.press("id:settings-detection-native-language");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]!).nativeLanguage ===
      "zh",
  );

  await app.press("id:settings-detection-preferred-language");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]!)
        .preferredTranslationLanguage === "en",
  );
  expect(JSON.parse(app.storage()[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]!)).toMatchObject({
    version: 1,
    nativeLanguage: "zh",
    preferredTranslationLanguage: "en",
  });

  await app.press("id:settings-detection-preferred-language");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");
  await app.waitFor("id:settings-detection-error");
  expect(app.texts()).toContain("The primary language and the target language must differ.");
  expect(app.texts()).toContain("English");
  expect(
    JSON.parse(app.storage()[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]!)
      .preferredTranslationLanguage,
  ).toBe("en");

  await app.press("id:settings-detection-preferred-language");
  await app.waitFor("role:option[German]");
  await app.press("role:option[German]");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]!)
        .preferredTranslationLanguage === "de",
  );
  expect(app.shows("id:settings-detection-error")).toBe(false);
  expect(app.requests()).toHaveLength(0);

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-language-detection");
  await reopened.waitFor("id:settings-detection-preferences-card");
  expect(reopened.texts()).toContain("Chinese");
  expect(reopened.texts()).toContain("German");
});

test("language detection: keeps unavailable saved models and offers Models recovery", async () => {
  const savedSettings = detectionRecord({
    enabled: { ai: true },
    modelId: "m-removed",
  });
  const savedPreferences = detectionPreferencesRecord({ nativeLanguage: "zh" });
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
    ],
    extra: {
      [LANGUAGE_DETECTION_STORAGE_KEY]: savedSettings,
      [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: savedPreferences,
    },
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-summary-ai");
  expect(app.accessibility("id:settings-detection-summary-ai")?.name).toBe("Deleted model");
  expect(app.enabled("id:settings-detection-toggle-ai")).toBe(true);

  await app.press("id:settings-detection-channel-ai");
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.shows("id:settings-detection-model-select-0")).toBe(false);
  expect(app.shows("id:settings-detection-model-unavailable-0")).toBe(true);
  expect(app.shows("id:settings-detection-manage-models")).toBe(true);
  await app.press("id:settings-detection-manage-models");
  await app.waitFor("id:models-section");

  const emptyCatalog = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      extra: {
        [LANGUAGE_DETECTION_STORAGE_KEY]: savedSettings,
        [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: savedPreferences,
      },
    }),
  });
  await emptyCatalog.waitFor("id:nav-integrations");
  await emptyCatalog.press("id:nav-integrations");
  await emptyCatalog.press("id:integrations-nav-language-detection");
  await emptyCatalog.waitFor("id:settings-detection-summary-ai");
  expect(emptyCatalog.accessibility("id:settings-detection-summary-ai")?.name).toBe(
    "Deleted model",
  );
  await emptyCatalog.press("id:settings-detection-channel-ai");
  await emptyCatalog.waitFor("id:settings-detection-manage-models");
  expect(emptyCatalog.texts()).toContain("No enabled text-capable models available.");
  await emptyCatalog.press("id:settings-detection-manage-models");
  await emptyCatalog.waitFor("id:models-section");
});

test("language detection: reorders detectors and toggles enable state while preserving config", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
      makeModel({ id: "m-2", providerId: "ch-openai", modelKey: "gpt-4.1", enabled: true }),
    ],
    extra: {
      [LANGUAGE_DETECTION_STORAGE_KEY]: detectionRecord({
        enabled: { ai: true, google: true },
        modelId: "m-1",
      }),
    },
  });

  const app = await open(APP_ENTRY, { ...viewport, storage: seed });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-card");

  expect(app.shows("id:settings-detection-grip-ai")).toBe(true);
  expect(app.shows("id:settings-detection-grip-google")).toBe(true);
  expect(app.shows("id:settings-detection-role-ai")).toBe(true);
  expect(app.shows("id:settings-detection-role-google")).toBe(true);

  // The reorder grip stays hidden until its row is hovered.
  await app.hover("id:integrations-nav-language-detection");
  expect(app.viewStyle("id:settings-detection-grip-ai")?.opacity).toBe(0);
  await app.hover("id:settings-detection-row-ai");
  expect(app.viewStyle("id:settings-detection-grip-ai")?.opacity).toBe(1);

  // Dragging the second row above the first persists the new priority order.
  await app.drag("id:settings-detection-row-google", { x: 0, y: -80 });
  await app.waitUntil(
    () => JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).order[0] === "google",
  );

  await app.press("id:settings-detection-toggle-ai");
  await app.waitUntil(
    () => JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).channels.ai.enabled === false,
  );
  expect(app.shows("id:settings-detection-role-ai")).toBe(false);
  expect(app.shows("id:settings-detection-role-google")).toBe(true);
  expect(app.accessibility("id:settings-detection-summary-ai")?.name).toBe(
    "OpenAI Main · gpt-4.1-mini",
  );

  await app.press("id:settings-detection-channel-ai");
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.shows("id:settings-detection-model-select-0")).toBe(false);
  await app.press("id:settings-detection-model-toggle-0");
  await app.waitFor("id:settings-detection-model-select-0");
  await app.press("id:settings-detection-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1]");
  await app.press("role:option[OpenAI Main · gpt-4.1]");
  await app.press("id:settings-detection-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).channels.ai.config.modelIds[0] ===
      "m-2",
  );
  expect(JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).channels.ai.enabled).toBe(
    false,
  );

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-language-detection");
  await reopened.waitFor("id:settings-detection-card");
  expect(JSON.parse(reopened.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).order).toEqual([
    "google",
    "ai",
    "google-cloud",
  ]);
  expect(reopened.shows("id:settings-detection-role-google")).toBe(true);
  expect(reopened.shows("id:settings-detection-role-ai")).toBe(false);
});

test("language detection: the grip reorders detectors with the arrow keys and keeps the focus", async () => {
  // A Linux host delivers raw keys to the focused view, as a desktop does.
  const app = await open(APP_ENTRY, {
    ...viewport,
    platform: "linux",
    storage: {
      "settings.language": "en",
      [LANGUAGE_DETECTION_STORAGE_KEY]: detectionRecord({
        order: ["ai", "google"],
        enabled: { ai: false, google: true },
      }),
    },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-card");

  await app.press("id:settings-detection-grip-ai");
  await app.keyboard.press("arrowdown");
  await app.waitUntil(
    () => JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).order[0] === "google",
  );

  // The grip keeps the focus across the reorder, so the next key moves it back.
  await app.keyboard.press("arrowup");
  await app.waitUntil(
    () => JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).order[0] === "ai",
  );
});

test("language detection: keeps previous order and enabled state on a failed list write", async () => {
  const failing = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
      ],
      extra: {
        [LANGUAGE_DETECTION_STORAGE_KEY]: detectionRecord({
          order: ["google", "ai", "google-cloud"],
          enabled: { ai: false, google: false },
          modelId: "m-1",
        }),
      },
    }),
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === LANGUAGE_DETECTION_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failing.waitFor("id:nav-integrations");
  await failing.press("id:nav-integrations");
  await failing.press("id:integrations-nav-language-detection");
  await failing.waitFor("id:settings-detection-card");

  await failing.press("id:settings-detection-toggle-google");
  await failing.waitFor("id:settings-detection-list-error");
  expect(
    JSON.parse(failing.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).channels.google.enabled,
  ).toBe(false);

  await failing.drag("id:settings-detection-row-ai", { x: 0, y: -80 });
  await failing.wait(600);
  await failing.waitFor("id:settings-detection-list-error");
  expect(JSON.parse(failing.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).order).toEqual([
    "google",
    "ai",
    "google-cloud",
  ]);

  // A failed add write surfaces an error and stays on the list without opening detail.
  const failingAdd = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === LANGUAGE_DETECTION_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failingAdd.waitFor("id:nav-integrations");
  await failingAdd.press("id:nav-integrations");
  await failingAdd.press("id:integrations-nav-language-detection");
  await failingAdd.waitFor("id:settings-detection-add");
  await failingAdd.press("id:settings-detection-add");
  await failingAdd.waitFor("id:settings-detection-add-dialog");
  await failingAdd.press("id:settings-detection-option-ai");
  await failingAdd.waitUntil(() => !failingAdd.shows("id:settings-detection-add-dialog"));
  await failingAdd.waitFor("id:settings-detection-list-error");
  expect(failingAdd.shows("id:settings-detection-detail-card")).toBe(false);
  expect(failingAdd.shows("id:settings-detection-card")).toBe(false);
  expect(failingAdd.storage()[LANGUAGE_DETECTION_STORAGE_KEY]).toBeUndefined();
});

test("language detection: localizes detector labels and preference help in both languages", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-add");
  expect(app.texts()).toContain("Language Detection");
  expect(app.texts()).toContain("Add Channel");
  expect(app.texts()).toContain("Automatic detection preferences");
  expect(app.texts()).toContain("Primary language");
  expect(app.texts()).toContain("Target language");

  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-add-dialog");
  expect(app.texts()).toContain("LLM");
  expect(app.texts()).toContain("Google");
  expect(app.texts()).toContain("Google Cloud");
  await app.press("id:settings-detection-option-google");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.texts()).toContain(
    "Google Web's free translation endpoint. Stability is not guaranteed.",
  );
  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-row-google");
  expect(app.texts()).toContain("Free Google Translate endpoint");

  expect(app.texts()).not.toContain(LANGUAGE_DETECTION_HELP.en.native);
  await app.hover("id:settings-detection-native-language-label");
  await app.waitUntil(() => app.texts().includes(LANGUAGE_DETECTION_HELP.en.native));
  await app.hover("id:settings-detection-preferred-language-label");
  await app.waitUntil(() => app.texts().includes(LANGUAGE_DETECTION_HELP.en.preferred));

  await app.press("id:nav-settings");
  await app.press("id:settings-nav-general");
  expect(app.shows("id:settings-detection-add")).toBe(false);
  await app.press("id:language-zh-CN");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-card");
  expect(app.texts()).toContain("语言检测");
  expect(app.texts()).toContain("添加渠道");
  expect(app.texts()).toContain("免费的 Google 翻译接口");
  await app.press("id:settings-detection-channel-google");
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.texts()).toContain("Google Web 免费翻译入口，不保证稳定性。");
  await app.press("id:settings-detection-breadcrumb-root");
  await app.waitFor("id:settings-detection-card");
  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-add-dialog");
  expect(app.texts()).toContain("多模态模型");
  await app.press("id:settings-detection-add-cancel");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  expect(app.texts()).toContain("自动检测语言偏好");
  expect(app.texts()).toContain("首要语言");
  expect(app.texts()).toContain("目标语言");
  expect(app.texts()).not.toContain(LANGUAGE_DETECTION_HELP.zh.native);
  await app.hover("id:settings-detection-native-language-label");
  await app.waitUntil(() => app.texts().includes(LANGUAGE_DETECTION_HELP.zh.native));
  await app.hover("id:settings-detection-preferred-language-label");
  await app.waitUntil(() => app.texts().includes(LANGUAGE_DETECTION_HELP.zh.preferred));
});

test("language detection: renders detector list and detail in dark compact mode with reduced motion", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    width: 720,
    height: 520,
    colorScheme: "dark",
    reducedMotion: true,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
      ],
      extra: {
        "settings.language": "zh-CN",
        [LANGUAGE_DETECTION_STORAGE_KEY]: detectionRecord({
          enabled: { ai: true },
          modelId: "m-1",
        }),
        [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: detectionPreferencesRecord({
          nativeLanguage: "zh",
          preferredTranslationLanguage: "en",
        }),
      },
    }),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-card");
  expect(app.shows("id:settings-detection-role-ai")).toBe(true);
  expect(app.shows("id:settings-detection-preferences-card")).toBe(true);
  await app.press("id:settings-detection-channel-ai");
  await app.waitFor("id:settings-detection-detail-card");
  expect(app.shows("id:settings-detection-priority-info")).toBe(false);
  expect(app.shows("id:settings-detection-preferences-card")).toBe(false);
});

test("ocr settings: starts empty, adds AI from the empty state, and configures it on its detail page", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({
        id: "m-vision",
        providerId: "ch-openai",
        modelKey: "gpt-4.1",
        enabled: true,
        capabilities: { text: true, image: true, pdf: false, video: false },
      }),
      makeModel({
        id: "m-text",
        providerId: "ch-openai",
        modelKey: "gpt-4.1-mini",
        enabled: true,
        capabilities: { text: true, image: false, pdf: false, video: false },
      }),
    ],
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-nav-ocr");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-add");

  // Default state shows the empty-state card and no pre-populated channel card.
  expect(app.shows("id:settings-ocr-card")).toBe(false);
  expect(app.shows("id:settings-ocr-row-ai")).toBe(false);
  expect(app.shows("id:settings-ocr-row-baidu")).toBe(false);
  expect(app.shows("id:settings-ocr-empty")).toBe(true);
  expect(app.shows("id:settings-ocr-priority-info")).toBe(true);
  expect(app.texts()).toContain("No OCR channels yet");
  expect(app.texts()).toContain("Available channels");
  expect(app.shows("id:settings-ocr-empty-channel-ai")).toBe(true);
  expect(app.shows("id:settings-ocr-empty-channel-baidu")).toBe(true);
  expect(app.texts()).toContain("LLM");
  expect(app.texts()).toContain("Baidu OCR");
  expect(app.storage()[OCR_STORAGE_KEY]).toBeUndefined();

  // Escape and Cancel dismiss the picker cleanly without writing.
  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-option-ai");
  expect(app.shows("id:settings-ocr-option-baidu")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-ocr-add-dialog"));
  expect(app.shows("id:settings-ocr-card")).toBe(false);
  expect(app.storage()[OCR_STORAGE_KEY]).toBeUndefined();

  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-add-dialog");
  await app.press("id:settings-ocr-add-cancel");
  await app.waitUntil(() => !app.shows("id:settings-ocr-add-dialog"));
  expect(app.storage()[OCR_STORAGE_KEY]).toBeUndefined();

  // Picking AI in the empty state adds it and navigates straight to its configuration page.
  await app.press("id:settings-ocr-empty-channel-ai");
  await app.waitFor("id:settings-ocr-detail-card");
  expect(app.shows("id:settings-ocr-breadcrumb")).toBe(true);
  expect(app.shows("id:settings-ocr-breadcrumb-root")).toBe(true);
  expect(app.shows("id:settings-ocr-detail-title")).toBe(true);
  expect(app.shows("id:settings-ocr-priority-info")).toBe(false);
  expect(app.shows("id:settings-ocr-add")).toBe(false);
  expect(app.enabled("id:settings-ocr-save")).toBe(false);

  await app.press("id:settings-ocr-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1]");
  expect(app.texts()).not.toContain("OpenAI Main · gpt-4.1-mini");
  await app.press("role:option[OpenAI Main · gpt-4.1]");
  await app.waitFor("id:settings-ocr-save");
  expect(app.enabled("id:settings-ocr-save")).toBe(true);

  await app.press("id:settings-ocr-save");
  await app.waitUntil(() => Boolean(app.storage()[OCR_STORAGE_KEY]));
  expect(JSON.parse(app.storage()[OCR_STORAGE_KEY]!)).toEqual({
    version: 1,
    order: ["ai"],
    channels: {
      ai: {
        enabled: true,
        configured: true,
        config: { modelIds: ["m-vision"] },
        credentialRef: null,
      },
    },
  });
  expect(app.requests()).toHaveLength(0);

  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-card");
  expect(app.shows("id:settings-ocr-detail-card")).toBe(false);
  expect(app.shows("id:settings-ocr-empty")).toBe(false);
  expect(app.shows("id:settings-ocr-role-ai")).toBe(true);
  expect(app.texts()).toContain("Primary");
  expect(app.accessibility("id:settings-ocr-summary-ai")?.name).toBe("OpenAI Main · gpt-4.1");
  expect(app.enabled("id:settings-ocr-toggle-ai")).toBe(true);
  expect(app.shows("id:settings-ocr-grip-ai")).toBe(false);

  // Leaving the category and returning keeps the saved configuration.
  await app.press("id:integrations-nav-models");
  await app.waitFor("id:models-section");
  expect(app.shows("id:settings-ocr-card")).toBe(false);
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");
  expect(app.accessibility("id:settings-ocr-summary-ai")?.name).toBe("OpenAI Main · gpt-4.1");

  expect(app.texts()).not.toContain(OCR_PRIORITY_HINT.en);
  await app.hover("id:settings-ocr-priority-info");
  await app.waitUntil(() => app.texts().includes(OCR_PRIORITY_HINT.en));

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-ocr");
  await reopened.waitFor("id:settings-ocr-card");
  expect(reopened.accessibility("id:settings-ocr-summary-ai")?.name).toBe("OpenAI Main · gpt-4.1");
  expect(reopened.shows("id:settings-ocr-role-ai")).toBe(true);
  expect(reopened.shows("id:settings-ocr-add")).toBe(true);
  expect(reopened.shows("id:settings-ocr-windows-only")).toBe(false);
  expect(reopened.requests()).toHaveLength(0);

  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  await reopened.press("id:settings-nav-general");
  await reopened.press("id:language-zh-CN");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-ocr");
  await reopened.waitFor("id:settings-ocr-card");
  expect(reopened.texts()).toContain("添加渠道");
  expect(reopened.texts()).not.toContain(OCR_PRIORITY_HINT.zh);
  await reopened.hover("id:settings-ocr-priority-info");
  await reopened.waitUntil(() => reopened.texts().includes(OCR_PRIORITY_HINT.zh));
  expect(reopened.texts()).toContain("首选");
  await reopened.press("id:settings-ocr-add");
  await reopened.waitFor("id:settings-ocr-add-dialog");
  expect(reopened.shows("id:settings-ocr-option-ai")).toBe(false);
  expect(reopened.shows("id:settings-ocr-option-baidu")).toBe(true);
  expect(reopened.texts()).toContain("百度 OCR");
  await reopened.press("id:settings-ocr-add-cancel");
  await reopened.press("id:settings-ocr-channel-ai");
  await reopened.waitFor("id:settings-ocr-detail-card");
  expect(reopened.shows("id:settings-ocr-model-row-0 >> text:主模型")).toBe(true);
  expect(reopened.shows("id:settings-ocr-add-model >> text:添加模型")).toBe(true);
  expect(reopened.shows("id:settings-ocr-model-select-0")).toBe(false);
  await reopened.press("id:settings-ocr-model-toggle-0");
  await reopened.waitFor("id:settings-ocr-model-select-0");
  expect(reopened.texts()).toContain("模型");
  expect(reopened.texts()).toContain("推理等级");
});

// Only the headless driver can simulate the platform independently of the host OS.
test("ocr settings: an open priority tooltip does not keep the picker from closing on Escape", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: makeSeedStorage({}) });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-add");

  await app.hover("id:settings-ocr-priority-info");
  await app.waitUntil(() => app.texts().includes(OCR_PRIORITY_HINT.en));
  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-add-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-ocr-add-dialog"));
  expect(app.storage()[OCR_STORAGE_KEY]).toBeUndefined();
});

test("language detection: an open priority tooltip does not keep the picker from closing on Escape", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: makeSeedStorage({}) });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-add");

  await app.hover("id:settings-detection-priority-info");
  await app.waitUntil(() => app.texts().includes(DETECTION_PRIORITY_HINT.en));
  await app.press("id:settings-detection-add");
  await app.waitFor("id:settings-detection-add-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-detection-add-dialog"));
  expect(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY]).toBeUndefined();
});

test("ocr settings: localizes the empty state and the first-channel action", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "zh-CN" } });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-empty");

  expect(app.texts()).toContain("暂未添加任何 OCR 识别渠道");
  expect(app.texts()).toContain("可添加的渠道");
  expect(app.texts()).toContain("多模态模型");
  expect(app.texts()).toContain("百度 OCR");
  expect(app.shows("role:button[添加 多模态模型]")).toBe(true);
  expect(app.shows("role:button[添加 百度 OCR]")).toBe(true);

  await app.press("id:settings-ocr-empty-channel-baidu");
  await app.waitFor("id:settings-ocr-detail-card");
  expect(app.shows("id:settings-ocr-add-dialog")).toBe(false);
  expect(app.texts()).toContain("模式");
});

test("ocr settings: an open priority tooltip does not swallow Escape for the remove dialog", async () => {
  const ref = "tooltip-remove-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({
          order: ["baidu"],
          enabled: { baidu: true },
          baidu: { operation: "accurate", credentialRef: ref },
        }),
        [ocrCredentialStorageKey(ref)]: JSON.stringify({
          apiKey: "saved-api-key",
          secretKey: "saved-secret-key",
        }),
      },
    }),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");

  await app.hover("id:settings-ocr-priority-info");
  await app.waitUntil(() => app.texts().includes(OCR_PRIORITY_HINT.en));
  await app.press("id:settings-ocr-remove-baidu");
  await app.waitFor("id:settings-ocr-remove-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-ocr-remove-dialog"));
  expect(app.shows("id:settings-ocr-row-baidu")).toBe(true);
});

test("ocr settings: only a platform without capture explains itself", async () => {
  const mac = await open(APP_ENTRY, { ...viewport, platform: "macos" });
  await mac.waitFor("id:nav-integrations");
  await mac.press("id:nav-integrations");
  await mac.press("id:integrations-nav-ocr");
  await mac.waitFor("id:settings-ocr-empty");
  expect(mac.shows("id:settings-ocr-capture-unavailable")).toBe(false);

  const linux = await open(APP_ENTRY, { ...viewport, platform: "linux" });
  await linux.waitFor("id:nav-integrations");
  await linux.press("id:nav-integrations");
  await linux.press("id:integrations-nav-ocr");
  await linux.waitFor("id:settings-ocr-capture-unavailable");
  await linux.press("id:settings-ocr-capture-unavailable-dismiss");
  await linux.waitUntil(() => !linux.shows("id:settings-ocr-capture-unavailable"));
});

test("ocr settings: keeps an unavailable saved model and offers Models recovery", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({
        id: "m-vision",
        providerId: "ch-openai",
        modelKey: "gpt-4.1",
        enabled: true,
        capabilities: { text: true, image: true, pdf: false, video: false },
      }),
    ],
    extra: {
      [OCR_STORAGE_KEY]: ocrRecord({ modelId: "m-removed" }),
    },
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-summary-ai");
  expect(app.accessibility("id:settings-ocr-summary-ai")?.name).toBe("Deleted model");

  await app.press("id:settings-ocr-channel-ai");
  await app.waitFor("id:settings-ocr-model-unavailable-0");
  expect(app.texts()).toContain("Model no longer exists in Models.");
  expect(app.shows("id:settings-ocr-manage-models")).toBe(true);
  // The saved choice stays visible without exposing its raw id.
  expect(app.texts()).toContain("Deleted model");
  expect(app.texts().join("\n")).not.toContain("m-removed");

  await app.press("id:settings-ocr-manage-models");
  await app.waitFor("id:models-section");

  // An image-incapable saved model is reported the same way, without an invalid option.
  const lostImage = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-vision",
          providerId: "ch-openai",
          modelKey: "gpt-4.1",
          enabled: true,
          capabilities: { text: true, image: false, pdf: false, video: false },
        }),
      ],
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({ modelId: "m-vision" }),
      },
    }),
  });
  await lostImage.waitFor("id:nav-integrations");
  await lostImage.press("id:nav-integrations");
  await lostImage.press("id:integrations-nav-ocr");
  await lostImage.press("id:settings-ocr-channel-ai");
  await lostImage.waitFor("id:settings-ocr-model-unavailable-0");
  expect(lostImage.texts()).toContain("Model does not support images.");
});

test("ocr settings: an empty catalog or a failed write keeps the active binding", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({
        id: "m-text",
        providerId: "ch-openai",
        modelKey: "gpt-4.1-mini",
        enabled: true,
        capabilities: { text: true, image: false, pdf: false, video: false },
      }),
    ],
    extra: {
      [OCR_STORAGE_KEY]: ocrRecord({ modelId: "m-vision" }),
    },
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.press("id:settings-ocr-channel-ai");
  await app.waitFor("id:settings-ocr-models-recovery");
  expect(app.shows("id:settings-ocr-model-row-0")).toBe(true);
  expect(app.shows("id:settings-ocr-model-select-0")).toBe(false);
  await app.press("id:settings-ocr-model-toggle-0");
  await app.waitFor("id:settings-ocr-model-select-0");
  expect(app.enabled("id:settings-ocr-model-select-0")).toBe(true);
  expect(app.texts()).toContain("Deleted model");
  expect(app.enabled("id:settings-ocr-save")).toBe(false);
  await app.press("id:settings-ocr-manage-models");
  await app.waitFor("id:models-section");

  const failingWrite = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-vision",
          providerId: "ch-openai",
          modelKey: "gpt-4.1",
          enabled: true,
          capabilities: { text: true, image: true, pdf: false, video: false },
        }),
        makeModel({
          id: "m-vision-2",
          providerId: "ch-openai",
          modelKey: "gpt-4o",
          enabled: true,
          capabilities: { text: true, image: true, pdf: false, video: false },
        }),
      ],
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({ modelId: "m-vision" }),
      },
    }),
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === OCR_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failingWrite.waitFor("id:nav-integrations");
  await failingWrite.press("id:nav-integrations");
  await failingWrite.press("id:integrations-nav-ocr");
  await failingWrite.press("id:settings-ocr-channel-ai");
  await failingWrite.waitFor("id:settings-ocr-detail-card");
  await failingWrite.press("id:settings-ocr-model-toggle-0");
  await failingWrite.waitFor("id:settings-ocr-model-select-0");
  await failingWrite.press("id:settings-ocr-model-select-0");
  await failingWrite.waitFor("role:option[OpenAI Main · gpt-4o]");
  await failingWrite.press("role:option[OpenAI Main · gpt-4o]");
  await failingWrite.press("id:settings-ocr-save");
  await failingWrite.waitFor("id:settings-ocr-error");
  expect(failingWrite.texts()).toContain(
    "Could not save the settings. Check storage and try again.",
  );
  expect(failingWrite.texts()).toContain("OpenAI Main · gpt-4o");
  expect(JSON.parse(failingWrite.storage()[OCR_STORAGE_KEY]!).channels.ai.config.modelIds[0]).toBe(
    "m-vision",
  );
});

test("ocr settings: saves Baidu keys on detail page and restores a blank form", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: makeSeedStorage({}) });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-add");

  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-add-dialog");
  await app.press("id:settings-ocr-option-baidu");
  await app.waitUntil(() => !app.shows("id:settings-ocr-add-dialog"));
  await app.waitFor("id:settings-ocr-detail-card");

  expect(app.texts()).toContain("Accurate with Location");
  expect(app.shows("id:settings-ocr-model-row-0")).toBe(false);
  expect(app.shows("id:settings-ocr-model-select-0")).toBe(false);
  expect(app.shows("id:settings-ocr-models-recovery")).toBe(false);
  expect(app.shows("id:settings-ocr-manage-models")).toBe(false);
  expect(app.enabled("id:settings-ocr-save")).toBe(false);

  await app.type("id:settings-ocr-baidu-api-key", "synthetic-api-key");
  expect(app.enabled("id:settings-ocr-save")).toBe(false);
  const added = JSON.parse(app.storage()[OCR_STORAGE_KEY]!).channels.baidu;
  expect(added).toMatchObject({ configured: false, credentialRef: null });
  await app.type("id:settings-ocr-baidu-secret-key", "synthetic-secret-key");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));
  await app.press("id:settings-ocr-save");
  await app.waitUntil(() => Boolean(app.storage()[OCR_STORAGE_KEY]));
  const saved = JSON.parse(app.storage()[OCR_STORAGE_KEY]!) as {
    version: number;
    order: string[];
    channels: Record<
      string,
      { enabled: boolean; config: { operation: string }; credentialRef: string }
    >;
  };
  expect(saved.version).toBe(1);
  expect(saved.order).toEqual(["baidu"]);
  expect(saved.channels.ai).toBeUndefined();
  expect(saved.channels["google-cloud"]).toBeUndefined();
  expect(saved.channels.baidu!.enabled).toBe(true);
  expect(saved.channels.baidu!.config.operation).toBe("accurate");
  expect(JSON.stringify(saved).includes("synthetic")).toBe(false);
  expect(
    JSON.parse(app.storage()[ocrCredentialStorageKey(saved.channels.baidu!.credentialRef)]!),
  ).toEqual({
    apiKey: "synthetic-api-key",
    secretKey: "synthetic-secret-key",
  });
  expect(app.value("id:settings-ocr-baidu-api-key")).toBe("");
  expect(app.value("id:settings-ocr-baidu-secret-key")).toBe("");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));
  expect(app.requests()).toHaveLength(0);

  // Clicking OCR in the left rail also returns from the detail page to the list.
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");
  expect(app.shows("id:settings-ocr-role-baidu")).toBe(true);
  expect(app.texts()).toContain("Primary");
  expect(app.texts()).toContain("Accurate with Location");

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-ocr");
  await reopened.waitFor("id:settings-ocr-card");
  expect(reopened.texts()).toContain("Baidu OCR");
  expect(reopened.texts()).toContain("Accurate with Location");
  await reopened.press("id:settings-ocr-channel-baidu");
  await reopened.waitFor("id:settings-ocr-detail-card");
  expect(reopened.value("id:settings-ocr-baidu-api-key")).toBe("");
  expect(reopened.value("id:settings-ocr-baidu-secret-key")).toBe("");
  expect(reopened.requests()).toHaveLength(0);

  await reopened.press("id:nav-settings");
  await reopened.press("id:settings-nav-general");
  await reopened.press("id:language-zh-CN");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-ocr");
  await reopened.waitFor("id:settings-ocr-card");
  expect(reopened.texts()).toContain("百度 OCR");
  expect(reopened.texts()).toContain("高精度含位置版");
  await reopened.press("id:settings-ocr-channel-baidu");
  await reopened.waitFor("id:settings-ocr-detail-card");
  expect(reopened.texts()).toContain("模式");
});

test("ocr settings: saves a Vision key without showing it, then keeps it through toggle and reorder", async () => {
  const visionKey = "synthetic-vision-key";
  const app = await open(APP_ENTRY, { ...viewport, storage: makeSeedStorage({}) });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-empty-channel-google-cloud");
  expect(app.texts()).toContain("Google Cloud Vision");

  await app.press("id:settings-ocr-empty-channel-google-cloud");
  await app.waitFor("id:settings-ocr-detail-card");
  expect(app.shows("id:settings-ocr-google-api-key")).toBe(true);
  expect(app.shows("id:settings-ocr-baidu-api-key")).toBe(false);
  expect(app.shows("id:settings-ocr-baidu-operation")).toBe(false);
  expect(app.shows("id:settings-ocr-model-row-0")).toBe(false);
  expect(app.shows("id:settings-ocr-model-select-0")).toBe(false);
  expect(app.enabled("id:settings-ocr-save")).toBe(false);

  await app.type("id:settings-ocr-google-api-key", "  " + visionKey + "  ");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));
  await app.press("id:settings-ocr-save");
  await app.waitUntil(() => Boolean(app.storage()[OCR_STORAGE_KEY]));

  const saved = JSON.parse(app.storage()[OCR_STORAGE_KEY]!) as {
    order: string[];
    channels: Record<string, { enabled: boolean; credentialRef: string }>;
  };
  expect(saved.order).toEqual(["google-cloud"]);
  expect(saved.channels["google-cloud"]!.enabled).toBe(true);
  expect(JSON.stringify(saved).includes(visionKey)).toBe(false);
  expect(app.texts().join(" ").includes(visionKey)).toBe(false);
  expect(app.value("id:settings-ocr-google-api-key")).toBe("");
  const credentialRef = saved.channels["google-cloud"]!.credentialRef;
  expect(JSON.parse(app.storage()[ocrCredentialStorageKey(credentialRef)]!)).toEqual({
    apiKey: visionKey,
  });

  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-card");
  expect(app.texts()).toContain("Configured");
  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-option-ai");
  await app.press("id:settings-ocr-option-ai");
  await app.waitFor("id:settings-ocr-detail-card");
  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-card");
  await app.drag("id:settings-ocr-row-ai", { x: 0, y: -80 });
  await app.waitUntil(() => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).order[0] === "ai");
  await app.press("id:settings-ocr-toggle-google-cloud");
  await app.waitUntil(
    () => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).channels["google-cloud"].enabled === false,
  );
  expect(app.storage()[ocrCredentialStorageKey(credentialRef)]).toBe(
    JSON.stringify({ apiKey: visionKey }),
  );
  expect(app.texts().join(" ").includes(visionKey)).toBe(false);

  await app.press("id:settings-ocr-channel-google-cloud");
  await app.waitFor("id:settings-ocr-google-api-key");
  expect(app.value("id:settings-ocr-google-api-key")).toBe("");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));
  expect(app.shows("id:settings-ocr-baidu-operation")).toBe(false);
});

test("ocr settings: an unreadable Vision key does not change the Baidu summary", async () => {
  const baiduRef = "baidu-ref";
  const googleRef = "google-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      extra: {
        [OCR_STORAGE_KEY]: collectionRecord(["baidu", "google-cloud"], {
          baidu: {
            enabled: true,
            configured: true,
            config: { operation: "accurate" },
            credentialRef: baiduRef,
          },
          "google-cloud": {
            enabled: true,
            configured: true,
            config: {},
            credentialRef: googleRef,
          },
        }),
        [ocrCredentialStorageKey(baiduRef)]: JSON.stringify({
          apiKey: "synthetic-api-key",
          secretKey: "synthetic-secret-key",
        }),
        [ocrCredentialStorageKey(googleRef)]: "not-json",
      },
    }),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-summary-google-cloud");
  expect(app.accessibility("id:settings-ocr-summary-baidu")?.name).toBe("Accurate with Location");
  expect(app.accessibility("id:settings-ocr-summary-google-cloud")?.name).toBe(
    "The saved credential could not be read. Enter it again.",
  );
  expect(app.texts()).not.toContain("The saved Baidu keys could not be read. Enter both keys.");

  await app.press("id:settings-ocr-channel-google-cloud");
  await app.waitFor("id:settings-ocr-key-missing");
  expect(app.count("id:settings-ocr-key-missing")).toBe(1);
  expect(app.shows("id:settings-ocr-google-key-missing")).toBe(false);
  expect(app.shows("id:settings-ocr-baidu-operation")).toBe(false);
  expect(app.enabled("id:settings-ocr-save")).toBe(false);
  await app.type("id:settings-ocr-google-api-key", "replacement-vision-key");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));
});

test("ocr settings: removes channels, confirms saved configs, and re-offers the picker", async () => {
  const ref = "removable-baidu-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-vision",
          providerId: "ch-openai",
          modelKey: "gpt-4.1",
          enabled: true,
          capabilities: { text: true, image: true, pdf: false, video: false },
        }),
      ],
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({
          order: ["ai", "baidu"],
          enabled: { ai: true, baidu: true },
          modelId: "m-vision",
          baidu: { operation: "accurate", credentialRef: ref },
        }),
        [ocrCredentialStorageKey(ref)]: JSON.stringify({
          apiKey: "saved-api-key",
          secretKey: "saved-secret-key",
        }),
      },
    }),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");
  expect(app.shows("id:settings-ocr-add")).toBe(true);

  // A configured channel confirms before removing.
  await app.press("id:settings-ocr-remove-ai");
  await app.waitFor("id:settings-ocr-remove-dialog");
  await app.press("role:button[Cancel]");
  await app.waitUntil(() => !app.shows("id:settings-ocr-remove-dialog"));
  expect(app.shows("id:settings-ocr-row-ai")).toBe(true);

  await app.press("id:settings-ocr-remove-ai");
  await app.waitFor("id:settings-ocr-remove-dialog");
  await app.press("role:button[Remove]");
  await app.waitUntil(() => !app.shows("id:settings-ocr-row-ai"));
  const afterAi = JSON.parse(app.storage()[OCR_STORAGE_KEY]!);
  expect(afterAi.order).toEqual(["baidu"]);
  expect(afterAi.channels.ai).toBeUndefined();
  expect(Object.keys(afterAi.channels)).toEqual(["baidu"]);
  expect(app.shows("id:settings-ocr-add")).toBe(true);
  expect(app.shows("id:settings-ocr-grip-baidu")).toBe(false);

  // Removing Baidu clears its credential and leaves the empty list.
  await pressWhenEnabled(app, "id:settings-ocr-remove-baidu");
  await app.waitFor("id:settings-ocr-remove-dialog");
  await app.press("role:button[Remove]");
  await app.waitUntil(() => !app.shows("id:settings-ocr-card"));
  expect(app.shows("id:settings-ocr-row-baidu")).toBe(false);
  expect(app.shows("id:settings-ocr-empty")).toBe(true);
  expect(app.texts()).toContain("No OCR channels yet");
  expect(app.storage()[ocrCredentialStorageKey(ref)]).toBeUndefined();
  expect(JSON.parse(app.storage()[OCR_STORAGE_KEY]!)).toMatchObject({
    version: 1,
    order: [],
    channels: {},
  });
  expect(app.shows("id:settings-ocr-add")).toBe(true);
});

test("ocr settings: an unconfigured channel removes without confirmation", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({
          order: ["ai", "baidu"],
          enabled: { ai: false, baidu: false },
        }),
      },
    }),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");

  await app.press("id:settings-ocr-remove-baidu");
  await app.waitUntil(() => !app.shows("id:settings-ocr-row-baidu"));
  expect(app.shows("id:settings-ocr-remove-dialog")).toBe(false);
  expect(JSON.parse(app.storage()[OCR_STORAGE_KEY]!).order).toEqual(["ai"]);
  expect(app.shows("id:settings-ocr-add")).toBe(true);
  expect(app.shows("id:settings-ocr-grip-ai")).toBe(false);
});

test("ocr settings: a failed add write stays on the list and reports the error", async () => {
  const failing = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({}),
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === OCR_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failing.waitFor("id:nav-integrations");
  await failing.press("id:nav-integrations");
  await failing.press("id:integrations-nav-ocr");
  await failing.waitFor("id:settings-ocr-add");
  await failing.press("id:settings-ocr-add");
  await failing.waitFor("id:settings-ocr-add-dialog");
  await failing.press("id:settings-ocr-option-ai");
  await failing.waitUntil(() => !failing.shows("id:settings-ocr-add-dialog"));
  await failing.waitFor("id:settings-ocr-list-error");
  expect(failing.shows("id:settings-ocr-detail-card")).toBe(false);
  expect(failing.shows("id:settings-ocr-card")).toBe(false);
  expect(failing.storage()[OCR_STORAGE_KEY]).toBeUndefined();
});

test("ocr settings: reorders channels and toggles enable state while preserving config", async () => {
  const ref = "saved-baidu-ref";
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({
        id: "m-vision",
        providerId: "ch-openai",
        modelKey: "gpt-4.1",
        enabled: true,
        capabilities: { text: true, image: true, pdf: false, video: false },
      }),
    ],
    extra: {
      [OCR_STORAGE_KEY]: ocrRecord({
        order: ["ai", "baidu"],
        enabled: { ai: true, baidu: true },
        modelId: "m-vision",
        baidu: { operation: "general", credentialRef: ref },
      }),
      [ocrCredentialStorageKey(ref)]: JSON.stringify({
        apiKey: "saved-api-key",
        secretKey: "saved-secret-key",
      }),
    },
  });

  const app = await open(APP_ENTRY, { ...viewport, storage: seed });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");

  expect(app.shows("id:settings-ocr-grip-ai")).toBe(true);
  expect(app.shows("id:settings-ocr-grip-baidu")).toBe(true);
  expect(app.shows("id:settings-ocr-role-ai")).toBe(true);
  expect(app.shows("id:settings-ocr-role-baidu")).toBe(true);

  // The reorder grip stays hidden until its row is hovered.
  await app.hover("id:integrations-nav-ocr");
  expect(app.viewStyle("id:settings-ocr-grip-ai")?.opacity).toBe(0);
  await app.hover("id:settings-ocr-row-ai");
  expect(app.viewStyle("id:settings-ocr-grip-ai")?.opacity).toBe(1);
  await app.hover("id:settings-ocr-row-ai");
  expect(app.viewStyle("id:settings-ocr-grip-ai")?.opacity).toBe(1);

  // Dragging the second row above the first persists the new priority order.
  await app.drag("id:settings-ocr-row-baidu", { x: 0, y: -80 });
  await app.waitUntil(() => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).order[0] === "baidu");

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-ocr");
  await reopened.waitFor("id:settings-ocr-card");
  expect(JSON.parse(reopened.storage()[OCR_STORAGE_KEY]!).order).toEqual(["baidu", "ai"]);

  // Disabling Baidu keeps its credentials & summary, and promotes AI to Primary.
  await reopened.press("id:settings-ocr-toggle-baidu");
  await reopened.waitUntil(
    () => JSON.parse(reopened.storage()[OCR_STORAGE_KEY]!).channels.baidu.enabled === false,
  );
  expect(reopened.shows("id:settings-ocr-role-baidu")).toBe(false);
  expect(reopened.shows("id:settings-ocr-role-ai")).toBe(true);
  expect(reopened.texts()).toContain("General with Location");
  expect(reopened.storage()[ocrCredentialStorageKey(ref)]).toBe(
    JSON.stringify({ apiKey: "saved-api-key", secretKey: "saved-secret-key" }),
  );

  // Editing an already-configured disabled channel preserves its disabled state.
  await reopened.press("id:settings-ocr-channel-baidu");
  await reopened.waitFor("id:settings-ocr-detail-card");
  await reopened.press("id:settings-ocr-baidu-operation");
  await reopened.waitFor("role:option[Accurate Basic]");
  await reopened.press("role:option[Accurate Basic]");
  await reopened.press("id:settings-ocr-save");
  await reopened.waitUntil(
    () =>
      JSON.parse(reopened.storage()[OCR_STORAGE_KEY]!).channels.baidu.config.operation ===
      "accurate_basic",
  );
  expect(JSON.parse(reopened.storage()[OCR_STORAGE_KEY]!).channels.baidu.enabled).toBe(false);
});

test("ocr settings: the grip reorders channels with the arrow keys and keeps the focus", async () => {
  // A Linux host delivers raw keys to the focused view, as a desktop does.
  const app = await open(APP_ENTRY, {
    ...viewport,
    platform: "linux",
    storage: makeSeedStorage({
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({
          order: ["ai", "baidu"],
          enabled: { ai: false, baidu: false },
        }),
      },
    }),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");

  await app.press("id:settings-ocr-grip-ai");
  await app.keyboard.press("arrowdown");
  await app.waitUntil(() => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).order[0] === "baidu");

  // The grip keeps the focus across the reorder, so the next key moves it back.
  await app.keyboard.press("arrowup");
  await app.waitUntil(() => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).order[0] === "ai");
});

test("ocr settings: keeps previous order and enabled state on a failed list write", async () => {
  const ref = "saved-baidu-ref";
  const failing = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({
          order: ["baidu", "ai"],
          enabled: { ai: false, baidu: false },
          baidu: { operation: "accurate_basic", credentialRef: ref },
        }),
        [ocrCredentialStorageKey(ref)]: JSON.stringify({
          apiKey: "saved-api-key",
          secretKey: "saved-secret-key",
        }),
      },
    }),
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === OCR_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failing.waitFor("id:nav-integrations");
  await failing.press("id:nav-integrations");
  await failing.press("id:integrations-nav-ocr");
  await failing.waitFor("id:settings-ocr-card");
  await failing.press("id:settings-ocr-toggle-baidu");
  await failing.waitFor("id:settings-ocr-list-error");
  expect(JSON.parse(failing.storage()[OCR_STORAGE_KEY]!).channels.baidu.enabled).toBe(false);

  await failing.drag("id:settings-ocr-row-baidu", { x: 0, y: 80 });
  await failing.wait(600);
  await failing.waitFor("id:settings-ocr-list-error");
  expect(JSON.parse(failing.storage()[OCR_STORAGE_KEY]!).order).toEqual(["baidu", "ai"]);
});

test("ocr settings: unreadable Baidu keys and a failed write leave the binding", async () => {
  const ref = "broken-baidu-ref";
  const broken = makeSeedStorage({
    extra: {
      [OCR_STORAGE_KEY]: ocrRecord({
        order: ["baidu", "ai"],
        enabled: { ai: false, baidu: true },
        baidu: { operation: "general", credentialRef: ref },
      }),
      [ocrCredentialStorageKey(ref)]: JSON.stringify({ apiKey: 1 }),
    },
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: broken });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-summary-baidu");
  expect(app.accessibility("id:settings-ocr-summary-baidu")?.name).toBe(
    "The saved credential could not be read. Enter it again.",
  );

  await app.press("id:settings-ocr-channel-baidu");
  await app.waitFor("id:settings-ocr-key-missing");
  expect(app.count("id:settings-ocr-key-missing")).toBe(1);
  expect(app.enabled("id:settings-ocr-save")).toBe(false);
  await app.type("id:settings-ocr-baidu-api-key", "replacement-api-key");
  expect(app.enabled("id:settings-ocr-save")).toBe(false);
  await app.type("id:settings-ocr-baidu-secret-key", "replacement-secret-key");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));

  const failing = await open(APP_ENTRY, {
    ...viewport,
    storage: broken,
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === OCR_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failing.waitFor("id:nav-integrations");
  await failing.press("id:nav-integrations");
  await failing.press("id:integrations-nav-ocr");
  await failing.press("id:settings-ocr-channel-baidu");
  await failing.waitFor("id:settings-ocr-key-missing");
  await failing.type("id:settings-ocr-baidu-api-key", "replacement-api-key");
  await failing.type("id:settings-ocr-baidu-secret-key", "replacement-secret-key");
  await failing.press("id:settings-ocr-save");
  await failing.waitFor("id:settings-ocr-error");
  expect(JSON.parse(failing.storage()[OCR_STORAGE_KEY]!).channels.baidu.credentialRef).toBe(ref);
  expect(failing.value("id:settings-ocr-baidu-api-key")).toBe("replacement-api-key");
  expect(failing.value("id:settings-ocr-baidu-secret-key")).toBe("replacement-secret-key");
  expect(failing.requests()).toHaveLength(0);
});

test("ocr settings: renders cleanly at minimum viewport in dark mode with reduced motion", async () => {
  const ref = "compact-baidu-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    width: 720,
    height: 520,
    colorScheme: "dark",
    reducedMotion: true,
    storage: makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({
          id: "m-vision",
          providerId: "ch-openai",
          modelKey: "gpt-4.1",
          enabled: true,
          capabilities: { text: true, image: true, pdf: false, video: false },
        }),
      ],
      extra: {
        "settings.language": "zh-CN",
        [OCR_STORAGE_KEY]: ocrRecord({
          order: ["ai", "baidu"],
          enabled: { ai: true, baidu: true },
          modelId: "m-vision",
          baidu: { operation: "accurate", credentialRef: ref },
        }),
        [ocrCredentialStorageKey(ref)]: JSON.stringify({
          apiKey: "saved-api-key",
          secretKey: "saved-secret-key",
        }),
      },
    }),
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-card");
  expect(app.texts()).toContain("首选");
  expect(app.texts()).toContain("备用");

  await app.press("id:settings-ocr-channel-ai");
  await app.waitFor("id:settings-ocr-detail-card");
  expect(app.shows("id:settings-ocr-breadcrumb")).toBe(true);
  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-card");
});

test("tts settings: adds Google Cloud from the empty state and discards an unsaved key", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-nav-tts");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-empty");

  expect(app.texts()).toContain("Text-to-Speech");
  expect(app.texts()).toContain("No speech channels yet");
  expect(app.texts()).toContain("Available channels");
  expect(app.shows("id:settings-tts-empty-channel-google-cloud")).toBe(true);
  expect(app.shows("id:settings-tts-empty-channel-azure")).toBe(true);
  expect(app.storage()[TTS_STORAGE_KEY]).toBeUndefined();

  await app.press("id:settings-tts-empty-channel-google-cloud");
  await app.waitFor("id:settings-tts-detail-card");
  expect(app.shows("id:settings-tts-breadcrumb-root")).toBe(true);
  expect(app.texts()).toContain("Google Cloud TTS");
  expect(app.shows("id:settings-tts-card")).toBe(false);

  await app.type("id:settings-tts-api-key", "draft-key");
  await app.press("id:settings-tts-breadcrumb-root");
  await app.waitFor("id:settings-tts-card");
  expect(app.shows("id:settings-tts-detail-card")).toBe(false);
  expect(app.count("text:Google Cloud TTS")).toBe(1);
  expect(app.texts()).toContain("Not configured");
  expect(app.enabled("id:settings-tts-toggle-google-cloud")).toBe(false);
  expect(app.shows("id:settings-tts-open-google-cloud")).toBe(true);
  expect(JSON.parse(app.storage()[TTS_STORAGE_KEY]!).order).toEqual(["google-cloud"]);
  await app.hover("id:settings-tts-toggle-google-cloud");
  await app.waitUntil(() => app.texts().includes("Configure this channel before enabling it."));

  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-detail-card");
  expect(app.value("id:settings-tts-api-key")).toBe("");
  await app.type("id:settings-tts-api-key", "another-draft");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-card");
  expect(app.value("id:settings-tts-api-key")).toBeNull();
  expect(JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"]).toEqual({
    enabled: false,
    configured: false,
    config: { preferences: DEFAULT_GOOGLE_VOICE_PREFERENCES },
    credentialRef: null,
  });
  expect(app.requests().some((request) => String(request.url).includes("texttospeech"))).toBe(
    false,
  );
});

test("tts settings: keeps a saved channel off until enabled and preserves the switch on replacement", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-empty");
  await app.press("id:settings-tts-empty-channel-google-cloud");
  await app.waitFor("id:settings-tts-detail-card");
  expect(app.enabled("id:settings-tts-save")).toBe(false);
  expect(app.texts()).not.toContain("The key is stored on this device and is not encrypted.");

  await app.type("id:settings-tts-api-key", "synthetic-tts-key");
  await app.waitUntil(() => app.enabled("id:settings-tts-save"));
  await app.press("id:settings-tts-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels?.["google-cloud"]?.configured === true,
  );
  const saved = JSON.parse(app.storage()[TTS_STORAGE_KEY]!) as {
    version: number;
    channels: Record<string, { enabled: boolean; credentialRef: string }>;
  };
  expect(saved.version).toBe(1);
  expect(saved.channels["google-cloud"]!.enabled).toBe(false);
  expect(JSON.stringify(saved).includes("synthetic-tts-key")).toBe(false);
  expect(
    JSON.parse(
      app.storage()[ttsCredentialStorageKey(saved.channels["google-cloud"]!.credentialRef)]!,
    ),
  ).toEqual({ apiKey: "synthetic-tts-key" });
  expect(app.value("id:settings-tts-api-key")).toBe("");
  expect(app.enabled("id:settings-tts-save")).toBe(false);
  expect(app.requests().some((request) => request.url.includes("texttospeech"))).toBe(false);

  await app.press("id:settings-tts-breadcrumb-root");
  await app.waitFor("id:settings-tts-card");
  expect(app.texts()).toContain("Standard");
  await app.press("id:settings-tts-toggle-google-cloud");
  await app.waitUntil(
    () => JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled === true,
  );
  expect(app.shows("id:settings-tts-role-google-cloud")).toBe(true);
  expect(app.requests().some((request) => request.url.includes("texttospeech"))).toBe(false);

  await app.press("id:settings-tts-channel-google-cloud");
  await app.waitFor("id:settings-tts-api-key");
  expect(app.value("id:settings-tts-api-key")).toBe("");
  await app.type("id:settings-tts-api-key", "replacement-tts-key");
  await app.press("id:settings-tts-save");
  await app.waitUntil(() => {
    const next = JSON.parse(app.storage()[TTS_STORAGE_KEY]!) as {
      channels: Record<string, { credentialRef: string; enabled: boolean }>;
    };
    return (
      next.channels["google-cloud"]!.credentialRef !== saved.channels["google-cloud"]!.credentialRef
    );
  });
  const replaced = JSON.parse(app.storage()[TTS_STORAGE_KEY]!) as {
    channels: Record<string, { enabled: boolean; credentialRef: string }>;
  };
  expect(replaced.channels["google-cloud"]!.enabled).toBe(true);
  expect(
    JSON.parse(
      app.storage()[ttsCredentialStorageKey(replaced.channels["google-cloud"]!.credentialRef)]!,
    ),
  ).toEqual({ apiKey: "replacement-tts-key" });
  expect(
    app.storage()[ttsCredentialStorageKey(saved.channels["google-cloud"]!.credentialRef)],
  ).toBeUndefined();
  expect(app.value("id:settings-tts-api-key")).toBe("");
  expect(app.texts()).not.toContain("synthetic-tts-key");
  expect(app.texts()).not.toContain("replacement-tts-key");

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-tts");
  await reopened.waitFor("id:settings-tts-card");
  expect(JSON.parse(reopened.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled).toBe(
    true,
  );
  await reopened.press("id:settings-tts-open-google-cloud");
  await reopened.waitFor("id:settings-tts-api-key");
  expect(reopened.value("id:settings-tts-api-key")).toBe("");
  await reopened.waitFor("id:nav-settings");
  await reopened.press("id:nav-settings");
  await reopened.press("id:settings-nav-general");
  await reopened.press("id:language-zh-CN");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-tts");
  await reopened.waitFor("id:settings-tts-card");
  expect(reopened.texts()).toContain("语音合成");
  expect(reopened.texts()).toContain("标准");
  expect(reopened.texts()).toContain("首选");
  await reopened.press("id:settings-tts-channel-google-cloud");
  await reopened.waitFor("id:settings-tts-detail-card");
  expect(reopened.value("id:settings-tts-api-key")).toBe("");
  expect(reopened.shows("text:••••••••••••••••••••")).toBe(true);
  await reopened.press("id:settings-tts-api-key-toggle");
  await reopened.waitUntil(
    () => reopened.value("id:settings-tts-api-key") === "replacement-tts-key",
  );
});

test("tts settings: adds channels directly from the empty state", async () => {
  const azureApp = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await azureApp.waitFor("id:nav-integrations");
  await azureApp.press("id:nav-integrations");
  await azureApp.press("id:integrations-nav-tts");
  await azureApp.waitFor("id:settings-tts-empty");
  expect(azureApp.shows("id:settings-tts-add")).toBe(true);
  await azureApp.press("id:settings-tts-empty-channel-azure");
  await azureApp.waitFor("id:settings-tts-detail-card");
  expect(azureApp.shows("id:settings-tts-region")).toBe(true);
  expect(JSON.parse(azureApp.storage()[TTS_STORAGE_KEY]!).order).toEqual(["azure"]);

  const googleApp = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await googleApp.waitFor("id:nav-integrations");
  await googleApp.press("id:nav-integrations");
  await googleApp.press("id:integrations-nav-tts");
  await googleApp.waitFor("id:settings-tts-empty");
  await googleApp.press("id:settings-tts-empty-channel-google-cloud");
  await googleApp.waitFor("id:settings-tts-detail-card");
  expect(googleApp.shows("id:settings-tts-api-key")).toBe(true);
  expect(JSON.parse(googleApp.storage()[TTS_STORAGE_KEY]!).order).toEqual(["google-cloud"]);

  // The header picker offers only the channel that is still available.
  await googleApp.press("id:settings-tts-breadcrumb-root");
  await googleApp.waitFor("id:settings-tts-card");
  await googleApp.press("id:settings-tts-add");
  await googleApp.waitFor("id:settings-tts-add-dialog");
  expect(googleApp.shows("id:settings-tts-option-google-cloud")).toBe(false);
  expect(googleApp.shows("id:settings-tts-option-azure")).toBe(true);
  await googleApp.press("id:settings-tts-add-cancel");
  await googleApp.waitUntil(() => !googleApp.shows("id:settings-tts-add-dialog"));
});

test("tts settings: removes channels and clears their saved keys", async () => {
  const storage = {
    "settings.language": "en",
    [TTS_STORAGE_KEY]: ttsRecord({
      order: ["google-cloud", "azure"],
      googleCloud: { enabled: true, credentialRef: "google-ref" },
      azure: { enabled: true, credentialRef: "azure-ref", region: "eastus" },
    }),
    [ttsCredentialStorageKey("google-ref")]: JSON.stringify({ apiKey: "google-key" }),
    [ttsCredentialStorageKey("azure-ref")]: JSON.stringify({ apiKey: "azure-key" }),
  };
  const app = await open(APP_ENTRY, { ...viewport, storage });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-card");

  // A configured channel confirms before removing.
  await app.press("id:settings-tts-remove-google-cloud");
  await app.waitFor("id:settings-tts-remove-dialog");
  await app.press("role:button[Cancel]");
  await app.waitUntil(() => !app.shows("id:settings-tts-remove-dialog"));
  expect(app.shows("id:settings-tts-row-google-cloud")).toBe(true);

  await app.press("id:settings-tts-remove-google-cloud");
  await app.waitFor("id:settings-tts-remove-dialog");
  await app.press("role:button[Remove]");
  await app.waitUntil(() => !app.shows("id:settings-tts-row-google-cloud"));
  expect(app.storage()[ttsCredentialStorageKey("google-ref")]).toBeUndefined();
  expect(JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"]).toBeUndefined();
  expect(app.shows("id:settings-tts-add")).toBe(true);

  await app.press("id:settings-tts-remove-azure");
  await app.waitFor("id:settings-tts-remove-dialog");
  await app.press("role:button[Remove]");
  await app.waitUntil(() => !app.shows("id:settings-tts-card"));
  expect(app.shows("id:settings-tts-empty")).toBe(true);
  expect(app.storage()[ttsCredentialStorageKey("azure-ref")]).toBeUndefined();
  expect(JSON.parse(app.storage()[TTS_STORAGE_KEY]!).order).toEqual([]);
});

test("tts settings: an unconfigured channel removes without confirmation", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({ order: ["google-cloud", "azure"] }),
    },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-card");
  await app.press("id:settings-tts-remove-azure");
  await app.waitUntil(() => !app.shows("id:settings-tts-row-azure"));
  expect(app.shows("id:settings-tts-remove-dialog")).toBe(false);
  expect(JSON.parse(app.storage()[TTS_STORAGE_KEY]!).order).toEqual(["google-cloud"]);
  expect(app.shows("id:settings-tts-grip-google-cloud")).toBe(false);
});

test("tts settings: localizes the empty state and the first-channel actions", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "zh-CN" } });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-empty");

  expect(app.texts()).toContain("暂未添加任何语音合成渠道");
  expect(app.texts()).toContain("可添加的渠道");
  expect(app.shows("role:button[添加 Google Cloud TTS]")).toBe(true);
  expect(app.shows("role:button[添加 Azure Speech]")).toBe(true);

  await app.press("id:settings-tts-empty-channel-google-cloud");
  await app.waitFor("id:settings-tts-detail-card");
  expect(app.texts()).toContain("语音合成");
});

test("tts settings: a missing key can be turned off", async () => {
  const ref = "broken-tts-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        googleCloud: { enabled: true, credentialRef: ref },
      }),
      [ttsCredentialStorageKey(ref)]: "not-json",
    },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-summary-google-cloud");
  expect(app.texts()).toContain("The saved credential could not be read. Enter it again.");
  expect(app.enabled("id:settings-tts-toggle-google-cloud")).toBe(true);
  await app.press("id:settings-tts-toggle-google-cloud");
  await app.waitUntil(
    () => JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled === false,
  );

  await app.press("id:settings-tts-toggle-google-cloud");
  await app.waitFor("id:settings-tts-list-error");
  expect(JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled).toBe(false);
  expect(app.texts()).toContain("The saved credential could not be read. Enter it again.");
});

test("tts storage: a failed save keeps the draft", async () => {
  const ref = "broken-tts-ref";
  const failing = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        googleCloud: { enabled: false, credentialRef: ref },
      }),
      [ttsCredentialStorageKey(ref)]: JSON.stringify({ apiKey: "kept-tts-key" }),
    },
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === TTS_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failing.waitFor("id:nav-integrations");
  await failing.press("id:nav-integrations");
  await failing.press("id:integrations-nav-tts");
  await failing.press("id:settings-tts-toggle-google-cloud");
  await failing.waitFor("id:settings-tts-list-error");
  expect(JSON.parse(failing.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled).toBe(
    false,
  );
  expect(failing.texts()).toContain("Could not save the settings. Check storage and try again.");

  await failing.press("id:settings-tts-open-google-cloud");
  await failing.waitFor("id:settings-tts-detail-card");
  await failing.type("id:settings-tts-api-key", "replacement-tts-key");
  await failing.press("id:settings-tts-save");
  await failing.waitFor("id:settings-tts-error");
  expect(failing.value("id:settings-tts-api-key")).toBe("replacement-tts-key");
  expect(
    JSON.parse(failing.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].credentialRef,
  ).toBe(ref);
  expect(JSON.parse(failing.storage()[ttsCredentialStorageKey(ref)]!).apiKey).toBe("kept-tts-key");
  expect(failing.requests().some((request) => request.url.includes("texttospeech"))).toBe(false);
});

const TTS_PREVIEW_MP3 = Uint8Array.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x01, 0x02, 0x7f]);

function ttsPreviewNetwork(status = 200, body?: unknown) {
  return {
    ["POST " + GOOGLE_CLOUD_TTS_URL]: {
      status,
      body: body ?? { audioContent: Buffer.from(TTS_PREVIEW_MP3).toString("base64") },
    },
  };
}

function savedTtsStorage(enabled: boolean, apiKey = "saved-preview-key", ref = "preview-ref") {
  return {
    "settings.language": "en",
    [TTS_STORAGE_KEY]: ttsRecord({
      googleCloud: { enabled, credentialRef: ref },
    }),
    [ttsCredentialStorageKey(ref)]: JSON.stringify({ apiKey }),
  };
}

test("tts preview: plays the saved sample and ignores drafts, saves, and toggles", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(false),
    network: ttsPreviewNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-preview");
  expect(app.requests()).toHaveLength(0);
  expect(app.texts()).not.toContain("Sends a short English sample to Google.");

  await app.type("id:settings-tts-api-key", "draft-preview-key");
  expect(app.enabled("id:settings-tts-preview")).toBe(false);
  await app.hover("id:settings-tts-preview");
  await app.waitUntil(() =>
    app.texts().includes("Save or clear the API key before playing the sample."),
  );
  expect(app.requests()).toHaveLength(0);
  await app.clear("id:settings-tts-api-key");
  await app.waitUntil(() => app.enabled("id:settings-tts-preview"));

  await app.press("id:settings-tts-preview");
  await app.waitFor("text:Stop");
  expect(app.requests()).toHaveLength(1);
  const request = app.requests()[0]!;
  expect(request.method).toBe("POST");
  expect(request.url).toBe(GOOGLE_CLOUD_TTS_URL);
  expect(request.headers["x-goog-api-key"] ?? request.headers["X-Goog-Api-Key"]).toBe(
    "saved-preview-key",
  );
  expect(JSON.parse(request.body ?? "").input.text).toBe(TTS_SAMPLE_TEXT);
  expect(JSON.parse(request.body ?? "").voice).toEqual({
    languageCode: "en-US",
    name: "en-US-Standard-C",
  });
  expect(
    app.audio().some((call) => call.command === "open" && call.src.includes("tts-playback")),
  ).toBe(true);
  expect(app.enabled("id:settings-tts-api-key")).toBe(false);
  expect(app.enabled("id:settings-tts-save")).toBe(false);
  await app.endAudio();
  await app.waitFor("text:Play sample");
  expect(app.enabled("id:settings-tts-api-key")).toBe(true);
  expect(app.audio().some((call) => call.command === "close")).toBe(true);

  await app.type("id:settings-tts-api-key", "replacement-preview-key");
  await app.press("id:settings-tts-save");
  await app.waitUntil(() => {
    const saved = JSON.parse(app.storage()[TTS_STORAGE_KEY]!) as {
      channels: Record<string, { credentialRef: string; enabled: boolean }>;
    };
    return saved.channels["google-cloud"]!.credentialRef !== "preview-ref";
  });
  expect(app.requests()).toHaveLength(1);
  expect(JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled).toBe(false);
  await app.press("id:settings-tts-breadcrumb-root");
  await app.waitFor("id:settings-tts-card");
  await app.press("id:settings-tts-toggle-google-cloud");
  await app.waitUntil(
    () => JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled === true,
  );
  expect(app.requests()).toHaveLength(1);
});

test("tts preview: the sample and Save share one action row", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(true),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-preview");

  const sample = app.layout("id:settings-tts-preview");
  const save = app.layout("id:settings-tts-save");
  expect(sample).not.toBeNull();
  expect(save).not.toBeNull();
  // One row: the secondary sample action sits on Save's line, to its left.
  expect(Math.abs(sample!.y - save!.y)).toBeLessThan(1);
  expect(sample!.x + sample!.width).toBeLessThanOrEqual(save!.x);
});

test("tts preview: reports an auth failure without opening a player", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(true),
    network: ttsPreviewNetwork(401, {
      error: {
        message: "provider secret text",
        details: [{ reason: "API_KEY_INVALID" }],
      },
    }),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitUntil(() => app.enabled("id:settings-tts-preview"));
  await app.press("id:settings-tts-preview");
  await app.waitFor("id:settings-tts-preview-error");
  expect(app.texts()).toContain(
    "Check the API key, Cloud Text-to-Speech access, and project billing.",
  );
  expect(app.texts()).not.toContain("provider secret text");
  expect(app.audio()).toEqual([]);
  expect(app.texts()).toContain("Play sample");
});

test("tts preview: leaving or cancelling drops a late response and closes playback", async () => {
  const loading = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(false),
    network: {
      ["POST " + GOOGLE_CLOUD_TTS_URL]: {
        status: 200,
        delay: 400,
        body: { audioContent: Buffer.from(TTS_PREVIEW_MP3).toString("base64") },
      },
    },
  });
  await loading.waitFor("id:nav-integrations");
  await loading.press("id:nav-integrations");
  await loading.press("id:integrations-nav-tts");
  await loading.press("id:settings-tts-open-google-cloud");
  await loading.waitUntil(() => loading.enabled("id:settings-tts-preview"));
  await loading.press("id:settings-tts-preview");
  await loading.waitFor("text:Cancel");
  await loading.press("id:settings-tts-breadcrumb-root");
  await loading.waitFor("id:settings-tts-card");
  await loading.wait(500);
  expect(loading.audio().some((call) => call.command === "open")).toBe(false);
  expect(loading.texts()).not.toContain("Could not play the sample. Try again.");

  const playing = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(false),
    network: ttsPreviewNetwork(),
  });
  await playing.waitFor("id:nav-integrations");
  await playing.press("id:nav-integrations");
  await playing.press("id:integrations-nav-tts");
  await playing.press("id:settings-tts-open-google-cloud");
  await playing.waitUntil(() => playing.enabled("id:settings-tts-preview"));
  await playing.press("id:settings-tts-preview");
  await playing.waitFor("text:Stop");
  await playing.press("id:settings-tts-preview");
  await playing.waitFor("text:Play sample");
  expect(playing.requests()).toHaveLength(1);
  expect(playing.audio().some((call) => call.command === "close")).toBe(true);

  await playing.press("id:settings-tts-preview");
  await playing.waitFor("text:Stop");
  await playing.press("id:settings-tts-breadcrumb-root");
  await playing.waitFor("id:settings-tts-card");
  expect(playing.audio().filter((call) => call.command === "open").length).toBe(
    playing.audio().filter((call) => call.command === "close").length,
  );
});

test("tts settings: configures Azure and enables it beside Google without a network call", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        googleCloud: { enabled: true, credentialRef: "google-ref" },
      }),
      [ttsCredentialStorageKey("google-ref")]: JSON.stringify({ apiKey: "google-key" }),
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-nav-tts");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-row-azure");
  const googleAt = app.texts().indexOf("Google Cloud TTS");
  const azureAt = app.texts().indexOf("Azure Speech");
  expect(googleAt).toBeGreaterThanOrEqual(0);
  expect(azureAt).toBeGreaterThan(googleAt);
  expect(app.shows("id:settings-tts-open-azure")).toBe(true);

  await app.press("id:settings-tts-open-azure");
  await app.waitFor("id:settings-tts-region");
  expect(app.texts()).toContain("Azure Speech");
  expect(app.shows("id:settings-tts-breadcrumb-root")).toBe(true);
  await app.type("id:settings-tts-region", "eastus");
  await app.type("id:settings-tts-api-key", "azure-key");
  await app.press("id:settings-tts-save");
  await app.waitUntil(() => {
    const raw = app.storage()[TTS_STORAGE_KEY];
    return typeof raw === "string" && raw.includes("eastus");
  });
  expect(app.value("id:settings-tts-api-key")).toBe("");

  await app.press("id:settings-tts-breadcrumb-root");
  await app.waitFor("id:settings-tts-card");
  await app.press("id:settings-tts-toggle-azure");
  await app.waitUntil(() => {
    const raw = app.storage()[TTS_STORAGE_KEY];
    if (typeof raw !== "string") return false;
    const saved = JSON.parse(raw) as {
      channels: Record<string, { enabled: boolean; config?: { region?: string } }>;
    };
    return (
      saved.channels.azure?.enabled === true &&
      saved.channels.azure?.config?.region === "eastus" &&
      saved.channels["google-cloud"]?.enabled === true
    );
  });
  expect(app.shows("id:settings-tts-role-google-cloud")).toBe(true);
  expect(app.shows("id:settings-tts-role-azure")).toBe(true);
  expect(app.texts()).toContain("Primary");
  expect(app.texts()).toContain("Backup");
  expect(app.requests().some((request) => String(request.url).includes("tts.speech"))).toBe(false);
  expect(app.requests().some((request) => String(request.url).includes("texttospeech"))).toBe(
    false,
  );
});

test("tts settings: shows the saved Azure region and the channel priority", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        googleCloud: { enabled: true, credentialRef: "google-ref" },
        azure: { enabled: false, credentialRef: "azure-ref", region: "eastus" },
      }),
      [ttsCredentialStorageKey("google-ref")]: JSON.stringify({ apiKey: "google-key" }),
      [ttsCredentialStorageKey("azure-ref")]: JSON.stringify({ apiKey: "azure-key" }),
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-toggle-azure");
  expect(app.shows("id:settings-tts-role-google-cloud")).toBe(true);
  expect(app.shows("id:settings-tts-role-azure")).toBe(false);
  expect(app.enabled("id:settings-tts-toggle-azure")).toBe(true);
  expect(app.texts()).not.toContain("Turn off Google Cloud TTS");
  expect(app.texts()).not.toContain("azure-key");
  expect(app.texts()).not.toContain("google-key");

  await app.press("id:settings-tts-open-azure");
  await app.waitFor("id:settings-tts-region");
  expect(app.value("id:settings-tts-region")).toBe("eastus");
  expect(app.value("id:settings-tts-api-key")).toBe("");
  expect(app.texts()).not.toContain("azure-key");
  await app.type("id:settings-tts-region", "2");
  expect(app.enabled("id:settings-tts-save")).toBe(false);
  await app.type("id:settings-tts-api-key", "next-azure-key");
  await app.waitUntil(() => app.enabled("id:settings-tts-save"));
  await app.press("id:settings-tts-save");
  await app.waitUntil(() => {
    const raw = app.storage()[TTS_STORAGE_KEY];
    return typeof raw === "string" && raw.includes("eastus2");
  });
  expect(app.value("id:settings-tts-api-key")).toBe("");
  expect(app.value("id:settings-tts-region")).toBe("eastus2");
  expect(app.texts()).not.toContain("next-azure-key");
});

test("tts settings: reorders channels and keeps the saved key of a disabled one", async () => {
  const storage = {
    "settings.language": "en",
    [TTS_STORAGE_KEY]: ttsRecord({
      order: ["google-cloud", "azure"],
      googleCloud: { enabled: true, credentialRef: "google-ref" },
      azure: { enabled: true, credentialRef: "azure-ref", region: "eastus" },
    }),
    [ttsCredentialStorageKey("google-ref")]: JSON.stringify({ apiKey: "google-key" }),
    [ttsCredentialStorageKey("azure-ref")]: JSON.stringify({ apiKey: "azure-key" }),
  };
  const app = await open(APP_ENTRY, { ...viewport, storage });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-card");

  expect(app.shows("id:settings-tts-priority-info")).toBe(true);
  expect(app.shows("id:settings-tts-grip-google-cloud")).toBe(true);
  expect(app.shows("id:settings-tts-grip-azure")).toBe(true);
  expect(app.shows("id:settings-tts-role-google-cloud")).toBe(true);
  expect(app.shows("id:settings-tts-role-azure")).toBe(true);

  // The reorder grip stays hidden until its row is hovered.
  await app.hover("id:integrations-nav-tts");
  expect(app.viewStyle("id:settings-tts-grip-azure")?.opacity).toBe(0);
  await app.hover("id:settings-tts-row-azure");
  expect(app.viewStyle("id:settings-tts-grip-azure")?.opacity).toBe(1);
  await app.hover("id:settings-tts-row-azure");
  expect(app.viewStyle("id:settings-tts-grip-azure")?.opacity).toBe(1);

  // Dragging the second row above the first persists the new priority order.
  await app.drag("id:settings-tts-row-azure", { x: 0, y: -80 });
  await app.waitUntil(() => JSON.parse(app.storage()[TTS_STORAGE_KEY]!).order[0] === "azure");

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-tts");
  await reopened.waitFor("id:settings-tts-card");
  expect(JSON.parse(reopened.storage()[TTS_STORAGE_KEY]!).order).toEqual(["azure", "google-cloud"]);

  // Disabling Google keeps its saved key and summary, and leaves Azure primary.
  await reopened.press("id:settings-tts-toggle-google-cloud");
  await reopened.waitUntil(
    () =>
      JSON.parse(reopened.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].enabled === false,
  );
  expect(reopened.shows("id:settings-tts-role-google-cloud")).toBe(false);
  expect(reopened.shows("id:settings-tts-role-azure")).toBe(true);
  expect(reopened.texts()).toContain("Standard");
  expect(reopened.storage()[ttsCredentialStorageKey("google-ref")]).toBe(
    JSON.stringify({ apiKey: "google-key" }),
  );
});

test("tts settings: the grip reorders channels with the arrow keys and keeps the focus", async () => {
  // A Linux host delivers raw keys to the focused view, as a desktop does.
  const app = await open(APP_ENTRY, {
    ...viewport,
    platform: "linux",
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({ order: ["google-cloud", "azure"] }),
    },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.waitFor("id:settings-tts-card");

  await app.press("id:settings-tts-grip-google-cloud");
  await app.keyboard.press("arrowdown");
  await app.waitUntil(() => JSON.parse(app.storage()[TTS_STORAGE_KEY]!).order[0] === "azure");

  // The grip keeps the focus across the reorder, so the next key moves it back.
  await app.keyboard.press("arrowup");
  await app.waitUntil(
    () => JSON.parse(app.storage()[TTS_STORAGE_KEY]!).order[0] === "google-cloud",
  );
});

test("tts preview: plays an Azure sample without changing the active channel", async () => {
  const azureUrl = "https://eastus.tts.speech.microsoft.com/cognitiveservices/v1";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        googleCloud: { enabled: true, credentialRef: "google-ref" },
        azure: { enabled: false, credentialRef: "azure-ref", region: "eastus" },
      }),
      [ttsCredentialStorageKey("google-ref")]: JSON.stringify({ apiKey: "google-key" }),
      [ttsCredentialStorageKey("azure-ref")]: JSON.stringify({ apiKey: "azure-key" }),
    },
    network: {
      ["POST " + azureUrl]: { status: 200, body: "ID3azure-sample" },
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-azure");
  await app.waitUntil(() => app.enabled("id:settings-tts-preview"));
  expect(app.requests()).toHaveLength(0);
  await app.press("id:settings-tts-preview");
  await app.waitFor("text:Stop");
  expect(app.requests()).toHaveLength(1);
  const request = app.requests()[0]!;
  expect(request.method).toBe("POST");
  expect(request.url).toBe(azureUrl);
  expect(
    request.headers["ocp-apim-subscription-key"] ?? request.headers["Ocp-Apim-Subscription-Key"],
  ).toBe("azure-key");
  expect(request.body).toContain(TTS_SAMPLE_TEXT);
  expect(request.body).toContain("en-US-JennyNeural");
  expect(app.requests().some((item) => String(item.url).includes("texttospeech"))).toBe(false);
  expect(
    app.audio().some((call) => call.command === "open" && call.src.includes("tts-playback")),
  ).toBe(true);
  const saved = JSON.parse(app.storage()[TTS_STORAGE_KEY]!) as {
    channels: Record<string, { enabled: boolean }>;
  };
  expect(saved.channels["google-cloud"]!.enabled).toBe(true);
  expect(saved.channels.azure!.enabled).toBe(false);
});

test("tts preview: Azure auth and rate limits open no player", async () => {
  const azureUrl = "https://eastus.tts.speech.microsoft.com/cognitiveservices/v1";
  const storage = {
    "settings.language": "en",
    [TTS_STORAGE_KEY]: ttsRecord({
      googleCloud: { enabled: true, credentialRef: "google-ref" },
      azure: { enabled: false, credentialRef: "azure-ref", region: "eastus" },
    }),
    [ttsCredentialStorageKey("google-ref")]: JSON.stringify({ apiKey: "google-key" }),
    [ttsCredentialStorageKey("azure-ref")]: JSON.stringify({ apiKey: "azure-key" }),
  };
  const auth = await open(APP_ENTRY, {
    ...viewport,
    storage,
    network: {
      ["POST " + azureUrl]: { status: 401, body: "provider secret text" },
    },
  });
  await auth.waitFor("id:nav-integrations");
  await auth.press("id:nav-integrations");
  await auth.press("id:integrations-nav-tts");
  await auth.press("id:settings-tts-open-azure");
  await auth.waitUntil(() => auth.enabled("id:settings-tts-preview"));
  await auth.clear("id:settings-tts-region");
  await auth.type("id:settings-tts-region", "invalid-region");
  expect(auth.enabled("id:settings-tts-preview")).toBe(false);
  await auth.hover("id:settings-tts-preview");
  await auth.waitUntil(() =>
    auth.texts().includes("Save or clear the region before playing the sample."),
  );
  await auth.clear("id:settings-tts-region");
  await auth.type("id:settings-tts-region", "eastus");
  await auth.waitUntil(() => auth.enabled("id:settings-tts-preview"));
  await auth.press("id:settings-tts-preview");
  await auth.waitFor("id:settings-tts-preview-error");
  expect(auth.texts()).toContain("Check the Speech resource key and region.");
  expect(auth.texts()).not.toContain("provider secret text");
  expect(auth.audio()).toEqual([]);
  expect(auth.requests().some((item) => String(item.url).includes("texttospeech"))).toBe(false);

  const limited = await open(APP_ENTRY, {
    ...viewport,
    storage,
    network: {
      ["POST " + azureUrl]: { status: 429, body: "quota exceeded secret" },
    },
  });
  await limited.waitFor("id:nav-integrations");
  await limited.press("id:nav-integrations");
  await limited.press("id:integrations-nav-tts");
  await limited.press("id:settings-tts-open-azure");
  await limited.waitUntil(() => limited.enabled("id:settings-tts-preview"));
  await limited.press("id:settings-tts-preview");
  await limited.waitFor("id:settings-tts-preview-error");
  expect(limited.texts()).toContain("Azure is limiting requests. Try again later.");
  expect(limited.texts().join(" ")).not.toMatch(/allowance|quota/i);
  expect(limited.texts()).not.toContain("quota exceeded secret");
  expect(limited.audio()).toEqual([]);

  const loading = await open(APP_ENTRY, {
    ...viewport,
    storage,
    network: {
      ["POST " + azureUrl]: { status: 200, delay: 400, body: "ID3late" },
    },
  });
  await loading.waitFor("id:nav-integrations");
  await loading.press("id:nav-integrations");
  await loading.press("id:integrations-nav-tts");
  await loading.press("id:settings-tts-open-azure");
  await loading.waitUntil(() => loading.enabled("id:settings-tts-preview"));
  await loading.press("id:settings-tts-preview");
  await loading.waitFor("text:Cancel");
  await loading.press("id:settings-tts-breadcrumb-root");
  await loading.waitFor("id:settings-tts-card");
  await loading.wait(500);
  expect(loading.audio().some((call) => call.command === "open")).toBe(false);
  expect(loading.texts()).not.toContain("Could not play the sample. Try again.");
  expect(loading.texts()).not.toContain("Check the Speech resource key and region.");
});

function googleDraftPreferences(overrides: Partial<GoogleVoicePreferences> = {}) {
  return { ...DEFAULT_GOOGLE_VOICE_PREFERENCES, ...overrides };
}

async function stepGoogleRate(app: Awaited<ReturnType<typeof open>>, steps: number) {
  for (let step = 0; step < steps; step += 1) {
    await app.press("id:settings-tts-google-rate-up");
  }
}

test("tts google: previews the draft, saves it without a new key, and reopens it", async () => {
  const ref = "google-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({ googleCloud: { enabled: true, credentialRef: ref } }),
      [ttsCredentialStorageKey(ref)]: JSON.stringify({ apiKey: "google-key" }),
    },
    network: ttsPreviewNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-family");

  await app.press("id:settings-tts-google-family");
  await app.waitFor("role:option[Neural2]");
  await app.press("role:option[Neural2]");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Voice: en-US-Neural2-")));

  await stepGoogleRate(app, 5);
  await app.waitUntil(() => app.texts().includes("Speaking rate · 1.25×"));

  const before = JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].config
    .preferences;
  await app.press("id:settings-tts-preview");
  await app.waitFor("text:Stop");
  expect(app.requests()).toHaveLength(1);
  const request = app.requests()[0]!;
  const body = JSON.parse(request.body ?? "");
  expect(body.voice.name).toMatch(/^en-US-Neural2-/);
  expect(body.audioConfig).toEqual({ audioEncoding: "MP3", speakingRate: 1.25 });
  expect(
    JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].config.preferences,
  ).toEqual(before);
  await app.endAudio();
  await app.waitFor("text:Play sample");

  await app.press("id:settings-tts-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"].config.preferences
        .voiceTier === "neural2",
  );
  const saved = JSON.parse(app.storage()[TTS_STORAGE_KEY]!).channels["google-cloud"];
  expect(saved.credentialRef).toBe(ref);
  expect(saved.enabled).toBe(true);
  expect(saved.config.preferences.speakingRate).toBe(1.25);
  expect(app.value("id:settings-tts-api-key")).toBe("");

  await app.press("id:settings-tts-breadcrumb-root");
  await app.waitFor("id:settings-tts-card");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-family");
  expect(app.shows("id:settings-tts-google-family >> text:Neural2")).toBe(true);
  await app.waitUntil(() => app.texts().includes("Speaking rate · 1.25×"));
  expect(JSON.parse(app.storage()[ttsCredentialStorageKey(ref)]!).apiKey).toBe("google-key");
});

test("tts google: leaving the channel discards an unsaved voice draft", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(true),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-family");

  await app.press("id:settings-tts-google-family");
  await app.waitFor("role:option[Neural2]");
  await app.press("role:option[Neural2]");
  await app.waitUntil(() => app.shows("id:settings-tts-google-family >> text:Neural2"));

  await app.press("id:settings-tts-breadcrumb-root");
  await app.waitFor("id:settings-tts-card");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-family");
  expect(app.shows("id:settings-tts-google-family >> text:Standard")).toBe(true);
  expect(app.texts().includes("Speaking rate · 1×")).toBe(true);
});

test("tts google: an unavailable saved voice blocks preview until the picker is corrected", async () => {
  const ref = "google-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        googleCloud: {
          enabled: true,
          credentialRef: ref,
          preferences: googleDraftPreferences({ voiceOverrides: { en: "en-US-Removed-A" } }),
        },
      }),
      [ttsCredentialStorageKey(ref)]: JSON.stringify({ apiKey: "google-key" }),
    },
    network: ttsPreviewNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-family");

  expect(app.texts()).toContain(t("settings.tts.google.overrideUnavailable"));
  expect(app.enabled("id:settings-tts-preview")).toBe(false);
  expect(app.requests()).toHaveLength(0);

  await app.press("id:settings-tts-google-overrides");
  await app.waitFor("id:settings-tts-google-override-dialog");
  await app.type("id:settings-tts-google-override-search", "en-GB-Standard-A");
  await app.press("id:settings-tts-google-override-voice");
  await app.waitFor("role:option[en-GB-Standard-A · English (UK) · Standard · Female]");
  await app.press("role:option[en-GB-Standard-A · English (UK) · Standard · Female]");
  await app.press("id:settings-tts-google-override-apply");
  await app.waitUntil(() => !app.shows("id:settings-tts-google-override-dialog"));
  await app.waitUntil(() => app.texts().some((text) => text.includes("en-GB-Standard-A")));
  await app.waitUntil(() => app.enabled("id:settings-tts-preview"));

  await app.press("id:settings-tts-preview");
  await app.waitFor("text:Stop");
  const body = JSON.parse(app.requests()[0]!.body ?? "");
  expect(body.voice).toEqual({ languageCode: "en-GB", name: "en-GB-Standard-A" });
  await app.endAudio();
});

test("tts google: shows each family's reachable languages, allowance, and overage", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(true),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-pricing");

  const standard = GOOGLE_VOICE_FAMILIES[0]!;
  for (const line of googleFamilyPricingLines(standard)) {
    expect(app.texts()).toContain(line);
  }
  expect(app.texts()).toContain(
    t("settings.tts.google.checked", { date: GOOGLE_VOICE_PRICING.checkedAt }),
  );
  expect(app.texts().some((text) => text.includes("shared with WaveNet"))).toBe(true);

  await app.press("id:settings-tts-google-family");
  await app.waitFor("role:option[Neural2]");
  await app.press("role:option[Neural2]");
  await app.waitUntil(() => app.texts().some((text) => text.includes("$16 per million")));
  expect(app.texts().some((text) => text.includes("1 million free characters"))).toBe(true);

  await app.press("id:settings-tts-google-pricing-link");
  await app.waitUntil(() => app.openedUrls().includes(GOOGLE_VOICE_PRICING.url));
});

test("tts google: Chirp 3: HD keeps rate and pitch out and uses the Cantonese sample", async () => {
  const ref = "google-ref";
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        googleCloud: {
          enabled: true,
          credentialRef: ref,
          preferences: googleDraftPreferences({
            voiceOverrides: { zh: "yue-HK-Chirp3-HD-Achernar" },
            speakingRate: 1.25,
            pitch: 2,
          }),
        },
      }),
      [ttsCredentialStorageKey(ref)]: JSON.stringify({ apiKey: "google-key" }),
    },
    network: ttsPreviewNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-family");

  await app.press("id:settings-tts-google-sample-language");
  await app.waitFor("role:option[Chinese]");
  await app.press("role:option[Chinese]");
  await app.waitUntil(() => app.texts().some((text) => text.includes("yue-HK-Chirp3-HD-Achernar")));
  expect(app.texts()).toContain(t("settings.tts.google.rateUnavailable"));
  expect(app.texts()).toContain(t("settings.tts.google.pitchUnavailable"));

  await app.press("id:settings-tts-preview");
  await app.waitFor("text:Stop");
  const body = JSON.parse(app.requests()[0]!.body ?? "");
  expect(body.input.text).toBe(googleSampleText("zh", "yue-HK"));
  expect(body.voice).toEqual({ languageCode: "yue-HK", name: "yue-HK-Chirp3-HD-Achernar" });
  expect(body.audioConfig).toEqual({ audioEncoding: "MP3" });
  await app.endAudio();
});

test("tts google: cancelling the overrides dialog keeps the page draft", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: savedTtsStorage(true),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-google-cloud");
  await app.waitFor("id:settings-tts-google-family");

  await app.press("id:settings-tts-google-overrides");
  await app.waitFor("id:settings-tts-google-override-dialog");
  await app.press("id:settings-tts-google-override-language");
  await app.waitFor("role:option[French]");
  await app.press("role:option[French]");
  await app.type("id:settings-tts-google-override-search", "fr-CA-Standard-A");
  await app.press("id:settings-tts-google-override-voice");
  await app.waitUntil(() =>
    app.shows("role:option[fr-CA-Standard-A · French (Canada) · Standard · Female]"),
  );
  await app.press("role:option[fr-CA-Standard-A · French (Canada) · Standard · Female]");
  await app.press("id:settings-tts-google-override-cancel");
  await app.waitUntil(() => !app.shows("id:settings-tts-google-override-dialog"));
  expect(app.shows("id:settings-tts-google-override-fr")).toBe(false);
  expect(app.enabled("id:settings-tts-save")).toBe(false);

  await app.press("id:settings-tts-google-overrides");
  await app.waitFor("id:settings-tts-google-override-dialog");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:settings-tts-google-override-dialog"));
  expect(app.shows("id:settings-tts-google-override-fr")).toBe(false);
});

test("settings page: a build without Wordbook keeps the other integrations", async () => {
  const app = await open(NO_WORDBOOK_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.shows("id:integrations-nav-ocr")).toBe(true);
  expect(app.shows("id:integrations-nav-tts")).toBe(true);
  expect(app.shows("id:integrations-nav-wordbook")).toBe(false);
  expect(app.texts()).not.toContain("Wordbook");
  expect(app.texts()).toContain("Capabilities");
});

test("settings page: a registered test destination replaces the Anki editor", async () => {
  const app = await open(TEST_WORDBOOK_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-test-editor");
  expect(app.texts()).toContain("Wordbook");
  expect(app.shows("id:settings-wordbook-check")).toBe(false);
  expect(app.shows("id:settings-wordbook-key")).toBe(false);
});

test("wordbook page: opens Anki settings under Integrations without calling Anki", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.waitFor("id:integrations-page");
  expect(app.shows("id:nav-wordbook")).toBe(false);
  expect(app.shows("id:integrations-group-capabilities")).toBe(true);
  const labels = app.texts();
  expect(labels.indexOf("Wordbook")).toBeGreaterThan(labels.indexOf("Capabilities"));
  expect(labels.indexOf("Wordbook")).toBeGreaterThan(labels.indexOf("Text-to-Speech"));
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-detail-card");
  expect(app.texts()).toContain("Wordbook");
  expect(app.texts()).toContain("Anki");
  expect(app.texts()).not.toContain("Eudic");
  expect(app.shows("role:switch[Enable Anki]")).toBe(true);
  expect(app.storage()["settings.wordbook.anki.v1"]).toBeUndefined();
  expect(app.requests()).toEqual([]);
});
test("pre-acceptance: malformed collection blocks adding from Settings", async () => {
  const malformed = JSON.stringify({
    version: 1,
    order: ["ai"],
    channels: { ai: { enabled: false } },
  });
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en", [OCR_STORAGE_KEY]: malformed },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-load-error");

  expect(app.count("id:settings-ocr-load-error")).toBe(1);
  expect(app.texts()).toContain(t("settings.capabilities.error.storageMalformed"));
  expect(app.shows("id:settings-ocr-add")).toBe(false);
  expect(app.shows("id:settings-ocr-empty-channel-ai")).toBe(false);
  expect(app.shows("id:settings-ocr-empty-channel-baidu")).toBe(false);
  expect(app.storage()[OCR_STORAGE_KEY]).toBe(malformed);
});
test("pre-acceptance: detection preferences show their load error", async () => {
  const malformedPreferences = JSON.stringify({
    version: 1,
    nativeLanguage: "xx",
    preferredTranslationLanguage: null,
  });
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [LANGUAGE_DETECTION_STORAGE_KEY]: detectionRecord({
        order: ["google"],
        enabled: { google: true },
      }),
      [LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]: malformedPreferences,
    },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-preferences-card");
  await app.waitFor("id:settings-detection-preferences-error");

  expect(app.count("id:settings-detection-preferences-error")).toBe(1);
  expect(app.texts()).toContain(t("settings.languageDetection.error.storageMalformed"));
  expect(app.enabled("id:settings-detection-native-language")).toBe(false);
  expect(app.enabled("id:settings-detection-preferred-language")).toBe(false);
  expect(app.shows("id:settings-detection-row-google")).toBe(true);
  expect(app.storage()[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY]).toBe(malformedPreferences);
});
test("pre-acceptance: unreadable credential blocks enabling and shows one alert", async () => {
  const cases = [
    {
      nav: "integrations-nav-ocr",
      storageKey: OCR_STORAGE_KEY,
      record: ocrRecord({
        order: ["baidu"],
        enabled: { baidu: false },
        baidu: { operation: "accurate", credentialRef: "ref-missing" },
      }),
      prefix: "settings-ocr",
      id: "baidu",
      toggle: "settings-ocr-toggle-baidu",
      open: "settings-ocr-channel-baidu",
      alert: "settings-ocr-key-missing",
      legacyAlert: "settings-ocr-baidu-keys-missing",
      message: t("settings.ocr.keysUnreadable"),
      fields: [
        ["settings-ocr-baidu-api-key", "replacement-api-key"],
        ["settings-ocr-baidu-secret-key", "replacement-secret-key"],
      ],
    },
    {
      nav: "integrations-nav-ocr",
      storageKey: OCR_STORAGE_KEY,
      record: ocrRecord({
        order: ["google-cloud"],
        enabled: { "google-cloud": false },
        googleCloud: { credentialRef: "ref-missing" },
      }),
      prefix: "settings-ocr",
      id: "google-cloud",
      toggle: "settings-ocr-toggle-google-cloud",
      open: "settings-ocr-channel-google-cloud",
      alert: "settings-ocr-key-missing",
      legacyAlert: "settings-ocr-google-key-missing",
      message: t("settings.ocr.googleKeyUnreadable"),
      fields: [["settings-ocr-google-api-key", "replacement-vision-key"]],
    },
    {
      nav: "integrations-nav-language-detection",
      storageKey: LANGUAGE_DETECTION_STORAGE_KEY,
      record: detectionRecord({
        order: ["google-cloud"],
        enabled: { "google-cloud": false },
        credentialRef: "ref-missing",
      }),
      prefix: "settings-detection",
      id: "google-cloud",
      toggle: "settings-detection-toggle-google-cloud",
      open: "settings-detection-channel-google-cloud",
      alert: "settings-detection-key-missing",
      legacyAlert: "settings-detection-google-cloud-key-missing",
      message: t("settings.languageDetection.googleCloudKeyUnreadable"),
      fields: [["settings-detection-google-cloud-api-key", "replacement-cloud-key"]],
    },
  ];

  for (const entry of cases) {
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: { "settings.language": "en", [entry.storageKey]: entry.record },
    });
    await app.waitFor("id:nav-integrations");
    await app.press("id:nav-integrations");
    await app.press(`id:${entry.nav}`);
    await app.waitFor(`id:${entry.toggle}`);

    await app.press(`id:${entry.toggle}`);
    await app
      .waitFor("id:settings-ocr-list-error")
      .catch(() => app.waitFor("id:settings-detection-list-error"));
    expect(app.texts()).toContain(t("settings.capabilities.error.credentialUnreadable"));
    const stored = JSON.parse(app.storage()[entry.storageKey]!);
    expect(stored.channels[entry.id].enabled).toBe(false);

    await app.press(`id:${entry.open}`);
    await app
      .waitFor("id:settings-ocr-detail-card")
      .catch(() => app.waitFor("id:settings-detection-detail-card"));
    await app.waitFor(`id:${entry.alert}`);
    expect(app.count(`id:${entry.alert}`)).toBe(1);
    expect(app.texts()).toContain(entry.message);
    expect(app.shows(`id:${entry.legacyAlert}`)).toBe(false);

    // A readable replacement recovers the channel; enabling then succeeds.
    expect(app.enabled(`id:${entry.prefix}-save`)).toBe(false);
    for (const [field, value] of entry.fields) {
      await app.type(`id:${field}`, value);
    }
    await app.waitUntil(() => app.enabled(`id:${entry.prefix}-save`));
    await app.press(`id:${entry.prefix}-save`);
    await app.waitUntil(() => {
      const next = JSON.parse(app.storage()[entry.storageKey]!);
      return next.channels[entry.id].credentialRef !== "ref-missing";
    });
    await app.waitUntil(() => !app.shows(`id:${entry.alert}`));
    await app.press(`id:${entry.prefix}-breadcrumb-root`);
    await app.waitFor(`id:${entry.toggle}`);
    await app.press(`id:${entry.toggle}`);
    await app.waitUntil(
      () => JSON.parse(app.storage()[entry.storageKey]!).channels[entry.id].enabled === true,
    );
  }
});
test("pre-acceptance: Save availability", async () => {
  const models = [
    makeModel({
      id: "m-vision",
      providerId: "ch-openai",
      modelKey: "gpt-4.1",
      enabled: true,
      capabilities: { text: true, image: true, pdf: false, video: false },
    }),
    makeModel({
      id: "m-text",
      providerId: "ch-openai",
      modelKey: "gpt-4.1-mini",
      enabled: true,
      capabilities: { text: true, image: false, pdf: false, video: false },
    }),
  ];
  const channels = [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })];

  const ocr = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels,
      models,
      extra: { [OCR_STORAGE_KEY]: ocrRecord({ order: ["ai"], modelId: "m-removed" }) },
    }),
  });
  await ocr.waitFor("id:nav-integrations");
  await ocr.press("id:nav-integrations");
  await ocr.press("id:integrations-nav-ocr");
  await ocr.press("id:settings-ocr-channel-ai");
  await ocr.waitFor("id:settings-ocr-detail-card");
  expect(ocr.enabled("id:settings-ocr-save")).toBe(false);
  await ocr.press("id:settings-ocr-model-toggle-0");
  await ocr.waitFor("id:settings-ocr-model-select-0");
  await ocr.press("id:settings-ocr-model-select-0");
  await ocr.waitFor("role:option[OpenAI Main · gpt-4.1]");
  await ocr.press("role:option[OpenAI Main · gpt-4.1]");
  await ocr.waitUntil(() => ocr.enabled("id:settings-ocr-save"));
  await ocr.press("id:settings-ocr-save");
  await ocr.waitUntil(
    () => JSON.parse(ocr.storage()[OCR_STORAGE_KEY]!).channels.ai.config.modelIds[0] === "m-vision",
  );

  const detection = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      channels,
      models,
      extra: {
        [LANGUAGE_DETECTION_STORAGE_KEY]: detectionRecord({
          order: ["ai"],
          modelId: "m-removed",
        }),
      },
    }),
  });
  await detection.waitFor("id:nav-integrations");
  await detection.press("id:nav-integrations");
  await detection.press("id:integrations-nav-language-detection");
  await detection.press("id:settings-detection-channel-ai");
  await detection.waitFor("id:settings-detection-detail-card");
  expect(detection.enabled("id:settings-detection-save")).toBe(false);
  await detection.press("id:settings-detection-model-toggle-0");
  await detection.waitFor("id:settings-detection-model-select-0");
  await detection.press("id:settings-detection-model-select-0");
  await detection.waitFor("role:option[OpenAI Main · gpt-4.1-mini]");
  await detection.press("role:option[OpenAI Main · gpt-4.1-mini]");
  await detection.waitUntil(() => detection.enabled("id:settings-detection-save"));
  await detection.press("id:settings-detection-save");
  await detection.waitUntil(
    () =>
      JSON.parse(detection.storage()[LANGUAGE_DETECTION_STORAGE_KEY]!).channels.ai.config
        .modelIds[0] === "m-text",
  );
});
test("pre-acceptance: TTS preview requires a readable saved key and region", async () => {
  const missing = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [TTS_STORAGE_KEY]: ttsRecord({
        order: ["google-cloud"],
        googleCloud: { enabled: true, credentialRef: "missing-ref" },
      }),
    },
  });
  await missing.waitFor("id:nav-integrations");
  await missing.press("id:nav-integrations");
  await missing.press("id:integrations-nav-tts");
  await missing.press("id:settings-tts-open-google-cloud");
  await missing.waitFor("id:settings-tts-preview");
  await missing.waitUntil(() => !missing.enabled("id:settings-tts-preview"));
  await missing.hover("id:settings-tts-preview");
  await missing.waitUntil(() => missing.texts().includes(t("settings.tts.previewNeedsKey")));
  expect(missing.requests()).toEqual([]);

  const azureStorage = {
    "settings.language": "en",
    [TTS_STORAGE_KEY]: ttsRecord({
      order: ["azure"],
      azure: { enabled: true, credentialRef: "azure-ref", region: "eastus" },
    }),
    [ttsCredentialStorageKey("azure-ref")]: JSON.stringify({ apiKey: "azure-key" }),
  };
  const dirty = await open(APP_ENTRY, { ...viewport, storage: azureStorage });
  await dirty.waitFor("id:nav-integrations");
  await dirty.press("id:nav-integrations");
  await dirty.press("id:integrations-nav-tts");
  await dirty.press("id:settings-tts-open-azure");
  await dirty.waitUntil(() => dirty.enabled("id:settings-tts-preview"));
  await dirty.type("id:settings-tts-region", "westus");
  await dirty.waitUntil(() => !dirty.enabled("id:settings-tts-preview"));
  await dirty.hover("id:settings-tts-preview");
  await dirty.waitUntil(() => dirty.texts().includes(t("settings.tts.previewUnsavedRegion")));
  expect(dirty.requests()).toEqual([]);
});

test("pre-acceptance: TTS preview locks while loading", async () => {
  const azureUrl = "https://eastus.tts.speech.microsoft.com/cognitiveservices/v1";
  const azureStorage = {
    "settings.language": "en",
    [TTS_STORAGE_KEY]: ttsRecord({
      order: ["azure"],
      azure: { enabled: true, credentialRef: "azure-ref", region: "eastus" },
    }),
    [ttsCredentialStorageKey("azure-ref")]: JSON.stringify({ apiKey: "azure-key" }),
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: azureStorage,
    network: {
      ["POST " + azureUrl]: { status: 200, delay: 400, body: "ID3azure-sample" },
    },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-tts");
  await app.press("id:settings-tts-open-azure");
  await app.waitUntil(() => app.enabled("id:settings-tts-preview"));
  await app.press("id:settings-tts-preview");
  await app.waitFor("text:Cancel");
  expect(app.requests()).toHaveLength(1);
  expect(app.requests()[0]!.url).toBe(azureUrl);
  expect(app.enabled("id:settings-tts-region")).toBe(false);
  expect(app.enabled("id:settings-tts-api-key")).toBe(false);
  expect(app.enabled("id:settings-tts-save")).toBe(false);
  expect(app.enabled("id:settings-tts-preview")).toBe(true);
  await app.press("id:settings-tts-preview");
  await app.waitFor("text:Play sample");
  expect(app.enabled("id:settings-tts-region")).toBe(true);
});
test("capability desktop: adds, saves, enables, reorders, and removes OCR channels", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-add");

  // Add Baidu from the picker, save a synthetic pair, and let the first save enable it.
  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-add-dialog");
  await app.press("id:settings-ocr-option-baidu");
  await app.waitFor("id:settings-ocr-detail-card");
  expect(app.enabled("id:settings-ocr-save")).toBe(false);
  await app.type("id:settings-ocr-baidu-api-key", "desktop-api-key");
  await app.type("id:settings-ocr-baidu-secret-key", "desktop-secret-key");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));
  await app.press("id:settings-ocr-save");
  await app.waitFor("id:settings-ocr-detail-card");
  expect(app.value("id:settings-ocr-baidu-api-key")).toBe("");
  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-row-baidu");
  expect(app.enabled("id:settings-ocr-toggle-baidu")).toBe(true);

  // Add Vision beside it and save its key.
  await app.press("id:settings-ocr-add");
  await app
    .waitFor("id:settings-ocr-option-google-cloud")
    .catch(() => app.waitFor("id:settings-ocr-add-dialog"));
  if (app.shows("id:settings-ocr-add-dialog")) {
    await app.press("id:settings-ocr-option-google-cloud");
  }
  await app.waitFor("id:settings-ocr-detail-card");
  await app.type("id:settings-ocr-google-api-key", "desktop-vision-key");
  await app.waitUntil(() => app.enabled("id:settings-ocr-save"));
  await app.press("id:settings-ocr-save");
  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-row-google-cloud");
  expect(app.texts()).toContain("Primary");
  expect(app.texts()).toContain("Backup");

  // Drag reorder moves Vision to the front; the badges follow the stored order.
  await app.drag("id:settings-ocr-row-google-cloud", { x: 0, y: -80 });
  await app.waitUntil(
    () => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).order[0] === "google-cloud",
  );
  expect(app.shows("id:settings-ocr-role-google-cloud")).toBe(true);

  // Drag reorder puts Baidu back in front.
  await app.drag("id:settings-ocr-row-baidu", { x: 0, y: -80 });
  await app.waitUntil(() => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).order[0] === "baidu");

  // Confirmed removal drops the configured Baidu channel and its stored pair.
  const baiduRef = JSON.parse(app.storage()[OCR_STORAGE_KEY]!).channels.baidu.credentialRef;
  await pressWhenEnabled(app, "id:settings-ocr-remove-baidu");
  await app.waitFor("id:settings-ocr-remove-dialog");
  await app.press("id:settings-ocr-remove-confirm");
  await app.waitUntil(() => !app.shows("id:settings-ocr-row-baidu"));
  const saved = JSON.parse(app.storage()[OCR_STORAGE_KEY]!) as {
    order: string[];
    channels: Record<string, { enabled: boolean }>;
  };
  expect(saved.order).toEqual(["google-cloud"]);
  expect(saved.channels.baidu).toBeUndefined();
  expect(app.storage()[ocrCredentialStorageKey(baiduRef)]).toBeUndefined();

  await app.press("id:settings-ocr-toggle-google-cloud");
  await app.waitUntil(
    () => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).channels["google-cloud"].enabled === false,
  );
  await app.press("id:settings-ocr-toggle-google-cloud");
  await app.waitUntil(
    () => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).channels["google-cloud"].enabled === true,
  );
});

test("capability desktop: free Google opens its explanatory detail and an unreadable key shows one alert", async () => {
  const vision = await open(APP_ENTRY, {
    ...viewport,
    storage: makeSeedStorage({
      extra: {
        [OCR_STORAGE_KEY]: ocrRecord({
          order: ["google-cloud"],
          enabled: { "google-cloud": false },
          googleCloud: { credentialRef: "missing-ref" },
        }),
      },
    }),
  });
  await vision.waitFor("id:nav-integrations");
  await vision.press("id:nav-integrations");
  await vision.press("id:integrations-nav-ocr");
  await vision.waitFor("id:settings-ocr-toggle-google-cloud");
  await vision.press("id:settings-ocr-toggle-google-cloud");
  await vision.waitFor("id:settings-ocr-list-error");
  expect(vision.texts()).toContain(t("settings.capabilities.error.credentialUnreadable"));
  await vision.press("id:settings-ocr-channel-google-cloud");
  await vision.waitFor("id:settings-ocr-key-missing");
  expect(vision.count("id:settings-ocr-key-missing")).toBe(1);
  expect(vision.texts()).toContain(t("settings.ocr.googleKeyUnreadable"));
  expect(vision.shows("id:settings-ocr-google-key-missing")).toBe(false);

  const detection = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await detection.waitFor("id:nav-integrations");
  await detection.press("id:nav-integrations");
  await detection.press("id:integrations-nav-language-detection");
  await detection.press("id:settings-detection-add");
  await detection.waitFor("id:settings-detection-option-google");
  await detection.press("id:settings-detection-option-google");
  await detection.waitFor("id:settings-detection-detail-card");
  expect(detection.texts()).toContain(
    "Google Web's free translation endpoint. Stability is not guaranteed.",
  );
  expect(detection.shows("id:settings-detection-save")).toBe(false);
  expect(detection.shows("id:settings-detection-add")).toBe(false);
  await detection.press("id:settings-detection-breadcrumb-root");
  await detection.waitFor("id:settings-detection-row-google");
  expect(detection.shows("id:settings-detection-channel-google")).toBe(true);
  expect(detection.shows("id:settings-detection-open-google")).toBe(true);
  expect(detection.texts()).toContain("Free Google Translate endpoint");
  await detection.keyboard.press("enter");
  await detection.waitFor("id:settings-detection-detail-card");
  await detection.press("id:settings-detection-breadcrumb-root");
  await detection.waitFor("id:settings-detection-row-google");
});

const ANKI_URL = "http://127.0.0.1:8765/api/v1";

function ankiNetwork(): Record<string, (request: StubRequest) => StubResponse> {
  return {
    ["POST " + ANKI_URL]: (request): StubResponse => {
      const body = JSON.parse(request.body ?? "{}") as {
        id?: unknown;
        method?: string;
      };
      const id = body.id;
      if (body.method === "collection.get") {
        return {
          body: {
            jsonrpc: "2.0",
            id,
            result: { profile: "User 1", session: "sess-9", scheduler: "fsrs" },
          },
        };
      }
      if (body.method === "decks.list") {
        return {
          body: {
            jsonrpc: "2.0",
            id,
            result: [
              { id: "1550000000000", name: "Vocabulary", kind: "normal" },
              { id: "1550000000001", name: "Filtered", kind: "filtered" },
            ],
          },
        };
      }
      if (body.method === "noteTypes.list") {
        return {
          body: {
            jsonrpc: "2.0",
            id,
            result: [{ id: "1550000000003", name: "基础" }],
          },
        };
      }
      if (body.method === "noteTypes.get") {
        return {
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              id: "1550000000003",
              name: "基础",
              kind: "normal",
              fields: [{ name: "正面" }, { name: "背面" }, { name: "例句" }],
              templates: [
                { name: "卡片 1", questionHtml: "{{正面}}", answerHtml: "{{背面}}", deck: null },
              ],
            },
          },
        };
      }
      return {
        status: 500,
        body: { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found." } },
      };
    },
  };
}

/** One saved, complete Anki destination as the binding store writes it. */
function savedAnkiTarget(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    enabled: true,
    profile: "User 1",
    deckId: "1550000000000",
    deckName: "Vocabulary",
    noteTypeId: "1550000000003",
    noteTypeName: "基础",
    sourceField: "正面",
    translationField: "背面",
    ...overrides,
  });
}

const ANKI_CREDENTIAL_REF = "anki-saved-key";
const ANKI_CREDENTIAL_STORAGE_KEY = "settings.wordbook.anki.credentials." + ANKI_CREDENTIAL_REF;

/** The same connection route with a cloze note type that cannot take a translation. */
function ankiNetworkWithCloze(): Record<string, (request: StubRequest) => StubResponse> {
  const base = ankiNetwork();
  const route = base["POST " + ANKI_URL]!;
  return {
    ...base,
    ["POST " + ANKI_URL]: (request: StubRequest): StubResponse => {
      const body = JSON.parse(request.body ?? "{}") as {
        id?: unknown;
        method?: string;
        params?: { noteType?: { id?: unknown } };
      };
      if (body.method === "noteTypes.list") {
        return {
          body: {
            jsonrpc: "2.0",
            id: body.id,
            result: [
              { id: "1550000000003", name: "基础" },
              { id: "1550000000004", name: "Cloze" },
            ],
          },
        };
      }
      if (body.method === "noteTypes.get" && body.params?.noteType?.id === "1550000000004") {
        return {
          body: {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              id: "1550000000004",
              name: "Cloze",
              kind: "cloze",
              fields: [{ name: "Text" }, { name: "Back Extra" }],
              templates: [
                {
                  name: "Cloze",
                  questionHtml: "{{cloze:Text}}",
                  answerHtml: "{{cloze:Text}}",
                  deck: null,
                },
              ],
            },
          },
        };
      }
      return route(request);
    },
  };
}

test("wordbook page: saves a tested Anki target and restores it without another call", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    network: ankiNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-check");
  expect(app.requests()).toEqual([]);
  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:User 1");
  await app.press("id:settings-wordbook-deck");
  await app.press("role:option[Vocabulary]");
  await app.press("id:settings-wordbook-note-type");
  await app.press("role:option[基础]");
  await app.waitFor("text:正面");
  await app.press("id:settings-wordbook-translation");
  await app.press("role:option[背面]");
  expect(app.enabled("id:settings-wordbook-save")).toBe(true);
  await app.press("id:settings-wordbook-save");
  await app.waitUntil(() => app.storage()["settings.wordbook.anki.v1"] !== undefined);
  await app.press("id:settings-wordbook-enabled");
  await app.waitUntil(() => {
    const raw = app.storage()["settings.wordbook.anki.v1"];
    return typeof raw === "string" && raw.includes('"enabled":true');
  });
  const calls = app.requests().length;
  await app.press("id:integrations-nav-models");
  await app.press("id:integrations-nav-wordbook");
  expect(app.texts()).toContain("Vocabulary");
  expect(app.texts()).toContain("基础");
  expect(app.texts()).toContain("正面");
  expect(app.texts()).toContain("背面");
  expect(app.requests()).toHaveLength(calls);
  const stored = JSON.parse(app.storage()["settings.wordbook.anki.v1"] ?? "") as Record<
    string,
    unknown
  >;
  expect(stored.session).toBeUndefined();
  expect(JSON.stringify(stored)).not.toContain("sess-9");
});

test("wordbook page: asks before leaving unsaved Anki choices", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    network: ankiNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:User 1");
  await app.press("id:settings-wordbook-deck");
  await app.press("role:option[Vocabulary]");

  // Switching sections asks first; Cancel keeps the draft and the section.
  await app.press("id:integrations-nav-models");
  await app.waitFor("id:settings-wordbook-discard");
  await app.press("id:settings-wordbook-discard >> role:button[Cancel]");
  await app.waitUntil(() => !app.shows("id:settings-wordbook-discard"));
  expect(app.shows("id:settings-wordbook-detail-card")).toBe(true);
  expect(app.shows("id:models-section")).toBe(false);
  expect(app.texts()).toContain("Vocabulary");
  expect(app.storage()["settings.wordbook.anki.v1"]).toBeUndefined();

  // Discard navigates once, to the section that was pressed, without saving.
  await app.press("id:integrations-nav-models");
  await app.waitFor("id:settings-wordbook-discard");
  await app.press("id:settings-wordbook-discard >> role:button[Discard]");
  await app.waitUntil(() => !app.shows("id:settings-wordbook-detail-card"));
  expect(app.shows("id:models-section")).toBe(true);
  expect(app.storage()["settings.wordbook.anki.v1"]).toBeUndefined();

  // An unchanged section leaves without asking.
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-detail-card");
  await app.press("id:integrations-nav-models");
  await app.waitFor("id:models-section");
  expect(app.shows("id:settings-wordbook-discard")).toBe(false);

  // Leaving Integrations for another page asks too; Discard leaves it once.
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-check");
  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:User 1");
  await app.press("id:settings-wordbook-deck");
  await app.press("role:option[Vocabulary]");
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-wordbook-discard");
  await app.press("id:settings-wordbook-discard >> role:button[Discard]");
  await app.waitFor("id:settings-page");
  expect(app.storage()["settings.wordbook.anki.v1"]).toBeUndefined();
});

test("wordbook page: reports a failed connection without saving", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    network: { ["POST " + ANKI_URL]: { error: "offline" } },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:Start Anki Desktop and check that AnkiConnect is enabled.");
  expect(app.storage()["settings.wordbook.anki.v1"]).toBeUndefined();
  expect(app.shows("id:settings-wordbook-deck")).toBe(false);
});

test("wordbook page: keeps a masked key out of the binding and can remove it", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    network: ankiNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.type("id:settings-wordbook-key", "test-key");
  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:User 1");
  await app.press("id:settings-wordbook-deck");
  await app.press("role:option[Vocabulary]");
  await app.press("id:settings-wordbook-note-type");
  await app.press("role:option[基础]");
  await app.waitFor("text:正面");
  await app.press("id:settings-wordbook-translation");
  await app.press("role:option[背面]");
  await app.press("id:settings-wordbook-save");
  await app.waitUntil(() => app.storage()["settings.wordbook.anki.v1"] !== undefined);
  const binding = JSON.parse(app.storage()["settings.wordbook.anki.v1"] ?? "") as {
    credentialRef?: string;
  };
  const ref = binding.credentialRef ?? "";
  expect(ref.length).toBeGreaterThan(0);
  expect(JSON.stringify(binding)).not.toContain("test-key");
  expect(app.storage()["settings.wordbook.anki.credentials." + ref]).toBe("test-key");
  expect(app.texts()).not.toContain("test-key");
  if (app.shows("id:toast-success")) {
    await app.press("role:button[Dismiss]");
    await app.waitUntil(() => !app.shows("id:toast-success"));
  }
  await app.press("id:integrations-nav-models");
  await app.press("id:integrations-nav-wordbook");
  expect(app.texts()).not.toContain("test-key");
  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:User 1");
  await app.press("id:settings-wordbook-deck");
  await app.press("role:option[Vocabulary]");
  await app.press("id:settings-wordbook-note-type");
  await app.press("role:option[基础]");
  await app.waitFor("text:正面");
  await app.press("id:settings-wordbook-translation");
  await app.press("role:option[背面]");
  await app.press("id:settings-wordbook-save");
  await app.waitUntil(() => {
    const next = JSON.parse(app.storage()["settings.wordbook.anki.v1"] ?? "") as {
      credentialRef?: string;
    };
    return next.credentialRef === ref;
  });
  expect(app.storage()["settings.wordbook.anki.credentials." + ref]).toBe("test-key");
  await app.press("id:settings-wordbook-remove-key");
  await app.press("id:settings-wordbook-save");
  await app.waitUntil(
    () => app.storage()["settings.wordbook.anki.credentials." + ref] === undefined,
  );
  const removed = JSON.parse(app.storage()["settings.wordbook.anki.v1"] ?? "") as {
    credentialRef?: string;
  };
  expect(removed.credentialRef).toBeUndefined();
});

test("wordbook page: header badge follows saved configuration and enabled state", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en", "settings.wordbook.anki.v1": savedAnkiTarget() },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-status-badge");
  expect(app.texts("id:settings-wordbook-status-badge")).toContain("Enabled");
  expect(app.shows("role:switch[Enable Anki]")).toBe(true);
  await app.press("id:settings-wordbook-enabled");
  await app.waitUntil(() => app.texts("id:settings-wordbook-status-badge").includes("Disabled"));
  expect(
    JSON.parse(app.storage()["settings.wordbook.anki.v1"] ?? "") as { enabled?: boolean },
  ).toMatchObject({ enabled: false });

  const fresh = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  await fresh.waitFor("id:nav-integrations");
  await fresh.press("id:nav-integrations");
  await fresh.press("id:integrations-nav-wordbook");
  await fresh.waitFor("id:settings-wordbook-status-badge");
  expect(fresh.texts("id:settings-wordbook-status-badge")).toContain("Not configured");
  expect(fresh.enabled("id:settings-wordbook-enabled")).toBe(false);
  expect(fresh.accessibility("id:settings-wordbook-enabled")?.description).toContain(
    t("settings.wordbook.error.targetIncomplete"),
  );

  const zh = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "zh-CN" },
  });
  await zh.waitFor("id:nav-integrations");
  await zh.press("id:nav-integrations");
  await zh.press("id:integrations-nav-wordbook");
  await zh.waitFor("id:settings-wordbook-status-badge");
  expect(zh.shows("role:switch[启用 Anki]")).toBe(true);
  expect(zh.texts("id:settings-wordbook-status-badge")).toContain("未配置");
});

test("wordbook page: idle summary lays out saved fields and the connected editor replaces it", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en", "settings.wordbook.anki.v1": savedAnkiTarget() },
    network: ankiNetwork(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-detail-card");
  expect(app.requests()).toEqual([]);
  expect(app.shows("id:settings-wordbook-saved")).toBe(true);
  expect(app.shows("id:settings-wordbook-deck")).toBe(false);
  expect(app.texts("id:settings-wordbook-check")).toEqual(["Connect"]);
  expect(app.texts()).not.toContain("A saved key stays on this computer and is not encrypted.");
  const summaryText = app.texts("id:settings-wordbook-saved").join(" ");
  for (const text of [
    "Deck",
    "Vocabulary",
    "Note type",
    "基础",
    "Source field",
    "正面",
    "Translation field",
    "背面",
  ]) {
    expect(summaryText).toContain(text);
  }
  expect(app.texts()).toContain("Select Connect above to load fresh options and edit the target.");

  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:User 1");
  expect(app.texts("id:settings-wordbook-check")).toEqual(["Reconnect"]);
  expect(app.shows("id:settings-wordbook-saved")).toBe(false);
  expect(app.shows("id:settings-wordbook-deck")).toBe(true);
  expect(app.shows("id:settings-wordbook-note-type")).toBe(true);
  expect(app.shows("id:settings-wordbook-source")).toBe(true);
  expect(app.shows("id:settings-wordbook-translation")).toBe(true);
  expect(app.texts("id:settings-wordbook-source")).toEqual(["正面"]);
  const deckBox = app.layout("id:settings-wordbook-deck")!;
  const noteTypeBox = app.layout("id:settings-wordbook-note-type")!;
  const sourceBox = app.layout("id:settings-wordbook-source")!;
  const translationBox = app.layout("id:settings-wordbook-translation")!;
  expect(noteTypeBox.y).toBe(deckBox.y);
  expect(noteTypeBox.x).toBeGreaterThan(deckBox.x);
  expect(translationBox.x).toBeGreaterThan(sourceBox.x);
  // The source testID names the centered text inside its 36px well; compare row centers.
  expect(
    Math.abs(translationBox.y + translationBox.height / 2 - (sourceBox.y + sourceBox.height / 2)),
  ).toBeLessThanOrEqual(1);
  // Each saved target value is shown once: the connected editor has no second raw dump.
  for (const value of ["Vocabulary", "基础", "正面", "背面"]) {
    expect(app.texts().filter((text) => text === value)).toHaveLength(1);
  }
  expect(app.texts()).toContain("Connected · 127.0.0.1:8765");
  expect(app.texts()).not.toContain(
    "Select Connect above to load fresh options and edit the target.",
  );

  // A draft edit raises the quiet unsaved footer; Discard returns the saved target.
  await app.press("id:settings-wordbook-translation");
  await app.waitFor("role:option[例句]");
  await app.press("role:option[例句]");
  await app.waitFor("id:settings-wordbook-discard-changes");
  expect(app.texts()).toContain("Unsaved changes");
  await app.press("id:settings-wordbook-discard-changes");
  await app.waitUntil(() => !app.shows("id:settings-wordbook-discard-changes"));
  await app.waitFor("id:settings-wordbook-translation >> text:背面");
  expect(app.texts()).not.toContain("Unsaved changes");
});

test("wordbook page: Chinese connection copy drops the test wording and key hint", async () => {
  const zh = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "zh-CN", "settings.wordbook.anki.v1": savedAnkiTarget() },
  });
  await zh.waitFor("id:nav-integrations");
  await zh.press("id:nav-integrations");
  await zh.press("id:integrations-nav-wordbook");
  await zh.waitFor("id:settings-wordbook-detail-card");
  expect(zh.texts("id:settings-wordbook-check")).toEqual(["连接"]);
  expect(zh.texts()).toContain("请先启动 Anki Desktop 并启用 AnkiConnect，再连接。");
  expect(zh.texts()).toContain("点击上方「连接」可读取最新列表并修改目标。");
  expect(zh.texts()).not.toContain("保存的密钥只留在这台电脑上，且不会加密。");
});

test("wordbook page: an incompatible note type error sits inside the note type field", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    network: ankiNetworkWithCloze(),
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-check");
  await app.press("id:settings-wordbook-check");
  await app.waitFor("text:User 1");
  await app.press("id:settings-wordbook-note-type");
  await app.waitFor("role:option[Cloze]");
  await app.press("role:option[Cloze]");
  await app.waitFor("text:This note type cannot be used. Choose another.");
  expect(app.shows("id:settings-wordbook-status")).toBe(false);
  expect(app.shows("id:settings-wordbook-translation")).toBe(false);
  expect(app.shows("id:settings-wordbook-source")).toBe(false);
  expect(app.enabled("id:settings-wordbook-save")).toBe(false);
  const select = app.layout("id:settings-wordbook-note-type");
  const errorBox = app.layout("text:This note type cannot be used. Choose another.");
  expect(select).not.toBeNull();
  expect(errorBox).not.toBeNull();
  expect(errorBox?.y ?? -1).toBeGreaterThan(select?.y ?? 0);

  await app.press("id:settings-wordbook-note-type");
  await app.waitFor("role:option[基础]");
  await app.press("role:option[基础]");
  await app.waitFor("text:正面");
  expect(app.texts()).not.toContain("This note type cannot be used. Choose another.");
  expect(app.shows("id:settings-wordbook-translation")).toBe(true);
});

test("wordbook page: a saved key removal can be undone before saving", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      "settings.wordbook.anki.v1": savedAnkiTarget({ credentialRef: ANKI_CREDENTIAL_REF }),
      [ANKI_CREDENTIAL_STORAGE_KEY]: "test-key",
    },
  });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-wordbook");
  await app.waitFor("id:settings-wordbook-remove-key");
  expect(app.shows("id:settings-wordbook-undo-remove-key")).toBe(false);
  await app.press("id:settings-wordbook-remove-key");
  await app.waitFor("text:Will remove on save");
  expect(app.shows("id:settings-wordbook-undo-remove-key")).toBe(true);
  expect(app.shows("id:settings-wordbook-discard-changes")).toBe(true);
  expect(app.texts()).toContain("Unsaved changes");
  // Nothing is removed until Save.
  expect(app.storage()[ANKI_CREDENTIAL_STORAGE_KEY]).toBe("test-key");

  await app.press("id:settings-wordbook-undo-remove-key");
  await app.waitUntil(() => app.shows("id:settings-wordbook-remove-key"));
  expect(app.shows("id:settings-wordbook-undo-remove-key")).toBe(false);
  expect(app.texts()).not.toContain("Will remove on save");
  expect(app.shows("id:settings-wordbook-discard-changes")).toBe(false);
  await app.press("id:settings-wordbook-save");
  await app.waitFor("id:toast-success");
  expect(app.storage()[ANKI_CREDENTIAL_STORAGE_KEY]).toBe("test-key");
  expect(
    JSON.parse(app.storage()["settings.wordbook.anki.v1"] ?? "") as { credentialRef?: string },
  ).toMatchObject({ credentialRef: ANKI_CREDENTIAL_REF });

  await app.press("id:settings-wordbook-remove-key");
  await app.waitFor("text:Will remove on save");
  await app.press("id:settings-wordbook-save");
  await app.waitUntil(() => app.storage()[ANKI_CREDENTIAL_STORAGE_KEY] === undefined);
  expect(
    (JSON.parse(app.storage()["settings.wordbook.anki.v1"] ?? "") as { credentialRef?: string })
      .credentialRef,
  ).toBeUndefined();
});

test("font: applies the saved family to the window and saves a new choice", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en", [FONT_STORAGE_KEY]: "Google Sans" },
  });

  await app.waitFor("id:nav-settings");
  await app.press("id:nav-settings");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:settings-font");

  // The trigger names the saved font, and every text in the window inherits it.
  await app.waitFor("id:settings-font >> text:Google Sans");
  const applied = app.spanStyle("id:settings-font >> text:Google Sans").fontFamily ?? "";
  expect(applied).toContain("Google Sans");
  expect(applied).toContain("'Microsoft YaHei UI'");

  // The system font is the first choice and clears the family again.
  await app.press("id:settings-font");
  await app.press("System font");
  await app.waitUntil(() => app.storage()[FONT_STORAGE_KEY] === "system");
  expect(app.spanStyle("id:settings-font >> text:System font").fontFamily ?? null).toBeNull();
});

test("dictionary settings: adds LLM channel, orders fallback models, and persists them across reopen", async () => {
  const seed = {
    "settings.language": "en",
    ...makeSeedStorage({
      channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
      models: [
        makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
        makeModel({ id: "m-2", providerId: "ch-openai", modelKey: "gpt-4.1", enabled: true }),
        makeModel({ id: "m-3", providerId: "ch-openai", modelKey: "gpt-4.1-nano", enabled: true }),
      ],
    }),
  };
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-dictionary");
  await app.waitFor("id:settings-dictionary-empty");
  expect(app.shows("id:settings-dictionary-empty-channel-ai")).toBe(true);
  expect(app.shows("id:settings-dictionary-empty-channel-local")).toBe(true);
  expect(app.texts()).toContain("AI Dictionary");
  const orderHint = app.accessibility("id:settings-dictionary-priority-info");
  expect(orderHint?.label ?? orderHint?.name).toBe(
    "This order is the tab order. Local books open together. An online dictionary runs when its tab is selected. An unavailable dictionary continues to the next one.",
  );

  await app.press("id:settings-dictionary-empty-channel-ai");
  await app.waitFor("id:settings-dictionary-detail-card");
  expect(app.texts()).toContain(
    "Online lookup sends the word and, when present, the surrounding sentence to the configured model service.",
  );
  expect(app.enabled("id:settings-dictionary-save")).toBe(false);
  expect(app.enabled("id:settings-dictionary-model-remove-0")).toBe(false);

  // Unconfigured AI channel opens with row 0 expanded and renders the Primary badge.
  await app.press("id:settings-dictionary-model-select-0");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1-mini]");
  await app.press("role:option[OpenAI Main · gpt-4.1-mini]");
  await app.waitFor("id:settings-dictionary-save");
  expect(app.enabled("id:settings-dictionary-save")).toBe(true);
  expect(app.shows("id:settings-dictionary-model-select-0")).toBe(true);
  expect(
    app.shows("id:settings-dictionary-model-row-0 >> id:settings-dictionary-model-primary-badge"),
  ).toBe(true);

  await app.press("id:settings-dictionary-add-model");
  await app.waitFor("id:settings-dictionary-model-select-1");
  expect(app.enabled("id:settings-dictionary-model-remove-0")).toBe(true);
  await app.press("id:settings-dictionary-model-select-1");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1]");
  expect(app.shows("role:option[OpenAI Main · gpt-4.1-mini]")).toBe(false);
  await app.press("role:option[OpenAI Main · gpt-4.1]");

  await app.press("id:settings-dictionary-add-model");
  await app.waitFor("id:settings-dictionary-model-select-2");
  await app.press("id:settings-dictionary-model-select-2");
  await app.waitFor("role:option[OpenAI Main · gpt-4.1-nano]");
  expect(app.shows("role:option[OpenAI Main · gpt-4.1-mini]")).toBe(false);
  expect(app.shows("role:option[OpenAI Main · gpt-4.1]")).toBe(false);
  await app.press("role:option[OpenAI Main · gpt-4.1-nano]");
  expect(app.enabled("id:settings-dictionary-add-model")).toBe(false);

  // Drag row 2 (gpt-4.1-nano) up to row 1 so order becomes [m-1, m-3, m-2], then remove row 2.
  const row1Y = app.layout("id:settings-dictionary-model-row-1")!.y;
  const header2Y = app.layout("id:settings-dictionary-model-header-2")!.y;
  await app.drag("id:settings-dictionary-model-header-2", { y: row1Y - header2Y });
  await app.waitUntil(() =>
    app.shows("id:settings-dictionary-model-row-1 >> text:OpenAI Main · gpt-4.1-nano"),
  );
  await app.press("id:settings-dictionary-model-remove-2");
  await app.waitUntil(() => !app.shows("id:settings-dictionary-model-row-2"));
  expect(app.enabled("id:settings-dictionary-add-model")).toBe(true);

  await app.press("id:settings-dictionary-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[DICTIONARY_CHANNELS_STORAGE_KEY] ?? "{}").channels?.ai?.config
        ?.modelIds?.[1] === "m-3",
  );

  expect(JSON.parse(app.storage()[DICTIONARY_CHANNELS_STORAGE_KEY]!)).toEqual({
    version: 1,
    order: ["ai"],
    channels: {
      ai: {
        enabled: true,
        configured: true,
        config: { modelIds: ["m-1", "m-3"] },
        credentialRef: null,
      },
    },
  });

  await app.press("id:settings-dictionary-breadcrumb-root");
  await app.waitFor("id:settings-dictionary-card");
  expect(app.accessibility("id:settings-dictionary-summary-ai")?.name).toBe(
    "OpenAI Main · gpt-4.1-mini",
  );
  expect(app.enabled("id:settings-dictionary-toggle-ai")).toBe(true);

  // Reopen on Linux so both collapsed persistence, drag-to-primary, and keyboard reorder run.
  const reopened = await open(APP_ENTRY, {
    ...viewport,
    platform: "linux",
    storage: app.storage(),
  });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-dictionary");
  await reopened.waitFor("id:settings-dictionary-card");
  expect(reopened.accessibility("id:settings-dictionary-summary-ai")?.name).toBe(
    "OpenAI Main · gpt-4.1-mini",
  );
  expect(reopened.texts()).toContain("AI Dictionary");
  expect(reopened.texts()).not.toContain(t("settings.capabilities.role.primary"));
  expect(reopened.texts()).not.toContain(t("settings.capabilities.role.backup"));

  await reopened.press("id:settings-dictionary-open-ai");
  await reopened.waitFor("id:settings-dictionary-detail-card");
  expect(reopened.shows("id:settings-dictionary-model-select-0")).toBe(false);
  expect(reopened.shows("id:settings-dictionary-model-select-1")).toBe(false);
  expect(
    reopened.shows("id:settings-dictionary-model-row-0 >> text:OpenAI Main · gpt-4.1-mini"),
  ).toBe(true);
  expect(
    reopened.shows("id:settings-dictionary-model-row-1 >> text:OpenAI Main · gpt-4.1-nano"),
  ).toBe(true);
  expect(
    reopened.shows(
      "id:settings-dictionary-model-row-0 >> id:settings-dictionary-model-primary-badge",
    ),
  ).toBe(true);
  expect(
    reopened.shows(
      "id:settings-dictionary-model-row-1 >> id:settings-dictionary-model-primary-badge",
    ),
  ).toBe(false);
  expect(reopened.shows("id:settings-dictionary-model-row-2")).toBe(false);

  // Dragging row 1 above row 0 promotes it to primary; keyboard ArrowUp/ArrowDown reorders via grip.
  const firstY = reopened.layout("id:settings-dictionary-model-row-0")!.y;
  const secondHeaderY = reopened.layout("id:settings-dictionary-model-header-1")!.y;
  await reopened.drag("id:settings-dictionary-model-header-1", { y: firstY - secondHeaderY });
  await reopened.waitUntil(() =>
    reopened.shows("id:settings-dictionary-model-row-0 >> text:OpenAI Main · gpt-4.1-nano"),
  );
  expect(
    reopened.shows(
      "id:settings-dictionary-model-row-0 >> id:settings-dictionary-model-primary-badge",
    ),
  ).toBe(true);

  await reopened.press("id:settings-dictionary-model-grip-1");
  await reopened.keyboard.press("arrowup");
  await reopened.waitUntil(() =>
    reopened.shows("id:settings-dictionary-model-row-0 >> text:OpenAI Main · gpt-4.1-mini"),
  );
  await reopened.keyboard.press("arrowdown");
  await reopened.waitUntil(() =>
    reopened.shows("id:settings-dictionary-model-row-0 >> text:OpenAI Main · gpt-4.1-nano"),
  );

  await reopened.press("id:settings-dictionary-save");
  await reopened.waitUntil(
    () =>
      JSON.parse(reopened.storage()[DICTIONARY_CHANNELS_STORAGE_KEY] ?? "{}").channels?.ai?.config
        ?.modelIds?.[0] === "m-3",
  );
});

test("dictionary settings: configures per-model thinking levels, keeps them on reorder, and drops on remove", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({
        id: "m-a",
        providerId: "ch-openai",
        modelKey: "gpt-4.1",
        enabled: true,
        reasoning: true,
        thinkingLevels: ["off", "low", "high"],
      }),
      makeModel({
        id: "m-b",
        providerId: "ch-openai",
        modelKey: "gpt-4o",
        enabled: true,
        reasoning: true,
        thinkingLevels: ["minimal", "medium"],
      }),
      makeModel({
        id: "m-c",
        providerId: "ch-openai",
        modelKey: "gpt-4o-mini",
        enabled: true,
        reasoning: false,
        thinkingLevels: [],
      }),
    ],
    extra: {
      [DICTIONARY_CHANNELS_STORAGE_KEY]: collectionRecord(["ai"], {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-a", "m-b", "m-c"] },
          credentialRef: null,
        },
      }),
    },
  });

  const app = await open(APP_ENTRY, { ...viewport, storage: seed });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-dictionary");
  await app.waitFor("id:settings-dictionary-open-ai");
  await app.press("id:settings-dictionary-open-ai");
  await app.waitFor("id:settings-dictionary-detail-card");

  const primaryLevel = "id:settings-dictionary-model-thinking-level-0";
  const secondLevel = "id:settings-dictionary-model-thinking-level-1";
  const thirdLevel = "id:settings-dictionary-model-thinking-level-2";
  expect(app.shows(primaryLevel)).toBe(false);
  expect(app.shows("id:settings-dictionary-model-thinking-badge-0")).toBe(false);

  await app.press("id:settings-dictionary-model-toggle-0");
  await app.press("id:settings-dictionary-model-toggle-1");
  await app.press("id:settings-dictionary-model-toggle-2");
  await app.waitFor(primaryLevel);
  await app.waitFor(secondLevel);
  await app.waitFor(thirdLevel);
  expect(app.enabled(primaryLevel)).toBe(true);
  expect(app.enabled(secondLevel)).toBe(true);
  expect(app.enabled(thirdLevel)).toBe(false);

  await app.press(primaryLevel);
  await app.waitFor("role:option[high]");
  expect(app.shows("role:option[medium]")).toBe(false);
  await app.press("role:option[high]");
  expect(app.shows("id:settings-dictionary-model-thinking-badge-0 >> text:high")).toBe(true);

  await app.press(secondLevel);
  await app.waitFor("role:option[medium]");
  expect(app.shows("role:option[high]")).toBe(false);
  await app.press("role:option[medium]");
  expect(app.shows("id:settings-dictionary-model-thinking-badge-1 >> text:medium")).toBe(true);

  await app.press("id:settings-dictionary-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[DICTIONARY_CHANNELS_STORAGE_KEY] ?? "{}").channels?.ai?.config
        ?.thinkingLevelsByModelId?.["m-b"] === "medium",
  );
  expect(JSON.parse(app.storage()[DICTIONARY_CHANNELS_STORAGE_KEY]!).channels.ai.config).toEqual({
    modelIds: ["m-a", "m-b", "m-c"],
    thinkingLevelsByModelId: { "m-a": "high", "m-b": "medium" },
  });

  // Reload starts collapsed with badges, drag preserves levels with model IDs, and remove drops dead bindings.
  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-dictionary");
  await reopened.waitFor("id:settings-dictionary-open-ai");
  await reopened.press("id:settings-dictionary-open-ai");
  await reopened.waitFor("id:settings-dictionary-detail-card");
  expect(reopened.shows("id:settings-dictionary-model-thinking-badge-0 >> text:high")).toBe(true);
  expect(reopened.shows("id:settings-dictionary-model-thinking-badge-1 >> text:medium")).toBe(true);
  expect(reopened.shows("id:settings-dictionary-model-thinking-badge-2")).toBe(false);

  const row2Y = reopened.layout("id:settings-dictionary-model-row-2")!.y;
  const header1Y = reopened.layout("id:settings-dictionary-model-header-1")!.y;
  await reopened.drag("id:settings-dictionary-model-header-1", { y: row2Y - header1Y });
  await reopened.waitUntil(() =>
    reopened.shows("id:settings-dictionary-model-thinking-badge-2 >> text:medium"),
  );
  expect(reopened.shows("id:settings-dictionary-model-thinking-badge-1")).toBe(false);

  await reopened.press("id:settings-dictionary-model-remove-2");
  await reopened.waitUntil(() => !reopened.shows("id:settings-dictionary-model-row-2"));
  await reopened.press("id:settings-dictionary-save");
  await reopened.waitUntil(
    () =>
      JSON.parse(reopened.storage()[DICTIONARY_CHANNELS_STORAGE_KEY] ?? "{}").channels?.ai?.config
        ?.modelIds?.length === 2,
  );
  expect(
    JSON.parse(reopened.storage()[DICTIONARY_CHANNELS_STORAGE_KEY]!).channels.ai.config,
  ).toEqual({
    modelIds: ["m-a", "m-c"],
    thinkingLevelsByModelId: { "m-a": "high" },
  });
});

test("language detection and ocr settings: support per-model thinking levels and stale cleanup", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({
        id: "m-a",
        providerId: "ch-openai",
        modelKey: "gpt-4.1",
        enabled: true,
        capabilities: { text: true, image: true, pdf: false, video: false },
        reasoning: true,
        thinkingLevels: ["low", "high"],
      }),
    ],
    extra: {
      [LANGUAGE_DETECTION_STORAGE_KEY]: collectionRecord(["ai"], {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-a"], thinkingLevelsByModelId: { "m-a": "max" } },
          credentialRef: null,
        },
      }),
      [OCR_STORAGE_KEY]: collectionRecord(["ai"], {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-a"] },
          credentialRef: null,
        },
      }),
    },
  });

  const app = await open(APP_ENTRY, { ...viewport, storage: seed });
  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-language-detection");
  await app.waitFor("id:settings-detection-channel-ai");
  await app.press("id:settings-detection-channel-ai");
  await app.waitFor("id:settings-detection-detail-card");

  // Stale detection level warns while collapsed and clears back to omitted when Default is saved.
  expect(app.shows("id:settings-detection-model-thinking-stale-0")).toBe(true);
  expect(app.shows("id:settings-detection-model-thinking-badge-0")).toBe(false);
  await app.press("id:settings-detection-model-toggle-0");
  await app.waitFor("id:settings-detection-model-thinking-level-0");
  await app.press("id:settings-detection-model-thinking-level-0");
  await app.waitFor("role:option[high]");
  expect(app.shows("role:option[max]")).toBe(false);
  await app.press(`role:option[${t("common.thinkingLevels.default")}]`);
  await app.press("id:settings-detection-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY] ?? "{}").channels?.ai?.config
        ?.thinkingLevelsByModelId === undefined,
  );
  expect(app.shows("id:settings-detection-model-thinking-stale-0")).toBe(false);

  // Set a valid detection level and verify it persists.
  await app.press("id:settings-detection-model-thinking-level-0");
  await app.waitFor("role:option[low]");
  await app.press("role:option[low]");
  await app.press("id:settings-detection-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[LANGUAGE_DETECTION_STORAGE_KEY] ?? "{}").channels?.ai?.config
        ?.thinkingLevelsByModelId?.["m-a"] === "low",
  );
  expect(app.shows("id:settings-detection-model-thinking-badge-0 >> text:low")).toBe(true);

  // OCR image model also exposes per-model thinking levels and persists them across reload.
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-channel-ai");
  await app.press("id:settings-ocr-channel-ai");
  await app.waitFor("id:settings-ocr-detail-card");
  await app.press("id:settings-ocr-model-toggle-0");
  await app.waitFor("id:settings-ocr-model-thinking-level-0");
  await app.press("id:settings-ocr-model-thinking-level-0");
  await app.waitFor("role:option[high]");
  await app.press("role:option[high]");
  await app.press("id:settings-ocr-save");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[OCR_STORAGE_KEY] ?? "{}").channels?.ai?.config
        ?.thinkingLevelsByModelId?.["m-a"] === "high",
  );

  const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage() });
  await reopened.waitFor("id:nav-integrations");
  await reopened.press("id:nav-integrations");
  await reopened.press("id:integrations-nav-ocr");
  await reopened.waitFor("id:settings-ocr-channel-ai");
  await reopened.press("id:settings-ocr-channel-ai");
  await reopened.waitFor("id:settings-ocr-detail-card");
  expect(reopened.shows("id:settings-ocr-model-thinking-badge-0 >> text:high")).toBe(true);
});

test("dictionary settings: an incompatible saved config is dropped without blocking the channel", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
    ],
    extra: {
      [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        order: ["ai"],
        channels: {
          ai: {
            enabled: true,
            configured: true,
            config: { modelId: "m-1" },
            credentialRef: null,
          },
        },
      }),
    },
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-dictionary");
  await app.waitFor("id:settings-dictionary-empty");
  expect(app.shows("id:settings-dictionary-load-error")).toBe(false);
  expect(app.texts()).toContain(t("settings.capabilities.skippedOne"));

  await app.press("id:settings-dictionary-empty-channel-ai");
  await app.waitFor("id:settings-dictionary-detail-card");
  await app.press("id:settings-dictionary-breadcrumb-root");
  await app.waitFor("id:settings-dictionary-card");
  expect(app.shows("id:settings-dictionary-skipped")).toBe(false);
  expect(app.shows("id:settings-dictionary-row-ai")).toBe(true);
});

test("dictionary settings: list order is the tab order without primary or backup roles", async () => {
  const seed = makeSeedStorage({
    channels: [makeChannel({ id: "ch-openai", displayName: "OpenAI Main", enabled: true })],
    models: [
      makeModel({ id: "m-1", providerId: "ch-openai", modelKey: "gpt-4.1-mini", enabled: true }),
    ],
    extra: {
      [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        order: ["ai", "local"],
        channels: {
          ai: {
            enabled: true,
            configured: true,
            config: { modelIds: ["m-1"] },
            credentialRef: null,
          },
          local: {
            enabled: true,
            configured: true,
            config: {
              files: ["ext/langnext-native/tests/fixtures/mdict/compare/one.mdx"],
              directories: [],
              disabled: [],
            },
            credentialRef: null,
          },
        },
      }),
    },
  });
  const app = await open(APP_ENTRY, { ...viewport, storage: seed });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-dictionary");
  await app.waitFor("id:settings-dictionary-row-local");
  expect(app.shows("id:settings-dictionary-role-ai")).toBe(false);
  expect(app.shows("id:settings-dictionary-role-local")).toBe(false);
  expect(app.texts()).not.toContain(t("settings.capabilities.role.primary"));
  expect(app.texts()).not.toContain(t("settings.capabilities.role.backup"));
  expect(app.accessibility("id:settings-dictionary-channel-ai")?.label).toBe(
    t("settings.capabilities.itemLabel", {
      name: "AI Dictionary",
      status: t("settings.capabilities.configured"),
    }),
  );
  await app.hover("id:settings-dictionary-priority-info");
  await app.waitUntil(() => app.texts().includes(t("settings.dictionary.priorityHint")));
});

function chunkLength(chunk: unknown): number {
  if (ArrayBuffer.isView(chunk)) return chunk.byteLength;
  if (Array.isArray(chunk)) return chunk.length;
  if (typeof chunk === "string") return chunk.length;
  if (
    chunk &&
    typeof chunk === "object" &&
    "byteLength" in chunk &&
    typeof (chunk as { byteLength: unknown }).byteLength === "number"
  ) {
    return (chunk as { byteLength: number }).byteLength;
  }
  if (chunk && typeof chunk === "object") return Object.keys(chunk).length;
  return 0;
}

function fakePaddleModules(options: {
  initialReady?: boolean;
  assets?: Array<{ id: number; bytes: number; sha256: string; url: string }>;
  failAsset?: number;
  onClean?: () => void;
}) {
  let installed = options.initialReady ?? false;
  const assets = options.assets ?? [
    {
      id: 0,
      bytes: 100_000,
      sha256: "a".repeat(64),
      url: "https://paddle.test/det.onnx",
    },
    {
      id: 1,
      bytes: 200_000,
      sha256: "b".repeat(64),
      url: "https://paddle.test/rec.onnx",
    },
  ];
  const staged = new Map<number, number>();
  return {
    isInstalled: () => installed,
    setInstalled: (value: boolean) => {
      installed = value;
    },
    modules: {
      "PaddleOcrNative.modelAssets": () => assets,
      "PaddleOcrNative.modelReady": async () => installed,
      "PaddleOcrNative.appendModelChunk": async (id: number, offset: number, chunk: Uint8Array) => {
        const expected = staged.get(id) ?? 0;
        if (offset !== expected) throw new Error("offset mismatch");
        staged.set(id, offset + chunkLength(chunk));
      },
      "PaddleOcrNative.finishModelAsset": async (id: number) => {
        const asset = assets.find((item) => item.id === id);
        if (!asset || id === options.failAsset || staged.get(id) !== asset.bytes) {
          throw new Error("hash mismatch");
        }
      },
      "PaddleOcrNative.publishModelDownload": async () => {
        installed = true;
        staged.clear();
      },
      "PaddleOcrNative.cleanModelDownload": async () => {
        staged.clear();
        options.onClean?.();
      },
    },
  };
}

/** The pinned PP-OCRv6 Small manifest the channel ships: 31.1 MB in three files. */
const PADDLE_PINNED_ASSETS = [
  {
    id: 0,
    bytes: 9_880_512,
    sha256: "d".repeat(64),
    url: "https://paddle.test/pp-ocrv6_small_det.onnx",
  },
  {
    id: 1,
    bytes: 21_159_378,
    sha256: "e".repeat(64),
    url: "https://paddle.test/pp-ocrv6_small_rec.onnx",
  },
  {
    id: 2,
    bytes: 74_947,
    sha256: "f".repeat(64),
    url: "https://paddle.test/ppocrv6_dict.txt",
  },
];

test("PaddleOCR settings: adds unconfigured on Windows, downloads with progress, cancels, retries, and enables automatically", async () => {
  // Default pinned manifest reports 31.1 MB offline with 0 requests on add/open.
  // The size line comes from the pinned manifest, not from the host binary.
  const pinnedApp = await open(APP_ENTRY, {
    ...viewport,
    platform: "windows",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelAssets": () => PADDLE_PINNED_ASSETS,
        "PaddleOcrNative.modelReady": async () => false,
      },
    },
  });
  await pinnedApp.waitFor("id:nav-integrations");
  await pinnedApp.press("id:nav-integrations");
  await pinnedApp.press("id:integrations-nav-ocr");
  await pinnedApp.waitFor("id:settings-ocr-add");
  await pinnedApp.press("id:settings-ocr-add");
  await pinnedApp.waitFor("id:settings-ocr-add-dialog");
  await pinnedApp.press("id:settings-ocr-option-paddle");
  await pinnedApp.waitFor("id:settings-ocr-detail-card");
  await pinnedApp.waitFor("id:settings-paddle-download");
  expect(pinnedApp.texts()).toContain("PP-OCRv6 Small");
  expect(pinnedApp.texts()).toContain("31.1 MB");
  expect(pinnedApp.requests()).toHaveLength(0);

  await pinnedApp.press("id:settings-ocr-breadcrumb-root");
  await pinnedApp.waitFor("id:settings-ocr-row-paddle");
  expect(pinnedApp.accessibility("id:settings-ocr-toggle-paddle")?.checked).toBe("false");
  expect(pinnedApp.enabled("id:settings-ocr-toggle-paddle")).toBe(false);
  expect(pinnedApp.requests()).toHaveLength(0);

  // Download progress, cancel, retry failure recovery, and first-save auto-enable.
  let cleanCount = 0;
  let recAttempt = 0;

  const fake = fakePaddleModules({
    initialReady: false,
    failAsset: 1,
    onClean: () => {
      cleanCount += 1;
    },
  });

  const app = await open(APP_ENTRY, {
    ...viewport,
    clock: {},
    platform: "windows",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": fake.modules,
    },
    network: {
      "GET https://paddle.test/det.onnx": () => ({
        status: 200,
        body: "a".repeat(100_000),
      }),
      "GET https://paddle.test/rec.onnx": () => {
        recAttempt += 1;
        return {
          status: 200,
          body: "b".repeat(200_000),
          delay: recAttempt === 1 ? 2_500 : 0,
        };
      },
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-option-paddle");
  await app.press("id:settings-ocr-option-paddle");
  await app.waitFor("id:settings-paddle-download");
  expect(app.texts()).toContain("0.3 MB");

  // Start transfer and observe the bordered status band: byte count and percent
  // above a thin bar, with Cancel in the trailing lane.
  await app.press("id:settings-paddle-download");
  await app.waitFor("id:settings-paddle-download-progress-bar");
  await app.waitFor("id:settings-paddle-cancel");
  await app.waitFor("id:settings-paddle-download-percent");
  await app.waitFor("id:settings-paddle-status");
  expect(app.texts()).toContain("0.1 / 0.3 MB");
  expect(app.texts()).toContain("33%");
  expect(app.shows("id:settings-paddle-model-size")).toBe(false);
  const statusLayout = app.layout("id:settings-paddle-status")!;
  const bytesLayout = app.layout("id:settings-paddle-download-progress")!;
  const percentLayout = app.layout("id:settings-paddle-download-percent")!;
  const barLayout = app.layout("id:settings-paddle-download-progress-bar")!;
  const cancelLayout = app.layout("id:settings-paddle-cancel")!;
  expect(bytesLayout.y + bytesLayout.height).toBeLessThanOrEqual(barLayout.y);
  expect(percentLayout.y + percentLayout.height).toBeLessThanOrEqual(barLayout.y);
  expect(percentLayout.x).toBeGreaterThanOrEqual(bytesLayout.x + bytesLayout.width);
  expect(barLayout.y).toBeGreaterThanOrEqual(statusLayout.y);
  expect(barLayout.y + barLayout.height).toBeLessThanOrEqual(statusLayout.y + statusLayout.height);
  expect(cancelLayout.x).toBeGreaterThanOrEqual(barLayout.x + barLayout.width);
  expect(cancelLayout.y).toBeGreaterThanOrEqual(statusLayout.y);
  expect(cancelLayout.y + cancelLayout.height).toBeLessThanOrEqual(
    statusLayout.y + statusLayout.height,
  );

  await app.press("id:settings-paddle-cancel");
  await app.waitFor("id:settings-paddle-download");
  expect(cleanCount).toBeGreaterThanOrEqual(1);

  // Trigger a failure (failAsset = 1), observe Retry.
  await app.press("id:settings-paddle-download");
  await app.waitFor("id:settings-paddle-download-error");
  await app.waitFor("id:settings-paddle-retry");
  expect(app.accessibility("id:settings-paddle-download-error")).toBeDefined();
});

test("PaddleOCR settings: retry recovery, re-add offline reuse, save error retry, cancel on leave, and repair keep disabled state", async () => {
  let cleanCount = 0;
  let shouldFailVerify = true;
  let installed = false;
  const staged = new Map<number, number>();
  const assets = [
    { id: 0, bytes: 100_000, sha256: "a".repeat(64), url: "https://paddle.test/det.onnx" },
    { id: 1, bytes: 200_000, sha256: "b".repeat(64), url: "https://paddle.test/rec.onnx" },
  ];

  // Retry after download error, re-add offline reuse, and repair keeping disabled state.
  const app = await open(APP_ENTRY, {
    ...viewport,
    platform: "windows",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelAssets": () => assets,
        "PaddleOcrNative.modelReady": async () => installed,
        "PaddleOcrNative.appendModelChunk": async (
          id: number,
          offset: number,
          chunk: Uint8Array,
        ) => {
          const expected = staged.get(id) ?? 0;
          if (offset !== expected) throw new Error("offset mismatch");
          staged.set(id, offset + chunkLength(chunk));
        },
        "PaddleOcrNative.finishModelAsset": async (id: number) => {
          const asset = assets.find((item) => item.id === id);
          if (!asset || (shouldFailVerify && id === 1) || staged.get(id) !== asset.bytes) {
            throw new Error("hash mismatch");
          }
        },
        "PaddleOcrNative.publishModelDownload": async () => {
          installed = true;
          staged.clear();
        },
        "PaddleOcrNative.cleanModelDownload": async () => {
          cleanCount += 1;
          staged.clear();
        },
      },
    },
    network: {
      "GET https://paddle.test/det.onnx": () => ({ status: 200, body: "a".repeat(100_000) }),
      "GET https://paddle.test/rec.onnx": () => ({ status: 200, body: "b".repeat(200_000) }),
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-option-paddle");
  await app.press("id:settings-ocr-option-paddle");
  await app.waitFor("id:settings-paddle-download");

  // First download fails SHA verification -> shows Retry; fixing verification and pressing Retry succeeds and enables.
  await app.press("id:settings-paddle-download");
  await app.waitFor("id:settings-paddle-retry");
  shouldFailVerify = false;
  await app.press("id:settings-paddle-retry");
  await app.waitFor("id:settings-paddle-ready-badge");
  await app.waitUntil(
    () =>
      JSON.parse(app.storage()[OCR_STORAGE_KEY] ?? "{}").channels?.paddle?.config?.modelRevision ===
      PADDLE_OCR_MODEL_REVISION,
  );
  const requestsAfterDownload = app.requests().length;

  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-row-paddle");
  expect(app.accessibility("id:settings-ocr-toggle-paddle")?.checked).toBe("true");

  // Remove and re-add: verified files still exist, so re-adding offers Use installed model offline.
  await pressWhenEnabled(app, "id:settings-ocr-remove-paddle");
  await app.waitFor("id:settings-ocr-remove-dialog");
  await app.press("id:settings-ocr-remove-confirm");
  await app.waitUntil(() => !app.shows("id:settings-ocr-row-paddle"));
  expect(installed).toBe(true);

  await app.press("id:settings-ocr-add");
  await app.waitFor("id:settings-ocr-option-paddle");
  await app.press("id:settings-ocr-option-paddle");
  await app.waitFor("id:settings-paddle-ready-badge");
  await app.waitFor("id:settings-paddle-use-installed");
  expect(app.requests().length).toBe(requestsAfterDownload);
  await app.press("id:settings-paddle-use-installed");
  await app.waitUntil(() => !app.shows("id:settings-paddle-use-installed"));
  expect(app.requests().length).toBe(requestsAfterDownload);

  // Back to list -> disable paddle -> corrupt installed files on disk -> reopen detail shows recovery copy; repair preserves disabled state!
  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-toggle-paddle");
  await app.press("id:settings-ocr-toggle-paddle");
  await app.waitUntil(
    () => JSON.parse(app.storage()[OCR_STORAGE_KEY]!).channels.paddle.enabled === false,
  );
  installed = false;
  await app.press("id:settings-ocr-open-paddle");
  await app.waitFor("id:settings-paddle-recovery");
  await app.waitFor("id:settings-paddle-download");
  await app.press("id:settings-paddle-download");
  await app.waitFor("id:settings-paddle-ready-badge");
  expect(installed).toBe(true);
  await app.press("id:settings-ocr-breadcrumb-root");
  await app.waitFor("id:settings-ocr-toggle-paddle");
  expect(app.accessibility("id:settings-ocr-toggle-paddle")?.checked).toBe("false");

  // Storage write failure right after verified download keeps files on disk and retries save without re-downloading.
  let failStorageOnce = true;
  let saveInstalled = false;
  const saveMem = new Map<string, string>([["settings.language", "en"]]);
  const saveFailApp = await open(APP_ENTRY, {
    ...viewport,
    platform: "windows",
    storage: { "settings.language": "en" },
    modules: {
      nsh: {
        "Storage.getItem": (key: string) => saveMem.get(key) ?? null,
        "Storage.setItem": (key: string, value: string) => {
          if (key === OCR_STORAGE_KEY && failStorageOnce && saveInstalled) {
            failStorageOnce = false;
            throw new Error("Simulated write failure");
          }
          saveMem.set(key, value);
        },
        "Storage.removeItem": (key: string) => {
          saveMem.delete(key);
        },
      },
      "langnext-native": {
        "PaddleOcrNative.modelAssets": () => assets,
        "PaddleOcrNative.modelReady": async () => saveInstalled,
        "PaddleOcrNative.appendModelChunk": async () => {},
        "PaddleOcrNative.finishModelAsset": async () => {},
        "PaddleOcrNative.publishModelDownload": async () => {
          saveInstalled = true;
        },
        "PaddleOcrNative.cleanModelDownload": async () => {},
      },
    },
    network: {
      "GET https://paddle.test/det.onnx": () => ({ status: 200, body: "a".repeat(100_000) }),
      "GET https://paddle.test/rec.onnx": () => ({ status: 200, body: "b".repeat(200_000) }),
    },
  });
  await saveFailApp.waitFor("id:nav-integrations");
  await saveFailApp.press("id:nav-integrations");
  await saveFailApp.press("id:integrations-nav-ocr");
  await saveFailApp.press("id:settings-ocr-add");
  await saveFailApp.waitFor("id:settings-ocr-option-paddle");
  await saveFailApp.press("id:settings-ocr-option-paddle");
  await saveFailApp.waitFor("id:settings-paddle-download");
  await saveFailApp.press("id:settings-paddle-download");
  await saveFailApp.waitFor("id:settings-ocr-error");
  await saveFailApp.waitFor("id:settings-paddle-ready-badge");
  await saveFailApp.waitFor("id:settings-paddle-use-installed");
  const saveRequestsAfterDownload = saveFailApp.requests().length;
  await saveFailApp.press("id:settings-paddle-use-installed");
  await saveFailApp.waitUntil(() => !saveFailApp.shows("id:settings-paddle-use-installed"));
  await saveFailApp.waitUntil(() => !saveFailApp.shows("id:settings-ocr-error"));
  expect(saveFailApp.requests().length).toBe(saveRequestsAfterDownload);
  expect(JSON.parse(saveMem.get(OCR_STORAGE_KEY)!).channels.paddle.config.modelRevision).toBe(
    PADDLE_OCR_MODEL_REVISION,
  );

  // Leaving detail view while a transfer is in progress cancels it and cleans staging.
  const blockedCleanBefore = cleanCount;
  installed = false;
  const leaveApp = await open(APP_ENTRY, {
    ...viewport,
    clock: {},
    platform: "windows",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelAssets": () => assets,
        "PaddleOcrNative.modelReady": async () => installed,
        "PaddleOcrNative.appendModelChunk": async () => {},
        "PaddleOcrNative.finishModelAsset": async () => {},
        "PaddleOcrNative.publishModelDownload": async () => {
          installed = true;
        },
        "PaddleOcrNative.cleanModelDownload": async () => {
          cleanCount += 1;
        },
      },
    },
    network: {
      "GET https://paddle.test/det.onnx": () => ({ status: 200, body: "a".repeat(100_000) }),
      "GET https://paddle.test/rec.onnx": () => ({
        status: 200,
        body: "b".repeat(200_000),
        delay: 2_500,
      }),
    },
  });
  await leaveApp.waitFor("id:nav-integrations");
  await leaveApp.press("id:nav-integrations");
  await leaveApp.press("id:integrations-nav-ocr");
  await leaveApp.press("id:settings-ocr-add");
  await leaveApp.waitFor("id:settings-ocr-option-paddle");
  await leaveApp.press("id:settings-ocr-option-paddle");
  await leaveApp.waitFor("id:settings-paddle-download");
  await leaveApp.press("id:settings-paddle-download");
  await leaveApp.waitFor("id:settings-paddle-cancel");
  await leaveApp.press("id:settings-ocr-breadcrumb-root");
  await leaveApp.waitUntil(() => cleanCount > blockedCleanBefore);
  expect(installed).toBe(false);
});

test("PaddleOCR settings: downloaded model offers open folder and remove download in the ready band", async () => {
  let installed = true;
  let folderOpens = true;
  let openFolderCalls = 0;
  let removeCalls = 0;
  const app = await open(APP_ENTRY, {
    ...viewport,
    platform: "windows",
    storage: {
      "settings.language": "en",
      [OCR_STORAGE_KEY]: JSON.stringify({
        version: 1,
        order: ["paddle"],
        channels: {
          paddle: {
            enabled: true,
            configured: true,
            config: { modelRevision: PADDLE_OCR_MODEL_REVISION },
            credentialRef: null,
          },
        },
      }),
    },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelAssets": () => PADDLE_PINNED_ASSETS,
        "PaddleOcrNative.modelReady": async () => installed,
        "PaddleOcrNative.openModelFolder": () => {
          openFolderCalls += 1;
          return folderOpens;
        },
        "PaddleOcrNative.removeModel": async () => {
          removeCalls += 1;
          installed = false;
        },
      },
    },
  });

  await app.waitFor("id:nav-integrations");
  await app.press("id:nav-integrations");
  await app.press("id:integrations-nav-ocr");
  await app.waitFor("id:settings-ocr-open-paddle");
  await app.press("id:settings-ocr-open-paddle");
  await app.waitFor("id:settings-paddle-ready-badge");
  await app.waitFor("id:settings-paddle-open-folder");
  await app.waitFor("id:settings-paddle-remove");
  await app.waitFor("id:settings-paddle-status");
  expect(app.texts()).toContain("PP-OCRv6 Small");
  expect(app.texts()).toContain("31.1 MB");
  expect(app.shows("id:settings-paddle-model-size")).toBe(true);

  // The ready band groups the badge and size on the left, with Open folder and
  // Remove download trailing at the right edge.
  const statusLayout = app.layout("id:settings-paddle-status")!;
  const badgeLayout = app.layout("id:settings-paddle-ready-badge")!;
  const sizeLayout = app.layout("id:settings-paddle-model-size")!;
  const openLayout = app.layout("id:settings-paddle-open-folder")!;
  const removeLayout = app.layout("id:settings-paddle-remove")!;
  for (const layout of [badgeLayout, sizeLayout, openLayout, removeLayout]) {
    expect(layout.y).toBeGreaterThanOrEqual(statusLayout.y);
    expect(layout.y + layout.height).toBeLessThanOrEqual(statusLayout.y + statusLayout.height);
  }
  expect(sizeLayout.x).toBeGreaterThanOrEqual(badgeLayout.x + badgeLayout.width);
  expect(openLayout.x).toBeGreaterThanOrEqual(sizeLayout.x + sizeLayout.width);
  expect(removeLayout.x).toBeGreaterThanOrEqual(openLayout.x + openLayout.width);

  await app.press("id:settings-paddle-open-folder");
  await app.waitUntil(() => openFolderCalls === 1);
  folderOpens = false;
  await app.press("id:settings-paddle-open-folder");
  await app.waitUntil(() => app.texts().includes("Could not open the model folder."));

  // Removing asks for confirmation, deletes the download, and leaves the channel unconfigured.
  await app.press("id:settings-paddle-remove");
  await app.waitFor("id:settings-paddle-remove-dialog");
  await app.press("id:settings-paddle-remove-confirm");
  await app.waitUntil(() => removeCalls === 1);
  await app.waitFor("id:settings-paddle-download");
  expect(app.shows("id:settings-paddle-status")).toBe(false);
  expect(app.shows("id:settings-paddle-ready-badge")).toBe(false);
  expect(app.shows("id:settings-paddle-open-folder")).toBe(false);
  expect(app.shows("id:settings-paddle-remove")).toBe(false);
  const stored = JSON.parse(app.storage()[OCR_STORAGE_KEY]!);
  expect(stored.channels.paddle.config.modelRevision).toBeNull();
  expect(stored.channels.paddle.configured).toBe(false);
  expect(stored.channels.paddle.enabled).toBe(false);
});

test("PaddleOCR settings: hides download where ONNX Runtime is missing and localizes copy in zh-CN", async () => {
  // A host without ONNX Runtime has to say why instead of offering the download.
  const unsupported = await open(APP_ENTRY, {
    ...viewport,
    platform: "macos",
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.runtimeAvailable": () => false,
        "PaddleOcrNative.modelAssets": () => PADDLE_PINNED_ASSETS,
        "PaddleOcrNative.modelReady": async () => false,
      },
    },
  });
  await unsupported.waitFor("id:nav-integrations");
  await unsupported.press("id:nav-integrations");
  await unsupported.press("id:integrations-nav-ocr");
  await unsupported.press("id:settings-ocr-add");
  await unsupported.waitFor("id:settings-ocr-option-paddle");
  await unsupported.press("id:settings-ocr-option-paddle");
  await unsupported.waitFor("id:settings-ocr-detail-card");
  await unsupported.waitFor("id:settings-paddle-unsupported");
  expect(unsupported.shows("id:settings-paddle-download")).toBe(false);
  expect(unsupported.texts()).toContain("On-device recognition needs Windows or macOS.");

  const zhApp = await open(APP_ENTRY, {
    ...viewport,
    platform: "windows",
    storage: {
      "settings.language": "zh-CN",
      [OCR_STORAGE_KEY]: JSON.stringify({
        version: 1,
        order: ["paddle"],
        channels: {
          paddle: {
            enabled: false,
            configured: false,
            config: { modelRevision: null },
            credentialRef: null,
          },
        },
      }),
    },
    modules: {
      "langnext-native": {
        "PaddleOcrNative.modelAssets": () => PADDLE_PINNED_ASSETS,
        "PaddleOcrNative.modelReady": async () => false,
      },
    },
  });
  await zhApp.waitFor("id:nav-integrations");
  await zhApp.press("id:nav-integrations");
  await zhApp.press("id:integrations-nav-ocr");
  await zhApp.waitFor("id:settings-ocr-open-paddle");
  await zhApp.press("id:settings-ocr-open-paddle");
  await zhApp.waitFor("id:settings-paddle-download");
  expect(zhApp.texts()).toContain("下载模型");
  expect(zhApp.texts()).toContain("PP-OCRv6 Small");
  expect(zhApp.texts()).toContain("31.1 MB");
});

test("PaddleOCR desktop: renders detail panel cleanly in light and dark appearance", async () => {
  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  for (const theme of ["light", "dark"] as const) {
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: {
        "settings.language": "en",
        "settings.appearance": theme,
        [OCR_STORAGE_KEY]: JSON.stringify({
          version: 1,
          order: ["paddle"],
          channels: {
            paddle: {
              enabled: false,
              configured: false,
              config: { modelRevision: null },
              credentialRef: null,
            },
          },
        }),
      },
      modules: {
        "langnext-native": {
          "PaddleOcrNative.modelAssets": () => PADDLE_PINNED_ASSETS,
          "PaddleOcrNative.modelReady": async () => false,
        },
      },
    });
    await app.waitFor("id:nav-integrations");
    await app.press("id:nav-integrations");
    await app.press("id:integrations-nav-ocr");
    await app.waitFor("id:settings-ocr-open-paddle");
    await app.press("id:settings-ocr-open-paddle");
    await app.waitFor("id:settings-ocr-detail-card");
    await app.waitUntil(
      () =>
        app.shows("id:settings-paddle-download") ||
        app.shows("id:settings-paddle-use-installed") ||
        app.shows("id:settings-paddle-unsupported"),
    );
    expect(app.texts()).toContain("PP-OCRv6 Small");
    expect(app.texts()).toContain("31.1 MB");
    if (screenshotDir) {
      await app.screenshot(`${screenshotDir}/paddle-ocr-${theme}.png`);
    }
  }
});
