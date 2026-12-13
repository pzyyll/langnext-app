import type { Api } from "@earendil-works/pi-ai";
import { t, type TranslationKey } from "nsh/i18n";
import { GEMINI_INTERACTIONS_API } from "../apis/gemini-interactions/shared";
import type { ProviderTypeId } from "../contracts/channel";
import type { ProviderDefinition } from "../contracts/provider";
import { aiRegistry } from "../runtime/registry";

const API_LABEL_KEYS: Partial<Record<Api, TranslationKey>> = {
  "openai-completions": "ai.api.openaiCompletions",
  "openai-responses": "ai.api.openaiResponses",
  "anthropic-messages": "ai.api.anthropicMessages",
  [GEMINI_INTERACTIONS_API]: "ai.api.geminiInteractions",
  "google-generative-ai": "ai.api.googleGenerativeAi",
};

/** Resolves a translated wire API label, falling back to the raw API identifier. */
export function getApiLabel(api: Api): string {
  const key = API_LABEL_KEYS[api];
  return key ? t(key) : api;
}

export function getProviderLabel(provider: ProviderDefinition): string {
  return t(provider.labelKey);
}

/** Resolves a provider label for stored records, tolerating an unknown provider. */
export function getProviderTypeLabel(providerTypeId: ProviderTypeId): string | null {
  try {
    return getProviderLabel(aiRegistry.getProvider(providerTypeId));
  } catch {
    return null;
  }
}
