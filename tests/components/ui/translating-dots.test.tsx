import { expect, open, test } from "nsh/test";

const HARNESS = "./__tests__/translating-dots-harness.tsx";
const viewport = { width: 220, height: 80, platform: "windows" as const };

test("translating dots rest on the caption's low baseline", async () => {
  const app = await open(HARNESS, { ...viewport, clock: {} });
  app.clock!.pause();
  await app.waitFor("id:translating-dots");

  const label = app.layout("id:translating-label")!;
  const dots = [0, 1, 2].map((index) => app.layout(`id:translating-dots-dot-${index}`)!);
  const labelCenter = label.y + label.height / 2;

  // The dots are not vertically centred: their bottoms sit 1px above the line bottom.
  for (const dot of dots) {
    expect(dot.y + dot.height).toBe(label.y + label.height - 1);
    expect(dot.y + dot.height / 2 - labelCenter).toBeGreaterThan(4);
  }
  expect(dots[1]!.x - dots[0]!.x).toBe(dots[0]!.width + 2);
  expect(dots[2]!.x - dots[1]!.x).toBe(dots[0]!.width + 2);
  expect(app.texts()).toContain("正在翻译");
  expect(app.shows("id:translating-dots")).toBe(true);
});
