import { signal, Storage } from "nsh";
import type { ImageLayoutChannel } from "../ocr/layout";
import {
  AUTO_LANGUAGE,
  isSourceLanguageId,
  isTargetLanguageId,
  type SourceLanguageId,
  type TargetLanguageId,
} from "../../framework/languages";
import { createLogger } from "../../services/log";

export const IMAGE_PREFERENCES_STORAGE_KEY = "imageTranslation.preferences.v1";

const STORAGE_VERSION = 1;

/** The toolbar choices the Images page keeps between launches. */
export interface ImageTranslationPreferences {
  /** The chosen translation preset; null falls back to the first enabled one. */
  presetId: string | null;
  ocrId?: ImageLayoutChannel;
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
}

export interface ImagePreferencesStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface ImagePreferencesStore {
  load(): Promise<void>;
  snapshot(): ImageTranslationPreferences;
  setOcr(id: ImageLayoutChannel): Promise<void>;
  setPreset(presetId: string | null): Promise<void>;
  setSource(language: SourceLanguageId): Promise<void>;
  setTarget(language: TargetLanguageId): Promise<void>;
}

const log = createLogger("image-translation/preferences");

function defaults(): ImageTranslationPreferences {
  return {
    presetId: null,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  };
}

/** Anything unreadable falls back to the defaults, never to a half-applied pair. */
function parse(raw: string | null): ImageTranslationPreferences {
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
    ...(record.ocrId === "baidu" || record.ocrId === "paddle" ? { ocrId: record.ocrId } : {}),
    presetId:
      typeof record.presetId === "string" && record.presetId.length > 0 ? record.presetId : null,
    sourceLanguage: isSourceLanguageId(record.sourceLanguage)
      ? record.sourceLanguage
      : AUTO_LANGUAGE,
    targetLanguage: isTargetLanguageId(record.targetLanguage)
      ? record.targetLanguage
      : AUTO_LANGUAGE,
  };
}

/** One serialized write per change, so a burst of picks ends with the last one on disk. */
export function createImagePreferencesStore(
  storage: ImagePreferencesStorage,
): ImagePreferencesStore {
  const preferencesSignal = signal<ImageTranslationPreferences>(defaults());
  let writeQueue: Promise<void> = Promise.resolve();

  const update = (patch: Partial<ImageTranslationPreferences>): Promise<void> => {
    const next = { ...preferencesSignal(), ...patch };
    preferencesSignal.set(next);
    const body = JSON.stringify({ version: STORAGE_VERSION, ...next });
    const queued = writeQueue.then(async () => {
      try {
        await storage.setItem(IMAGE_PREFERENCES_STORAGE_KEY, body);
      } catch (error) {
        log.warn("Could not save the image translation settings.", error);
      }
    });
    writeQueue = queued;
    return queued;
  };

  return {
    load: async () => {
      try {
        preferencesSignal.set(parse(await storage.getItem(IMAGE_PREFERENCES_STORAGE_KEY)));
      } catch (error) {
        log.warn("Could not load the image translation settings.", error);
        preferencesSignal.set(defaults());
      }
    },
    snapshot: () => ({ ...preferencesSignal() }),
    setOcr: (ocrId) => update({ ocrId }),
    setPreset: (presetId) => update({ presetId }),
    setSource: (sourceLanguage) => update({ sourceLanguage }),
    setTarget: (targetLanguage) => update({ targetLanguage }),
  };
}

export const imagePreferences = createImagePreferencesStore(Storage);
