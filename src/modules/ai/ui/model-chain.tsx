import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { cleanup, effect, Text, View, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { isCompactPageLayout } from "../../../components/layout/page-surface";
import { Button } from "../../../components/ui/button";
import { Icon } from "../../../components/ui/icon";
import { Select, type SelectItem } from "../../../components/ui/select";
import type { ChannelSettingsHost, ModelPurpose } from "../../../framework/integrations";
import { FormField } from "./form-field";
import { thinkingLevelLabel } from "../runtime/thinking-levels";

/** One saved model a picker can offer. */
export interface ModelChainChoice {
  id: string;
  label: string;
}

/** A saved model's label plus why it cannot run, when it cannot. */
export interface ModelChainBinding {
  label: string;
  reason: string | null;
}

/** Optional per-model thinking level controls shown alongside each model row. */
export interface ModelChainThinkingLevelsProps {
  /** Localized visible field label. */
  label: string;
  /** Localized hint shown when a saved level is no longer offered by its model. */
  staleMessage: string;
  /** The draft selection for a bound model; null means Default. */
  value(modelId: string): ModelThinkingLevel | null;
  /** Effective Pi-ordered levels for a bound model. */
  levels(modelId: string): readonly ModelThinkingLevel[];
  /** True when the model resolved and the saved level is no longer offered. */
  stale(modelId: string): boolean;
  onChange(modelId: string, level: ModelThinkingLevel | null): void;
}

/** Select value standing for Default: no level stored and no reasoning control sent. */
const DEFAULT_THINKING_LEVEL_VALUE = "__default__";

export interface ModelChainFieldsProps {
  /** Prefix for the fallback controls: `<testID>-add-fallback`, `<testID>-fallback-<i>`, … */
  testID: string;
  primaryTestID: string;
  primaryLabel: string;
  /** The draft chain; index 0 is the primary and may be empty before the user picks one. */
  modelIds: readonly string[];
  choices: readonly ModelChainChoice[];
  disabled: boolean;
  resolveBinding(modelId: string): ModelChainBinding;
  onChange(modelIds: string[]): void;
  primaryError?: string | null;
  fallbackError?(index: number): string | null;
  /** Omitted when the chain must not offer thinking levels. */
  thinkingLevels?: ModelChainThinkingLevelsProps;
  onPrimaryRef?(node: ViewRef): void;
  onFallbackRef?(index: number, node: ViewRef | null): void;
}

export function ThinkingLevelSelect(props: {
  config: ModelChainThinkingLevelsProps;
  modelId: () => string;
  testID: string;
  accessibilityLabel: string;
  disabled: boolean;
}) {
  const id = () => props.modelId().trim();
  const levels = () => (id().length > 0 ? props.config.levels(id()) : []);
  const selected = () => (id().length > 0 ? props.config.value(id()) : null);
  const stale = () => id().length > 0 && props.config.stale(id());

  const items = (): SelectItem[] => {
    const currentLevels = levels();
    const currentSelected = selected();
    const list: SelectItem[] = [
      { value: DEFAULT_THINKING_LEVEL_VALUE, title: t("common.thinkingLevels.default") },
      ...currentLevels.map((level) => ({ value: level, title: thinkingLevelLabel(level) })),
    ];
    // An unresolved model keeps its saved level visible; a stale one falls back to Default.
    const keepSaved =
      currentSelected !== null && !currentLevels.includes(currentSelected) && !stale();
    if (keepSaved) {
      list.push({ value: currentSelected, title: thinkingLevelLabel(currentSelected) });
    }
    return list;
  };

  const selectValue = () => {
    const currentSelected = selected();
    if (stale() && currentSelected !== null) return currentSelected;
    const currentLevels = levels();
    const keepSaved =
      currentSelected !== null && !currentLevels.includes(currentSelected) && !stale();
    return currentSelected !== null && (keepSaved || currentLevels.includes(currentSelected))
      ? currentSelected
      : DEFAULT_THINKING_LEVEL_VALUE;
  };

  return (
    <Select
      testID={props.testID}
      items={items()}
      // A stale value stays the control's value so choosing Default is a real change.
      value={selectValue()}
      displayLabel={stale() ? t("common.thinkingLevels.default") : undefined}
      placeholder={t("common.thinkingLevels.default")}
      disabled={props.disabled || id().length === 0 || levels().length === 0}
      accessibilityLabel={props.accessibilityLabel}
      onChange={(value) => {
        const currentId = id();
        if (currentId.length === 0 || value === null) return;
        props.config.onChange(
          currentId,
          value === DEFAULT_THINKING_LEVEL_VALUE ? null : (value as ModelThinkingLevel),
        );
      }}
    />
  );
}

/** Primary model plus an ordered fallback list: add, pick, move, and remove rows. */
export function ModelChainFields(props: ModelChainFieldsProps) {
  const compact = isCompactPageLayout;
  const primaryId = () => (props.modelIds[0] ?? "").trim();
  const fallbackIds = () => props.modelIds.slice(1);
  const setModelIds = (modelIds: string[]) => props.onChange(modelIds);

  // A saved model stays selectable when it is no longer in the current choices.
  const itemsFor = (excluded: ReadonlySet<string>, current: string): SelectItem[] => {
    const items: SelectItem[] = props.choices
      .filter((choice) => !excluded.has(choice.id))
      .map((choice) => ({ value: choice.id, title: choice.label }));
    if (current.length > 0 && !props.choices.some((choice) => choice.id === current)) {
      items.unshift({ value: current, title: props.resolveBinding(current).label });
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
    return itemsFor(excluded, (fallbackIds()[row] ?? "").trim());
  };

  const canAddFallback = () => {
    const assigned = new Set<string>();
    if (primaryId().length > 0) assigned.add(primaryId());
    let emptySlots = 0;
    for (const id of fallbackIds()) {
      if (id.length > 0) assigned.add(id);
      else emptySlots += 1;
    }
    return props.choices.filter((choice) => !assigned.has(choice.id)).length > emptySlots;
  };

  const unavailableReason = (modelId: string) => {
    const id = modelId.trim();
    return id.length === 0 ? null : props.resolveBinding(id).reason;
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

  const primaryUnavailable = () => unavailableReason(primaryId());
  const primaryThinkingStale = () =>
    props.thinkingLevels !== undefined &&
    primaryId().length > 0 &&
    props.thinkingLevels.stale(primaryId());

  const primarySelectField = () => (
    <FormField
      label={props.primaryLabel}
      error={props.primaryError ?? null}
      class={props.thinkingLevels !== undefined ? "min-w-0 flex-1" : undefined}
    >
      <Select
        testID={props.primaryTestID}
        ref={(node) => props.onPrimaryRef?.(node)}
        items={primaryItems()}
        value={primaryId() || null}
        placeholder={t("presets.model.selectPlaceholder")}
        disabled={props.disabled || primaryItems().length === 0}
        accessibilityLabel={props.primaryLabel}
        onChange={(value) => {
          if (value !== null) setModelIds([value, ...fallbackIds()]);
        }}
      />
      <If when={primaryUnavailable() !== null}>
        <Text testID={`${props.primaryTestID}-unavailable`} class="text-xs text-warning">
          {primaryUnavailable()}
        </Text>
      </If>
    </FormField>
  );

  return (
    <View class="gap-4">
      <If when={props.thinkingLevels !== undefined} else={primarySelectField()}>
        <View class={`flex-row items-start ${compact() ? "gap-3" : "gap-4"}`}>
          {primarySelectField()}
          <FormField
            label={props.thinkingLevels!.label}
            hint={primaryThinkingStale() ? props.thinkingLevels!.staleMessage : null}
            class="w-2/5 min-w-0"
          >
            <ThinkingLevelSelect
              config={props.thinkingLevels!}
              modelId={primaryId}
              testID={`${props.testID}-primary-thinking-level`}
              accessibilityLabel={props.thinkingLevels!.label}
              disabled={props.disabled}
            />
          </FormField>
        </View>
      </If>

      <FormField
        label={t("presets.model.fallbacks")}
        labelAction={
          <Button
            testID={`${props.testID}-add-fallback`}
            variant="outline"
            size="sm"
            accessibilityLabel={t("presets.model.addFallback")}
            disabled={props.disabled || !canAddFallback()}
            onPress={addFallback}
          >
            <Icon name="plus" tone="foreground" class="size-3.5" />
            <Text class="text-sm font-medium text-foreground">
              {t("presets.model.addFallback")}
            </Text>
          </Button>
        }
      >
        <If when={fallbackIds().length > 0}>
          <View class="gap-2">
            <Each of={fallbackIds()} key="index">
              {(modelId, index) => {
                const id = () => modelId();
                const row = () => index();
                const items = () => fallbackItems(row());
                const reason = () => unavailableReason(id());
                const error = () => props.fallbackError?.(row()) ?? null;
                const staleThinking = () =>
                  props.thinkingLevels !== undefined &&
                  id().trim().length > 0 &&
                  props.thinkingLevels.stale(id().trim());
                let selectNode: ViewRef | null = null;

                // Refocus support follows the row when a move or removal shifts its index.
                effect(() => {
                  const position = row();
                  if (selectNode !== null) props.onFallbackRef?.(position, selectNode);
                  cleanup(() => {
                    if (selectNode !== null) props.onFallbackRef?.(position, null);
                  });
                });

                return (
                  <View testID={`${props.testID}-fallback-row-${row()}`} class="gap-1">
                    <View class={`flex-row items-center ${compact() ? "gap-2" : "gap-3"}`}>
                      <View
                        class={`min-w-0 flex-1 flex-row items-center ${compact() ? "gap-2" : "gap-3"}`}
                      >
                        <View class="min-w-0 flex-1">
                          <Select
                            testID={`${props.testID}-fallback-${row()}`}
                            ref={(node) => {
                              selectNode = node;
                            }}
                            items={items()}
                            value={id().trim() || null}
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
                        <If when={props.thinkingLevels !== undefined}>
                          <View class="w-2/5 min-w-0">
                            <ThinkingLevelSelect
                              config={props.thinkingLevels!}
                              modelId={id}
                              testID={`${props.testID}-fallback-thinking-level-${row()}`}
                              accessibilityLabel={t("presets.model.fallbackThinkingLevelLabel", {
                                index: row() + 1,
                              })}
                              disabled={props.disabled}
                            />
                          </View>
                        </If>
                      </View>
                      <View class="shrink-0 flex-row items-center gap-1">
                        <Button
                          testID={`${props.testID}-fallback-up-${row()}`}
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
                          testID={`${props.testID}-fallback-down-${row()}`}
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
                          testID={`${props.testID}-fallback-remove-${row()}`}
                          variant="ghost"
                          size="icon-sm"
                          tooltip={t("presets.model.removeFallback", { index: row() + 1 })}
                          accessibilityLabel={t("presets.model.removeFallback", {
                            index: row() + 1,
                          })}
                          disabled={props.disabled}
                          onPress={() => removeFallback(row())}
                        >
                          <Icon name="close" tone="muted-foreground" class="size-3.5" />
                        </Button>
                      </View>
                    </View>
                    <If when={error() !== null}>
                      <Text role="alert" class="text-xs text-destructive">
                        {error()}
                      </Text>
                    </If>
                    <If when={error() === null && reason() !== null}>
                      <Text
                        testID={`${props.testID}-fallback-unavailable-${row()}`}
                        class="text-xs text-warning"
                      >
                        {reason()}
                      </Text>
                    </If>
                    <If when={staleThinking()}>
                      <Text class="text-xs text-muted-foreground">
                        {props.thinkingLevels!.staleMessage}
                      </Text>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </FormField>
    </View>
  );
}

export interface AiModelChannelSettingsProps {
  /** Prefix for every control id: `<prefix>-model`, `<prefix>-add-fallback`, … */
  testIDPrefix: string;
  primaryLabel: string;
  purpose: ModelPurpose;
  emptyCatalogLabel: string;
  modelIds: readonly string[];
  host: ChannelSettingsHost;
  disabled: boolean;
  onChange(modelIds: string[]): void;
}

/** One AI capability channel's model chain plus the model-catalog recovery controls. */
export function AiModelChannelSettings(props: AiModelChannelSettingsProps) {
  const choices = () => props.host.modelChoices?.() ?? [];
  const manageModels = () => props.host.onManageModels?.();

  return (
    <View class="gap-4">
      <ModelChainFields
        testID={props.testIDPrefix}
        primaryTestID={`${props.testIDPrefix}-model`}
        primaryLabel={props.primaryLabel}
        modelIds={props.modelIds}
        choices={choices()}
        disabled={props.disabled}
        resolveBinding={(modelId) => {
          const status = props.host.resolveModelBinding?.(modelId, props.purpose);
          return {
            label: status?.label ?? t("presets.model.unavailableLabel"),
            reason: status !== undefined && !status.ok ? status.reason : null,
          };
        }}
        onChange={props.onChange}
      />

      <If when={props.host.onManageModels !== undefined}>
        <View
          testID={`${props.testIDPrefix}-models-recovery`}
          class={
            choices().length === 0
              ? "gap-2 rounded-xl border border-border bg-surface-subtle p-3"
              : "flex-row"
          }
        >
          <If when={choices().length === 0}>
            <Text role="alert" class="text-xs text-muted-foreground">
              {props.emptyCatalogLabel}
            </Text>
          </If>
          <View class="flex-row">
            <Button
              testID={`${props.testIDPrefix}-manage-models`}
              variant="outline"
              size="sm"
              label={t("presets.action.manageModels")}
              disabled={props.disabled}
              onPress={manageModels}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
