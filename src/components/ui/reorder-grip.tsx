import { type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { KeyboardButton } from "./button";
import { Icon } from "./icon";

interface ReorderGripProps {
  name: string;
  testID: string;
  disabled?: boolean;
  class?: string;
  ref?: (node: ViewRef) => void;
  onFocus: () => void;
  onMove: (delta: number, refocus: boolean) => void;
}

/** A list row's labelled keyboard and accessibility handle. */
export function ReorderGrip(props: ReorderGripProps) {
  const label = () => t("settings.capabilities.reorder", { name: props.name });
  return (
    <KeyboardButton
      testID={props.testID}
      variant="ghost"
      size="icon-sm"
      focusable={!props.disabled}
      disabled={props.disabled}
      tooltip={label()}
      accessibilityLabel={label()}
      accessibilityHint={t("settings.capabilities.reorderHint")}
      accessibilityActions={[
        { name: "moveUp", label: t("settings.capabilities.moveUp", { name: props.name }) },
        { name: "moveDown", label: t("settings.capabilities.moveDown", { name: props.name }) },
      ]}
      onAccessibilityAction={({ actionName }) => {
        if (props.disabled) return;
        if (actionName === "moveUp") props.onMove(-1, false);
        if (actionName === "moveDown") props.onMove(1, false);
      }}
      onPress={() => {
        if (!props.disabled) props.onFocus();
      }}
      captureKeys={["arrowup", "arrowdown"]}
      onKeyDown={({ key }) => {
        if (props.disabled) return;
        if (key === "ArrowUp") props.onMove(-1, true);
        if (key === "ArrowDown") props.onMove(1, true);
      }}
      ref={(node) => props.ref?.(node)}
      class={`shrink-0 ${props.disabled ? "" : "cursor-grab"} ${props.class ?? ""}`}
    >
      <Icon name="grip-vertical" tone="muted-foreground" class="size-4" />
    </KeyboardButton>
  );
}
