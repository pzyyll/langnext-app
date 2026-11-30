import { expect, open, test } from "nsh/test";
import { resolveFullEntryAvailability } from "./dictionary-full-entry";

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

test("full entry: offered only for a local reference", async () => {
  const local = await openDrawer(true);
  expect(local.shows("id:quick-translate-dictionary-drawer-open-full-entry")).toBe(true);

  const remote = await openDrawer(false);
  expect(remote.shows("id:quick-translate-dictionary-drawer-open-full-entry")).toBe(false);
});

test("full entry: an unavailable WebView keeps the summary and explains", async () => {
  const app = await openDrawer(true);
  await app.press("id:quick-translate-dictionary-drawer-open-full-entry");
  await app.waitUntil(() => app.shows("id:quick-translate-dictionary-full-entry-notice"), {
    timeout: 6000,
  });
  expect(app.texts()).toContain("This entry cannot be shown.");
  expect(app.shows("id:quick-translate-dictionary-full-entry")).toBe(false);
  expect(app.shows("id:quick-translate-dictionary-drawer-open-full-entry")).toBe(true);
  expect(app.shows("id:quick-translate-dictionary-drawer-entry")).toBe(true);
});
test("full entry: platform qualification precedes runtime WebView support", () => {
  expect(resolveFullEntryAvailability("windows", true)).toBe("available");
  expect(resolveFullEntryAvailability("windows", false)).toBe("unapproved");
  expect(resolveFullEntryAvailability("ios", true)).toBe("platform");
  expect(resolveFullEntryAvailability("macos", true)).toBe("platform");
  expect(resolveFullEntryAvailability("web", true)).toBe("platform");
});
test("full entry: an unqualified platform keeps the summary", async () => {
  const app = await openDrawer(true, "ios");
  await app.press("id:quick-translate-dictionary-drawer-open-full-entry");
  await app.waitUntil(() => app.shows("id:quick-translate-dictionary-full-entry-notice"), {
    timeout: 3000,
  });
  expect(app.shows("id:quick-translate-dictionary-full-entry")).toBe(false);
  expect(app.texts()).toContain("This entry cannot be shown.");
});
