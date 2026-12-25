import { createMotion, signal, Text, View } from "nsh";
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
  destructive: { name: "alert-circle", tone: "destructive-ink" },
  warning: { name: "alert-circle", tone: "warning-ink" },
  neutral: { name: "info", tone: "muted-foreground" },
};

const TONE_CONTAINER: Record<InlineNoticeTone, string> = {
  destructive: "border-destructive bg-destructive/20",
  warning: "border-warning bg-warning/25",
  neutral: "border-border bg-muted",
};

/** Compact inline notice surface for non-blocking contextual errors and warnings. */
export function InlineNotice(props: InlineNoticeProps) {
  const enterMotion = createMotion({ enter: motion.popupEnter });
  const dismissedMessage = signal<string | null>(null);
  const tone = () => props.tone ?? "destructive";
  const icon = () => TONE_ICON[tone()];
  const dismissLabel = () => props.dismissLabel ?? t("common.dismiss");

  return (
    <If when={dismissedMessage() !== props.message}>
      <View
        testID={props.testID}
        // Runtime entrance animation from shared motion tokens.
        style={enterMotion.style}
        class={`flex-row items-start gap-2 rounded-lg border py-2 pr-2 pl-3 ${TONE_CONTAINER[tone()]} ${props.class ?? ""}`}
      >
        <Icon name={icon().name} tone={icon().tone} class="mt-1 size-4 shrink-0" />
        <Text
          role={tone() === "neutral" ? undefined : "alert"}
          class="min-w-0 flex-1 py-1 text-xs text-foreground"
        >
          {props.message}
        </Text>
        <Button
          testID={props.dismissTestID ?? (props.testID ? `${props.testID}-dismiss` : undefined)}
          variant="ghost"
          size="icon-xs"
          class="shrink-0"
          tooltip={dismissLabel()}
          accessibilityLabel={dismissLabel()}
          onPress={() => {
            // Without an owner callback, hide locally until this notice changes or mounts again.
            dismissedMessage.set(props.message);
            props.onDismiss?.();
          }}
        >
          <Icon name="mdi:close" tone="muted-foreground" class="size-3.5" />
        </Button>
      </View>
    </If>
  );
}
