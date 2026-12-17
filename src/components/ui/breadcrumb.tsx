import { Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { motion } from "../motion";
import { Icon } from "./icon";

export interface BreadcrumbItem {
  label: string;
  testID?: string;
  onPress?: () => void;
}

export interface DetailBreadcrumbRoot {
  label: string;
  testID: string;
  accessibilityLabel: string;
  onBack: () => void;
}

interface BreadcrumbProps {
  items: readonly BreadcrumbItem[];
  accessibilityLabel?: string;
  testID?: string;
}

function BreadcrumbButton(props: { label: string; testID?: string; onPress?: () => void }) {
  return (
    <BaseButton
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={() => props.onPress?.()}
      class={`group shrink-0 rounded-md px-2 py-1 hover:bg-accent active:bg-border focus-visible:ring-2 focus-visible:ring-ring ${motion.navigationFeedback}`}
    >
      <Text class="text-lg font-medium text-muted-foreground group-hover:text-foreground">
        {props.label}
      </Text>
    </BaseButton>
  );
}

/** Leading clickable parent segment and chevron used inside detail editors with inline headers. */
export function BreadcrumbPrefix(props: { root: DetailBreadcrumbRoot }) {
  return (
    <>
      <BreadcrumbButton
        testID={props.root.testID}
        label={props.root.label}
        onPress={() => props.root.onBack()}
      />
      <Icon name="chevron-right" tone="muted-foreground" class="size-4 shrink-0" />
    </>
  );
}

/** Hierarchical header breadcrumb with clickable ancestor destinations and current page title. */
export function Breadcrumb(props: BreadcrumbProps) {
  return (
    <View
      role="navigation"
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      class="min-w-0 flex-row items-center gap-1.5"
    >
      <Each of={props.items} key={(item, index) => `${index}:${item.onPress !== undefined}`}>
        {(item, index) => (
          <>
            <If when={index() > 0}>
              <Icon name="chevron-right" tone="muted-foreground" class="size-4 shrink-0" />
            </If>
            <If
              when={item().onPress !== undefined}
              else={
                <Text
                  role="header"
                  testID={item().testID}
                  class="min-w-0 truncate text-lg font-semibold text-foreground"
                >
                  {item().label}
                </Text>
              }
            >
              <BreadcrumbButton
                testID={item().testID}
                label={item().label}
                onPress={item().onPress}
              />
            </If>
          </>
        )}
      </Each>
    </View>
  );
}
