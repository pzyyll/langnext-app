import { openaiProvider as createOpenAIPiProvider } from "@earendil-works/pi-ai/providers/openai";
import { THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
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
  resolveOfficialThinkingValues({ api }) {
    if (api !== "openai-completions") return null;
    // Official Chat encodes positive levels as reasoning_effort and closes with none.
    return { positiveValues: THINKING_LEVELS, off: "none" };
  },
  catalogProviderId: "openai",
};
