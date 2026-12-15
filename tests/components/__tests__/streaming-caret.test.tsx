import { expect, open, test } from "nsh/test";

const HARNESS = "./streaming-caret-harness.tsx";
const GLYPHS = "0123456789ABCDEF#$%&@";

test("streaming markdown: the block cursor blinks between a block and a glyph, then leaves", async () => {
  const app = await open(HARNESS, {
    width: 420,
    height: 260,
    platform: "windows" as const,
    colorScheme: "light" as const,
    clock: {},
  });
  await app.waitFor("id:streaming-output");

  const seen = new Set<"block" | "glyph">();
  for (let step = 0; step < 8; step++) {
    await app.wait(450);
    const texts = app.texts();
    const caret = app.viewStyle("id:streaming-caret");
    if (texts.includes("\u2588")) {
      // The block frame is the glyph alone, with no background of its own.
      seen.add("block");
      expect(caret?.backgroundColor ?? null).toBeNull();
    } else if (texts.some((text) => text.length === 1 && GLYPHS.includes(text))) {
      // The glyph frame is inverted: the foreground fills the cell behind it.
      seen.add("glyph");
      expect(caret?.backgroundColor).toBeTruthy();
    }
  }
  expect(seen.has("block")).toBe(true);
  expect(seen.has("glyph")).toBe(true);

  await app.press("id:harness-toggle-streaming");
  await app.wait(1000);
  expect(app.texts()).not.toContain("\u2588");
});
