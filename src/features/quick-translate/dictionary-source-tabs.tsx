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

/** One tab per dictionary that matched. The selected name carries the underline. */
export function DictionarySourceTabs(props: DictionarySourceTabsProps) {
  const count = props.titles.length;
  const index = count === 0 ? 0 : Math.min(Math.max(props.selected, 0), count - 1);
  return (
    <Tabs
      accessibilityLabel={t("dictionary.sources")}
      class="flex-row flex-wrap items-end gap-4"
      indicatorClass="bottom-0 h-0.5 bg-brand"
    >
      {props.titles.map((title, tabIndex) => {
        const chosen = tabIndex === index;
        return (
          <Tab
            testID={tabIndex === 0 ? props.testIdPrefix : `${props.testIdPrefix}-${tabIndex}`}
            selected={chosen}
            onPress={() => props.onSelect(tabIndex)}
            class="pb-1.5"
          >
            <Text
              class={
                chosen ? "text-sm font-medium text-foreground" : "text-sm text-muted-foreground"
              }
            >
              {title}
            </Text>
          </Tab>
        );
      })}
    </Tabs>
  );
}
