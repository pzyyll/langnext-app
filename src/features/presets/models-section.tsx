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
  type ViewRef,
} from "nsh";
import { t } from "nsh/i18n";
import { isCompactPageLayout } from "../../components/layout/page-surface";
import { motion } from "../../components/motion";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { Collapsible } from "../../components/ui/collapsible";
import { Icon } from "../../components/ui/icon";
import { ReorderGrip } from "../../components/ui/reorder-grip";
import { Select, type SelectItem } from "../../components/ui/select";
import { createVerticalReorder } from "../../components/vertical-reorder";
import { thinkingLevelLabel } from "../../modules/ai/runtime/thinking-levels";
import { FormField } from "../../modules/ai/ui/form-field";
import {
  ThinkingLevelSelect,
  type ModelChainThinkingLevelsProps,
} from "../../modules/ai/ui/model-chain";
import {
  resolveModelBindingInfo,
  resolveModelThinkingLevelInfo,
  resolvePresetChannelMark,
} from "./model-choices";
import { PresetMark } from "./preset-mark";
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

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function ModelsSection(props: ModelsSectionProps) {
  const compact = isCompactPageLayout;
  const cardClass = () => (compact() ? "gap-4 p-4" : "gap-5 p-6");

  const modelIds = (): string[] => [props.primaryModelId ?? "", ...props.fallbackModelIds];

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
    });
  });

  // Expand and focus the offending row when save validation targets a model slot.
  effect(() => {
    const field = props.errorField;
    const fallbackIdx = props.errorFallbackIndex;
    const keys = untracked(rowKeys);
    let targetIndex = -1;
    if (field === "primaryModel") {
      targetIndex = 0;
    } else if (field === "fallbackModel" && fallbackIdx !== null) {
      targetIndex = fallbackIdx + 1;
    }
    if (targetIndex < 0 || targetIndex >= keys.length) return;
    const targetKey = keys[targetIndex]!;
    if (!untracked(expandedKeys).has(targetKey)) {
      pendingFocusKey.set(targetKey);
      expandedKeys.update((prev) => {
        const next = new Set(prev);
        next.add(targetKey);
        return next;
      });
    }
  });

  const reorder = createVerticalReorder({
    order: rowKeys,
    disabled: () => props.saving,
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
        props.onChangeModelIds(nextIds);
      });
      return true;
    },
  });

  const canReorder = () => rowKeys().length > 1;
  const isBusy = () => props.saving || reorder.moving();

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
    if (props.saving || reorder.dragging() !== null || reorder.moving()) return;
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
    return props.modelChoices.filter((choice) => !assigned.has(choice.id)).length > emptySlots;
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
      props.onChangeModelIds(nextIds);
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
      props.onChangeModelIds(nextIds);
    });
  };

  const changeRowModel = (key: string, value: string) => {
    const index = rowKeys().indexOf(key);
    if (index === -1) return;
    const nextIds = [...modelIds()];
    nextIds[index] = value;
    lastCommittedIds = nextIds;
    props.onChangeModelIds(nextIds);
  };

  const itemsForRow = (rowIndex: number, currentId: string): SelectItem[] => {
    const excluded = new Set<string>();
    modelIds().forEach((rawId, idx) => {
      const trimmed = rawId.trim();
      if (idx !== rowIndex && trimmed.length > 0) {
        excluded.add(trimmed);
      }
    });
    const items: SelectItem[] = props.modelChoices
      .filter((choice) => !excluded.has(choice.id))
      .map((choice) => ({ value: choice.id, title: choice.label }));
    if (currentId.length > 0 && !props.modelChoices.some((choice) => choice.id === currentId)) {
      items.unshift({ value: currentId, title: resolveModelBindingInfo(currentId).label });
    }
    return items;
  };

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

  const thinkingLevelValue = (modelId: string): ModelThinkingLevel | null =>
    props.thinkingLevelsByModelId[modelId] ?? null;

  const thinkingLevelsFor = (modelId: string) => resolveModelThinkingLevelInfo(modelId).levels;

  const staleThinkingLevel = (modelId: string): boolean => {
    const selected = props.thinkingLevelsByModelId[modelId];
    if (selected === undefined) return false;
    const info = resolveModelThinkingLevelInfo(modelId);
    return info.known && !info.levels.includes(selected);
  };

  const thinkingConfig: ModelChainThinkingLevelsProps = {
    label: t("presets.model.thinkingLevel"),
    staleMessage: t("presets.model.thinkingLevelStale"),
    value: thinkingLevelValue,
    levels: thinkingLevelsFor,
    stale: staleThinkingLevel,
    onChange: (modelId, level) => props.onChangeThinkingLevel(modelId, level),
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

      <View class="gap-2">
        <Each of={rowKeys()} key={(k) => k}>
          {(rowKey, index) => {
            const key = rowKey();
            const row = () => index();
            const id = () => (row() >= 0 ? (modelIds()[row()] ?? "").trim() : "");
            const hasId = () => id().length > 0;
            const isExpanded = () => expandedKeys().has(key);
            const isDragging = () => reorder.dragging() === key;
            const binding = () => (hasId() ? resolveModelBindingInfo(id()) : null);
            const mark = () => (hasId() ? resolvePresetChannelMark("ai", id()) : null);
            const unavailableReason = () => {
              const info = binding();
              return info !== null && !info.available ? info.reason : null;
            };
            const thinkingLevel = () => (hasId() ? thinkingLevelValue(id()) : null);
            const staleThinking = () => hasId() && staleThinkingLevel(id());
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
            const error = () => rowError(row());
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
                pendingFocusKey.set(null);
                queueMicrotask(() => node.focus());
              }
              if (pos === 0) {
                props.onPrimaryModelRef(node);
              } else {
                const fallbackIndex = pos - 1;
                props.onFallbackRef(fallbackIndex, node);
                cleanup(() => props.onFallbackRef(fallbackIndex, null));
              }
            });

            return (
              <View
                testID={`preset-model-row-${row()}`}
                onLayout={({ bounds }) => reorder.setSlot(key, bounds.origin.y, bounds.size.height)}
                // Native pan and settle translate the row without JS frames.
                style={{ translate: [0, reorder.offset(key)] }}
                class={`rounded-xl border border-border bg-card ${motion.navigationFeedback} ${
                  isDragging() ? "z-10 shadow-md" : ""
                }`}
              >
                <Collapsible
                  open={isExpanded()}
                  reveal
                  content={
                    <View class="border-t border-border">
                      <View class={compact() ? "p-3" : "p-4"}>
                        <View class={`flex-row items-start ${compact() ? "gap-3" : "gap-4"}`}>
                          <FormField
                            label={t("presets.model.modelLabel")}
                            error={error()}
                            class="min-w-0 flex-1"
                          >
                            <Select
                              testID={`preset-model-select-${row()}`}
                              ref={(node) => {
                                selectNode.set(node);
                              }}
                              items={items()}
                              value={id() || null}
                              placeholder={t("presets.model.selectPlaceholder")}
                              disabled={props.saving || items().length === 0}
                              accessibilityLabel={rowName()}
                              onChange={(value) => {
                                if (value !== null) changeRowModel(key, value);
                              }}
                            />
                          </FormField>
                          <FormField label={t("presets.model.thinkingLevel")} class="w-2/5 min-w-0">
                            <ThinkingLevelSelect
                              config={thinkingConfig}
                              modelId={id}
                              testID={`preset-model-thinking-level-${row()}`}
                              accessibilityLabel={t("presets.model.thinkingLevelFor", {
                                name: rowName(),
                              })}
                              disabled={props.saving}
                            />
                          </FormField>
                        </View>
                      </View>
                    </View>
                  }
                >
                  <View
                    testID={`preset-model-header-${row()}`}
                    pan={reorder.canDrag() ? { y: reorder.offset(key) } : undefined}
                    onPanStart={() => reorder.start(key)}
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
                        testID={`preset-model-grip-${row()}`}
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
                      testID={`preset-model-toggle-${row()}`}
                      variant="ghost"
                      size="row"
                      expanded={isExpanded()}
                      accessibilityLabel={toggleLabel()}
                      disabled={props.saving}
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
                                when={hasId() && mark() !== null}
                                else={
                                  <Icon
                                    name="cube-outline"
                                    tone="muted-foreground"
                                    class="size-4 shrink-0"
                                  />
                                }
                              >
                                <PresetMark mark={mark} class="size-4 shrink-0" />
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
                            testID="preset-model-primary-badge"
                            tone="brand"
                            label={t("presets.model.primaryBadge")}
                          />
                        </If>
                        <If when={thinkingBadge() !== null}>
                          <Badge
                            testID={`preset-model-thinking-badge-${row()}`}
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
                      testID={`preset-model-remove-${row()}`}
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
                        testID={`preset-model-unavailable-${row()}`}
                        class="text-xs text-warning"
                      >
                        {unavailableReason()}
                      </Text>
                    </If>
                    <If when={staleThinking()}>
                      <Text
                        testID={`preset-model-thinking-stale-${row()}`}
                        class="text-xs text-muted-foreground"
                      >
                        {t("presets.model.thinkingLevelStale")}
                      </Text>
                    </If>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </View>

      <View class="flex-row">
        <Button
          testID="preset-add-model"
          variant="outline"
          size="sm"
          accessibilityLabel={t("presets.model.addModel")}
          disabled={isBusy() || !canAddModel()}
          onPress={addModel}
        >
          <Icon name="mdi:plus" tone="foreground" class="size-3.5" />
          <Text class="text-sm font-medium text-foreground">{t("presets.model.addModel")}</Text>
        </Button>
      </View>
    </Card>
  );
}
