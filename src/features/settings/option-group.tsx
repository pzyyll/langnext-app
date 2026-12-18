import { signal, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Button } from "../../components/ui/button";
import { Collapsible } from "../../components/ui/collapsible";
import { Icon } from "../../components/ui/icon";

export const SETTINGS_OPTION_ROW_CLASS =
  "w-full min-h-12 rounded-none px-3.5 py-2.5 hover:bg-accent active:bg-border";

interface SettingsOptionGroupProps {
  toggleTestID?: string;
  summaryTestID?: string;
  summary: string;
  children: JSX.Element;
}

/** Collapsed-by-default settings group with a summary of its enabled switch rows. */
export function SettingsOptionGroup(props: SettingsOptionGroupProps) {
  const open = signal(false);

  return (
    <View class="overflow-hidden rounded-xl border border-border bg-surface-subtle">
      <Collapsible
        open={open()}
        content={<View class="border-t border-border">{props.children}</View>}
      >
        <Button
          testID={props.toggleTestID}
          variant="ghost"
          size="row"
          expanded={open()}
          onPress={() => open.update((value) => !value)}
          class="w-full min-h-12 justify-start gap-2 rounded-none px-3.5 py-2.5 hover:bg-accent active:bg-border"
        >
          <Icon
            name="mdi:chevron-right"
            tone="muted-foreground"
            class={`size-4 shrink-0 ${motion.disclosureIcon} ${open() ? "rotate-90" : ""}`}
          />
          <Text class="text-sm font-semibold text-card-foreground">
            {t("settings.optionGroup.title")}
          </Text>
          <Text testID={props.summaryTestID} class="ml-auto text-xs text-muted-foreground">
            {props.summary}
          </Text>
        </Button>
      </Collapsible>
    </View>
  );
}
