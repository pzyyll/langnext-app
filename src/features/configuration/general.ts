import type { LanguageId } from "../../framework/languages";
import {
  LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
  parseStoredPreferences,
} from "../language-detection/preferences";
import { APPEARANCE_STORAGE_KEY, isAppearance, type Appearance } from "../settings/appearance";
import {
  LANGUAGE_STORAGE_KEY,
  isLanguagePreference,
  type LanguagePreference,
} from "../settings/language";
import type { ConfigurationReader, ConfigurationResult } from "./result";
import { configurationFailure, readConfigurationItem } from "./result";

export interface GeneralSettings {
  language: LanguagePreference;
  appearance: Appearance;
  nativeLanguage: LanguageId | null;
  preferredTranslationLanguage: LanguageId | null;
}

export async function readGeneralSettings(
  reader: ConfigurationReader,
): Promise<ConfigurationResult<GeneralSettings>> {
  const languageRead = await readConfigurationItem(reader, LANGUAGE_STORAGE_KEY, "general");
  if (!languageRead.ok) return languageRead;
  let language: LanguagePreference = "system";
  if (languageRead.value !== null) {
    if (!isLanguagePreference(languageRead.value)) {
      return configurationFailure("general", "malformed");
    }
    language = languageRead.value;
  }

  const appearanceRead = await readConfigurationItem(reader, APPEARANCE_STORAGE_KEY, "general");
  if (!appearanceRead.ok) return appearanceRead;
  let appearance: Appearance = "system";
  if (appearanceRead.value !== null) {
    if (!isAppearance(appearanceRead.value)) {
      return configurationFailure("general", "malformed");
    }
    appearance = appearanceRead.value;
  }

  const detectionRead = await readConfigurationItem(
    reader,
    LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
    "general",
  );
  if (!detectionRead.ok) return detectionRead;
  let nativeLanguage: LanguageId | null = null;
  let preferredTranslationLanguage: LanguageId | null = null;
  if (detectionRead.value !== null) {
    const parsed = parseStoredPreferences(detectionRead.value);
    if (!parsed.ok) {
      const code =
        parsed.key === "storage_unsupported_version" ? "unsupported_version" : "malformed";
      return configurationFailure("general", code);
    }
    nativeLanguage = parsed.preferences.nativeLanguage;
    preferredTranslationLanguage = parsed.preferences.preferredTranslationLanguage;
  }

  return {
    ok: true,
    value: { language, appearance, nativeLanguage, preferredTranslationLanguage },
  };
}
