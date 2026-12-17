import { expect, test } from "nsh/test";
import type { HistoryResult, HistorySnapshot } from "langnext-native";
import { TranslationHistoryNative } from "langnext-native";
import {
  beginHistoryAction,
  QUICK_HISTORY_MAX_BYTES,
  QUICK_HISTORY_RETENTION,
  QuickHistoryReadError,
  readAllQuickHistory,
  readQuickHistory,
} from "../../../src/features/quick-translate/history";

interface NativeDouble {
  record: (id: string, sourceText: string | null, result: HistoryResult) => Promise<void>;
  readMany: (ids: string[]) => Promise<HistorySnapshot[]>;
  listRecent: () => Promise<{ id: string; preview: string }[]>;
}

function nativeDouble(): NativeDouble {
  return TranslationHistoryNative as unknown as NativeDouble;
}

function result(position: number, text: string, presetName = "Preset"): HistoryResult {
  return { position, presetName, sourceLanguage: "en", targetLanguage: "zh", text };
}

function validSnapshot(id: string): HistorySnapshot {
  return { id, sourceText: "source", results: [result(0, "text")] };
}

test("quick history: reads queued writes as complete actions in newest-first order", async () => {
  const native = nativeDouble();
  const originalRecord = native.record;
  const originalReadMany = native.readMany;
  const saved = new Map<
    string,
    { sequence: number; id: string; sourceText: string; results: HistoryResult[] }
  >();
  let nextSequence = 0;
  let readCalls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const capturedIds: string[] = [];

  try {
    native.record = async (id, sourceText, entry) => {
      capturedIds.push(id);
      if (entry.text === "second action") await gate;
      if (sourceText !== null) {
        nextSequence += 1;
        saved.set(id, { sequence: nextSequence, id, sourceText, results: [] });
      }
      const stored = saved.get(id);
      if (stored === undefined) throw new Error("action not started");
      stored.results.push(entry);
    };
    native.readMany = async (ids) => {
      readCalls += 1;
      return [...saved.values()]
        .filter((entry) => ids.includes(entry.id))
        .sort((left, right) => right.sequence - left.sequence)
        .map((entry) => ({
          id: entry.id,
          sourceText: entry.sourceText,
          results: [...entry.results]
            .sort((left, right) => left.position - right.position)
            .map((item) => ({ ...item })),
        }));
    };

    const recordFirst = beginHistoryAction("  Keep  spaces\nand lines ");
    recordFirst(result(3, "third card", "Preset Two"));
    recordFirst(result(0, "zero card", "Preset One"));
    const recordSecond = beginHistoryAction("  Keep  spaces\nand lines ");
    recordSecond(result(0, "second action"));
    while (capturedIds.length < 3) await Promise.resolve();
    const selectedIds = [...new Set(capturedIds)];
    expect(selectedIds).toHaveLength(2);

    const reading = readQuickHistory(selectedIds);
    await Promise.resolve();
    expect(readCalls).toBe(0);
    release();
    const snapshots = await reading;

    expect(readCalls).toBe(1);
    expect(snapshots).toHaveLength(2);
    expect(snapshots.map((item) => item.id)).toEqual([selectedIds[1], selectedIds[0]]);
    expect(snapshots[0]!.sourceText).toBe("  Keep  spaces\nand lines ");
    expect(snapshots[1]!.sourceText).toBe("  Keep  spaces\nand lines ");
    expect(snapshots[1]!.results.map((item) => item.position)).toEqual([0, 3]);
    expect(snapshots[1]!.results.map((item) => item.text)).toEqual(["zero card", "third card"]);
    expect(snapshots[0]!.results.map((item) => item.text)).toEqual(["second action"]);
    expect(Object.keys(snapshots[0]!)).toEqual(["id", "sourceText", "results"]);
    expect(Object.keys(snapshots[0]!.results[0]!)).toEqual([
      "position",
      "presetName",
      "sourceLanguage",
      "targetLanguage",
      "text",
    ]);
    expect(JSON.stringify(snapshots)).not.toContain("preview");
  } finally {
    native.record = originalRecord;
    native.readMany = originalReadMany;
  }
});

test("quick history: rejects an invalid selection before calling the native reader", async () => {
  const native = nativeDouble();
  const originalReadMany = native.readMany;
  let calls = 0;
  try {
    native.readMany = async () => {
      calls += 1;
      return [];
    };
    const invalid = async (ids: string[]) => {
      await expect(readQuickHistory(ids)).rejects.toMatchObject({ code: "invalid_selection" });
    };
    await invalid([]);
    await invalid(["same", "same"]);
    await invalid(["   "]);
    await invalid(Array.from({ length: QUICK_HISTORY_RETENTION + 1 }, (_, index) => `id-${index}`));
    expect(calls).toBe(0);
  } finally {
    native.readMany = originalReadMany;
  }
});

test("quick history: rejects missing, malformed and oversized native selections as a unit", async () => {
  const native = nativeDouble();
  const originalReadMany = native.readMany;
  try {
    native.readMany = async () => {
      throw new Error("missing_selection");
    };
    await expect(readQuickHistory(["gone"])).rejects.toMatchObject({
      code: "missing_selection",
    });

    native.readMany = async () => {
      throw new Error("oversized_selection");
    };
    await expect(readQuickHistory(["big"])).rejects.toMatchObject({
      code: "oversized_selection",
    });

    native.readMany = async () => {
      throw new Error("something unexpected");
    };
    await expect(readQuickHistory(["id"])).rejects.toMatchObject({ code: "read_failed" });

    native.readMany = async (ids) => [validSnapshot(ids[0]!)];
    await expect(readQuickHistory(["a", "b"])).rejects.toMatchObject({
      code: "malformed_history",
    });

    native.readMany = async () => [
      { id: "a", sourceText: "source", results: [result(0, "text")] },
      { id: "a", sourceText: "source", results: [result(0, "text")] },
    ];
    await expect(readQuickHistory(["a", "b"])).rejects.toMatchObject({
      code: "malformed_history",
    });

    native.readMany = async () => [
      {
        id: "a",
        sourceText: "source",
        results: [{ ...result(0, "text"), sourceLanguage: "xx" }],
      },
    ];
    await expect(readQuickHistory(["a"])).rejects.toMatchObject({ code: "malformed_history" });

    native.readMany = async () => [
      {
        id: "a",
        sourceText: "source",
        results: [result(3, "three"), result(0, "zero")],
      },
    ];
    await expect(readQuickHistory(["a"])).rejects.toMatchObject({ code: "malformed_history" });

    native.readMany = async () => [{ id: "a", sourceText: "source", results: [] }];
    await expect(readQuickHistory(["a"])).rejects.toMatchObject({ code: "malformed_history" });

    native.readMany = async (ids) => [
      {
        id: ids[0]!,
        sourceText: "slice",
        results: [{ ...result(0, "text"), position: -1 }],
      },
    ];
    await expect(readQuickHistory(["a"])).rejects.toMatchObject({ code: "malformed_history" });

    native.readMany = async (ids) => [
      {
        id: ids[0]!,
        sourceText: "source",
        results: [result(0, "x".repeat(QUICK_HISTORY_MAX_BYTES))],
      },
    ];
    await expect(readQuickHistory(["a"])).rejects.toMatchObject({
      code: "oversized_selection",
    });
    let caught: unknown = null;
    try {
      await readQuickHistory(["a"]);
    } catch (error) {
      caught = error;
    }
    expect(caught instanceof QuickHistoryReadError).toBe(true);
  } finally {
    native.readMany = originalReadMany;
  }
});

test("quick history: reads every retained action for an all-history backup", async () => {
  const native = nativeDouble();
  const originalList = native.listRecent;
  const originalReadMany = native.readMany;
  const requested: string[][] = [];
  try {
    native.listRecent = async () => [
      { id: "newest", preview: "First" },
      { id: "oldest", preview: "Second" },
    ];
    native.readMany = async (ids) => {
      requested.push(ids);
      return ids.map((id) => validSnapshot(id));
    };
    const all = await readAllQuickHistory();
    expect(requested).toEqual([["newest", "oldest"]]);
    expect(all.map((item) => item.id)).toEqual(["newest", "oldest"]);

    native.listRecent = async () => [];
    native.readMany = async () => {
      throw new Error("empty history must not call readMany");
    };
    expect(await readAllQuickHistory()).toEqual([]);
  } finally {
    native.listRecent = originalList;
    native.readMany = originalReadMany;
  }
});
