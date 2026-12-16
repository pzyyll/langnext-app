import { Storage } from "nsh";
import { expect, open, test } from "nsh/test";
import { ConfigurationJournalNative } from "langnext-native";
import { removeRecovery, sealFile } from "../../../src/platform/configuration-crypto";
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

test("settings transfer section: opens from the rail and shows configuration transfer actions", async () => {
  await cleanupJournal();
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    expect(app.shows("id:settings-nav-transfer")).toBe(true);
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-config-card");
    expect(app.shows("id:settings-transfer-export-config")).toBe(true);
    expect(app.shows("id:settings-transfer-import-config")).toBe(true);
    expect(app.shows("id:settings-transfer-undo")).toBe(true);
    expect(app.texts()).toContain("Configuration transfer");
    await app.press("id:settings-transfer-export-config");
    expect(app.shows("id:settings-transfer-export-password")).toBe(true);
    expect(app.shows("id:settings-transfer-export-credentials")).toBe(true);
  } finally {
    await cleanupJournal();
  }
});

test("settings transfer section: credential changes require separate consent and never display secret values", async () => {
  await cleanupJournal();
  const defaults = await readConfiguration({ getItem: async () => null }, getIntegrationRegistry());
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;
  const next = JSON.parse(JSON.stringify(defaults.value)) as typeof defaults.value;
  next.models.providers.push({
    id: "ch-local",
    presetId: "openai",
    displayName: "Local model",
    defaultApi: "openai-completions",
    baseUrl: "https://api.example.test/v1",
    enabled: true,
  });
  const credentials = [{ kind: "provider" as const, id: "ch-local", key: "sk-ui-secret" }];
  const bytes = new TextEncoder().encode(
    await sealFile(
      "file",
      "ui-test-password",
      new TextEncoder().encode(encodePayload(next, credentials)),
    ),
  );
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.langnext",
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
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-import-config");
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    expect(app.shows("id:settings-transfer-credential-counts")).toBe(true);
    expect(app.texts().join(" ")).not.toContain("sk-ui-secret");
    let disabled = false;
    try {
      await app.press("id:settings-transfer-import-confirm");
    } catch {
      disabled = true;
    }
    expect(disabled).toBe(true);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await app.press("id:settings-transfer-credential-consent");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await app.press("id:settings-transfer-import-confirm");
    await app.waitFor("id:settings-transfer-pending");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");
  } finally {
    await cleanupJournal();
  }
});

test("settings transfer section: a setting edited after staging makes restart show review required without writes", async () => {
  await cleanupJournal();
  const defaults = await readConfiguration({ getItem: async () => null }, getIntegrationRegistry());
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;
  const next = JSON.parse(JSON.stringify(defaults.value)) as typeof defaults.value;
  next.general.language = "zh-CN";
  const bytes = new TextEncoder().encode(
    await sealFile("file", "ui-test-password", new TextEncoder().encode(encodePayload(next))),
  );
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.langnext",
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
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-import-config");
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    await app.press("id:settings-transfer-import-confirm");
    await app.waitFor("id:settings-transfer-pending");
    const staleStorage = app.storage();
    staleStorage["settings.language"] = "zh-CN";
    const reopened = await open(APP_ENTRY, { ...viewport, storage: staleStorage, modules });
    await reopened.waitFor("id:startup-error");
    expect(reopened.texts().join(" ")).toContain("no longer matches the current settings");
    expect(reopened.shows("id:document-translation-page")).toBe(false);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");

    // Exit alone retains the sealed proposal so the next launch still blocks safely.
    await reopened.press("role:button[Exit]");
    expect(reopened.quit()).toBe(true);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");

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
    expect(recoveredOnce.texts()).toContain("文档翻译");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    const recoveredTwice = await open(APP_ENTRY, {
      ...viewport,
      storage: recoveredOnce.storage(),
      modules,
    });
    await recoveredTwice.waitFor("id:document-translation-page");
    expect(recoveredTwice.storage()["settings.language"]).toBe("zh-CN");
    expect(recoveredTwice.texts()).toContain("文档翻译");
  } finally {
    await cleanupJournal();
  }
});

test("settings transfer section: staged import applies once on relaunch and reports a stale restart", async () => {
  await cleanupJournal();
  const defaults = await readConfiguration({ getItem: async () => null }, getIntegrationRegistry());
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;
  const next = JSON.parse(JSON.stringify(defaults.value)) as typeof defaults.value;
  next.general.language = "zh-CN";
  const bytes = new TextEncoder().encode(
    await sealFile("file", "ui-test-password", new TextEncoder().encode(encodePayload(next))),
  );
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.langnext",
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
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-import-config");
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    await app.press("id:settings-transfer-import-confirm");
    await app.waitFor("id:settings-transfer-pending");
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

test("settings transfer section: pending prepared import can be cancelled before restart", async () => {
  await cleanupJournal();
  const defaults = await readConfiguration({ getItem: async () => null }, getIntegrationRegistry());
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;
  const next = JSON.parse(JSON.stringify(defaults.value)) as typeof defaults.value;
  next.general.language = "zh-CN";
  const bytes = new TextEncoder().encode(
    await sealFile("file", "ui-test-password", new TextEncoder().encode(encodePayload(next))),
  );
  const modules = {
    "langnext-native": {
      "ConfigurationFilesNative.pickConfigurationFile": () => ({
        status: "read",
        name: "config.langnext",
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
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-import-config");
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    await app.press("id:settings-transfer-import-confirm");
    await app.waitFor("id:settings-transfer-pending");
    await app.press("id:settings-transfer-cancel-pending");
    await app.waitUntil(() => !app.shows("id:settings-transfer-pending"));
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    const reopened = await open(APP_ENTRY, { ...viewport, storage: app.storage(), modules });
    expect(reopened.storage()["settings.language"]).toBe("en");
  } finally {
    await cleanupJournal();
  }
});

test("settings transfer section: shows a separate Quick Translate history card with export and merge actions", async () => {
  await cleanupJournal();
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-history-card");
    expect(app.shows("id:settings-transfer-history-export")).toBe(true);
    expect(app.shows("id:settings-transfer-history-import")).toBe(true);
    expect(app.texts()).toContain("Quick Translate history");
    expect(app.texts().join(" ")).toContain("cannot be undone by configuration undo");
    await app.press("id:settings-transfer-history-import");
    expect(app.shows("id:settings-transfer-history-import-password")).toBe(true);
  } finally {
    await cleanupJournal();
  }
});

test("settings transfer section: cancel leaves the journal untouched and a second attempt confirms a staged replacement", async () => {
  await cleanupJournal();
  const defaults = await readConfiguration({ getItem: async () => null }, getIntegrationRegistry());
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;
  const bytes = new TextEncoder().encode(
    await sealFile(
      "file",
      "ui-test-password",
      new TextEncoder().encode(encodePayload(defaults.value)),
    ),
  );
  let picks = 0;
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "ConfigurationFilesNative.pickConfigurationFile": () => {
          picks += 1;
          return { status: "read", name: "config.langnext", bytes };
        },
      },
    },
  });
  try {
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-import-config");

    // First attempt: inspect, preview, then cancel without staging anything.
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    expect(picks).toBe(1);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await app.press("role:button[Cancel]");
    await app.waitUntil(() => !app.shows("id:settings-transfer-preview-counts"));
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    // Second attempt: choose the same file again, confirm, and only then stage.
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    expect(picks).toBe(2);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    await app.press("id:settings-transfer-import-confirm");
    await app.waitFor("id:settings-transfer-notice");
    expect(app.texts()).toContain("The configuration replacement is prepared for the next launch.");
    const record = await ConfigurationJournalNative.loadConfigurationJournal();
    expect(record?.state).toBe("prepared");
  } finally {
    await cleanupJournal();
  }
});

test("settings transfer section: plain import removing a keyed provider or changing its endpoint requires consent and cancel leaves state intact", async () => {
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
  let fileBytes = new TextEncoder().encode(encodePayload(removedProvider));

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
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-import-config");

    for (const payloadBytes of [
      new TextEncoder().encode(encodePayload(removedProvider)),
      new TextEncoder().encode(encodePayload(changedEndpoint)),
    ]) {
      fileBytes = payloadBytes;
      await app.press("id:settings-transfer-import-config");
      await app.press("id:settings-transfer-import-choose");
      await app.waitFor("id:settings-transfer-preview-counts");

      expect(app.shows("id:settings-transfer-credential-counts")).toBe(true);
      expect(app.texts().join(" ")).toContain("1 removals");
      expect(app.shows("id:settings-transfer-credential-destinations")).toBe(true);
      expect(app.texts().join(" ")).toContain("Local model");
      expect(app.texts().join(" ")).not.toContain("sk-local-secret");
      expect(app.shows("id:settings-transfer-credential-consent")).toBe(true);

      let disabled = false;
      try {
        await app.press("id:settings-transfer-import-confirm");
      } catch {
        disabled = true;
      }
      expect(disabled).toBe(true);

      await app.press("role:button[Cancel]");
      await app.waitUntil(() => !app.shows("id:settings-transfer-preview-counts"));
      expect(app.storage()).toEqual(initialStorage);
      expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    }
  } finally {
    await cleanupJournal();
  }
});

test("settings transfer section: credential previews match no-op, [] clear, explicit replacement and post-restart owner readers", async () => {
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

  const noOpEncryptedBytes = new TextEncoder().encode(
    await sealFile(
      "file",
      "ui-test-password",
      new TextEncoder().encode(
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
      ),
    ),
  );
  const emptyListBytes = new TextEncoder().encode(
    await sealFile(
      "file",
      "ui-test-password",
      new TextEncoder().encode(encodePayload(current.value, [])),
    ),
  );

  // Explicit replacement: ch-keep unchanged, ch-rotate endpoint changed -> cleared without new key,
  // DeepLX endpoint & token replaced, Baidu key pair unchanged.
  const nextReplaced = JSON.parse(JSON.stringify(current.value)) as typeof current.value;
  nextReplaced.presets.items[0]!.engine = {
    kind: "deeplx",
    endpointUrl: "https://dlx2.example.test/translate",
  };
  const replacementEncryptedBytes = new TextEncoder().encode(
    await sealFile(
      "file",
      "ui-test-password",
      new TextEncoder().encode(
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
      ),
    ),
  );

  let pickedName = "noop.langnext";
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
    await app.press("id:settings-nav-transfer");
    await app.waitFor("id:settings-transfer-import-config");

    // 1. No-op with identical credentials shows no consent prompt and confirms immediately.
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    expect(app.shows("id:settings-transfer-credential-counts")).toBe(false);
    expect(app.shows("id:settings-transfer-credential-consent")).toBe(false);
    await app.press("id:settings-transfer-import-confirm");
    await app.waitFor("id:settings-transfer-pending");
    await app.press("id:settings-transfer-cancel-pending");
    await app.waitUntil(() => !app.shows("id:settings-transfer-pending"));

    // 2. Explicit [] reports 4 removals (not missing), requires consent and cancels cleanly.
    pickedName = "clear.langnext";
    pickedBytes = emptyListBytes;
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    expect(app.shows("id:settings-transfer-credential-counts")).toBe(true);
    expect(app.texts().join(" ")).toContain("4 removals, 0 missing");
    expect(app.shows("id:settings-transfer-credential-consent")).toBe(true);
    await app.press("role:button[Cancel]");
    await app.waitUntil(() => !app.shows("id:settings-transfer-preview-counts"));

    // 3. Explicit replacement reports 1 replacement + 1 removal, consents, stages and applies on restart.
    pickedName = "replace.langnext";
    pickedBytes = replacementEncryptedBytes;
    await app.press("id:settings-transfer-import-config");
    await app.type("id:settings-transfer-import-password", "ui-test-password");
    await app.press("id:settings-transfer-import-choose");
    await app.waitFor("id:settings-transfer-preview-counts");
    expect(app.texts().join(" ")).toContain("1 replacements, 1 removals, 0 missing");
    expect(app.texts().join(" ")).toContain("DeepLX Preset");
    expect(app.texts().join(" ")).toContain("Rotate Provider");
    expect(app.texts().join(" ")).not.toContain("dlx-new-token");
    expect(app.texts().join(" ")).not.toContain("sk-keep-secret");
    await app.press("id:settings-transfer-credential-consent");
    await app.press("id:settings-transfer-import-confirm");
    await app.waitFor("id:settings-transfer-pending");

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
