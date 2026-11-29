import type { ProviderDefinition } from "../../contracts/provider";

/** Custom provider policy: no default root, no fixed protocol, model-ID-only catalog. */
export const customProvider: ProviderDefinition = {
  id: "custom",
  labelKey: "models.preset.custom",
  allowedProtocolIds: [
    "openai-compatible",
    "openai-responses",
    "anthropic",
    "gemini",
    "gemini-v1beta",
  ],
  defaultProtocolId: "openai-compatible",
  defaultBaseUrl: null,
  catalogProviderId: null,
};
