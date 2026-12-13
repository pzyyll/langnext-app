import { googleProvider as createGooglePiProvider } from "@earendil-works/pi-ai/providers/google";
import type { ProviderDefinition } from "../../contracts/provider";
import { discoverGoogleModels } from "../../discovery/google";
import { normalizeDiscoveryRoot } from "../../discovery/shared";
import { GEMINI_INTERACTIONS_API } from "../../apis/gemini-interactions/shared";

const GEMINI_OFFICIAL_ROOT = "https://generativelanguage.googleapis.com";

/**
 * Gemini provider policy: the official root, two wire APIs sharing Google catalog
 * discovery, and the `google` models.dev mapping.
 */
export const geminiProvider: ProviderDefinition = {
  id: "gemini",
  labelKey: "models.preset.gemini",
  supportedApis: [GEMINI_INTERACTIONS_API, "google-generative-ai"],
  defaultApi: GEMINI_INTERACTIONS_API,
  defaultBaseUrl: GEMINI_OFFICIAL_ROOT,
  discovery: { kind: "remote", discover: discoverGoogleModels },
  createPiProvider: createGooglePiProvider,
  isOfficialBaseUrl(baseUrl) {
    const normalized = normalizeDiscoveryRoot(baseUrl).toLowerCase();
    return normalized === GEMINI_OFFICIAL_ROOT || normalized === `${GEMINI_OFFICIAL_ROOT}/v1beta`;
  },
  catalogProviderId: "google",
};
