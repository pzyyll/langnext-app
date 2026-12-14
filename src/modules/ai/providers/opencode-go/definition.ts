import { opencodeGoProvider as createOpenCodeGoPiProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import type { ProviderDefinition } from "../../contracts/provider";
import { normalizeDiscoveryRoot } from "../../discovery/shared";

const OPENCODE_GO_DEFAULT_ROOT = "https://opencode.ai/inference/go";

/** The verified Go catalog model whose Messages route converts effort levels. */
const ADAPTIVE_EFFORT_MODELS = new Set(["deepseek-v4.1-flash"]);

/**
 * OpenCode Go provider policy: multi-API gateway with bundled chat models, native
 * per-model API initialization, session header forwarding on official endpoints, and
 * path-preserving custom relay resolution.
 */
export const opencodeGoProvider: ProviderDefinition = {
  id: "opencode-go",
  labelKey: "models.preset.opencodeGo",
  supportedApis: [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "google-generative-ai",
  ],
  defaultApi: "openai-completions",
  defaultBaseUrl: OPENCODE_GO_DEFAULT_ROOT,
  discovery: { kind: "builtin" },
  createPiProvider: createOpenCodeGoPiProvider,
  modelApiInitialization: "native",
  usesProviderSession: true,
  managedSessionHeader: "x-opencode-session",
  catalogProviderId: null,
  resolveTargetApiCompat({ modelId, api }) {
    if (api !== "anthropic-messages" || !ADAPTIVE_EFFORT_MODELS.has(modelId.trim())) {
      return null;
    }
    return { forceAdaptiveThinking: true };
  },
  resolveBaseUrl({ baseUrl, api, operation }) {
    if (operation.kind !== "model") return baseUrl;
    const root = normalizeDiscoveryRoot(baseUrl).replace(
      /\/(?:openai(?:\/v1)?|anthropic(?:\/v1)?|google(?:\/v1beta)?)$/i,
      "",
    );
    if (api === "anthropic-messages") return `${root}/anthropic`;
    if (api === "google-generative-ai") return `${root}/google/v1beta`;
    return `${root}/openai/v1`;
  },
};
