import { expect, test } from "nsh/test";
import {
  createDocumentHistoryStore,
  DOCUMENT_HISTORY_STORAGE_KEY,
  MAX_DOCUMENT_HISTORY_ITEMS,
  type DocumentHistoryStorage,
} from "./history";

function memoryStorage(initial: Record<string, string> = {}): DocumentHistoryStorage & {
  data: Record<string, string>;
} {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: async (key) => data[key] ?? null,
    setItem: async (key, value) => {
      data[key] = value;
    },
  };
}

test("document history: loads, skips malformed entries, records newest-first, caps, removes, and clears", async () => {
  let tick = 0;
  const storage = memoryStorage({
    [DOCUMENT_HISTORY_STORAGE_KEY]: JSON.stringify({
      version: 1,
      items: [
        {
          id: "valid-1",
          fileName: "Report.pdf",
          savedPath: "C:\\Out\\Report.zh.pdf",
          sourceLanguage: "en",
          targetLanguage: "zh",
          billedCharacters: 18420,
          fileBytes: 2048,
          translatedAt: "2026-12-09T10:00:00.000Z",
        },
        { id: "bad", fileName: "" },
      ],
    }),
  });
  const store = createDocumentHistoryStore(
    storage,
    () => new Date(Date.UTC(2026, 11, 10, 12, 0, tick++)),
  );
  await store.load();
  expect(store.status()).toBe("ready");
  expect(store.entries()).toHaveLength(1);
  expect(store.entries()[0]?.id).toBe("valid-1");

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
  expect(store.entries().map((entry) => entry.id)).toEqual(["new-1", "valid-1"]);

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

  await store.clear();
  expect(store.entries()).toEqual([]);
  expect(JSON.parse(storage.data[DOCUMENT_HISTORY_STORAGE_KEY]!).items).toEqual([]);
});

test("document history: handles malformed storage JSON cleanly", async () => {
  const storage = memoryStorage({ [DOCUMENT_HISTORY_STORAGE_KEY]: "{broken" });
  const store = createDocumentHistoryStore(storage);
  await store.load();
  expect(store.status()).toBe("ready");
  expect(store.entries()).toEqual([]);
});
