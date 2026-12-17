import { signal } from "nsh";
import { isLanguageId, type LanguageId } from "../../framework/languages";
import { createLogger } from "../../services/log";

export const IMAGE_HISTORY_STORAGE_KEY = "imageTranslation.history.v1";
export const MAX_IMAGE_HISTORY_ITEMS = 20;
const STORAGE_VERSION = 1;

const log = createLogger("image-translation/history");

/** One completed comparison, kept without any provider or source file. */
export interface ImageHistoryEntry {
  id: string;
  /** The file name, or the localized clipboard name. */
  fileName: string;
  /** The OCR channel and mode label as it read when the run finished. */
  ocrChannelLabel: string;
  presetId: string | null;
  presetName: string;
  sourceLanguage: LanguageId;
  targetLanguage: LanguageId;
  /** The app-owned source artifact this row reads for its left pane. */
  sourcePath: string;
  /** The app-owned result artifact this row reads for its right pane. */
  resultPath: string;
  /** The source container, so the left pane decodes it again. */
  format: string;
  /** The oriented source size in pixels. */
  width: number;
  height: number;
  sourceText: string;
  targetText: string;
  translatedAt: string;
}

export interface RecordImageHistoryInput {
  id?: string;
  fileName: string;
  ocrChannelLabel: string;
  presetId: string | null;
  presetName: string;
  sourceLanguage: LanguageId;
  targetLanguage: LanguageId;
  format: string;
  width: number;
  height: number;
  sourceText: string;
  targetText: string;
  sourceBytes: Uint8Array;
  resultBytes: Uint8Array;
  translatedAt?: string;
}

/** The two artifacts one row reads back; a missing one makes the comparison unavailable. */
export interface ImageHistoryComparison {
  entry: ImageHistoryEntry;
  imageBytes: Uint8Array;
  resultBytes: Uint8Array;
}

/** App-owned artifact storage; a host without files may keep them in its own store. */
export interface ImageHistoryFiles {
  /** Stores one artifact and returns the path the index keeps. */
  write(entryId: string, kind: "source" | "result", bytes: Uint8Array): Promise<string>;
  read(path: string): Promise<Uint8Array | null>;
  remove(path: string): Promise<void>;
}

export interface ImageHistoryStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export type ImageHistoryStatus = "idle" | "loading" | "ready" | "error";

export interface ImageHistoryStore {
  load(): Promise<void>;
  entries(): ImageHistoryEntry[];
  status(): ImageHistoryStatus;
  record(input: RecordImageHistoryInput): Promise<ImageHistoryEntry | null>;
  /** Both artifact bytes, or null when this row can no longer be shown. */
  open(id: string): Promise<ImageHistoryComparison | null>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPixelCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseEntry(value: unknown): ImageHistoryEntry | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.id !== "string" || value.id.trim().length === 0) return null;
  if (typeof value.fileName !== "string" || value.fileName.trim().length === 0) return null;
  if (typeof value.ocrChannelLabel !== "string" || value.ocrChannelLabel.trim().length === 0) {
    return null;
  }
  if (value.presetId !== null && typeof value.presetId !== "string") return null;
  if (typeof value.presetName !== "string") return null;
  if (!isLanguageId(value.sourceLanguage)) return null;
  if (!isLanguageId(value.targetLanguage)) return null;
  if (typeof value.sourcePath !== "string" || value.sourcePath.length === 0) return null;
  if (typeof value.resultPath !== "string" || value.resultPath.length === 0) return null;
  if (typeof value.format !== "string" || value.format.length === 0) return null;
  if (!isPixelCount(value.width) || !isPixelCount(value.height)) return null;
  if (typeof value.sourceText !== "string" || typeof value.targetText !== "string") return null;
  if (typeof value.translatedAt !== "string" || Number.isNaN(Date.parse(value.translatedAt))) {
    return null;
  }
  return {
    id: value.id,
    fileName: value.fileName,
    ocrChannelLabel: value.ocrChannelLabel,
    presetId: value.presetId,
    presetName: value.presetName,
    sourceLanguage: value.sourceLanguage,
    targetLanguage: value.targetLanguage,
    sourcePath: value.sourcePath,
    resultPath: value.resultPath,
    format: value.format,
    width: value.width,
    height: value.height,
    sourceText: value.sourceText,
    targetText: value.targetText,
    translatedAt: value.translatedAt,
  };
}

function parseStoredHistory(raw: string | null): ImageHistoryEntry[] {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (
    !isPlainObject(parsed) ||
    parsed.version !== STORAGE_VERSION ||
    !Array.isArray(parsed.items)
  ) {
    return [];
  }
  const entries: ImageHistoryEntry[] = [];
  for (const item of parsed.items) {
    const valid = parseEntry(item);
    if (valid) entries.push(valid);
    if (entries.length >= MAX_IMAGE_HISTORY_ITEMS) break;
  }
  return entries;
}
/**
 * A bounded, serialized image comparison cache. Artifacts are written before a row is
 * published, so a half-written row never appears; the index never holds image bytes.
 */
export function createImageHistoryStore(
  storage: ImageHistoryStorage,
  files: ImageHistoryFiles,
  now: () => Date = () => new Date(),
): ImageHistoryStore {
  const entriesSignal = signal<ImageHistoryEntry[]>([]);
  const statusSignal = signal<ImageHistoryStatus>("idle");
  let writeQueue = Promise.resolve();
  let loadPromise: Promise<void> | null = null;

  const persist = async (items: ImageHistoryEntry[]) => {
    await storage.setItem(
      IMAGE_HISTORY_STORAGE_KEY,
      JSON.stringify({ version: STORAGE_VERSION, items }),
    );
  };

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const next = writeQueue.then(task, task);
    writeQueue = next.catch(() => {});
    return next;
  };

  const discard = async (entry: ImageHistoryEntry) => {
    for (const path of [entry.sourcePath, entry.resultPath]) {
      try {
        await files.remove(path);
      } catch (error) {
        log.warn("Could not remove an image history artifact.", error);
      }
    }
  };

  const load = () => {
    if (loadPromise) return loadPromise;
    if (statusSignal() === "ready") return Promise.resolve();
    statusSignal.set("loading");
    loadPromise = (async () => {
      try {
        const raw = await storage.getItem(IMAGE_HISTORY_STORAGE_KEY);
        entriesSignal.set(parseStoredHistory(raw));
        statusSignal.set("ready");
      } catch (error) {
        log.warn("Could not load image translation history.", error);
        entriesSignal.set([]);
        statusSignal.set("error");
      } finally {
        loadPromise = null;
      }
    })();
    return loadPromise;
  };

  const record = async (input: RecordImageHistoryInput): Promise<ImageHistoryEntry | null> => {
    const id = input.id ?? crypto.randomUUID();
    let sourcePath: string;
    let resultPath: string;
    try {
      sourcePath = await files.write(id, "source", input.sourceBytes);
      resultPath = await files.write(id, "result", input.resultBytes);
    } catch (error) {
      log.warn("Could not write an image history artifact.", error);
      return null;
    }
    const entry: ImageHistoryEntry = {
      id,
      fileName: input.fileName.trim() || input.fileName,
      ocrChannelLabel: input.ocrChannelLabel,
      presetId: input.presetId,
      presetName: input.presetName,
      sourceLanguage: input.sourceLanguage,
      targetLanguage: input.targetLanguage,
      sourcePath,
      resultPath,
      format: input.format,
      width: input.width,
      height: input.height,
      sourceText: input.sourceText,
      targetText: input.targetText,
      translatedAt: input.translatedAt ?? now().toISOString(),
    };
    let committed: ImageHistoryEntry | null = null;
    await enqueue(async () => {
      const current = statusSignal() === "ready" ? entriesSignal() : null;
      let items = current;
      if (items === null) {
        try {
          items = parseStoredHistory(await storage.getItem(IMAGE_HISTORY_STORAGE_KEY));
        } catch {
          items = entriesSignal();
        }
      }
      const next = [entry, ...items.filter((item) => item.id !== entry.id)];
      const evicted = next.slice(MAX_IMAGE_HISTORY_ITEMS);
      const kept = next.slice(0, MAX_IMAGE_HISTORY_ITEMS);
      entriesSignal.set(kept);
      statusSignal.set("ready");
      try {
        await persist(kept);
        committed = entry;
      } catch (error) {
        log.warn("Could not save image translation history.", error);
      }
      for (const dropped of evicted) {
        await discard(dropped);
      }
    });
    if (committed === null) {
      await discard(entry);
      return null;
    }
    return committed;
  };

  const open = async (id: string): Promise<ImageHistoryComparison | null> => {
    await load();
    const entry = entriesSignal().find((item) => item.id === id) ?? null;
    if (entry === null) return null;
    try {
      const [imageBytes, resultBytes] = await Promise.all([
        files.read(entry.sourcePath),
        files.read(entry.resultPath),
      ]);
      if (imageBytes === null || resultBytes === null) return null;
      return { entry, imageBytes, resultBytes };
    } catch (error) {
      log.warn("Could not read an image history artifact.", error);
      return null;
    }
  };

  const remove = async (id: string): Promise<void> => {
    await load();
    let removed: ImageHistoryEntry | null = null;
    await enqueue(async () => {
      const entry = entriesSignal().find((item) => item.id === id) ?? null;
      if (entry === null) return;
      const next = entriesSignal().filter((item) => item.id !== id);
      entriesSignal.set(next);
      try {
        await persist(next);
        removed = entry;
      } catch (error) {
        log.warn("Could not update image translation history.", error);
      }
    });
    if (removed !== null) await discard(removed);
  };

  const clear = async (): Promise<void> => {
    await load();
    let dropped: ImageHistoryEntry[] = [];
    await enqueue(async () => {
      dropped = entriesSignal();
      entriesSignal.set([]);
      try {
        await persist([]);
      } catch (error) {
        log.warn("Could not clear image translation history.", error);
      }
    });
    for (const entry of dropped) {
      await discard(entry);
    }
  };

  return {
    load,
    entries: () => entriesSignal(),
    status: () => statusSignal(),
    record,
    open,
    remove,
    clear,
  };
}
