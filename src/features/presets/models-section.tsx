import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Text, View, windowSize, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { ModelChainFields } from "../../modules/ai/ui/model-chain";
import { resolveModelBindingInfo, resolveModelThinkingLevelInfo } from "./model-choices";
import type { ModelChoice, PresetValidationField } from "./types";

interface ModelsSectionProps {
  primaryModelId: string | null;
  fallbackModelIds: readonly string[];
  thinkingLevelsByModelId: Readonly<Record<string, ModelThinkingLevel>>;
  saving: boolean;
  modelChoices: readonly ModelChoice[];
  modelsError: string | null;
  errorMessage: string | null;
  errorField: PresetValidationField | null;
  errorFallbackIndex: number | null;
  onChangeModelIds: (modelIds: string[]) => void;
  onChangeThinkingLevel: (modelId: string, level: ModelThinkingLevel | null) => void;
  onManageModels: () => void;
  onPrimaryModelRef: (node: ViewRef) => void;
  onFallbackRef: (index: number, node: ViewRef | null) => void;
}

export function ModelsSection(props: ModelsSectionProps) {
  const compact = () => windowSize().width < 860;
  const cardClass = () => (compact() ? "gap-4 p-4" : "gap-5 p-6");

  const fieldError = (field: PresetValidationField): string | null =>
    props.errorField === field ? props.errorMessage : null;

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
    </Card>
  );
}
