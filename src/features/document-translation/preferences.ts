import { signal, Storage } from "nsh";
import { runConfigurationWrite } from "../../framework/configuration-access";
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

export function defaultDocumentTranslationPreferences(): DocumentTranslationPreferences {
  return {
    presetId: null,
    route: null,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  };
}

function isRoute(value: unknown): value is DocumentTranslationRoute {
  return value === "local" || value === "deepl" || value === "ai";
}

/** Anything unreadable falls back to the defaults, never to a half-applied record. */
function parse(raw: string | null): DocumentTranslationPreferences {
  if (raw === null) return defaultDocumentTranslationPreferences();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return defaultDocumentTranslationPreferences();
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return defaultDocumentTranslationPreferences();
  const record = value as Record<string, unknown>;
  if (record.version !== STORAGE_VERSION) return defaultDocumentTranslationPreferences();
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

export type DocumentPreferencesParseResult =
  | { ok: true; value: DocumentTranslationPreferences }
  | { ok: false; code: "malformed" | "unsupported_version" };

/** Strict field checks for configuration capture; local load keeps its forgiving fallback. */
export function parseDocumentPreferencesStrict(raw: string): DocumentPreferencesParseResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, code: "malformed" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, code: "malformed" };
  }
  const record = value as Record<string, unknown>;
  if (typeof record.version !== "number") return { ok: false, code: "malformed" };
  if (record.version !== STORAGE_VERSION) return { ok: false, code: "unsupported_version" };

  let presetId: string | null = null;
  if (record.presetId !== undefined && record.presetId !== null) {
    if (typeof record.presetId !== "string" || record.presetId.length === 0) {
      return { ok: false, code: "malformed" };
    }
    presetId = record.presetId;
  }

  let route: DocumentTranslationRoute | null = null;
  if (record.route !== undefined && record.route !== null) {
    if (!isRoute(record.route)) return { ok: false, code: "malformed" };
    route = record.route;
  }

  let sourceLanguage: SourceLanguageId = AUTO_LANGUAGE;
  if (record.sourceLanguage !== undefined) {
    if (!isSourceLanguageId(record.sourceLanguage)) {
      return { ok: false, code: "malformed" };
    }
    sourceLanguage = record.sourceLanguage;
  }
  let targetLanguage: TargetLanguageId = AUTO_LANGUAGE;
  if (record.targetLanguage !== undefined) {
    if (!isTargetLanguageId(record.targetLanguage)) {
      return { ok: false, code: "malformed" };
    }
    targetLanguage = record.targetLanguage;
  }

  return { ok: true, value: { presetId, route, sourceLanguage, targetLanguage } };
}

/** Encodes one full local record, including the saved route. */
export function encodeDocumentPreferences(preferences: DocumentTranslationPreferences): string {
  return JSON.stringify({
    version: STORAGE_VERSION,
    presetId: preferences.presetId,
    route: preferences.route,
    sourceLanguage: preferences.sourceLanguage,
    targetLanguage: preferences.targetLanguage,
  });
}
/** One serialized write per change, so a burst of picks ends with the last one on disk. */
export function createDocumentPreferencesStore(
  storage: DocumentPreferencesStorage,
): DocumentPreferencesStore {
  const preferencesSignal = signal<DocumentTranslationPreferences>(
    defaultDocumentTranslationPreferences(),
  );
  let writeQueue: Promise<void> = Promise.resolve();

  return {
    load: async () => {
      try {
        preferencesSignal.set(parse(await storage.getItem(DOCUMENT_PREFERENCES_STORAGE_KEY)));
      } catch (error) {
        log.warn("Could not load the document translation settings.", error);
        preferencesSignal.set(defaultDocumentTranslationPreferences());
      }
    },
    snapshot: () => ({ ...preferencesSignal() }),
    remember: (preferences) => {
      preferencesSignal.set({ ...preferences });
      const body = encodeDocumentPreferences(preferences);
      const queued = writeQueue.then(async () => {
        try {
          await runConfigurationWrite("translation", () =>
            storage.setItem(DOCUMENT_PREFERENCES_STORAGE_KEY, body),
          );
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
