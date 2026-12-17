import { expect, test } from "nsh/test";
import {
  createDocumentHistoryStore,
  MAX_DOCUMENT_HISTORY_ITEMS,
  type DocumentHistoryEntry,
  type DocumentHistoryPort,
} from "../../../src/features/document-translation/history";

function memoryPort(initial: DocumentHistoryEntry[] = []) {
  const rows = [...initial];
  const calls: string[] = [];
  const port: DocumentHistoryPort = {
    list: async () => {
      calls.push("list");
      return [...rows];
    },
    record: async (entry) => {
      calls.push(`record:${entry.id}`);
      rows.splice(0, rows.length, entry, ...rows.filter((item) => item.id !== entry.id));
    },
    remove: async (id) => {
      calls.push(`remove:${id}`);
      rows.splice(0, rows.length, ...rows.filter((item) => item.id !== id));
    },
    clear: async () => {
      calls.push("clear");
      rows.length = 0;
    },
  };
  return { port, rows, calls };
}

function entry(id: string, billed: number | null = 100): DocumentHistoryEntry {
  return {
    id,
    fileName: `${id}.md`,
    savedPath: `C:\\Out\\${id}.zh.md`,
    sourceLanguage: "en",
    targetLanguage: "zh",
    billedCharacters: billed,
    fileBytes: 2048,
    translatedAt: "2026-12-10T10:00:00.000Z",
  };
}

test("document history: loads, records newest-first, caps, removes, and clears", async () => {
  let tick = 0;
  const h = memoryPort([entry("old")]);
  const store = createDocumentHistoryStore(
    h.port,
    () => new Date(Date.UTC(2026, 11, 10, 12, 0, tick++)),
  );
  await store.load();
  expect(store.status()).toBe("ready");
  expect(store.entries().map((item) => item.id)).toEqual(["old"]);
  expect(h.calls).toEqual(["list"]);

  const recorded = await store.record({
    id: "new-1",
    fileName: "Guide.docx",
    savedPath: "C:\\Out\\Guide.zh.docx",
    sourceLanguage: "auto",
    targetLanguage: "zh",
    billedCharacters: null,
    fileBytes: 9150,
  });
  expect(recorded?.fileName).toBe("Guide.zh.docx");
  expect(store.entries().map((item) => item.id)).toEqual(["new-1", "old"]);
  expect(h.rows[0]?.id).toBe("new-1");

  for (let i = 0; i < MAX_DOCUMENT_HISTORY_ITEMS + 3; i += 1) {
    await store.record({
      id: `cap-${i}`,
      fileName: `doc-${i}.txt`,
      savedPath: `C:\\Out\\doc-${i}.en.txt`,
      sourceLanguage: "zh",
      targetLanguage: "en",
      billedCharacters: 500,
      fileBytes: 500,
    });
  }
  expect(store.entries()).toHaveLength(MAX_DOCUMENT_HISTORY_ITEMS);
  expect(store.entries()[0]?.id).toBe(`cap-${MAX_DOCUMENT_HISTORY_ITEMS + 2}`);

  await store.remove(`cap-${MAX_DOCUMENT_HISTORY_ITEMS + 2}`);
  expect(store.entries()[0]?.id).toBe(`cap-${MAX_DOCUMENT_HISTORY_ITEMS + 1}`);
  expect(h.rows.some((item) => item.id === `cap-${MAX_DOCUMENT_HISTORY_ITEMS + 2}`)).toBe(false);

  await store.clear();
  expect(store.entries()).toEqual([]);
  expect(h.rows).toEqual([]);
});

test("document history: drops malformed SQLite rows and reports load failures", async () => {
  const malformed = [
    entry("valid"),
    { id: "bad", fileName: "", savedPath: "", sourceLanguage: "en", targetLanguage: "zh" },
  ] as unknown as DocumentHistoryEntry[];
  const h = memoryPort(malformed);
  const store = createDocumentHistoryStore(h.port);
  await store.load();
  expect(store.status()).toBe("ready");
  expect(store.entries().map((item) => item.id)).toEqual(["valid"]);

  const failing: DocumentHistoryPort = {
    list: async () => {
      throw new Error("sqlite unavailable");
    },
    record: async () => {},
    remove: async () => {},
    clear: async () => {},
  };
  const failed = createDocumentHistoryStore(failing);
  await failed.load();
  expect(failed.status()).toBe("error");
  expect(failed.entries()).toEqual([]);
});
