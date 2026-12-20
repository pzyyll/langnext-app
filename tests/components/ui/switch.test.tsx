import { expect, open, test } from "nsh/test";

test("a long switch label wraps inside the row instead of overflowing", async () => {
  const app = await open("./__tests__/switch-layout-harness.tsx", { width: 360, height: 240 });
  const longLabel = app.layout("id:switch-long-label")!;
  const shortLabel = app.layout("id:switch-short-label")!;
  const control = app.layout("id:switch-long")!;

  expect(longLabel.height).toBeGreaterThan(shortLabel.height);
  expect(longLabel.x).toBeGreaterThanOrEqual(control.x);
  expect(longLabel.y).toBeGreaterThanOrEqual(control.y);
  expect(longLabel.x + longLabel.width).toBeLessThanOrEqual(control.x + control.width);
  expect(longLabel.y + longLabel.height).toBeLessThanOrEqual(control.y + control.height);
  app.dispose();
});

test("a long switch label stays contained at a larger text size", async () => {
  const app = await open("./__tests__/switch-layout-harness.tsx", {
    width: 360,
    height: 400,
    fontScale: 1.5,
  });
  const longLabel = app.layout("id:switch-long-label")!;
  const shortLabel = app.layout("id:switch-short-label")!;
  const control = app.layout("id:switch-long")!;

  expect(longLabel.height).toBeGreaterThan(shortLabel.height);
  expect(longLabel.x).toBeGreaterThanOrEqual(control.x);
  expect(longLabel.y).toBeGreaterThanOrEqual(control.y);
  expect(longLabel.x + longLabel.width).toBeLessThanOrEqual(control.x + control.width);
  expect(longLabel.y + longLabel.height).toBeLessThanOrEqual(control.y + control.height);
  app.dispose();
});

test("an inline switch keeps its label and natural width in a row", async () => {
  const app = await open("./__tests__/switch-layout-harness.tsx", { width: 360, height: 320 });
  const row = app.layout("id:switch-inline-row")!;
  const control = app.layout("id:switch-inline")!;
  const label = app.layout("id:switch-inline-label")!;

  expect(control.width).toBeGreaterThan(0);
  expect(control.width).toBeLessThan(row.width - 30);
  expect(label.width).toBeGreaterThan(20);
  expect(control.x).toBeGreaterThan(row.x);
  expect(control.x + control.width).toBeLessThanOrEqual(row.x + row.width);
  app.dispose();
});
