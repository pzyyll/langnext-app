import type { ProviderDefinition } from "../../contracts/provider";
import { GEMINI_INTERACTIONS_API } from "../../apis/gemini-interactions/shared";

/** Custom provider policy: no default root, no fixed protocol, model-ID-only catalog. */
export const customProvider: ProviderDefinition = {
  id: "custom",
  labelKey: "models.preset.custom",
  supportedApis: [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    GEMINI_INTERACTIONS_API,
    "google-generative-ai",
  ],
  defaultApi: "openai-completions",
  defaultBaseUrl: null,
  discovery: { kind: "remote" },
  catalogProviderId: null,
};
