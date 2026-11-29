import { effect, Scroll, signal, View, type Bounds, type JSX, type ScrollProps } from "nsh";
import { t } from "nsh/i18n";
import { motion } from "../../components/motion";
import { ResizablePanel, ResizablePanelGroup } from "../../components/ui/resizable";

export const MIN_STREAM_PANEL_HEIGHT = 96;
export const MIN_DICTIONARY_DRAWER_HEIGHT = 88;
export const DEFAULT_DICTIONARY_DRAWER_HEIGHT = 212;
export const MAX_DICTIONARY_DRAWER_HEIGHT = 480;
const STREAM_OVERFLOW_TOLERANCE = 2;

export interface EffectiveDrawerBoundsOptions {
  naturalHeight: number;
  preferredHeight: number | null;
  screenMaxHeight?: number;
}

/** Converges the drawer size and max drag bound against both screen room and entry natural height. */
export function resolveEffectiveDrawerBounds(options: EffectiveDrawerBoundsOptions): {
  size: number;
  maxHeight: number;
} {
  const screenMax = Math.max(
    MIN_DICTIONARY_DRAWER_HEIGHT,
    options.screenMaxHeight ?? MAX_DICTIONARY_DRAWER_HEIGHT,
  );
  const entryMax = Math.max(MIN_DICTIONARY_DRAWER_HEIGHT, options.naturalHeight);
  const maxHeight = Math.min(screenMax, entryMax);
  const target = options.preferredHeight ?? Math.min(DEFAULT_DICTIONARY_DRAWER_HEIGHT, entryMax);
  const size = Math.max(MIN_DICTIONARY_DRAWER_HEIGHT, Math.min(maxHeight, target));
  return { size, maxHeight };
}

export interface QuickTranslateSplitLayoutProps {
  scrollTestID: string;
  onScroll?: ScrollProps["onScroll"];
  onContentLayout?: (bounds: Bounds) => void;
  onStreamOverflowChange?: (overflowing: boolean) => void;
  content: JSX.Element;
  drawerOpen: boolean;
  drawerSize: number;
  maxDrawerHeight?: number;
  onDrawerResize: (height: number) => void;
  drawer: JSX.Element;
}

/** Shared vertical split separating the scrollable translation stream from the docked dictionary drawer. */
export function QuickTranslateSplitLayout(props: QuickTranslateSplitLayoutProps) {
  const streamViewportHeight = signal(0);
  const streamContentHeight = signal(0);
  const streamOverflowing = () =>
    props.drawerOpen &&
    streamViewportHeight() > 0 &&
    streamContentHeight() > streamViewportHeight() + STREAM_OVERFLOW_TOLERANCE;

  effect(() => {
    props.onStreamOverflowChange?.(streamOverflowing());
  });

  return (
    <ResizablePanelGroup
      testID="quick-translate-split-pane"
      axis="vertical"
      class="min-h-0 flex-1"
      handleAccessibilityLabel={t("dictionary.resizeDrawer")}
      handleClass={`${
        streamOverflowing() ? "bg-ring/55" : "bg-border"
      } group-hover:bg-ring group-active:bg-primary ${motion.navigationFeedback}`}
      handleThumbClass={`h-6 w-1 rounded-full bg-muted-foreground opacity-30 group-hover:opacity-75 group-active:opacity-95 ${motion.tooltip}`}
      onResize={({ sizes }) => {
        const nextDrawerHeight = sizes[1];
        if (nextDrawerHeight !== undefined && props.drawerOpen) {
          props.onDrawerResize(Math.round(nextDrawerHeight));
        }
      }}
    >
      <ResizablePanel
        testID="quick-translate-stream-panel"
        minSize={props.drawerOpen ? MIN_STREAM_PANEL_HEIGHT : 0}
        class="min-h-0"
      >
        <Scroll
          testID={props.scrollTestID}
          class="min-h-0 flex-1"
          onLayout={({ bounds }) => streamViewportHeight.set(bounds.size.height)}
          onScroll={props.onScroll}
        >
          {/* Measure the natural content height, not the scroll viewport. */}
          <View
            class="shrink-0"
            onLayout={({ bounds }) => {
              streamContentHeight.set(bounds.size.height);
              props.onContentLayout?.(bounds);
            }}
          >
            {props.content}
          </View>
        </Scroll>
      </ResizablePanel>
      <ResizablePanel
        testID="quick-translate-dictionary-panel"
        visible={props.drawerOpen}
        fixed
        size={props.drawerSize}
        minSize={MIN_DICTIONARY_DRAWER_HEIGHT}
        maxSize={props.maxDrawerHeight ?? MAX_DICTIONARY_DRAWER_HEIGHT}
        class={
          streamOverflowing() ? "min-h-0 shadow-drawer-top dark:shadow-drawer-top-dark" : "min-h-0"
        }
      >
        {props.drawer}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
