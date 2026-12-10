import { DocumentHistoryNative } from "langnext-native";
import { signal } from "nsh";
import { AUTO_LANGUAGE, isLanguageId, type LanguageId } from "../../framework/languages";
import { createLogger } from "../../services/log";

export const MAX_DOCUMENT_HISTORY_ITEMS = 20;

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

/** SQLite-backed history operations, injected for isolated tests. */
export interface DocumentHistoryPort {
  list(): Promise<DocumentHistoryEntry[]>;
  record(entry: DocumentHistoryEntry): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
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

function baseName(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return slash >= 0 ? path.slice(slash + 1) : path;
}

export function createDocumentHistoryStore(
  port: DocumentHistoryPort,
  now: () => Date = () => new Date(),
): DocumentHistoryStore {
  const entriesSignal = signal<DocumentHistoryEntry[]>([]);
  const statusSignal = signal<DocumentHistoryStatus>("idle");
  let writeQueue = Promise.resolve();
  let loadPromise: Promise<void> | null = null;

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
        const rows = await port.list();
        entriesSignal.set(
          rows.map(parseEntry).filter((entry): entry is DocumentHistoryEntry => entry !== null),
        );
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
      try {
        await port.record(entry);
        entriesSignal.set(
          [entry, ...entriesSignal().filter((item) => item.id !== entry.id)].slice(
            0,
            MAX_DOCUMENT_HISTORY_ITEMS,
          ),
        );
        statusSignal.set("ready");
        committed = entry;
      } catch (error) {
        log.warn("Could not save document translation history.", error);
      }
    });
    return committed;
  };

  const remove = async (id: string): Promise<void> => {
    await enqueue(async () => {
      try {
        await port.remove(id);
        entriesSignal.set(entriesSignal().filter((item) => item.id !== id));
      } catch (error) {
        log.warn("Could not update document translation history.", error);
      }
    });
  };

  const clear = async (): Promise<void> => {
    await enqueue(async () => {
      try {
        await port.clear();
        entriesSignal.set([]);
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

const nativeDocumentHistory: DocumentHistoryPort = {
  list: async () => {
    const rows = await DocumentHistoryNative.listRecent();
    return rows.map((row) => ({
      id: row.id,
      fileName: row.fileName,
      savedPath: row.savedPath,
      sourceLanguage: row.sourceLanguage as LanguageId | typeof AUTO_LANGUAGE,
      targetLanguage: row.targetLanguage as LanguageId,
      billedCharacters: row.billedCharacters ?? null,
      fileBytes: row.fileBytes,
      translatedAt: row.translatedAt,
    }));
  },
  record: (entry) => DocumentHistoryNative.record(entry),
  remove: (id) => DocumentHistoryNative.remove(id),
  clear: () => DocumentHistoryNative.clear(),
};

export const documentHistoryStore = createDocumentHistoryStore(nativeDocumentHistory);
