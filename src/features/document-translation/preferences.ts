import { signal, Storage } from "nsh";
import {
  AUTO_LANGUAGE,
  isSourceLanguageId,
  isTargetLanguageId,
  type SourceLanguageId,
  type TargetLanguageId,
} from "../../framework/languages";
import { createLogger } from "../../services/log";
import type { DocumentTranslationRoute } from "./route";

export const DOCUMENT_PREFERENCES_STORAGE_KEY = "documentTranslation.preferences.v1";

const STORAGE_VERSION = 1;

/** The toolbar choices the Documents page keeps between launches. */
export interface DocumentTranslationPreferences {
  /** The chosen preset; null falls back to the first one the route offers. */
  presetId: string | null;
  /** The chosen route; null starts on whatever the presets make available. */
  route: DocumentTranslationRoute | null;
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
}

export interface DocumentPreferencesStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface DocumentPreferencesStore {
  load(): Promise<void>;
  snapshot(): DocumentTranslationPreferences;
  /** Records the toolbar as it stands; a route change may also move the preset. */
  remember(preferences: DocumentTranslationPreferences): Promise<void>;
}

const log = createLogger("document-translation/preferences");

function defaults(): DocumentTranslationPreferences {
  return {
    presetId: null,
    route: null,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  };
}

function isRoute(value: unknown): value is DocumentTranslationRoute {
  return value === "local" || value === "deepl";
}

/** Anything unreadable falls back to the defaults, never to a half-applied record. */
function parse(raw: string | null): DocumentTranslationPreferences {
  if (raw === null) return defaults();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return defaults();
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults();
  const record = value as Record<string, unknown>;
  if (record.version !== STORAGE_VERSION) return defaults();
  return {
    presetId:
      typeof record.presetId === "string" && record.presetId.length > 0 ? record.presetId : null,
    route: isRoute(record.route) ? record.route : null,
    sourceLanguage: isSourceLanguageId(record.sourceLanguage)
      ? record.sourceLanguage
      : AUTO_LANGUAGE,
    targetLanguage: isTargetLanguageId(record.targetLanguage)
      ? record.targetLanguage
      : AUTO_LANGUAGE,
  };
}

/** One serialized write per change, so a burst of picks ends with the last one on disk. */
export function createDocumentPreferencesStore(
  storage: DocumentPreferencesStorage,
): DocumentPreferencesStore {
  const preferencesSignal = signal<DocumentTranslationPreferences>(defaults());
  let writeQueue: Promise<void> = Promise.resolve();

  return {
    load: async () => {
      try {
        preferencesSignal.set(parse(await storage.getItem(DOCUMENT_PREFERENCES_STORAGE_KEY)));
      } catch (error) {
        log.warn("Could not load the document translation settings.", error);
        preferencesSignal.set(defaults());
      }
    },
    snapshot: () => ({ ...preferencesSignal() }),
    remember: (preferences) => {
      preferencesSignal.set({ ...preferences });
      const body = JSON.stringify({ version: STORAGE_VERSION, ...preferences });
      const queued = writeQueue.then(async () => {
        try {
          await storage.setItem(DOCUMENT_PREFERENCES_STORAGE_KEY, body);
        } catch (error) {
          log.warn("Could not save the document translation settings.", error);
        }
      });
      writeQueue = queued;
      return queued;
    },
  };
}

export const documentPreferences = createDocumentPreferencesStore(Storage);
