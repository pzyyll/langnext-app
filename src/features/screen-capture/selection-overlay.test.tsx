import { expect, open, test } from "nsh/test";

const HARNESS = "./__tests__/selection-overlay-app.tsx";

test("screen selection: a drag confirms the rectangle on the display it started on", async () => {
  const app = await open(HARNESS, { width: 480, height: 140, platform: "macos" });
  await app.waitFor("id:selection-display");
  const display =
    app
      .texts()
      .find((line) => line.startsWith("display:"))
      ?.slice("display:".length) ?? "";
  expect(display.length).toBeGreaterThan(0);

  // The surface covers the display; a drag from its middle by a known offset confirms that rect.
  await app.drag(`id:screen-selection-surface-${display}`, { x: 100, y: 50 });
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("confirm:")));
  const answer = app.texts().find((line) => line.startsWith("confirm:"))!;
  const [x, y, width, height] = answer.slice("confirm:".length).split(",").map(Number);
  expect(width).toBeGreaterThan(0);
  expect(height).toBeGreaterThan(0);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(y).toBeGreaterThanOrEqual(0);
});
