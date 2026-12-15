import type { DocumentTranslationRoute } from "../document-translation/route";
import {
  defaultDocumentTranslationPreferences,
  parseDocumentPreferencesStrict,
  DOCUMENT_PREFERENCES_STORAGE_KEY,
} from "../document-translation/preferences";
import {
  defaultImageTranslationPreferences,
  parseImagePreferencesStrict,
  IMAGE_PREFERENCES_STORAGE_KEY,
} from "../image-translation/preferences";
import {
  defaultQuickTranslatePreferences,
  parseQuickTranslatePreferencesResult,
  QUICK_TRANSLATE_PREFERENCES_KEY,
} from "../quick-translate/preferences";
import type {
  SourceLanguageId,
  TargetLanguageId,
} from "../../framework/languages";
import type { ConfigurationReader, ConfigurationResult } from "./result";
import { configurationFailure, readConfigurationItem } from "./result";

const SECTION = "translation" as const;

export interface PortableQuickCard {
  id: string;
  presetId: string;
  templateId: string | null;
}

export interface PortableQuickPreferences {
  sourceLanguage: SourceLanguageId | null;
  targetLanguage: TargetLanguageId | null;
  autoTranslate: boolean;
  markdownEnabled: boolean;
  cards: PortableQuickCard[];
}

export interface PortableImagePreferences {
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
  presetId: string | null;
}

export interface PortableDocumentPreferences {
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
  presetId: string | null;
  route: DocumentTranslationRoute | null;
}

export interface TranslationPreferences {
  quick: PortableQuickPreferences;
  image: PortableImagePreferences;
  document: PortableDocumentPreferences;
}

function defaultQuickPreferences(): PortableQuickPreferences {
  const defaults = defaultQuickTranslatePreferences();
  return {
    sourceLanguage: defaults.sourceLanguage,
    targetLanguage: defaults.targetLanguage,
    autoTranslate: defaults.autoTranslate,
    markdownEnabled: defaults.markdownEnabled,
    cards: [],
  };
}

export async function readTranslationPreferences(
  reader: ConfigurationReader,
): Promise<ConfigurationResult<TranslationPreferences>> {
  const quickRead = await readConfigurationItem(
    reader,
    QUICK_TRANSLATE_PREFERENCES_KEY,
    SECTION,
  );
  if (!quickRead.ok) return quickRead;
  let quick: PortableQuickPreferences;
  if (quickRead.value === null) {
    quick = defaultQuickPreferences();
  } else {
    const parsed = parseQuickTranslatePreferencesResult(quickRead.value);
    if (!parsed.ok) return configurationFailure(SECTION, parsed.code);
    quick = {
      sourceLanguage: parsed.value.sourceLanguage,
      targetLanguage: parsed.value.targetLanguage,
      autoTranslate: parsed.value.autoTranslate,
      markdownEnabled: parsed.value.markdownEnabled,
      cards: parsed.value.cards.map((card) => ({
        id: card.id,
        presetId: card.presetId,
        templateId: card.templateId,
      })),
    };
  }

  const imageRead = await readConfigurationItem(reader, IMAGE_PREFERENCES_STORAGE_KEY, SECTION);
  if (!imageRead.ok) return imageRead;
  let image: PortableImagePreferences;
  if (imageRead.value === null) {
    const defaults = defaultImageTranslationPreferences();
    image = {
      sourceLanguage: defaults.sourceLanguage,
      targetLanguage: defaults.targetLanguage,
      presetId: defaults.presetId,
    };
  } else {
    const parsed = parseImagePreferencesStrict(imageRead.value);
    if (!parsed.ok) return configurationFailure(SECTION, parsed.code);
    image = {
      sourceLanguage: parsed.value.sourceLanguage,
      targetLanguage: parsed.value.targetLanguage,
      presetId: parsed.value.presetId,
    };
  }

  const documentRead = await readConfigurationItem(
    reader,
    DOCUMENT_PREFERENCES_STORAGE_KEY,
    SECTION,
  );
  if (!documentRead.ok) return documentRead;
  let document: PortableDocumentPreferences;
  if (documentRead.value === null) {
    const defaults = defaultDocumentTranslationPreferences();
    document = {
      sourceLanguage: defaults.sourceLanguage,
      targetLanguage: defaults.targetLanguage,
      presetId: defaults.presetId,
      route: defaults.route,
    };
  } else {
    const parsed = parseDocumentPreferencesStrict(documentRead.value);
    if (!parsed.ok) return configurationFailure(SECTION, parsed.code);
    document = {
      sourceLanguage: parsed.value.sourceLanguage,
      targetLanguage: parsed.value.targetLanguage,
      presetId: parsed.value.presetId,
      route: parsed.value.route,
    };
  }

  return { ok: true, value: { quick, image, document } };
}
