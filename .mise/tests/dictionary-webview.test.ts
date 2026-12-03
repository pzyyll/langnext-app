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

test("dictionary-resource-origin-isolation: the production view refuses forbidden requests", async () => {
  const app = await open(
    "../../src/features/quick-translate/__tests__/dictionary-resource-gate-app.tsx",
    {
      width: 900,
      height: 640,
      platform: "windows",
      storage: { "__test.resourceGate.origin": DICTIONARY_WEBVIEW_ORIGIN },
    },
  );
  await app.waitUntil(() => app.texts().some((text) => text.includes("frame-attempted")), {
    timeout: 15_000,
  });
  // Give the listener time to observe requests, not only the browser's denial.
  await app.wait(750);
  const results = app.texts().join(" ");
  expect(results).toContain("old-current-loaded");
  expect(results).toContain("current-loaded");
  expect(results).toContain("cross-source-refused");
  expect(results).toContain("out-of-bounds-refused");
  expect(results).toContain("escaped-refused");
  expect(results).toContain("retired-refused");
  expect(results).toContain("external-image-refused");
  expect(results).toContain("external-media-refused");
  expect(results).toContain("top-attempted");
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
