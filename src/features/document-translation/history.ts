import { signal, Storage } from "nsh";
import { AUTO_LANGUAGE, isLanguageId, type LanguageId } from "../../framework/languages";
import { createLogger } from "../../services/log";

export const DOCUMENT_HISTORY_STORAGE_KEY = "documentTranslation.history.v1";
export const MAX_DOCUMENT_HISTORY_ITEMS = 20;
const STORAGE_VERSION = 1;

const log = createLogger("document-translation/history");

export interface DocumentHistoryEntry {
  id: string;
  fileName: string;
  savedPath: string;
  sourceLanguage: LanguageId | typeof AUTO_LANGUAGE;
  targetLanguage: LanguageId;
  billedCharacters: number | null;
  fileBytes: number;
  translatedAt: string;
}

export interface RecordDocumentHistoryInput {
  id?: string;
  fileName: string;
  savedPath: string;
  sourceLanguage: LanguageId | typeof AUTO_LANGUAGE;
  targetLanguage: LanguageId;
  billedCharacters: number | null;
  fileBytes: number;
  translatedAt?: string;
}

export interface DocumentHistoryStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export type DocumentHistoryStatus = "idle" | "loading" | "ready" | "error";

export interface DocumentHistoryStore {
  load(): Promise<void>;
  entries(): DocumentHistoryEntry[];
  status(): DocumentHistoryStatus;
  record(input: RecordDocumentHistoryInput): Promise<DocumentHistoryEntry | null>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(value: unknown): DocumentHistoryEntry | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.id !== "string" || value.id.trim().length === 0) return null;
  if (typeof value.fileName !== "string" || value.fileName.trim().length === 0) return null;
  if (typeof value.savedPath !== "string" || value.savedPath.trim().length === 0) return null;
  if (value.sourceLanguage !== AUTO_LANGUAGE && !isLanguageId(value.sourceLanguage)) return null;
  if (!isLanguageId(value.targetLanguage)) return null;
  if (
    value.billedCharacters !== null &&
    (typeof value.billedCharacters !== "number" ||
      !Number.isSafeInteger(value.billedCharacters) ||
      value.billedCharacters < 0)
  ) {
    return null;
  }
  if (
    typeof value.fileBytes !== "number" ||
    !Number.isSafeInteger(value.fileBytes) ||
    value.fileBytes < 0
  ) {
    return null;
  }
  if (typeof value.translatedAt !== "string" || Number.isNaN(Date.parse(value.translatedAt))) {
    return null;
  }
  return {
    id: value.id,
    fileName: value.fileName,
    savedPath: value.savedPath,
    sourceLanguage: value.sourceLanguage,
    targetLanguage: value.targetLanguage,
    billedCharacters: value.billedCharacters,
    fileBytes: value.fileBytes,
    translatedAt: value.translatedAt,
  };
}

function parseStoredHistory(raw: string | null): DocumentHistoryEntry[] {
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
  const entries: DocumentHistoryEntry[] = [];
  for (const item of parsed.items) {
    const valid = parseEntry(item);
    if (valid) entries.push(valid);
    if (entries.length >= MAX_DOCUMENT_HISTORY_ITEMS) break;
  }
  return entries;
}

function baseName(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return slash >= 0 ? path.slice(slash + 1) : path;
}

export function createDocumentHistoryStore(
  storage: DocumentHistoryStorage,
  now: () => Date = () => new Date(),
): DocumentHistoryStore {
  const entriesSignal = signal<DocumentHistoryEntry[]>([]);
  const statusSignal = signal<DocumentHistoryStatus>("idle");
  let writeQueue = Promise.resolve();
  let loadPromise: Promise<void> | null = null;

  const persist = async (items: DocumentHistoryEntry[]) => {
    await storage.setItem(
      DOCUMENT_HISTORY_STORAGE_KEY,
      JSON.stringify({ version: STORAGE_VERSION, items }),
    );
  };

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const next = writeQueue.then(task, task);
    writeQueue = next.catch(() => {});
    return next;
  };

  const load = () => {
    if (loadPromise) return loadPromise;
    if (statusSignal() === "ready") return Promise.resolve();
    statusSignal.set("loading");
    loadPromise = (async () => {
      try {
        const raw = await storage.getItem(DOCUMENT_HISTORY_STORAGE_KEY);
        entriesSignal.set(parseStoredHistory(raw));
        statusSignal.set("ready");
      } catch (error) {
        log.warn("Could not load document translation history.", error);
        entriesSignal.set([]);
        statusSignal.set("error");
      } finally {
        loadPromise = null;
      }
    })();
    return loadPromise;
  };

  const record = async (
    input: RecordDocumentHistoryInput,
  ): Promise<DocumentHistoryEntry | null> => {
    const savedName = baseName(input.savedPath).trim() || input.fileName.trim();
    const entry: DocumentHistoryEntry = {
      id: input.id ?? crypto.randomUUID(),
      fileName: savedName,
      savedPath: input.savedPath,
      sourceLanguage: input.sourceLanguage,
      targetLanguage: input.targetLanguage,
      billedCharacters: input.billedCharacters,
      fileBytes: Math.max(0, Math.trunc(input.fileBytes)),
      translatedAt: input.translatedAt ?? now().toISOString(),
    };
    let committed: DocumentHistoryEntry | null = null;
    await enqueue(async () => {
      if (statusSignal() !== "ready") {
        try {
          const raw = await storage.getItem(DOCUMENT_HISTORY_STORAGE_KEY);
          entriesSignal.set(parseStoredHistory(raw));
        } catch {
          // Keep current in-memory list when storage cannot be read before updating.
        }
      }
      const next = [entry, ...entriesSignal().filter((item) => item.id !== entry.id)].slice(
        0,
        MAX_DOCUMENT_HISTORY_ITEMS,
      );
      entriesSignal.set(next);
      statusSignal.set("ready");
      try {
        await persist(next);
        committed = entry;
      } catch (error) {
        log.warn("Could not save document translation history.", error);
      }
    });
    return committed;
  };

  const remove = async (id: string): Promise<void> => {
    await enqueue(async () => {
      const next = entriesSignal().filter((item) => item.id !== id);
      entriesSignal.set(next);
      try {
        await persist(next);
      } catch (error) {
        log.warn("Could not update document translation history.", error);
      }
    });
  };

  const clear = async (): Promise<void> => {
    await enqueue(async () => {
      entriesSignal.set([]);
      try {
        await persist([]);
      } catch (error) {
        log.warn("Could not clear document translation history.", error);
      }
    });
  };

  return {
    load,
    entries: () => entriesSignal(),
    status: () => statusSignal(),
    record,
    remove,
    clear,
  };
}

export const documentHistoryStore = createDocumentHistoryStore(Storage);
