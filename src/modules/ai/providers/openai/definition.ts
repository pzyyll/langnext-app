import type { ProviderDefinition } from "../../contracts/provider";

/** OpenAI provider policy: Chat Completions and Responses over the official root. */
export const openaiProvider: ProviderDefinition = {
  id: "openai",
  labelKey: "models.preset.openai",
  supportedApis: ["openai-completions", "openai-responses"],
  defaultApi: "openai-responses",
  defaultBaseUrl: "https://api.openai.com/v1",
  catalogProviderId: "openai",
};
