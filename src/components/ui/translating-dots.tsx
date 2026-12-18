import {
  cleanup,
  createAnimatedValue,
  effect,
  fontScale,
  reduceMotion,
  untracked,
  View,
} from "nsh";
import { motion } from "../motion";

const DOT_COUNT = 3;
const DOT_SIZE = 4;
const DOT_GAP = 2;
const LABEL_GAP = 2;
const LINE_HEIGHT = 16;
const BASELINE_INSET = 1;

/** Three low-baseline dots that ripple while a pending translation waits for its first token. */
export function TranslatingDots(props: { testID?: string }) {
  const groupLift = createAnimatedValue(0);
  const lifts = Array.from({ length: DOT_COUNT }, () => createAnimatedValue(0));

  effect(() => {
    const timing = motion.translatingDots;
    if (reduceMotion()) {
      untracked(() => {
        groupLift.set(0);
        for (const lift of lifts) lift.set(0);
      });
      return;
    }

    const scale = fontScale();
    void groupLift.keyframes(
      [
        { offset: 0, value: 0 },
        { offset: 0.3, value: -timing.groupLift * scale },
        { offset: 0.6, value: 0 },
        { offset: 1, value: 0 },
      ],
      { duration: timing.duration, easing: timing.easing, iterations: "infinite" },
    );
    lifts.forEach((lift, index) => {
      void lift.keyframes(
        [
          { offset: 0, value: 0 },
          { offset: 0.18, value: -timing.dotLift * scale },
          { offset: 0.36, value: 0 },
          { offset: 1, value: 0 },
        ],
        {
          duration: timing.duration,
          delay: index * timing.staggerMs,
          easing: timing.easing,
          iterations: "infinite",
        },
      );
    });

    cleanup(() => {
      void groupLift.stop();
      for (const lift of lifts) void lift.stop();
    });
  });

  return (
    <View
      testID={props.testID}
      accessibilityElementsHidden={true}
      class="flex-row items-end"
      // Runtime geometry: dots follow the caption's text scale, and lifts come from the native animation.
      style={{
        height: LINE_HEIGHT * fontScale(),
        gap: DOT_GAP * fontScale(),
        paddingBottom: BASELINE_INSET * fontScale(),
        paddingLeft: LABEL_GAP * fontScale(),
        translate: [0, groupLift],
      }}
    >
      {lifts.map((lift, index) => (
        <View
          testID={props.testID ? `${props.testID}-dot-${index}` : undefined}
          class="shrink-0 rounded-full bg-muted-foreground"
          style={{
            width: DOT_SIZE * fontScale(),
            height: DOT_SIZE * fontScale(),
            translate: [0, lift],
          }}
        />
      ))}
    </View>
  );
}
