import { Text, View, type JSX, type ViewRef } from "nsh";
import { Switch as BaseSwitch } from "nsh/base";
import { motion } from "../motion";
import { buildTooltip } from "./tooltip";

export type SwitchSize = "sm" | "md";

interface SwitchProps {
  label?: string;
  labelTestID?: string;
  description?: string;
  badge?: JSX.Element;
  tooltip?: string;
  accessibilityLabel?: string;
  checked: boolean;
  disabled?: boolean;
  variant?: "row" | "inline";
  size?: SwitchSize;
  testID?: string;
  class?: string;
  ref?: (node: ViewRef) => void;
  onChange: (checked: boolean) => void;
}

/** Theme-styled native switch supporting full setting rows (`row`) and compact inline controls (`inline`). */
export function Switch(props: SwitchProps) {
  const mode = () => props.variant ?? (props.label ? "row" : "inline");
  const isSmall = () => props.size === "sm";

  return (
    <BaseSwitch
      ref={(node) => props.ref?.(node)}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityDescription={props.description ?? props.tooltip}
      tooltip={
        props.label === undefined && props.tooltip ? buildTooltip(props.tooltip, "top") : undefined
      }
      checked={props.checked}
      disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)}
      class={
        mode() === "row"
          ? `flex-row-reverse items-center justify-between gap-4 rounded px-3 py-2 hover:bg-muted active:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${motion.navigationFeedback} ${props.class ?? ""}`
          : `flex-row-reverse items-center gap-2 rounded focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${props.class ?? ""}`
      }
      trackClass={`${isSmall() ? "w-8" : "w-10"} shrink-0 rounded-full border border-input bg-background p-0.5 checked:border-primary checked:bg-primary ${motion.navigationFeedback}`}
      thumbClass={`${isSmall() ? "size-3 checked:translate-x-3.5" : "size-3.5 checked:translate-x-5"} rounded-full bg-primary checked:bg-primary-foreground ${motion.switchThumb}`}
    >
      <If when={props.label !== undefined}>
        <If
          when={props.description !== undefined || props.badge !== undefined}
          else={
            <View class="min-w-0 flex-1">
              <Text
                testID={props.labelTestID}
                accessibilityDescription={props.tooltip}
                tooltip={
                  props.tooltip ? buildTooltip(props.tooltip, "top", { align: "start" }) : undefined
                }
                class={
                  mode() === "row"
                    ? "text-sm font-medium text-card-foreground"
                    : "text-sm text-foreground"
                }
              >
                {props.label}
              </Text>
            </View>
          }
        >
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="flex-row flex-wrap items-center gap-2">
              <Text
                testID={props.labelTestID}
                accessibilityDescription={props.tooltip}
                tooltip={
                  props.tooltip ? buildTooltip(props.tooltip, "top", { align: "start" }) : undefined
                }
                class="text-sm font-medium text-card-foreground"
              >
                {props.label}
              </Text>
              {props.badge}
            </View>
            <If when={props.description !== undefined}>
              <Text class="text-xs text-muted-foreground">{props.description}</Text>
            </If>
          </View>
        </If>
      </If>
    </BaseSwitch>
  );
}
