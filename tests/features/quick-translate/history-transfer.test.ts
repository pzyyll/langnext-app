import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { TranslationHistoryNative } from "langnext-native";
import type {
  HistoryMergePreview,
  HistoryMergeResult,
  HistoryResult,
  HistorySnapshot,
} from "langnext-native";
import {
  exportQuickHistory,
  inspectQuickHistoryFile,
  mergeQuickHistory,
  previewHistoryMerge,
  QuickHistoryTransferError,
} from "../../../src/features/quick-translate/history-transfer";
import { beginHistoryAction } from "../../../src/features/quick-translate/history";
import { inspectFile } from "../../../src/features/configuration/files";
import { sealFile } from "../../../src/platform/configuration-crypto";
import type { ConfigurationFilePorts } from "../../../src/platform/configuration-files";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PASSWORD = "history-test-password";

interface NativeHistory {
  readMany(ids: string[]): Promise<HistorySnapshot[]>;
  record(id: string, sourceText: string | null, result: HistoryResult): Promise<void>;
  previewHistoryMerge(actions: HistorySnapshot[]): Promise<HistoryMergePreview>;
  applyHistoryMerge(
    actions: HistorySnapshot[],
    digest: string,
    acceptConflicts: boolean,
    acceptDisplacement: boolean,
  ): Promise<HistoryMergeResult>;
}

function nativeHistory(): NativeHistory {
  return TranslationHistoryNative as unknown as NativeHistory;
}

function result(position: number, text: string, presetName: string): HistoryResult {
  return { position, presetName, sourceLanguage: "en", targetLanguage: "zh", text };
}

const ID_A = crypto.randomUUID();
const ID_B = crypto.randomUUID();
const SOURCE = "  Same source\n一遍 ";

function validActions(): HistorySnapshot[] {
  return [
    {
      id: ID_A,
      sourceText: SOURCE,
      results: [result(0, "zero card", "Old Preset A"), result(3, "third card 😀", "Old Preset B")],
    },
    {
      id: ID_B,
      sourceText: SOURCE,
      results: [result(1, "another action", "Retired Preset")],
    },
  ];
}

async function withReadMany<T>(
  read: (ids: string[]) => Promise<HistorySnapshot[]>,
  run: () => Promise<T>,
): Promise<T> {
  const native = nativeHistory();
  const original = native.readMany;
  native.readMany = async (ids) => read(ids);
  try {
    return await run();
  } finally {
    native.readMany = original;
  }
}

interface Saved {
  kind: string;
  name: string;
  bytes: Uint8Array;
}

function savingPorts(saved: Saved[], status = "saved"): ConfigurationFilePorts {
  return {
    pick: async () => ({ status: "cancelled" }),
    save: async (kind, name, bytes) => {
      saved.push({ kind, name, bytes });
      return { status: status as never };
    },
  };
}

function pickingPorts(name: string, bytes: Uint8Array): ConfigurationFilePorts {
  return {
    pick: async () => ({ status: "read", name, bytes }),
    save: async () => ({ status: "failed" }),
  };
}

async function sealHistoryText(text: string): Promise<Uint8Array> {
  return encoder.encode(await sealFile("history", PASSWORD, encoder.encode(text)));
}

test("history transfer: exports both full actions in source order without configuration reads or history writes", async () => {
  const actions = validActions();
  const saved: Saved[] = [];
  let reads = 0;
  let writes = 0;
  const originalGet = Storage.getItem;
  const originalSet = Storage.setItem;
  Storage.getItem = async (key: string) => {
    reads += 1;
    return originalGet.call(Storage, key);
  };
  Storage.setItem = async (key: string, value: string) => {
    writes += 1;
    return originalSet.call(Storage, key, value);
  };
  try {
    const exported = await withReadMany(
      async (ids) => actions.filter((action) => ids.includes(action.id)),
      () =>
        exportQuickHistory({
          ids: [ID_A, ID_B],
          password: PASSWORD,
          ports: savingPorts(saved),
        }),
    );
    expect(exported.count).toBe(2);
    expect(reads).toBe(0);
    expect(writes).toBe(0);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.kind).toBe("history");
    expect(saved[0]!.name).toBe("langnext-history.langnext-history");
    const sealedText = decoder.decode(saved[0]!.bytes);
    expect(sealedText).not.toContain("Old Preset");
    expect(sealedText).not.toContain("zero card");

    const inspected = await inspectQuickHistoryFile({
      password: PASSWORD,
      ports: pickingPorts(saved[0]!.name, saved[0]!.bytes),
    });
    expect(inspected.actions).toEqual(actions);
    expect(reads).toBe(0);
    expect(writes).toBe(0);
  } finally {
    Storage.getItem = originalGet;
    Storage.setItem = originalSet;
  }
});

test("history transfer: inspect rejects wrong password and swapped configuration envelope without fallback", async () => {
  const actions = validActions();
  const saved: Saved[] = [];
  await withReadMany(
    async (ids) => actions.filter((action) => ids.includes(action.id)),
    () => exportQuickHistory({ ids: [ID_A, ID_B], password: PASSWORD, ports: savingPorts(saved) }),
  );
  const file = saved[0]!;
  await expect(
    inspectQuickHistoryFile({
      password: "wrong password",
      ports: pickingPorts(file.name, file.bytes),
    }),
  ).rejects.toMatchObject({ code: "authentication_failed" });

  const otherPurpose = await sealFile("file", PASSWORD, encoder.encode("{}"));
  await expect(
    inspectQuickHistoryFile({
      password: PASSWORD,
      ports: pickingPorts("other.langnext-history", encoder.encode(otherPurpose)),
    }),
  ).rejects.toMatchObject({ code: "wrong_purpose" });

  await expect(
    inspectFile({
      registry: {} as never,
      password: PASSWORD,
      ports: pickingPorts("config.langnext", file.bytes),
    }),
  ).rejects.toMatchObject({ code: "wrong_purpose" });

  await expect(
    inspectQuickHistoryFile({
      password: PASSWORD,
      ports: pickingPorts("config.langnext", file.bytes),
    }),
  ).rejects.toMatchObject({ code: "unsupported" });
});

test("history transfer: inspect rejects invalid language, duplicate field, missing result, injection, cancellation and oversize", async () => {
  const actions = validActions();
  const saved: Saved[] = [];
  await withReadMany(
    async (ids) => actions.filter((action) => ids.includes(action.id)),
    () => exportQuickHistory({ ids: [ID_A, ID_B], password: PASSWORD, ports: savingPorts(saved) }),
  );
  const file = saved[0]!;

  const badLanguage = validActions();
  badLanguage[0]!.results[0]!.sourceLanguage = "xx";
  const text = JSON.stringify({
    format: "langnext.quickHistory",
    version: 1,
    actions: badLanguage,
  });
  await expect(
    inspectQuickHistoryFile({
      password: PASSWORD,
      ports: pickingPorts(file.name, await sealHistoryText(text)),
    }),
  ).rejects.toMatchObject({ code: "malformed_history" });

  const validText = JSON.stringify({ format: "langnext.quickHistory", version: 1, actions });
  const duplicate = validText.replace('"version":1', '"version":1,"version":1');
  await expect(
    inspectQuickHistoryFile({
      password: PASSWORD,
      ports: pickingPorts(file.name, await sealHistoryText(duplicate)),
    }),
  ).rejects.toMatchObject({ code: "malformed_history" });

  const missing = validActions();
  missing[0]!.results = [];
  await expect(
    inspectQuickHistoryFile({
      password: PASSWORD,
      ports: pickingPorts(
        file.name,
        await sealHistoryText(
          JSON.stringify({ format: "langnext.quickHistory", version: 1, actions: missing }),
        ),
      ),
    }),
  ).rejects.toMatchObject({ code: "malformed_history" });

  await expect(
    inspectQuickHistoryFile({
      password: PASSWORD,
      ports: pickingPorts("../../escape.langnext-history", file.bytes),
    }),
  ).rejects.toMatchObject({ code: "unsupported" });
  await expect(
    inspectQuickHistoryFile({
      password: PASSWORD,
      ports: {
        pick: async () => ({ status: "cancelled" }),
        save: async () => ({ status: "failed" }),
      },
    }),
  ).rejects.toMatchObject({ code: "cancelled" });

  const huge = "你".repeat(1_100_000);
  const hugeActions = [{ id: ID_A, sourceText: huge, results: [result(0, "text", "Preset")] }];
  await expect(
    withReadMany(
      async () => hugeActions,
      () => exportQuickHistory({ ids: [ID_A], password: PASSWORD, ports: savingPorts([]) }),
    ),
  ).rejects.toMatchObject({ code: "oversized_selection" });

  await expect(
    withReadMany(
      async () => {
        throw new Error("missing_selection");
      },
      () => exportQuickHistory({ ids: [ID_A], password: PASSWORD, ports: savingPorts([]) }),
    ),
  ).rejects.toMatchObject({ code: "missing_selection" });

  await expect(
    withReadMany(
      async (ids) => actions.filter((action) => ids.includes(action.id)),
      () =>
        exportQuickHistory({ ids: [ID_A], password: PASSWORD, ports: savingPorts([], "exists") }),
    ),
  ).rejects.toMatchObject({ code: "exists" });
});

test("history transfer: merge wrappers validate selection and forward exact consent flags and digest", async () => {
  const native = nativeHistory();
  const originalPreview = native.previewHistoryMerge;
  const originalApply = native.applyHistoryMerge;
  try {
    const actions = validActions();
    let previewArg: HistorySnapshot[] = [];
    native.previewHistoryMerge = async (incoming) => {
      previewArg = incoming;
      return {
        digest: "digest-1",
        addedIds: [ID_B],
        identicalIds: [ID_A],
        conflictIds: [],
        displaced: [],
        localCount: 1,
        retention: 30,
      };
    };
    const preview = await previewHistoryMerge(actions);
    expect(preview.digest).toBe("digest-1");
    expect(previewArg).toEqual(actions);

    const calls: unknown[][] = [];
    native.applyHistoryMerge = async (...args) => {
      calls.push(args);
      return {
        digest: "digest-1",
        addedCount: 1,
        identicalCount: 1,
        conflictCount: 0,
        displacedCount: 0,
      };
    };
    const merged = await mergeQuickHistory(actions, { digest: "digest-1", acceptConflicts: true });
    expect(merged.addedCount).toBe(1);
    expect(calls[0]).toEqual([actions, "digest-1", true, false]);
    await mergeQuickHistory(actions, { digest: "digest-1" });
    expect(calls[1]).toEqual([actions, "digest-1", false, false]);

    const invalid = validActions();
    invalid[0]!.results[0]!.sourceLanguage = "xx";
    let previewCalls = 0;
    native.previewHistoryMerge = async () => {
      previewCalls += 1;
      return preview;
    };
    await expect(previewHistoryMerge(invalid)).rejects.toMatchObject({ code: "malformed_history" });
    expect(previewCalls).toBe(0);

    native.applyHistoryMerge = async () => {
      throw new Error("stale_preview");
    };
    let stale: unknown;
    try {
      await mergeQuickHistory(actions, { digest: "old" });
    } catch (error) {
      stale = error;
    }
    expect(stale).toMatchObject({ code: "stale_preview" });
    expect(stale instanceof QuickHistoryTransferError).toBe(true);
  } finally {
    native.previewHistoryMerge = originalPreview;
    native.applyHistoryMerge = originalApply;
  }
});

test("history transfer: merge waits behind a pending ordered history write", async () => {
  const native = nativeHistory();
  const originalRecord = native.record;
  const originalApply = native.applyHistoryMerge;
  let releaseRecord!: () => void;
  const recordGate = new Promise<void>((resolve) => {
    releaseRecord = resolve;
  });
  let recordStarted = false;
  let applyCalls = 0;
  try {
    native.record = async () => {
      recordStarted = true;
      await recordGate;
    };
    native.applyHistoryMerge = async () => {
      applyCalls += 1;
      return {
        digest: "digest-1",
        addedCount: 0,
        identicalCount: 2,
        conflictCount: 0,
        displacedCount: 0,
      };
    };
    const record = beginHistoryAction("queued write");
    record(result(0, "queued result", "Preset"));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(recordStarted).toBe(true);
    const pending = mergeQuickHistory(validActions(), { digest: "digest-1" });
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(applyCalls).toBe(0);
    releaseRecord();
    const merged = await pending;
    expect(applyCalls).toBe(1);
    expect(merged.identicalCount).toBe(2);
  } finally {
    native.record = originalRecord;
    native.applyHistoryMerge = originalApply;
  }
});
