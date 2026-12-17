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

test("screen selection: a drag on a display left of the primary reports screen coordinates", async () => {
  const app = await open("./__tests__/selection-multi-display-app.tsx", {
    width: 480,
    height: 140,
    platform: "macos",
  });

  // The left display starts at a negative origin, so its surface's own points do not
  // start at zero: the confirmed rectangle has to add that origin back.
  await app.drag("id:screen-selection-surface-left", { x: 100, y: 50 });
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("confirm:")));
  const answer = app.texts().find((line) => line.startsWith("confirm:"))!;
  const [x, y, width, height] = answer.slice("confirm:".length).split(",").map(Number);
  expect(width).toBeGreaterThan(0);
  expect(height).toBeGreaterThan(0);
  // The rectangle carries the left display's negative origin, unlike a drag on the
  // primary, whose origin is zero.
  expect(x).toBeLessThan(0);
  expect(x).toBeGreaterThanOrEqual(-1600);
  expect(y).toBeGreaterThanOrEqual(-200);
});

test("screen selection: a reverse drag confirms a positive rectangle", async () => {
  const app = await open(HARNESS, { width: 480, height: 140, platform: "macos" });
  await app.waitFor("id:selection-display");
  const display =
    app
      .texts()
      .find((line) => line.startsWith("display:"))
      ?.slice("display:".length) ?? "";

  await app.drag(`id:screen-selection-surface-${display}`, { x: -100, y: -50 });
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("confirm:")));
  const answer = app.texts().find((line) => line.startsWith("confirm:"))!;
  const [, , width, height] = answer.slice("confirm:".length).split(",").map(Number);
  expect(width).toBeGreaterThan(0);
  expect(height).toBeGreaterThan(0);
});
