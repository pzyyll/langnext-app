import { deepseekProvider as createDeepSeekPiProvider } from "@earendil-works/pi-ai/providers/deepseek";
import type { ProviderDefinition } from "../../contracts/provider";
import { discoverOpenAIModels } from "../../discovery/openai";
import { normalizeDiscoveryRoot } from "../../discovery/shared";

/** Models whose Messages route documents `output_config.effort` (no token budget). */
const ADAPTIVE_EFFORT_MODELS = new Set(["deepseek-flash", "deepseek-v4-pro"]);

/**
 * DeepSeek provider policy. Its catalog stays fixed to OpenAI-style `GET /models`
 * even when Messages is selected, and Messages keeps its `/anthropic` path segment.
 */
export const deepseekProvider: ProviderDefinition = {
  id: "deepseek",
  labelKey: "models.preset.deepseek",
  supportedApis: ["openai-completions", "openai-responses", "anthropic-messages"],
  defaultApi: "openai-completions",
  defaultBaseUrl: "https://api.deepseek.com",
  discovery: { kind: "remote", discover: discoverOpenAIModels },
  createPiProvider: createDeepSeekPiProvider,
  catalogProviderId: "deepseek",
  resolveTargetApiCompat({ modelId, api }) {
    if (api !== "anthropic-messages" || !ADAPTIVE_EFFORT_MODELS.has(modelId.trim())) {
      return null;
    }
    return { forceAdaptiveThinking: true };
  },
  resolveBaseUrl({ baseUrl, api, operation }) {
    if (operation.kind !== "model" || api !== "anthropic-messages") {
      return baseUrl;
    }
    const base = normalizeDiscoveryRoot(baseUrl)
      .replace(/\/anthropic(?:\/v1)?$/, "")
      .replace(/\/v1$/, "");
    return `${base}/anthropic`;
  },
};
