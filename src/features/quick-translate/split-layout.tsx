import {
  cleanup,
  createAnimatedValue,
  effect,
  Scroll,
  signal,
  View,
  type Bounds,
  type JSX,
  type KeyEvent,
  type PanEvent,
  type ScrollProps,
} from "nsh";
import { t } from "nsh/i18n";
import { motion } from "../../components/motion";

export const MIN_STREAM_PANEL_HEIGHT = 96;
export const MIN_DICTIONARY_DRAWER_HEIGHT = 88;
export const DEFAULT_DICTIONARY_DRAWER_HEIGHT = 212;
export const MAX_DICTIONARY_DRAWER_HEIGHT = 480;
export const BOTTOM_RESIZE_HANDLE_HEIGHT = 8;
const STREAM_OVERFLOW_TOLERANCE = 2;
const KEYBOARD_RESIZE_STEP = 24;

/**
 * A height that moved by less than this is layout jitter, not a size the user
 * asked for. The drawer reports its natural height and the popup fits to it, so
 * an unguarded 1px wobble makes both chase each other every frame.
 */
export const HEIGHT_JITTER_PX = 2;

/** Whether `next` is a real change from `previous`, rather than jitter. */
export function heightChanged(previous: number | null, next: number): boolean {
  return previous === null || Math.abs(next - previous) >= HEIGHT_JITTER_PX;
}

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

/** Which body the drawer currently shows. */
export type DrawerBodyMode = "summary" | "full";

export interface DrawerNaturalHeightOptions {
  mode: DrawerBodyMode;
  /** Measured body height of the summary entry. */
  summaryBodyHeight: number;
  /** Measured content height of the active full entry, or null before its first report. */
  fullEntryBodyHeight: number | null;
  /** Drawer header, handle, and border that surround the body. */
  controlsHeight: number;
}

/**
 * Natural drawer height for the active body. A full entry uses its own measured
 * content height once reported; until then it keeps the summary's height, so the
 * drawer does not jump before the document is ready.
 */
export function resolveDrawerNaturalHeight(options: DrawerNaturalHeightOptions): number {
  const body =
    options.mode === "full"
      ? (options.fullEntryBodyHeight ?? options.summaryBodyHeight)
      : options.summaryBodyHeight;
  return Math.max(MIN_DICTIONARY_DRAWER_HEIGHT, Math.ceil(options.controlsHeight + body));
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
  preferredHeight?: number | null;
  windowOriginY?: () => number;
  onDrawerResize: (height: number | null) => void;
  drawer: JSX.Element;
}

/** Shared vertical layout with a bottom-edge resize handle that anchors the top stream while growing downward. */
export function QuickTranslateSplitLayout(props: QuickTranslateSplitLayoutProps) {
  const streamViewportHeight = signal(0);
  const streamContentHeight = signal(0);
  const dragging = signal(false);
  const dragOffset = createAnimatedValue(0);
  let dragFrame = 0;
  let activeDrag: {
    startSize: number;
    startPreferred: number | null;
    startWinOriginY: number;
    lastCommitted: number;
  } | null = null;

  const streamOverflowing = () =>
    props.drawerOpen &&
    streamViewportHeight() > 0 &&
    streamContentHeight() > streamViewportHeight() + STREAM_OVERFLOW_TOLERANCE;

  effect(() => {
    props.onStreamOverflowChange?.(streamOverflowing());
  });

  const clampDrawerHeight = (raw: number) =>
    Math.round(
      Math.max(
        MIN_DICTIONARY_DRAWER_HEIGHT,
        Math.min(props.maxDrawerHeight ?? MAX_DICTIONARY_DRAWER_HEIGHT, raw),
      ),
    );

  const stopDragLoop = () => {
    if (dragFrame !== 0) {
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
    }
  };

  cleanup(() => {
    activeDrag = null;
    stopDragLoop();
  });

  const sampleDragOffset = () => {
    const drag = activeDrag;
    if (!drag) return;
    void dragOffset.getValue().then((dy) => {
      const current = activeDrag;
      if (!current || current !== drag) return;
      const originShiftY =
        (props.windowOriginY?.() ?? current.startWinOriginY) - current.startWinOriginY;
      const trueDy = dy + originShiftY;
      if (Math.abs(trueDy) < 1 && current.startPreferred === null) return;
      const nextHeight = clampDrawerHeight(current.startSize + trueDy);
      if (nextHeight !== current.lastCommitted) {
        current.lastCommitted = nextHeight;
        props.onDrawerResize(nextHeight);
      }
    });
    dragFrame = requestAnimationFrame(sampleDragOffset);
  };

  const handleResizeStart = () => {
    stopDragLoop();
    activeDrag = {
      startSize: props.drawerSize,
      startPreferred: props.preferredHeight ?? null,
      startWinOriginY: props.windowOriginY?.() ?? 0,
      lastCommitted: props.drawerSize,
    };
    dragging.set(true);
    sampleDragOffset();
  };

  const handleResizeEnd = (event: PanEvent) => {
    stopDragLoop();
    const drag = activeDrag;
    activeDrag = null;
    dragging.set(false);
    dragOffset.set(0);
    if (!drag) return;
    if (event.cancelled) {
      props.onDrawerResize(drag.startPreferred);
      return;
    }
    const rawDy = event.value?.y ?? event.translation.y;
    const originShiftY = (props.windowOriginY?.() ?? drag.startWinOriginY) - drag.startWinOriginY;
    const trueDy = rawDy + originShiftY;
    if (Math.abs(trueDy) < 1 && drag.startPreferred === null) return;
    props.onDrawerResize(clampDrawerHeight(drag.startSize + trueDy));
  };

  const handleResizeKeyDown = (event: KeyEvent) => {
    if (!props.drawerOpen) return;
    const delta =
      event.key === "ArrowDown"
        ? KEYBOARD_RESIZE_STEP
        : event.key === "ArrowUp"
          ? -KEYBOARD_RESIZE_STEP
          : 0;
    if (delta === 0) return;
    props.onDrawerResize(clampDrawerHeight(props.drawerSize + delta));
  };

  return (
    <>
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
      <If when={props.drawerOpen}>
        <View
          testID="quick-translate-dictionary-panel"
          class={
            streamOverflowing()
              ? "shrink-0 shadow-drawer-top dark:shadow-drawer-top-dark"
              : "shrink-0"
          }
          // Runtime height follows bottom-edge drag and entry convergence without moving the top stream.
          style={{ height: props.drawerSize }}
        >
          {props.drawer}
          <View
            testID="quick-translate-dictionary-resize-handle"
            focusable
            role="adjustable"
            accessibilityLabel={t("dictionary.resizeDrawer")}
            accessibilityValue={{
              min: MIN_DICTIONARY_DRAWER_HEIGHT,
              max: props.maxDrawerHeight ?? MAX_DICTIONARY_DRAWER_HEIGHT,
              now: props.drawerSize,
            }}
            hitSlop={{ top: 4, bottom: 4 }}
            pan={{ y: dragOffset }}
            onPanStart={() => handleResizeStart()}
            onPanEnd={(event) => handleResizeEnd(event)}
            onKeyDown={(event) => handleResizeKeyDown(event)}
            class={`group h-2 shrink-0 items-center justify-center border-b border-border/70 bg-surface-subtle ${motion.navigationFeedback}`}
            // Vertical resize cursor uses host view style directly.
            style={{ cursor: "ns-resize" }}
          >
            <View
              class={`h-1 w-6 rounded-full ${motion.tooltip} ${
                dragging()
                  ? "bg-primary opacity-95"
                  : "bg-muted-foreground opacity-35 group-hover:opacity-75"
              }`}
            />
          </View>
        </View>
      </If>
    </>
  );
}
