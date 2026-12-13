import type { ProviderDefinition } from "../../contracts/provider";
import { discoverGoogleModels } from "../../discovery/google";
import { GEMINI_INTERACTIONS_API } from "../../protocols/gemini/shared";

/**
 * Gemini provider policy: the official root, two wire APIs sharing Google catalog
 * discovery, and the `google` models.dev mapping.
 */
export const geminiProvider: ProviderDefinition = {
  id: "gemini",
  labelKey: "models.preset.gemini",
  supportedApis: [GEMINI_INTERACTIONS_API, "google-generative-ai"],
  defaultApi: GEMINI_INTERACTIONS_API,
  defaultBaseUrl: "https://generativelanguage.googleapis.com",
  discovery: { kind: "remote", discover: discoverGoogleModels },
  catalogProviderId: "google",
};
