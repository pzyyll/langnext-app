import { expect, open, test } from "nsh/test";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../../../src/features/ocr/store";
import { encodeSyncHead, type SyncHead } from "../../../src/features/sync/head";
import { SYNC_ACCOUNT_STORAGE_KEY } from "../../../src/features/sync/preferences";
import {
  clearSyncLedger,
  emptySyncLedger,
  loadSyncLedger,
  saveSyncLedger,
} from "../../../src/features/sync/ledger";
import { GOOGLE_DRIVE_SCOPE } from "../../../src/integrations/sync/google-drive/auth";
import {
  closeSession,
  createSyncSession,
  removeSyncKey,
  sealSync,
  unlockSyncSession,
} from "../../../src/platform/configuration-crypto";

initializeIntegrations();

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

test("settings sync section: declining a key-enabled dataset policy after unlock reads no local keys and saves no ledger or remembered unlock", async () => {
  const account = `sync-policy-decline-${crypto.randomUUID()}`;
  const writerA = crypto.randomUUID();
  const registry = getIntegrationRegistry();
  const defaults = await readConfiguration({ getItem: async () => null }, registry);
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;

  const sessionA = await createSyncSession("sync-pass-b");
  const headA: SyncHead = {
    version: 1,
    writer: writerA,
    clock: { [writerA]: 1 },
    includeCredentials: true,
    payload: { configuration: defaults.value, credentials: [] },
  };
  const sealedA = await sealSync(
    sessionA.handle,
    account,
    "drive-head-a",
    new TextEncoder().encode(encodeSyncHead(headA)),
  );
  await closeSession(sessionA.handle);

  const disk: Record<string, string> = {
    "settings.language": "en",
    [SYNC_ACCOUNT_STORAGE_KEY]: account,
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "ch-b",
        presetId: "openai",
        displayName: "B OpenAI",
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
    [PRESETS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      items: [
        {
          id: "p-b",
          name: "B DeepL",
          enabled: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          engine: { kind: "deepl", credentialRef: "ref-deepl", documentTranslationEnabled: false },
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
    "models.v2.credentials.ch-b": "sk-b-provider",
    "presets.v1.deeplKeys.ref-deepl": "deepl-b-secret",
    "secret.ocr.ref-baidu": JSON.stringify({ apiKey: "bk", secretKey: "bs" }),
  };

  const secretReads: string[] = [];
  const uploads: string[] = [];
  const isSecretKey = (key: string) =>
    key.startsWith("models.v2.credentials.") ||
    key.startsWith("presets.v1.deeplKeys.") ||
    key.startsWith("presets.v1.googleCloudKeys.") ||
    key.startsWith("presets.v1.deeplxTokens.") ||
    key.startsWith("secret.detect.") ||
    key.startsWith("secret.ocr.") ||
    key.startsWith("secret.tts.");

  try {
    await clearSyncLedger(account);
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: disk,
      modules: {
        nsh: {
          "Storage.getItem": (key: string) => {
            if (isSecretKey(key)) secretReads.push(key);
            return disk[key] ?? null;
          },
          "Storage.setItem": (key: string, value: string) => {
            disk[key] = value;
          },
          "Storage.removeItem": (key: string) => {
            delete disk[key];
          },
        },
        "langnext-native": {
          "OAuthCallbackNative.oauthClientId": () => "test-client-id",
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (requestedAccount: string) =>
            requestedAccount === account ? "refresh-tok-b" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-b", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "https://www.googleapis.com/drive/v3/files*": (request) => {
          if (request.url.includes("alt=media")) {
            return { status: 200, body: sealedA };
          }
          if (request.url.includes("/drive/v3/files/drive-head-a")) {
            return {
              status: 200,
              body: {
                id: "drive-head-a",
                version: "1",
                size: sealedA.length,
                appProperties: { langnextProtocol: "config-v1" },
              },
            };
          }
          return {
            status: 200,
            body: {
              files: [
                {
                  id: "drive-head-a",
                  version: "1",
                  size: sealedA.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              ],
            },
          };
        },
        "POST https://www.googleapis.com/upload/drive/v3/files*": (req) => {
          uploads.push(req.url);
          return { status: 500, body: {} };
        },
        "PATCH https://www.googleapis.com/upload/drive/v3/files*": (req) => {
          uploads.push(req.url);
          return { status: 500, body: {} };
        },
      },
    });
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-sync");
    await app.waitFor("id:settings-sync-password");
    await app.press("id:settings-sync-remember");
    await app.type("id:settings-sync-password", "sync-pass-b");
    await app.press("id:settings-sync-submit-setup");

    await app.waitFor("id:settings-sync-policy-review");
    expect(app.texts().join(" ")).toContain("Includes credentials");
    expect(secretReads).toEqual([]);

    await app.press("id:settings-sync-policy-decline");
    await app.waitFor("id:settings-sync-password");
    expect(secretReads).toEqual([]);
    expect(uploads).toEqual([]);
    expect(await loadSyncLedger(account)).toBeNull();
    expect(await unlockSyncSession({ salt: sessionA.salt, account }).catch(() => null)).toBeNull();

    // Now unlock again, require consent switch before Accept, then accept -> persists policy/remembered unlock,
    // starts comparison, and requires explicit credential approval before publishing any key.
    await app.type("id:settings-sync-password", "sync-pass-b");
    await app.press("id:settings-sync-submit-setup");
    await app.waitFor("id:settings-sync-policy-review");

    let disabledBeforeConsent = false;
    try {
      await app.press("id:settings-sync-policy-accept");
    } catch {
      disabledBeforeConsent = true;
    }
    expect(disabledBeforeConsent).toBe(true);
    expect(await loadSyncLedger(account)).toBeNull();

    await app.press("id:settings-sync-policy-consent");
    await app.press("id:settings-sync-policy-accept");
    await app.waitFor("id:settings-sync-credential-review");
    const saved = await loadSyncLedger(account);
    expect(saved?.policyAccepted).toBe(true);
    expect(saved?.includeCredentials).toBe(true);
    expect(saved?.acceptedDigest).toBeNull();
    expect(uploads).toEqual([]);
    const remembered = await unlockSyncSession({ salt: sessionA.salt, account });
    await closeSession(remembered.handle);
  } finally {
    await clearSyncLedger(account);
    await removeSyncKey(account, sessionA.salt);
  }
});

test("settings sync section: existing unconfirmed profile requires policy consent, pauses on mismatch, and keys-off removal warns without reading secrets", async () => {
  const account = `sync-unconfirmed-off-${crypto.randomUUID()}`;
  const writerA = crypto.randomUUID();
  const writerB = crypto.randomUUID();
  const registry = getIntegrationRegistry();
  const defaults = await readConfiguration({ getItem: async () => null }, registry);
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;

  const sessionA = await createSyncSession("sync-pass-off");
  const baseB: Record<string, string> = {
    "settings.language": "en",
    [SYNC_ACCOUNT_STORAGE_KEY]: account,
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "ch-b",
        presetId: "openai",
        displayName: "B OpenAI",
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
    "models.v2.credentials.ch-b": "sk-b-secret",
  };

  // Remote head removes ch-b and excludes credentials.
  const remoteNoProvider = JSON.parse(JSON.stringify(defaults.value)) as typeof defaults.value;
  remoteNoProvider.models.providers = [];
  let remotePolicyFlag = true;
  const makeRemoteBytes = async () =>
    await sealSync(
      sessionA.handle,
      account,
      "drive-head-off",
      new TextEncoder().encode(
        encodeSyncHead({
          version: 1,
          writer: writerA,
          clock: { [writerA]: 1 },
          includeCredentials: remotePolicyFlag,
          payload: remotePolicyFlag
            ? { configuration: remoteNoProvider, credentials: [] }
            : { configuration: remoteNoProvider },
        }),
      ),
    );

  // Pre-seed an existing unconfirmed ledger with includeCredentials: false (acceptedDigest: null, policyAccepted: false).
  await clearSyncLedger(account);
  await saveSyncLedger(account, {
    ...emptySyncLedger(account),
    writer: writerB,
    datasetSalt: sessionA.salt,
    includeCredentials: false,
    policyAccepted: false,
  });

  const secretReads: string[] = [];
  let sealedBody = await makeRemoteBytes();
  try {
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: { ...baseB },
      modules: {
        nsh: {
          "Storage.getItem": (key: string) => {
            if (key.startsWith("models.v2.credentials.")) secretReads.push(key);
            return baseB[key] ?? null;
          },
          "Storage.setItem": (key: string, value: string) => {
            baseB[key] = value;
          },
          "Storage.removeItem": (key: string) => {
            delete baseB[key];
          },
        },
        "langnext-native": {
          "OAuthCallbackNative.oauthClientId": () => "test-client-id",
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (requestedAccount: string) =>
            requestedAccount === account ? "refresh-tok-off" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-off", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "https://www.googleapis.com/drive/v3/files*": (request) => {
          if (request.url.includes("alt=media")) return { status: 200, body: sealedBody };
          if (request.url.includes("/drive/v3/files/drive-head-off")) {
            return {
              status: 200,
              body: {
                id: "drive-head-off",
                version: "1",
                size: sealedBody.length,
                appProperties: { langnextProtocol: "config-v1" },
              },
            };
          }
          return {
            status: 200,
            body: {
              files: [
                {
                  id: "drive-head-off",
                  version: "1",
                  size: sealedBody.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              ],
            },
          };
        },
      },
    });
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-sync");
    await app.waitFor("id:settings-sync-password");

    // 1. Mismatch between unconfirmed profile (false) and remote head (true) pauses with policyChanged, no secret reads.
    await app.type("id:settings-sync-password", "sync-pass-off");
    await app.press("id:settings-sync-submit-setup");
    await app.waitFor("id:settings-sync-error");
    expect(app.texts().join(" ")).toContain("credential policy does not match");
    expect(secretReads).toEqual([]);
    expect((await loadSyncLedger(account))?.policyAccepted).toBe(false);

    // 2. Matching disabled policy (false) still requires explicit acceptance (not silently enrolled),
    //    then runs comparison with zero secret reads and gates ch-b removal behind Task 3 consent.
    remotePolicyFlag = false;
    sealedBody = await makeRemoteBytes();
    await app.press("id:settings-sync-submit-setup");
    await app.waitFor("id:settings-sync-policy-review");
    expect(app.texts().join(" ")).toContain("Does not include credentials");
    expect(secretReads).toEqual([]);

    await app.press("id:settings-sync-policy-consent");
    await app.press("id:settings-sync-policy-accept");
    await app.waitFor("id:settings-sync-use-drive-head-off");
    expect(secretReads).toEqual([]);
    expect(app.texts().join(" ")).toContain("1 removals");
    expect(app.texts().join(" ")).toContain("B OpenAI");
    expect(app.texts().join(" ")).not.toContain("sk-b-secret");

    let disabledBeforeConsent = false;
    try {
      await app.press("id:settings-sync-use-drive-head-off");
    } catch {
      disabledBeforeConsent = true;
    }
    expect(disabledBeforeConsent).toBe(true);
    expect(secretReads).toEqual([]);
  } finally {
    await closeSession(sessionA.handle).catch(() => {});
    await clearSyncLedger(account);
    await removeSyncKey(account, sessionA.salt);
  }
});
