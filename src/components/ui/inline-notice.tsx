import { createMotion, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { motion } from "../motion";
import { Button } from "./button";
import { Icon, type IconName, type IconTone } from "./icon";

export type InlineNoticeTone = "destructive" | "warning" | "neutral";

export interface InlineNoticeProps {
  testID?: string;
  dismissTestID?: string;
  tone?: InlineNoticeTone;
  message: string;
  dismissLabel?: string;
  onDismiss?: () => void;
  class?: string;
}

const TONE_ICON: Record<InlineNoticeTone, { name: IconName; tone: IconTone }> = {
  destructive: { name: "alert-circle", tone: "destructive" },
  warning: { name: "alert-circle", tone: "warning" },
  neutral: { name: "info", tone: "muted-foreground" },
};

/** Compact inline notice surface for non-blocking contextual errors and warnings. */
export function InlineNotice(props: InlineNoticeProps) {
  const enterMotion = createMotion({ enter: motion.popupEnter });
  const tone = () => props.tone ?? "destructive";
  const icon = () => TONE_ICON[tone()];
  const dismissLabel = () => props.dismissLabel ?? t("common.dismiss");

  return (
    <View
      testID={props.testID}
      // Runtime entrance animation from shared motion tokens.
      style={enterMotion.style}
      class={`flex-row items-start gap-2 rounded-xl border border-border bg-muted py-2 pl-3 ${
        props.onDismiss ? "pr-2" : "pr-3"
      } ${props.class ?? ""}`}
    >
      <Icon name={icon().name} tone={icon().tone} class="mt-1 size-4 shrink-0" />
      <Text
        role={tone() === "neutral" ? undefined : "alert"}
        class="min-w-0 flex-1 py-1 text-xs text-foreground"
      >
        {props.message}
      </Text>
      <If when={props.onDismiss !== undefined}>
        <Button
          testID={props.dismissTestID ?? (props.testID ? `${props.testID}-dismiss` : undefined)}
          variant="ghost"
          size="icon-xs"
          class="shrink-0"
          tooltip={dismissLabel()}
          accessibilityLabel={dismissLabel()}
          onPress={() => props.onDismiss?.()}
        >
          <Icon name="mdi:close" tone="muted-foreground" class="size-3.5" />
        </Button>
      </If>
    </View>
  );
}
