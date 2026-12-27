import type { MotionSpec } from "nsh";
import type { ToastMotion } from "nsh/base";

/** Shared native motion for navigation, controls, and overlays. Honors reduced motion. */
export const motion = {
  dictionaryDrawerMs: 180,
  navigationFeedback: "transition-colors duration-150 ease-out motion-reduce:duration-0",
  navigationIndicator: { duration: 240, easing: "easeInOut" as const },
  pressScale:
    "transition duration-150 ease-out active:scale-95 motion-reduce:duration-0 motion-reduce:scale-100",
  switchThumb: "transition-transform duration-150 ease-out motion-reduce:duration-0",
  reorderSettle: { duration: 180, easing: "easeOut" as const },
  disclosureIcon: "transition-transform duration-150 ease-out motion-reduce:duration-0",
  tooltip: "transition-opacity duration-150 ease-out motion-reduce:duration-0",
  avatarImage: "transition-opacity duration-150 ease-out motion-reduce:duration-0",
  popup: "transition duration-150 ease-out motion-reduce:duration-0",
  popupHidden: "opacity-0 -translate-y-1 motion-reduce:translate-y-0",
  popupEnter: {
    keyframes: { opacity: [0, 1], translateY: [-4, 0] },
    duration: 150,
    easing: "easeOut",
  } satisfies MotionSpec,
  aboutDialog: "fade" as const,
  dialogAnimation: "fade" as const,
  toastTransition: "transition duration-200 ease-out motion-reduce:duration-0",
  toastHidden: "opacity-0 translate-y-2 motion-reduce:translate-y-0",
  toastStack: {
    duration: 220,
    exitDuration: 180,
    expandedGap: 8,
    collapsedVisible: 3,
  } satisfies ToastMotion,
  pageEnter: {
    keyframes: { opacity: [0, 1] },
    duration: 200,
    easing: "easeOut",
  } satisfies MotionSpec,
  skeletonPulse: {
    duration: 1300,
    easing: "easeInOut" as const,
    minOpacity: 0.45,
    maxOpacity: 1,
    reducedOpacity: 0.7,
  },
  skeletonStaggerMs: 180,
  statusPulse: {
    duration: 1300,
    easing: "easeInOut" as const,
    minOpacity: 0.45,
    maxOpacity: 1,
    reducedOpacity: 1,
  },
  translatingDots: {
    duration: 1200,
    staggerMs: 100,
    dotLift: 4,
    groupLift: 2.5,
    easing: "easeInOut" as const,
  },
  /** How long one frame of a streaming reply's block cursor shows (an interval, not a transition). */
  streamingCaret: {
    interval: 420,
  },
  progressIndeterminate: {
    duration: 1400,
    easing: "easeInOut" as const,
    indicatorWidthRatio: 1 / 3,
  },
  progressValue: "transition-all duration-200 ease-out motion-reduce:duration-0",
  timelineStripeSweep: {
    duration: 900,
    easing: "linear" as const,
  },
  shimmerSweep: {
    speed: 0.55,
  },
};
