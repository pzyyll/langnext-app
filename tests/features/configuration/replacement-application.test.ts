import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { ConfigurationJournalNative } from "langnext-native";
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
  applyPreparedConfigurationReplacement,
  previewUndoConfigurationReplacement,
  stageConfigurationReplacement,
  stageUndoConfigurationReplacement,
} from "../../../src/features/configuration/replacement-application";
import { readConfigurationJournalPayload } from "../../../src/features/configuration/recovery";
import { LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY } from "../../../src/features/language-detection/preferences";
import { LANGUAGE_STORAGE_KEY } from "../../../src/features/settings/language";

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
    const preview = previewReplacement({ current: previous, next });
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

test("replacement undo: preview and confirm stage origin undo only, preserving unrelated edits", async () => {
  await cleanupJournal();
  try {
    const { previous, next } = await nextConfiguration();
    const preview = previewReplacement({ current: previous, next });
    const staged = await stageConfigurationReplacement({
      previous,
      next,
      reader,
      registry,
      approvalDigest: preview.digest,
      now: NOW,
    });
    expect(staged.status).toBe("staged");
    await applyPreparedConfigurationReplacement();
    await Storage.setItem("unrelated.test.key", "kept");

    const undo = await previewUndoConfigurationReplacement(reader, registry);
    expect(undo.status).toBe("available");
    if (undo.status !== "available") return;
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("zh-CN");
    const stagedUndo = await stageUndoConfigurationReplacement({
      reader,
      registry,
      approvalDigest: undo.preview.digest,
    });
    expect(stagedUndo.status).toBe("staged");
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("zh-CN");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("prepared");
    const loaded = await readConfigurationJournalPayload();
    expect(loaded?.payload.origin).toBe("undo");
    const applied = await activatePreparedConfigurationReplacement({ reader, registry });
    expect(applied.status).toBe("committed");
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
    if (after.ok) {
      expect(after.value.general.language).toBe(previous.general.language);
      expect(await Storage.getItem("unrelated.test.key")).toBe("kept");
      expect(after.value.translation.quick.autoTranslate).toBe(
        previous.translation.quick.autoTranslate,
      );
      expect(after.value.presets.items.some((item) => item.id === "p-web")).toBe(false);
    }
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("replacement undo: an affected edit after commit makes undo stale without writes or loss of receipt", async () => {
  await cleanupJournal();
  try {
    const { previous, next } = await nextConfiguration();
    const preview = previewReplacement({ current: previous, next });
    const staged = await stageConfigurationReplacement({
      previous,
      next,
      reader,
      registry,
      approvalDigest: preview.digest,
      now: NOW,
    });
    expect(staged.status).toBe("staged");
    await applyPreparedConfigurationReplacement();
    const record = await ConfigurationJournalNative.loadConfigurationJournal();
    expect(record?.state).toBe("committed");
    await Storage.setItem(LANGUAGE_STORAGE_KEY, "en");
    expect(await previewUndoConfigurationReplacement(reader, registry)).toEqual({
      status: "stale",
    });
    await expect(stageUndoConfigurationReplacement({ reader, registry })).rejects.toMatchObject({
      code: "stale_preview",
    });
    expect(await Storage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
    const same = await ConfigurationJournalNative.loadConfigurationJournal();
    expect(same?.transactionId).toBe(record?.transactionId);
    expect(same?.state).toBe("committed");
  } finally {
    await cleanupJournal();
    await Storage.clear();
  }
});

test("replacement application: changed baseline is rejected without staging, and a second approval sees the pending journal", async () => {
  await cleanupJournal();
  try {
    const { previous, next } = await nextConfiguration();
    const preview = previewReplacement({ current: previous, next });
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
