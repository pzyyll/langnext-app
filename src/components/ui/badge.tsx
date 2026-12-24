import { Text, View } from "nsh";
import { Icon, type IconName, type IconTone } from "./icon";
import { buildTooltip } from "./tooltip";

export type BadgeTone = "neutral" | "primary" | "brand" | "success" | "warning" | "destructive";

interface BadgeProps {
  testID?: string;
  label: string;
  /** A leading glyph, for a state that reads as verified (a composed result). */
  icon?: IconName;
  tone?: BadgeTone;
  dot?: boolean;
  pill?: boolean;
  /** Renders the label in monospace font for identifiers or template variables. */
  mono?: boolean;
  /** Lets a long label shrink and ellipsize inside a bounded flex row; give the full label as `tooltip`. */
  truncate?: boolean;
  tooltip?: string;
  class?: string;
}

const CONTAINER_CLASSES: Record<BadgeTone, string> = {
  neutral: "border border-border bg-secondary",
  primary: "border border-primary bg-primary",
  brand: "border border-border bg-brand-soft",
  success: "border border-success bg-success",
  warning: "border border-warning bg-warning",
  destructive: "border border-destructive bg-destructive",
};

const TEXT_CLASSES: Record<BadgeTone, string> = {
  neutral: "text-xs font-medium text-secondary-foreground",
  primary: "text-xs font-medium text-primary-foreground",
  brand: "text-xs font-medium text-foreground",
  success: "text-xs font-medium text-success-foreground",
  warning: "text-xs font-medium text-warning-foreground",
  destructive: "text-xs font-medium text-destructive-foreground",
};

const ICON_TONES: Record<BadgeTone, IconTone> = {
  neutral: "secondary-foreground",
  primary: "primary-foreground",
  brand: "foreground",
  success: "success-foreground",
  warning: "warning-foreground",
  destructive: "destructive-foreground",
};

const DOT_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-muted-foreground",
  primary: "bg-primary-foreground",
  brand: "bg-primary",
  success: "bg-success-foreground",
  warning: "bg-warning-foreground",
  destructive: "bg-destructive-foreground",
};

/** Compact status pill. */
export function Badge(props: BadgeProps) {
  const tone = () => props.tone ?? "neutral";
  return (
    <View
      testID={props.testID}
      tooltip={props.tooltip ? buildTooltip(props.tooltip, "top") : undefined}
      class={`${props.truncate ? "min-w-0 shrink" : "shrink-0"} flex-row items-center gap-1.5 rounded-full px-2 py-0.5 ${CONTAINER_CLASSES[tone()]} ${props.class ?? ""}`}
    >
      <If when={props.dot || props.icon !== undefined}>
        <If
          when={props.icon !== undefined}
          else={<View class={`size-1.5 shrink-0 rounded-full ${DOT_CLASSES[tone()]}`} />}
        >
          <Icon name={props.icon!} tone={ICON_TONES[tone()]} class="size-3 shrink-0" />
        </If>
      </If>
      <Text
        class={`${TEXT_CLASSES[tone()]} ${props.mono ? "font-mono" : ""} ${props.truncate ? "truncate" : ""}`}
      >
        {props.label}
      </Text>
    </View>
  );
}
