import type { ProviderDefinition } from "../../contracts/provider";

/**
 * Gemini provider policy: one fixed protocol and the `google` catalog mapping. The channel is
 * the official surface, so it always speaks the Interactions API; a relay must forward it, and
 * a relay that only speaks `generateContent` belongs to a custom channel with `gemini-v1beta`.
 */
export const geminiProvider: ProviderDefinition = {
  id: "gemini",
  labelKey: "models.preset.gemini",
  allowedProtocolIds: ["gemini"],
  defaultProtocolId: "gemini",
  defaultBaseUrl: "https://generativelanguage.googleapis.com",
  catalogProviderId: "google",
};
