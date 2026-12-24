import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  batch,
  cleanup,
  effect,
  setAccessibilityFocus,
  signal,
  Text,
  untracked,
  View,
  type JSX,
  type ViewRef,
} from "nsh";
import { t } from "nsh/i18n";
import { isCompactPageLayout } from "../../../components/layout/page-surface";
import { motion } from "../../../components/motion";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Collapsible } from "../../../components/ui/collapsible";
import { Icon } from "../../../components/ui/icon";
import { ReorderGrip } from "../../../components/ui/reorder-grip";
import { Select, type SelectItem } from "../../../components/ui/select";
import { createVerticalReorder } from "../../../components/vertical-reorder";
import type {
  AiModelChainConfig,
  ChannelSettingsHost,
  ModelPurpose,
} from "../../../framework/integrations";
import type { ProviderPresentation } from "./contracts";
import { FormField } from "./form-field";
import { ProviderMark } from "./provider-mark";
import { providerSettingsRegistry } from "./registry";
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
  provider?: ProviderPresentation | null;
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
  /** Prefix for the list controls: `<testID>-model-row-<i>`, `<testID>-add-model`, … */
  testID: string;
  /** The draft chain; index 0 is the primary and may be empty before the user picks one. */
  modelIds: readonly string[];
  choices: readonly ModelChainChoice[];
  disabled: boolean;
  resolveBinding(modelId: string): ModelChainBinding;
  onChange(modelIds: string[]): void;
  /** Per-row validation error shown inside the row's expanded model field. */
  rowError?(index: number): string | null;
  /** Row index to auto-expand and focus when save validation targets a model slot. */
  errorFocusIndex?: number | null;
  /** Optional secondary action rendered beside the Add model button. */
  footerAction?: JSX.Element;
  /** Omitted when the chain must not offer thinking levels. */
  thinkingLevels?: ModelChainThinkingLevelsProps;
  onPrimaryRef?(node: ViewRef): void;
  onFallbackRef?(index: number, node: ViewRef | null): void;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

/**
 * Vertically draggable, expandable model chain: index 0 is the primary model,
 * and subsequent rows are fallbacks in order.
 */
export function ModelChainFields(props: ModelChainFieldsProps) {
  const compact = isCompactPageLayout;
  const modelIds = (): string[] => (props.modelIds.length > 0 ? [...props.modelIds] : [""]);

  let keySeq = 0;
  const nextRowKey = () => `model-row-${keySeq++}`;

  const initialIds = modelIds();
  let lastCommittedIds = [...initialIds];
  const initialKeys: string[] = [];
  const initialExpanded = new Set<string>();
  for (const rawId of initialIds) {
    const key = nextRowKey();
    initialKeys.push(key);
    if (rawId.trim().length === 0) {
      initialExpanded.add(key);
    }
  }

  const rowKeys = signal<string[]>(initialKeys);
  const expandedKeys = signal<ReadonlySet<string>>(initialExpanded);
  const pendingFocusKey = signal<string | null>(null);
  const gripRefs = new Map<string, ViewRef>();

  // Reconcile external resets (Cancel, Save, or store reload) while preserving row state.
  effect(() => {
    const ids = modelIds();
    if (arraysEqual(ids, lastCommittedIds)) return;

    const currentKeys = untracked(rowKeys);
    const usedIndices = new Set<number>();
    const nextKeys: string[] = [];
    const autoExpand = new Set<string>();

    for (const rawId of ids) {
      const trimmed = rawId.trim();
      let matchedKey: string | null = null;
      if (trimmed.length > 0) {
        for (let i = 0; i < lastCommittedIds.length && i < currentKeys.length; i += 1) {
          if (usedIndices.has(i)) continue;
          if ((lastCommittedIds[i] ?? "").trim() === trimmed) {
            usedIndices.add(i);
            matchedKey = currentKeys[i]!;
            break;
          }
        }
      }
      if (matchedKey !== null) {
        nextKeys.push(matchedKey);
      } else {
        const fresh = nextRowKey();
        nextKeys.push(fresh);
        if (trimmed.length === 0) {
          autoExpand.add(fresh);
        }
      }
    }

    lastCommittedIds = [...ids];
    const validKeySet = new Set(nextKeys);
    untracked(() =>
      batch(() => {
        rowKeys.set(nextKeys);
        expandedKeys.update((prev) => {
          const next = new Set<string>();
          for (const key of prev) {
            if (validKeySet.has(key)) next.add(key);
          }
          for (const key of autoExpand) {
            next.add(key);
          }
          return next;
        });
      }),
    );
  });

  // Expand and focus the offending row when save validation targets a model slot.
  effect(() => {
    const targetIndex = props.errorFocusIndex ?? null;
    if (targetIndex === null) return;
    const keys = untracked(rowKeys);
    if (targetIndex < 0 || targetIndex >= keys.length) return;
    const targetKey = keys[targetIndex]!;
    if (!untracked(expandedKeys).has(targetKey)) {
      untracked(() => {
        pendingFocusKey.set(targetKey);
        expandedKeys.update((prev) => {
          const next = new Set(prev);
          next.add(targetKey);
          return next;
        });
      });
    }
  });

  const reorder = createVerticalReorder({
    order: rowKeys,
    disabled: () => props.disabled,
    commit: async (_key, _target, nextKeys) => {
      const keys = rowKeys();
      const ids = modelIds();
      const idByKey = new Map<string, string>();
      keys.forEach((k, index) => {
        idByKey.set(k, ids[index] ?? "");
      });
      const nextIds = nextKeys.map((k) => idByKey.get(k) ?? "");
      lastCommittedIds = nextIds;
      batch(() => {
        rowKeys.set(nextKeys);
        props.onChange(nextIds);
      });
      return true;
    },
  });

  const canReorder = () => rowKeys().length > 1;
  const isBusy = () => props.disabled || reorder.moving();

  const focusGrip = (key: string) => {
    const node = gripRefs.get(key);
    if (!node) return;
    node.focus();
    setAccessibilityFocus(node);
  };

  const moveBy = async (key: string, delta: number, refocus: boolean) => {
    if ((await reorder.moveBy(key, delta)) && refocus) {
      queueMicrotask(() => focusGrip(key));
    }
  };

  const toggleExpanded = (key: string) => {
    if (props.disabled || reorder.dragging() !== null || reorder.moving()) return;
    expandedKeys.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const canAddModel = () => {
    const assigned = new Set<string>();
    let emptySlots = 0;
    for (const rawId of modelIds()) {
      const trimmed = rawId.trim();
      if (trimmed.length > 0) assigned.add(trimmed);
      else emptySlots += 1;
    }
    return props.choices.filter((choice) => !assigned.has(choice.id)).length > emptySlots;
  };

  const addModel = () => {
    if (isBusy() || !canAddModel()) return;
    const key = nextRowKey();
    const nextIds = [...modelIds(), ""];
    lastCommittedIds = nextIds;
    batch(() => {
      rowKeys.set([...rowKeys(), key]);
      expandedKeys.update((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      props.onChange(nextIds);
    });
  };

  const removeModel = (key: string) => {
    const keys = rowKeys();
    if (isBusy() || keys.length <= 1) return;
    const index = keys.indexOf(key);
    if (index === -1) return;
    const nextKeys = keys.filter((item) => item !== key);
    const nextIds = modelIds().filter((_, idx) => idx !== index);
    lastCommittedIds = nextIds;
    batch(() => {
      rowKeys.set(nextKeys);
      expandedKeys.update((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      props.onChange(nextIds);
    });
  };

  const changeRowModel = (key: string, value: string) => {
    const index = rowKeys().indexOf(key);
    if (index === -1) return;
    const nextIds = [...modelIds()];
    nextIds[index] = value;
    lastCommittedIds = nextIds;
    props.onChange(nextIds);
  };

  // Keep a saved unavailable model selectable on its own row while excluding duplicates across rows.
  const itemsForRow = (rowIndex: number, currentId: string): SelectItem[] => {
    const excluded = new Set<string>();
    modelIds().forEach((rawId, idx) => {
      const trimmed = rawId.trim();
      if (idx !== rowIndex && trimmed.length > 0) {
        excluded.add(trimmed);
      }
    });
    const items: SelectItem[] = props.choices
      .filter((choice) => !excluded.has(choice.id))
      .map((choice) => ({ value: choice.id, title: choice.label }));
    if (currentId.length > 0 && !props.choices.some((choice) => choice.id === currentId)) {
      items.unshift({ value: currentId, title: props.resolveBinding(currentId).label });
    }
    return items;
  };

  return (
    <View class="gap-4">
      <View class="gap-2">
        <Each of={rowKeys()} key={(k) => k}>
          {(rowKey, index) => {
            const key = rowKey();
            const row = () => index();
            const id = () => (row() >= 0 ? (modelIds()[row()] ?? "").trim() : "");
            const hasId = () => id().length > 0;
            const isExpanded = () => expandedKeys().has(key);
            const isDragging = () => reorder.dragging() === key;
            const binding = () => (hasId() ? props.resolveBinding(id()) : null);
            const provider = () => binding()?.provider ?? null;
            const unavailableReason = () => binding()?.reason ?? null;
            const thinkingLevel = () =>
              hasId() && props.thinkingLevels !== undefined
                ? props.thinkingLevels.value(id())
                : null;
            const staleThinking = () =>
              hasId() && props.thinkingLevels !== undefined && props.thinkingLevels.stale(id());
            const thinkingBadge = () => {
              const level = thinkingLevel();
              if (level === null || staleThinking()) return null;
              return thinkingLevelLabel(level);
            };
            const rowName = () => {
              const info = binding();
              if (info !== null) return info.label;
              return t("presets.model.itemLabel", { index: row() + 1 });
            };
            const toggleLabel = () => {
              const base = rowName();
              return row() === 0 ? `${base} (${t("presets.model.primaryBadge")})` : base;
            };
            const items = () => itemsForRow(row(), id());
            const error = () => props.rowError?.(row()) ?? null;
            const hasNotice = () => unavailableReason() !== null || staleThinking();
            const selectNode = signal<ViewRef | null>(null);

            cleanup(() => {
              reorder.forget(key);
              gripRefs.delete(key);
            });

            effect(() => {
              const node = selectNode();
              const pos = row();
              const open = isExpanded();
              if (!node || !open || pos < 0) return;
              if (pendingFocusKey() === key) {
                untracked(() => pendingFocusKey.set(null));
                queueMicrotask(() => node.focus());
              }
              if (pos === 0) {
                untracked(() => props.onPrimaryRef?.(node));
              } else {
                const fallbackIndex = pos - 1;
                untracked(() => props.onFallbackRef?.(fallbackIndex, node));
                cleanup(() => props.onFallbackRef?.(fallbackIndex, null));
              }
            });

            const modelSelectField = (fieldClass?: string) => (
              <FormField label={t("presets.model.modelLabel")} error={error()} class={fieldClass}>
                <Select
                  testID={`${props.testID}-model-select-${row()}`}
                  ref={(node) => {
                    selectNode.set(node);
                  }}
                  items={items()}
                  value={id() || null}
                  placeholder={t("presets.model.selectPlaceholder")}
                  disabled={props.disabled || items().length === 0}
                  accessibilityLabel={rowName()}
                  onChange={(value) => {
                    if (value !== null) changeRowModel(key, value);
                  }}
                />
              </FormField>
            );

            return (
              <View
                testID={`${props.testID}-model-row-${row()}`}
                onLayout={({ bounds }) => reorder.setSlot(key, bounds.origin.y, bounds.size.height)}
                // Native pan and settle translate the row without JS frames.
                style={{ translate: [0, reorder.offset(key)] }}
                class={`rounded-lg border bg-card ${motion.navigationFeedback} ${
                  isDragging() ? "z-10 border-primary" : "border-border"
                }`}
              >
                <Collapsible
                  open={isExpanded()}
                  reveal
                  content={
                    <View class="border-t border-border">
                      <View class={compact() ? "p-3" : "p-4"}>
                        <If
                          when={props.thinkingLevels !== undefined}
                          else={modelSelectField(undefined)}
                        >
                          <View class={`flex-row items-start ${compact() ? "gap-3" : "gap-4"}`}>
                            {modelSelectField("min-w-0 flex-1")}
                            <FormField label={props.thinkingLevels!.label} class="w-2/5 min-w-0">
                              <ThinkingLevelSelect
                                config={props.thinkingLevels!}
                                modelId={id}
                                testID={`${props.testID}-model-thinking-level-${row()}`}
                                accessibilityLabel={t("presets.model.thinkingLevelFor", {
                                  name: rowName(),
                                })}
                                disabled={props.disabled}
                              />
                            </FormField>
                          </View>
                        </If>
                      </View>
                    </View>
                  }
                >
                  <View
                    testID={`${props.testID}-model-header-${row()}`}
                    pan={reorder.canDrag() ? { y: reorder.offset(key) } : undefined}
                    onPanStart={(event) => reorder.start(key, event.origin.y)}
                    onTouchMove={(event) => reorder.track(key, event.pageY)}
                    onMouseMove={(event) => {
                      if (event.pressedButton !== null) reorder.track(key, event.pagePosition.y);
                    }}
                    onPanEnd={(event) => void reorder.end(key, event)}
                    class={`group flex-row items-center gap-1 pl-1.5 pr-2 ${
                      isExpanded() || hasNotice() ? "rounded-t-xl" : "rounded-xl"
                    } ${motion.navigationFeedback} ${
                      isDragging()
                        ? "cursor-grabbing bg-accent/50"
                        : "hover:bg-accent/50 active:bg-accent"
                    }`}
                  >
                    <If when={canReorder()}>
                      <ReorderGrip
                        testID={`${props.testID}-model-grip-${row()}`}
                        name={rowName()}
                        disabled={isBusy()}
                        ref={(node) => gripRefs.set(key, node)}
                        onFocus={() => focusGrip(key)}
                        onMove={(delta, refocus) => void moveBy(key, delta, refocus)}
                        class={`${motion.tooltip} ${
                          isDragging()
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        }`}
                      />
                    </If>

                    <Button
                      testID={`${props.testID}-model-toggle-${row()}`}
                      variant="ghost"
                      size="row"
                      expanded={isExpanded()}
                      accessibilityLabel={toggleLabel()}
                      disabled={props.disabled}
                      onPress={() => toggleExpanded(key)}
                      class={`min-w-0 flex-1 pr-1.5 hover:bg-transparent active:bg-transparent ${
                        canReorder() ? "pl-1" : "pl-2.5"
                      }`}
                    >
                      <View class="min-w-0 flex-1 flex-row items-center gap-2">
                        <View class="w-4 shrink-0 items-center justify-center">
                          <If
                            when={hasId() && unavailableReason() !== null}
                            else={
                              <If
                                when={hasId() && provider() !== null}
                                else={
                                  <Icon
                                    name="cube-outline"
                                    tone="muted-foreground"
                                    class="size-4 shrink-0"
                                  />
                                }
                              >
                                <ProviderMark presentation={provider()!} class="size-4 shrink-0" />
                              </If>
                            }
                          >
                            <Icon name="alert-circle" tone="warning" class="size-4 shrink-0" />
                          </If>
                        </View>
                        <Text
                          class={`min-w-0 shrink truncate text-sm ${
                            hasId() ? "font-medium text-foreground" : "text-muted-foreground"
                          }`}
                        >
                          {hasId() ? binding()!.label : t("presets.model.selectPlaceholder")}
                        </Text>
                        <If when={row() === 0}>
                          <Badge
                            testID={`${props.testID}-model-primary-badge`}
                            tone="brand"
                            label={t("presets.model.primaryBadge")}
                          />
                        </If>
                        <If when={thinkingBadge() !== null}>
                          <Badge
                            testID={`${props.testID}-model-thinking-badge-${row()}`}
                            tone="neutral"
                            label={thinkingBadge()!}
                          />
                        </If>
                      </View>
                      <Icon
                        name="mdi:chevron-right"
                        tone="muted-foreground"
                        class={`size-4 shrink-0 ${motion.disclosureIcon} ${
                          isExpanded() ? "rotate-90" : ""
                        }`}
                      />
                    </Button>

                    <Button
                      testID={`${props.testID}-model-remove-${row()}`}
                      variant="destructive-ghost"
                      size="icon-sm"
                      tooltip={t("presets.model.removeModel", { name: rowName() })}
                      accessibilityLabel={t("presets.model.removeModel", { name: rowName() })}
                      disabled={isBusy() || rowKeys().length <= 1}
                      onPress={() => removeModel(key)}
                    >
                      <Icon name="mdi:delete-outline" tone="muted-foreground" class="size-3.5" />
                    </Button>
                  </View>
                </Collapsible>

                <If when={hasNotice()}>
                  <View class="gap-1 border-t border-border px-3 py-2">
                    <If when={unavailableReason() !== null}>
                      <Text
                        testID={`${props.testID}-model-unavailable-${row()}`}
                        class="text-xs text-warning-ink"
                      >
                        {unavailableReason()}
                      </Text>
                    </If>
                    <If when={staleThinking()}>
                      <Text
                        testID={`${props.testID}-model-thinking-stale-${row()}`}
                        class="text-xs text-muted-foreground"
                      >
                        {props.thinkingLevels!.staleMessage}
                      </Text>
                    </If>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </View>

      <View class="flex-row flex-wrap items-center gap-2">
        <Button
          testID={`${props.testID}-add-model`}
          variant="outline"
          size="sm"
          accessibilityLabel={t("presets.model.addModel")}
          disabled={isBusy() || !canAddModel()}
          onPress={addModel}
        >
          <Icon name="mdi:plus" tone="foreground" class="size-3.5" />
          <Text class="text-sm font-medium text-foreground">{t("presets.model.addModel")}</Text>
        </Button>
        <If when={props.footerAction !== undefined}>{props.footerAction}</If>
      </View>
    </View>
  );
}

export interface AiModelChannelSettingsProps {
  /** Prefix for every control id: `<prefix>-model-row-<i>`, `<prefix>-add-model`, … */
  testIDPrefix: string;
  purpose: ModelPurpose;
  emptyCatalogLabel: string;
  modelIds: readonly string[];
  thinkingLevelsByModelId?: Readonly<Record<string, ModelThinkingLevel>>;
  host: ChannelSettingsHost;
  disabled: boolean;
  onChange(patch: Partial<AiModelChainConfig>): void;
}

/** One AI capability channel's model chain plus the model-catalog recovery controls. */
export function AiModelChannelSettings(props: AiModelChannelSettingsProps) {
  const choices = () => props.host.modelChoices?.() ?? [];
  const manageModels = () => props.host.onManageModels?.();

  // Reordering keeps a model's level; removing or newly picking a model starts it from Default.
  const applyModelIds = (modelIds: string[]) => {
    const previous = new Set(props.modelIds.map((id) => id.trim()).filter((id) => id.length > 0));
    const nextIds = modelIds.map((id) => id.trim()).filter((id) => id.length > 0);
    const next = new Set(nextIds);
    const thinkingLevelsByModelId = { ...props.thinkingLevelsByModelId };
    for (const modelId of Object.keys(thinkingLevelsByModelId)) {
      if (!next.has(modelId)) delete thinkingLevelsByModelId[modelId];
    }
    for (const modelId of nextIds) {
      if (!previous.has(modelId)) delete thinkingLevelsByModelId[modelId];
    }
    // Collapse a single unpicked slot back to [] so cancelling a newly added row leaves no dirty diff.
    const normalized = modelIds.length === 1 && modelIds[0]!.trim().length === 0 ? [] : modelIds;
    props.onChange({
      modelIds: normalized,
      thinkingLevelsByModelId:
        Object.keys(thinkingLevelsByModelId).length > 0 ? thinkingLevelsByModelId : undefined,
    });
  };

  const changeThinkingLevel = (modelId: string, level: ModelThinkingLevel | null) => {
    const thinkingLevelsByModelId = { ...props.thinkingLevelsByModelId };
    if (level === null) {
      delete thinkingLevelsByModelId[modelId];
    } else {
      thinkingLevelsByModelId[modelId] = level;
    }
    props.onChange({
      thinkingLevelsByModelId:
        Object.keys(thinkingLevelsByModelId).length > 0 ? thinkingLevelsByModelId : undefined,
    });
  };

  const thinkingLevelInfo = (modelId: string) =>
    props.host.resolveModelThinkingLevels?.(modelId) ?? { known: false, levels: [] };

  const thinkingLevelValue = (modelId: string): ModelThinkingLevel | null =>
    props.thinkingLevelsByModelId?.[modelId] ?? null;

  const staleThinkingLevel = (modelId: string): boolean => {
    const selected = props.thinkingLevelsByModelId?.[modelId];
    if (selected === undefined) return false;
    const info = thinkingLevelInfo(modelId);
    return info.known && !info.levels.includes(selected);
  };

  return (
    <View class="gap-4">
      <If when={props.host.onManageModels !== undefined && choices().length === 0}>
        <View
          testID={`${props.testIDPrefix}-models-recovery`}
          class="gap-2 rounded-xl border border-border bg-surface-subtle p-3"
        >
          <Text role="alert" class="text-xs text-muted-foreground">
            {props.emptyCatalogLabel}
          </Text>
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

      <ModelChainFields
        testID={props.testIDPrefix}
        modelIds={props.modelIds}
        choices={choices()}
        disabled={props.disabled}
        resolveBinding={(modelId) => {
          const status = props.host.resolveModelBinding?.(modelId, props.purpose);
          const provider = status?.providerTypeId
            ? providerSettingsRegistry.find(status.providerTypeId)
            : null;
          return {
            label: status?.label ?? t("presets.model.unavailableLabel"),
            reason: status !== undefined && !status.ok ? status.reason : null,
            provider,
          };
        }}
        onChange={applyModelIds}
        thinkingLevels={{
          label: t("presets.model.thinkingLevel"),
          staleMessage: t("presets.model.thinkingLevelStale"),
          value: thinkingLevelValue,
          levels: (modelId) => thinkingLevelInfo(modelId).levels,
          stale: staleThinkingLevel,
          onChange: changeThinkingLevel,
        }}
        footerAction={
          <If when={props.host.onManageModels !== undefined && choices().length > 0}>
            <Button
              testID={`${props.testIDPrefix}-manage-models`}
              variant="outline"
              size="sm"
              label={t("presets.action.manageModels")}
              disabled={props.disabled}
              onPress={manageModels}
            />
          </If>
        }
      />
    </View>
  );
}
