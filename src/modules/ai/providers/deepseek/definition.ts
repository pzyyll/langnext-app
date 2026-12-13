import type { ProviderDefinition } from "../../contracts/provider";
import { normalizeRequestRoot } from "../../protocols/shared";

/**
 * DeepSeek provider policy. Its catalog stays fixed to Chat Completions even
 * when Messages is selected, and Messages keeps its `/anthropic` path segment.
 */
export const deepseekProvider: ProviderDefinition = {
  id: "deepseek",
  labelKey: "models.preset.deepseek",
  supportedApis: ["openai-completions", "openai-responses", "anthropic-messages"],
  defaultApi: "openai-completions",
  defaultBaseUrl: "https://api.deepseek.com",
  catalogProtocolId: "openai-completions",
  catalogProviderId: "deepseek",
  resolveBaseUrl({ baseUrl, api, operation }) {
    if (operation.kind !== "model" || api !== "anthropic-messages") {
      return baseUrl;
    }
    const base = normalizeRequestRoot(baseUrl)
      .replace(/\/anthropic(?:\/v1)?$/, "")
      .replace(/\/v1$/, "");
    return `${base}/anthropic`;
  },
};
