import {
  cleanup,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  untracked,
  type JSX,
} from "nsh";
import { Progress as BaseProgress } from "nsh/base";
import { motion } from "../motion";

export function Progress(props: {
  testID?: string;
  value?: number;
  indeterminate?: boolean;
  size?: "sm" | "md";
  accessibilityLabel?: string | null;
  children?: JSX.Element;
}) {
  const trackWidth = signal(0);
  const translateX = createAnimatedValue(0);

  effect(() => {
    const active = Boolean(props.indeterminate);
    const reduced = reduceMotion();
    const width = trackWidth();
    if (!active || reduced || width <= 0) {
      untracked(() => translateX.set(0));
      return;
    }
    const barWidth = width * motion.progressIndeterminate.indicatorWidthRatio;
    void translateX.keyframes([-barWidth, width], {
      duration: motion.progressIndeterminate.duration,
      easing: motion.progressIndeterminate.easing,
      iterations: "infinite",
    });
    cleanup(() => {
      void translateX.stop();
    });
  });

  return (
    <BaseProgress
      testID={props.testID}
      value={props.value ?? 0}
      indeterminate={props.indeterminate}
      accessibilityLabel={props.accessibilityLabel}
      onLayout={({ bounds }) => trackWidth.set(bounds.size.width)}
      class="w-full gap-1.5"
      trackClass={`${props.size === "sm" ? "h-1.5" : "h-2"} w-full overflow-hidden rounded-full bg-border`}
      indicatorClass={`h-full rounded-full bg-primary ${props.indeterminate ? "w-1/3 motion-reduce:opacity-70" : motion.progressValue}`}
      // Runtime animated value drives native UI-thread indeterminate sweep; rests at 0 when determinate or reduced-motion.
      indicatorStyle={{ transform: [{ translateX }] }}
    >
      {props.children}
    </BaseProgress>
  );
}
