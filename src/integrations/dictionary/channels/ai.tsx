import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import cubeMark from "../../../../assets/icons/cube-outline.svg";
import { Button } from "../../../components/ui/button";
import { Icon } from "../../../components/ui/icon";
import { Select, type SelectItem } from "../../../components/ui/select";
import {
  modelMaxOutputTokensOption,
  runChain,
  type CapabilityChannelDefinition,
  type ChainStepOutcome,
  type ChannelSettingsProps,
  type ConfigSchema,
  type HostServices,
  type HostTextRequest,
  type ResolvedModelRoute,
} from "../../../framework/integrations";
import { ProviderProtocolError } from "../../../modules/ai/contracts/errors";
import { FormField } from "../../../modules/ai/ui/form-field";
import { describeDebugValue } from "../../../services/http-log";
import {
  buildDictionaryPrompt,
  DictionaryChannelError,
  dictionaryFailureKey,
  isDictionaryChannelFailure,
  parseDictionaryResponseDetailed,
  type DictionaryChannelFailure,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
} from "../types";

export interface AiDictionaryConfig {
  /** Ordered model chain: the first is the primary, the rest are fallbacks. */
  modelIds: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const aiDictionaryConfig: ConfigSchema<AiDictionaryConfig> = {
  parse: (raw) => {
    if (!isPlainObject(raw)) return null;
    if (!Array.isArray(raw.modelIds)) return null;
    if (!raw.modelIds.every((id): id is string => typeof id === "string")) return null;
    return { modelIds: raw.modelIds };
  },
  defaults: () => ({ modelIds: [] }),
};

type ValidatedModelRoute = Extract<ResolvedModelRoute, { ok: true }>;

/** Failures another model may not repeat; mirrors the translation preset's retry policy. */
const RETRYABLE_DICTIONARY_FAILURES = new Set<DictionaryChannelFailure>([
  "rate_limit",
  "timeout",
  "network",
]);

function logDictionaryRequestFailure(
  host: HostServices,
  resolved: ValidatedModelRoute,
  error: unknown,
): DictionaryChannelFailure {
  const failure = mapProtocolErrorToDictionaryFailure(error);
  const routeContext = {
    provider: resolved.connection.providerTypeId,
    protocol: resolved.connection.protocolId,
    model: resolved.modelKey,
    failure,
  };
  if (error instanceof ProviderProtocolError) {
    host.log.warn("Dictionary AI request failed", {
      ...routeContext,
      kind: error.kind,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.reason !== undefined ? { reason: error.reason } : {}),
      detail: error.message,
    });
  } else {
    host.log.warn("Dictionary AI request failed with unexpected error", routeContext, error);
  }
  return failure;
}

async function runDictionaryRequest(
  resolved: ValidatedModelRoute,
  request: HostTextRequest,
  input: DictionaryLookupInput,
  host: HostServices,
): Promise<DictionaryLookupResult> {
  const rawText = await host.models.generateText(resolved.connection, request, {
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  });
  if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");

  const parsed = parseDictionaryResponseDetailed(rawText, input.term);
  if (parsed.ok) return parsed.result;

  const routeMeta = {
    provider: resolved.connection.providerTypeId,
    protocol: resolved.connection.protocolId,
    model: resolved.modelKey,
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
  throw new DictionaryChannelError("invalid_response");
}

type DictionaryStepOutcome = ChainStepOutcome<DictionaryLookupResult, DictionaryChannelFailure>;

/** Runs one model route and reports its result as a chain step. */
async function runModelRoute(
  resolved: ValidatedModelRoute,
  request: HostTextRequest,
  input: DictionaryLookupInput,
  host: HostServices,
): Promise<DictionaryStepOutcome> {
  try {
    return { kind: "done", value: await runDictionaryRequest(resolved, request, input, host) };
  } catch (error) {
    if (input.signal?.aborted) return { kind: "cancelled" };
    if (error instanceof DictionaryChannelError) {
      return error.failure === "cancelled"
        ? { kind: "cancelled" }
        : { kind: "failed", failure: error.failure };
    }
    return { kind: "failed", failure: logDictionaryRequestFailure(host, resolved, error) };
  }
}

function mapProtocolErrorToDictionaryFailure(error: unknown): DictionaryChannelFailure {
  if (!(error instanceof ProviderProtocolError)) return "unknown";
  switch (error.kind) {
    case "auth":
      return "auth";
    case "rate_limited":
      return "rate_limit";
    case "timeout":
      return "timeout";
    case "cancelled":
      return "cancelled";
    case "invalid_response":
      return "invalid_response";
    case "network":
    case "server":
      return "network";
    case "invalid_request":
      return "unsupported";
    default:
      return "unknown";
  }
}

function AiDictionarySettings(props: ChannelSettingsProps<AiDictionaryConfig>) {
  const choices = () => props.host.modelChoices?.() ?? [];
  const modelIds = () => props.binding.config.modelIds;
  const primaryId = () => (modelIds()[0] ?? "").trim();
  const fallbackIds = () => modelIds().slice(1);
  const setModelIds = (ids: string[]) => props.onChange({ modelIds: ids });

  const bindingLabel = (modelId: string) =>
    props.host.resolveModelBinding?.(modelId, "text")?.label ?? t("presets.model.unavailableLabel");

  const unavailableReason = (modelId: string) => {
    const id = modelId.trim();
    if (id.length === 0) return null;
    const status = props.host.resolveModelBinding?.(id, "text");
    return status !== undefined && !status.ok ? status.reason : null;
  };

  // A saved model stays selectable when it is no longer in the current choices.
  const itemsFor = (excluded: ReadonlySet<string>, current: string): SelectItem[] => {
    const items: SelectItem[] = choices()
      .filter((choice) => !excluded.has(choice.id))
      .map((choice) => ({ value: choice.id, title: choice.label }));
    if (current.length > 0 && !choices().some((choice) => choice.id === current)) {
      items.unshift({ value: current, title: bindingLabel(current) });
    }
    return items;
  };

  const primaryItems = () =>
    itemsFor(new Set(fallbackIds().filter((id) => id.length > 0)), primaryId());

  const fallbackItems = (row: number) => {
    const excluded = new Set<string>();
    if (primaryId().length > 0) excluded.add(primaryId());
    fallbackIds().forEach((id, index) => {
      if (index !== row && id.length > 0) excluded.add(id);
    });
    return itemsFor(excluded, fallbackIds()[row] ?? "");
  };

  const canAddFallback = () => {
    const assigned = new Set<string>();
    if (primaryId().length > 0) assigned.add(primaryId());
    let emptySlots = 0;
    for (const id of fallbackIds()) {
      if (id.length > 0) assigned.add(id);
      else emptySlots += 1;
    }
    return choices().filter((choice) => !assigned.has(choice.id)).length > emptySlots;
  };

  const addFallback = () => setModelIds([primaryId(), ...fallbackIds(), ""]);

  const changeFallback = (row: number, modelId: string) => {
    const next = [...fallbackIds()];
    next[row] = modelId;
    setModelIds([primaryId(), ...next]);
  };

  const moveFallback = (row: number, direction: "up" | "down") => {
    const target = direction === "up" ? row - 1 : row + 1;
    const list = fallbackIds();
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    const moving = next[row]!;
    next[row] = next[target]!;
    next[target] = moving;
    setModelIds([primaryId(), ...next]);
  };

  const removeFallback = (row: number) => {
    setModelIds([primaryId(), ...fallbackIds().filter((_, index) => index !== row)]);
  };

  return (
    <View class="gap-4">
      <FormField label={t("settings.dictionary.model")}>
        <Select
          testID="settings-dictionary-model"
          items={primaryItems()}
          value={primaryId() || null}
          placeholder={t("presets.model.selectPlaceholder")}
          disabled={props.disabled || primaryItems().length === 0}
          accessibilityLabel={t("settings.dictionary.model")}
          onChange={(value) => {
            if (value !== null) setModelIds([value, ...fallbackIds()]);
          }}
        />
        <If when={unavailableReason(primaryId()) !== null}>
          <Text testID="settings-dictionary-model-unavailable" class="text-xs text-warning">
            {unavailableReason(primaryId())}
          </Text>
        </If>
      </FormField>

      <FormField
        label={t("presets.model.fallbacks")}
        labelAction={
          <Button
            testID="settings-dictionary-add-fallback"
            variant="outline"
            size="xs"
            label={t("presets.model.addFallback")}
            disabled={props.disabled || !canAddFallback()}
            onPress={addFallback}
          />
        }
      >
        <View class="gap-2">
          <Each of={fallbackIds()} key="index">
            {(modelId, index) => {
              const id = () => modelId();
              const row = () => index();
              const items = () => fallbackItems(row());
              return (
                <View testID={`settings-dictionary-fallback-row-${row()}`} class="gap-1">
                  <View class="flex-row items-center gap-2">
                    <View class="min-w-0 flex-1">
                      <Select
                        testID={`settings-dictionary-fallback-${row()}`}
                        items={items()}
                        value={id() || null}
                        placeholder={t("presets.model.selectPlaceholder")}
                        disabled={props.disabled || items().length === 0}
                        accessibilityLabel={t("presets.model.fallbackItemLabel", {
                          index: row() + 1,
                        })}
                        onChange={(value) => {
                          if (value !== null) changeFallback(row(), value);
                        }}
                      />
                    </View>
                    <Button
                      testID={`settings-dictionary-fallback-up-${row()}`}
                      variant="ghost"
                      size="icon-sm"
                      tooltip={t("presets.model.moveUp", { index: row() + 1 })}
                      accessibilityLabel={t("presets.model.moveUp", { index: row() + 1 })}
                      disabled={props.disabled || row() === 0}
                      onPress={() => moveFallback(row(), "up")}
                    >
                      <Icon name="arrow-up" tone="muted-foreground" class="size-3.5" />
                    </Button>
                    <Button
                      testID={`settings-dictionary-fallback-down-${row()}`}
                      variant="ghost"
                      size="icon-sm"
                      tooltip={t("presets.model.moveDown", { index: row() + 1 })}
                      accessibilityLabel={t("presets.model.moveDown", { index: row() + 1 })}
                      disabled={props.disabled || row() === fallbackIds().length - 1}
                      onPress={() => moveFallback(row(), "down")}
                    >
                      <Icon name="arrow-down" tone="muted-foreground" class="size-3.5" />
                    </Button>
                    <Button
                      testID={`settings-dictionary-fallback-remove-${row()}`}
                      variant="ghost"
                      size="icon-sm"
                      tooltip={t("presets.model.removeFallback", { index: row() + 1 })}
                      accessibilityLabel={t("presets.model.removeFallback", { index: row() + 1 })}
                      disabled={props.disabled}
                      onPress={() => removeFallback(row())}
                    >
                      <Icon name="close" tone="muted-foreground" class="size-3.5" />
                    </Button>
                  </View>
                  <If when={unavailableReason(id()) !== null}>
                    <Text
                      testID={`settings-dictionary-fallback-unavailable-${row()}`}
                      class="text-xs text-warning"
                    >
                      {unavailableReason(id())}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </FormField>

      <If when={props.host.onManageModels !== undefined}>
        <View
          class={
            choices().length === 0
              ? "gap-2 rounded-xl border border-border bg-surface-subtle p-3"
              : "flex-row"
          }
        >
          <If when={choices().length === 0}>
            <Text role="alert" class="text-xs text-muted-foreground">
              {t("presets.model.noEligible")}
            </Text>
          </If>
          <View class="flex-row">
            <Button
              testID="settings-dictionary-manage-models"
              variant="outline"
              size="sm"
              label={t("presets.action.manageModels")}
              disabled={props.disabled}
              onPress={() => props.host.onManageModels?.()}
            />
          </View>
        </View>
      </If>
    </View>
  );
}

export const aiDictionaryChannel: CapabilityChannelDefinition<
  AiDictionaryConfig,
  DictionaryLookupInput,
  DictionaryLookupResult
> = {
  id: "ai",
  capability: "dictionary",
  labelKey: "settings.dictionary.ai",
  icon: cubeMark,
  configurable: true,
  config: aiDictionaryConfig,
  credential: null,
  describe: (binding, host) => {
    const modelId = (binding.config.modelIds[0] ?? "").trim();
    if (modelId.length === 0) return t("settings.dictionary.notConfigured");
    const resolved = host?.resolveModelBinding?.(modelId, "text");
    if (resolved === undefined) return modelId;
    return resolved.ok ? resolved.label : (resolved.label ?? t("presets.model.unavailableLabel"));
  },
  validate: ({ config }) =>
    (config.modelIds[0] ?? "").trim().length > 0
      ? { ok: true }
      : { ok: false, key: "settings.dictionary.error.modelIdBlank", field: "modelIds" },
  saveAvailable: ({ config, resolveModelBinding }) => {
    const modelIds = config.modelIds.map((id) => id.trim());
    const primary = modelIds[0];
    if (primary === undefined || primary.length === 0) return false;
    return modelIds.every(
      (modelId) => modelId.length > 0 && resolveModelBinding?.(modelId, "text")?.ok === true,
    );
  },
  readiness: async (binding, host) => {
    const modelIds = binding.config.modelIds.map((id) => id.trim()).filter((id) => id.length > 0);
    if (modelIds.length === 0) return { ready: false, reason: "failed" };
    for (const modelId of modelIds) {
      const resolved = await host.models.resolveSaved(modelId, "text");
      if (resolved.ok) return { ready: true };
    }
    return { ready: false, reason: "no_eligible_model" };
  },
  execute: async (binding, input, host) => {
    if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");
    const prompt = buildDictionaryPrompt(input);
    const modelIds = binding.config.modelIds.map((id) => id.trim()).filter((id) => id.length > 0);

    const outcome = await runChain(
      modelIds,
      async (modelId): Promise<DictionaryStepOutcome> => {
        const resolved = await host.models.resolveSaved(modelId, "text");
        if (!resolved.ok) {
          host.log.warn("Dictionary AI model unavailable", {
            modelId,
            reason: resolved.reason,
          });
          return { kind: "unavailable", reason: "unconfigured" };
        }
        if (input.signal?.aborted) return { kind: "cancelled" };
        return runModelRoute(
          resolved,
          {
            modelId: resolved.modelKey,
            system: prompt.system,
            user: prompt.user,
            ...modelMaxOutputTokensOption(resolved.maxTokens),
            disableReasoning: true,
          },
          input,
          host,
        );
      },
      { continueOn: (failure) => RETRYABLE_DICTIONARY_FAILURES.has(failure) },
      input.signal,
    );

    if (outcome.kind === "done") return outcome.value;
    if (outcome.kind === "cancelled") throw new DictionaryChannelError("cancelled");
    if (outcome.kind === "unavailable") throw new DictionaryChannelError("unconfigured");
    throw new DictionaryChannelError(outcome.failure);
  },
  failureKey: (reason) =>
    isDictionaryChannelFailure(reason) ? dictionaryFailureKey(reason) : null,
  Settings: AiDictionarySettings,
};
