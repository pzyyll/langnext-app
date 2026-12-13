import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { signal, Text, View, windowSize, type InputRef, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { Icon } from "../../components/ui/icon";
import { Input } from "../../components/ui/input";
import { FormField } from "../../modules/ai/ui/form-field";
import { ModelChainFields } from "../../modules/ai/ui/model-chain";
import { resolveModelBindingInfo, resolveModelThinkingLevelInfo } from "./model-choices";
import {
  formatTemperature,
  isTemperatureText,
  MAX_TEMPERATURE,
  stepTemperature,
} from "./temperature";
import type { ModelChoice, PresetValidationField } from "./types";

interface ModelsSectionProps {
  primaryModelId: string | null;
  fallbackModelIds: readonly string[];
  thinkingLevelsByModelId: Readonly<Record<string, ModelThinkingLevel>>;
  temperatureText: string;
  maxOutputTokensText: string;
  saving: boolean;
  modelChoices: readonly ModelChoice[];
  modelsError: string | null;
  errorMessage: string | null;
  errorField: PresetValidationField | null;
  errorFallbackIndex: number | null;
  onChangeModelIds: (modelIds: string[]) => void;
  onChangeThinkingLevel: (modelId: string, level: ModelThinkingLevel | null) => void;
  onChangeTemperature: (value: string) => void;
  onChangeMaxOutputTokens: (value: string) => void;
  onManageModels: () => void;
  onPrimaryModelRef: (node: ViewRef) => void;
  onFallbackRef: (index: number, node: ViewRef | null) => void;
  onTemperatureRef: (node: InputRef) => void;
  onMaxTokensRef: (node: InputRef) => void;
  onFieldFocus: (field: "temperature" | "maxOutputTokens") => void;
}

export function ModelsSection(props: ModelsSectionProps) {
  const compact = () => windowSize().width < 860;
  const cardClass = () => (compact() ? "gap-4 p-4" : "gap-5 p-6");

  const fieldError = (field: PresetValidationField): string | null =>
    props.errorField === field ? props.errorMessage : null;

  const rejectedTemperatureEdit = signal<string | null>(null);
  const changeTemperature = (value: string) => {
    if (isTemperatureText(value)) {
      props.onChangeTemperature(value);
      return;
    }
    // Echo the rejected native edit once so the controlled binding can restore its value.
    rejectedTemperatureEdit.set(value);
    queueMicrotask(() => rejectedTemperatureEdit.set(null));
  };

  const atTemperatureMin = () =>
    props.temperatureText === "" || Number(props.temperatureText) === 0;
  const atTemperatureMax = () => Number(props.temperatureText) === MAX_TEMPERATURE;
  const step = (direction: -1 | 1) => {
    if (props.saving || (direction === 1 ? atTemperatureMax() : atTemperatureMin())) return;
    props.onChangeTemperature(stepTemperature(props.temperatureText, direction));
  };
  const normalizeTemperature = () => {
    if (props.temperatureText) {
      props.onChangeTemperature(formatTemperature(Number(props.temperatureText)));
    }
  };

  const modelIds = (): string[] => [props.primaryModelId ?? "", ...props.fallbackModelIds];

  const thinkingLevelValue = (modelId: string): ModelThinkingLevel | null =>
    props.thinkingLevelsByModelId[modelId] ?? null;

  const thinkingLevelsFor = (modelId: string) => resolveModelThinkingLevelInfo(modelId).levels;

  const staleThinkingLevel = (modelId: string): boolean => {
    const selected = props.thinkingLevelsByModelId[modelId];
    if (selected === undefined) return false;
    const info = resolveModelThinkingLevelInfo(modelId);
    return info.known && !info.levels.includes(selected);
  };

  const hasUnavailableBinding = () => {
    const primary = props.primaryModelId;
    if (primary !== null && !resolveModelBindingInfo(primary).available) return true;
    return props.fallbackModelIds.some(
      (id) => id.length > 0 && !resolveModelBindingInfo(id).available,
    );
  };

  const showCatalogBanner = () => props.modelsError !== null || props.modelChoices.length === 0;

  return (
    <Card class={cardClass()}>
      <View class="flex-row items-center justify-between gap-2">
        <SectionHeading title={t("presets.section.models")} />
        <If when={!showCatalogBanner() && hasUnavailableBinding()}>
          <Button
            testID="preset-manage-models"
            variant="outline"
            size="sm"
            label={t("presets.action.manageModels")}
            disabled={props.saving}
            onPress={() => props.onManageModels()}
          />
        </If>
      </View>

      <If when={showCatalogBanner()}>
        <View
          testID="preset-models-recovery"
          class="gap-2 rounded-xl border border-border bg-surface-subtle p-3"
        >
          <Text
            role="alert"
            class={
              props.modelsError !== null
                ? "text-xs text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            {props.modelsError !== null
              ? t("presets.model.catalogLoadError")
              : t("presets.model.noEligible")}
          </Text>
          <View class="flex-row">
            <Button
              testID="preset-manage-models"
              variant="outline"
              size="sm"
              label={t("presets.action.manageModels")}
              disabled={props.saving}
              onPress={() => props.onManageModels()}
            />
          </View>
        </View>
      </If>

      <ModelChainFields
        testID="preset"
        primaryTestID="preset-primary-model"
        primaryLabel={t("presets.model.primary")}
        modelIds={modelIds()}
        choices={props.modelChoices}
        disabled={props.saving}
        resolveBinding={(modelId) => {
          const info = resolveModelBindingInfo(modelId);
          return { label: info.label, reason: info.available ? null : info.reason };
        }}
        onChange={props.onChangeModelIds}
        thinkingLevels={{
          label: t("presets.model.thinkingLevel"),
          staleMessage: t("presets.model.thinkingLevelStale"),
          value: thinkingLevelValue,
          levels: thinkingLevelsFor,
          stale: staleThinkingLevel,
          onChange: props.onChangeThinkingLevel,
        }}
        primaryError={fieldError("primaryModel")}
        fallbackError={(index) =>
          props.errorField === "fallbackModel" && props.errorFallbackIndex === index
            ? props.errorMessage
            : null
        }
        onPrimaryRef={props.onPrimaryModelRef}
        onFallbackRef={props.onFallbackRef}
      />

      <View class={compact() ? "gap-4" : "flex-row gap-4"}>
        <FormField
          class={compact() ? "" : "min-w-0 flex-1"}
          label={t("presets.model.temperature")}
          error={fieldError("temperature")}
        >
          <Input
            testID="preset-temperature"
            ref={(node) => props.onTemperatureRef(node)}
            value={rejectedTemperatureEdit() ?? props.temperatureText}
            placeholder={t("presets.model.temperaturePlaceholder")}
            accessibilityLabel={t("presets.model.temperature")}
            keyboardType="decimal-pad"
            disabled={props.saving}
            onFocus={() => props.onFieldFocus("temperature")}
            onBlur={normalizeTemperature}
            onChange={changeTemperature}
            trailing={
              <View class="ml-1 shrink-0">
                <Button
                  testID="preset-temperature-up"
                  variant="ghost"
                  size="step"
                  accessibilityLabel={t("presets.model.increaseTemperature")}
                  disabled={props.saving || atTemperatureMax()}
                  onPress={() => step(1)}
                >
                  <Icon name="chevron-down" tone="foreground" class="size-3.5 rotate-180" />
                </Button>
                <Button
                  testID="preset-temperature-down"
                  variant="ghost"
                  size="step"
                  accessibilityLabel={t("presets.model.decreaseTemperature")}
                  disabled={props.saving || atTemperatureMin()}
                  onPress={() => step(-1)}
                >
                  <Icon name="chevron-down" tone="foreground" class="size-3.5" />
                </Button>
              </View>
            }
          />
        </FormField>

        <FormField
          class={compact() ? "" : "min-w-0 flex-1"}
          label={t("presets.model.maxOutputTokens")}
          error={fieldError("maxOutputTokens")}
        >
          <Input
            testID="preset-max-output-tokens"
            ref={(node) => props.onMaxTokensRef(node)}
            value={props.maxOutputTokensText}
            placeholder={t("presets.model.maxOutputTokensPlaceholder")}
            accessibilityLabel={t("presets.model.maxOutputTokens")}
            disabled={props.saving}
            onFocus={() => props.onFieldFocus("maxOutputTokens")}
            onChange={(value) => props.onChangeMaxOutputTokens(value)}
          />
        </FormField>
      </View>
    </Card>
  );
}
