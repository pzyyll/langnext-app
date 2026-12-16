import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import {
  ConfigurationJournalNative,
  DocumentHistoryNative,
  TranslationHistoryNative,
} from "langnext-native";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import {
  closeSession,
  createSyncSession,
  openSync,
  removeRecovery,
  sealSync,
} from "../../../src/platform/configuration-crypto";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";
import { IMAGE_HISTORY_STORAGE_KEY } from "../../../src/features/image-translation/history";
import { CREDENTIAL_KEY_PREFIX } from "../../../src/features/models/store";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { readConfigurationJournalPayload } from "../../../src/features/configuration/recovery";
import { applyPreparedConfigurationReplacement } from "../../../src/features/configuration/replacement-application";
import {
  confirmSyncReplacement,
  observeSyncHeads,
  prepareSyncUpload,
  recoverSyncUpload,
  resolveSyncConflict,
  sendPreparedSyncUpload,
  stageSyncReplacement,
  syncNow,
  type SyncEngineContext,
} from "../../../src/features/sync/engine";
import {
  decodeSyncHead,
  encodeSyncHead,
  summarizeSyncHead,
  syncPayloadDigest,
  type SyncHead,
} from "../../../src/features/sync/head";
import {
  clearSyncLedger,
  emptySyncLedger,
  loadSyncLedger,
  type SyncLedgerState,
} from "../../../src/features/sync/ledger";
import {
  SyncProviderError,
  type SyncFileContents,
  type SyncFileEntry,
  type SyncProvider,
  type SyncWriteResult,
} from "../../../src/features/sync/provider";

initializeIntegrations();
const registry = getIntegrationRegistry();
const ACCOUNT = `engine-test-${crypto.randomUUID()}`;
const WRITER = crypto.randomUUID();
const FILE_ID = "drive-file-1";

class MemorySyncProvider implements SyncProvider {
  readonly account = ACCOUNT;
  readonly files = new Map<string, { version: string; bytes: Uint8Array }>();
  reserveCalls = 0;
  writes = 0;
  conflictOnWrite = false;

  async listFiles(): Promise<SyncFileEntry[]> {
    return [...this.files.entries()].map(([id, file]) => ({
      id,
      version: file.version,
      size: file.bytes.byteLength,
    }));
  }

  async reserveFileId(): Promise<string> {
    this.reserveCalls += 1;
    return FILE_ID;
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
    if (this.files.has(fileId) || this.conflictOnWrite) {
      return { status: "uncertain", fileId, reason: "conflict" };
    }
    this.files.set(fileId, { version: "1", bytes: bytes.slice() });
    return { status: "ok", fileId, version: "1" };
  }

  async updateFile(fileId: string, bytes: Uint8Array): Promise<SyncWriteResult> {
    this.writes += 1;
    const file = this.files.get(fileId);
    if (!file) throw new SyncProviderError("not_found");
    if (this.conflictOnWrite) {
      return { status: "uncertain", fileId, reason: "conflict" };
    }
    const version = String(Number(file.version) + 1);
    this.files.set(fileId, { version, bytes: bytes.slice() });
    return { status: "ok", fileId, version };
  }
}

function reader(initial: Record<string, string> = {}) {
  const values: Record<string, string> = { ...initial };
  return {
    getItem: async (key: string) => values[key] ?? null,
    setItem: async (key: string, value: string) => {
      values[key] = value;
    },
  };
}

async function context(provider: MemorySyncProvider, initial: Record<string, string> = {}) {
  const session = await createSyncSession("sync-password");
  let now = 1700000000000;
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: reader(initial),
    now: () => now,
  };
  return {
    ctx,
    session,
    setNow: (value: number) => {
      now = value;
    },
  };
}

function newLedger(): SyncLedgerState {
  return {
    ...emptySyncLedger(ACCOUNT),
    writer: WRITER,
    includeCredentials: false,
    datasetSalt: "unused-in-this-fixture",
  };
}

async function cleanup() {
  try {
    await clearSyncLedger(ACCOUNT);
  } catch {
    // best effort
  }
}

test("sync engine: remote acceptance then restart recovers a verified receipt without another increment", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();
  const { ctx, session } = await context(provider);
  try {
    const prepared = await prepareSyncUpload(ctx, newLedger(), { [WRITER]: 1 });
    expect(prepared.intent.operation).toBe("create");
    expect(prepared.intent.expectedVersion).toBeNull();
    expect(provider.reserveCalls).toBe(1);
    expect(prepared.ledger.uploadIntent?.bytes).toBe(prepared.intent.bytes);
    expect((await loadSyncLedger(ACCOUNT))?.uploadIntent?.clock).toEqual({ [WRITER]: 1 });
    await expect(prepareSyncUpload(ctx, prepared.ledger, { [WRITER]: 2 })).rejects.toMatchObject({
      code: "upload_pending",
    });

    const sent = await sendPreparedSyncUpload(provider, prepared.ledger);
    expect(sent).toEqual({ status: "ok", fileId: FILE_ID, version: "1" });
    expect(provider.writes).toBe(1);
    // Crash before ledger advancement: the persisted ledger still has only the intent.
    const afterRestart = await loadSyncLedger(ACCOUNT);
    expect(afterRestart?.uploadIntent).toEqual(prepared.intent);
    expect(afterRestart?.acceptedClock).toEqual({});

    const recovered = await recoverSyncUpload(ctx, afterRestart!);
    expect(recovered.status).toBe("confirmed");
    expect(recovered.ledger.uploadIntent).toBeNull();
    expect(recovered.ledger.acceptedClock).toEqual({ [WRITER]: 1 });
    expect(recovered.ledger.acceptedDigest).toBe(prepared.intent.digest);
    expect(recovered.ledger.knownHeads.find((head) => head.fileId === FILE_ID)?.version).toBe("1");
    expect(recovered.ledger.lastConfirmedAt).toBe(1700000000000);
    expect(provider.writes).toBe(1);
    expect((await loadSyncLedger(ACCOUNT))?.uploadIntent).toBeNull();
    expect(await recoverSyncUpload(ctx, recovered.ledger)).toEqual({
      status: "none",
      ledger: recovered.ledger,
    });
  } finally {
    await closeSession(session.handle);
    await cleanup();
  }
});

test("sync engine: resolveSyncConflict joins the reviewed concurrent clocks and publishes one dominating head", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();
  const session = await createSyncSession("sync-password");
  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = { ...newLedger(), datasetSalt: session.salt };
    const first = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, first.ledger);
    const confirmed = await recoverSyncUpload(ctx, first.ledger);
    if (confirmed.status !== "confirmed") throw new Error("initial upload must confirm");
    const before = await readConfiguration(local, registry);
    if (!before.ok) throw new Error("configuration must read");
    await local.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
    const after = await readConfiguration(local, registry);
    if (!after.ok) throw new Error("changed configuration must read");
    const localDigest = syncPayloadDigest({ configuration: after.value });
    const writerB = crypto.randomUUID();
    const writerC = crypto.randomUUID();
    const headB: SyncHead = {
      version: 1,
      writer: writerB,
      clock: { [WRITER]: 1, [writerB]: 1 },
      includeCredentials: false,
      payload: { configuration: after.value },
    };
    const headC: SyncHead = {
      version: 1,
      writer: writerC,
      clock: { [WRITER]: 1, [writerC]: 1 },
      includeCredentials: false,
      payload: { configuration: before.value },
    };
    for (const [fileId, head] of [
      ["file-b", headB],
      ["file-c", headC],
    ] as const) {
      const sealed = await sealSync(
        session.handle,
        ACCOUNT,
        fileId,
        new TextEncoder().encode(encodeSyncHead(head)),
      );
      provider.files.set(fileId, { version: "1", bytes: new TextEncoder().encode(sealed) });
    }
    const review = await syncNow(ctx, confirmed.ledger);
    expect(review.status).toBe("review_required");
    if (review.status !== "review_required") throw new Error("expected conflict review");
    expect(review.reviewed).toHaveLength(3);
    const resolved = await resolveSyncConflict(ctx, review.ledger, review.reviewed, "file-b");
    expect(resolved.status).toBe("up_to_date");
    if (resolved.status !== "up_to_date") throw new Error("conflict resolution must converge");
    expect(resolved.ledger.acceptedClock).toEqual({
      [WRITER]: 2,
      [writerB]: 1,
      [writerC]: 1,
    });
    expect(resolved.ledger.acceptedDigest).toBe(localDigest);
    expect(provider.files.get(FILE_ID)?.version).toBe("2");
  } finally {
    await closeSession(session.handle);
    await cleanup();
  }
});

test("sync engine: selecting a divergent remote conflict resolution publishes one joined head and then converges", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();
  const session = await createSyncSession("sync-password");
  const storageReader = { getItem: async (key: string) => Storage.getItem(key) };
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: storageReader,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = { ...newLedger(), datasetSalt: session.salt };
    const first = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, first.ledger);
    const initialConfirmed = await recoverSyncUpload(ctx, first.ledger);
    if (initialConfirmed.status !== "confirmed") throw new Error("initial upload must confirm");
    const baseline = initialConfirmed.ledger;
    const before = await readConfiguration(storageReader, registry);
    if (!before.ok) throw new Error("configuration must read");
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
    const changed = await readConfiguration(storageReader, registry);
    if (!changed.ok) throw new Error("changed configuration must read");
    const changedDigest = syncPayloadDigest({ configuration: changed.value });
    const remoteConfig = JSON.parse(JSON.stringify(before.value)) as typeof before.value;
    remoteConfig.general.language = "en";
    const remoteWriter = crypto.randomUUID();
    const remoteHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: remoteConfig },
    };
    const sealed = await sealSync(
      session.handle,
      ACCOUNT,
      "file-b",
      new TextEncoder().encode(encodeSyncHead(remoteHead)),
    );
    provider.files.set("file-b", { version: "1", bytes: new TextEncoder().encode(sealed) });
    const review = await syncNow(ctx, baseline);
    expect(review.status).toBe("review_required");
    if (review.status !== "review_required") return;
    expect(review.decision.kind).toBe("conflict");
    expect(review.localDigest).toBe(changedDigest);
    const staged = await stageSyncReplacement({
      context: ctx,
      ledger: review.ledger,
      reviewed: review.reviewed,
      chosenFileId: "file-b",
      localDigest: review.localDigest,
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;
    expect(staged.ledger.pendingTransfer?.resolution).toBe("conflict");
    await applyPreparedConfigurationReplacement();
    const confirmed = await confirmSyncReplacement(ctx, staged.ledger);
    expect(confirmed.status).toBe("committed");
    expect(confirmed.ledger.pendingTransfer?.resolution).toBe("ready");
    expect(confirmed.ledger.acceptedClock).toEqual(baseline.acceptedClock);
    const writesBeforeResolution = provider.writes;
    const finalized = await syncNow(ctx, confirmed.ledger);
    expect(finalized.status).toBe("up_to_date");
    if (finalized.status !== "up_to_date") return;
    expect(finalized.ledger.acceptedClock).toEqual({ [WRITER]: 2, [remoteWriter]: 1 });
    expect(finalized.ledger.pendingTransfer).toBeNull();
    expect(provider.writes).toBe(writesBeforeResolution + 1);
    const again = await syncNow(ctx, finalized.ledger);
    expect(again.status).toBe("up_to_date");
    expect(provider.writes).toBe(writesBeforeResolution + 1);
  } finally {
    await cleanupJournal();
    await Storage.clear();
    await closeSession(session.handle);
    await cleanup();
  }
});

test("sync engine: missing writer, ledger account mismatch and provider account switch pause before any upload", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();
  const session = await createSyncSession("sync-password");
  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const missingWriter = await syncNow(ctx, {
      ...newLedger(),
      datasetSalt: session.salt,
      writer: null,
    });
    expect(missingWriter).toMatchObject({ status: "paused", reason: "writer_missing" });
    const wrongLedger = await syncNow(ctx, {
      ...newLedger(),
      datasetSalt: session.salt,
      account: "another-account",
    });
    expect(wrongLedger).toMatchObject({ status: "paused", reason: "account_mismatch" });
    const original = provider.account;
    (provider as unknown as { account: string }).account = "another-account";
    const wrongProvider = await syncNow(ctx, { ...newLedger(), datasetSalt: session.salt });
    expect(wrongProvider).toMatchObject({ status: "paused", reason: "account_mismatch" });
    (provider as unknown as { account: string }).account = original;
    expect(provider.writes).toBe(0);

    provider.listFiles = async () => {
      throw new SyncProviderError("unauthorized");
    };
    const listingFailure = await syncNow(ctx, { ...newLedger(), datasetSalt: session.salt });
    expect(listingFailure).toMatchObject({ status: "paused", reason: "listing_failed" });
  } finally {
    await closeSession(session.handle);
    await cleanup();
  }
});

test("sync engine: quota and expired-auth failures leave a recoverable intent and block a second mutation", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();
  const session = await createSyncSession("sync-password");
  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = { ...newLedger(), datasetSalt: session.salt };
    const first = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, first.ledger);
    const firstConfirmed = await recoverSyncUpload(ctx, first.ledger);
    if (firstConfirmed.status !== "confirmed") throw new Error("first upload must confirm");
    await local.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");

    provider.conflictOnWrite = true;
    const uncertain = await syncNow(ctx, firstConfirmed.ledger);
    expect(uncertain.status).toBe("upload_uncertain");
    if (uncertain.status !== "upload_uncertain") throw new Error("expected uncertain upload");
    expect(uncertain.ledger.uploadIntent).not.toBeNull();
    expect(uncertain.ledger.acceptedClock).toEqual({ [WRITER]: 1 });
    expect(provider.files.get(FILE_ID)?.version).toBe("1");
    expect(provider.writes).toBe(2);
    await expect(prepareSyncUpload(ctx, uncertain.ledger, { [WRITER]: 99 })).rejects.toMatchObject({
      code: "upload_pending",
    });

    provider.conflictOnWrite = false;
    const recovered = await syncNow(ctx, uncertain.ledger);
    // The pending upload was resolved by readback and re-sent; with the local baseline now matching,
    // this second call observes the already-confirmed state and reports it as up_to_date.
    expect(recovered.status).toBe("up_to_date");
    if (recovered.status !== "up_to_date") throw new Error("expected recovered upload to converge");
    expect(recovered.ledger.acceptedClock).toEqual({ [WRITER]: 2 });
    expect(recovered.ledger.uploadIntent).toBeNull();
    expect(provider.files.get(FILE_ID)?.version).toBe("2");

    await local.setItem(LANGUAGE_STORAGE_KEY, "en");
    const originalUpdate = provider.updateFile;
    provider.updateFile = async () => {
      throw new SyncProviderError("unauthorized");
    };
    const expiry = await syncNow(ctx, recovered.ledger);
    expect(expiry.status).toBe("upload_uncertain");
    if (expiry.status !== "upload_uncertain") throw new Error("expected expired auth uncertainty");
    provider.updateFile = originalUpdate;
    const afterAuth = await syncNow(ctx, expiry.ledger);
    expect(afterAuth.status).toBe("up_to_date");
    if (afterAuth.status !== "up_to_date")
      throw new Error("expected upload recovery after auth restored");
    expect(afterAuth.ledger.acceptedClock).toEqual({ [WRITER]: 3 });
    expect(provider.files.get(FILE_ID)?.version).toBe("3");
  } finally {
    await closeSession(session.handle);
    await cleanup();
  }
});

test("sync engine: history markers stay out of captured heads and history access denial does not block comparison", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();
  const session = await createSyncSession("sync-password");
  const quickMarker = `HISTORY_MARKER_QUICK_${crypto.randomUUID()}`;
  const documentMarker = `HISTORY_MARKER_DOC_${crypto.randomUUID()}`;
  const imageMarker = `HISTORY_MARKER_IMAGE_${crypto.randomUUID()}`;
  await TranslationHistoryNative.record(crypto.randomUUID(), quickMarker, {
    position: 0,
    presetName: "preset-marker",
    sourceLanguage: "en",
    targetLanguage: "zh-CN",
    text: quickMarker,
  });
  await DocumentHistoryNative.record({
    id: crypto.randomUUID(),
    fileName: documentMarker,
    savedPath: `C:/tmp/${documentMarker}`,
    sourceLanguage: "en",
    targetLanguage: "zh-CN",
    billedCharacters: null,
    fileBytes: 1,
    translatedAt: new Date(1700000000000).toISOString(),
  });
  await Storage.setItem(IMAGE_HISTORY_STORAGE_KEY, imageMarker);
  const historyAccess: string[] = [];
  const reader = {
    getItem: async (key: string) => {
      if (key === IMAGE_HISTORY_STORAGE_KEY) {
        historyAccess.push(key);
        throw new Error("history access denied");
      }
      return Storage.getItem(key);
    },
  };
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = { ...newLedger(), datasetSalt: session.salt };
    const prepared = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, prepared.ledger);
    const confirmed = await recoverSyncUpload(ctx, prepared.ledger);
    if (confirmed.status !== "confirmed") throw new Error("initial upload must confirm");

    const originalGet = Storage.getItem;
    let secretReads = 0;
    Storage.getItem = async (key: string) => {
      if (key.startsWith(CREDENTIAL_KEY_PREFIX)) secretReads += 1;
      return originalGet.call(Storage, key);
    };
    try {
      const compared = await syncNow(ctx, confirmed.ledger);
      expect(compared.status).toBe("up_to_date");
    } finally {
      Storage.getItem = originalGet;
    }
    expect(secretReads).toBe(0);
    expect(historyAccess).toEqual([]);

    const stored = provider.files.get(FILE_ID);
    if (stored === undefined) throw new Error("stored head missing");
    const plain = await openSync(
      session.handle,
      ACCOUNT,
      FILE_ID,
      new TextDecoder().decode(stored.bytes),
    );
    const decoded = await decodeSyncHead(new TextDecoder().decode(plain), registry);
    const authenticatedPayload = JSON.stringify(decoded.payload);
    expect(authenticatedPayload).not.toContain(quickMarker);
    expect(authenticatedPayload).not.toContain(documentMarker);
    expect(authenticatedPayload).not.toContain(imageMarker);
  } finally {
    await DocumentHistoryNative.clear();
    await cleanupJournal();
    await Storage.clear();
    await closeSession(session.handle);
    await cleanup();
  }
});

test("sync engine: syncNow publishes a local change once and then reports up_to_date", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();
  const session = await createSyncSession("sync-password");
  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = { ...newLedger(), datasetSalt: session.salt };
    const prepared = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, prepared.ledger);
    const confirmed = await recoverSyncUpload(ctx, prepared.ledger);
    if (confirmed.status !== "confirmed") throw new Error("initial upload must confirm");
    await local.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");

    const result = await syncNow(ctx, confirmed.ledger);
    expect(result.status).toBe("published");
    if (result.status !== "published") throw new Error("expected a publish");
    expect(result.version).toBe("2");
    expect(result.ledger.acceptedClock).toEqual({ [WRITER]: 2 });
    expect(provider.writes).toBe(2);
    expect(provider.files.get(FILE_ID)?.version).toBe("2");

    const again = await syncNow(ctx, result.ledger);
    expect(again.status).toBe("up_to_date");
    expect(provider.writes).toBe(2);
    expect((await syncNow(ctx, result.ledger)).status).toBe("up_to_date");
  } finally {
    await closeSession(session.handle);
    await cleanup();
  }
});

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

test("sync engine: reviewed remote head stages via stage C and confirms by fresh local capture", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();
  const session = await createSyncSession("sync-password");
  const storageReader = { getItem: async (key: string) => Storage.getItem(key) };
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: storageReader,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = { ...newLedger(), datasetSalt: session.salt };
    const first = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, first.ledger);
    const confirmed = await recoverSyncUpload(ctx, first.ledger);
    if (confirmed.status !== "confirmed") throw new Error("first upload must confirm");
    const baseline = confirmed.ledger;
    const before = await readConfiguration(storageReader, registry);
    if (!before.ok) throw new Error("configuration must read");
    const next = JSON.parse(JSON.stringify(before.value)) as typeof before.value;
    next.general.language = "zh-CN";
    const remoteWriter = crypto.randomUUID();
    const remoteHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: next },
    };
    const sealed = await sealSync(
      session.handle,
      ACCOUNT,
      "file-2",
      new TextEncoder().encode(encodeSyncHead(remoteHead)),
    );
    provider.files.set("file-2", { version: "1", bytes: new TextEncoder().encode(sealed) });

    const observed = await observeSyncHeads(ctx, baseline);
    expect(observed.ok).toBe(true);
    if (!observed.ok) throw new Error("observation must succeed");
    expect(observed.heads).toHaveLength(2);
    const staged = await stageSyncReplacement({
      context: ctx,
      ledger: baseline,
      reviewed: observed.heads,
      chosenFileId: "file-2",
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") throw new Error("expected staged sync replacement");
    expect(staged.ledger.pendingTransferId).toBe(staged.transactionId);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");
    expect((await readConfigurationJournalPayload())?.payload.origin).toBe("sync");
    const stillBefore = await readConfiguration(storageReader, registry);
    expect(stillBefore.ok).toBe(true);
    if (stillBefore.ok) expect(stillBefore.value).toEqual(before.value);
    const blocked = await syncNow(ctx, staged.ledger);
    expect(blocked.status).toBe("paused");
    if (blocked.status === "paused") expect(blocked.reason).toBe("pending_transfer");
    expect(
      await confirmSyncReplacement({ ...ctx, account: "other-account" }, staged.ledger),
    ).toMatchObject({ status: "paused", reason: "account_mismatch" });

    const applied = await applyPreparedConfigurationReplacement();
    expect(applied).toEqual({
      status: "committed",
      transactionId: staged.transactionId,
      origin: "sync",
    });
    const afterApply = await readConfiguration(storageReader, registry);
    expect(afterApply.ok).toBe(true);
    if (afterApply.ok) expect(afterApply.value.general.language).toBe("zh-CN");

    const confirmedReplacement = await confirmSyncReplacement(ctx, staged.ledger);
    expect(confirmedReplacement.status).toBe("committed");
    if (confirmedReplacement.status !== "committed") throw new Error("expected commit");
    const chosenSummary = summarizeSyncHead("file-2", remoteHead);
    expect(confirmedReplacement.ledger.acceptedClock).toEqual(remoteHead.clock);
    expect(confirmedReplacement.ledger.acceptedDigest).toBe(chosenSummary.payloadDigest);
    expect(confirmedReplacement.ledger.pendingTransfer).toBeNull();
    expect(
      confirmedReplacement.ledger.knownHeads.find((head) => head.fileId === "file-2")?.version,
    ).toBe("1");
    expect(await confirmSyncReplacement(ctx, confirmedReplacement.ledger)).toEqual({
      status: "none",
      ledger: confirmedReplacement.ledger,
    });
    expect((await syncNow(ctx, confirmedReplacement.ledger)).status).toBe("up_to_date");
  } finally {
    await cleanupJournal();
    await Storage.clear();
    await closeSession(session.handle);
    await cleanup();
  }
});

test("sync engine: unchanged predecessor permits retry; a newer successor pauses without overwrite", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();
  const local = reader();
  const session = await createSyncSession("sync-password");
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,
    sessionHandle: session.handle,
    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const first = await prepareSyncUpload(ctx, newLedger(), { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, first.ledger);
    const confirmed = await recoverSyncUpload(ctx, first.ledger);
    expect(confirmed.status).toBe("confirmed");
    await local.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
    const second = await prepareSyncUpload(ctx, confirmed.ledger, { [WRITER]: 2 });
    expect(second.intent.operation).toBe("update");
    expect(second.intent.expectedVersion).toBe("1");
    expect(second.intent.bytes).not.toBe(first.intent.bytes);

    const retry = await recoverSyncUpload(ctx, second.ledger);
    expect(retry.status).toBe("retry");
    expect(retry.ledger.uploadIntent?.id).toBe(second.intent.id);
    expect(provider.writes).toBe(1);
    const resent = await sendPreparedSyncUpload(provider, retry.ledger);
    expect(resent).toEqual({ status: "ok", fileId: FILE_ID, version: "2" });
    const done = await recoverSyncUpload(ctx, retry.ledger);
    expect(done.status).toBe("confirmed");
    expect(done.ledger.acceptedClock).toEqual({ [WRITER]: 2 });

    await local.setItem(LANGUAGE_STORAGE_KEY, "en");
    const third = await prepareSyncUpload(ctx, done.ledger, { [WRITER]: 3 });
    const newerBytes = provider.files.get(FILE_ID)!.bytes.slice();
    newerBytes[0] = newerBytes[0] === 123 ? 32 : 123;
    provider.files.set(FILE_ID, { version: "3", bytes: newerBytes });
    const paused = await recoverSyncUpload(ctx, third.ledger);
    expect(paused.status).toBe("paused");
    if (paused.status !== "paused") throw new Error("expected paused recovery");
    expect(paused.reason).toBe("successor_changed");
    expect(provider.files.get(FILE_ID)?.version).toBe("3");
    expect((await loadSyncLedger(ACCOUNT))?.acceptedClock).toEqual({ [WRITER]: 2 });
  } finally {
    await closeSession(session.handle);
    await cleanup();
  }
});
