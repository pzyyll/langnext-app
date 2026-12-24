import { Storage } from "nsh";
import { expect, open, test } from "nsh/test";
import { ConfigurationJournalNative, type HistorySnapshot } from "langnext-native";
import { removeRecovery } from "../../../src/platform/configuration-crypto";
import { asConfigurationBytes } from "../../../src/platform/configuration-files";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { encodePayload } from "../../../src/features/configuration/payload";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import {
  credentialStorageKey as providerCredentialStorageKey,
  getSavedChannelCredential,
  loadModelsState,
} from "../../../src/features/models/store";
import { PRESETS_STORAGE_KEY, presetsStore } from "../../../src/features/presets/store";
import { OCR_CHANNELS_STORAGE_KEY, ocrChannels } from "../../../src/features/ocr/store";

const APP_ENTRY = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };
const encoder = new TextEncoder();

initializeIntegrations();

async function cleanupJournal(): Promise<void> {
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (record !== null) {
    await ConfigurationJournalNative.clearConfigurationJournal(record.transactionId);
    try {
      await removeRecovery(record.transactionId);
    } catch {
      // test cleanup
    }
  }
}

async function defaultConfiguration() {
  const defaults = await readConfiguration({ getItem: async () => null }, getIntegrationRegistry());
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) throw new Error("default configuration must be valid");
  return defaults.value;
}

function backupBytes(payload: string): Uint8Array {
  return encoder.encode(payload);
}

test("settings backup: consolidates navigation, shows cloud sync, and exports a scoped JSON backup", async () => {
  await cleanupJournal();
  const saved: { kind: string; name: string; bytes: Uint8Array }[] = [];
  const history: HistorySnapshot = {
    id: crypto.randomUUID(),
    sourceText: "Export this source",
    results: [
      {
        position: 0,
        presetName: "Preset",
        sourceLanguage: "en",
        targetLanguage: "zh",
        text: "译文",
      },
    ],
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "ConfigurationFilesNative.saveConfigurationFile": (
          kind: string,
          name: string,
          bytes: Uint8Array,
        ) => {
          saved.push({ kind, name, bytes });
          return { status: "saved" };
        },
        "TranslationHistoryNative.listRecent": () => [
          { id: history.id, preview: "Export this source" },
        ],
        "TranslationHistoryNative.readMany": (ids: string[]) =>
          ids.includes(history.id) ? [history] : [],
      },
    },
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    expect(app.shows("id:settings-nav-backup")).toBe(true);
    expect(app.shows("id:settings-nav-transfer")).toBe(false);
    expect(app.shows("id:settings-nav-sync")).toBe(false);
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-data-card");
    await app.waitFor("id:settings-sync-card");
    expect(app.shows("id:settings-backup-export")).toBe(true);
    expect(app.shows("id:settings-backup-import")).toBe(true);
    expect(app.accessibility("id:settings-backup-options-toggle")?.expanded).toBe(false);
    expect(app.shows("id:settings-backup-include-credentials")).toBe(false);
    expect(app.shows("id:settings-backup-include-history")).toBe(false);
    expect(app.texts()).toContain("Backup data");
    expect(app.texts()).toContain("Cloud sync");
    expect(app.texts()).toContain("Includes");
    expect(app.texts()).toContain("All on");

    await app.press("id:settings-backup-options-toggle");
    await app.waitFor("id:settings-backup-include-credentials");
    await app.waitFor("id:settings-backup-include-history");
    expect(app.accessibility("id:settings-backup-options-toggle")?.expanded).toBe(true);
    expect(app.accessibility("id:settings-backup-include-credentials")?.checked).toBe("true");
    expect(app.accessibility("id:settings-backup-include-history")?.checked).toBe("true");

    await app.press("id:settings-backup-export");
    await app.waitFor("id:settings-backup-export-dialog");
    const summary = app.texts().join(" ");
    expect(summary).toContain("API keys and credentials");
    expect(summary).toContain("Quick Translate history (all)");
    expect(app.shows("id:settings-backup-export-credentials-warning")).toBe(true);

    await app.press("id:settings-backup-export-confirm");
    await app.waitFor("id:settings-backup-notice");
    expect(app.texts().join(" ")).toContain("Configuration backup exported.");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.kind).toBe("json");
    expect(saved[0]!.name).toBe("langnext-backup.json");
    expect(asConfigurationBytes(saved[0]!.bytes)?.byteLength).toBeGreaterThan(100);
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: options start collapsed and on, summarize changes, and persist scope selections across page switches and relaunch", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-data-card");

    const toggle = "id:settings-backup-options-toggle";
    const credentials = "id:settings-backup-include-credentials";
    const history = "id:settings-backup-include-history";
    const texts = () => app.texts().join(" ");
    expect(app.accessibility(toggle)?.expanded).toBe(false);
    expect(app.shows(credentials)).toBe(false);
    expect(app.shows(history)).toBe(false);
    expect(texts()).toContain("All on");

    await app.press(toggle);
    await app.waitFor(credentials);
    await app.waitFor(history);
    expect(app.accessibility(toggle)?.expanded).toBe(true);
    expect(app.accessibility(credentials)?.checked).toBe("true");
    expect(app.accessibility(history)?.checked).toBe("true");

    await app.press(credentials);
    expect(app.accessibility(credentials)?.checked).toBe("false");
    expect(texts()).toContain("1 of 2 on");
    await app.press(history);
    expect(app.accessibility(history)?.checked).toBe("false");
    expect(texts()).toContain("All off");
    await app.waitUntil(
      () =>
        app.storage()["settings.backup.includeCredentials"] === "false" &&
        app.storage()["settings.backup.includeHistory"] === "false",
    );

    await app.press(history);
    expect(texts()).toContain("1 of 2 on");
    await app.waitUntil(
      () =>
        app.storage()["settings.backup.includeCredentials"] === "false" &&
        app.storage()["settings.backup.includeHistory"] === "true",
    );

    await app.press("id:settings-nav-general");
    await app.waitFor("id:settings-general-card");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-data-card");
    expect(app.accessibility(toggle)?.expanded).toBe(false);
    expect(app.shows(credentials)).toBe(false);
    expect(texts()).toContain("1 of 2 on");
    await app.press(toggle);
    await app.waitFor(credentials);
    expect(app.accessibility(credentials)?.checked).toBe("false");
    expect(app.accessibility(history)?.checked).toBe("true");

    const reopened = await open(APP_ENTRY, {
      ...viewport,
      storage: app.storage(),
    });
    await reopened.press("id:nav-settings");
    await reopened.waitFor("id:settings-page");
    await reopened.press("id:settings-nav-backup");
    await reopened.waitFor("id:settings-backup-data-card");
    expect(reopened.accessibility(toggle)?.expanded).toBe(false);
    expect(reopened.texts().join(" ")).toContain("1 of 2 on");
    await reopened.press(toggle);
    await reopened.waitFor(credentials);
    expect(reopened.accessibility(credentials)?.checked).toBe("false");
    expect(reopened.accessibility(history)?.checked).toBe("true");
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: credential changes require separate consent and never display secret values", async () => {
  await cleanupJournal();
  const defaults = await defaultConfiguration();
  const next = JSON.parse(JSON.stringify(defaults)) as typeof defaults;
  next.models.providers.push({
    id: "ch-local",
    presetId: "openai",
    displayName: "Local model",
    defaultApi: "openai-completions",
    baseUrl: "https://api.example.test/v1",
    enabled: true,
  });
  const credentials = [{ kind: "provider" as const, id: "ch-local", key: "sk-ui-secret" }];
  const bytes = backupBytes(encodePayload(next, credentials));
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.json",
        bytes,
      }),
    },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules,
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");
    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    expect(app.shows("id:settings-backup-import-credential-counts")).toBe(true);
    expect(app.texts().join(" ")).not.toContain("sk-ui-secret");
    let disabled = false;
    try {
      await app.press("id:settings-backup-import-confirm");
    } catch {
      disabled = true;
    }
    expect(disabled).toBe(true);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await app.press("id:settings-backup-import-credential-consent");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: a setting edited after staging makes restart show review required without writes", async () => {
  await cleanupJournal();
  const next = JSON.parse(JSON.stringify(await defaultConfiguration())) as Awaited<
    ReturnType<typeof defaultConfiguration>
  >;
  next.general.language = "zh-CN";
  const bytes = backupBytes(encodePayload(next));
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.json",
        bytes,
      }),
    },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules,
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");
    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");
    const staleStorage = app.storage();
    staleStorage["settings.language"] = "zh-CN";
    const reopened = await open(APP_ENTRY, { ...viewport, storage: staleStorage, modules });
    await reopened.waitFor("id:startup-error");
    expect(reopened.texts().join(" ")).toContain("no longer matches the current settings");
    expect(reopened.shows("id:document-translation-page")).toBe(false);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");

    await reopened.press("role:button[Exit]");
    expect(reopened.quit()).toBe(true);

    const second = await open(APP_ENTRY, { ...viewport, storage: reopened.storage(), modules });
    await second.waitFor("id:startup-error");
    expect(second.shows("role:button[Cancel pending change]")).toBe(true);
    await second.press("role:button[Cancel pending change]");
    await second.waitUntil(() => !second.shows("role:button[Cancel pending change]"));
    expect(second.texts().join(" ")).toContain("current settings");
    expect(second.texts().join(" ")).toContain("restart");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await second.press("role:button[Exit]");
    expect(second.quit()).toBe(true);

    const recoveredOnce = await open(APP_ENTRY, {
      ...viewport,
      storage: second.storage(),
      modules,
    });
    await recoveredOnce.waitFor("id:document-translation-page");
    expect(recoveredOnce.storage()["settings.language"]).toBe("zh-CN");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    const recoveredTwice = await open(APP_ENTRY, {
      ...viewport,
      storage: recoveredOnce.storage(),
      modules,
    });
    await recoveredTwice.waitFor("id:document-translation-page");
    expect(recoveredTwice.storage()["settings.language"]).toBe("zh-CN");
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: staged import applies once on relaunch", async () => {
  await cleanupJournal();
  const next = JSON.parse(JSON.stringify(await defaultConfiguration())) as Awaited<
    ReturnType<typeof defaultConfiguration>
  >;
  next.general.language = "zh-CN";
  const bytes = backupBytes(encodePayload(next));
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.json",
        bytes,
      }),
    },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules,
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");
    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");
    expect(app.storage()["settings.language"]).toBe("en");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");

    const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage(), modules });
    expect(reopened.storage()["settings.language"]).toBe("zh-CN");
    expect(reopened.texts()).toContain("文档翻译");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("committed");
    const second = await open(APP_ENTRY, { ...viewport, storage: reopened.storage(), modules });
    expect(second.storage()["settings.language"]).toBe("zh-CN");
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: pending prepared import can be cancelled before restart", async () => {
  await cleanupJournal();
  const next = JSON.parse(JSON.stringify(await defaultConfiguration())) as Awaited<
    ReturnType<typeof defaultConfiguration>
  >;
  next.general.language = "zh-CN";
  const bytes = backupBytes(encodePayload(next));
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.json",
        bytes,
      }),
    },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules,
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");
    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");
    await app.press("id:settings-backup-cancel-pending");
    await app.waitUntil(() => !app.shows("id:settings-backup-pending"));
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage(), modules });
    expect(reopened.storage()["settings.language"]).toBe("en");
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: cancel leaves the journal untouched and a second attempt confirms a staged replacement", async () => {
  await cleanupJournal();
  const defaults = await defaultConfiguration();
  const bytes = backupBytes(encodePayload(defaults));
  let picks = 0;
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "ConfigurationFilesNative.pickConfigurationFile": () => {
          picks += 1;
          return { status: "read", name: "config.json", bytes };
        },
      },
    },
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");

    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    expect(picks).toBe(1);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await app.press("role:button[Cancel]");
    await app.waitUntil(() => !app.shows("id:settings-backup-import-preview-counts"));
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    expect(picks).toBe(2);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: plain import removing a keyed provider or changing its endpoint requires consent and cancel leaves state intact", async () => {
  await cleanupJournal();
  const registry = getIntegrationRegistry();
  const initialStorage: Record<string, string> = {
    "settings.language": "en",
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "ch-local",
        presetId: "openai",
        displayName: "Local model",
        defaultApi: "openai-completions",
        baseUrl: "https://api.example.test/v1",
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
    [providerCredentialStorageKey("ch-local")]: "sk-local-secret",
  };
  const current = await readConfiguration(
    { getItem: async (k) => initialStorage[k] ?? null },
    registry,
  );
  expect(current.ok).toBe(true);
  if (!current.ok) return;

  const removedProvider = JSON.parse(JSON.stringify(current.value)) as typeof current.value;
  removedProvider.models.providers = [];
  const changedEndpoint = JSON.parse(JSON.stringify(current.value)) as typeof current.value;
  changedEndpoint.models.providers[0]!.baseUrl = "https://other.example.test/v1";
  let fileBytes = encoder.encode(encodePayload(removedProvider));

  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: initialStorage,
    modules: {
      "langnext-native": {
        "ConfigurationFilesNative.pickConfigurationFile": () => ({
          status: "read",
          name: "config.json",
          bytes: fileBytes,
        }),
      },
    },
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");

    for (const payloadBytes of [
      encoder.encode(encodePayload(removedProvider)),
      encoder.encode(encodePayload(changedEndpoint)),
    ]) {
      fileBytes = payloadBytes;
      await app.press("id:settings-backup-import");
      await app.press("id:settings-backup-import-choose");
      await app.waitFor("id:settings-backup-import-preview-counts");

      expect(app.shows("id:settings-backup-import-credential-counts")).toBe(true);
      expect(app.texts().join(" ")).toContain("1 removals");
      expect(app.shows("id:settings-backup-import-credential-destinations")).toBe(true);
      expect(app.texts().join(" ")).toContain("Local model");
      expect(app.texts().join(" ")).not.toContain("sk-local-secret");
      expect(app.shows("id:settings-backup-import-credential-consent")).toBe(true);

      let disabled = false;
      try {
        await app.press("id:settings-backup-import-confirm");
      } catch {
        disabled = true;
      }
      expect(disabled).toBe(true);

      await app.press("role:button[Cancel]");
      await app.waitUntil(() => !app.shows("id:settings-backup-import-preview-counts"));
      expect(app.storage()).toEqual(initialStorage);
      expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    }
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: credential previews match no-op, [] clear, explicit replacement and post-restart owner readers", async () => {
  await cleanupJournal();
  await Storage.clear();
  const registry = getIntegrationRegistry();
  const initialStorage: Record<string, string> = {
    "settings.language": "en",
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "ch-keep",
        presetId: "openai",
        displayName: "Keep Provider",
        defaultApi: "openai-completions",
        baseUrl: "https://keep.example.test/v1",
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
      {
        id: "ch-rotate",
        presetId: "openai",
        displayName: "Rotate Provider",
        defaultApi: "openai-completions",
        baseUrl: "https://rotate.example.test/v1",
        hasCredential: true,
        enabled: true,
        sortOrder: 1,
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
          id: "p-dlx",
          name: "DeepLX Preset",
          enabled: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          engine: {
            kind: "deeplx",
            endpointUrl: "https://dlx.example.test/translate",
            credentialRef: "ref-dlx",
          },
        },
      ],
    }),
    [OCR_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["baidu"],
      channels: {
        baidu: {
          enabled: true,
          configured: true,
          config: { operation: "general" },
          credentialRef: "ref-baidu",
        },
      },
    }),
    [providerCredentialStorageKey("ch-keep")]: "sk-keep-secret",
    [providerCredentialStorageKey("ch-rotate")]: "sk-rotate-old",
    "presets.v1.deeplxTokens.ref-dlx": "dlx-old-token",
    "secret.ocr.ref-baidu": JSON.stringify({ apiKey: "baidu-k", secretKey: "baidu-s" }),
  };
  const current = await readConfiguration(
    { getItem: async (k) => initialStorage[k] ?? null },
    registry,
  );
  expect(current.ok).toBe(true);
  if (!current.ok) return;

  const noOpEncryptedBytes = backupBytes(
    encodePayload(current.value, [
      { kind: "provider", id: "ch-keep", key: "sk-keep-secret" },
      { kind: "provider", id: "ch-rotate", key: "sk-rotate-old" },
      { kind: "preset", id: "p-dlx", engine: "deeplx", value: "dlx-old-token" },
      {
        kind: "channel",
        capability: "ocr",
        id: "baidu",
        fields: { apiKey: "baidu-k", secretKey: "baidu-s" },
      },
    ]),
  );
  const emptyListBytes = backupBytes(encodePayload(current.value, []));

  const nextReplaced = JSON.parse(JSON.stringify(current.value)) as typeof current.value;
  nextReplaced.presets.items[0]!.engine = {
    kind: "deeplx",
    endpointUrl: "https://dlx2.example.test/translate",
  };
  const replacementEncryptedBytes = backupBytes(
    encodePayload(nextReplaced, [
      { kind: "provider", id: "ch-keep", key: "sk-keep-secret" },
      { kind: "preset", id: "p-dlx", engine: "deeplx", value: "dlx-new-token" },
      {
        kind: "channel",
        capability: "ocr",
        id: "baidu",
        fields: { apiKey: "baidu-k", secretKey: "baidu-s" },
      },
    ]),
  );

  let pickedName = "noop.json";
  let pickedBytes = noOpEncryptedBytes;
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: pickedName,
        bytes: pickedBytes,
      }),
    },
  };
  const app = await open(APP_ENTRY, { ...viewport, storage: initialStorage, modules });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");

    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    expect(app.shows("id:settings-backup-import-credential-counts")).toBe(false);
    expect(app.shows("id:settings-backup-import-credential-consent")).toBe(false);
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");
    await app.press("id:settings-backup-cancel-pending");
    await app.waitUntil(() => !app.shows("id:settings-backup-pending"));

    pickedName = "clear.json";
    pickedBytes = emptyListBytes;
    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    expect(app.shows("id:settings-backup-import-credential-counts")).toBe(true);
    expect(app.texts().join(" ")).toContain("4 removals, 0 missing");
    expect(app.shows("id:settings-backup-import-credential-consent")).toBe(true);
    await app.press("role:button[Cancel]");
    await app.waitUntil(() => !app.shows("id:settings-backup-import-preview-counts"));

    pickedName = "replace.json";
    pickedBytes = replacementEncryptedBytes;
    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    expect(app.texts().join(" ")).toContain("1 replacements, 1 removals, 0 missing");
    expect(app.texts().join(" ")).toContain("DeepLX Preset");
    expect(app.texts().join(" ")).toContain("Rotate Provider");
    expect(app.texts().join(" ")).not.toContain("dlx-new-token");
    expect(app.texts().join(" ")).not.toContain("sk-keep-secret");
    await app.press("id:settings-backup-import-credential-consent");
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");

    const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage(), modules });
    await reopened.waitFor("id:document-translation-page");
    const finalStorage = reopened.storage();
    for (const [key, value] of Object.entries(finalStorage)) {
      await Storage.setItem(key, value);
    }
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();
    expect(await getSavedChannelCredential("ch-keep")).toBe("sk-keep-secret");
    expect(await getSavedChannelCredential("ch-rotate")).toBeNull();
    const updatedPreset = presetsStore.records().find((item) => item.id === "p-dlx");
    expect(updatedPreset?.engine.kind).toBe("deeplx");
    if (updatedPreset?.engine.kind === "deeplx") {
      expect(updatedPreset.engine.endpointUrl).toBe("https://dlx2.example.test/translate");
      expect(await presetsStore.readDeepLXToken(updatedPreset.engine.credentialRef)).toBe(
        "dlx-new-token",
      );
    }
    expect(
      await ocrChannels.readCredential(ocrChannels.binding("baidu")?.credentialRef ?? null),
    ).toEqual({
      apiKey: "baidu-k",
      secretKey: "baidu-s",
    });
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("settings backup: imports all packaged history together with a staged configuration replacement", async () => {
  await cleanupJournal();
  const next = JSON.parse(JSON.stringify(await defaultConfiguration())) as Awaited<
    ReturnType<typeof defaultConfiguration>
  >;
  next.general.language = "zh-CN";
  const action: HistorySnapshot = {
    id: crypto.randomUUID(),
    sourceText: "Imported source",
    results: [
      {
        position: 0,
        presetName: "Preset",
        sourceLanguage: "en",
        targetLanguage: "zh",
        text: "导入译文",
      },
    ],
  };
  const bytes = backupBytes(encodePayload(next, undefined, [action]));
  let applied: HistorySnapshot[] = [];
  let appliedDigest = "";
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "langnext-backup.json",
        bytes,
      }),
      "TranslationHistoryNative.previewHistoryMerge": (actions: HistorySnapshot[]) => ({
        digest: "history-digest",
        addedIds: actions.map((item) => item.id),
        identicalIds: [],
        conflictIds: [],
        displaced: [],
        localCount: 0,
        retention: 30,
      }),
      "TranslationHistoryNative.applyHistoryMerge": (
        actions: HistorySnapshot[],
        digest: string,
        _acceptConflicts: boolean,
        _acceptDisplacement: boolean,
      ) => {
        applied = actions;
        appliedDigest = digest;
        return {
          digest,
          addedCount: actions.length,
          identicalCount: 0,
          conflictCount: 0,
          displacedCount: 0,
        };
      },
    },
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules,
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-import");
    await app.press("id:settings-backup-import");
    await app.press("id:settings-backup-import-choose");

    await app.waitFor("id:settings-backup-import-preview-counts");
    expect(app.texts().join(" ")).toContain("Quick Translate history (all)");
    expect(app.shows("id:settings-backup-import-history-counts")).toBe(true);
    expect(app.texts().join(" ")).toContain("Quick Translate history: 1 added");
    expect(app.shows("id:settings-backup-import-credential-consent")).toBe(false);
    await app.press("id:settings-backup-import-confirm");
    await app.waitFor("id:settings-backup-pending");
    await app.waitFor("id:settings-backup-history-result");
    expect(app.texts().join(" ")).toContain("Quick Translate history merged: 1 added");
    expect(applied.map((item) => item.id)).toEqual([action.id]);
    expect(appliedDigest).toBe("history-digest");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");
  } finally {
    await cleanupJournal();
  }
});

test("settings backup: reports unsupported integration channels clearly on export failure", async () => {
  await cleanupJournal();
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: {
      "settings.language": "en",
      "integrations.dictionary.v1": JSON.stringify({
        version: 1,
        order: ["unknown-dictionary"],
        channels: {
          "unknown-dictionary": {
            enabled: true,
            configured: true,
            config: {},
            credentialRef: null,
          },
        },
      }),
    },
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-backup-export");
    await app.press("id:settings-backup-export");
    await app.waitFor("id:settings-backup-export-dialog");
    await app.press("id:settings-backup-export-confirm");
    await app.waitFor("id:settings-backup-export-error");
    expect(app.texts().join(" ")).toContain(
      "The backup or current configuration includes an unsupported setting or channel.",
    );
  } finally {
    await cleanupJournal();
  }
});
