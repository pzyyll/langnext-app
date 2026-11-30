// ABOUTME: LLM detection channel: one literal-ID answer across an ordered saved text-model chain.
// ABOUTME: The shared chain skips removed models and retries only transient request failures.
import { t } from "nsh/i18n";
import cubeMark from "../../../../assets/icons/cube-outline.svg";
import {
  aiModelChainConfig,
  aiModelChainIds,
  describeAiModelChain,
  isAiModelChainSavable,
  modelMaxOutputTokensOption,
  probeAiModelChain,
  runAiModelChain,
  validateAiModelChain,
  type AiModelChainConfig,
  type CapabilityChannelDefinition,
  type ChannelSettingsProps,
} from "../../../framework/integrations";
import type { LanguageId } from "../../../framework/languages";
import { AiModelChannelSettings } from "../../../modules/ai/ui/model-chain";
import {
  DETECTION_SYSTEM_MESSAGE,
  DetectionChannelError,
  detectionFailureKey,
  parseDetectionAnswer,
  type DetectionRequest,
} from "../types";

export type AiDetectionConfig = AiModelChainConfig;

export const aiDetectionDefinition: CapabilityChannelDefinition<
  AiDetectionConfig,
  DetectionRequest,
  LanguageId
> = {
  id: "ai",
  capability: "detect",
  labelKey: "settings.languageDetection.ai",
  icon: cubeMark,
  configurable: true,
  config: aiModelChainConfig,
  credential: null,
  describe: (binding, host) =>
    describeAiModelChain(
      binding.config,
      host?.resolveModelBinding,
      "text",
      "settings.languageDetection.notConfigured",
    ),
  validate: ({ config }) =>
    validateAiModelChain(config, "settings.languageDetection.error.modelIdBlank"),
  saveAvailable: ({ config, resolveModelBinding }) =>
    isAiModelChainSavable(config, resolveModelBinding, "text"),
  readiness: async (binding, host) => {
    const modelIds = aiModelChainIds(binding.config);
    if (modelIds.length === 0) return { ready: false, reason: "failed" };
    const probe = await probeAiModelChain(modelIds, host, "text");
    return probe.ready ? { ready: true } : { ready: false, reason: "no_eligible_model" };
  },
  execute: async (binding, input, host) => {
    if (input.signal?.aborted) throw new DetectionChannelError("cancelled");

    const outcome = await runAiModelChain({
      config: binding.config,
      host,
      purpose: "text",
      signal: input.signal,
      run: async (route) => {
        const raw = await host.models.generateText(
          route.connection,
          {
            modelId: route.modelKey,
            system: DETECTION_SYSTEM_MESSAGE,
            user: input.sample,
            ...modelMaxOutputTokensOption(route.maxTokens),
            // One literal ID needs no reasoning; providers that cannot turn it off ignore the hint.
            disableReasoning: true,
          },
          { signal: input.signal, timeoutMs: input.timeoutMs },
        );
        if (input.signal?.aborted) throw new DetectionChannelError("cancelled");
        return parseDetectionAnswer(raw);
      },
    });

    if (outcome.kind === "done") {
      const answer = outcome.value;
      if (answer.kind === "language") return answer.language;
      throw new DetectionChannelError(
        answer.kind === "undetermined" ? "unknown_language" : "failed",
      );
    }
    if (outcome.kind === "cancelled") throw new DetectionChannelError("cancelled");
    if (outcome.kind === "unavailable") throw new DetectionChannelError("no_eligible_model");
    throw new DetectionChannelError("failed");
  },
  failureKey: detectionFailureKey,
  Settings: AiDetectionSettings,
};

function AiDetectionSettings(props: ChannelSettingsProps<AiDetectionConfig>) {
  return (
    <AiModelChannelSettings
      testIDPrefix="settings-detection"
      primaryLabel={t("settings.languageDetection.model")}
      purpose="text"
      emptyCatalogLabel={t("presets.model.noEligible")}
      modelIds={props.binding.config.modelIds}
      host={props.host}
      disabled={props.disabled}
      onChange={(modelIds) => props.onChange({ modelIds })}
    />
  );
}
