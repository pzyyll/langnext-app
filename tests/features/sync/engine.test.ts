import { expect, test } from "nsh/test";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { closeSession, createSyncSession } from "../../../src/platform/configuration-crypto";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";
import {
  prepareSyncUpload,
  recoverSyncUpload,
  sendPreparedSyncUpload,
  type SyncEngineContext,
} from "../../../src/features/sync/engine";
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
