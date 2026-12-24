import { createMotion, View, windowSize, type JSX } from "nsh";
import { motion } from "../motion";

interface PageSurfaceProps {
  testID?: string;
  /** Layout mode: `"column"` gives a single work column; `"split"` fills horizontally for master-detail pages. */
  layout?: "column" | "split";
  children?: JSX.Element;
}

const COMPACT_LAYOUT_WIDTH = 860;

/** Shared compact breakpoint used by every page header, body column, and card container. */
export const isCompactPageLayout = () => windowSize().width < COMPACT_LAYOUT_WIDTH;

export type ContentMaxWidth = "max-w-4xl" | "max-w-5xl";

/** Shared top header bar metrics across Models, Presets, and capability sections. */
export function contentHeaderClass(
  compact = isCompactPageLayout(),
  paddingOverride?: string,
  maxWidth: ContentMaxWidth = "max-w-4xl",
): string {
  const horizontalPadding = paddingOverride ?? (compact ? "px-4" : "px-6");
  return `mx-auto h-12 w-full ${maxWidth} flex-row items-center justify-between gap-3 ${horizontalPadding}`;
}

/** Shared scrolling body column metrics across Models, Document Translation, Images, Presets, and Settings. */
export function contentBodyClass(
  compact = isCompactPageLayout(),
  gap: "gap-5" | "gap-6" = "gap-5",
  maxWidth: ContentMaxWidth = "max-w-4xl",
  topInset: "under-header" | "standalone" = "under-header",
): string {
  const top = topInset === "standalone" ? (compact ? "pt-4" : "pt-5") : compact ? "pt-1" : "pt-2";
  return compact
    ? `mx-auto w-full ${maxWidth} gap-4 px-4 pb-4 ${top}`
    : `mx-auto w-full ${maxWidth} ${gap} px-6 pb-6 ${top}`;
}

/** Shared section card padding across detail pages. */
export function contentCardClass(compact = isCompactPageLayout()): string {
  return compact ? "gap-4 p-4" : "gap-5 p-6";
}

/** The one layout container every sidebar destination shares: opaque floating work sheet
 * inset inside the chrome frame with entrance fade and uniform column/split sizing. */
export function PageSurface(props: PageSurfaceProps) {
  const entrance = createMotion({ enter: motion.pageEnter });

  return (
    <View class="min-w-0 flex-1 pb-2 pr-2">
      <View
        testID={props.testID}
        class="min-w-0 flex-1 overflow-hidden rounded-2xl border border-border bg-background shadow-card dark:shadow-card-dark"
      >
        <View
          class={`min-w-0 flex-1 ${props.layout === "split" ? "flex-row" : ""}`}
          // Runtime native entrance animation fades page content without fading the opaque work-area background.
          style={entrance.style}
        >
          {props.children}
        </View>
      </View>
    </View>
  );
}
