import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { ProviderChannel } from "../../modules/ai/contracts/channel";
import type { ProviderModel } from "../../modules/ai/contracts/model";
import { effectiveThinkingFacts } from "../../modules/ai/runtime/thinking-levels";
import { resolveThinkingModel } from "../../modules/ai/runtime/pi-model";
import type { ProviderPresentation } from "../../modules/ai/ui/contracts";
import { providerSettingsRegistry } from "../../modules/ai/ui/registry";
import {
  isEffectiveApiSupported,
  resolveEffectiveCapabilities,
  resolveEffectiveDisplayName,
  resolveEffectiveApi,
  type ModelPurpose,
} from "../models/model-helpers";
import { modelsStore } from "../models/store";
import type { ModelChoice, PresetEngine, TranslationPreset } from "./types";

export interface ModelBindingInfo {
  id: string;
  label: string;
  available: boolean;
  reason: string | null;
  providerTypeId?: string;
}

function formatChoiceLabel(channel: ProviderChannel, model: ProviderModel): string {
  return t("presets.model.choiceLabel", {
    channel: channel.displayName,
    model: resolveEffectiveDisplayName(model),
  });
}

export function readAvailableModelChoices(purpose: ModelPurpose = "text"): ModelChoice[] {
  if (modelsStore.channelsError() !== null) {
    return [];
  }

  const channels = modelsStore.channels();
  const models = modelsStore.models();
  const channelById = new Map(channels.map((channel) => [channel.id, channel]));

  const choices: Array<{ sortOrder: number; choice: ModelChoice }> = [];

  for (const model of models) {
    if (!model.enabled || model.syncStatus === "missing") continue;
    const channel = channelById.get(model.providerId);
    if (!channel || !channel.enabled) continue;
    if (!resolveEffectiveCapabilities(model)[purpose]) continue;
    if (!isEffectiveApiSupported(channel, model, purpose)) continue;

    choices.push({
      sortOrder: channel.sortOrder,
      choice: {
        id: model.id,
        channelId: channel.id,
        modelKey: model.modelKey,
        label: formatChoiceLabel(channel, model),
      },
    });
  }

  choices.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) {
      return a.sortOrder - b.sortOrder;
    }
    return a.choice.label.localeCompare(b.choice.label);
  });

  return choices.map((entry) => entry.choice);
}

/** A bound model's effective thinking levels, or whether they could be read at all. */
export interface ModelThinkingLevelInfo {
  /** False when the model or its channel cannot be resolved, so its levels are unknown. */
  known: boolean;
  /** Pi-ordered effective levels; empty when the model offers no reasoning levels. */
  levels: readonly ModelThinkingLevel[];
}

export function resolveModelThinkingLevelInfo(modelId: string): ModelThinkingLevelInfo {
  if (modelsStore.channelsError() !== null) {
    return { known: false, levels: [] };
  }
  const model = modelsStore.models().find((entry) => entry.id === modelId);
  if (!model) return { known: false, levels: [] };
  const channel = modelsStore.channels().find((entry) => entry.id === model.providerId);
  if (!channel) return { known: false, levels: [] };
  try {
    const resolved = resolveThinkingModel({
      providerTypeId: channel.presetId,
      api: resolveEffectiveApi(model, channel.defaultApi),
      baseUrl: channel.baseUrl,
      modelId: model.modelKey,
      modelFacts: {
        capabilities: resolveEffectiveCapabilities(model),
        contextLimit: model.contextLimit,
        maxTokens: model.maxTokens,
        ...effectiveThinkingFacts(model),
      },
    });
    return { known: true, levels: resolved.levels };
  } catch {
    return { known: true, levels: [] };
  }
}

/** Returns a model's effective levels for saved-preset cleanup; null when they cannot be read. */
export function resolveModelThinkingLevels(modelId: string): readonly ModelThinkingLevel[] | null {
  const info = resolveModelThinkingLevelInfo(modelId);
  return info.known ? info.levels : null;
}

/** Resolves display label and unavailability reason for any bound model ID without exposing raw IDs. */
export function resolveModelBindingInfo(
  modelId: string,
  purpose: ModelPurpose = "text",
): ModelBindingInfo {
  if (modelsStore.channelsError() !== null) {
    return {
      id: modelId,
      label: t("presets.model.unavailableLabel"),
      available: false,
      reason: t("presets.model.reasonCatalogLoadFailed"),
    };
  }

  const models = modelsStore.models();
  const model = models.find((entry) => entry.id === modelId);
  if (!model) {
    return {
      id: modelId,
      label: t("presets.model.removedLabel"),
      available: false,
      reason: t("presets.model.reasonDeleted"),
    };
  }

  const channel = modelsStore.channels().find((entry) => entry.id === model.providerId);
  if (!channel) {
    return {
      id: modelId,
      label: resolveEffectiveDisplayName(model),
      available: false,
      reason: t("presets.model.reasonDeleted"),
    };
  }

  const label = formatChoiceLabel(channel, model);
  const providerTypeId = channel.presetId;

  if (!isEffectiveApiSupported(channel, model, purpose)) {
    return {
      id: modelId,
      label,
      available: false,
      reason: t("presets.model.reasonUnsupported"),
      providerTypeId,
    };
  }
  if (!channel.enabled) {
    return {
      id: modelId,
      label,
      available: false,
      reason: t("presets.model.reasonChannelDisabled"),
      providerTypeId,
    };
  }
  if (model.syncStatus === "missing") {
    return {
      id: modelId,
      label,
      available: false,
      reason: t("presets.model.reasonMissing"),
      providerTypeId,
    };
  }
  if (!model.enabled) {
    return {
      id: modelId,
      label,
      available: false,
      reason: t("presets.model.reasonModelDisabled"),
      providerTypeId,
    };
  }
  if (!resolveEffectiveCapabilities(model)[purpose]) {
    return {
      id: modelId,
      label,
      available: false,
      reason:
        purpose === "image"
          ? t("presets.model.reasonNotImageCapable")
          : t("presets.model.reasonNotTextCapable"),
      providerTypeId,
    };
  }

  return {
    id: modelId,
    label,
    available: true,
    reason: null,
    providerTypeId,
  };
}

/** What a preset summary leads with: its service brand, or the primary model's channel mark. */
export type PresetChannelMark =
  | { kind: "deepl" }
  | { kind: "deeplx" }
  | { kind: "google-cloud" }
  | { kind: "google-web" }
  | { kind: "provider"; presentation: ProviderPresentation };

export function resolvePresetChannelMark(
  engineKind: PresetEngine["kind"],
  primaryModelId: string | null,
): PresetChannelMark | null {
  if (engineKind === "deepl") {
    return { kind: "deepl" };
  }
  if (engineKind === "deeplx") {
    return { kind: "deeplx" };
  }
  if (engineKind === "google-cloud") {
    return { kind: "google-cloud" };
  }
  if (engineKind === "google-web") {
    return { kind: "google-web" };
  }
  if (!primaryModelId) return null;
  const model = modelsStore.models().find((entry) => entry.id === primaryModelId);
  if (!model) return null;
  const channel = modelsStore.channels().find((entry) => entry.id === model.providerId);
  const presentation = channel ? providerSettingsRegistry.find(channel.presetId) : null;
  return presentation === null ? null : { kind: "provider", presentation };
}

export function presetChannelMark(
  preset: Pick<TranslationPreset, "engine">,
): PresetChannelMark | null {
  const engine = preset.engine;
  const primaryModelId = engine.kind === "ai" ? (engine.modelIds[0] ?? null) : null;
  return resolvePresetChannelMark(engine.kind, primaryModelId);
}

export function summarizePresetModels(modelIds: readonly string[]): string {
  if (modelIds.length === 0) {
    return t("presets.list.noModel");
  }
  const primary = resolveModelBindingInfo(modelIds[0]!).label;
  if (modelIds.length === 1) {
    return primary;
  }
  return t("presets.list.modelSummaryWithFallbacks", {
    primary,
    count: modelIds.length - 1,
  });
}

export function summarizePreset(preset: Pick<TranslationPreset, "engine">): string {
  if (preset.engine.kind === "deepl") {
    return t("presets.engine.deepl");
  }
  if (preset.engine.kind === "deeplx") {
    return t("presets.engine.deeplx");
  }
  if (preset.engine.kind === "google-cloud") {
    return t("presets.engine.googleCloud");
  }
  if (preset.engine.kind === "google-web") {
    return t("presets.engine.googleWeb");
  }
  return summarizePresetModels(preset.engine.modelIds);
}
