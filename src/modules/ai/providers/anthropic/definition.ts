import { anthropicProvider as createAnthropicPiProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { ProviderDefinition } from "../../contracts/provider";
import { discoverAnthropicModels } from "../../discovery/anthropic";

/** Anthropic provider policy: one fixed Messages protocol. */
export const anthropicProvider: ProviderDefinition = {
  id: "anthropic",
  labelKey: "models.preset.anthropic",
  supportedApis: ["anthropic-messages"],
  defaultApi: "anthropic-messages",
  defaultBaseUrl: "https://api.anthropic.com",
  discovery: { kind: "remote", discover: discoverAnthropicModels },
  createPiProvider: createAnthropicPiProvider,
  catalogProviderId: "anthropic",
};
