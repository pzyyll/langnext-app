import { expect, open, test } from "nsh/test";
import {
  DICTIONARY_WEBVIEW_LOOPBACK,
  DICTIONARY_WEBVIEW_ORIGIN,
} from "./dictionary-webview-loopback";

// Run through run-dictionary-webview.mjs: the gate needs WebView2 and a live listener.
test("the inline document reports ready, blocks page scripts, and refuses remote navigation", async () => {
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
  await app.waitUntil(() => app.texts().some((text) => text.includes("page-script-blocked")), {
    timeout: 8000,
  });
  expect(app.texts().some((text) => text.includes("page-script-ran"))).toBe(false);

  // The host-injected script navigates to a host the empty grant forbids; the CSP
  // also blocks the remote subresource the fragment references.
  await app.waitUntil(() => app.texts().some((text) => text.includes("ERR_ACCESS_DENIED")), {
    timeout: 8000,
  });
  expect(
    app.shows(
      `id:gate-navigation >> text:${DICTIONARY_WEBVIEW_ORIGIN}${DICTIONARY_WEBVIEW_LOOPBACK.navigationPath}`,
    ),
  ).toBe(false);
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
