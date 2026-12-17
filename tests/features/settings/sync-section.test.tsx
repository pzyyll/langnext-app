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
import { buildCredentialSummary } from "../../../src/features/sync/credential-summary";
import {
  decodeSyncHead,
  encodeSyncHead,
  summarizeSyncHead,
  syncPayloadDigest,
  type SyncHead,
} from "../../../src/features/sync/head";
import {
  SYNC_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_STORAGE_KEY,
} from "../../../src/features/sync/preferences";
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
  openSync,
  removeSyncKey,
  sealSync,
  unlockSyncSession,
} from "../../../src/platform/configuration-crypto";

initializeIntegrations();

const testOAuthClient = () => ({ clientId: "test-client-id", clientSecret: "test-client-secret" });
const APP_ENTRY = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

test("settings sync section: opens from the rail and shows scope plus the unconfigured Connect state", async () => {
  const app = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "en" },
    modules: {
      "langnext-native": {
        "OAuthCallbackNative.oauthClient": null,
      },
    },
  });
  await app.press("id:nav-settings");
  await app.waitFor("id:settings-page");
  expect(app.shows("id:settings-nav-backup")).toBe(true);
  await app.press("id:settings-nav-backup");
  await app.waitFor("id:settings-sync-card");
  expect(app.shows("id:settings-sync-connect")).toBe(true);
  expect(app.shows("id:settings-sync-unconfigured")).toBe(true);
  const text = app.texts().join(" ");
  expect(text).toContain("Only configuration is synced.");
  expect(text).toContain("Quick Translate history stays local");
  expect(text).toContain("Google Drive is not configured");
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
    await app.press("id:settings-nav-backup");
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
          "OAuthCallbackNative.oauthClient": testOAuthClient,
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
    await app.press("id:settings-nav-backup");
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
    await app.waitFor("id:settings-sync-publish-local-first");
    const saved = await loadSyncLedger(account);
    expect(saved?.policyAccepted).toBe(true);
    expect(saved?.includeCredentials).toBe(true);
    expect(saved?.acceptedDigest).toBeNull();
    expect(uploads).toEqual([]);
    await app.press("id:settings-sync-accept-review");
    await app.press("id:settings-sync-publish-local-first");
    await app.waitFor("id:settings-sync-credential-review");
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
          "OAuthCallbackNative.oauthClient": testOAuthClient,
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
    await app.press("id:settings-nav-backup");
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

test("settings sync section: create first copy with keys enabled requires owner key review before reserving ID or writing", async () => {
  const account = `sync-create-first-${crypto.randomUUID()}`;
  const registry = getIntegrationRegistry();
  const defaults = await readConfiguration({ getItem: async () => null }, registry);
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;

  const disk: Record<string, string> = {
    "settings.language": "en",
    [SYNC_ACCOUNT_STORAGE_KEY]: account,
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "ch-a",
        presetId: "openai",
        displayName: "A Provider",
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
    "models.v2.credentials.ch-a": "sk-a-create-secret",
  };

  let reserveCalls = 0;
  let uploadCalls = 0;
  let createdBody = "";
  let createdSalt = "";
  const createdFileId = "reserved-first-1";
  const remoteFiles = new Map<string, { version: string; bytes: string }>();

  try {
    await clearSyncLedger(account);
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: disk,
      modules: {
        nsh: {
          "Storage.getItem": (key: string) => disk[key] ?? null,
          "Storage.setItem": (key: string, value: string) => {
            disk[key] = value;
          },
          "Storage.removeItem": (key: string) => {
            delete disk[key];
          },
        },
        "langnext-native": {
          "OAuthCallbackNative.oauthClient": testOAuthClient,
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (requestedAccount: string) =>
            requestedAccount === account ? "refresh-tok-a" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-a", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "https://www.googleapis.com/drive/v3/files/generateIds*": () => {
          reserveCalls += 1;
          return { status: 200, body: { ids: [createdFileId] } };
        },
        "POST https://www.googleapis.com/upload/drive/v3/files*": (req) => {
          uploadCalls += 1;
          createdBody = req.body ?? "";
          const part = createdBody.split("\r\n\r\n")[2] ?? "";
          const endIdx = part.lastIndexOf("\r\n--");
          const envelope = endIdx >= 0 ? part.slice(0, endIdx) : part;
          remoteFiles.set(createdFileId, { version: "1", bytes: envelope });
          return { status: 200, body: { id: createdFileId, version: "1" } };
        },
        "PATCH https://www.googleapis.com/upload/drive/v3/files/*": (req) => {
          uploadCalls += 1;
          const prev = remoteFiles.get(createdFileId);
          const nextVersion = String(Number(prev?.version ?? "0") + 1);
          remoteFiles.set(createdFileId, { version: nextVersion, bytes: req.body ?? "" });
          return { status: 200, body: { id: createdFileId, version: nextVersion } };
        },
        "https://www.googleapis.com/drive/v3/files*": (req) => {
          if (req.url.includes("alt=media")) {
            const file = remoteFiles.get(createdFileId);
            return file ? { status: 200, body: file.bytes } : { status: 404, body: {} };
          }
          if (req.url.includes(`/drive/v3/files/${createdFileId}`)) {
            const file = remoteFiles.get(createdFileId);
            return file
              ? {
                  status: 200,
                  body: {
                    id: createdFileId,
                    version: file.version,
                    size: file.bytes.length,
                    appProperties: { langnextProtocol: "config-v1" },
                  },
                }
              : { status: 404, body: {} };
          }
          const files = [...remoteFiles.entries()].map(([id, file]) => ({
            id,
            version: file.version,
            size: file.bytes.length,
            appProperties: { langnextProtocol: "config-v1" },
          }));
          return { status: 200, body: { files } };
        },
      },
    });
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-sync-include-credentials");

    await app.press("id:settings-sync-include-credentials");
    await app.type("id:settings-sync-password", "sync-pass-a");
    await app.press("id:settings-sync-submit-setup");
    await app.waitFor("id:settings-sync-create-first");

    const ledgerAfterCreate = await loadSyncLedger(account);
    createdSalt = ledgerAfterCreate?.datasetSalt ?? "";
    expect(reserveCalls).toBe(0);
    expect(uploadCalls).toBe(0);

    // Pressing Create first copy with keys enabled must show owner-level key review BEFORE reserving or writing.
    await app.press("id:settings-sync-create-first");
    await app.waitFor("id:settings-sync-credential-review");
    expect(reserveCalls).toBe(0);
    expect(uploadCalls).toBe(0);
    expect(app.texts().join(" ")).toContain("1 added");
    expect(app.texts().join(" ")).toContain("provider:ch-a");
    expect(app.texts().join(" ")).not.toContain("sk-a-create-secret");

    await app.press("id:settings-sync-accept-credential-review");
    await app.press("id:settings-sync-approve-credentials");
    await app.waitUntil(() => uploadCalls === 1);
    expect(reserveCalls).toBe(1);

    // Key-only change triggers credential review; version-only remote bump invalidates approval without writing;
    // cancelling writes nothing; fresh approval publishes exact rotated key!
    disk["models.v2.credentials.ch-a"] = "sk-a-rotated-secret";
    await app.press("id:settings-sync-now");
    await app.waitFor("id:settings-sync-credential-review");
    expect(app.texts().join(" ")).toContain("1 changed");
    expect(app.texts().join(" ")).toContain("provider:ch-a");
    expect(app.texts().join(" ")).not.toContain("sk-a-rotated-secret");

    await app.press("id:settings-sync-cancel-credential-review");
    await app.waitUntil(() => !app.shows("id:settings-sync-credential-review"));
    expect(uploadCalls).toBe(1);

    await app.press("id:settings-sync-now");
    await app.waitFor("id:settings-sync-credential-review");
    // Simulate version-only remote change on Drive while user is reviewing.
    const existingRemote = remoteFiles.get(createdFileId)!;
    remoteFiles.set(createdFileId, { version: "2", bytes: existingRemote.bytes });
    await app.press("id:settings-sync-accept-credential-review");
    await app.press("id:settings-sync-approve-credentials");
    // Stale approval must NOT write; reloads review bound to version "2" and resets consent switch.
    await app.waitUntil(() => !app.enabled("id:settings-sync-approve-credentials"));
    expect(uploadCalls).toBe(1);

    await app.press("id:settings-sync-accept-credential-review");
    await app.press("id:settings-sync-approve-credentials");
    await app.waitUntil(() => uploadCalls === 2);

    const inspectSession = await unlockSyncSession({
      salt: createdSalt,
      password: "sync-pass-a",
      account,
    });
    try {
      const plainHead = await openSync(
        inspectSession.handle,
        account,
        createdFileId,
        remoteFiles.get(createdFileId)!.bytes,
      );
      const decodedHead = await decodeSyncHead(new TextDecoder().decode(plainHead), registry);
      expect(decodedHead.payload.credentials).toEqual([
        { kind: "provider", id: "ch-a", key: "sk-a-rotated-secret" },
      ]);
    } finally {
      await closeSession(inspectSession.handle);
    }
  } finally {
    await clearSyncLedger(account);
    if (createdSalt) await removeSyncKey(account, createdSalt);
  }
});

test("settings sync section: remote conflict winner across restart requires separate publish consent in UI before writing", async () => {
  const account = `sync-ui-restart-publish-${crypto.randomUUID()}`;
  const writerA = crypto.randomUUID();
  const writerB = crypto.randomUUID();
  const registry = getIntegrationRegistry();
  const defaults = await readConfiguration({ getItem: async () => null }, registry);
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;

  const disk: Record<string, string> = {
    "settings.language": "en",
    [SYNC_ACCOUNT_STORAGE_KEY]: account,
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: "ch-a",
        presetId: "openai",
        displayName: "A Provider",
        defaultApi: "openai-completions",
        baseUrl: "https://a.example.test/v1",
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
    "models.v2.credentials.ch-a": "sk-baseline",
  };
  const cfgBase = await readConfiguration({ getItem: async (k) => disk[k] ?? null }, registry);
  expect(cfgBase.ok).toBe(true);
  if (!cfgBase.ok) return;

  const sessionA = await createSyncSession("sync-pass-conflict", {
    account,
    remember: true,
  });
  const remoteCfg = JSON.parse(JSON.stringify(cfgBase.value)) as typeof cfgBase.value;
  remoteCfg.general.language = "zh-CN";
  const remoteCreds = [{ kind: "provider" as const, id: "ch-a", key: "sk-remote-after-restart" }];
  const sealedRemote = await sealSync(
    sessionA.handle,
    account,
    "remote-winner-file",
    new TextEncoder().encode(
      encodeSyncHead({
        version: 1,
        writer: writerA,
        clock: { [writerB]: 1, [writerA]: 1 },
        includeCredentials: true,
        payload: { configuration: remoteCfg, credentials: remoteCreds },
      }),
    ),
  );
  const sealedOwn = await sealSync(
    sessionA.handle,
    account,
    "own-b-file",
    new TextEncoder().encode(
      encodeSyncHead({
        version: 1,
        writer: writerB,
        clock: { [writerB]: 1 },
        includeCredentials: true,
        payload: {
          configuration: cfgBase.value,
          credentials: [{ kind: "provider", id: "ch-a", key: "sk-baseline" }],
        },
      }),
    ),
  );
  // Seed a committed-then-confirmed conflict receipt ("ready") across restart:
  await clearSyncLedger(account);
  const readyTx = crypto.randomUUID();
  const baseDigest = syncPayloadDigest({
    configuration: cfgBase.value,
    credentials: [{ kind: "provider", id: "ch-a", key: "sk-baseline" }],
  });
  const baseSummary = await buildCredentialSummary(cfgBase.value, [
    { kind: "provider", id: "ch-a", key: "sk-baseline" },
  ]);
  const remoteHeadSummary = summarizeSyncHead("remote-winner-file", {
    version: 1,
    writer: writerA,
    clock: { [writerB]: 1, [writerA]: 1 },
    includeCredentials: true,
    payload: { configuration: remoteCfg, credentials: remoteCreds },
  });
  const ownHeadSummary = summarizeSyncHead("own-b-file", {
    version: 1,
    writer: writerB,
    clock: { [writerB]: 1 },
    includeCredentials: true,
    payload: {
      configuration: cfgBase.value,
      credentials: [{ kind: "provider", id: "ch-a", key: "sk-baseline" }],
    },
  });
  // Apply remote config to local disk (simulating completed restart before final upload).
  disk["settings.language"] = "zh-CN";
  disk["models.v2.credentials.ch-a"] = "sk-remote-after-restart";
  await saveSyncLedger(account, {
    version: 1,
    account,
    writer: writerB,
    ownedFileId: "own-b-file",
    datasetSalt: sessionA.salt,
    includeCredentials: true,
    policyAccepted: true,
    acceptedClock: { [writerB]: 1 },
    acceptedDigest: baseDigest,
    knownHeads: [
      { ...ownHeadSummary, version: "1" },
      { ...remoteHeadSummary, version: "1" },
    ],
    pendingTransferId: readyTx,
    pendingTransfer: {
      transactionId: readyTx,
      reviewed: [ownHeadSummary, remoteHeadSummary],
      chosenFileId: "remote-winner-file",
      chosenVersion: "1",
      resolution: "ready",
    },
    acknowledgedReceiptId: null,
    uploadIntent: null,
    lastConfirmedAt: 1700000000000,
    credentialSummary: baseSummary,
  });
  // Keep Drive files aligned with the remote state:
  const files = new Map<string, { version: string; bytes: string }>([
    ["own-b-file", { version: "1", bytes: sealedOwn }],
    ["remote-winner-file", { version: "1", bytes: sealedRemote }],
  ]);
  let writes = 0;

  try {
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: disk,
      modules: {
        nsh: {
          "Storage.getItem": (key: string) => disk[key] ?? null,
          "Storage.setItem": (key: string, value: string) => {
            disk[key] = value;
          },
          "Storage.removeItem": (key: string) => {
            delete disk[key];
          },
        },
        "langnext-native": {
          "OAuthCallbackNative.oauthClient": testOAuthClient,
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (requestedAccount: string) =>
            requestedAccount === account ? "refresh-tok-restart" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-r", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "PATCH https://www.googleapis.com/upload/drive/v3/files/*": (req) => {
          writes += 1;
          files.set("own-b-file", { version: "2", bytes: req.body ?? "" });
          return { status: 200, body: { id: "own-b-file", version: "2" } };
        },
        "https://www.googleapis.com/drive/v3/files*": (req) => {
          for (const [id, file] of files) {
            if (req.url.includes(`/drive/v3/files/${id}`) && req.url.includes("alt=media")) {
              return { status: 200, body: file.bytes };
            }
            if (req.url.includes(`/drive/v3/files/${id}`)) {
              return {
                status: 200,
                body: {
                  id,
                  version: file.version,
                  size: file.bytes.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              };
            }
          }
          return {
            status: 200,
            body: {
              files: [...files.entries()].map(([id, file]) => ({
                id,
                version: file.version,
                size: file.bytes.length,
                appProperties: { langnextProtocol: "config-v1" },
              })),
            },
          };
        },
      },
    });
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-sync-password");
    await app.type("id:settings-sync-password", "sync-pass-conflict");
    await app.press("id:settings-sync-submit-setup");

    // Restarted remote conflict with credential changes keeps resolution pending and shows publish approval!
    await app.waitFor("id:settings-sync-credential-review");
    expect(app.shows("id:settings-sync-pending")).toBe(false);
    expect(writes).toBe(0);
    expect(app.texts().join(" ")).toContain("修改 1");
    expect(app.texts().join(" ")).toContain("provider:ch-a");
    expect(app.texts().join(" ")).not.toContain("sk-remote-after-restart");

    // Cancel keeps pendingTransfer ready and writes nothing.
    await app.press("id:settings-sync-cancel-credential-review");
    await app.waitUntil(() => !app.shows("id:settings-sync-credential-review"));
    expect(writes).toBe(0);
    expect((await loadSyncLedger(account))?.pendingTransfer?.resolution).toBe("ready");

    // Sync now resumes credential review; approving publishes the joined head once!
    await app.press("id:settings-sync-now");
    await app.waitFor("id:settings-sync-credential-review");
    await app.press("id:settings-sync-accept-credential-review");
    await app.press("id:settings-sync-approve-credentials");
    await app.waitUntil(() => writes === 1 && !app.shows("id:settings-sync-credential-review"));

    const finalLedger = await loadSyncLedger(account);
    expect(finalLedger?.pendingTransfer).toBeNull();
    expect(finalLedger?.acceptedClock).toEqual({ [writerB]: 2, [writerA]: 1 });
  } finally {
    await closeSession(sessionA.handle).catch(() => {});
    await clearSyncLedger(account);
    await removeSyncKey(account, sessionA.salt);
  }
});

test("settings sync section: frontier-only choices hide dominated files, matching divergent first-join skips restore, and remote drift clears ready state", async () => {
  const account = `sync-ui-t6-${crypto.randomUUID()}`;
  const writerOld = crypto.randomUUID();
  const writerFork1 = crypto.randomUUID();
  const writerFork2 = crypto.randomUUID();
  const writerDrift = crypto.randomUUID();
  const registry = getIntegrationRegistry();
  const defaults = await readConfiguration({ getItem: async () => null }, registry);
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;

  const disk: Record<string, string> = {
    "settings.language": "en",
    [SYNC_ACCOUNT_STORAGE_KEY]: account,
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([]),
    [MODELS_STORAGE_KEY]: JSON.stringify([]),
  };
  const cfgBase = await readConfiguration({ getItem: async (k) => disk[k] ?? null }, registry);
  expect(cfgBase.ok).toBe(true);
  if (!cfgBase.ok) return;

  const session = await createSyncSession("sync-pass-t6", { account, remember: true });
  const seal = async (
    fileId: string,
    writer: string,
    clock: Record<string, number>,
    language: "system" | "en" | "zh-CN",
  ) => {
    const cfg = JSON.parse(JSON.stringify(cfgBase.value)) as typeof cfgBase.value;
    cfg.general.language = language;
    const head: SyncHead = {
      version: 1,
      writer,
      clock,
      includeCredentials: false,
      payload: { configuration: cfg },
    };
    const sealed = await sealSync(
      session.handle,
      account,
      fileId,
      new TextEncoder().encode(encodeSyncHead(head)),
    );
    return { summary: summarizeSyncHead(fileId, head), bytes: sealed };
  };

  const oldHead = await seal("old-dominated", writerOld, { [writerOld]: 1 }, "system");
  const fork1 = await seal("fork-match", writerFork1, { [writerOld]: 1, [writerFork1]: 1 }, "en");
  const fork2 = await seal(
    "fork-other",
    writerFork2,
    { [writerOld]: 1, [writerFork2]: 1 },
    "zh-CN",
  );

  await clearSyncLedger(account);
  const localWriter = crypto.randomUUID();
  await saveSyncLedger(account, {
    ...emptySyncLedger(account),
    writer: localWriter,
    datasetSalt: session.salt,
    includeCredentials: false,
    policyAccepted: true,
  });

  const files = new Map<string, { version: string; bytes: string }>([
    ["old-dominated", { version: "1", bytes: oldHead.bytes }],
    ["fork-match", { version: "1", bytes: fork1.bytes }],
    ["fork-other", { version: "1", bytes: fork2.bytes }],
  ]);
  let writes = 0;

  try {
    const app = await open(APP_ENTRY, {
      ...viewport,
      storage: disk,
      modules: {
        nsh: {
          "Storage.getItem": (key: string) => disk[key] ?? null,
          "Storage.setItem": (key: string, value: string) => {
            disk[key] = value;
          },
          "Storage.removeItem": (key: string) => {
            delete disk[key];
          },
        },
        "langnext-native": {
          "OAuthCallbackNative.oauthClient": testOAuthClient,
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (requestedAccount: string) =>
            requestedAccount === account ? "refresh-tok-t6" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-t6", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "https://www.googleapis.com/drive/v3/files/generateIds*": () => ({
          status: 200,
          body: { ids: ["joined-file"] },
        }),
        "POST https://www.googleapis.com/upload/drive/v3/files*": (req) => {
          writes += 1;
          const part = (req.body ?? "").split("\r\n\r\n")[2] ?? "";
          const endIdx = part.lastIndexOf("\r\n--");
          const envelope = endIdx >= 0 ? part.slice(0, endIdx) : part;
          files.set("joined-file", { version: "1", bytes: envelope });
          return { status: 200, body: { id: "joined-file", version: "1" } };
        },
        "PATCH https://www.googleapis.com/upload/drive/v3/files/*": (req) => {
          writes += 1;
          files.set("joined-file", { version: "2", bytes: req.body ?? "" });
          return { status: 200, body: { id: "joined-file", version: "2" } };
        },
        "https://www.googleapis.com/drive/v3/files*": (req) => {
          for (const [id, file] of files) {
            if (req.url.includes(`/drive/v3/files/${id}`) && req.url.includes("alt=media")) {
              return { status: 200, body: file.bytes };
            }
            if (req.url.includes(`/drive/v3/files/${id}`)) {
              return {
                status: 200,
                body: {
                  id,
                  version: file.version,
                  size: file.bytes.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              };
            }
          }
          return {
            status: 200,
            body: {
              files: [...files.entries()].map(([id, file]) => ({
                id,
                version: file.version,
                size: file.bytes.length,
                appProperties: { langnextProtocol: "config-v1" },
              })),
            },
          };
        },
      },
    });
    await app.press("id:nav-settings");
    await app.waitFor("id:settings-page");
    await app.press("id:settings-nav-backup");
    await app.waitFor("id:settings-sync-password");
    await app.type("id:settings-sync-password", "sync-pass-t6");
    await app.press("id:settings-sync-submit-setup");

    // Dominated file is filtered out of UI choices; only frontier forks are shown.
    await app.waitFor("id:settings-sync-use-fork-match");
    expect(app.shows("id:settings-sync-use-fork-other")).toBe(true);
    expect(app.shows("id:settings-sync-use-old-dominated")).toBe(false);

    // Accepting matching divergent remote choice skips restart and publishes joined clock once.
    await app.press("id:settings-sync-accept-review");
    await app.press("id:settings-sync-use-fork-match");
    await app.waitUntil(() => writes === 1 && !app.shows("id:settings-sync-use-fork-match"));
    const joined = await loadSyncLedger(account);
    expect(joined?.acceptedClock).toEqual({
      [writerOld]: 1,
      [writerFork1]: 1,
      [writerFork2]: 1,
      [localWriter]: 1,
    });
    const decoded = await decodeSyncHead(
      new TextDecoder().decode(
        await openSync(session.handle, account, "joined-file", files.get("joined-file")!.bytes),
      ),
      registry,
    );
    expect(decoded.clock).toEqual(joined?.acceptedClock);

    // Seed a "ready" pending transfer across restart while Drive advances further -> clears ready without loop.
    const drift = await seal(
      "fork-drift",
      writerDrift,
      { ...joined!.acceptedClock, [writerDrift]: 1 },
      "zh-CN",
    );
    files.set("fork-drift", { version: "1", bytes: drift.bytes });
    await saveSyncLedger(account, {
      ...joined!,
      pendingTransferId: "tx-ready-drift",
      pendingTransfer: {
        transactionId: "tx-ready-drift",
        reviewed: [fork1.summary],
        chosenFileId: "fork-match",
        chosenVersion: "1",
        decisionKind: "conflict",
        resolution: "ready",
      },
    });
    await app.press("id:settings-sync-now");
    await app.waitFor("id:settings-sync-use-fork-drift");
    expect((await loadSyncLedger(account))?.pendingTransfer).toBeNull();
    expect(disk["settings.language"]).toBe("en");
  } finally {
    await closeSession(session.handle).catch(() => {});
    await clearSyncLedger(account);
    await removeSyncKey(account, session.salt);
  }
});

test("settings sync section: disconnecting clears auto-sync state and new accounts do not inherit prior auto-sync", async () => {
  const accountA = `sync-ui-t8-a-${crypto.randomUUID()}`;
  const accountB = `sync-ui-t8-b-${crypto.randomUUID()}`;
  const writerA = crypto.randomUUID();
  const writerB = crypto.randomUUID();
  const registry = getIntegrationRegistry();
  const base = await readConfiguration({ getItem: async () => null }, registry);
  expect(base.ok).toBe(true);
  if (!base.ok) return;

  const disk: Record<string, string> = {
    "settings.language": "en",
    [SYNC_ACCOUNT_STORAGE_KEY]: accountA,
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([]),
    [MODELS_STORAGE_KEY]: JSON.stringify([]),
  };
  const cfgBase = await readConfiguration({ getItem: async (k) => disk[k] ?? null }, registry);
  expect(cfgBase.ok).toBe(true);
  if (!cfgBase.ok) return;

  const sessionA = await createSyncSession("sync-pass-t8-a", { account: accountA, remember: true });
  const sessionB = await createSyncSession("sync-pass-t8-b", { account: accountB, remember: true });

  const makeHead = async (account: string, handle: string, fileId: string, writer: string) => {
    const head: SyncHead = {
      version: 1,
      writer,
      clock: { [writer]: 1 },
      includeCredentials: false,
      payload: { configuration: cfgBase.value },
    };
    const sealed = await sealSync(
      handle,
      account,
      fileId,
      new TextEncoder().encode(encodeSyncHead(head)),
    );
    return { summary: summarizeSyncHead(fileId, head), bytes: sealed };
  };

  const headA = await makeHead(accountA, sessionA.handle, "file-a", writerA);
  const headB = await makeHead(accountB, sessionB.handle, "file-b", writerB);

  await clearSyncLedger(accountA);
  await clearSyncLedger(accountB);
  await saveSyncLedger(accountA, {
    ...emptySyncLedger(accountA),
    writer: writerA,
    ownedFileId: "file-a",
    datasetSalt: sessionA.salt,
    includeCredentials: false,
    policyAccepted: true,
    acceptedClock: { [writerA]: 1 },
    acceptedDigest: headA.summary.payloadDigest,
    knownHeads: [{ ...headA.summary, version: "1" }],
    lastConfirmedAt: 1700000000000,
  });
  await saveSyncLedger(accountB, {
    ...emptySyncLedger(accountB),
    writer: writerB,
    ownedFileId: "file-b",
    datasetSalt: sessionB.salt,
    includeCredentials: false,
    policyAccepted: true,
    acceptedClock: { [writerB]: 1 },
    acceptedDigest: headB.summary.payloadDigest,
    knownHeads: [{ ...headB.summary, version: "1" }],
    lastConfirmedAt: 1700000000000,
  });

  const files = new Map<string, { version: string; bytes: string }>([
    ["file-a", { version: "1", bytes: headA.bytes }],
    ["file-b", { version: "1", bytes: headB.bytes }],
  ]);

  try {
    const app1 = await open(APP_ENTRY, {
      ...viewport,
      storage: disk,
      modules: {
        nsh: {
          "Storage.getItem": (key: string) => disk[key] ?? null,
          "Storage.setItem": (key: string, value: string) => {
            disk[key] = value;
          },
          "Storage.removeItem": (key: string) => {
            delete disk[key];
          },
        },
        "langnext-native": {
          "OAuthCallbackNative.oauthClient": testOAuthClient,
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (acc: string) =>
            acc === accountA ? "rt-a" : acc === accountB ? "rt-b" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-t8", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "https://www.googleapis.com/drive/v3/files*": (req) => {
          for (const [id, file] of files) {
            if (req.url.includes(`/drive/v3/files/${id}`) && req.url.includes("alt=media")) {
              return { status: 200, body: file.bytes };
            }
            if (req.url.includes(`/drive/v3/files/${id}`)) {
              return {
                status: 200,
                body: {
                  id,
                  version: file.version,
                  size: file.bytes.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              };
            }
          }
          return {
            status: 200,
            body: {
              files: [...files.entries()].map(([id, file]) => ({
                id,
                version: file.version,
                size: file.bytes.length,
                appProperties: { langnextProtocol: "config-v1" },
              })),
            },
          };
        },
      },
    });
    await app1.press("id:nav-settings");
    await app1.waitFor("id:settings-page");
    await app1.press("id:settings-nav-backup");
    await app1.waitFor("id:settings-sync-password");
    await app1.type("id:settings-sync-password", "sync-pass-t8-a");
    await app1.press("id:settings-sync-submit-setup");
    await app1.waitUntil(
      () => app1.shows("id:settings-sync-auto") && app1.enabled("id:settings-sync-auto"),
    );

    await app1.press("id:settings-sync-auto");
    await app1.waitUntil(
      () =>
        disk[SYNC_AUTO_STORAGE_KEY] === "true" && disk[SYNC_AUTO_ACCOUNT_STORAGE_KEY] === accountA,
    );

    await app1.press("id:settings-sync-disconnect");
    await app1.waitFor("id:settings-sync-confirm-disconnect");
    await app1.press("id:settings-sync-confirm-disconnect");
    await app1.waitFor("id:settings-sync-connect");

    expect(disk[SYNC_AUTO_STORAGE_KEY]).toBeUndefined();
    expect(disk[SYNC_AUTO_ACCOUNT_STORAGE_KEY]).toBeUndefined();
    expect(disk[SYNC_ACCOUNT_STORAGE_KEY]).toBeUndefined();

    // Even if another account's auto flag lingered on disk, switching to accountB keeps auto-sync OFF.
    disk[SYNC_ACCOUNT_STORAGE_KEY] = accountB;
    disk[SYNC_AUTO_STORAGE_KEY] = "true";
    disk[SYNC_AUTO_ACCOUNT_STORAGE_KEY] = accountA;
    let accountBListCalls = 0;
    const app2 = await open(APP_ENTRY, {
      ...viewport,
      storage: disk,
      modules: {
        nsh: {
          "Storage.getItem": (key: string) => disk[key] ?? null,
          "Storage.setItem": (key: string, value: string) => {
            disk[key] = value;
          },
          "Storage.removeItem": (key: string) => {
            delete disk[key];
          },
        },
        "langnext-native": {
          "OAuthCallbackNative.oauthClient": testOAuthClient,
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (acc: string) =>
            acc === accountB ? "rt-b" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-t8-b", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "https://www.googleapis.com/drive/v3/files*": (req) => {
          accountBListCalls += 1;
          for (const [id, file] of files) {
            if (req.url.includes(`/drive/v3/files/${id}`) && req.url.includes("alt=media")) {
              return { status: 200, body: file.bytes };
            }
            if (req.url.includes(`/drive/v3/files/${id}`)) {
              return {
                status: 200,
                body: {
                  id,
                  version: file.version,
                  size: file.bytes.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              };
            }
          }
          return {
            status: 200,
            body: {
              files: [
                {
                  id: "file-b",
                  version: files.get("file-b")!.version,
                  size: files.get("file-b")!.bytes.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              ],
            },
          };
        },
      },
    });
    await app2.press("id:nav-settings");
    await app2.waitFor("id:settings-page");
    await app2.press("id:settings-nav-backup");
    await app2.waitFor("id:settings-sync-password");
    expect(accountBListCalls).toBe(0);
    await app2.type("id:settings-sync-password", "sync-pass-t8-b");
    await app2.press("id:settings-sync-submit-setup");
    await app2.waitUntil(
      () => app2.shows("id:settings-sync-auto") && app2.enabled("id:settings-sync-auto"),
    );
    expect(disk[SYNC_AUTO_ACCOUNT_STORAGE_KEY]).toBe(accountA);
    // Turning the switch on once (proving it started off for accountB) binds it to accountB.
    await app2.press("id:settings-sync-auto");
    await app2.waitUntil(
      () =>
        disk[SYNC_AUTO_STORAGE_KEY] === "true" && disk[SYNC_AUTO_ACCOUNT_STORAGE_KEY] === accountB,
    );
  } finally {
    await closeSession(sessionA.handle).catch(() => {});
    await closeSession(sessionB.handle).catch(() => {});
    await clearSyncLedger(accountA);
    await clearSyncLedger(accountB);
    await removeSyncKey(accountA, sessionA.salt);
    await removeSyncKey(accountB, sessionB.salt);
  }
});

test("settings sync section: renders create and ready states cleanly across light, dark, and compact Chinese views", async () => {
  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  const createAccount = `sync-visual-create-3085`;
  const readyAccount = `sync-visual-ready-3085`;
  const writerReady = crypto.randomUUID();
  const registry = getIntegrationRegistry();
  const defaults = await readConfiguration({ getItem: async () => null }, registry);
  expect(defaults.ok).toBe(true);
  if (!defaults.ok) return;

  const sessionReady = await createSyncSession("sync-pass-visual", {
    account: readyAccount,
    remember: false,
  });
  const headReady: SyncHead = {
    version: 1,
    writer: writerReady,
    clock: { [writerReady]: 1 },
    includeCredentials: false,
    payload: { configuration: defaults.value },
  };
  const headReadySummary = summarizeSyncHead("visual-head-1", headReady);

  await clearSyncLedger(createAccount);
  await clearSyncLedger(readyAccount);
  await saveSyncLedger(readyAccount, {
    ...emptySyncLedger(readyAccount),
    writer: writerReady,
    ownedFileId: "visual-head-1",
    datasetSalt: sessionReady.salt,
    includeCredentials: false,
    policyAccepted: true,
    acceptedClock: { [writerReady]: 1 },
    acceptedDigest: headReadySummary.payloadDigest,
    knownHeads: [{ ...headReadySummary, version: "1" }],
    lastConfirmedAt: 1700000000000,
  });

  try {
    const cardBgByTheme: Record<"light" | "dark", string | null | undefined> = {
      light: undefined,
      dark: undefined,
    };
    const noteColorByTheme: Record<"light" | "dark", string> = {
      light: "",
      dark: "",
    };

    for (const theme of ["light", "dark"] as const) {
      const createApp = await open(APP_ENTRY, {
        ...viewport,
        colorScheme: theme,
        storage: {
          "settings.language": "zh-CN",
          "settings.appearance": theme,
          [SYNC_ACCOUNT_STORAGE_KEY]: createAccount,
        },
        modules: {
          "langnext-native": {
            "OAuthCallbackNative.oauthClient": testOAuthClient,
            "SecureStoreNative.protectedStoreAvailable": () => true,
            "SecureStoreNative.googleRefreshToken": (acc: string) =>
              acc === createAccount ? "rt-create" : null,
          },
        },
        network: {
          "POST https://oauth2.googleapis.com/token": {
            status: 200,
            body: { access_token: "at-create", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
          },
          "https://www.googleapis.com/drive/v3/files*": {
            status: 200,
            body: { files: [] },
          },
        },
      });
      await createApp.press("id:nav-settings");
      await createApp.waitFor("id:settings-page");
      await createApp.press("id:settings-nav-backup");
      await createApp.waitFor("id:settings-sync-include-credentials");
      expect(createApp.shows("id:settings-sync-status-badge")).toBe(true);
      expect(createApp.shows("id:toggle-credential-visibility-button")).toBe(true);
      expect(createApp.texts()).toContain("未创建同步数据集");
      expect(createApp.texts()).toContain("端到端加密说明");
      expect(createApp.texts()).toContain("创建后不可更改");

      cardBgByTheme[theme] = createApp.viewStyle("id:settings-sync-card")?.backgroundColor;
      noteColorByTheme[theme] = createApp.spanStyle(
        "id:settings-sync-card >> text:端到端加密说明",
      ).color;

      // Eye toggle is available before typing so users can verify password input upfront.
      await createApp.press("id:toggle-credential-visibility-button");
      await createApp.type("id:settings-sync-password", "test-pass");
      expect(createApp.value("id:settings-sync-password")).toBe("test-pass");
      await createApp.clear("id:settings-sync-password");
      await createApp.press("id:toggle-credential-visibility-button");
      await createApp.scroll("id:settings-detail", 320);

      const createCardBox = createApp.layout("id:settings-sync-card");
      expect(createCardBox).not.toBeNull();
      for (const selector of [
        "id:settings-sync-status-badge",
        "id:settings-sync-disconnect",
        "id:settings-sync-setup-note",
        "id:settings-sync-password",
        "id:settings-sync-remember",
        "id:settings-sync-include-credentials",
        "id:settings-sync-submit-setup",
      ]) {
        const box = createApp.layout(selector);
        expect(box?.hidden).toBe(false);
        expect(box!.width).toBeGreaterThan(0);
        expect(box!.height).toBeGreaterThan(0);
        expect(box!.x).toBeGreaterThanOrEqual(createCardBox!.x);
        expect(box!.x + box!.width).toBeLessThanOrEqual(createCardBox!.x + createCardBox!.width);
      }
      expect(createApp.layout("id:settings-sync-submit-setup")?.clipped).toBe(false);

      if (screenshotDir) {
        await createApp.screenshot(`${screenshotDir}/sync-create-${theme}.png`);
      }
    }

    expect(cardBgByTheme.light).toBeTruthy();
    expect(cardBgByTheme.dark).toBeTruthy();
    expect(cardBgByTheme.light).not.toBe(cardBgByTheme.dark);
    expect(noteColorByTheme.light).not.toBe(noteColorByTheme.dark);

    // Compact minimum viewport with reduced motion in dark mode
    const compactApp = await open(APP_ENTRY, {
      ...viewport,
      width: 720,
      height: 520,
      colorScheme: "dark",
      reducedMotion: true,
      storage: {
        "settings.language": "zh-CN",
        "settings.appearance": "dark",
        [SYNC_ACCOUNT_STORAGE_KEY]: createAccount,
      },
      modules: {
        "langnext-native": {
          "OAuthCallbackNative.oauthClient": testOAuthClient,
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (acc: string) =>
            acc === createAccount ? "rt-create" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-create", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "https://www.googleapis.com/drive/v3/files*": {
          status: 200,
          body: { files: [] },
        },
      },
    });
    await compactApp.press("id:nav-settings");
    await compactApp.waitFor("id:settings-page");
    await compactApp.press("id:settings-nav-backup");
    await compactApp.waitFor("id:settings-sync-include-credentials");
    expect(compactApp.shows("id:settings-sync-submit-setup")).toBe(true);
    await compactApp.scroll("id:settings-detail", 260);
    await compactApp.scroll("id:settings-detail", 260);
    const compactCardBox = compactApp.layout("id:settings-sync-card");
    expect(compactCardBox).not.toBeNull();
    for (const selector of [
      "id:settings-sync-password",
      "id:settings-sync-remember",
      "id:settings-sync-include-credentials",
      "id:settings-sync-submit-setup",
    ]) {
      const box = compactApp.layout(selector);
      expect(box?.hidden).toBe(false);
      expect(box!.width).toBeGreaterThan(0);
      expect(box!.height).toBeGreaterThan(0);
      expect(box!.x).toBeGreaterThanOrEqual(compactCardBox!.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(compactCardBox!.x + compactCardBox!.width);
    }
    expect(compactApp.layout("id:settings-sync-submit-setup")?.clipped).toBe(false);
    if (screenshotDir) {
      await compactApp.screenshot(`${screenshotDir}/sync-create-compact-dark.png`);
    }

    // Ready state after unlock in light and dark mode
    for (const theme of ["light", "dark"] as const) {
      const sealedReady = await sealSync(
        sessionReady.handle,
        readyAccount,
        "visual-head-1",
        new TextEncoder().encode(encodeSyncHead(headReady)),
      );
      const readyApp = await open(APP_ENTRY, {
        ...viewport,
        colorScheme: theme,
        storage: {
          "settings.language": "zh-CN",
          "settings.appearance": theme,
          [SYNC_ACCOUNT_STORAGE_KEY]: readyAccount,
        },
        modules: {
          "langnext-native": {
            "OAuthCallbackNative.oauthClient": testOAuthClient,
            "SecureStoreNative.protectedStoreAvailable": () => true,
            "SecureStoreNative.googleRefreshToken": (acc: string) =>
              acc === readyAccount ? "rt-ready" : null,
          },
        },
        network: {
          "POST https://oauth2.googleapis.com/token": {
            status: 200,
            body: { access_token: "at-ready", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
          },
          "https://www.googleapis.com/drive/v3/files*": (req) => {
            if (
              req.url.includes("/drive/v3/files/visual-head-1") &&
              req.url.includes("alt=media")
            ) {
              return { status: 200, body: sealedReady };
            }
            if (req.url.includes("/drive/v3/files/visual-head-1")) {
              return {
                status: 200,
                body: {
                  id: "visual-head-1",
                  version: "1",
                  size: sealedReady.length,
                  appProperties: { langnextProtocol: "config-v1" },
                },
              };
            }
            return {
              status: 200,
              body: {
                files: [
                  {
                    id: "visual-head-1",
                    version: "1",
                    size: sealedReady.length,
                    appProperties: { langnextProtocol: "config-v1" },
                  },
                ],
              },
            };
          },
        },
      });
      await readyApp.press("id:nav-settings");
      await readyApp.waitFor("id:settings-page");
      await readyApp.press("id:settings-nav-backup");
      await readyApp.waitFor("id:settings-sync-password");
      await readyApp.type("id:settings-sync-password", "sync-pass-visual");
      await readyApp.press("id:settings-sync-submit-setup");
      await readyApp.waitUntil(
        () => readyApp.shows("id:settings-sync-now") && readyApp.enabled("id:settings-sync-now"),
      );
      expect(readyApp.texts()).toContain("已启用");
      await readyApp.scroll("id:settings-detail", 300);
      const readyCardBox = readyApp.layout("id:settings-sync-card");
      expect(readyCardBox).not.toBeNull();
      for (const selector of [
        "id:settings-sync-last-confirmed",
        "id:settings-sync-auto",
        "id:settings-sync-now",
      ]) {
        const box = readyApp.layout(selector);
        expect(box?.hidden).toBe(false);
        expect(box!.width).toBeGreaterThan(0);
        expect(box!.height).toBeGreaterThan(0);
        expect(box!.x).toBeGreaterThanOrEqual(readyCardBox!.x);
        expect(box!.x + box!.width).toBeLessThanOrEqual(readyCardBox!.x + readyCardBox!.width);
      }
      expect(readyApp.layout("id:settings-sync-now")?.clipped).toBe(false);
      if (screenshotDir) {
        await readyApp.screenshot(`${screenshotDir}/sync-ready-${theme}.png`);
      }
    }
  } finally {
    await closeSession(sessionReady.handle).catch(() => {});
    await clearSyncLedger(createAccount);
    await clearSyncLedger(readyAccount);
    await removeSyncKey(readyAccount, sessionReady.salt);
  }
});
