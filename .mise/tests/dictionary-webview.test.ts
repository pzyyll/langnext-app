import { expect, open, test } from "nsh/test";
import { DICTIONARY_WEBVIEW_ORIGIN } from "./dictionary-webview-loopback";

// Run with --target windows: the gate needs a real WebView2 engine.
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
  expect(app.texts().some((text) => text.includes("page-script-ran"))).toBe(false);

  // The host-injected script navigates to a host the empty grant forbids; the CSP
  // also blocks the remote subresource the fragment references.
  await app.waitUntil(() => app.texts().some((text) => text.includes("ERR_ACCESS_DENIED")), {
    timeout: 8000,
  });
  expect(
    app.shows(`id:gate-navigation >> text:${DICTIONARY_WEBVIEW_ORIGIN}/navigation-probe`),
  ).toBe(false);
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
