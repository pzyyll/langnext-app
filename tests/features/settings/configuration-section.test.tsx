import { expect, open, test } from "nsh/test";
import { ConfigurationJournalNative } from "langnext-native";
import { removeRecovery, sealFile } from "../../../src/platform/configuration-crypto";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { encodePayload } from "../../../src/features/configuration/payload";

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
