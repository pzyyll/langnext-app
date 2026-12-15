import { expect, open, test } from "nsh/test";

const APP_ENTRY = "./__tests__/dictionary-multi-drawer-app.tsx";

test("dictionary drawer: pressing a dictionary tab switches to it", async () => {
  const app = await open(APP_ENTRY, {
    width: 720,
    height: 760,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.waitFor("id:multi-drawer-status");
  await app.waitFor("id:quick-translate-dictionary-drawer-source-1");

  expect(app.texts().join(" ")).toContain("a style sheet language");

  await app.press("id:quick-translate-dictionary-drawer-source-1");

  const shown = app.texts().join(" ");
  expect(shown).toContain("This line should appear red");
  expect(shown).not.toContain("a style sheet language");
});

test("dictionary drawer: error notices render below source tabs and dismiss cleanly", async () => {
  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  for (const theme of ["light", "dark"] as const) {
    const app = await open(APP_ENTRY, {
      width: 420,
      height: 540,
      platform: "windows",
      storage: { "settings.language": "zh-CN", "settings.appearance": theme },
    });
    await app.waitFor("id:multi-drawer-status");
    await app.waitFor("id:quick-translate-dictionary-drawer-source-1");

    await app.press("id:multi-drawer-trigger-anki-error");
    await app.waitFor("id:quick-translate-dictionary-drawer-anki-status");

    const header = app.layout("id:quick-translate-dictionary-drawer-header")!;
    const tab = app.layout("id:quick-translate-dictionary-drawer-source")!;
    const notice = app.layout("id:quick-translate-dictionary-drawer-anki-status")!;
    const scroll = app.layout("id:quick-translate-dictionary-drawer-scroll")!;

    expect(tab.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
    expect(notice.y).toBeGreaterThanOrEqual(tab.y + tab.height);
    expect(scroll.y).toBeGreaterThanOrEqual(notice.y + notice.height);

    if (screenshotDir) {
      await app.screenshot(`${screenshotDir}/dictionary-notice-${theme}.png`);
    }

    await app.press("id:quick-translate-dictionary-drawer-anki-status-dismiss");
    expect(app.shows("id:quick-translate-dictionary-drawer-anki-status")).toBe(false);

    await app.press("id:multi-drawer-trigger-speech-error");
    await app.waitFor("id:quick-translate-dictionary-drawer-speak-error");
    const speechNotice = app.layout("id:quick-translate-dictionary-drawer-speak-error")!;
    expect(speechNotice.y).toBeGreaterThanOrEqual(tab.y + tab.height);

    await app.press("id:quick-translate-dictionary-drawer-speak-error-dismiss");
    expect(app.shows("id:quick-translate-dictionary-drawer-speak-error")).toBe(false);
  }
});
