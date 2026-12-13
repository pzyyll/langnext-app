import type { ProviderDefinition } from "../../contracts/provider";
import { GEMINI_INTERACTIONS_API } from "../../protocols/gemini/shared";

/** Custom provider policy: no default root, no fixed protocol, model-ID-only catalog. */
export const customProvider: ProviderDefinition = {
  id: "custom",
  labelKey: "models.preset.custom",
  allowedProtocolIds: [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    GEMINI_INTERACTIONS_API,
    "google-generative-ai",
  ],
  defaultProtocolId: "openai-completions",
  defaultBaseUrl: null,
  catalogProviderId: null,
};
