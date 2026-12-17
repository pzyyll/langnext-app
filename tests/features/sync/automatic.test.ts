import { Storage } from "nsh";
import { expect, open, test } from "nsh/test";
import { ConfigurationJournalNative } from "langnext-native";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import {
  acknowledgeConfigurationReview,
  beginConfigurationWrite,
  onConfigurationCommitted,
  type ConfigurationCommittedEvent,
} from "../../../src/framework/configuration-access";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { createChannelCollection } from "../../../src/framework/integrations/channel-collection";
import { createCredentialVault } from "../../../src/framework/integrations/credential-vault";
import {
  applyPreparedConfigurationReplacement,
  stageConfigurationReplacement,
  stageUndoConfigurationReplacement,
} from "../../../src/features/configuration/replacement-application";
import { previewReplacement } from "../../../src/features/configuration/replacement";
import { loadModelsState, updateChannel } from "../../../src/features/models/store";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import { ocrChannels } from "../../../src/features/ocr/store";
import { presetsStore } from "../../../src/features/presets/store";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { LANGUAGE_STORAGE_KEY, selectLanguage } from "../../../src/features/settings/language";
import {
  notifyAutomaticSyncForeground,
  resumeAutomaticSync,
  startAutomaticSync,
  stopAutomaticSync,
} from "../../../src/features/sync/automatic";
import { buildCredentialSummary } from "../../../src/features/sync/credential-summary";
import { syncNow } from "../../../src/features/sync/engine";
import { encodeSyncHead, summarizeSyncHead, type SyncHead } from "../../../src/features/sync/head";
import {
  clearSyncLedger,
  emptySyncLedger,
  loadSyncLedger,
  saveSyncLedger,
} from "../../../src/features/sync/ledger";
import {
  SYNC_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_STORAGE_KEY,
} from "../../../src/features/sync/preferences";
import {
  SyncProviderError,
  type SyncFileContents,
  type SyncFileEntry,
  type SyncProvider,
  type SyncWriteResult,
} from "../../../src/features/sync/provider";
import { GOOGLE_DRIVE_SCOPE } from "../../../src/integrations/sync/google-drive/auth";
import {
  closeSession,
  createSyncSession,
  removeRecovery,
  removeSyncKey,
  sealSync,
} from "../../../src/platform/configuration-crypto";

initializeIntegrations();

const APP_ENTRY = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

async function cleanupJournal(): Promise<void> {
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (record !== null) {
    await ConfigurationJournalNative.clearConfigurationJournal(record.transactionId);
    try {
      await removeRecovery(record.transactionId);
    } catch {
      // fixture cleanup
    }
  }
}

test("automatic sync: unexplained startup diff against accepted baseline pauses without auto-publishing", async () => {
  await cleanupJournal();
  const account = `auto-startup-diff-${crypto.randomUUID()}`;
  const writer = crypto.randomUUID();
  const registry = getIntegrationRegistry();
  const initialDisk: Record<string, string> = {
    "settings.language": "en",
    [PROVIDERS_STORAGE_KEY]: JSON.stringify([]),
    [MODELS_STORAGE_KEY]: JSON.stringify([]),
  };
  const cfgBase = await readConfiguration(
    { getItem: async (key) => initialDisk[key] ?? null },
    registry,
  );
  expect(cfgBase.ok).toBe(true);
  if (!cfgBase.ok) return;

  const session = await createSyncSession("auto-pass-1", { account, remember: true });
  const head: SyncHead = {
    version: 1,
    writer,
    clock: { [writer]: 1 },
    includeCredentials: false,
    payload: { configuration: cfgBase.value },
  };
  const headSummary = summarizeSyncHead("owned-file-1", head);
  const sealed = await sealSync(
    session.handle,
    account,
    "owned-file-1",
    new TextEncoder().encode(encodeSyncHead(head)),
  );
  const files = new Map<string, { version: string; bytes: string }>([
    ["owned-file-1", { version: "1", bytes: sealed }],
  ]);

  // Simulate unexplained startup drift while app was closed: disk changed to zh-CN without live edit.
  const disk: Record<string, string> = {
    ...initialDisk,
    "settings.language": "zh-CN",
    [SYNC_ACCOUNT_STORAGE_KEY]: account,
    [SYNC_AUTO_STORAGE_KEY]: "true",
    [SYNC_AUTO_ACCOUNT_STORAGE_KEY]: account,
  };

  await clearSyncLedger(account);
  await saveSyncLedger(account, {
    ...emptySyncLedger(account),
    writer,
    ownedFileId: "owned-file-1",
    datasetSalt: session.salt,
    includeCredentials: false,
    policyAccepted: true,
    acceptedClock: { [writer]: 1 },
    acceptedDigest: headSummary.payloadDigest,
    knownHeads: [{ ...headSummary, version: "1" }],
    lastConfirmedAt: 1700000000000,
  });

  let writes = 0;
  let listCalls = 0;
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
          "OAuthCallbackNative.oauthClient": () => ({
            clientId: "test-client-id",
            clientSecret: "test-client-secret",
          }),
          "SecureStoreNative.protectedStoreAvailable": () => true,
          "SecureStoreNative.googleRefreshToken": (requestedAccount: string) =>
            requestedAccount === account ? "refresh-tok-auto" : null,
        },
      },
      network: {
        "POST https://oauth2.googleapis.com/token": {
          status: 200,
          body: { access_token: "at-auto", expires_in: 3600, scope: GOOGLE_DRIVE_SCOPE },
        },
        "PATCH https://www.googleapis.com/upload/drive/v3/files/*": (req) => {
          writes += 1;
          files.set("owned-file-1", { version: "2", bytes: req.body ?? "" });
          return { status: 200, body: { id: "owned-file-1", version: "2" } };
        },
        "https://www.googleapis.com/drive/v3/files*": (req) => {
          listCalls += 1;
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
    // Give startup automatic sync time to run its startup tick.
    await app.waitFor("id:nav-settings");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(writes).toBe(0);
    expect(listCalls).toBe(0);
    expect((await loadSyncLedger(account))?.acceptedClock).toEqual({ [writer]: 1 });
  } finally {
    await cleanupJournal();
    await closeSession(session.handle).catch(() => {});
    await clearSyncLedger(account);
    await removeSyncKey(account, session.salt);
  }
});

class MemoryAutoProvider implements SyncProvider {
  readonly files = new Map<string, { version: string; bytes: Uint8Array }>();
  listCalls = 0;
  writes = 0;

  constructor(readonly account: string) {}

  async listFiles(): Promise<SyncFileEntry[]> {
    this.listCalls += 1;
    return [...this.files.entries()].map(([id, file]) => ({
      id,
      version: file.version,
      size: file.bytes.byteLength,
    }));
  }

  async reserveFileId(): Promise<string> {
    return "owned-auto-1";
  }

  async readFile(fileId: string, expectedVersion?: string): Promise<SyncFileContents> {
    const file = this.files.get(fileId);
    if (!file) throw new SyncProviderError("not_found");
    if (expectedVersion !== undefined && expectedVersion !== file.version) {
      throw new SyncProviderError("version_changed");
    }
    return { fileId, version: file.version, bytes: file.bytes.slice() };
  }

  async createFile(fileId: string, bytes: Uint8Array): Promise<SyncWriteResult> {
    this.writes += 1;
    this.files.set(fileId, { version: "1", bytes: bytes.slice() });
    return { status: "ok", fileId, version: "1" };
  }

  async updateFile(fileId: string, bytes: Uint8Array): Promise<SyncWriteResult> {
    this.writes += 1;
    const prev = this.files.get(fileId);
    if (!prev) throw new SyncProviderError("not_found");
    const version = String(Number(prev.version) + 1);
    this.files.set(fileId, { version, bytes: bytes.slice() });
    return { status: "ok", fileId, version };
  }
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("condition timed out");
}

test("automatic sync: live edits publish with reloaded ledger, while partial failures, imports and undo stay paused", async () => {
  stopAutomaticSync();
  await cleanupJournal();
  await Storage.clear();
  const account = `auto-guard-${crypto.randomUUID()}`;
  const writer = crypto.randomUUID();
  const session = await createSyncSession("auto-guard-pass");
  const provider = new MemoryAutoProvider(account);
  const registry = getIntegrationRegistry();
  const reader = { getItem: (key: string) => Storage.getItem(key) };

  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem(SYNC_ACCOUNT_STORAGE_KEY, account);
    await Storage.setItem(SYNC_AUTO_STORAGE_KEY, "true");
    await Storage.setItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY, account);
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    const baseCfg = await readConfiguration(reader, registry);
    expect(baseCfg.ok).toBe(true);
    if (!baseCfg.ok) return;

    const head1: SyncHead = {
      version: 1,
      writer,
      clock: { [writer]: 1 },
      includeCredentials: false,
      payload: { configuration: baseCfg.value },
    };
    const head1Summary = summarizeSyncHead("owned-auto-1", head1);
    provider.files.set("owned-auto-1", {
      version: "1",
      bytes: new TextEncoder().encode(
        await sealSync(
          session.handle,
          account,
          "owned-auto-1",
          new TextEncoder().encode(encodeSyncHead(head1)),
        ),
      ),
    });

    await clearSyncLedger(account);
    await saveSyncLedger(account, {
      ...emptySyncLedger(account),
      writer,
      ownedFileId: "owned-auto-1",
      datasetSalt: session.salt,
      includeCredentials: false,
      policyAccepted: true,
      acceptedClock: { [writer]: 1 },
      acceptedDigest: head1Summary.payloadDigest,
      knownHeads: [{ ...head1Summary, version: "1" }],
      lastConfirmedAt: 1700000000000,
    });

    let fakeNow = 100_000;
    const started = await startAutomaticSync(session, {
      debounceMs: 10,
      foregroundMinMs: 10,
      providerFactory: () => provider,
      refresh: async () => {},
      reader,
      now: () => fakeNow,
    });
    expect(started).toBe(true);
    await waitUntil(() => provider.listCalls >= 1);
    expect(provider.writes).toBe(0);

    // 1. Clean live edit auto-publishes once via debounced comparison.
    await selectLanguage("zh-CN");
    await waitUntil(
      async () =>
        provider.writes === 1 && (await loadSyncLedger(account))?.acceptedClock?.[writer] === 2,
    );
    expect((await loadSyncLedger(account))?.acceptedClock).toEqual({ [writer]: 2 });

    // 2. Manual sync advances disk ledger externally; automatic sync reloads latest ledger inside lock.
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const currentLedger = (await loadSyncLedger(account))!;
    const manualOutcome = await syncNow(
      {
        account,
        writer,
        sessionHandle: session.handle,
        provider,
        registry,
        reader,
        now: () => 1700000001000,
      },
      currentLedger,
    );
    expect(manualOutcome.status).toBe("published");
    expect((await loadSyncLedger(account))?.acceptedClock).toEqual({ [writer]: 3 });

    const listBeforeFg = provider.listCalls;
    fakeNow += 100;
    notifyAutomaticSyncForeground();
    await waitUntil(() => provider.listCalls > listBeforeFg);
    expect(provider.writes).toBe(2);

    await selectLanguage("zh-CN");
    await waitUntil(async () => (await loadSyncLedger(account))?.acceptedClock?.[writer] === 4);
    expect(provider.writes).toBe(3);

    // 3. Failed partial save pauses automatic sync (even when another owner saves cleanly).
    const failedWrite = beginConfigurationWrite("models");
    failedWrite.fail();
    const writesBeforeFail = provider.writes;
    await selectLanguage("en");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(provider.writes).toBe(writesBeforeFail);
    acknowledgeConfigurationReview("models");

    // Reconcile manually and restart clean automatic sync.
    stopAutomaticSync();
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const manualAfterFail = await syncNow(
      {
        account,
        writer,
        sessionHandle: session.handle,
        provider,
        registry,
        reader,
        now: () => 1700000002000,
      },
      (await loadSyncLedger(account))!,
    );
    expect(manualAfterFail.status).toBe("published");
    await startAutomaticSync(session, {
      debounceMs: 10,
      foregroundMinMs: 10,
      providerFactory: () => provider,
      refresh: async () => {},
      reader,
      now: () => (fakeNow += 100),
    });
    const writesClean = provider.writes;

    // 4. Local file import (`origin: "file"`) and undo (`origin: "undo"`) must NEVER auto-publish.
    const cur = await readConfiguration(reader, registry);
    expect(cur.ok).toBe(true);
    if (!cur.ok) return;
    const importedCfg = JSON.parse(JSON.stringify(cur.value)) as typeof cur.value;
    importedCfg.general.language = "system";
    const importPreview = previewReplacement({ current: cur.value, next: importedCfg, registry });
    const stagedImport = await stageConfigurationReplacement({
      previous: cur.value,
      next: importedCfg,
      reader,
      registry,
      approvalDigest: importPreview.digest,
      origin: "file",
    });
    expect(stagedImport.status).toBe("staged");
    const appliedImport = await applyPreparedConfigurationReplacement();
    expect(appliedImport.status).toBe("committed");

    fakeNow += 100;
    notifyAutomaticSyncForeground();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(provider.writes).toBe(writesClean);

    // Manually reconcile the imported state so Undo can revert from a synced baseline.
    stopAutomaticSync();
    const manualImportSync = await syncNow(
      {
        account,
        writer,
        sessionHandle: session.handle,
        provider,
        registry,
        reader,
        now: () => 1700000003000,
      },
      (await loadSyncLedger(account))!,
    );
    expect(manualImportSync.status).toBe("published");
    const writesAfterImportManual = provider.writes;
    expect(writesAfterImportManual).toBe(writesClean + 1);

    await startAutomaticSync(session, {
      debounceMs: 10,
      foregroundMinMs: 10,
      providerFactory: () => provider,
      refresh: async () => {},
      reader,
      now: () => (fakeNow += 100),
    });

    // Undo (`origin: "undo"`) reverts from "system" to "en" and must NEVER auto-publish,
    // nor may a subsequent live edit auto-publish the unreviewed rollback!
    const stagedUndo = await stageUndoConfigurationReplacement({ reader, registry });
    expect(stagedUndo.status).toBe("staged");
    const appliedUndo = await applyPreparedConfigurationReplacement();
    expect(appliedUndo.status).toBe("committed");
    fakeNow += 100;
    notifyAutomaticSyncForeground();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(provider.writes).toBe(writesAfterImportManual);

    await selectLanguage("zh-CN");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(provider.writes).toBe(writesAfterImportManual);
  } finally {
    stopAutomaticSync();
    acknowledgeConfigurationReview("models");
    await cleanupJournal();
    await Storage.clear();
    await closeSession(session.handle).catch(() => {});
    await clearSyncLedger(account);
  }
});

test("automatic sync: key-only edits make zero requests when keys are off and pause cleanly when keys are on", async () => {
  stopAutomaticSync();
  await cleanupJournal();
  await Storage.clear();
  const account = `auto-keys-${crypto.randomUUID()}`;
  const writer = crypto.randomUUID();
  const session = await createSyncSession("auto-keys-pass");
  const provider = new MemoryAutoProvider(account);
  const registry = getIntegrationRegistry();
  const reader = { getItem: (key: string) => Storage.getItem(key) };

  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    await Storage.setItem(
      PROVIDERS_STORAGE_KEY,
      JSON.stringify([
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
    );
    await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem("models.v2.credentials.ch-a", "sk-first");
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    // Verify channel-collection credential-only saves emit credentialOnly: true.
    const events: ConfigurationCommittedEvent[] = [];
    const offEvents = onConfigurationCommitted((ev) => events.push(ev));
    const channels = createChannelCollection({
      capability: "ocr",
      storage: Storage,
      storageKey: "test.auto.channels",
      vault: createCredentialVault({ storage: Storage, namespace: "secret.auto.test" }),
      definitions: () => [
        {
          id: "chan-1",
          labelKey: "settings.title" as never,
          configurable: true,
          config: {
            defaults: () => ({ endpoint: "https://ocr.example" }),
            parse: (raw: unknown) =>
              typeof raw === "object" && raw !== null ? (raw as { endpoint: string }) : null,
          },
          credential: { fields: ["apiKey"] },
          isConfigured: () => true,
          describe: () => "",
        } as never,
      ],
      policy: { enableOnFirstSave: true, requireReadableCredentialOnEnable: true },
    });
    await channels.load();
    expect(
      await channels.save(
        "chan-1",
        { endpoint: "https://ocr.example" },
        { mode: "replace", value: { apiKey: "secret-1" } },
      ),
    ).toEqual({ ok: true });
    expect(
      await channels.save(
        "chan-1",
        { endpoint: "https://ocr.example" },
        { mode: "replace", value: { apiKey: "secret-2" } },
      ),
    ).toEqual({ ok: true });
    expect(events.at(-1)).toEqual({ owner: "channels", credentialOnly: true });
    offEvents();

    const baseCfg = await readConfiguration(reader, registry);
    expect(baseCfg.ok).toBe(true);
    if (!baseCfg.ok) return;

    // 1. Keys OFF: provider key rotation produces ZERO listFiles/readFile/write requests.
    const offHead: SyncHead = {
      version: 1,
      writer,
      clock: { [writer]: 1 },
      includeCredentials: false,
      payload: { configuration: baseCfg.value },
    };
    const offSummary = summarizeSyncHead("owned-off", offHead);
    provider.files.set("owned-off", {
      version: "1",
      bytes: new TextEncoder().encode(
        await sealSync(
          session.handle,
          account,
          "owned-off",
          new TextEncoder().encode(encodeSyncHead(offHead)),
        ),
      ),
    });
    await Storage.setItem(SYNC_ACCOUNT_STORAGE_KEY, account);
    await Storage.setItem(SYNC_AUTO_STORAGE_KEY, "true");
    await Storage.setItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY, account);
    await clearSyncLedger(account);
    await saveSyncLedger(account, {
      ...emptySyncLedger(account),
      writer,
      ownedFileId: "owned-off",
      datasetSalt: session.salt,
      includeCredentials: false,
      policyAccepted: true,
      acceptedClock: { [writer]: 1 },
      acceptedDigest: offSummary.payloadDigest,
      knownHeads: [{ ...offSummary, version: "1" }],
      lastConfirmedAt: 1700000000000,
    });

    await startAutomaticSync(session, {
      debounceMs: 10,
      providerFactory: () => provider,
      refresh: async () => {},
      reader,
    });
    await waitUntil(() => provider.listCalls === 1);
    const listBeforeKeyEdit = provider.listCalls;

    await updateChannel({
      id: "ch-a",
      expectedRevision: 1,
      displayName: "A Provider",
      defaultApi: "openai-completions",
      baseUrl: "https://a.example.test/v1",
      credentialUpdate: { mode: "replace", value: "sk-second-keys-off" },
      enabled: true,
      allowInsecureHttp: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(provider.listCalls).toBe(listBeforeKeyEdit);
    expect(provider.writes).toBe(0);
    stopAutomaticSync();

    // 2. Keys ON: provider key rotation pauses on credential_review_required with ZERO writes.
    const onCreds = [{ kind: "provider" as const, id: "ch-a", key: "sk-second-keys-off" }];
    const onHead: SyncHead = {
      version: 1,
      writer,
      clock: { [writer]: 1 },
      includeCredentials: true,
      payload: { configuration: baseCfg.value, credentials: onCreds },
    };
    const onSummary = summarizeSyncHead("owned-on", onHead);
    provider.files.clear();
    provider.files.set("owned-on", {
      version: "1",
      bytes: new TextEncoder().encode(
        await sealSync(
          session.handle,
          account,
          "owned-on",
          new TextEncoder().encode(encodeSyncHead(onHead)),
        ),
      ),
    });
    await clearSyncLedger(account);
    await saveSyncLedger(account, {
      ...emptySyncLedger(account),
      writer,
      ownedFileId: "owned-on",
      datasetSalt: session.salt,
      includeCredentials: true,
      policyAccepted: true,
      acceptedClock: { [writer]: 1 },
      acceptedDigest: onSummary.payloadDigest,
      knownHeads: [{ ...onSummary, version: "1" }],
      lastConfirmedAt: 1700000000000,
      credentialSummary: await buildCredentialSummary(baseCfg.value, onCreds),
    });

    await startAutomaticSync(session, {
      debounceMs: 10,
      foregroundMinMs: 10,
      providerFactory: () => provider,
      refresh: async () => {},
      reader,
    });
    await waitUntil(() => provider.listCalls > listBeforeKeyEdit);
    const listBeforeKeysOnRotate = provider.listCalls;

    await updateChannel({
      id: "ch-a",
      expectedRevision: 2,
      displayName: "A Provider",
      defaultApi: "openai-completions",
      baseUrl: "https://a.example.test/v1",
      credentialUpdate: { mode: "replace", value: "sk-third-keys-on" },
      enabled: true,
      allowInsecureHttp: false,
    });
    await waitUntil(() => provider.listCalls > listBeforeKeysOnRotate);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(provider.writes).toBe(0);

    // Subsequent edits remain paused until manual resume().
    await selectLanguage("zh-CN");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(provider.writes).toBe(0);
    expect(provider.listCalls).toBe(listBeforeKeysOnRotate + 1);
  } finally {
    stopAutomaticSync();
    await cleanupJournal();
    await Storage.clear();
    await closeSession(session.handle).catch(() => {});
    await clearSyncLedger(account);
  }
});

test("automatic sync: account-scoped gating, in-flight cancellation preserving uploadIntent, and manual resume", async () => {
  stopAutomaticSync();
  await cleanupJournal();
  await Storage.clear();
  const account = `auto-life-${crypto.randomUUID()}`;
  const otherAccount = `auto-other-${crypto.randomUUID()}`;
  const writer = crypto.randomUUID();
  const session = await createSyncSession("auto-life-pass");
  const provider = new MemoryAutoProvider(account);
  const registry = getIntegrationRegistry();
  const reader = { getItem: (key: string) => Storage.getItem(key) };

  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem(SYNC_ACCOUNT_STORAGE_KEY, account);
    await Storage.setItem(SYNC_AUTO_STORAGE_KEY, "true");
    await Storage.setItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY, otherAccount);
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    const baseCfg = await readConfiguration(reader, registry);
    expect(baseCfg.ok).toBe(true);
    if (!baseCfg.ok) return;

    const head1: SyncHead = {
      version: 1,
      writer,
      clock: { [writer]: 1 },
      includeCredentials: false,
      payload: { configuration: baseCfg.value },
    };
    const head1Summary = summarizeSyncHead("owned-life", head1);
    provider.files.set("owned-life", {
      version: "1",
      bytes: new TextEncoder().encode(
        await sealSync(
          session.handle,
          account,
          "owned-life",
          new TextEncoder().encode(encodeSyncHead(head1)),
        ),
      ),
    });

    await clearSyncLedger(account);
    await saveSyncLedger(account, {
      ...emptySyncLedger(account),
      writer,
      ownedFileId: "owned-life",
      datasetSalt: session.salt,
      includeCredentials: false,
      policyAccepted: true,
      acceptedClock: { [writer]: 1 },
      acceptedDigest: head1Summary.payloadDigest,
      knownHeads: [{ ...head1Summary, version: "1" }],
      lastConfirmedAt: 1700000000000,
    });

    // 1. Account mismatch in auto-sync binding refuses to start.
    expect(
      await startAutomaticSync(session, {
        debounceMs: 10,
        providerFactory: () => provider,
        refresh: async () => {},
        reader,
      }),
    ).toBe(false);
    expect(provider.listCalls).toBe(0);

    // 2. Stopping while startAutomaticSync is awaiting refresh cancels start without polling.
    await Storage.setItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY, account);
    let startSignal: AbortSignal | undefined;
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const pendingStart = startAutomaticSync(session, {
      debounceMs: 10,
      providerFactory: () => provider,
      refresh: async (_acc, signal) => {
        startSignal = signal;
        await refreshGate;
      },
      reader,
    });
    await waitUntil(() => startSignal !== undefined);
    stopAutomaticSync();
    expect(startSignal?.aborted).toBe(true);
    releaseRefresh();
    expect(await pendingStart).toBe(false);
    expect(provider.listCalls).toBe(0);

    // 3. Aborting mid-upload via stopAutomaticSync cancels HTTP signal and leaves uploadIntent intact.
    let activeSignal: AbortSignal | undefined;
    let uploadSignal: AbortSignal | undefined;
    const cancellingProvider: SyncProvider = {
      account,
      listFiles: () => provider.listFiles(),
      reserveFileId: () => provider.reserveFileId(),
      readFile: (id, ver) => provider.readFile(id, ver),
      createFile: (id, bytes) => provider.createFile(id, bytes),
      updateFile: async (fileId) => {
        uploadSignal = activeSignal;
        await new Promise<void>((resolve) => {
          if (uploadSignal?.aborted) {
            resolve();
            return;
          }
          uploadSignal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { status: "uncertain", fileId, reason: "aborted" };
      },
    };
    expect(
      await startAutomaticSync(session, {
        debounceMs: 10,
        providerFactory: (_acc, signal) => {
          activeSignal = signal;
          return cancellingProvider;
        },
        refresh: async () => {},
        reader,
      }),
    ).toBe(true);
    await waitUntil(() => provider.listCalls >= 1);

    await selectLanguage("zh-CN");
    await waitUntil(() => uploadSignal !== undefined);
    expect((await loadSyncLedger(account))?.uploadIntent).not.toBeNull();
    stopAutomaticSync();
    expect(uploadSignal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await loadSyncLedger(account))?.uploadIntent).not.toBeNull();

    // Recover uncertain upload manually so clean baseline is restored (update File to match).
    const recoveredLedger = (await loadSyncLedger(account))!;
    const intent = recoveredLedger.uploadIntent!;
    provider.files.set(intent.fileId, {
      version: "2",
      bytes: new TextEncoder().encode(intent.bytes),
    });
    const manualRecovered = await syncNow(
      {
        account,
        writer,
        sessionHandle: session.handle,
        provider,
        registry,
        reader,
        now: () => 1700000005000,
      },
      recoveredLedger,
    );
    expect(manualRecovered.status).toBe("up_to_date");

    // 4. Paused scheduler resumes after manual reconciliation and resumeAutomaticSync().
    const failedWrite = beginConfigurationWrite("models");
    failedWrite.fail();
    expect(
      await startAutomaticSync(session, {
        debounceMs: 10,
        providerFactory: () => provider,
        refresh: async () => {},
        reader,
      }),
    ).toBe(true);
    const listAtPausedStart = provider.listCalls;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(provider.listCalls).toBe(listAtPausedStart);

    // Fix owner review and invoke resumeAutomaticSync() -> scheduler runs startup check and resumes live syncs.
    acknowledgeConfigurationReview("models");
    resumeAutomaticSync();
    await waitUntil(() => provider.listCalls > listAtPausedStart);

    await selectLanguage("en");
    await waitUntil(async () => (await loadSyncLedger(account))?.acceptedClock?.[writer] === 3);
  } finally {
    stopAutomaticSync();
    acknowledgeConfigurationReview("models");
    await cleanupJournal();
    await Storage.clear();
    await closeSession(session.handle).catch(() => {});
    await clearSyncLedger(account);
  }
});
