import type { ProviderDefinition } from "../../contracts/provider";
import { normalizeRequestRoot } from "../../protocols/shared";

const DEEPSEEK_OFFICIAL_ORIGIN = "https://api.deepseek.com";
const DEEPSEEK_CHAT_PATHS = new Set(["/chat/completions", "/v1/chat/completions"]);
const DEEPSEEK_MESSAGES_PATH = "/anthropic/v1/messages";

/**
 * DeepSeek provider policy. Its catalog stays fixed to Chat Completions even
 * when Messages is selected, and Messages keeps its `/anthropic` path segment.
 */
export const deepseekProvider: ProviderDefinition = {
  id: "deepseek",
  labelKey: "models.preset.deepseek",
  allowedProtocolIds: ["openai-compatible", "openai-responses", "anthropic"],
  defaultProtocolId: "openai-compatible",
  defaultBaseUrl: "https://api.deepseek.com",
  catalogProtocolId: "openai-compatible",
  catalogProviderId: "deepseek",
  resolveBaseUrl({ baseUrl, protocolId, operation }) {
    if (operation.kind !== "model" || protocolId !== "anthropic") {
      return baseUrl;
    }
    const base = normalizeRequestRoot(baseUrl)
      .replace(/\/anthropic(?:\/v1)?$/, "")
      .replace(/\/v1$/, "");
    return `${base}/anthropic`;
  },
  supportsStructuredOutput({ protocolId, targetUrl }) {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return true;
    }
    if (parsed.origin !== DEEPSEEK_OFFICIAL_ORIGIN) {
      return true;
    }
    if (protocolId === "openai-compatible") {
      return !DEEPSEEK_CHAT_PATHS.has(parsed.pathname);
    }
    if (protocolId === "anthropic") {
      return parsed.pathname !== DEEPSEEK_MESSAGES_PATH;
    }
    return true;
  },
};
