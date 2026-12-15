import { Text, View, type JSX } from "nsh";
import { Button } from "./button";
import { Icon, type IconName } from "./icon";

interface HistorySectionProps {
  testID: string;
  title: string;
  countTestID: string;
  countLabel: string;
  clearTestID: string;
  clearLabel: string;
  onClear: () => void;
  children?: JSX.Element;
}

/** Recent-activity section: a heading with count and clear, above single-item cards. */
export function HistorySection(props: HistorySectionProps) {
  return (
    <View testID={props.testID} class="gap-3">
      <View class="flex-row items-center justify-between gap-3">
        <Text role="header" class="text-base font-semibold text-foreground">
          {props.title}
        </Text>
        <View class="flex-row items-center gap-2">
          <Text testID={props.countTestID} class="text-xs tabular-nums text-muted-foreground">
            {props.countLabel}
          </Text>
          <Button
            testID={props.clearTestID}
            variant="ghost"
            size="xs"
            label={props.clearLabel}
            accessibilityLabel={props.clearLabel}
            onPress={() => props.onClear()}
          />
        </View>
      </View>
      <View class="gap-2.5">{props.children}</View>
    </View>
  );
}

interface HistoryCardProps {
  testID: string;
  icon: IconName;
  title: string;
  metadata: string;
  tooltip?: JSX.Element;
  children?: JSX.Element;
}

/** One history row: icon, name, metadata, and a trailing actions slot. */
export function HistoryCard(props: HistoryCardProps) {
  return (
    <View
      testID={props.testID}
      class="flex-row items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-control"
    >
      <View class="size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft">
        <Icon name={props.icon} tone="brand" class="size-5 shrink-0" />
      </View>
      <View class="min-w-0 flex-1 gap-0.5" tooltip={props.tooltip}>
        <Text class="truncate text-sm font-medium text-foreground">{props.title}</Text>
        <Text class="truncate text-xs tabular-nums text-muted-foreground">{props.metadata}</Text>
      </View>
      <View class="shrink-0 flex-row items-center gap-1.5">{props.children}</View>
    </View>
  );
}
