// ABOUTME: The dictionary names above a local entry, as one underline tab row.
// ABOUTME: The drawer picks the hit by index; this row only reports the press.
import { Text } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";

export interface DictionarySourceTabsProps {
  titles: string[];
  selected: number;
  onSelect: (index: number) => void;
  testIdPrefix: string;
}

export function DictionarySourceTabs(props: DictionarySourceTabsProps) {
  // Read inside the JSX: a component body runs once, so a value read here
  // would keep the first selection.
  const chosen = (index: number) => index === props.selected;
  return (
    <Tabs
      accessibilityLabel={t("dictionary.sources")}
      class="flex-row flex-wrap items-end gap-4"
      indicatorClass="bottom-0 h-0.5 bg-brand"
    >
      {props.titles.map((title, index) => (
        <Tab
          testID={index === 0 ? props.testIdPrefix : `${props.testIdPrefix}-${index}`}
          selected={chosen(index)}
          onPress={() => props.onSelect(index)}
          class="pb-1.5"
        >
          <Text
            class={
              chosen(index)
                ? "text-sm font-medium text-foreground"
                : "text-sm text-muted-foreground"
            }
          >
            {title}
          </Text>
        </Tab>
      ))}
    </Tabs>
  );
}
