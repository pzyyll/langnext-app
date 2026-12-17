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

/** Shared top header bar metrics across Models, Document Translation, Presets, and Settings. */
export function contentHeaderClass(
  compact = isCompactPageLayout(),
  paddingOverride?: string,
  maxWidth: ContentMaxWidth = "max-w-4xl",
): string {
  const horizontalPadding = paddingOverride ?? (compact ? "px-4" : "px-6");
  return `mx-auto h-14 w-full ${maxWidth} flex-row items-center justify-between gap-3 ${horizontalPadding}`;
}

/** Shared scrolling body column metrics across Models, Document Translation, Presets, and Settings. */
export function contentBodyClass(
  compact = isCompactPageLayout(),
  gap: "gap-5" | "gap-6" = "gap-5",
  maxWidth: ContentMaxWidth = "max-w-4xl",
): string {
  return compact
    ? `mx-auto w-full ${maxWidth} gap-4 px-4 pb-4 pt-1`
    : `mx-auto w-full ${maxWidth} ${gap} px-6 pb-6 pt-2`;
}

/** Shared section card padding across detail pages. */
export function contentCardClass(compact = isCompactPageLayout()): string {
  return compact ? "gap-4 p-4" : "gap-5 p-6";
}

/** The one layout container every sidebar destination shares: opaque work surface with rounded
 * corners, entrance fade, and uniform column/split sizing so switching tabs never shifts edges. */
export function PageSurface(props: PageSurfaceProps) {
  const entrance = createMotion({ enter: motion.pageEnter });

  return (
    <View testID={props.testID} class="min-w-0 flex-1 overflow-hidden rounded-xl bg-background">
      <View
        class={`min-w-0 flex-1 ${props.layout === "split" ? "flex-row" : ""}`}
        // Runtime native entrance animation fades page content without fading the opaque work-area background.
        style={entrance.style}
      >
        {props.children}
      </View>
    </View>
  );
}
