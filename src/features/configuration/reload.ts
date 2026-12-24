import { notifyConfigurationReloaded } from "../../framework/configuration-access";
import { dictionaryChannels } from "../dictionary/store";
import { documentPreferences } from "../document-translation/preferences";
import { imagePreferences } from "../image-translation/preferences";
import { languageDetectionPreferences } from "../language-detection/preferences";
import { detectChannels } from "../language-detection/store";
import { loadModelsState } from "../models/store";
import { ocrChannels } from "../ocr/store";
import { presetsStore } from "../presets/store";
import { loadQuickTranslatePreferences } from "../quick-translate/preferences";
import { loadAppearance } from "../settings/appearance";
import { loadLanguage } from "../settings/language";
import { ttsChannels } from "../tts/store";

/** Reloads all portable configuration stores from storage and notifies live UI sessions. */
export async function reloadPortableConfigurationStores(): Promise<void> {
  await Promise.all([
    loadAppearance(),
    loadLanguage(),
    languageDetectionPreferences.load(),
    loadModelsState(),
    presetsStore.load(),
    detectChannels.load(),
    dictionaryChannels.load(),
    ocrChannels.load(),
    ttsChannels.load(),
    loadQuickTranslatePreferences(),
    imagePreferences.load(),
    documentPreferences.load(),
  ]);
  notifyConfigurationReloaded();
}
