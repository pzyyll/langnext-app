import { expect, test } from "nsh/test";
import {
  IMAGE_HISTORY_STORAGE_KEY,
  MAX_IMAGE_HISTORY_ITEMS,
  createImageHistoryStore,
  type ImageHistoryFiles,
  type ImageHistoryStorage,
  type RecordImageHistoryInput,
} from "../../../src/features/image-translation/history";

const SOURCE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const RESULT = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);

function memoryStorage(): ImageHistoryStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
  };
}

function memoryFiles(options: { failWrites?: boolean } = {}) {
  const written = new Map<string, Uint8Array>();
  const removed: string[] = [];
  const files: ImageHistoryFiles = {
    write: async (entryId, kind, bytes) => {
      if (options.failWrites) throw new Error("disk full");
      const path = `image-translation/${entryId}/${kind}.bin`;
      written.set(path, bytes);
      return path;
    },
    read: async (path) => written.get(path) ?? null,
    remove: async (path) => {
      removed.push(path);
      written.delete(path);
    },
  };
  return { files, written, removed };
}

function run(overrides: Partial<RecordImageHistoryInput> = {}): RecordImageHistoryInput {
  return {
    id: "run-1",
    fileName: "Clipboard image",
    ocrChannelLabel: "Baidu OCR · Accurate",
    presetId: "web",
    presetName: "Google Web",
    sourceLanguage: "zh",
    targetLanguage: "en",
    format: "png",
    width: 40,
    height: 24,
    sourceText: "你好\n设置",
    targetText: "Hello\nSettings",
    sourceBytes: SOURCE,
    resultBytes: RESULT,
    translatedAt: "2026-12-10T10:00:00.000Z",
    ...overrides,
  };
}

test("image history: a fresh store replays a row offline with no provider or source file", async () => {
  const storage = memoryStorage();
  const { files } = memoryFiles();
  const recorded = await createImageHistoryStore(storage, files).record(run());
  expect(recorded).not.toBeNull();

  // Nothing in the index is image data.
  const raw = storage.values.get(IMAGE_HISTORY_STORAGE_KEY) ?? "";
  expect(raw).not.toContain(Buffer.from(SOURCE).toString("base64"));
  expect(JSON.parse(raw).items[0].targetText).toBe("Hello\nSettings");

  const reopened = createImageHistoryStore(storage, files);
  await reopened.load();
  expect(reopened.entries()).toHaveLength(1);
  const comparison = await reopened.open("run-1");
  expect(comparison).not.toBeNull();
  expect(comparison!.entry).toMatchObject({
    fileName: "Clipboard image",
    ocrChannelLabel: "Baidu OCR · Accurate",
    presetName: "Google Web",
    sourceLanguage: "zh",
    targetLanguage: "en",
    sourceText: "你好\n设置",
    targetText: "Hello\nSettings",
    width: 40,
    height: 24,
    translatedAt: "2026-12-10T10:00:00.000Z",
  });
  expect(comparison!.imageBytes).toEqual(SOURCE);
  expect(comparison!.resultBytes).toEqual(RESULT);
});

test("image history: rows are newest first and the oldest artifacts go at the limit", async () => {
  const storage = memoryStorage();
  const { files, removed } = memoryFiles();
  let minute = 0;
  const store = createImageHistoryStore(storage, files, () => {
    minute += 1;
    return new Date(Date.UTC(2026, 11, 10, 10, minute));
  });
  for (let index = 0; index < MAX_IMAGE_HISTORY_ITEMS + 1; index += 1) {
    const saved = await store.record(run({ id: `run-${index}`, fileName: `shot-${index}.png` }));
    expect(saved).not.toBeNull();
  }
  const entries = store.entries();
  expect(entries).toHaveLength(MAX_IMAGE_HISTORY_ITEMS);
  expect(entries[0]!.id).toBe(`run-${MAX_IMAGE_HISTORY_ITEMS}`);
  expect(entries.some((entry) => entry.id === "run-0")).toBe(false);
  expect(removed).toEqual([
    "image-translation/run-0/source.bin",
    "image-translation/run-0/result.bin",
  ]);
});

test("image history: a failed artifact write publishes no half-written row", async () => {
  const storage = memoryStorage();
  const { files } = memoryFiles({ failWrites: true });
  const store = createImageHistoryStore(storage, files);
  expect(await store.record(run())).toBeNull();
  expect(store.entries()).toEqual([]);
  expect(storage.values.get(IMAGE_HISTORY_STORAGE_KEY)).toBeUndefined();
});

test("image history: a missing artifact marks the comparison unavailable", async () => {
  const storage = memoryStorage();
  const { files, written } = memoryFiles();
  const store = createImageHistoryStore(storage, files);
  await store.record(run());
  written.delete("image-translation/run-1/result.bin");
  expect(await store.open("run-1")).toBeNull();
  expect(store.entries()).toHaveLength(1);
});

test("image history: remove and clear delete only their own artifacts", async () => {
  const storage = memoryStorage();
  const { files, removed, written } = memoryFiles();
  const store = createImageHistoryStore(storage, files);
  await store.record(run({ id: "keep" }));
  await store.record(run({ id: "drop" }));
  await store.remove("drop");
  expect(removed.sort()).toEqual([
    "image-translation/drop/result.bin",
    "image-translation/drop/source.bin",
  ]);
  expect(store.entries().map((entry) => entry.id)).toEqual(["keep"]);
  expect(written.has("image-translation/keep/source.bin")).toBe(true);

  await store.clear();
  expect(store.entries()).toEqual([]);
  expect(written.size).toBe(0);
  expect(JSON.parse(storage.values.get(IMAGE_HISTORY_STORAGE_KEY) ?? "{}")).toEqual({
    version: 1,
    items: [],
  });
});

test("image history: a malformed index starts empty", async () => {
  const storage = memoryStorage();
  storage.values.set(IMAGE_HISTORY_STORAGE_KEY, "{not json");
  const { files } = memoryFiles();
  const store = createImageHistoryStore(storage, files);
  await store.load();
  expect(store.entries()).toEqual([]);
});
