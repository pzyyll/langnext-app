import { expect, open, test } from "nsh/test";
import {
  DICTIONARY_WEBVIEW_LOOPBACK,
  DICTIONARY_WEBVIEW_ORIGIN,
} from "./dictionary-webview-loopback";

// Run through run-dictionary-webview.mjs: the gate needs WebView2 and a live listener.
test("the inline fallback isolates dictionary scripts and refuses remote navigation", async () => {
  const app = await open(
    "../../src/features/quick-translate/__tests__/dictionary-webview-app.tsx",
    {
      width: 900,
      height: 640,
      platform: "windows",
      storage: { "__test.webview.origin": DICTIONARY_WEBVIEW_ORIGIN },
    },
  );
  await app.waitUntil(() => app.texts().some((text) => text.includes('"type":"ready"')), {
    timeout: 15_000,
  });
  expect(app.shows("id:gate-build")).toBe(false);
  await app.waitUntil(
    () => app.texts().some((text) => text.includes('"key":"isolated-navigation-attempt"')),
    {
      timeout: 8000,
    },
  );
  // The listener must observe neither the navigation nor the remote image.
  await app.wait(750);
  expect(
    app.shows(
      `id:gate-navigation >> text:${DICTIONARY_WEBVIEW_ORIGIN}${DICTIONARY_WEBVIEW_LOOPBACK.navigationPath}`,
    ),
  ).toBe(false);
});

test("dictionary-resource-origin-isolation: refusals keep the entry and drawer scroll", async () => {
  const app = await open(
    "../../src/features/quick-translate/__tests__/dictionary-resource-gate-app.tsx",
    {
      width: 900,
      height: 640,
      platform: "windows",
      storage: { "__test.resourceGate.origin": DICTIONARY_WEBVIEW_ORIGIN },
    },
  );
  const offset = () =>
    Number(
      app
        .texts()
        .find((text) => text.startsWith("gate-scroll:"))
        ?.split(":")[1],
    );
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("gate-ready-loaded")) &&
      app.texts().some((text) => text.includes("foreign-owner-before-loaded")) &&
      app.texts().includes("volumes") &&
      offset() > 300,
    { timeout: 15_000 },
  );
  const before = offset();
  const webSelector =
    "id:quick-translate-dictionary-drawer >> id:quick-translate-dictionary-full-entry-webview";
  const view = app.layout(webSelector);
  const scroll = app.layout("id:quick-translate-dictionary-drawer-scroll");
  const surface = app.layout("id:gate-test-surface");
  if (!view || !scroll || !surface) throw new Error("No visible drawer gate control");
  await app.press("id:gate-test-surface", {
    position: { x: view.x - surface.x + 55, y: scroll.y - surface.y + 10 },
  });
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("restored-new-frame-image-decoded")),
    { timeout: 8_000 },
  );
  const owner = app.layout("id:gate-foreign-owner");
  if (!owner) throw new Error("The URI owner is not mounted");
  await app.press("id:gate-test-surface", {
    position: { x: owner.x - surface.x + 45, y: owner.y - surface.y + 10 },
  });
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("foreign-owner-after-loaded")),
    { timeout: 8_000 },
  );
  // Give the listener time to observe requests, not only the browser's denial.
  await app.wait(750);
  const results = app.texts().join(" ");
  expect(results).toContain("old-current-loaded");
  expect(results).toContain("current-loaded");
  expect(results).toContain("cross-source-refused");
  expect(results.indexOf("foreign-owner-before-loaded")).toBeLessThan(
    results.indexOf("cross-source-refused"),
  );
  expect(results.indexOf("foreign-owner-after-loaded")).toBeGreaterThan(
    results.indexOf("cross-source-refused"),
  );
  expect(results.indexOf("restored-new-frame-image-decoded")).toBeGreaterThan(
    results.indexOf("frame-attempted"),
  );
  expect(results).toContain("out-of-bounds-refused");
  expect(results).toContain("escaped-refused");
  expect(results).toContain("retired-refused");
  expect(results).toContain("external-image-refused");
  expect(results).toContain("external-media-refused");
  expect(results).toContain("top-attempted");
  expect(results).toContain("frame-attempted");
  expect(app.texts()).toContain("volumes");
  expect(app.shows("id:quick-translate-dictionary-drawer")).toBe(true);
  expect(app.shows(webSelector)).toBe(true);
  expect(app.shows("id:quick-translate-dictionary-full-entry-notice")).toBe(false);
  expect(Math.abs(offset() - before)).toBeLessThanOrEqual(2);
});

test("dictionary-resource-origin-isolation: loose assets stay with their dictionary", async () => {
  const app = await open(
    "../../src/features/quick-translate/__tests__/dictionary-loose-ownership-app.tsx",
    {
      width: 900,
      height: 640,
      platform: "windows",
      storage: { "settings.language": "en" },
    },
  );
  await app.waitUntil(
    () => {
      const text = app.texts().join(" ");
      return (
        text.includes("owner-own-loose") &&
        text.includes("owner-foreign-loose") &&
        text.includes("foreign-own-loose")
      );
    },
    { timeout: 15_000 },
  );
  const text = app.texts().join(" ");
  expect(text).toContain("owner-own-loose-loaded");
  expect(text).toContain("owner-foreign-loose-refused");
  expect(text).toContain("foreign-own-loose-loaded");
  expect(text).not.toContain("owner-foreign-loose-loaded");
});

test("a script-created pronunciation link sends audio instead of navigating", async () => {
  const app = await open(
    "../../src/features/quick-translate/__tests__/dictionary-webview-app.tsx",
    {
      width: 900,
      height: 640,
      platform: "windows",
      storage: { "__test.webview.sound": "1" },
    },
  );
  await app.waitUntil(() => app.texts().some((text) => /sound-(?:not-)?cancelled/.test(text)), {
    timeout: 15_000,
  });
  const messages = app.texts().join(" ");
  expect(messages).toContain("sound-cancelled");
  expect(messages).toContain('"type":"sound"');
  expect(messages).toContain('"key":"mp3/hello%20world.mp3"');
  expect(app.texts()).toContain("none");
});

test("a document at the 1.5 MiB budget still loads", async () => {
  const app = await open(
    "../../src/features/quick-translate/__tests__/dictionary-webview-app.tsx",
    {
      width: 900,
      height: 640,
      platform: "windows",
      storage: { "__test.webview.large": "1" },
    },
  );
  await app.waitUntil(() => app.texts().some((text) => text.includes('"type":"ready"')), {
    timeout: 20_000,
  });
  expect(app.shows("id:gate-build")).toBe(false);
});
