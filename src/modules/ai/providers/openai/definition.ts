import { openaiProvider as createOpenAIPiProvider } from "@earendil-works/pi-ai/providers/openai";
import { THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type {
  OfficialThinkingCatalogEntry,
  OfficialThinkingValues,
  ProviderDefinition,
} from "../../contracts/provider";
import { discoverOpenAIModels } from "../../discovery/openai";

function resolveChatThinkingValues(
  catalogModels: readonly OfficialThinkingCatalogEntry[],
): OfficialThinkingValues {
  // Prefer an exact Chat entry when one exists; otherwise borrow read-only constraints from Responses.
  const reference =
    catalogModels.find((entry) => entry.api === "openai-completions") ??
    catalogModels.find((entry) => entry.api === "openai-responses");
  if (!reference) {
    // Unlisted official models enforce the Chat effort enum and omit unconfirmed close support.
    return { positiveValues: THINKING_LEVELS };
  }
  if (!reference.reasoning) {
    return { positiveValues: [] };
  }
  const mappedTargets = new Set<string>();
  for (const level of reference.supportedLevels) {
    if (level === "off") continue;
    const mapped = reference.thinkingLevelMap?.[level];
    if (mapped === null) continue;
    const target = typeof mapped === "string" ? mapped.trim() || level : level;
    mappedTargets.add(target);
  }
  const positiveValues = THINKING_LEVELS.filter((value) => mappedTargets.has(value));
  const supportsOff =
    reference.supportedLevels.includes("off") && reference.thinkingLevelMap?.off === "none";
  return supportsOff ? { positiveValues, off: "none" } : { positiveValues };
}

/** OpenAI provider policy: Chat Completions and Responses over the official root. */
export const openaiProvider: ProviderDefinition = {
  id: "openai",
  labelKey: "models.preset.openai",
  supportedApis: ["openai-completions", "openai-responses"],
  defaultApi: "openai-responses",
  defaultBaseUrl: "https://api.openai.com/v1",
  discovery: { kind: "remote", discover: discoverOpenAIModels },
  createPiProvider: createOpenAIPiProvider,
  resolveOfficialThinkingValues({ api, catalogModels }) {
    if (api !== "openai-completions") return null;
    return resolveChatThinkingValues(catalogModels);
  },
  catalogProviderId: "openai",
};
