import type { ChannelConfiguration, PortableChainConfig } from "./channels";
import type { PresetConfiguration } from "../presets/persistence";
import type { PortableQuickCard, TranslationPreferences } from "./translation";

function isChainConfig(config: unknown): config is PortableChainConfig {
  return (
    typeof config === "object" &&
    config !== null &&
    Array.isArray((config as { modelIds?: unknown }).modelIds)
  );
}

/** Every required saved-model target named by an AI preset or configured AI channel. */
export function collectReferencedModelIds(
  presets: PresetConfiguration,
  channels: ChannelConfiguration,
): Set<string> {
  const referenced = new Set<string>();
  for (const preset of presets.items) {
    if (preset.engine.kind !== "ai") continue;
    for (const modelId of preset.engine.modelIds) referenced.add(modelId);
  }
  for (const capability of ["detect", "ocr", "tts", "dictionary"] as const) {
    for (const channel of channels[capability]) {
      if (isChainConfig(channel.config)) {
        for (const modelId of channel.config.modelIds) referenced.add(modelId);
      }
    }
  }
  return referenced;
}

function pruneCard(
  card: PortableQuickCard,
  presetById: ReadonlyMap<string, PresetConfiguration["items"][number]>,
): PortableQuickCard | null {
  const preset = presetById.get(card.presetId);
  if (preset === undefined) return null;
  if (card.templateId === null) return card;
  if (preset.engine.kind !== "ai") {
    return { id: card.id, presetId: card.presetId, templateId: null };
  }
  const ownsTemplate = preset.engine.templates.some((template) => template.id === card.templateId);
  return ownsTemplate
    ? card
    : { id: card.id, presetId: card.presetId, templateId: null };
}

/**
 * Rewrites only stale last-used selections: cards whose preset no longer exists are dropped,
 * missing/foreign card templates become null, and stale image/document preset ids become null.
 */
export function pruneStaleTranslationChoices(
  presets: PresetConfiguration,
  translation: TranslationPreferences,
): TranslationPreferences {
  const presetById = new Map(presets.items.map((preset) => [preset.id, preset]));
  const cards: PortableQuickCard[] = [];
  for (const card of translation.quick.cards) {
    const kept = pruneCard(card, presetById);
    if (kept !== null) cards.push(kept);
  }
  const keepPresetId = (presetId: string | null): string | null =>
    presetId !== null && presetById.has(presetId) ? presetId : null;
  return {
    quick: {
      sourceLanguage: translation.quick.sourceLanguage,
      targetLanguage: translation.quick.targetLanguage,
      autoTranslate: translation.quick.autoTranslate,
      markdownEnabled: translation.quick.markdownEnabled,
      cards,
    },
    image: {
      sourceLanguage: translation.image.sourceLanguage,
      targetLanguage: translation.image.targetLanguage,
      presetId: keepPresetId(translation.image.presetId),
    },
    document: {
      sourceLanguage: translation.document.sourceLanguage,
      targetLanguage: translation.document.targetLanguage,
      presetId: keepPresetId(translation.document.presetId),
      route: translation.document.route,
    },
  };
}
