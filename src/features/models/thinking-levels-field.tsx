import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { setAccessibilityFocus, signal, Text, View, type InputRef, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import { Input } from "../../components/ui/input";
import { Select } from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { buildHoverTooltip } from "../../components/ui/tooltip";
import type { ProviderModel } from "../../modules/ai/contracts/model";
import {
  resolveThinkingValueRule,
  requiresExplicitThinkingValue,
  isModelThinkingLevel,
  isThinkingLevelToken,
  MODEL_THINKING_LEVELS,
  thinkingLevelLabel,
  validateThinkingLevelEntry,
  type ThinkingLevelMap,
  type ThinkingLevelRuleContext,
} from "../../modules/ai/runtime/thinking-levels";

/** One editable row of the custom reasoning table; `native` rows may keep an empty value. */
export interface ThinkingLevelRow {
  id: string;
  level: ModelThinkingLevel | "";
  value: string;
  native: boolean;
}

export { thinkingLevelLabel };

/** Builds rows from the resolved executable levels; a missing map entry converts in Pi. */
export function createBuiltInThinkingLevelRows(
  model: ProviderModel,
  levels: readonly ModelThinkingLevel[],
): ThinkingLevelRow[] {
  return levels.map((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    return {
      id: crypto.randomUUID(),
      level,
      value: typeof mapped === "string" ? mapped : "",
      native: typeof mapped !== "string",
    };
  });
}

/** Restores a saved custom table; an empty value keeps its Pi-native conversion. */
export function restoreThinkingLevelRows(
  map: ThinkingLevelMap | null | undefined,
): ThinkingLevelRow[] {
  if (!map) return [];
  return MODEL_THINKING_LEVELS.filter((level) => typeof map[level] === "string").map((level) => ({
    id: crypto.randomUUID(),
    level,
    value: map[level] ?? "",
    native: (map[level] ?? "") === "",
  }));
}

/** Serializes rows in Pi order; an empty value marks a level Pi converts natively. */
export function toThinkingLevelMap(rows: readonly ThinkingLevelRow[]): ThinkingLevelMap {
  const map: ThinkingLevelMap = {};
  for (const level of MODEL_THINKING_LEVELS) {
    const row = rows.find((entry) => entry.level === level);
    if (row) map[level] = row.value.trim();
  }
  return map;
}

export interface ThinkingLevelRowError {
  rowId: string;
  message: string;
}

export function validateThinkingLevelRows(
  rows: readonly ThinkingLevelRow[],
  context?: ThinkingLevelRuleContext,
): ThinkingLevelRowError[] {
  const errors: ThinkingLevelRowError[] = [];
  const seen = new Set<ModelThinkingLevel>();
  for (const row of rows) {
    if (row.level === "") {
      errors.push({ rowId: row.id, message: t("models.error.thinkingLevelRequired") });
      continue;
    }
    if (seen.has(row.level)) {
      errors.push({
        rowId: row.id,
        message: t("models.error.thinkingLevelDuplicate", {
          level: thinkingLevelLabel(row.level),
        }),
      });
      continue;
    }
    seen.add(row.level);
    if (context) {
      const message = validateThinkingLevelEntry(context, {
        level: row.level,
        value: row.value,
        native: row.native,
      });
      if (message) errors.push({ rowId: row.id, message });
      continue;
    }
    const value = row.value.trim();
    if (!value) {
      if (!row.native) {
        errors.push({ rowId: row.id, message: t("models.error.thinkingLevelValueRequired") });
      }
      continue;
    }
    if (!isThinkingLevelToken(value)) {
      errors.push({ rowId: row.id, message: t("models.error.thinkingLevelValueInvalid") });
    }
  }
  return errors;
}

interface ThinkingLevelsFieldProps {
  context: ThinkingLevelRuleContext;
  enabled: boolean;
  rows: () => ThinkingLevelRow[];
  rowErrors: () => Readonly<Record<string, string>>;
  summaryError: string | null;
  disabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onRowsChange: (rows: ThinkingLevelRow[]) => void;
  onEdit: (rowId: string) => void;
  /** Lets the dialog focus the first invalid row after a rejected save. */
  onRegisterFocusRow: (focus: (rowId: string) => void) => void;
}

export function ThinkingLevelsField(props: ThinkingLevelsFieldProps) {
  const helpOpen = signal(false);
  const rowInputRefs = new Map<string, InputRef>();
  let addButtonRef: ViewRef | null = null;

  props.onRegisterFocusRow((rowId) => {
    const ref = rowInputRefs.get(rowId);
    if (!ref) return;
    ref.focus();
    setAccessibilityFocus(ref);
  });

  const rowKey = (row: ThinkingLevelRow, index: number) => row.level || `new-${index}`;

  const updateRow = (rowId: string, patch: Partial<ThinkingLevelRow>) => {
    props.onRowsChange(
      props.rows().map((row) => {
        if (row.id !== rowId) return row;
        const next = { ...row, ...patch };
        if (patch.level !== undefined && patch.level !== "") {
          // A native row keeps native conversion only when the new level supports it.
          next.native =
            row.native && next.value.trim() === "" && !requiresExplicitThinkingValue(patch.level);
        }
        return next;
      }),
    );
    props.onEdit(rowId);
  };

  const addRow = () => {
    const row: ThinkingLevelRow = {
      id: crypto.randomUUID(),
      level: "",
      value: "",
      native: false,
    };
    props.onRowsChange([...props.rows(), row]);
  };

  const removeRow = (rowId: string) => {
    props.onRowsChange(props.rows().filter((row) => row.id !== rowId));
    // The removed row owned the focus; keep the keyboard in the table.
    queueMicrotask(() => {
      if (!addButtonRef) return;
      addButtonRef.focus();
      setAccessibilityFocus(addButtonRef);
    });
  };

  const availableLevels = () =>
    MODEL_THINKING_LEVELS.filter(
      (level) => resolveThinkingValueRule(props.context, level).kind !== "unsupported",
    );

  const selectItems = (row: ThinkingLevelRow) => {
    const used = new Set(
      props
        .rows()
        .filter((entry) => entry.id !== row.id && entry.level !== "")
        .map((entry) => entry.level),
    );
    return availableLevels()
      .filter((level) => !used.has(level))
      .map((level) => ({
        value: level,
        title: thinkingLevelLabel(level),
      }));
  };

  return (
    <View class="gap-2">
      <View class="min-h-8 flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
          <Text class="text-xs font-semibold text-muted-foreground">
            {t("models.model.thinkingLevels")}
          </Text>
          <View
            testID="edit-model-thinking-levels-help"
            accessibilityDescription={t("models.model.thinkingLevelsHelp")}
            onMouseEnter={() => helpOpen.set(true)}
            onMouseLeave={() => helpOpen.set(false)}
            tooltip={buildHoverTooltip({
              label: () => t("models.model.thinkingLevelsHelp"),
              open: helpOpen,
              testID: "edit-model-thinking-levels-help-tooltip",
            })}
            class="items-center justify-center p-0.5"
          >
            <Icon
              name="info"
              tone="muted-foreground"
              class="size-3.5"
              accessibilityLabel={t("models.model.thinkingLevelsHelpLabel")}
            />
          </View>
        </View>
        <Switch
          testID="edit-model-thinking-levels-switch"
          accessibilityLabel={t("models.model.thinkingLevelCustomize")}
          tooltip={t("models.model.thinkingLevelsHelp")}
          variant="inline"
          size="sm"
          checked={props.enabled}
          disabled={props.disabled}
          onChange={props.onEnabledChange}
        />
      </View>

      <If when={props.enabled}>
        <View
          testID="edit-model-thinking-levels-table"
          class="gap-2 rounded-xl border border-border bg-surface-subtle p-3"
        >
          <View class="flex-row items-center gap-2">
            <Text class="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
              {t("models.model.thinkingLevelColumn")}
            </Text>
            <Text class="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
              {t("models.model.thinkingLevelValue")}
            </Text>
            <View class="size-7 shrink-0" />
          </View>

          <Each of={props.rows()} key={(row) => row.id}>
            {(row, index) => {
              const key = () => rowKey(row(), index());
              const levelName = () => {
                const level = row().level;
                return level === "" ? t("common.selectPlaceholder") : thinkingLevelLabel(level);
              };
              const removeLabel = () =>
                row().level === ""
                  ? t("models.model.removeThinkingLevelGeneric")
                  : t("models.model.removeThinkingLevel", { level: levelName() });
              return (
                <View testID={`edit-model-thinking-level-row-${key()}`} class="gap-1">
                  <View class="flex-row items-center gap-2">
                    <Select
                      testID={`edit-model-thinking-level-select-${key()}`}
                      accessibilityLabel={t("models.model.thinkingLevelSelect", {
                        index: index() + 1,
                      })}
                      placeholder={t("common.selectPlaceholder")}
                      displayLabel={row().level === "" ? undefined : levelName()}
                      items={selectItems(row())}
                      value={row().level === "" ? null : row().level}
                      size="sm"
                      disabled={props.disabled}
                      class="min-w-0 flex-1"
                      onChange={(value) => {
                        if (value === null || !isModelThinkingLevel(value)) return;
                        updateRow(row().id, { level: value });
                      }}
                    />
                    <Input
                      testID={`edit-model-thinking-level-value-${key()}`}
                      ref={(node) => {
                        rowInputRefs.set(row().id, node);
                      }}
                      accessibilityLabel={t("models.model.thinkingLevelValueLabel", {
                        level: levelName(),
                      })}
                      placeholder={
                        row().native
                          ? t("models.model.thinkingLevelNative")
                          : t("models.model.thinkingLevelValuePlaceholder")
                      }
                      size="sm"
                      disabled={props.disabled}
                      value={row().value}
                      class="min-w-0 flex-1"
                      onChange={(value) => updateRow(row().id, { value })}
                    />
                    <Button
                      testID={`edit-model-thinking-level-remove-${key()}`}
                      variant="ghost"
                      size="icon-sm"
                      accessibilityLabel={removeLabel()}
                      tooltip={removeLabel()}
                      disabled={props.disabled}
                      onPress={() => removeRow(row().id)}
                    >
                      <Icon name="mdi:delete-outline" tone="muted-foreground" class="size-3.5" />
                    </Button>
                  </View>
                  <If when={Boolean(props.rowErrors()[row().id])}>
                    <Text
                      role="alert"
                      testID={`edit-model-thinking-level-error-${key()}`}
                      class="text-xs text-destructive-ink"
                    >
                      {props.rowErrors()[row().id]}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>

          <If when={props.rows().length === 0}>
            <Text class="text-xs text-muted-foreground">
              {t("models.model.thinkingLevelsEmpty")}
            </Text>
          </If>

          <View class="flex-row">
            <Button
              ref={(node) => {
                addButtonRef = node;
              }}
              testID="edit-model-thinking-level-add"
              variant="outline"
              size="sm"
              label={t("models.model.addThinkingLevel")}
              disabled={
                props.disabled ||
                availableLevels().every((level) => props.rows().some((row) => row.level === level))
              }
              onPress={addRow}
            >
              <Icon name="mdi:plus" tone="foreground" class="size-3.5" />
            </Button>
          </View>
        </View>
      </If>

      <If when={props.summaryError !== null}>
        <Text role="alert" class="text-xs text-destructive-ink">
          {props.summaryError}
        </Text>
      </If>
    </View>
  );
}
