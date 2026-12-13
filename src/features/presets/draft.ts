import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import { isModelThinkingLevel } from "../../modules/ai/runtime/thinking-levels";
import { formatTemperature } from "./temperature";
import type { PresetEngine, PromptTemplate, SavePresetInput, TranslationPreset } from "./types";

/** Editable form state for a new or existing translation preset. */
export interface PresetDraft {
  sourceId: string | null;
  name: string;
  enabled: boolean;
  engineKind: PresetEngine["kind"];
  primaryModelId: string | null;
  fallbackModelIds: string[];
  /** Sparse per-model thinking level selection; a missing key means Default. */
  thinkingLevelsByModelId: Record<string, ModelThinkingLevel>;
  temperatureText: string;
  maxOutputTokensText: string;
  templates: PromptTemplate[];
  defaultTemplateId: string;
  /** Replacement or new DeepL key typed in the editor; empty keeps a stored key. */
  deepLApiKey: string;
  /** True when the saved preset references a stored key; only a placeholder is shown. */
  deepLApiKeyStored: boolean;
  /** DeepL document translation opt-in. Off until the user turns it on. */
  documentTranslationEnabled: boolean;
  /** Replacement or new Google Cloud key typed in the editor; empty keeps a stored key. */
  googleCloudApiKey: string;
  /** True when the saved preset references a stored key; only a placeholder is shown. */
  googleCloudApiKeyStored: boolean;
  /** DeepLX endpoint typed in the editor; the store saves its normalized form. */
  deepLXEndpointUrl: string;
  /** Replacement or new DeepLX server token typed in the editor; empty keeps a stored token. */
  deepLXToken: string;
  /** True when the saved preset references a stored token; only a placeholder is shown. */
  deepLXTokenStored: boolean;
  /** True after the user asks to remove the stored token; Save commits it and Cancel discards it. */
  deepLXTokenRemoved: boolean;
  /** The saved endpoint the stored token belongs to; null for a preset without a token. */
  deepLXEndpointSaved: string | null;
}

/** Creates a blank new preset draft with one localized Default prompt template. */
export function createEmptyDraft(engineKind: PresetEngine["kind"] = "ai"): PresetDraft {
  const defaultTemplateId = crypto.randomUUID();
  return {
    sourceId: null,
    name: "",
    enabled: true,
    engineKind,
    primaryModelId: null,
    fallbackModelIds: [],
    thinkingLevelsByModelId: {},
    temperatureText: "",
    maxOutputTokensText: "",
    templates: [
      {
        id: defaultTemplateId,
        name: t("presets.prompt.defaultName"),
        systemTemplate: t("presets.prompt.defaultSystem"),
        userTemplate: t("presets.prompt.defaultUser"),
      },
    ],
    defaultTemplateId,
    deepLApiKey: "",
    deepLApiKeyStored: false,
    documentTranslationEnabled: false,
    googleCloudApiKey: "",
    googleCloudApiKeyStored: false,
    deepLXEndpointUrl: "",
    deepLXToken: "",
    deepLXTokenStored: false,
    deepLXTokenRemoved: false,
    deepLXEndpointSaved: null,
  };
}

/** Keeps only standard levels still bound to a model in the chain. */
function readBoundThinkingLevels(
  modelIds: readonly string[],
  raw: Readonly<Record<string, ModelThinkingLevel>> | undefined,
): Record<string, ModelThinkingLevel> {
  if (!raw) return {};
  const bound = new Set(modelIds);
  const selected: Record<string, ModelThinkingLevel> = {};
  for (const modelId of Object.keys(raw)) {
    const level = raw[modelId];
    if (!bound.has(modelId) || typeof level !== "string" || !isModelThinkingLevel(level)) {
      continue;
    }
    selected[modelId] = level;
  }
  return selected;
}

export function createDraftFromPreset(preset: TranslationPreset): PresetDraft {
  const ai = preset.engine.kind === "ai" ? preset.engine : null;
  return {
    sourceId: preset.id,
    name: preset.name,
    enabled: preset.enabled,
    engineKind: preset.engine.kind,
    primaryModelId: ai?.modelIds[0] ?? null,
    fallbackModelIds: ai ? ai.modelIds.slice(1) : [],
    thinkingLevelsByModelId: ai
      ? readBoundThinkingLevels(ai.modelIds, ai.thinkingLevelsByModelId)
      : {},
    temperatureText: ai ? formatTemperature(ai.temperature) : "",
    maxOutputTokensText: ai && ai.maxOutputTokens !== null ? String(ai.maxOutputTokens) : "",
    templates: ai ? ai.templates.map((tpl) => ({ ...tpl })) : [],
    defaultTemplateId: ai?.defaultTemplateId ?? "",
    deepLApiKey: "",
    deepLApiKeyStored: preset.engine.kind === "deepl",
    documentTranslationEnabled:
      preset.engine.kind === "deepl" && preset.engine.documentTranslationEnabled === true,
    googleCloudApiKey: "",
    googleCloudApiKeyStored: preset.engine.kind === "google-cloud",
    deepLXEndpointUrl: preset.engine.kind === "deeplx" ? preset.engine.endpointUrl : "",
    deepLXToken: "",
    deepLXTokenStored: preset.engine.kind === "deeplx" && preset.engine.credentialRef !== null,
    deepLXTokenRemoved: false,
    deepLXEndpointSaved: preset.engine.kind === "deeplx" ? preset.engine.endpointUrl : null,
  };
}

/** Deep-clones a draft so edits or baseline snapshots never alias mutable arrays. */
export function cloneDraft(draft: PresetDraft): PresetDraft {
  return {
    ...draft,
    fallbackModelIds: [...draft.fallbackModelIds],
    thinkingLevelsByModelId: { ...draft.thinkingLevelsByModelId },
    templates: draft.templates.map((tpl) => ({ ...tpl })),
  };
}

export function isDraftDirty(current: PresetDraft, baseline: PresetDraft): boolean {
  if (
    current.sourceId !== baseline.sourceId ||
    current.name !== baseline.name ||
    current.enabled !== baseline.enabled ||
    current.engineKind !== baseline.engineKind ||
    current.primaryModelId !== baseline.primaryModelId ||
    current.temperatureText !== baseline.temperatureText ||
    current.maxOutputTokensText !== baseline.maxOutputTokensText ||
    current.defaultTemplateId !== baseline.defaultTemplateId ||
    current.deepLApiKey !== baseline.deepLApiKey ||
    current.deepLApiKeyStored !== baseline.deepLApiKeyStored ||
    current.documentTranslationEnabled !== baseline.documentTranslationEnabled ||
    current.googleCloudApiKey !== baseline.googleCloudApiKey ||
    current.googleCloudApiKeyStored !== baseline.googleCloudApiKeyStored ||
    current.deepLXEndpointUrl !== baseline.deepLXEndpointUrl ||
    current.deepLXToken !== baseline.deepLXToken ||
    current.deepLXTokenStored !== baseline.deepLXTokenStored ||
    current.deepLXTokenRemoved !== baseline.deepLXTokenRemoved ||
    current.fallbackModelIds.length !== baseline.fallbackModelIds.length ||
    Object.keys(current.thinkingLevelsByModelId).length !==
      Object.keys(baseline.thinkingLevelsByModelId).length ||
    current.templates.length !== baseline.templates.length
  ) {
    return true;
  }

  for (let i = 0; i < current.fallbackModelIds.length; i += 1) {
    if (current.fallbackModelIds[i] !== baseline.fallbackModelIds[i]) {
      return true;
    }
  }

  for (const modelId of Object.keys(current.thinkingLevelsByModelId)) {
    if (current.thinkingLevelsByModelId[modelId] !== baseline.thinkingLevelsByModelId[modelId]) {
      return true;
    }
  }

  for (let i = 0; i < current.templates.length; i += 1) {
    const a = current.templates[i]!;
    const b = baseline.templates[i]!;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.systemTemplate !== b.systemTemplate ||
      a.userTemplate !== b.userTemplate
    ) {
      return true;
    }
  }

  return false;
}

export function draftToSaveInput(draft: PresetDraft): SavePresetInput {
  if (draft.engineKind === "deepl") {
    return {
      id: draft.sourceId,
      name: draft.name,
      enabled: draft.enabled,
      engine: {
        kind: "deepl",
        apiKey: draft.deepLApiKey,
        documentTranslationEnabled: draft.documentTranslationEnabled,
      },
    };
  }

  if (draft.engineKind === "deeplx") {
    const token = draft.deepLXTokenRemoved
      ? null
      : draft.deepLXToken.trim().length > 0
        ? draft.deepLXToken
        : undefined;
    return {
      id: draft.sourceId,
      name: draft.name,
      enabled: draft.enabled,
      engine: { kind: "deeplx", endpointUrl: draft.deepLXEndpointUrl, token },
    };
  }

  if (draft.engineKind === "google-cloud") {
    return {
      id: draft.sourceId,
      name: draft.name,
      enabled: draft.enabled,
      engine: { kind: "google-cloud", apiKey: draft.googleCloudApiKey },
    };
  }

  if (draft.engineKind === "google-web") {
    return {
      id: draft.sourceId,
      name: draft.name,
      enabled: draft.enabled,
      engine: { kind: "google-web" },
    };
  }

  // Keep the primary slot distinct even when the user has only chosen fallbacks.
  const modelIds = [draft.primaryModelId ?? "", ...draft.fallbackModelIds];
  const thinkingLevelsByModelId = readBoundThinkingLevels(modelIds, draft.thinkingLevelsByModelId);
  return {
    id: draft.sourceId,
    name: draft.name,
    enabled: draft.enabled,
    engine: {
      kind: "ai",
      modelIds,
      ...(Object.keys(thinkingLevelsByModelId).length > 0 ? { thinkingLevelsByModelId } : {}),
      temperature: draft.temperatureText,
      maxOutputTokens: draft.maxOutputTokensText,
      templates: draft.templates.map((tpl) => ({ ...tpl })),
      defaultTemplateId: draft.defaultTemplateId,
    },
  };
}
