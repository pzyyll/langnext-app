import { expect, open, test } from "nsh/test";
import { hasRightTabOverflow, resolveTabScrollTarget } from "./dictionary-source-tabs";

const APP_ENTRY = "./__tests__/dictionary-source-tabs-app.tsx";
const SCENARIO_STORAGE_KEY = "test.dictionaryTabs.scenario";

async function openTabs(scenario?: "many" | "two") {
  const storage: Record<string, string> = { "settings.language": "zh-CN" };
  if (scenario) storage[SCENARIO_STORAGE_KEY] = scenario;
  const app = await open(APP_ENTRY, {
    width: scenario ? 360 : 560,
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

  // Clipped off the left edge.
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
  const lastTab = app.layout("id:dictionary-source-tab-5");
  expect(firstTab).not.toBeNull();
  expect(lastTab).not.toBeNull();
  expect(lastTab!.y).toBe(firstTab!.y);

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
