import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import {
  ConfigurationJournalNative,
  DocumentHistoryNative,
  SyncLedgerNative,
  TranslationHistoryNative,
} from "langnext-native";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { removeRecovery } from "../../../src/platform/configuration-crypto";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";
import { IMAGE_HISTORY_STORAGE_KEY } from "../../../src/features/image-translation/history";
import { PROVIDERS_STORAGE_KEY } from "../../../src/features/models/persistence";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../../../src/features/ocr/store";
import {
  CREDENTIAL_KEY_PREFIX,
  getSavedChannelCredential,
  loadModelsState,
  MODELS_STORAGE_KEY,
} from "../../../src/features/models/store";
import { presetsStore } from "../../../src/features/presets/store";
import { ocrChannels } from "../../../src/features/ocr/store";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import { readConfigurationJournalPayload } from "../../../src/features/configuration/recovery";
import {
  activatePreparedConfigurationReplacement,
  applyPreparedConfigurationReplacement,
  stageConfigurationReplacement,
} from "../../../src/features/configuration/replacement-application";
import { previewReplacement } from "../../../src/features/configuration/replacement";
import {
  applySyncReplacement,
  cancelSyncReplacement,
  confirmSyncReplacement,
  createFirstSyncCopy,
  observeSyncHeads,
  prepareSyncUpload,
  publishLocalFirstUse,
  recoverSyncUpload,
  resolveConflictWithLocal,
  resolveSyncConflict,
  sendPreparedSyncUpload,
  stageSyncReplacement,
  syncNow,
  type SyncCredentialApproval,
  type SyncEngineContext,
} from "../../../src/features/sync/engine";
import { confirmStartedSyncReplacement } from "../../../src/features/sync/automatic";
import {
  SYNC_ACCOUNT_STORAGE_KEY,
  SYNC_AUTO_STORAGE_KEY,
} from "../../../src/features/sync/preferences";
import { buildCredentialSummary } from "../../../src/features/sync/credential-summary";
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
  saveSyncLedger,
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
  readonly files = new Map<string, { version: string; bytes: Uint8Array }>();
  reserveCalls = 0;
  writes = 0;
  conflictOnWrite = false;

  constructor(readonly account: string = ACCOUNT) {}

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
  let now = 1700000000000;
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: reader(initial),
    now: () => now,
  };
  return {
    ctx,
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
  const { ctx } = await context(provider);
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
    await cleanup();
  }
});

test("sync engine: resolveSyncConflict joins the reviewed concurrent clocks and publishes one dominating head", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();

  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = newLedger();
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
      const sealed = new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(head)));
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
    await cleanup();
  }
});

test("sync engine: selecting a divergent remote conflict resolution publishes one joined head and then converges", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  const storageReader = { getItem: async (key: string) => Storage.getItem(key) };
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: storageReader,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = newLedger();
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
    const sealed = new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(remoteHead)));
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

    await cleanup();
  }
});

test("sync engine: missing writer, ledger account mismatch and provider account switch pause before any upload", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();

  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const missingWriter = await syncNow(ctx, {
      ...newLedger(),

      writer: null,
    });
    expect(missingWriter).toMatchObject({ status: "paused", reason: "writer_missing" });
    const wrongLedger = await syncNow(ctx, {
      ...newLedger(),

      account: "another-account",
    });
    expect(wrongLedger).toMatchObject({ status: "paused", reason: "account_mismatch" });
    const original = provider.account;
    (provider as unknown as { account: string }).account = "another-account";
    const wrongProvider = await syncNow(ctx, newLedger());
    expect(wrongProvider).toMatchObject({ status: "paused", reason: "account_mismatch" });
    (provider as unknown as { account: string }).account = original;
    expect(provider.writes).toBe(0);

    provider.listFiles = async () => {
      throw new SyncProviderError("unauthorized");
    };
    const listingFailure = await syncNow(ctx, newLedger());
    expect(listingFailure).toMatchObject({ status: "paused", reason: "listing_failed" });
  } finally {
    await cleanup();
  }
});

test("sync engine: quota and expired-auth failures leave a recoverable intent and block a second mutation", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();

  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = newLedger();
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
    await cleanup();
  }
});

test("sync engine: history markers stay out of captured heads and history access denial does not block comparison", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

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

    provider,
    registry,
    reader,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = newLedger();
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
    const plain = new TextEncoder().encode(new TextDecoder().decode(stored.bytes));
    const decoded = await decodeSyncHead(new TextDecoder().decode(plain), registry);
    const authenticatedPayload = JSON.stringify(decoded.payload);
    expect(authenticatedPayload).not.toContain(quickMarker);
    expect(authenticatedPayload).not.toContain(documentMarker);
    expect(authenticatedPayload).not.toContain(imageMarker);
  } finally {
    await DocumentHistoryNative.clear();
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: syncNow publishes a local change once and then reports up_to_date", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();

  const local = reader();
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: local,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = newLedger();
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

  const storageReader = { getItem: async (key: string) => Storage.getItem(key) };
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: storageReader,
    now: () => 1700000000000,
  };
  try {
    const initial: SyncLedgerState = newLedger();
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
    const sealed = new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(remoteHead)));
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

    await cleanup();
  }
});

test("sync engine: unchanged predecessor permits retry; a newer successor pauses without overwrite", async () => {
  await cleanup();
  const provider = new MemorySyncProvider();
  const local = reader();

  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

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
    await cleanup();
  }
});

test("sync engine: committed sync receipts survive interruptions on both sides of ledger save and retry without network", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  const storageReader = { getItem: async (key: string) => Storage.getItem(key) };
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: storageReader,
    now: () => 1700000000000,
  };
  try {
    await Storage.setItem(SYNC_ACCOUNT_STORAGE_KEY, ACCOUNT);
    await Storage.setItem(SYNC_AUTO_STORAGE_KEY, "false");
    const initial: SyncLedgerState = newLedger();
    const first = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, first.ledger);
    const confirmedFirst = await recoverSyncUpload(ctx, first.ledger);
    if (confirmedFirst.status !== "confirmed") throw new Error("initial upload must confirm");
    let baseline = confirmedFirst.ledger;

    const baseCfg = await readConfiguration(storageReader, registry);
    if (!baseCfg.ok) throw new Error("base configuration must read");
    const remoteWriter = crypto.randomUUID();

    // 1. Ordinary remote download, interrupted BEFORE ledger save.
    const nextCfg1 = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
    nextCfg1.general.language = "zh-CN";
    const head1: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: nextCfg1 },
    };
    const sealed1 = new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(head1)));
    provider.files.set("file-2", { version: "1", bytes: new TextEncoder().encode(sealed1) });

    const obs1 = await observeSyncHeads(ctx, baseline);
    if (!obs1.ok) throw new Error("obs1 must succeed");
    const staged1 = await stageSyncReplacement({
      context: ctx,
      ledger: baseline,
      reviewed: obs1.heads,
      chosenFileId: "file-2",
    });
    expect(staged1.status).toBe("staged");
    if (staged1.status !== "staged") return;
    expect(
      (await activatePreparedConfigurationReplacement({ reader: storageReader, registry })).status,
    ).toBe("committed");

    const originalSave = SyncLedgerNative.saveSyncLedger;
    SyncLedgerNative.saveSyncLedger = async () => {
      throw new Error("ledger write failed");
    };
    try {
      await expect(confirmSyncReplacement(ctx, staged1.ledger)).rejects.toMatchObject({
        code: "ledger_unavailable",
      });
    } finally {
      SyncLedgerNative.saveSyncLedger = originalSave;
    }
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.transactionId).toBe(
      staged1.transactionId,
    );
    expect((await syncNow(ctx, staged1.ledger)).status).toBe("paused");
    await expect(
      stageConfigurationReplacement({
        previous: nextCfg1,
        next: baseCfg.value,
        reader: storageReader,
        registry,
      }),
    ).rejects.toMatchObject({ code: "pending_sync_receipt" });

    // Launch retry with automatic sync off and no provider network calls confirms once and releases.
    const writesBeforeRetry = provider.writes;
    expect(await confirmStartedSyncReplacement()).toBe(true);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    const afterRetry1 = await loadSyncLedger(ACCOUNT);
    expect(afterRetry1?.pendingTransferId).toBeNull();
    expect(afterRetry1?.acknowledgedReceiptId).toBeNull();
    expect(afterRetry1?.acceptedClock).toEqual({ [WRITER]: 1, [remoteWriter]: 1 });
    expect(await confirmSyncReplacement(ctx, afterRetry1!)).toEqual({
      status: "none",
      ledger: afterRetry1,
    });
    expect((await syncNow(ctx, afterRetry1!)).status).toBe("up_to_date");
    expect(provider.writes).toBe(writesBeforeRetry);
    baseline = afterRetry1!;

    // 2. Ordinary remote download, interrupted AFTER ledger save and BEFORE releasing journal row.
    const nextCfg2 = JSON.parse(JSON.stringify(nextCfg1)) as typeof nextCfg1;
    nextCfg2.general.appearance = "dark";
    const head2: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 2 },
      includeCredentials: false,
      payload: { configuration: nextCfg2 },
    };
    const sealed2 = new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(head2)));
    provider.files.set("file-2", { version: "2", bytes: new TextEncoder().encode(sealed2) });

    const obs2 = await observeSyncHeads(ctx, baseline);
    if (!obs2.ok) throw new Error("obs2 must succeed");
    const staged2 = await stageSyncReplacement({
      context: ctx,
      ledger: baseline,
      reviewed: obs2.heads,
      chosenFileId: "file-2",
    });
    expect(staged2.status).toBe("staged");
    if (staged2.status !== "staged") return;
    expect(
      (await activatePreparedConfigurationReplacement({ reader: storageReader, registry })).status,
    ).toBe("committed");

    const originalClear = ConfigurationJournalNative.clearConfigurationJournal;
    ConfigurationJournalNative.clearConfigurationJournal = async () => {
      throw new Error("journal clear interrupted");
    };
    let pausedAck: SyncLedgerState;
    try {
      const interrupted = await confirmSyncReplacement(ctx, staged2.ledger);
      expect(interrupted.status).toBe("paused");
      pausedAck = interrupted.ledger;
    } finally {
      ConfigurationJournalNative.clearConfigurationJournal = originalClear;
    }
    expect(pausedAck!.acknowledgedReceiptId).toBe(staged2.transactionId);
    expect(pausedAck!.pendingTransferId).toBeNull();
    expect(pausedAck!.acceptedClock).toEqual({ [WRITER]: 1, [remoteWriter]: 2 });
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.transactionId).toBe(
      staged2.transactionId,
    );
    expect(await syncNow(ctx, pausedAck!)).toMatchObject({
      status: "paused",
      reason: "pending_transfer",
    });
    expect(
      await stageSyncReplacement({
        context: ctx,
        ledger: pausedAck!,
        reviewed: obs2.heads,
        chosenFileId: "file-2",
      }),
    ).toMatchObject({ status: "paused", reason: "pending_transfer" });
    await expect(
      stageConfigurationReplacement({
        previous: nextCfg2,
        next: nextCfg1,
        reader: storageReader,
        registry,
      }),
    ).rejects.toMatchObject({ code: "pending_sync_receipt" });

    // Launch retry finishes releasing the committed receipt and clears acknowledgedReceiptId without double ack.
    expect(await confirmStartedSyncReplacement()).toBe(true);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    const afterRetry2 = await loadSyncLedger(ACCOUNT);
    expect(afterRetry2?.acknowledgedReceiptId).toBeNull();
    expect(afterRetry2?.acceptedClock).toEqual({ [WRITER]: 1, [remoteWriter]: 2 });
    expect(await confirmStartedSyncReplacement()).toBe(false);
    expect((await syncNow(ctx, afterRetry2!)).status).toBe("up_to_date");
    expect(provider.writes).toBe(writesBeforeRetry);

    // Once released, normal local file import and committed file exchange work again.
    const filePreview = previewReplacement({ current: nextCfg2, next: nextCfg1, registry });
    const fileStaged = await stageConfigurationReplacement({
      previous: nextCfg2,
      next: nextCfg1,
      reader: storageReader,
      registry,
      approvalDigest: filePreview.digest,
    });
    expect(fileStaged.status).toBe("staged");
    await applyPreparedConfigurationReplacement();
    const secondFilePreview = previewReplacement({ current: nextCfg1, next: nextCfg2, registry });
    const exchangedFile = await stageConfigurationReplacement({
      previous: nextCfg1,
      next: nextCfg2,
      reader: storageReader,
      registry,
      approvalDigest: secondFilePreview.digest,
    });
    expect(exchangedFile.status).toBe("staged");
  } finally {
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: unreadable ledger preserves receipt, conflict retains resolution, and missing row never confirms", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  const storageReader = { getItem: async (key: string) => Storage.getItem(key) };
  const ctx: SyncEngineContext = {
    account: ACCOUNT,
    writer: WRITER,

    provider,
    registry,
    reader: storageReader,
    now: () => 1700000000000,
  };
  try {
    await Storage.setItem(SYNC_ACCOUNT_STORAGE_KEY, ACCOUNT);
    await Storage.setItem(SYNC_AUTO_STORAGE_KEY, "false");
    const initial: SyncLedgerState = newLedger();
    const first = await prepareSyncUpload(ctx, initial, { [WRITER]: 1 });
    await sendPreparedSyncUpload(provider, first.ledger);
    const confirmedFirst = await recoverSyncUpload(ctx, first.ledger);
    if (confirmedFirst.status !== "confirmed") throw new Error("initial upload must confirm");
    const baseline = confirmedFirst.ledger;

    const baseCfg = await readConfiguration(storageReader, registry);
    if (!baseCfg.ok) throw new Error("base configuration must read");
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
    const localChanged = await readConfiguration(storageReader, registry);
    if (!localChanged.ok) throw new Error("changed config must read");
    const localDigest = syncPayloadDigest({ configuration: localChanged.value });

    const remoteConfig = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
    remoteConfig.general.appearance = "dark";
    const remoteWriter = crypto.randomUUID();
    const remoteHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: remoteConfig },
    };
    const sealedRemote = new TextDecoder().decode(
      new TextEncoder().encode(encodeSyncHead(remoteHead)),
    );
    provider.files.set("file-b", { version: "1", bytes: new TextEncoder().encode(sealedRemote) });

    const review = await syncNow(ctx, baseline);
    expect(review.status).toBe("review_required");
    if (review.status !== "review_required") return;
    const staged = await stageSyncReplacement({
      context: ctx,
      ledger: review.ledger,
      reviewed: review.reviewed,
      chosenFileId: "file-b",
      localDigest,
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;
    await applyPreparedConfigurationReplacement();

    // Unreadable ledger never releases the committed journal row.
    const savedEnvelope = (await SyncLedgerNative.loadSyncLedger(ACCOUNT))!;
    await SyncLedgerNative.saveSyncLedger(ACCOUNT, savedEnvelope.slice(0, -2) + "xx");
    expect(await confirmStartedSyncReplacement()).toBe(false);
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.transactionId).toBe(
      staged.transactionId,
    );
    await SyncLedgerNative.saveSyncLedger(ACCOUNT, savedEnvelope);

    // Conflict confirmation interrupted before journal release retains both resolution and receipt ID.
    const originalClear = ConfigurationJournalNative.clearConfigurationJournal;
    ConfigurationJournalNative.clearConfigurationJournal = async () => {
      throw new Error("journal clear interrupted");
    };
    try {
      const interrupted = await confirmSyncReplacement(ctx, staged.ledger);
      expect(interrupted.status).toBe("paused");
      expect(interrupted.ledger.acknowledgedReceiptId).toBe(staged.transactionId);
      expect(interrupted.ledger.pendingTransfer?.resolution).toBe("ready");
      expect((await syncNow(ctx, interrupted.ledger)).status).toBe("paused");
    } finally {
      ConfigurationJournalNative.clearConfigurationJournal = originalClear;
    }

    expect(await confirmStartedSyncReplacement()).toBe(true);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    const readyLedger = (await loadSyncLedger(ACCOUNT))!;
    expect(readyLedger.acknowledgedReceiptId).toBeNull();
    expect(readyLedger.pendingTransfer?.resolution).toBe("ready");
    expect(readyLedger.acceptedClock).toEqual({ [WRITER]: 1 });

    // Only publication clears the conflict resolution and advances the joined clock.
    const published = await syncNow(ctx, readyLedger);
    expect(published.status).toBe("up_to_date");
    if (published.status !== "up_to_date") return;
    expect(published.ledger.pendingTransfer).toBeNull();
    expect(published.ledger.acceptedClock).toEqual({ [WRITER]: 2, [remoteWriter]: 1 });

    // A never-staged (missing row) proposal never infers success; only cancellation clears it.
    const missingId = crypto.randomUUID();
    const neverStaged: SyncLedgerState = {
      ...published.ledger,
      pendingTransferId: missingId,
      pendingTransfer: {
        transactionId: missingId,
        reviewed: review.reviewed,
        chosenFileId: "file-b",
        chosenVersion: "1",
      },
    };
    expect(await confirmSyncReplacement(ctx, neverStaged)).toEqual({
      status: "pending",
      ledger: neverStaged,
    });
    const cancelled = await cancelSyncReplacement(neverStaged);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.ledger.pendingTransferId).toBeNull();
    expect(cancelled.ledger.acceptedClock).toEqual({ [WRITER]: 2, [remoteWriter]: 1 });
  } finally {
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: keys-off flows forbid owner key reads, reuse captures when keys-on, and fail closed on unavailable keys or changed policy", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  let trapSecrets = true;
  const accessedSecrets: string[] = [];
  const isSecretKey = (key: string) =>
    key.startsWith(CREDENTIAL_KEY_PREFIX) ||
    key.startsWith("presets.v1.deeplKeys.") ||
    key.startsWith("presets.v1.googleCloudKeys.") ||
    key.startsWith("presets.v1.deeplxTokens.") ||
    key.startsWith("secret.");
  const originalGet = Storage.getItem;
  Storage.getItem = async (key: string) => {
    if (isSecretKey(key)) {
      accessedSecrets.push(key);
      if (trapSecrets) throw new Error(`forbidden secret read: ${key}`);
    }
    return originalGet.call(Storage, key);
  };
  try {
    const seededStorage: Record<string, string> = {
      [LANGUAGE_STORAGE_KEY]: "en",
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
          id: "ch-remove",
          presetId: "openai",
          displayName: "Remove Provider",
          defaultApi: "openai-completions",
          baseUrl: "https://remove.example.test/v1",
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
            id: "p-dl",
            name: "DeepL Preset",
            enabled: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            engine: { kind: "deepl", credentialRef: "ref-dl", documentTranslationEnabled: false },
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
      "models.v2.credentials.ch-keep": "sk-keep",
      "models.v2.credentials.ch-remove": "sk-remove",
      "presets.v1.deeplKeys.ref-dl": "dl-secret",
      "secret.ocr.ref-baidu": JSON.stringify({ apiKey: "bk", secretKey: "bs" }),
    };
    for (const [key, value] of Object.entries(seededStorage)) {
      await Storage.setItem(key, value);
    }
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    const trappedReader = { getItem: (key: string) => Storage.getItem(key) };
    const ctx: SyncEngineContext = {
      account: ACCOUNT,
      writer: WRITER,

      provider,
      registry,
      reader: trappedReader,
      now: () => 1700000000000,
    };
    const local = await readConfiguration(trappedReader, registry);
    expect(local.ok).toBe(true);
    if (!local.ok) return;

    // 1. First use with remote head (unchanged bindings, different language) triggers zero secret reads.
    const remoteWriter = crypto.randomUUID();
    const remoteKeepCfg = JSON.parse(JSON.stringify(local.value)) as typeof local.value;
    remoteKeepCfg.general.language = "zh-CN";
    const sealHead = async (fileId: string, head: SyncHead) =>
      new TextEncoder().encode(
        new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(head))),
      );
    provider.files.set("remote-1", {
      version: "1",
      bytes: await sealHead("remote-1", {
        version: 1,
        writer: remoteWriter,
        clock: { [remoteWriter]: 1 },
        includeCredentials: false,
        payload: { configuration: remoteKeepCfg },
      }),
    });
    let offLedger: SyncLedgerState = {
      ...newLedger(),

      includeCredentials: false,
    };
    const firstUse = await syncNow(ctx, offLedger);
    expect(firstUse.status).toBe("first_use_existing");
    expect(accessedSecrets).toEqual([]);

    // 2. Ordinary remote review (with baseline accepted) + post-upload review + staging unchanged bindings: zero secret reads.
    const acceptedDigest = syncPayloadDigest({ configuration: local.value });
    offLedger = {
      ...offLedger,
      acceptedClock: { [WRITER]: 1 },
      acceptedDigest,
      knownHeads: [
        {
          fileId: "remote-1",
          writer: remoteWriter,
          version: "1",
          clock: { [remoteWriter]: 1 },
          includeCredentials: false,
          payloadDigest: syncPayloadDigest({ configuration: remoteKeepCfg }),
        },
      ],
    };
    // Publish a local change when a remote concurrent update already exists -> post-upload review.
    provider.files.set("remote-1", {
      version: "2",
      bytes: await sealHead("remote-1", {
        version: 1,
        writer: remoteWriter,
        clock: { [WRITER]: 1, [remoteWriter]: 1 },
        includeCredentials: false,
        payload: { configuration: remoteKeepCfg },
      }),
    });
    const postUpload = await syncNow(ctx, offLedger);
    expect(postUpload.status).toBe("review_required");
    if (postUpload.status !== "review_required") return;
    expect(postUpload.previews["remote-1"]?.credentialChanges.removals).toBe(0);
    expect(accessedSecrets).toEqual([]);

    // Stage unchanged-binding remote replacement: STILL zero secret reads!
    const stagedUnchanged = await stageSyncReplacement({
      context: ctx,
      ledger: postUpload.ledger,
      reviewed: postUpload.reviewed,
      chosenFileId: "remote-1",
      localDigest: postUpload.localDigest,
    });
    expect(stagedUnchanged.status).toBe("staged");
    expect(accessedSecrets).toEqual([]);
    await cancelSyncReplacement(
      stagedUnchanged.status === "staged" ? stagedUnchanged.ledger : offLedger,
    );

    // Also test post-upload review when publish succeeds immediately before an incoming successor triggers review:
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
    const editedCfg = await readConfiguration(trappedReader, registry);
    expect(editedCfg.ok).toBe(true);
    if (!editedCfg.ok) return;
    const baseCfgOff = local.value;
    provider.files.clear();
    const initialMine: SyncHead = {
      version: 1,
      writer: WRITER,
      clock: { [WRITER]: 1 },
      includeCredentials: false,
      payload: { configuration: baseCfgOff },
    };
    provider.files.set(FILE_ID, { version: "1", bytes: await sealHead(FILE_ID, initialMine) });
    offLedger = {
      ...newLedger(),

      ownedFileId: FILE_ID,
      includeCredentials: false,

      acceptedClock: { [WRITER]: 1 },
      acceptedDigest: syncPayloadDigest({ configuration: baseCfgOff }),
      knownHeads: [
        {
          fileId: FILE_ID,
          writer: WRITER,
          version: "1",
          clock: { [WRITER]: 1 },
          includeCredentials: false,
          payloadDigest: syncPayloadDigest({ configuration: baseCfgOff }),
        },
      ],
    };
    let listCalls = 0;
    const origList = provider.listFiles.bind(provider);
    provider.listFiles = async () => {
      listCalls += 1;
      const entries = await origList();
      if (listCalls === 2) {
        const concurrentCfg = JSON.parse(JSON.stringify(baseCfgOff)) as typeof baseCfgOff;
        concurrentCfg.general.appearance = "dark";
        provider.files.set("remote-concurrent", {
          version: "1",
          bytes: await sealHead("remote-concurrent", {
            version: 1,
            writer: remoteWriter,
            clock: { [WRITER]: 1, [remoteWriter]: 1 },
            includeCredentials: false,
            payload: { configuration: concurrentCfg },
          }),
        });
        return origList();
      }
      return entries;
    };
    const publishedThenReview = await syncNow(ctx, offLedger);
    expect(publishedThenReview.status).toBe("review_required");
    expect(accessedSecrets).toEqual([]);
    // Verify published Drive head contains zero credentials.
    const uploadedPlain = new TextEncoder().encode(
      new TextDecoder().decode(provider.files.get(FILE_ID)!.bytes),
    );
    const decodedMine = await decodeSyncHead(new TextDecoder().decode(uploadedPlain), registry);
    expect(decodedMine.includeCredentials).toBe(false);
    expect(decodedMine.payload.credentials).toBeUndefined();

    // 3. Disabled-policy restore removing ch-remove: warns from metadata only, blocks without consent,
    //    and after consent reads ONLY ch-remove for rollback while leaving ch-keep/p-dl/baidu unread.
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    provider.listFiles = origList;
    if (publishedThenReview.status !== "review_required") return;
    const afterPublishLedger = publishedThenReview.ledger;
    const removeRemoteCfg = JSON.parse(JSON.stringify(editedCfg.value)) as typeof editedCfg.value;
    removeRemoteCfg.general.language = "en";
    removeRemoteCfg.models.providers = removeRemoteCfg.models.providers.filter(
      (p) => p.id !== "ch-remove",
    );
    provider.files.delete("remote-concurrent");
    provider.files.set("remote-remove", {
      version: "1",
      bytes: await sealHead("remote-remove", {
        version: 1,
        writer: remoteWriter,
        clock: { ...afterPublishLedger.acceptedClock, [remoteWriter]: 1 },
        includeCredentials: false,
        payload: { configuration: removeRemoteCfg },
      }),
    });
    const syncedLocal = await readConfiguration(trappedReader, registry);
    expect(syncedLocal.ok).toBe(true);
    if (!syncedLocal.ok) return;
    const cleanOffLedger: SyncLedgerState = {
      ...afterPublishLedger,
      acceptedDigest: syncPayloadDigest({ configuration: syncedLocal.value }),
    };
    const removalReview = await syncNow(ctx, cleanOffLedger);
    expect(removalReview.status).toBe("review_required");
    if (removalReview.status !== "review_required") return;
    expect(removalReview.previews["remote-remove"]?.credentialChanges).toEqual({
      additions: 0,
      replacements: 0,
      removals: 1,
      missing: 0,
      destinations: ["Remove Provider"],
    });
    expect(accessedSecrets).toEqual([]);

    // Staging without consent pauses and never reads ch-remove.
    const unconsented = await stageSyncReplacement({
      context: ctx,
      ledger: removalReview.ledger,
      reviewed: removalReview.reviewed,
      chosenFileId: "remote-remove",
      localDigest: removalReview.localDigest,
    });
    expect(unconsented).toMatchObject({ status: "paused", reason: "consent_required" });
    expect(accessedSecrets).toEqual([]);

    // Allow reads ONLY for the affected ch-remove rollback key; keep ch-keep, p-dl, baidu trapped!
    Storage.getItem = async (key: string) => {
      if (isSecretKey(key)) {
        accessedSecrets.push(key);
        if (key !== "models.v2.credentials.ch-remove") {
          throw new Error(`unrelated secret read: ${key}`);
        }
      }
      return originalGet.call(Storage, key);
    };
    const consentedStage = await stageSyncReplacement({
      context: ctx,
      ledger: removalReview.ledger,
      reviewed: removalReview.reviewed,
      chosenFileId: "remote-remove",
      localDigest: removalReview.localDigest,
      consentConfirmed: true,
    });
    expect(consentedStage.status).toBe("staged");
    expect(new Set(accessedSecrets)).toEqual(new Set(["models.v2.credentials.ch-remove"]));
    if (consentedStage.status !== "staged") return;
    await cancelSyncReplacement(consentedStage.ledger);

    // 4. Changed remote policy pauses sync across comparison, staging and conflict resolution.
    provider.files.set("remote-policy-flip", {
      version: "1",
      bytes: await sealHead("remote-policy-flip", {
        version: 1,
        writer: remoteWriter,
        clock: { ...cleanOffLedger.acceptedClock, [remoteWriter]: 2 },
        includeCredentials: true,
        payload: { configuration: removeRemoteCfg, credentials: [] },
      }),
    });
    expect(await syncNow(ctx, cleanOffLedger)).toMatchObject({
      status: "paused",
      reason: "policy_changed",
    });

    // 5. Keys-on fails closed (capture_failed) when a credential is unreadable and reuses capture without double-reading.
    provider.files.clear();
    trapSecrets = true;
    Storage.getItem = async (key: string) => {
      if (isSecretKey(key)) {
        accessedSecrets.push(key);
        if (trapSecrets) throw new Error(`forbidden secret read: ${key}`);
      }
      return originalGet.call(Storage, key);
    };
    const keysOnLedger: SyncLedgerState = {
      ...newLedger(),

      includeCredentials: true,

      acceptedClock: { [WRITER]: 1 },
      acceptedDigest: syncPayloadDigest({ configuration: editedCfg.value, credentials: [] }),
    };
    expect(await syncNow(ctx, keysOnLedger)).toMatchObject({
      status: "paused",
      reason: "capture_failed",
    });

    trapSecrets = false;
    accessedSecrets.length = 0;
    Storage.getItem = async (key: string) => {
      if (isSecretKey(key)) accessedSecrets.push(key);
      return originalGet.call(Storage, key);
    };
    const localCreds = [
      {
        kind: "channel" as const,
        capability: "ocr" as const,
        id: "baidu",
        fields: { apiKey: "bk", secretKey: "bs" },
      },
      { kind: "preset" as const, id: "p-dl", engine: "deepl" as const, value: "dl-secret" },
      { kind: "provider" as const, id: "ch-keep", key: "sk-keep" },
      { kind: "provider" as const, id: "ch-remove", key: "sk-remove" },
    ];
    const fullCaptureDigest = syncPayloadDigest({
      configuration: syncedLocal.value,
      credentials: localCreds,
    });
    const fullSummary = await buildCredentialSummary(syncedLocal.value, localCreds);
    provider.files.set(FILE_ID, {
      version: "1",
      bytes: await sealHead(FILE_ID, {
        version: 1,
        writer: WRITER,
        clock: { [WRITER]: 1 },
        includeCredentials: true,
        payload: { configuration: syncedLocal.value, credentials: localCreds },
      }),
    });
    provider.files.set("remote-keys-on", {
      version: "1",
      bytes: await sealHead("remote-keys-on", {
        version: 1,
        writer: remoteWriter,
        clock: { [WRITER]: 1, [remoteWriter]: 1 },
        includeCredentials: true,
        payload: { configuration: remoteKeepCfg, credentials: [] },
      }),
    });
    const keysOnReview = await syncNow(ctx, {
      ...keysOnLedger,
      ownedFileId: FILE_ID,
      acceptedDigest: fullCaptureDigest,
      credentialSummary: fullSummary,
      knownHeads: [
        {
          fileId: FILE_ID,
          writer: WRITER,
          version: "1",
          clock: { [WRITER]: 1 },
          includeCredentials: true,
          payloadDigest: fullCaptureDigest,
        },
      ],
    });
    expect(keysOnReview.status).toBe("review_required");
    // Exact 1 read per declared secret (reuses readConfigurationForExport capture in reviewPreviews):
    expect(accessedSecrets.filter((k) => k === "models.v2.credentials.ch-keep")).toHaveLength(1);
    expect(await getSavedChannelCredential("ch-keep")).toBe("sk-keep");
  } finally {
    Storage.getItem = originalGet;
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: unified publish authorization checks action, versions, exact capture, uncertain retries and baseline summaries", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  const originalGet = Storage.getItem;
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
    await Storage.setItem("models.v2.credentials.ch-a", "sk-initial-key");
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    const ctx: SyncEngineContext = {
      account: ACCOUNT,
      writer: WRITER,

      provider,
      registry,
      reader: { getItem: (k: string) => Storage.getItem(k) },
      now: () => 1700000000000,
    };

    const decryptHead = async (fileId: string) => {
      const file = provider.files.get(fileId)!;
      const plain = new TextEncoder().encode(new TextDecoder().decode(file.bytes));
      return decodeSyncHead(new TextDecoder().decode(plain), registry);
    };

    const keysOnStart: SyncLedgerState = {
      ...newLedger(),

      includeCredentials: true,
    };

    // 1. syncNow decides first_use_empty without credential review first; createFirstSyncCopy requires create_first review.
    expect(await syncNow(ctx, keysOnStart)).toMatchObject({ status: "first_use_empty" });
    const createReview = await createFirstSyncCopy(ctx, keysOnStart);
    expect(createReview.status).toBe("credential_review_required");
    if (createReview.status !== "credential_review_required") return;
    expect(createReview.action).toBe("create_first");
    expect(provider.reserveCalls).toBe(0);
    expect(provider.writes).toBe(0);

    // Wrong action (sync_local instead of create_first) or local edit is rejected without reserving or writing.
    const approvalCreate: SyncCredentialApproval = {
      account: ACCOUNT,

      includeCredentials: true,
      writer: WRITER,
      action: "create_first",
      localDigest: createReview.localDigest,
      reviewed: createReview.reviewed,
      versions: createReview.versions,
    };
    const wrongAction = await createFirstSyncCopy(ctx, keysOnStart, {
      ...approvalCreate,
      action: "sync_local",
    });
    expect(wrongAction.status).toBe("credential_review_required");
    expect(provider.reserveCalls).toBe(0);

    // If a remote dataset appears before first create, createFirstSyncCopy re-lists and returns to join cleanly.
    const baseCfg = await readConfiguration(ctx.reader, registry);
    if (!baseCfg.ok) return;
    const remoteWriter = crypto.randomUUID();
    const remoteCfg = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
    remoteCfg.general.language = "zh-CN";
    const sealedRemote1 = new TextEncoder().encode(
      new TextDecoder().decode(
        new TextEncoder().encode(
          encodeSyncHead({
            version: 1,
            writer: remoteWriter,
            clock: { [remoteWriter]: 1 },
            includeCredentials: true,
            payload: { configuration: remoteCfg, credentials: [] },
          }),
        ),
      ),
    );
    provider.files.set("remote-existing", { version: "1", bytes: sealedRemote1 });
    const joinedInstead = await createFirstSyncCopy(ctx, keysOnStart, approvalCreate);
    expect(joinedInstead.status).toBe("first_use_existing");
    expect(provider.reserveCalls).toBe(0);
    if (joinedInstead.status !== "first_use_existing") return;

    // publishLocalFirstUse requires first_use_local review, rejects version bumps and never writes early.
    const firstLocalReview = await publishLocalFirstUse(
      ctx,
      joinedInstead.ledger,
      joinedInstead.heads,
    );
    expect(firstLocalReview.status).toBe("credential_review_required");
    if (firstLocalReview.status !== "credential_review_required") return;
    expect(firstLocalReview.action).toBe("first_use_local");
    provider.files.set("remote-existing", { version: "2", bytes: sealedRemote1 });
    const firstLocalStale = await publishLocalFirstUse(
      ctx,
      joinedInstead.ledger,
      joinedInstead.heads,
      {
        account: ACCOUNT,

        includeCredentials: true,
        writer: WRITER,
        action: "first_use_local",
        localDigest: firstLocalReview.localDigest,
        reviewed: firstLocalReview.reviewed,
        versions: firstLocalReview.versions,
      },
    );
    expect(firstLocalStale.status).toBe("credential_review_required");
    if (firstLocalStale.status !== "credential_review_required") return;
    expect(firstLocalStale.versions["remote-existing"]).toBe("2");
    expect(provider.reserveCalls).toBe(0);
    expect(provider.writes).toBe(0);

    // Uncertain create + retry of SAME intent bytes, and verify decrypted head has exact approved payload & summary.
    provider.files.delete("remote-existing");
    provider.conflictOnWrite = true;
    const uncertainCreate = await createFirstSyncCopy(ctx, keysOnStart, approvalCreate);
    expect(uncertainCreate.status).toBe("upload_uncertain");
    if (uncertainCreate.status !== "upload_uncertain") return;
    expect(provider.reserveCalls).toBe(1);
    expect(provider.writes).toBe(1);
    const savedIntent = uncertainCreate.ledger.uploadIntent!;

    // Simulate transient network failure cleared -> retrying via createFirstSyncCopy reads back not_found on empty Drive,
    // resends EXACT original approved bytes and fileId without reserving a second fileId!
    provider.conflictOnWrite = false;
    const retriedCreate = await createFirstSyncCopy(ctx, uncertainCreate.ledger);
    expect(retriedCreate.status).toBe("up_to_date");
    if (retriedCreate.status !== "up_to_date") return;
    expect(provider.reserveCalls).toBe(1);
    expect(provider.writes).toBe(2);
    expect(retriedCreate.ledger.ownedFileId).toBe(savedIntent.fileId);
    expect(retriedCreate.ledger.credentialSummary).toHaveLength(1);
    let head1 = await decryptHead(savedIntent.fileId);
    expect(head1.payload.credentials).toEqual([
      { kind: "provider", id: "ch-a", key: "sk-initial-key" },
    ]);

    // 2. Key-only edit: test unrelated edit immediately after key change, version-only remote bump, and sealing verified capture!
    await Storage.setItem("models.v2.credentials.ch-a", "sk-rotated-key");
    const keyEditReview = await syncNow(ctx, retriedCreate.ledger);
    expect(keyEditReview.status).toBe("credential_review_required");
    if (keyEditReview.status !== "credential_review_required") return;
    expect(keyEditReview.credentialChanges).toMatchObject({
      replacements: 1,
      destinations: ["provider:ch-a"],
    });

    // Version-only remote bump (version "1" -> "2" with identical content) must invalidate stale approval with ZERO writes!
    provider.files.set(savedIntent.fileId, {
      version: "2",
      bytes: provider.files.get(savedIntent.fileId)!.bytes,
    });
    const staleVersionResult = await syncNow(ctx, retriedCreate.ledger, {
      account: ACCOUNT,

      includeCredentials: true,
      writer: WRITER,
      action: keyEditReview.action,
      localDigest: keyEditReview.localDigest,
      reviewed: keyEditReview.reviewed,
      versions: keyEditReview.versions,
    });
    expect(staleVersionResult.status).toBe("credential_review_required");
    if (staleVersionResult.status !== "credential_review_required") return;
    expect(staleVersionResult.versions[savedIntent.fileId]).toBe("2");
    expect(provider.writes).toBe(2);

    // Local edit invalidates staleVersionResult approval; fresh approval seals verified capture (even if reader throws on 2nd read!).
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
    const staleLocalResult = await syncNow(ctx, retriedCreate.ledger, {
      account: ACCOUNT,

      includeCredentials: true,
      writer: WRITER,
      action: staleVersionResult.action,
      localDigest: staleVersionResult.localDigest,
      reviewed: staleVersionResult.reviewed,
      versions: staleVersionResult.versions,
    });
    expect(staleLocalResult.status).toBe("credential_review_required");
    if (staleLocalResult.status !== "credential_review_required") return;
    expect(provider.writes).toBe(2);

    const publishedKey = await syncNow(ctx, retriedCreate.ledger, {
      account: ACCOUNT,

      includeCredentials: true,
      writer: WRITER,
      action: staleLocalResult.action,
      localDigest: staleLocalResult.localDigest,
      reviewed: staleLocalResult.reviewed,
      versions: staleLocalResult.versions,
    });
    expect(publishedKey.status).toBe("published");
    if (publishedKey.status !== "published") return;
    head1 = await decryptHead(savedIntent.fileId);
    expect(head1.payload.credentials).toEqual([
      { kind: "provider", id: "ch-a", key: "sk-rotated-key" },
    ]);

    // Unrelated edit immediately after key change publishes WITHOUT credential review!
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const unrelatedFollowup = await syncNow(ctx, publishedKey.ledger);
    expect(unrelatedFollowup.status).toBe("published");
    if (unrelatedFollowup.status !== "published") return;

    // 3. Conflict: first test local conflict winner, then test remote winner across restart + pending conflict_remote!
    const concurrentWriter = crypto.randomUUID();
    const conflictRemoteCfg = JSON.parse(
      JSON.stringify(head1.payload.configuration),
    ) as typeof baseCfg.value;
    conflictRemoteCfg.general.language = "zh-CN";
    const conflictRemoteCreds = [
      { kind: "provider" as const, id: "ch-a", key: "sk-remote-winner" },
    ];
    provider.files.set("remote-conflict", {
      version: "1",
      bytes: new TextEncoder().encode(
        new TextDecoder().decode(
          new TextEncoder().encode(
            encodeSyncHead({
              version: 1,
              writer: concurrentWriter,
              clock: { ...unrelatedFollowup.ledger.acceptedClock, [concurrentWriter]: 1 },
              includeCredentials: true,
              payload: { configuration: conflictRemoteCfg, credentials: conflictRemoteCreds },
            }),
          ),
        ),
      ),
    });
    await Storage.setItem("models.v2.credentials.ch-a", "sk-local-conflict");
    const conflictReview = await syncNow(ctx, unrelatedFollowup.ledger);
    expect(conflictReview.status).toBe("review_required");
    if (conflictReview.status !== "review_required") return;

    // Local conflict winner requires conflict_local approval before writing; cannot use sync_local approval!
    const localWinnerPrompt = await resolveConflictWithLocal(
      ctx,
      conflictReview.ledger,
      conflictReview.reviewed,
      conflictReview.localDigest,
    );
    expect(localWinnerPrompt.status).toBe("credential_review_required");
    if (localWinnerPrompt.status !== "credential_review_required") return;
    expect(localWinnerPrompt.action).toBe("conflict_local");
    expect(
      await syncNow(ctx, localWinnerPrompt.ledger, {
        account: ACCOUNT,

        includeCredentials: true,
        writer: WRITER,
        action: "conflict_local",
        localDigest: localWinnerPrompt.localDigest,
        reviewed: localWinnerPrompt.reviewed,
        versions: localWinnerPrompt.versions,
      }),
    ).toMatchObject({ status: "review_required" });

    // Choosing remote winner across restart keeps resolution pending until separate conflict_remote approval!
    const stagedRemote = await stageSyncReplacement({
      context: ctx,
      ledger: conflictReview.ledger,
      reviewed: conflictReview.reviewed,
      chosenFileId: "remote-conflict",
      localDigest: conflictReview.localDigest,
      consentConfirmed: true,
    });
    expect(stagedRemote.status).toBe("staged");
    if (stagedRemote.status !== "staged") return;
    await applyPreparedConfigurationReplacement();
    const confirmedRemote = await confirmSyncReplacement(ctx, stagedRemote.ledger);
    expect(confirmedRemote.status).toBe("committed");
    expect(confirmedRemote.ledger.pendingTransfer?.resolution).toBe("ready");

    // Remote restore approval alone does NOT authorize publication after restart! Pending resolution stays intact.
    const resumePrompt = await syncNow(ctx, confirmedRemote.ledger);
    expect(resumePrompt.status).toBe("credential_review_required");
    if (resumePrompt.status !== "credential_review_required") return;
    expect(resumePrompt.action).toBe("conflict_remote");
    expect(resumePrompt.chosenFileId).toBe("remote-conflict");
    expect(resumePrompt.ledger.pendingTransfer?.resolution).toBe("ready");

    // Approving conflict_remote publishes joined head and clears pendingTransfer.
    const resolvedRemote = await syncNow(ctx, resumePrompt.ledger, {
      account: ACCOUNT,

      includeCredentials: true,
      writer: WRITER,
      action: "conflict_remote",
      chosenFileId: "remote-conflict",
      localDigest: resumePrompt.localDigest,
      reviewed: resumePrompt.reviewed,
      versions: resumePrompt.versions,
    });
    expect(resolvedRemote.status).toBe("up_to_date");
    if (resolvedRemote.status !== "up_to_date") return;
    expect(resolvedRemote.ledger.pendingTransfer).toBeNull();
    const resolvedHead = await decryptHead(savedIntent.fileId);
    expect(resolvedHead.payload.credentials).toEqual(conflictRemoteCreds);

    // 4. Matching remote winner (already matches remote locally) routes through resolveSyncConflict publish review!
    const matchingRemoteCreds = [
      { kind: "provider" as const, id: "ch-a", key: "sk-matching-winner" },
    ];
    const otherWriter = crypto.randomUUID();
    provider.files.set("remote-conflict", {
      version: "2",
      bytes: new TextEncoder().encode(
        new TextDecoder().decode(
          new TextEncoder().encode(
            encodeSyncHead({
              version: 1,
              writer: concurrentWriter,
              clock: { ...resolvedRemote.ledger.acceptedClock, [concurrentWriter]: 2 },
              includeCredentials: true,
              payload: { configuration: conflictRemoteCfg, credentials: matchingRemoteCreds },
            }),
          ),
        ),
      ),
    });
    provider.files.set("remote-other", {
      version: "1",
      bytes: new TextEncoder().encode(
        new TextDecoder().decode(
          new TextEncoder().encode(
            encodeSyncHead({
              version: 1,
              writer: otherWriter,
              clock: { ...resolvedRemote.ledger.acceptedClock, [otherWriter]: 1 },
              includeCredentials: true,
              payload: {
                configuration: conflictRemoteCfg,
                credentials: [{ kind: "provider", id: "ch-a", key: "sk-divergent-other" }],
              },
            }),
          ),
        ),
      ),
    });
    await Storage.setItem("models.v2.credentials.ch-a", "sk-matching-winner");
    const matchingReview = await syncNow(ctx, resolvedRemote.ledger);
    expect(matchingReview.status).toBe("review_required");
    if (matchingReview.status !== "review_required") return;
    const matchPrompt = await resolveSyncConflict(
      ctx,
      matchingReview.ledger,
      matchingReview.reviewed,
      "remote-conflict",
    );
    expect(matchPrompt.status).toBe("credential_review_required");
    if (matchPrompt.status !== "credential_review_required") return;
    expect(matchPrompt.action).toBe("conflict_remote");
    expect(matchPrompt.chosenFileId).toBe("remote-conflict");
    const matchPublished = await resolveSyncConflict(
      ctx,
      matchPrompt.ledger,
      matchPrompt.reviewed,
      "remote-conflict",
      {
        account: ACCOUNT,

        includeCredentials: true,
        writer: WRITER,
        action: "conflict_remote",
        chosenFileId: "remote-conflict",
        localDigest: matchPrompt.localDigest,
        reviewed: matchPrompt.reviewed,
        versions: matchPrompt.versions,
      },
    );
    expect(matchPublished.status).toBe("up_to_date");
    expect((await decryptHead(savedIntent.fileId)).payload.credentials).toEqual(
      matchingRemoteCreds,
    );
  } finally {
    Storage.getItem = originalGet;
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: bystander device with no local edits resolves concurrent remote heads by joining clocks and converges A and B without loops", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "system");
    await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([]));
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    const baseCtx: SyncEngineContext = {
      account: ACCOUNT,
      writer: WRITER,

      provider,
      registry,
      reader: { getItem: (k: string) => Storage.getItem(k) },
      now: () => 1700000000000,
    };

    const baseCfg = await readConfiguration(baseCtx.reader, registry);
    expect(baseCfg.ok).toBe(true);
    if (!baseCfg.ok) return;

    const writerA = crypto.randomUUID();
    const writerB = crypto.randomUUID();

    const sealFile = async (
      fileId: string,
      version: string,
      writer: string,
      clock: Record<string, number>,
      language: "system" | "en" | "zh-CN",
    ) => {
      const cfg = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
      cfg.general.language = language;
      const head: SyncHead = {
        version: 1,
        writer,
        clock,
        includeCredentials: false,
        payload: { configuration: cfg },
      };
      const bytes = new TextEncoder().encode(
        new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(head))),
      );
      provider.files.set(fileId, { version, bytes });
      return { ...summarizeSyncHead(fileId, head), version };
    };

    const headA1 = await sealFile("file-a", "1", writerA, { [writerA]: 1 }, "system");
    const ledgerC: SyncLedgerState = {
      ...newLedger(),

      includeCredentials: false,

      acceptedDigest: headA1.payloadDigest,
      acceptedClock: { [writerA]: 1 },
      knownHeads: [headA1],
    };

    // Concurrent updates from A and B while C made zero local edits.
    const headA2 = await sealFile("file-a", "2", writerA, { [writerA]: 2 }, "en");
    const headB1 = await sealFile("file-b", "1", writerB, { [writerA]: 1, [writerB]: 1 }, "zh-CN");

    const reviewC = await syncNow(baseCtx, ledgerC);
    expect(reviewC.status).toBe("review_required");
    if (reviewC.status !== "review_required") return;
    expect(reviewC.decision.kind).toBe("conflict");

    // C chooses B's state even though C had no local edits.
    const stagedC = await stageSyncReplacement({
      context: baseCtx,
      ledger: reviewC.ledger,
      reviewed: reviewC.reviewed,
      chosenFileId: "file-b",
      localDigest: reviewC.localDigest,
      consentConfirmed: true,
    });
    expect(stagedC.status).toBe("staged");
    if (stagedC.status !== "staged") return;
    expect(stagedC.ledger.pendingTransfer?.resolution).toBe("conflict");

    await applyPreparedConfigurationReplacement();
    const confirmedC = await confirmSyncReplacement(baseCtx, stagedC.ledger);
    expect(confirmedC.status).toBe("committed");
    expect(confirmedC.ledger.pendingTransfer?.resolution).toBe("ready");

    // Restart finishes resolution by publishing joined clock {A:2, B:1, C:1}.
    const writesBeforeC = provider.writes;
    const publishedC = await syncNow(baseCtx, confirmedC.ledger);
    expect(publishedC.status).toBe("up_to_date");
    if (publishedC.status !== "up_to_date") return;
    expect(provider.writes).toBe(writesBeforeC + 1);
    expect(publishedC.ledger.pendingTransfer).toBeNull();
    expect(publishedC.ledger.acceptedClock).toEqual({
      [writerA]: 2,
      [writerB]: 1,
      [WRITER]: 1,
    });
    expect(publishedC.ledger.acceptedDigest).toBe(headB1.payloadDigest);

    const settledC = await syncNow(baseCtx, publishedC.ledger);
    expect(settledC.status).toBe("up_to_date");
    expect(provider.writes).toBe(writesBeforeC + 1);

    // Device A later syncs: sees only dominant joined head C and downloads once (0 writes).
    await cleanup();
    const ledgerA: SyncLedgerState = {
      ...emptySyncLedger(ACCOUNT),
      writer: writerA,
      includeCredentials: false,

      acceptedDigest: headA2.payloadDigest,
      acceptedClock: { [writerA]: 2 },
      knownHeads: [headA2],
    };
    const ctxA: SyncEngineContext = { ...baseCtx, writer: writerA };
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const writesBeforeA = provider.writes;
    const syncA = await syncNow(ctxA, ledgerA);
    expect(syncA.status).toBe("review_required");
    if (syncA.status !== "review_required") return;
    expect(syncA.decision.kind).toBe("stage_remote");
    if (syncA.decision.kind !== "stage_remote") return;
    const joinedFileId = syncA.decision.head.fileId;
    const stagedA = await stageSyncReplacement({
      context: ctxA,
      ledger: syncA.ledger,
      reviewed: syncA.reviewed,
      chosenFileId: joinedFileId,
      localDigest: syncA.localDigest,
      consentConfirmed: true,
    });
    expect(stagedA.status).toBe("staged");
    if (stagedA.status !== "staged") return;
    await applyPreparedConfigurationReplacement();
    const confirmedA = await confirmSyncReplacement(ctxA, stagedA.ledger);
    expect(confirmedA.status).toBe("committed");
    expect((await syncNow(ctxA, confirmedA.ledger)).status).toBe("up_to_date");
    expect(provider.writes).toBe(writesBeforeA);

    // Device B already has zh-CN matching joined head C: metadata-only adopt, 0 writes, 0 prompts.
    await cleanup();
    const ledgerB: SyncLedgerState = {
      ...emptySyncLedger(ACCOUNT),
      writer: writerB,
      includeCredentials: false,

      acceptedDigest: headB1.payloadDigest,
      acceptedClock: { [writerA]: 1, [writerB]: 1 },
      knownHeads: [headB1],
    };
    const ctxB: SyncEngineContext = { ...baseCtx, writer: writerB };
    const syncB = await syncNow(ctxB, ledgerB);
    expect(syncB.status).toBe("accepted_remote_clock");
    expect(provider.writes).toBe(writesBeforeA);
    if (syncB.status === "accepted_remote_clock") {
      expect(syncB.ledger.acceptedClock).toEqual({
        [writerA]: 2,
        [writerB]: 1,
        [WRITER]: 1,
      });
      expect((await syncNow(ctxB, syncB.ledger)).status).toBe("up_to_date");
      expect(provider.writes).toBe(writesBeforeA);
    }
  } finally {
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: ready resolution clears on remote/local drift without looping, survives offline, atomically clears on upload recovery, and joins divergent first-join", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "system");
    await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([]));
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    const ctx: SyncEngineContext = {
      account: ACCOUNT,
      writer: WRITER,

      provider,
      registry,
      reader: { getItem: (k: string) => Storage.getItem(k) },
      now: () => 1700000000000,
    };
    const baseCfg = await readConfiguration(ctx.reader, registry);
    expect(baseCfg.ok).toBe(true);
    if (!baseCfg.ok) return;

    const writerA = crypto.randomUUID();
    const writerB = crypto.randomUUID();
    const writerD = crypto.randomUUID();

    const sealFile = async (
      fileId: string,
      version: string,
      writer: string,
      clock: Record<string, number>,
      language: "system" | "en" | "zh-CN",
    ) => {
      const cfg = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
      cfg.general.language = language;
      const head: SyncHead = {
        version: 1,
        writer,
        clock,
        includeCredentials: false,
        payload: { configuration: cfg },
      };
      const bytes = new TextEncoder().encode(
        new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(head))),
      );
      provider.files.set(fileId, { version, bytes });
      return { ...summarizeSyncHead(fileId, head), version };
    };

    // 1. Divergent first_use_existing with older dominated head: only frontier heads eligible;
    // picking remote matching local skips restore and joins concurrent clocks cleanly.
    const oldHead = await sealFile("old-a", "1", writerA, { [writerA]: 1 }, "zh-CN");
    const forkB = await sealFile("fork-b", "1", writerB, { [writerA]: 1, [writerB]: 1 }, "system");
    await sealFile("fork-d", "1", writerD, { [writerA]: 1, [writerD]: 1 }, "en");

    const initialLedger: SyncLedgerState = {
      ...newLedger(),

      includeCredentials: false,
    };
    const firstJoin = await syncNow(ctx, initialLedger);
    expect(firstJoin.status).toBe("first_use_existing");
    if (firstJoin.status !== "first_use_existing") return;
    expect(firstJoin.heads.map((h) => h.fileId).sort()).toEqual(["fork-b", "fork-d"]);
    expect(firstJoin.reviewed).toHaveLength(3);

    // Dominated head cannot be staged; staging requires valid frontier candidate.
    const dominatedAttempt = await stageSyncReplacement({
      context: ctx,
      ledger: firstJoin.ledger,
      reviewed: firstJoin.reviewed,
      chosenFileId: oldHead.fileId,
      decisionKind: "first_use_existing",
      localDigest: firstJoin.localDigest,
      consentConfirmed: true,
    });
    expect(dominatedAttempt.status).toBe("paused");

    // Choosing matching divergent remote head via resolveSyncConflict skips restore and joins clocks!
    const joinedMatch = await resolveSyncConflict(
      ctx,
      firstJoin.ledger,
      firstJoin.reviewed,
      forkB.fileId,
    );
    expect(joinedMatch.status).toBe("up_to_date");
    if (joinedMatch.status !== "up_to_date") return;
    expect(joinedMatch.ledger.acceptedClock).toEqual({
      [writerA]: 1,
      [writerB]: 1,
      [writerD]: 1,
      [WRITER]: 1,
    });

    // 2. Single-successor stage_remote -> cancel before restart leaves ledger clean and resolution undefined.
    await sealFile(
      "fork-b",
      "2",
      writerB,
      { [writerA]: 1, [writerB]: 2, [writerD]: 1, [WRITER]: 1 },
      "en",
    );
    const review2 = await syncNow(ctx, joinedMatch.ledger);
    expect(review2.status).toBe("review_required");
    if (review2.status !== "review_required") return;
    expect(review2.decision.kind).toBe("stage_remote");
    const cancelCandidate = await stageSyncReplacement({
      context: ctx,
      ledger: review2.ledger,
      reviewed: review2.reviewed,
      chosenFileId: "fork-b",
      decisionKind: "stage_remote",
      localDigest: review2.localDigest,
      consentConfirmed: true,
    });
    expect(cancelCandidate.status).toBe("staged");
    if (cancelCandidate.status !== "staged") return;
    expect(cancelCandidate.ledger.pendingTransfer?.resolution).toBeUndefined();
    const cancelled = await cancelSyncReplacement(cancelCandidate.ledger);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.ledger.pendingTransfer).toBeNull();

    // 3. Stage & commit conflict, go offline (preserve ready), then remote drifts (clear ready without loop, preserve local config).
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
    const conflict3 = await syncNow(ctx, cancelled.ledger);
    expect(conflict3.status).toBe("review_required");
    if (conflict3.status !== "review_required") return;
    expect(conflict3.decision.kind).toBe("conflict");
    const staged3 = await stageSyncReplacement({
      context: ctx,
      ledger: conflict3.ledger,
      reviewed: conflict3.reviewed,
      chosenFileId: "fork-b",
      decisionKind: "conflict",
      localDigest: conflict3.localDigest,
      consentConfirmed: true,
    });
    expect(staged3.status).toBe("staged");
    if (staged3.status !== "staged") return;
    await applyPreparedConfigurationReplacement();
    const confirmed3 = await confirmSyncReplacement(ctx, staged3.ledger);
    expect(confirmed3.status).toBe("committed");
    expect(confirmed3.ledger.pendingTransfer?.resolution).toBe("ready");

    // Offline read must preserve pendingTransfer.resolution === "ready".
    const originalListFiles = provider.listFiles.bind(provider);
    provider.listFiles = async () => {
      throw new SyncProviderError("read_failed");
    };
    const offlinePause = await syncNow(ctx, confirmed3.ledger);
    expect(offlinePause.status).toBe("paused");
    if (offlinePause.status === "paused") {
      expect(offlinePause.ledger.pendingTransfer?.resolution).toBe("ready");
    }
    provider.listFiles = originalListFiles;

    // Remote changes while restarted: syncNow clears stale ready intent, preserves applied "en", returns fresh review.
    await sealFile(
      "fork-d",
      "2",
      writerD,
      { [writerA]: 1, [writerB]: 2, [writerD]: 2, [WRITER]: 1 },
      "system",
    );
    const afterRemoteDrift = await syncNow(ctx, confirmed3.ledger);
    expect(afterRemoteDrift.status).toBe("review_required");
    if (afterRemoteDrift.status !== "review_required") return;
    expect(afterRemoteDrift.ledger.pendingTransfer).toBeNull();
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");

    // 4. Local edit during "ready" also clears stale ready intent cleanly without looping.
    const stagedLocalChange = await stageSyncReplacement({
      context: ctx,
      ledger: afterRemoteDrift.ledger,
      reviewed: afterRemoteDrift.reviewed,
      chosenFileId: "fork-d",
      decisionKind: afterRemoteDrift.decision.kind === "conflict" ? "conflict" : "stage_remote",
      localDigest: afterRemoteDrift.localDigest,
      consentConfirmed: true,
    });
    expect(stagedLocalChange.status).toBe("staged");
    if (stagedLocalChange.status !== "staged") return;
    await applyPreparedConfigurationReplacement();
    const readyForLocalDrift = await confirmSyncReplacement(ctx, stagedLocalChange.ledger);
    expect(readyForLocalDrift.status).toBe("committed");

    if (readyForLocalDrift.ledger.pendingTransfer?.resolution === "ready") {
      await Storage.setItem(LANGUAGE_STORAGE_KEY, "zh-CN");
      const afterLocalDrift = await syncNow(ctx, readyForLocalDrift.ledger);
      expect(afterLocalDrift.status).toBe("review_required");
      if (afterLocalDrift.status === "review_required") {
        expect(afterLocalDrift.ledger.pendingTransfer).toBeNull();
      }
    }

    // 5. recoverSyncUpload clears ready pendingTransfer atomically with uploadIntent in a single save.
    const readyTx = crypto.randomUUID();
    const forkBSummary = firstJoin.reviewed.find((head) => head.fileId === forkB.fileId)!;
    const readyWithIntent: SyncLedgerState = {
      ...joinedMatch.ledger,
      acceptedClock: joinedMatch.ledger.acceptedClock,
      pendingTransferId: readyTx,
      pendingTransfer: {
        transactionId: readyTx,
        reviewed: [forkBSummary],
        chosenFileId: forkB.fileId,
        chosenVersion: forkB.version,
        decisionKind: "conflict",
        resolution: "ready",
      },
    };
    const nextHeadClock = { ...joinedMatch.ledger.acceptedClock, [WRITER]: 2 };
    const prep = await prepareSyncUpload(ctx, readyWithIntent, nextHeadClock);
    expect(prep.ledger.uploadIntent).not.toBeNull();
    expect(prep.ledger.pendingTransfer?.resolution).toBe("ready");
    await sendPreparedSyncUpload(provider, prep.ledger);
    const recovered = await recoverSyncUpload(ctx, prep.ledger);
    expect(recovered.status).toBe("confirmed");
    if (recovered.status === "confirmed") {
      expect(recovered.ledger.uploadIntent).toBeNull();
      expect(recovered.ledger.pendingTransfer).toBeNull();
      expect(recovered.ledger.pendingTransferId).toBeNull();
      const persisted = await loadSyncLedger(ACCOUNT);
      expect(persisted?.pendingTransfer).toBeNull();
      expect(persisted?.uploadIntent).toBeNull();
    }
  } finally {
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: serializes all mutating engine operations per account while isolating distinct accounts", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  const provider = new MemorySyncProvider();

  const accountB = `${ACCOUNT}-iso`;
  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    await Storage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify([]));
    await Storage.setItem(MODELS_STORAGE_KEY, JSON.stringify([]));
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();

    const baseCtx: SyncEngineContext = {
      account: ACCOUNT,
      writer: WRITER,

      provider,
      registry,
      reader: { getItem: (k: string) => Storage.getItem(k) },
      now: () => 1700000000000,
    };
    const baseCfg = await readConfiguration(baseCtx.reader, registry);
    expect(baseCfg.ok).toBe(true);
    if (!baseCfg.ok) return;

    const remoteWriter = crypto.randomUUID();
    const remoteCfg = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
    remoteCfg.general.language = "zh-CN";
    const baselineHead: SyncHead = {
      version: 1,
      writer: WRITER,
      clock: { [WRITER]: 1 },
      includeCredentials: false,
      payload: { configuration: baseCfg.value },
    };
    const remoteHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: remoteCfg },
    };
    provider.files.set(FILE_ID, {
      version: "1",
      bytes: new TextEncoder().encode(
        new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(baselineHead))),
      ),
    });
    provider.files.set("remote-next", {
      version: "1",
      bytes: new TextEncoder().encode(
        new TextDecoder().decode(new TextEncoder().encode(encodeSyncHead(remoteHead))),
      ),
    });

    const baselineSummary = summarizeSyncHead(FILE_ID, baselineHead);
    const remoteSummary = summarizeSyncHead("remote-next", remoteHead);
    const ledgerA: SyncLedgerState = {
      ...newLedger(),
      ownedFileId: FILE_ID,

      includeCredentials: false,

      acceptedClock: { [WRITER]: 1 },
      acceptedDigest: baselineSummary.payloadDigest,
      knownHeads: [
        { ...baselineSummary, version: "1" },
        { ...remoteSummary, version: "1" },
      ],
    };

    const events: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const gatedProvider: SyncProvider = {
      account: ACCOUNT,
      listFiles: async () => {
        events.push("syncNow:listFiles:start");
        if (events.filter((e) => e === "syncNow:listFiles:start").length === 1) {
          await gate;
        }
        events.push("syncNow:listFiles:end");
        return provider.listFiles();
      },
      reserveFileId: () => provider.reserveFileId(),
      readFile: (id, expected) => provider.readFile(id, expected),
      createFile: (id, bytes) => provider.createFile(id, bytes),
      updateFile: (id, bytes) => provider.updateFile(id, bytes),
    };
    const gatedCtx: SyncEngineContext = { ...baseCtx, provider: gatedProvider };

    const stageProvider: SyncProvider = {
      account: ACCOUNT,
      listFiles: async () => {
        events.push("stage:listFiles:start");
        return provider.listFiles();
      },
      reserveFileId: () => provider.reserveFileId(),
      readFile: (id, expected) => provider.readFile(id, expected),
      createFile: (id, bytes) => provider.createFile(id, bytes),
      updateFile: (id, bytes) => provider.updateFile(id, bytes),
    };

    let firstPromise: Promise<unknown> | null = null;
    let stagePromise: Promise<unknown> | null = null;
    try {
      firstPromise = syncNow(gatedCtx, ledgerA);
      await new Promise((resolve) => setTimeout(resolve, 20));
      stagePromise = stageSyncReplacement({
        context: { ...baseCtx, provider: stageProvider },
        ledger: ledgerA,
        reviewed: [baselineSummary, remoteSummary],
        chosenFileId: "remote-next",
        localDigest: baselineSummary.payloadDigest,
      }).then((res) => {
        events.push(`stage:done:${res.status}`);
        return res;
      });

      // Different account B must NOT be blocked by account A's in-flight gate.
      const providerB = new MemorySyncProvider(accountB);
      const ctxB: SyncEngineContext = {
        ...baseCtx,
        account: accountB,
        provider: providerB,
      };
      const bOutcome = await syncNow(ctxB, {
        ...emptySyncLedger(accountB),
        writer: WRITER,

        includeCredentials: false,
      });
      expect(bOutcome.status).toBe("first_use_empty");
      events.push("accountB:done");

      // Allow time for any un-serialized second call on account A to wrongly enter I/O.
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(events).toEqual(["syncNow:listFiles:start", "accountB:done"]);

      releaseFirst();
      const [firstResult, secondResult] = await Promise.all([firstPromise, stagePromise]);
      expect((firstResult as Awaited<ReturnType<typeof syncNow>>).status).toBe("review_required");
      expect((secondResult as Awaited<ReturnType<typeof stageSyncReplacement>>).status).toBe(
        "staged",
      );
      expect(events).toEqual([
        "syncNow:listFiles:start",
        "accountB:done",
        "syncNow:listFiles:end",
        "stage:listFiles:start",
        "stage:done:staged",
      ]);
    } finally {
      releaseFirst();
      await Promise.allSettled([firstPromise, stagePromise]);
    }
  } finally {
    await clearSyncLedger(accountB).catch(() => {});
    await cleanupJournal();
    await Storage.clear();

    await cleanup();
  }
});

test("sync engine: applySyncReplacement applies non-conflict immediately, marks conflicts ready, and rolls back failed writes", async () => {
  await cleanup();
  await cleanupJournal();
  await Storage.clear();
  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const provider = new MemorySyncProvider();
    const local = { getItem: (key: string) => Storage.getItem(key) };
    const ctx: SyncEngineContext = {
      account: ACCOUNT,
      writer: WRITER,
      provider,
      registry,
      reader: local,
      now: () => 1700000000000,
    };
    const baseCfg = await readConfiguration(local, registry);
    expect(baseCfg.ok).toBe(true);
    if (!baseCfg.ok) return;
    const baseHead: SyncHead = {
      version: 1,
      writer: WRITER,
      clock: { [WRITER]: 1 },
      includeCredentials: false,
      payload: { configuration: baseCfg.value },
    };
    const baseBytes = new TextEncoder().encode(encodeSyncHead(baseHead));
    provider.files.set("base", { version: "1", bytes: baseBytes });
    const baseSummary = summarizeSyncHead("base", baseHead);
    const ledger: SyncLedgerState = {
      ...emptySyncLedger(ACCOUNT),
      writer: WRITER,
      ownedFileId: "base",
      includeCredentials: false,
      acceptedClock: { [WRITER]: 1 },
      acceptedDigest: baseSummary.payloadDigest,
      knownHeads: [{ ...baseSummary, version: "1" }],
    };
    await saveSyncLedger(ACCOUNT, ledger);

    // 1. Non-conflict remote update applies immediately and clears the journal.
    const remoteWriter = crypto.randomUUID();
    const remoteCfg = JSON.parse(JSON.stringify(baseCfg.value)) as typeof baseCfg.value;
    remoteCfg.general.language = "zh-CN";
    const remoteHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: remoteCfg },
    };
    provider.files.set("remote", {
      version: "1",
      bytes: new TextEncoder().encode(encodeSyncHead(remoteHead)),
    });
    const review = await syncNow(ctx, ledger);
    expect(review.status).toBe("review_required");
    if (review.status !== "review_required") return;
    const applied = await applySyncReplacement({
      context: ctx,
      ledger: review.ledger,
      reviewed: review.reviewed,
      chosenFileId: "remote",
      localDigest: review.localDigest,
    });
    expect(applied.status).toBe("applied");
    if (applied.status !== "applied") return;
    expect(applied.resolution).toBe("committed");
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("zh-CN");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    expect(applied.ledger.pendingTransfer).toBeNull();
    expect(applied.ledger.acceptedClock).toEqual({ [WRITER]: 1, [remoteWriter]: 1 });

    // 2. Write failure rolls back Storage and cancels pendingTransfer.
    const failCfg = JSON.parse(JSON.stringify(remoteCfg)) as typeof remoteCfg;
    failCfg.general.language = "system";
    const failHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [WRITER]: 1, [remoteWriter]: 2 },
      includeCredentials: false,
      payload: { configuration: failCfg },
    };
    provider.files.set("remote", {
      version: "2",
      bytes: new TextEncoder().encode(encodeSyncHead(failHead)),
    });
    const reviewFail = await syncNow(ctx, applied.ledger);
    expect(reviewFail.status).toBe("review_required");
    if (reviewFail.status !== "review_required") return;
    const originalSet = Storage.setItem;
    let failedOnce = false;
    Storage.setItem = async (key: string, value: string) => {
      if (key === LANGUAGE_STORAGE_KEY && !failedOnce) {
        failedOnce = true;
        throw new Error("disk_full");
      }
      return originalSet(key, value);
    };
    try {
      const failed = await applySyncReplacement({
        context: ctx,
        ledger: reviewFail.ledger,
        reviewed: reviewFail.reviewed,
        chosenFileId: "remote",
        localDigest: reviewFail.localDigest,
      });
      expect(failed.status).toBe("paused");
      if (failed.status === "paused") {
        expect(failed.reason).toBe("apply_failed");
        expect(failed.ledger.pendingTransfer).toBeNull();
      }
    } finally {
      Storage.setItem = originalSet;
    }
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("zh-CN");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    // 3. Conflict remote replacement applies immediately and returns resolution: "ready".
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const conflictReview = await syncNow(ctx, applied.ledger);
    expect(conflictReview.status).toBe("review_required");
    if (conflictReview.status !== "review_required") return;
    const conflictApplied = await applySyncReplacement({
      context: ctx,
      ledger: conflictReview.ledger,
      reviewed: conflictReview.reviewed,
      chosenFileId: "remote",
      localDigest: conflictReview.localDigest,
    });
    expect(conflictApplied.status).toBe("applied");
    if (conflictApplied.status !== "applied") return;
    expect(conflictApplied.resolution).toBe("ready");
    expect(conflictApplied.ledger.pendingTransfer?.resolution).toBe("ready");
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("system");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
  } finally {
    await cleanupJournal();
    await Storage.clear();
    await cleanup();
  }
});
