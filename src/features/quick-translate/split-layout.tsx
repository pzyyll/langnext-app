import { Scroll, View, type Bounds, type JSX, type ScrollProps } from "nsh";
import { t } from "nsh/i18n";
import { ResizablePanel, ResizablePanelGroup } from "../../components/ui/resizable";

export const MIN_STREAM_PANEL_WIDTH = 260;
export const MIN_DICTIONARY_ASIDE_WIDTH = 240;
export const DEFAULT_DICTIONARY_ASIDE_WIDTH = 340;
export const MAX_DICTIONARY_ASIDE_WIDTH = 560;
export const MIN_DICTIONARY_ASIDE_HEIGHT = 88;
export const MAX_DICTIONARY_ASIDE_HEIGHT = 480;

export interface EffectiveAsideWidthOptions {
  preferredWidth: number | null;
  screenMaxWidth?: number;
}

/** Resolves the aside width and max drag bound against screen budget and user preference. */
export function resolveEffectiveAsideWidth(options: EffectiveAsideWidthOptions): {
  width: number;
  maxWidth: number;
} {
  const maxWidth = Math.round(
    Math.max(
      MIN_DICTIONARY_ASIDE_WIDTH,
      Math.min(MAX_DICTIONARY_ASIDE_WIDTH, options.screenMaxWidth ?? MAX_DICTIONARY_ASIDE_WIDTH),
    ),
  );
  const target = options.preferredWidth ?? DEFAULT_DICTIONARY_ASIDE_WIDTH;
  const width = Math.round(Math.max(MIN_DICTIONARY_ASIDE_WIDTH, Math.min(maxWidth, target)));
  return { width, maxWidth };
}

export interface AsideFitHeightOptions {
  naturalHeight: number;
  screenMaxHeight?: number;
}

/** Caps the dictionary aside's height contribution against the display work area and max cap. */
export function resolveAsideFitHeight(options: AsideFitHeightOptions): number {
  const maxHeight = Math.round(
    Math.max(
      MIN_DICTIONARY_ASIDE_HEIGHT,
      Math.min(MAX_DICTIONARY_ASIDE_HEIGHT, options.screenMaxHeight ?? MAX_DICTIONARY_ASIDE_HEIGHT),
    ),
  );
  return Math.round(
    Math.max(MIN_DICTIONARY_ASIDE_HEIGHT, Math.min(maxHeight, options.naturalHeight)),
  );
}

/** Which body the drawer currently shows. */
export type DrawerBodyMode = "summary" | "full";

export interface DrawerNaturalHeightOptions {
  mode: DrawerBodyMode;
  /** Measured body height of the summary entry. */
  summaryBodyHeight: number;
  /** Measured content height of the active full entry, or null before its first report. */
  fullEntryBodyHeight: number | null;
  /** Drawer header and source/tab bar that surround the body. */
  controlsHeight: number;
}

/**
 * Natural drawer height for the active body. A full entry uses its own measured
 * content height once reported; until then it keeps the summary's height, so the
 * aside does not jump before the document is ready.
 */
export function resolveDrawerNaturalHeight(options: DrawerNaturalHeightOptions): number {
  const body =
    options.mode === "full"
      ? (options.fullEntryBodyHeight ?? options.summaryBodyHeight)
      : options.summaryBodyHeight;
  return Math.max(MIN_DICTIONARY_ASIDE_HEIGHT, Math.ceil(options.controlsHeight + body));
}

export interface QuickTranslateSplitLayoutProps {
  scrollTestID: string;
  onScroll?: ScrollProps["onScroll"];
  onContentLayout?: (bounds: Bounds) => void;
  content: JSX.Element;
  drawerOpen: boolean;
  drawerWidth: number;
  maxDrawerWidth?: number;
  onDrawerResize: (width: number) => void;
  drawer: JSX.Element;
}

/** Horizontal split with the translation stream on the left and a resizable dictionary aside on the right. */
export function QuickTranslateSplitLayout(props: QuickTranslateSplitLayoutProps) {
  return (
    <ResizablePanelGroup
      testID="quick-translate-split-layout"
      axis="horizontal"
      handleAccessibilityLabel={t("dictionary.resizeDrawer")}
      class="min-h-0"
      onResize={({ sizes }) => {
        if (!props.drawerOpen || sizes.length < 2) return;
        const nextAside = sizes[1];
        if (nextAside !== undefined) props.onDrawerResize(Math.round(nextAside));
      }}
    >
      <ResizablePanel
        testID="quick-translate-stream-panel"
        minSize={MIN_STREAM_PANEL_WIDTH}
        class="min-h-0 flex-col"
      >
        <Scroll testID={props.scrollTestID} class="min-h-0 flex-1" onScroll={props.onScroll}>
          {/* Measure the natural content height, not the scroll viewport. */}
          <View
            class="shrink-0"
            onLayout={({ bounds }) => {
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
        size={props.drawerWidth}
        minSize={MIN_DICTIONARY_ASIDE_WIDTH}
        maxSize={props.maxDrawerWidth ?? MAX_DICTIONARY_ASIDE_WIDTH}
        class="min-h-0 flex-col"
      >
        <If when={props.drawerOpen}>{props.drawer}</If>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
