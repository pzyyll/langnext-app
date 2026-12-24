import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { ConfigurationJournalNative, SyncLedgerNative } from "langnext-native";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { removeRecovery } from "../../../src/platform/configuration-crypto";
import {
  readConfiguration,
  type ConfigurationV1,
} from "../../../src/features/configuration/snapshot";
import { previewReplacement } from "../../../src/features/configuration/replacement";
import {
  ConfigurationReplacementError,
  activatePreparedConfigurationReplacement,
  applyConfigurationReplacementNow,
  applyPreparedConfigurationReplacement,
  stageConfigurationReplacement,
} from "../../../src/features/configuration/replacement-application";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../../../src/features/dictionary/store";
import {
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/persistence";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/persistence";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";
import {
  confirmSyncReplacement,
  stageSyncReplacement,
  type SyncEngineContext,
} from "../../../src/features/sync/engine";
import { encodeSyncHead, syncPayloadDigest, type SyncHead } from "../../../src/features/sync/head";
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
const reader = { getItem: (key: string) => Storage.getItem(key) };
const NOW = "2026-06-01T00:00:00.000Z";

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

async function nextConfiguration(): Promise<{ previous: ConfigurationV1; next: ConfigurationV1 }> {
  await Storage.clear();
  const before = await readConfiguration(reader, registry);
  expect(before.ok).toBe(true);
  if (!before.ok) throw new Error("defaults must read");
  const previous = before.value;
  const next = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
  next.general.language = "zh-CN";
  next.general.appearance = "dark";
  next.translation.quick.autoTranslate = true;
  next.presets.items.push({
    id: "p-web",
    name: "Google Web",
    enabled: true,
    engine: { kind: "google-web" },
  });
  return { previous, next };
}

test("replacement application: staging leaves live storage untouched and apply uses the sealed journal", async () => {
  await cleanupJournal();
  try {
    const { previous, next } = await nextConfiguration();
    const preview = previewReplacement({ current: previous, next, registry });
    const staged = await stageConfigurationReplacement({
      previous,
      next,
      reader,
      registry,
      approvalDigest: preview.digest,
      now: NOW,
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    const stillOriginal = await readConfiguration(reader, registry);
    expect(stillOriginal.ok).toBe(true);
    if (stillOriginal.ok) expect(stillOriginal.value).toEqual(previous);
    const record = await ConfigurationJournalNative.loadConfigurationJournal();
    expect(record).toMatchObject({ transactionId: staged.transactionId, state: "prepared" });

    const applied = await applyPreparedConfigurationReplacement();
    expect(applied).toEqual({
      status: "committed",
      transactionId: staged.transactionId,
      origin: "file",
    });
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.value).toEqual(next);
    expect(await applyPreparedConfigurationReplacement()).toEqual(applied);
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("replacement application: applyConfigurationReplacementNow applies immediately, clears journal, and skips unchanged writes", async () => {
  await cleanupJournal();
  try {
    const { previous, next } = await nextConfiguration();
    await Storage.setItem("unrelated.test.key", "kept");
    const preview = previewReplacement({ current: previous, next, registry });
    const applied = await applyConfigurationReplacementNow({
      previous,
      next,
      reader,
      registry,
      approvalDigest: preview.digest,
      now: NOW,
    });
    expect(applied.status).toBe("applied");
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("zh-CN");
    expect(await Storage.getItem("unrelated.test.key")).toBe("kept");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.value).toEqual(next);

    const samePreview = previewReplacement({ current: next, next, registry });
    const unchanged = await applyConfigurationReplacementNow({
      previous: next,
      next,
      reader,
      registry,
      approvalDigest: samePreview.digest,
      now: NOW,
    });
    expect(unchanged).toEqual({ status: "unchanged" });
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("replacement application: applyConfigurationReplacementNow rejects stale preview and rolls back failed writes", async () => {
  await cleanupJournal();
  try {
    const { previous, next } = await nextConfiguration();
    const preview = previewReplacement({ current: previous, next, registry });
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    await expect(
      applyConfigurationReplacementNow({
        previous,
        next,
        reader,
        registry,
        approvalDigest: preview.digest,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "stale_preview" });
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    await Storage.clear();
    const fresh = await readConfiguration(reader, registry);
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    const freshPreview = previewReplacement({ current: fresh.value, next, registry });
    const originalSet = Storage.setItem;
    let writes = 0;
    Storage.setItem = async (key: string, value: string) => {
      writes += 1;
      if (writes === 2) throw new Error("disk_full");
      return originalSet(key, value);
    };
    try {
      await expect(
        applyConfigurationReplacementNow({
          previous: fresh.value,
          next,
          reader,
          registry,
          approvalDigest: freshPreview.digest,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "apply_failed" });
    } finally {
      Storage.setItem = originalSet;
    }
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("replacement application: changed baseline is rejected without staging, and a second approval sees the pending journal", async () => {
  await cleanupJournal();
  try {
    const { previous, next } = await nextConfiguration();
    const preview = previewReplacement({ current: previous, next, registry });
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    let error: unknown;
    try {
      await stageConfigurationReplacement({
        previous,
        next,
        reader,
        registry,
        approvalDigest: preview.digest,
        now: NOW,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: "stale_preview" });
    expect(error instanceof ConfigurationReplacementError).toBe(true);
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    await Storage.clear();
    const fresh = await readConfiguration(reader, registry);
    expect(fresh.ok).toBe(true);
    if (!fresh.ok) return;
    const staged = await stageConfigurationReplacement({
      previous: fresh.value,
      next,
      reader,
      registry,
      now: NOW,
    });
    expect(staged.status).toBe("staged");
    await expect(
      stageConfigurationReplacement({ previous: fresh.value, next, reader, registry, now: NOW }),
    ).rejects.toMatchObject({ code: "pending_restore" });
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("replacement application: an unacknowledged committed sync receipt blocks local imports until confirmed", async () => {
  await cleanupJournal();
  const account = `repl-sync-receipt-${crypto.randomUUID()}`;
  const writer = crypto.randomUUID();
  const remoteWriter = crypto.randomUUID();

  await clearSyncLedger(account);
  await Storage.clear();
  try {
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const base = await readConfiguration(reader, registry);
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    const baseDigest = syncPayloadDigest({ configuration: base.value });

    const remoteConfig = JSON.parse(JSON.stringify(base.value)) as ConfigurationV1;
    remoteConfig.general.language = "zh-CN";
    const remoteHead: SyncHead = {
      version: 1,
      writer: remoteWriter,
      clock: { [writer]: 1, [remoteWriter]: 1 },
      includeCredentials: false,
      payload: { configuration: remoteConfig },
    };
    const sealedRemote = new TextDecoder().decode(
      new TextEncoder().encode(encodeSyncHead(remoteHead)),
    );
    const files = new Map<string, { version: string; bytes: Uint8Array }>([
      ["remote-file-1", { version: "1", bytes: new TextEncoder().encode(sealedRemote) }],
    ]);
    const provider: SyncProvider = {
      account,
      listFiles: async (): Promise<SyncFileEntry[]> =>
        [...files.entries()].map(([id, file]) => ({
          id,
          version: file.version,
          size: file.bytes.byteLength,
        })),
      reserveFileId: async () => {
        throw new SyncProviderError("forbidden");
      },
      readFile: async (fileId): Promise<SyncFileContents> => {
        const entry = files.get(fileId);
        if (!entry) throw new SyncProviderError("not_found");
        return { fileId, version: entry.version, bytes: entry.bytes.slice() };
      },
      createFile: async (): Promise<SyncWriteResult> => {
        throw new SyncProviderError("forbidden");
      },
      updateFile: async (): Promise<SyncWriteResult> => {
        throw new SyncProviderError("forbidden");
      },
    };
    const baselineLedger: SyncLedgerState = {
      ...emptySyncLedger(account),
      writer,

      includeCredentials: false,
      acceptedClock: { [writer]: 1 },
      acceptedDigest: baseDigest,
    };
    await saveSyncLedger(account, baselineLedger);
    const ctx: SyncEngineContext = {
      account,
      writer,

      provider,
      registry,
      reader,
      now: () => 1700000000000,
    };
    const staged = await stageSyncReplacement({
      context: ctx,
      ledger: baselineLedger,
      reviewed: [
        {
          fileId: "remote-file-1",
          writer: remoteWriter,
          clock: { [writer]: 1, [remoteWriter]: 1 },
          includeCredentials: false,
          payloadDigest: syncPayloadDigest(remoteHead.payload),
        },
      ],
      chosenFileId: "remote-file-1",
      localDigest: baseDigest,
    });
    expect(staged.status).toBe("staged");
    if (staged.status !== "staged") return;

    const activated = await activatePreparedConfigurationReplacement({ reader, registry });
    expect(activated).toEqual({
      status: "committed",
      transactionId: staged.transactionId,
      origin: "sync",
    });

    const originalSave = SyncLedgerNative.saveSyncLedger;
    SyncLedgerNative.saveSyncLedger = async () => {
      throw new Error("ledger write failed");
    };
    try {
      await expect(confirmSyncReplacement(ctx, staged.ledger)).rejects.toMatchObject({
        code: "ledger_unavailable",
      });
    } finally {
      SyncLedgerNative.saveSyncLedger = originalSave;
    }

    const localImport = JSON.parse(JSON.stringify(remoteConfig)) as ConfigurationV1;
    localImport.general.language = "en";
    await expect(
      stageConfigurationReplacement({
        previous: remoteConfig,
        next: localImport,
        reader,
        registry,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "pending_sync_receipt" });

    const journal = await ConfigurationJournalNative.loadConfigurationJournal();
    expect(journal?.transactionId).toBe(staged.transactionId);
    expect(journal?.state).toBe("committed");
    const saved = await loadSyncLedger(account);
    expect(saved?.pendingTransferId).toBe(staged.transactionId);
    expect(saved?.acceptedClock).toEqual({ [writer]: 1 });
    expect(saved?.acceptedDigest).toBe(baseDigest);
  } finally {
    await clearSyncLedger(account);
    await cleanupJournal();
    await Storage.clear();
  }
});

test("replacement application: recovers a broken local baseline from a valid backup while preserving local-only channels", async () => {
  await cleanupJournal();
  await Storage.clear();
  try {
    await Storage.setItem(PROVIDERS_STORAGE_KEY, "[]");
    await Storage.setItem(MODELS_STORAGE_KEY, "[]");
    await Storage.setItem(
      PRESETS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        items: [
          {
            id: "broken-preset",
            name: "Broken",
            enabled: true,
            createdAt: NOW,
            updatedAt: NOW,
            engine: {
              kind: "ai",
              modelIds: ["missing-model"],
              templates: [
                { id: "tpl-1", name: "Default", systemTemplate: "Sys", userTemplate: "{{text}}" },
              ],
              defaultTemplateId: "tpl-1",
            },
          },
        ],
      }),
    );
    await Storage.setItem(
      DICTIONARY_CHANNELS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        order: ["local", "mystery"],
        channels: {
          local: {
            enabled: true,
            configured: true,
            config: { directories: ["C:\\dicts"] },
            credentialRef: null,
          },
          mystery: { enabled: true, configured: true, config: {}, credentialRef: null },
        },
      }),
    );

    const broken = await readConfiguration(reader, registry);
    expect(broken).toEqual({
      ok: false,
      issue: { section: "channels", code: "unsupported_kind" },
    });
    if (broken.ok) return;

    const defaults = await readConfiguration({ getItem: async () => null }, registry);
    expect(defaults.ok).toBe(true);
    if (!defaults.ok) return;
    const next = JSON.parse(JSON.stringify(defaults.value)) as ConfigurationV1;
    next.general.language = "zh-CN";

    await expect(
      stageConfigurationReplacement({
        previous: null,
        next,
        reader,
        registry,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "invalid_baseline" });

    await expect(
      stageConfigurationReplacement({
        previous: null,
        expectedBaselineIssue: { section: "models", code: "broken_reference" },
        next,
        reader,
        registry,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "stale_preview" });

    const applied = await applyConfigurationReplacementNow({
      previous: null,
      expectedBaselineIssue: broken.issue,
      next,
      reader,
      registry,
      now: NOW,
    });
    expect(applied.status).toBe("applied");

    const recovered = await readConfiguration(reader, registry);
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.value.general.language).toBe("zh-CN");
    const dictRaw = JSON.parse((await Storage.getItem(DICTIONARY_CHANNELS_STORAGE_KEY))!) as {
      order: string[];
    };
    expect(dictRaw.order).toEqual(["local"]);
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});
