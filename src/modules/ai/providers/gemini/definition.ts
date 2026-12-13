import type { ProviderDefinition } from "../../contracts/provider";
import { GEMINI_INTERACTIONS_API } from "../../protocols/gemini/shared";

/**
 * Gemini provider policy: the official root, two wire protocols, and the `google` catalog
 * mapping. Interactions stays the default; `google-generative-ai` lets a relay that only speaks
 * `generateContent` back the same channel.
 */
export const geminiProvider: ProviderDefinition = {
  id: "gemini",
  labelKey: "models.preset.gemini",
  allowedProtocolIds: [GEMINI_INTERACTIONS_API, "google-generative-ai"],
  defaultProtocolId: GEMINI_INTERACTIONS_API,
  defaultBaseUrl: "https://generativelanguage.googleapis.com",
  catalogProviderId: "google",
};
