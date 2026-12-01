import { expect, open, test } from "nsh/test";

const APP_ENTRY = "./__tests__/dictionary-source-tabs-app.tsx";

async function openTabs() {
  const app = await open(APP_ENTRY, {
    width: 560,
    height: 320,
    platform: "windows",
    storage: { "settings.language": "zh-CN" },
  });
  await app.waitFor("id:dictionary-source-chosen");
  return app;
}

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
