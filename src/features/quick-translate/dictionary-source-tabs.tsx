import {
  cleanup,
  effect,
  reduceMotion,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type Accessor,
  type ScrollRef,
} from "nsh";
import { Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Icon } from "../../components/ui/icon";
import { Select } from "../../components/ui/select";

export const RIGHT_FADE_WIDTH = 32;
/** Fraction of the previous tab left visible when a later tab is pulled in from the left. */
const PREVIOUS_TAB_PEEK_RATIO = 1 / 3;
const SCROLL_OVERFLOW_EPSILON = 1;

export interface TabOverflowInput {
  scrollX: number;
  viewportWidth: number;
  contentWidth: number;
}

export interface TabScrollTargetInput extends TabOverflowInput {
  tabLeft: number;
  tabWidth: number;
  fadeWidth: number;
  /** Width of the tab immediately before the active one. Omitted or 0 means none. */
  previousTabWidth?: number;
}

export function hasRightTabOverflow(input: TabOverflowInput): boolean {
  return (
    input.viewportWidth > 0 &&
    input.contentWidth - input.scrollX > input.viewportWidth + SCROLL_OVERFLOW_EPSILON
  );
}

export function clampTabScrollOffset(input: TabOverflowInput): number | null {
  if (input.viewportWidth <= 0) return null;
  const maxScroll = Math.max(0, input.contentWidth - input.viewportWidth);
  if (maxScroll <= SCROLL_OVERFLOW_EPSILON) {
    return input.scrollX > 0 ? 0 : null;
  }
  if (input.scrollX > maxScroll + SCROLL_OVERFLOW_EPSILON) return maxScroll;
  if (input.scrollX < 0) return 0;
  return null;
}

/**
 * Computes the horizontal scroll offset needed to keep the active tab visible
 * and clear of the right-edge fade, or null when it is already cleanly in view.
 * A tab pulled in from the left also keeps one third of the previous tab visible
 * when that still leaves the active tab clear of the fade.
 */
export function resolveTabScrollTarget(input: TabScrollTargetInput): number | null {
  if (input.viewportWidth <= 0) return null;
  const maxScroll = Math.max(0, input.contentWidth - input.viewportWidth);
  if (maxScroll <= SCROLL_OVERFLOW_EPSILON) {
    return input.scrollX > 0 ? 0 : null;
  }
  const clampedScroll = Math.max(0, Math.min(maxScroll, input.scrollX));
  const tabRight = input.tabLeft + input.tabWidth;
  // Reserve room for the right fade unless this tab reaches the end of the strip,
  // where the fade disappears at maxScroll.
  const rightReserve =
    tabRight < input.contentWidth - SCROLL_OVERFLOW_EPSILON
      ? Math.min(input.fadeWidth, input.viewportWidth / 2)
      : 0;

  let target: number;
  if (input.tabLeft < clampedScroll) {
    const previous = input.previousTabWidth ?? 0;
    const room = input.viewportWidth - input.tabWidth - rightReserve;
    const peek = previous > 0 && room > 0 ? Math.min(previous * PREVIOUS_TAB_PEEK_RATIO, room) : 0;
    target = Math.max(0, Math.min(maxScroll, input.tabLeft - peek));
  } else if (tabRight > clampedScroll + input.viewportWidth - rightReserve) {
    const aligned =
      input.tabWidth >= input.viewportWidth - rightReserve
        ? input.tabLeft
        : tabRight - input.viewportWidth + rightReserve;
    target = Math.max(0, Math.min(maxScroll, aligned));
  } else {
    target = clampedScroll;
  }

  if (target === 0 && input.scrollX > 0) return 0;
  return Math.abs(target - input.scrollX) < SCROLL_OVERFLOW_EPSILON ? null : target;
}

export interface DictionarySourceTabsProps {
  titles: string[];
  selected: number;
  onSelect: (index: number) => void;
  testIdPrefix: string;
  class?: string;
  onMenuOpenChange?: (open: boolean) => void;
  windowVisible?: Accessor<boolean>;
}

export function DictionarySourceTabs(props: DictionarySourceTabsProps) {
  const viewportWidth = signal(0);
  const contentWidth = signal(0);
  const scrollX = signal(0);
  const layoutVersion = signal(0);
  const switcherOpen = signal(false);
  let scrollRef: ScrollRef | null = null;
  const tabBounds = new Map<number, { x: number; width: number }>();
  let previousTitlesKey: string | null = null;
  let previousMaxScroll = 0;

  cleanup(() => props.onMenuOpenChange?.(false));

  effect(() => {
    if (props.windowVisible?.() !== false) return;
    if (untracked(switcherOpen)) {
      untracked(() => {
        switcherOpen.set(false);
        props.onMenuOpenChange?.(false);
      });
    }
  });

  // Read inside JSX and effects: a component body runs once, so values read
  // directly here would keep their initial snapshot.
  const chosen = (index: number) => index === props.selected;
  const indexedTitles = () => props.titles.map((title, index) => ({ title, index }));
  const selectItems = () => props.titles.map((title, index) => ({ value: String(index), title }));
  const showRightFade = () =>
    hasRightTabOverflow({
      scrollX: scrollX(),
      viewportWidth: viewportWidth(),
      contentWidth: contentWidth(),
    });

  effect(() => {
    const count = props.titles.length;
    const key = props.titles.join("\u0000");
    for (const index of tabBounds.keys()) {
      if (index >= count) tabBounds.delete(index);
    }
    if (previousTitlesKey !== null && previousTitlesKey !== key) {
      previousMaxScroll = 0;
      untracked(() => scrollX.set(0));
      scrollRef?.scrollTo({ x: 0, animated: false });
    }
    previousTitlesKey = key;
  });

  effect(() => {
    const viewport = viewportWidth();
    const content = contentWidth();
    if (viewport <= 0 || content <= 0) return;
    const maxScroll = Math.max(0, content - viewport);
    const clamped = clampTabScrollOffset({
      scrollX: untracked(scrollX),
      viewportWidth: viewport,
      contentWidth: content,
    });
    if (clamped !== null) {
      untracked(() => scrollX.set(clamped));
      scrollRef?.scrollTo({ x: clamped, animated: false });
    } else if (
      maxScroll <= SCROLL_OVERFLOW_EPSILON &&
      previousMaxScroll > SCROLL_OVERFLOW_EPSILON
    ) {
      untracked(() => scrollX.set(0));
      scrollRef?.scrollTo({ x: 0, animated: false });
    }
    previousMaxScroll = maxScroll;
  });

  effect(() => {
    const selected = props.selected;
    const layoutReady = viewportWidth() > 0 && contentWidth() > 0;
    layoutVersion();
    const bounds = tabBounds.get(selected);
    if (!layoutReady || !bounds || !scrollRef) return;
    const previous = selected > 0 ? tabBounds.get(selected - 1) : undefined;
    const target = resolveTabScrollTarget({
      tabLeft: bounds.x,
      tabWidth: bounds.width,
      previousTabWidth: previous?.width ?? 0,
      scrollX: untracked(scrollX),
      viewportWidth: untracked(viewportWidth),
      contentWidth: untracked(contentWidth),
      fadeWidth: RIGHT_FADE_WIDTH,
    });
    if (target === null) return;
    untracked(() => scrollX.set(target));
    scrollRef.scrollTo({ x: target, animated: !reduceMotion() });
  });

  return (
    <View class={`relative flex-row items-center gap-2 ${props.class ?? ""}`}>
      <View
        testID={`${props.testIdPrefix}-rule`}
        accessibilityElementsHidden={true}
        class="pointer-events-none absolute right-0 bottom-0 left-0 h-px bg-border/50"
      />
      <View class="relative -ml-2 min-w-0 flex-1 overflow-hidden">
        <Scroll
          testID={`${props.testIdPrefix}-scroll`}
          ref={(node) => {
            scrollRef = node;
          }}
          horizontal
          scrollbar={false}
          class="w-full"
          contentClass="flex-row items-end"
          onLayout={({ bounds }) => viewportWidth.set(bounds.size.width)}
          onScroll={(event) => {
            scrollX.set(event.offset.x);
            contentWidth.set(event.contentSize.width);
            viewportWidth.set(event.size.width);
          }}
        >
          <Tabs
            orientation="horizontal"
            accessibilityLabel={t("dictionary.sources")}
            indicatorClass="bottom-0 h-0.5 rounded-full bg-brand"
            onLayout={({ bounds }) => contentWidth.set(bounds.size.width)}
            class="flex-row flex-nowrap items-end"
          >
            <Each of={indexedTitles()} key={(item) => `${item.index}:${item.title}`}>
              {(item) => (
                <Tab
                  testID={
                    item().index === 0
                      ? props.testIdPrefix
                      : `${props.testIdPrefix}-${item().index}`
                  }
                  selected={chosen(item().index)}
                  onPress={() => props.onSelect(item().index)}
                  onLayout={({ bounds }) => {
                    const index = item().index;
                    tabBounds.set(index, { x: bounds.origin.x, width: bounds.size.width });
                    // The selected tab and the one before it both affect the scroll target.
                    if (index === props.selected || index + 1 === props.selected) {
                      layoutVersion.update((version) => version + 1);
                    }
                  }}
                  class={`group shrink-0 rounded-t-sm px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-ring ${motion.navigationFeedback}`}
                >
                  <Text
                    class={`line-clamp-1 text-xs ${motion.navigationFeedback} ${
                      chosen(item().index)
                        ? "font-medium text-foreground"
                        : "text-muted-foreground group-hover:text-foreground"
                    }`}
                  >
                    {item().title}
                  </Text>
                </Tab>
              )}
            </Each>
          </Tabs>
        </Scroll>
        <View
          testID={`${props.testIdPrefix}-fade-right`}
          accessibilityElementsHidden={true}
          class={`pointer-events-none absolute top-0 right-0 bottom-px w-8 bg-linear-to-r from-surface-subtle/0 to-surface-subtle ${motion.tooltip} ${
            showRightFade() ? "opacity-100" : "opacity-0"
          }`}
        />
      </View>

      <Select
        testID={`${props.testIdPrefix}-switcher`}
        variant="ghost-chip"
        placement="bottom"
        align="end"
        class="-mr-1.5 shrink-0"
        popupClass="w-56 max-w-64"
        items={selectItems()}
        value={String(props.selected)}
        open={switcherOpen()}
        displayLabel={String(props.titles.length)}
        labelClass="font-medium tabular-nums text-muted-foreground"
        leading={
          <Icon name="mdi:format-list-bulleted" tone="muted-foreground" class="size-3.5 shrink-0" />
        }
        tooltip={t("dictionary.switchSource")}
        accessibilityLabel={t("dictionary.switchSourceLabel", { count: props.titles.length })}
        onOpenChange={(open) => {
          switcherOpen.set(open);
          props.onMenuOpenChange?.(open);
        }}
        onChange={(value) => {
          if (value === null) return;
          const next = Number(value);
          if (Number.isInteger(next) && next >= 0 && next < props.titles.length) {
            props.onSelect(next);
          }
        }}
      />
    </View>
  );
}
