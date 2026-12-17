import { Text, cleanup, effect, reduceMotion, signal } from "nsh";
import { motion } from "../motion";

const BLOCK = "\u2588";
const GLYPHS = "0123456789ABCDEF#$%&@";

const frame = signal(0);
let timer: ReturnType<typeof setInterval> | null = null;
let mounted = 0;

/**
 * The terminal block cursor of a streaming reply: a solid block, then an
 * inverted glyph, so the reply reads as being typed. The frame lives outside
 * the element, as `TextView` makes the block being written again on every
 * token; reduced motion leaves the block resting.
 */
export function StreamingCaret() {
  effect(() => {
    if (reduceMotion()) return;
    mounted += 1;
    timer ??= setInterval(() => {
      frame.update((value) => (value + 1) % 1_000_000);
    }, motion.streamingCaret.interval);
    cleanup(() => {
      mounted -= 1;
      if (mounted === 0 && timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    });
  });

  const block = () => reduceMotion() || frame() % 2 === 0;
  return (
    <Text
      testID="streaming-caret"
      accessibilityElementsHidden={true}
      class={
        block()
          ? "select-none font-mono text-foreground"
          : "select-none font-mono bg-foreground text-background"
      }
    >
      {block() ? BLOCK : GLYPHS[(frame() * 7 + 3) % GLYPHS.length]}
    </Text>
  );
}
