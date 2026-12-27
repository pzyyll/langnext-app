import { expect, open, test } from "nsh/test";
import {
  clampTabScrollOffset,
  hasRightTabOverflow,
  resolveTabScrollTarget,
} from "../../../src/features/quick-translate/dictionary-source-tabs";

const APP_ENTRY = "./__tests__/dictionary-source-tabs-app.tsx";
const SCENARIO_STORAGE_KEY = "test.dictionaryTabs.scenario";

function overlapWidth(
  item: { x: number; width: number },
  viewport: { x: number; width: number },
): number {
  const left = Math.max(item.x, viewport.x);
  const right = Math.min(item.x + item.width, viewport.x + viewport.width);
  return Math.max(0, right - left);
}

function showsPreviousThird(
  previous: { x: number; width: number },
  selected: { x: number; width: number },
  viewport: { x: number; width: number },
): boolean {
  const visible = overlapWidth(previous, viewport);
  const selectedInside =
    selected.x >= viewport.x - 1 && selected.x + selected.width <= viewport.x + viewport.width + 1;
  return selectedInside && Math.abs(visible * 3 - previous.width) <= 3;
}

async function openTabs(scenario?: "many" | "two" | "resize", width?: number) {
  const storage: Record<string, string> = { "settings.language": "zh-CN" };
  if (scenario) storage[SCENARIO_STORAGE_KEY] = scenario;
  const app = await open(APP_ENTRY, {
    width: width ?? (scenario ? 340 : 560),
    height: 360,
    platform: "windows",
    storage,
  });
  await app.waitFor("id:dictionary-source-chosen");
  return app;
}

test("hasRightTabOverflow: reports right-edge overflow beyond epsilon", () => {
  expect(hasRightTabOverflow({ scrollX: 0, viewportWidth: 240, contentWidth: 240 })).toBe(false);
  expect(hasRightTabOverflow({ scrollX: 0, viewportWidth: 240, contentWidth: 241 })).toBe(false);
  expect(hasRightTabOverflow({ scrollX: 0, viewportWidth: 240, contentWidth: 400 })).toBe(true);
  expect(hasRightTabOverflow({ scrollX: 160, viewportWidth: 240, contentWidth: 400 })).toBe(false);
  expect(hasRightTabOverflow({ scrollX: 120, viewportWidth: 240, contentWidth: 400 })).toBe(true);
});

test("clampTabScrollOffset: clamps over-scrolled offsets when viewport widens", () => {
  expect(clampTabScrollOffset({ scrollX: 0, viewportWidth: 240, contentWidth: 200 })).toBe(null);
  expect(clampTabScrollOffset({ scrollX: 80, viewportWidth: 320, contentWidth: 300 })).toBe(0);
  expect(clampTabScrollOffset({ scrollX: 260, viewportWidth: 360, contentWidth: 500 })).toBe(140);
  expect(clampTabScrollOffset({ scrollX: 100, viewportWidth: 240, contentWidth: 500 })).toBe(null);
  expect(clampTabScrollOffset({ scrollX: -12, viewportWidth: 240, contentWidth: 500 })).toBe(0);
});

test("resolveTabScrollTarget: scrolls clipped or off-screen tabs clear of the right fade", () => {
  expect(
    resolveTabScrollTarget({
      tabLeft: 0,
      tabWidth: 60,
      scrollX: 0,
      viewportWidth: 240,
      contentWidth: 200,
      fadeWidth: 32,
    }),
  ).toBe(null);

  expect(
    resolveTabScrollTarget({
      tabLeft: 120,
      tabWidth: 60,
      scrollX: 80,
      viewportWidth: 240,
      contentWidth: 200,
      fadeWidth: 32,
    }),
  ).toBe(0);

  // Over-scrolled beyond new maxScroll while active tab stays inside clamped window.
  expect(
    resolveTabScrollTarget({
      tabLeft: 430,
      tabWidth: 70,
      scrollX: 260,
      viewportWidth: 360,
      contentWidth: 500,
      fadeWidth: 32,
    }),
  ).toBe(140);

  // Already cleanly inside the un-faded viewport.
  expect(
    resolveTabScrollTarget({
      tabLeft: 50,
      tabWidth: 80,
      scrollX: 0,
      viewportWidth: 240,
      contentWidth: 500,
      fadeWidth: 32,
    }),
  ).toBe(null);

  // Partially behind the right fade: leaves fadeWidth room on the right.
  expect(
    resolveTabScrollTarget({
      tabLeft: 180,
      tabWidth: 70,
      scrollX: 0,
      viewportWidth: 240,
      contentWidth: 500,
      fadeWidth: 32,
    }),
  ).toBe(42);

  // Last tab reaches contentWidth, so no right fade remains to reserve for.
  expect(
    resolveTabScrollTarget({
      tabLeft: 430,
      tabWidth: 70,
      scrollX: 0,
      viewportWidth: 240,
      contentWidth: 500,
      fadeWidth: 32,
    }),
  ).toBe(260);

  // Clipped off the left edge, with no previous tab to reveal.
  expect(
    resolveTabScrollTarget({
      tabLeft: 40,
      tabWidth: 70,
      scrollX: 120,
      viewportWidth: 240,
      contentWidth: 500,
      fadeWidth: 32,
    }),
  ).toBe(40);

  // Tab wider than viewport - fadeWidth aligns to its start.
  expect(
    resolveTabScrollTarget({
      tabLeft: 100,
      tabWidth: 230,
      scrollX: 0,
      viewportWidth: 240,
      contentWidth: 500,
      fadeWidth: 32,
    }),
  ).toBe(100);
});

test("resolveTabScrollTarget: reveals one third of the previous tab when scrolling back", () => {
  // Previous tab is 90 wide and ends at tabLeft 180, so one third is 30.
  // Target 150 leaves [150, 180) of that tab in view.
  expect(
    resolveTabScrollTarget({
      tabLeft: 180,
      tabWidth: 80,
      previousTabWidth: 90,
      scrollX: 240,
      viewportWidth: 240,
      contentWidth: 600,
      fadeWidth: 32,
    }),
  ).toBe(150);

  // Already in view: do not shift the strip just to expose the previous tab.
  expect(
    resolveTabScrollTarget({
      tabLeft: 50,
      tabWidth: 80,
      previousTabWidth: 50,
      scrollX: 0,
      viewportWidth: 240,
      contentWidth: 500,
      fadeWidth: 32,
    }),
  ).toBe(null);

  // Peek is capped so the selected tab stays clear of the right fade.
  // Room is 240 - 200 - 32 = 8, which is less than one third of 120.
  expect(
    resolveTabScrollTarget({
      tabLeft: 200,
      tabWidth: 200,
      previousTabWidth: 120,
      scrollX: 220,
      viewportWidth: 240,
      contentWidth: 700,
      fadeWidth: 32,
    }),
  ).toBe(192);

  // Not enough scroll room to hide the rest of the previous tab: stop at 0.
  expect(
    resolveTabScrollTarget({
      tabLeft: 20,
      tabWidth: 80,
      previousTabWidth: 90,
      scrollX: 80,
      viewportWidth: 240,
      contentWidth: 600,
      fadeWidth: 32,
    }),
  ).toBe(0);
});

test("dictionary source tabs: a press selects that dictionary", async () => {
  const app = await openTabs();
  expect(app.texts()).toContain("选中:牛津高阶");

  expect(app.texts()).toContain("牛津高阶的词条");

  await app.press("id:dictionary-source-tab-1");
  expect(app.texts()).toContain("选中:简明英汉字典增强版");
  const moved = app.accessibility("id:dictionary-source-tab-1");
  expect(moved?.selected).toBe(true);
  expect(app.texts()).toContain("简明英汉字典增强版的词条");

  await app.press("id:dictionary-source-tab-2");
  expect(app.texts()).toContain("选中:柯林斯高阶");
  expect(app.texts()).toContain("柯林斯高阶的词条");
  expect(app.texts()).toContain("柯林斯高阶:挂载3");
});

test("dictionary source tabs: overflowing tabs stay on one line with right fade and quick switcher", async () => {
  const app = await openTabs("many");
  await app.waitFor("id:dictionary-source-tab-5");

  const firstTab = app.layout("id:dictionary-source-tab");
  const secondTab = app.layout("id:dictionary-source-tab-1");
  const lastTab = app.layout("id:dictionary-source-tab-5");
  const rootLayout = app.layout("id:dictionary-source-root");
  const ruleLayout = app.layout("id:dictionary-source-tab-rule");
  expect(firstTab).not.toBeNull();
  expect(secondTab).not.toBeNull();
  expect(lastTab).not.toBeNull();
  expect(rootLayout).not.toBeNull();
  expect(ruleLayout).not.toBeNull();
  expect(lastTab!.y).toBe(firstTab!.y);
  // Adjacent tabs abut with zero uncovered gap so the indicator spans the full strip.
  expect(Math.abs(secondTab!.x - (firstTab!.x + firstTab!.width))).toBeLessThanOrEqual(1);
  // Bottom hairline rule spans edge-to-edge across the entire tab bar container.
  expect(ruleLayout!.x).toBe(rootLayout!.x);
  expect(ruleLayout!.width).toBe(rootLayout!.width);

  // Right fade is visible while tabs overflow to the right.
  expect(app.viewStyle("id:dictionary-source-tab-fade-right")?.opacity).toBe(1);
  expect(app.texts()).toContain("6");
  expect(app.texts()).toContain("菜单:关");

  // Open quick switcher dropdown and pick the last dictionary.
  await app.press("id:dictionary-source-tab-switcher");
  await app.waitFor("韦氏高阶");
  expect(app.texts()).toContain("菜单:开");

  await app.press("韦氏高阶");
  await app.waitFor("text:选中:韦氏高阶");
  expect(app.texts()).toContain("菜单:关");
  expect(app.texts()).toContain("韦氏高阶的词条");
  expect(app.accessibility("id:dictionary-source-tab-5")?.selected).toBe(true);

  // Selecting the last tab scrolls it into view and hides the right fade.
  const scrollLayout = app.layout("id:dictionary-source-tab-scroll");
  const scrolledLastTab = app.layout("id:dictionary-source-tab-5");
  expect(scrollLayout).not.toBeNull();
  expect(scrolledLastTab).not.toBeNull();
  expect(scrolledLastTab!.x).toBeGreaterThanOrEqual(scrollLayout!.x - 1);
  expect(scrolledLastTab!.x + scrolledLastTab!.width).toBeLessThanOrEqual(
    scrollLayout!.x + scrollLayout!.width + 1,
  );
  expect(app.viewStyle("id:dictionary-source-tab-fade-right")?.opacity).toBe(0);

  // Switch back to the first dictionary via the switcher; right fade returns.
  await app.press("id:dictionary-source-tab-switcher");
  await app.waitFor("ODE");
  await app.press("ODE");
  await app.waitFor("text:选中:ODE");
  expect(app.accessibility("id:dictionary-source-tab")?.selected).toBe(true);
  expect(app.viewStyle("id:dictionary-source-tab-fade-right")?.opacity).toBe(1);
});

test("dictionary source tabs: short tab list hides the right fade and still allows switching", async () => {
  const app = await openTabs("two");
  await app.waitFor("id:dictionary-source-tab-1");

  expect(app.viewStyle("id:dictionary-source-tab-fade-right")?.opacity).toBe(0);
  expect(app.texts()).toContain("2");

  await app.press("id:dictionary-source-tab-switcher");
  await app.waitFor("朗文");
  await app.press("朗文");
  await app.waitFor("text:选中:朗文");
  expect(app.accessibility("id:dictionary-source-tab-1")?.selected).toBe(true);
  expect(app.viewStyle("id:dictionary-source-tab-fade-right")?.opacity).toBe(0);
});

test("dictionary source tabs: widening the drawer clamps scroll back to reveal earlier tabs", async () => {
  const app = await openTabs("resize", 240);
  await app.waitFor("id:dictionary-source-tab-2");

  // Scroll to the last tab while narrow so tab 0 moves off the left edge.
  await app.press("id:dictionary-source-tab-switcher");
  await app.waitFor("简明英汉字典增强版");
  await app.press("简明英汉字典增强版");
  await app.waitFor("text:选中:简明英汉字典增强版");

  const narrowScroll = app.layout("id:dictionary-source-tab-scroll");
  const narrowFirstTab = app.layout("id:dictionary-source-tab");
  expect(narrowScroll).not.toBeNull();
  expect(narrowFirstTab).not.toBeNull();
  expect(narrowFirstTab!.x).toBeLessThan(narrowScroll!.x);

  // Widen the drawer so all 3 tabs fit: scroll must reset to 0 and reveal ODE.
  await app.setViewport(480, 360);
  await app.waitUntil(() => {
    const scroll = app.layout("id:dictionary-source-tab-scroll");
    const first = app.layout("id:dictionary-source-tab");
    return scroll !== null && first !== null && first.x >= scroll.x - 1;
  });

  const wideScroll = app.layout("id:dictionary-source-tab-scroll");
  const wideFirst = app.layout("id:dictionary-source-tab");
  const wideLast = app.layout("id:dictionary-source-tab-2");
  expect(wideScroll).not.toBeNull();
  expect(wideFirst).not.toBeNull();
  expect(wideLast).not.toBeNull();
  expect(wideFirst!.x).toBeGreaterThanOrEqual(wideScroll!.x - 1);
  expect(wideLast!.x + wideLast!.width).toBeLessThanOrEqual(wideScroll!.x + wideScroll!.width + 1);
  expect(app.viewStyle("id:dictionary-source-tab-fade-right")?.opacity).toBe(0);
});

test("dictionary source tabs: scrolling back leaves one third of the previous tab to press", async () => {
  const app = await openTabs("many", 420);
  await app.waitFor("id:dictionary-source-tab-5");

  await app.press("id:dictionary-source-tab-switcher");
  await app.waitFor("韦氏高阶");
  await app.press("韦氏高阶");
  await app.waitFor("text:选中:韦氏高阶");

  const hidden = app.layout("id:dictionary-source-tab-2");
  const hiddenScroll = app.layout("id:dictionary-source-tab-scroll");
  expect(hidden).not.toBeNull();
  expect(hiddenScroll).not.toBeNull();
  expect(hidden!.x).toBeLessThan(hiddenScroll!.x);

  await app.press("id:dictionary-source-tab-switcher");
  await app.waitFor("简明英汉字典增强版");
  await app.press("简明英汉字典增强版");
  await app.waitFor("text:选中:简明英汉字典增强版");
  await app.waitUntil(() => {
    const scroll = app.layout("id:dictionary-source-tab-scroll");
    const previous = app.layout("id:dictionary-source-tab-1");
    const selected = app.layout("id:dictionary-source-tab-2");
    return (
      scroll !== null &&
      previous !== null &&
      selected !== null &&
      showsPreviousThird(previous, selected, scroll)
    );
  });

  const scroll = app.layout("id:dictionary-source-tab-scroll")!;
  const previous = app.layout("id:dictionary-source-tab-1")!;
  await app.press("id:dictionary-source-tab-1", {
    position: {
      x: scroll.x - previous.x + previous.width / 6,
      y: previous.height / 2,
    },
  });
  await app.waitFor("text:选中:牛朗韦柯反查合集");
  await app.waitUntil(() => {
    const nextScroll = app.layout("id:dictionary-source-tab-scroll");
    const ode = app.layout("id:dictionary-source-tab");
    const selected = app.layout("id:dictionary-source-tab-1");
    return (
      nextScroll !== null &&
      ode !== null &&
      selected !== null &&
      showsPreviousThird(ode, selected, nextScroll)
    );
  });
});

test("dictionary source tabs: partial widening clamps trailing scroll without leaving a right gap", async () => {
  const app = await openTabs("many", 240);
  await app.waitFor("id:dictionary-source-tab-5");

  await app.press("id:dictionary-source-tab-switcher");
  await app.waitFor("韦氏高阶");
  await app.press("韦氏高阶");
  await app.waitFor("text:选中:韦氏高阶");

  await app.setViewport(360, 360);
  await app.waitUntil(() => {
    const scroll = app.layout("id:dictionary-source-tab-scroll");
    const last = app.layout("id:dictionary-source-tab-5");
    return (
      scroll !== null &&
      last !== null &&
      last.x + last.width >= scroll.x + scroll.width - 2 &&
      last.x + last.width <= scroll.x + scroll.width + 1
    );
  });
});
