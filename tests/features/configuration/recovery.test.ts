import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { ConfigurationJournalNative } from "langnext-native";
import { removeRecovery } from "../../../src/platform/configuration-crypto";
import {
  applyConfigurationJournal,
  cancelPreparedConfigurationJournal,
  recoverConfigurationJournal,
  stageConfigurationJournal,
  undoCommittedConfigurationJournal,
  type ConfigurationJournalEntry,
  type ConfigurationJournalPayload,
} from "../../../src/features/configuration/recovery";
import type { ConfigurationV1 } from "../../../src/features/configuration/snapshot";

const PREFIX = "recovery.test.";

async function cleanup(): Promise<void> {
  const record = await ConfigurationJournalNative.loadConfigurationJournal();
  if (record !== null) {
    await ConfigurationJournalNative.clearConfigurationJournal(record.transactionId);
    try {
      await removeRecovery(record.transactionId);
    } catch {
      // best effort fixture cleanup
    }
  }
  await Storage.removeItem(PREFIX + "one");
  await Storage.removeItem(PREFIX + "two");
  await Storage.removeItem(PREFIX + "secret");
  await Storage.removeItem(PREFIX + "after");
  await Storage.removeItem("recovery.fail.one");
  await Storage.removeItem("recovery.fail.two");
  await Storage.removeItem("recovery.fail.secret");
}

function payload(entries: ConfigurationJournalEntry[]): ConfigurationJournalPayload {
  return {
    version: 1,
    transactionId: crypto.randomUUID(),
    origin: "file",
    entries,
    expected: { version: 1 } as ConfigurationV1,
  };
}

test("recovery journal: staging is sealed and apply commits only after exact read-back", async () => {
  await cleanup();
  try {
    await Storage.setItem(PREFIX + "two", "old");
    const plan = payload([
      { key: PREFIX + "one", previous: null, next: "new-one" },
      { key: PREFIX + "two", previous: "old", next: "new-two" },
      { key: PREFIX + "secret", previous: null, next: "secret-new" },
    ]);
    const staged = await stageConfigurationJournal(plan);
    expect(staged.state).toBe("prepared");
    expect(staged.envelope).not.toContain("new-one");
    expect(await Storage.getItem(PREFIX + "one")).toBeNull();
    expect(await Storage.getItem(PREFIX + "two")).toBe("old");

    const outcome = await applyConfigurationJournal(plan);
    expect(outcome).toEqual({
      status: "committed",
      transactionId: plan.transactionId,
      origin: "file",
    });
    expect(await Storage.getItem(PREFIX + "one")).toBe("new-one");
    expect(await Storage.getItem(PREFIX + "two")).toBe("new-two");
    expect(await Storage.getItem(PREFIX + "secret")).toBe("secret-new");
    const record = await ConfigurationJournalNative.loadConfigurationJournal();
    expect(record?.state).toBe("committed");

    // A committed transaction never replays its writes, even if a later edit changes a key.
    await Storage.setItem(PREFIX + "one", "edited-later");
    expect(await recoverConfigurationJournal()).toEqual({
      status: "committed",
      transactionId: plan.transactionId,
      origin: "file",
    });
    expect(await Storage.getItem(PREFIX + "one")).toBe("edited-later");
  } finally {
    await cleanup();
  }
});

test("recovery journal: a failed second write restores originals including absent and secret keys", async () => {
  await cleanup();
  try {
    await Storage.setItem("recovery.fail.one", "before-one");
    await Storage.setItem("recovery.fail.secret", "secret-before");
    const plan = payload([
      { key: "recovery.fail.one", previous: "before-one", next: "after-one" },
      { key: "recovery.fail.two", previous: null, next: "after-two" },
      { key: "recovery.fail.secret", previous: "secret-before", next: "secret-after" },
    ]);
    await stageConfigurationJournal(plan);

    const originalSet = Storage.setItem;
    let failedOnce = false;
    Storage.setItem = async (key: string, value: string) => {
      if (!failedOnce && key === "recovery.fail.two") {
        failedOnce = true;
        throw new Error("injected disk failure");
      }
      await originalSet.call(Storage, key, value);
    };
    let outcome;
    try {
      outcome = await applyConfigurationJournal(plan);
    } finally {
      Storage.setItem = originalSet;
    }
    expect(outcome).toEqual({ status: "rolled_back", transactionId: plan.transactionId });
    expect(await Storage.getItem("recovery.fail.one")).toBe("before-one");
    expect(await Storage.getItem("recovery.fail.two")).toBeNull();
    expect(await Storage.getItem("recovery.fail.secret")).toBe("secret-before");
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
  } finally {
    await cleanup();
  }
});

test("recovery journal: restart in applying rolls back and repeats safely only until verified", async () => {
  await cleanup();
  try {
    await Storage.setItem(PREFIX + "two", "original-two");
    const plan = payload([
      { key: PREFIX + "one", previous: null, next: "half-one" },
      { key: PREFIX + "two", previous: "original-two", next: "half-two" },
      { key: PREFIX + "secret", previous: null, next: "half-secret" },
    ]);
    const staged = await stageConfigurationJournal(plan);
    await ConfigurationJournalNative.writeConfigurationJournal(
      plan.transactionId,
      "applying",
      staged.envelope,
    );
    await Storage.setItem(PREFIX + "one", "half-one");
    await Storage.setItem(PREFIX + "two", "half-two");

    expect(await recoverConfigurationJournal()).toEqual({
      status: "rolled_back",
      transactionId: plan.transactionId,
    });
    expect(await Storage.getItem(PREFIX + "one")).toBeNull();
    expect(await Storage.getItem(PREFIX + "two")).toBe("original-two");
    expect(await Storage.getItem(PREFIX + "secret")).toBeNull();
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();
    expect(await recoverConfigurationJournal()).toEqual({ status: "none" });
  } finally {
    await cleanup();
  }
});

test("recovery journal: a staged plan is cancellable before apply and damaged state blocks without clearing", async () => {
  await cleanup();
  try {
    const plan = payload([{ key: PREFIX + "one", previous: null, next: "never" }]);
    expect((await stageConfigurationJournal(plan)).state).toBe("prepared");
    expect(await recoverConfigurationJournal()).toEqual({
      status: "prepared",
      transactionId: plan.transactionId,
    });
    expect(await cancelPreparedConfigurationJournal(plan.transactionId)).toBe(true);
    expect(await Storage.getItem(PREFIX + "one")).toBeNull();
    expect(await ConfigurationJournalNative.loadConfigurationJournal()).toBeNull();

    const damaged = payload([{ key: PREFIX + "one", previous: null, next: "never" }]);
    expect((await stageConfigurationJournal(damaged)).state).toBe("prepared");
    await ConfigurationJournalNative.writeConfigurationJournal(
      damaged.transactionId,
      "applying",
      "not-authenticated-ciphertext",
    );
    expect(await recoverConfigurationJournal()).toEqual({
      status: "blocked",
      code: "journal_unreadable",
    });
    expect(await Storage.getItem(PREFIX + "one")).toBeNull();
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("applying");
    await ConfigurationJournalNative.clearConfigurationJournal(damaged.transactionId);
    await removeRecovery(damaged.transactionId);
  } finally {
    await cleanup();
  }
});

test("recovery journal: a committed local change can be undone as a new checked transaction", async () => {
  await cleanup();
  try {
    await Storage.setItem(PREFIX + "two", "before");
    const plan = payload([
      { key: PREFIX + "one", previous: null, next: "created" },
      { key: PREFIX + "two", previous: "before", next: "after" },
    ]);
    await stageConfigurationJournal(plan);
    expect(await applyConfigurationJournal(plan)).toMatchObject({ status: "committed" });
    expect(await Storage.getItem(PREFIX + "one")).toBe("created");

    const undone = await undoCommittedConfigurationJournal();
    expect(undone).toMatchObject({ status: "committed", origin: "undo" });
    expect(await Storage.getItem(PREFIX + "one")).toBeNull();
    expect(await Storage.getItem(PREFIX + "two")).toBe("before");
    expect((await ConfigurationJournalNative.loadConfigurationJournal())?.state).toBe("committed");
  } finally {
    await cleanup();
  }
});
