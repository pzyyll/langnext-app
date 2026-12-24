import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Text, View, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { isCompactPageLayout } from "../../components/layout/page-surface";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { ModelChainFields } from "../../modules/ai/ui/model-chain";
import { providerSettingsRegistry } from "../../modules/ai/ui/registry";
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
  const compact = isCompactPageLayout;
  const cardClass = () => (compact() ? "gap-4 p-4" : "gap-5 p-6");

  const modelIds = (): string[] => [props.primaryModelId ?? "", ...props.fallbackModelIds];

  const rowError = (rowIndex: number): string | null => {
    if (rowIndex === 0 && props.errorField === "primaryModel") {
      return props.errorMessage;
    }
    if (
      rowIndex > 0 &&
      props.errorField === "fallbackModel" &&
      props.errorFallbackIndex === rowIndex - 1
    ) {
      return props.errorMessage;
    }
    return null;
  };

  const errorFocusIndex = (): number | null => {
    if (props.errorField === "primaryModel") return 0;
    if (props.errorField === "fallbackModel" && props.errorFallbackIndex !== null) {
      return props.errorFallbackIndex + 1;
    }
    return null;
  };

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
    if (
      primary !== null &&
      primary.trim().length > 0 &&
      !resolveModelBindingInfo(primary).available
    ) {
      return true;
    }
    return props.fallbackModelIds.some(
      (id) => id.trim().length > 0 && !resolveModelBindingInfo(id).available,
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
                ? "text-xs text-destructive-ink"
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
        modelIds={modelIds()}
        choices={props.modelChoices}
        disabled={props.saving}
        resolveBinding={(modelId) => {
          const info = resolveModelBindingInfo(modelId);
          const provider = info.providerTypeId
            ? providerSettingsRegistry.find(info.providerTypeId)
            : null;
          return {
            label: info.label,
            reason: info.available ? null : info.reason,
            provider,
          };
        }}
        onChange={props.onChangeModelIds}
        rowError={rowError}
        errorFocusIndex={errorFocusIndex()}
        thinkingLevels={{
          label: t("presets.model.thinkingLevel"),
          staleMessage: t("presets.model.thinkingLevelStale"),
          value: thinkingLevelValue,
          levels: thinkingLevelsFor,
          stale: staleThinkingLevel,
          onChange: props.onChangeThinkingLevel,
        }}
        onPrimaryRef={props.onPrimaryModelRef}
        onFallbackRef={props.onFallbackRef}
      />
    </Card>
  );
}
