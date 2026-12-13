import { openaiProvider as createOpenAIPiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { ProviderDefinition } from "../../contracts/provider";
import { discoverOpenAIModels } from "../../discovery/openai";

/** OpenAI provider policy: Chat Completions and Responses over the official root. */
export const openaiProvider: ProviderDefinition = {
  id: "openai",
  labelKey: "models.preset.openai",
  supportedApis: ["openai-completions", "openai-responses"],
  defaultApi: "openai-responses",
  defaultBaseUrl: "https://api.openai.com/v1",
  discovery: { kind: "remote", discover: discoverOpenAIModels },
  createPiProvider: createOpenAIPiProvider,
  catalogProviderId: "openai",
};
