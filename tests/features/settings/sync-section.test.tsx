import { expect, open, test } from "nsh/test";
import {
  clearSyncLedger,
  emptySyncLedger,
  saveSyncLedger,
} from "../../../src/features/sync/ledger";

const APP_ENTRY = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

test("settings sync section: opens from the rail and shows scope plus the unconfigured Connect state", async () => {
  const app = await open(APP_ENTRY, { ...viewport, storage: { "settings.language": "en" } });
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-page");
  expect(app.shows("id:settings-nav-sync")).toBe(true);
  await app.press("id:settings-nav-sync");
  await app.waitFor("id:settings-sync-card");
  expect(app.shows("id:settings-sync-connect")).toBe(true);
  expect(app.shows("id:settings-sync-unconfigured")).toBe(true);
  const text = app.texts().join(" ");
  expect(text).toContain("Only configuration is synced.");
  expect(text).toContain("Quick Translate history stays local");
  expect(text).toContain("no Google Drive client ID");
});

test("settings sync section: a stored locked account shows masked identity, device alias and unlock controls", async () => {
  const account = `sync-ui-test-${crypto.randomUUID()}`;
  const writer = crypto.randomUUID();
  await clearSyncLedger(account);
  await saveSyncLedger(account, {
    ...emptySyncLedger(account),
    writer,
    datasetSalt: "ui-test-dataset-salt",
    includeCredentials: false,
  });
  try {
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: {
        "settings.language": "en",
        "settings.sync.account": account,
      },
    });
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-sync");
    await app.waitFor("id:settings-sync-account");
    const text = app.texts().join(" ");
    expect(text).toContain(`••••${account.slice(-4)}`);
    expect(text).toContain(`Device ${writer.slice(0, 8)}`);
    expect(app.shows("id:settings-sync-password")).toBe(true);
    expect(app.shows("id:settings-sync-remember")).toBe(true);
    expect(app.shows("id:settings-sync-submit-setup")).toBe(true);
    expect(app.shows("id:settings-sync-include-credentials")).toBe(false);

    await app.press("id:settings-sync-disconnect");
    expect(app.shows("id:settings-sync-revoke")).toBe(true);
    expect(app.texts().join(" ")).toContain("Local configuration and Drive files stay in place");
    await app.press("role:button[Cancel]");
  } finally {
    await clearSyncLedger(account);
  }
});
