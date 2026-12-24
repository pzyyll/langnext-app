import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import cubeMark from "../../../../assets/icons/cube-outline.svg";
import {
  aiModelChainConfig,
  aiModelChainIds,
  aiModelChainPortability,
  describeAiModelChain,
  isAiModelChainSavable,
  modelMaxOutputTokensOption,
  modelThinkingLevelOption,
  probeAiModelChain,
  runAiModelChain,
  sanitizeAiModelChainForSave,
  validateAiModelChain,
  type AiModelChainConfig,
  type AiModelRoute,
  type CapabilityChannelDefinition,
  type ChannelSettingsProps,
  type HostServices,
  type HostTextRequest,
} from "../../../framework/integrations";
import { AiModelChannelSettings } from "../../../modules/ai/ui/model-chain";
import { ProviderProtocolError } from "../../../modules/ai/contracts/errors";
import { describeDebugValue } from "../../../services/http-log";
import {
  buildDictionaryPrompt,
  DictionaryChannelError,
  dictionaryFailureKey,
  isDictionaryChannelFailure,
  parseDictionaryResponseDetailed,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
} from "../types";

export type AiDictionaryConfig = AiModelChainConfig;

export const aiDictionaryChannel: CapabilityChannelDefinition<
  AiDictionaryConfig,
  DictionaryLookupInput,
  DictionaryLookupResult
> & { dictionaryExecution: "on_demand" } = {
  id: "ai",
  capability: "dictionary",
  dictionaryExecution: "on_demand",
  labelKey: "settings.dictionary.ai",
  icon: cubeMark,
  configurable: true,
  portability: aiModelChainPortability,
  config: aiModelChainConfig,
  credential: null,
  describe: (binding, host) =>
    describeAiModelChain(
      binding.config,
      host?.resolveModelBinding,
      "text",
      "settings.dictionary.notConfigured",
    ),
  validate: ({ config }) => validateAiModelChain(config, "settings.dictionary.error.modelIdBlank"),
  saveAvailable: ({ config, resolveModelBinding }) =>
    isAiModelChainSavable(config, resolveModelBinding, "text"),
  sanitizeForSave: ({ config, resolveModelThinkingLevels }) =>
    sanitizeAiModelChainForSave(config, resolveModelThinkingLevels),
  readiness: async (binding, host) => {
    const modelIds = aiModelChainIds(binding.config);
    if (modelIds.length === 0) return { ready: false, reason: "failed" };
    const probe = await probeAiModelChain(modelIds, host, "text");
    return probe.ready ? { ready: true } : { ready: false, reason: "no_eligible_model" };
  },
  execute: async (binding, input, host) => {
    if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");
    const prompt = buildDictionaryPrompt(input);

    const outcome = await runAiModelChain({
      config: binding.config,
      host,
      purpose: "text",
      signal: input.signal,
      run: (route) =>
        runDictionaryRequest(
          route,
          {
            modelId: route.modelKey,
            system: prompt.system,
            user: prompt.user,
            ...modelMaxOutputTokensOption(route.maxTokens),
            ...modelThinkingLevelOption(route.thinkingLevel),
          },
          input,
          host,
        ),
    });

    if (outcome.kind === "done") return outcome.value;
    if (outcome.kind === "cancelled") throw new DictionaryChannelError("cancelled");
    if (outcome.kind === "unavailable") throw new DictionaryChannelError("unconfigured");
    throw new DictionaryChannelError(outcome.failure);
  },
  failureKey: (reason) =>
    isDictionaryChannelFailure(reason) ? dictionaryFailureKey(reason) : null,
  Settings: AiDictionarySettings,
};

async function runDictionaryRequest(
  route: AiModelRoute,
  request: HostTextRequest,
  input: DictionaryLookupInput,
  host: HostServices,
): Promise<DictionaryLookupResult> {
  const rawText = await host.models.generateText(route.connection, request, {
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  });
  if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");

  const parsed = parseDictionaryResponseDetailed(rawText, input.term);
  if (parsed.ok) return parsed.result;

  const routeMeta = {
    provider: route.connection.providerTypeId,
    protocol: route.connection.api,
    model: route.modelKey,
    reason: parsed.reason,
  };
  host.log.warn("Dictionary AI response rejected", {
    ...routeMeta,
    ...(parsed.detail ? { detail: parsed.detail } : {}),
    rawLength: rawText.length,
  });
  host.log.debug("Dictionary AI raw invalid response", {
    ...routeMeta,
    rawText: describeDebugValue(rawText),
  });
  throw new ProviderProtocolError("invalid_response", "Dictionary answer failed validation");
}

function AiDictionarySettings(props: ChannelSettingsProps<AiDictionaryConfig>) {
  return (
    <View class="gap-3">
      <Text testID="settings-dictionary-ai-disclosure" class="text-sm text-muted-foreground">
        {t("settings.dictionary.aiDisclosure")}
      </Text>
      <AiModelChannelSettings
        testIDPrefix="settings-dictionary"
        purpose="text"
        emptyCatalogLabel={t("presets.model.noEligible")}
        modelIds={props.binding.config.modelIds}
        thinkingLevelsByModelId={props.binding.config.thinkingLevelsByModelId}
        host={props.host}
        disabled={props.disabled}
        onChange={props.onChange}
      />
    </View>
  );
}
