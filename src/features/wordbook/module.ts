import type { FeatureModule, WordbookFeatureService } from "../../app/feature-modules";
import { WordbookSection } from "../settings/wordbook-section";
import { createAnkiClient } from "./anki-client";
import { wordbookSettingsStore } from "./settings";

/**
 * The Anki destination Quick Translate writes to. The service owns binding
 * validation and credential access, so a build without this module has no
 * collection action at all rather than one that fails when pressed.
 */
const wordbookService: WordbookFeatureService = {
  ankiEnabled: () => {
    const state = wordbookSettingsStore.view();
    return state.enabled && state.target !== null && state.error === null;
  },
  currentAnkiBinding: () => {
    const binding = wordbookSettingsStore.activeBinding();
    if (!binding) return null;
    return {
      profile: binding.profile,
      deckId: binding.deckId,
      noteTypeId: binding.noteTypeId,
      sourceField: binding.sourceField,
      translationField: binding.translationField,
    };
  },
  addToAnki: async (input) => {
    const key = await wordbookSettingsStore.readApiKey();
    return createAnkiClient(key ? { apiKey: key } : {}).addTranslation(input);
  },
};

/** Wordbook: one Anki destination, its settings section, and the Quick Translate actions. */
export const wordbookFeatureModule: FeatureModule = {
  id: "wordbook",
  // Loading reads the saved destination and never contacts Anki.
  load: async () => {
    await wordbookSettingsStore.load();
  },
  settingsSection: {
    titleKey: "settings.sections.wordbook",
    Component: WordbookSection,
    draft: {
      titleKey: "settings.wordbook.discardTitle",
      descriptionKey: "settings.wordbook.discardDescription",
      confirmKey: "settings.wordbook.discardConfirm",
    },
  },
  wordbook: wordbookService,
};
