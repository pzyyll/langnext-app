import type { ProviderDefinition } from "../../contracts/provider";

/**
 * Gemini provider policy: the official root, two wire protocols, and the `google` catalog
 * mapping. Interactions stays the default; `gemini-v1beta` lets a relay that only speaks
 * `generateContent` back the same channel.
 */
export const geminiProvider: ProviderDefinition = {
  id: "gemini",
  labelKey: "models.preset.gemini",
  allowedProtocolIds: ["gemini", "gemini-v1beta"],
  defaultProtocolId: "gemini",
  defaultBaseUrl: "https://generativelanguage.googleapis.com",
  catalogProviderId: "google",
};
