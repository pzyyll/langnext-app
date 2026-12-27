import { expect, open, test } from "nsh/test";
import { resolveFullEntryAvailability } from "../../../src/features/quick-translate/dictionary-full-entry-policy";

const APP_ENTRY = "./__tests__/dictionary-full-entry-app.tsx";
const VIEWPORT = { width: 900, height: 900 };

async function openDrawer(fullEntry: boolean, platformName: "windows" | "ios" = "windows") {
  const app = await open(APP_ENTRY, {
    ...VIEWPORT,
    platform: platformName,
    storage: { "settings.language": "en", "__test.fullEntry": fullEntry ? "1" : "0" },
  });
  await app.waitFor("id:drawer-test-ready");
  await app.waitFor("id:quick-translate-dictionary-drawer");
  return app;
}

test("full entry: the action stays hidden while JavaScript is unapproved", async () => {
  const local = await openDrawer(true);
  expect(local.shows("id:quick-translate-dictionary-drawer-open-full-entry")).toBe(false);
  expect(local.shows("id:quick-translate-dictionary-full-entry-notice")).toBe(false);
  expect(local.shows("id:quick-translate-dictionary-drawer-entry")).toBe(true);
  expect(local.shows("id:quick-translate-dictionary-drawer-notes")).toBe(true);
  const texts = local.texts().join(" ");
  expect(texts).toContain("-K3");
  expect(texts).toContain("(中高 2238/2319)");
  expect(texts).toContain("CSS defines the presentation.");
  expect(texts).toContain("CSS 定义呈现方式。");

  const remote = await openDrawer(false);
  expect(remote.shows("id:quick-translate-dictionary-drawer-open-full-entry")).toBe(false);
});

test("full entry: platform qualification precedes runtime WebView support", () => {
  expect(resolveFullEntryAvailability("windows", true)).toBe("available");
  expect(resolveFullEntryAvailability("windows", false)).toBe("unapproved");
  expect(resolveFullEntryAvailability("macos", true)).toBe("available");
  expect(resolveFullEntryAvailability("macos", false)).toBe("unapproved");
  expect(resolveFullEntryAvailability("ios", true)).toBe("platform");
  expect(resolveFullEntryAvailability("linux", true)).toBe("platform");
  expect(resolveFullEntryAvailability("web", true)).toBe("platform");
});

test("full entry: an unqualified platform keeps the summary without an action", async () => {
  const app = await openDrawer(true, "ios");
  expect(app.shows("id:quick-translate-dictionary-drawer-open-full-entry")).toBe(false);
  expect(app.shows("id:quick-translate-dictionary-full-entry-notice")).toBe(false);
  expect(app.shows("id:quick-translate-dictionary-drawer-entry")).toBe(true);
  expect(app.texts()).not.toContain("This entry cannot be shown.");
});

test("full entry: dark mode keeps the drawer entry on the light surface", async () => {
  const app = await open("./__tests__/dictionary-notice-stability-app.tsx", {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.appearance": "dark" },
  });
  await app.waitFor("id:full-entry-render-count");
  expect(app.texts()).toContain("Light entry");
});

test("full entry: loading stays visible until the drawer document reports its height", async () => {
  const app = await open("./__tests__/dictionary-notice-stability-app.tsx", {
    ...VIEWPORT,
    platform: "windows",
  });
  await app.waitUntil(() => app.texts().includes("1"));
  // The headless WebView never reports a measured document.
  expect(app.shows("id:quick-translate-dictionary-full-entry-loading")).toBe(true);
});

test("full entry: sibling tab state updates do not reload the active HTML document", async () => {
  const app = await open("./__tests__/dictionary-notice-stability-app.tsx", {
    ...VIEWPORT,
    platform: "windows",
    storage: { "settings.language": "en" },
  });
  await app.waitUntil(() => app.texts().includes("1"));

  await app.press("id:stability-set-error");
  await app.waitFor("id:stability-notice");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(app.texts()).toContain("1");

  await app.press("id:stability-dismiss-error");
  await app.waitUntil(() => !app.shows("id:stability-notice"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(app.texts()).toContain("1");

  await app.press("id:stability-switch-term");
  await app.waitUntil(() => app.texts().includes("2"));
});
