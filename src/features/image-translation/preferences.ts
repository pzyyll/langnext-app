import { signal, Storage } from "nsh";
import { runConfigurationWrite } from "../../framework/configuration-access";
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

export function defaultImageTranslationPreferences(): ImageTranslationPreferences {
  return {
    presetId: null,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: AUTO_LANGUAGE,
  };
}

/** Anything unreadable falls back to the defaults, never to a half-applied pair. */
function parse(raw: string | null): ImageTranslationPreferences {
  if (raw === null) return defaultImageTranslationPreferences();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return defaultImageTranslationPreferences();
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return defaultImageTranslationPreferences();
  const record = value as Record<string, unknown>;
  if (record.version !== STORAGE_VERSION) return defaultImageTranslationPreferences();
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

export type ImagePreferencesParseResult =
  | { ok: true; value: ImageTranslationPreferences }
  | { ok: false; code: "malformed" | "unsupported_version" };

/** Strict field checks for configuration capture; local load keeps its forgiving fallback. */
export function parseImagePreferencesStrict(raw: string): ImagePreferencesParseResult {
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

  let ocrId: ImageLayoutChannel | undefined;
  if (record.ocrId !== undefined && record.ocrId !== null) {
    if (record.ocrId !== "baidu" && record.ocrId !== "paddle") {
      return { ok: false, code: "malformed" };
    }
    ocrId = record.ocrId;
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

  return {
    ok: true,
    value: {
      presetId,
      ...(ocrId === undefined ? {} : { ocrId }),
      sourceLanguage,
      targetLanguage,
    },
  };
}

/** Encodes one full local record, including the local-only OCR choice. */
export function encodeImagePreferences(preferences: ImageTranslationPreferences): string {
  return JSON.stringify({
    version: STORAGE_VERSION,
    presetId: preferences.presetId,
    ...(preferences.ocrId === undefined ? {} : { ocrId: preferences.ocrId }),
    sourceLanguage: preferences.sourceLanguage,
    targetLanguage: preferences.targetLanguage,
  });
}
/** One serialized write per change, so a burst of picks ends with the last one on disk. */
export function createImagePreferencesStore(
  storage: ImagePreferencesStorage,
): ImagePreferencesStore {
  const preferencesSignal = signal<ImageTranslationPreferences>(
    defaultImageTranslationPreferences(),
  );
  let writeQueue: Promise<void> = Promise.resolve();

  const update = (patch: Partial<ImageTranslationPreferences>): Promise<void> => {
    const next = { ...preferencesSignal(), ...patch };
    preferencesSignal.set(next);
    const body = encodeImagePreferences(next);
    const queued = writeQueue.then(async () => {
      try {
        await runConfigurationWrite("translation", () =>
          storage.setItem(IMAGE_PREFERENCES_STORAGE_KEY, body),
        );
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
        preferencesSignal.set(defaultImageTranslationPreferences());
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
