import { expect, open, test } from "nsh/test";

const APP_ENTRY = "../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

test("app menu: calls promptForUpdate only on selection and forwards explicit locale", async () => {
  const calls: unknown[] = [];
  const systemApp = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      "nsh/updater": {
        promptForUpdate: (options?: unknown) => {
          calls.push(options);
        },
      },
    },
  });

  // Never triggers on startup.
  expect(calls).toHaveLength(0);

  // Never triggers when dismissed with Escape.
  await systemApp.press("role:button[App menu]");
  await systemApp.waitFor("role:menuitem[Check for Updates…]");
  await systemApp.keyboard.press("escape");
  await systemApp.waitUntil(() => !systemApp.shows("role:menuitem[Check for Updates…]"));
  expect(calls).toHaveLength(0);
  expect(systemApp.shows("id:about-dialog")).toBe(false);

  // Never triggers when dismissed by pressing outside the menu.
  await systemApp.press("role:button[App menu]");
  await systemApp.waitFor("role:menuitem[Check for Updates…]");
  await systemApp.press("role:button[App menu]");
  await systemApp.waitUntil(() => !systemApp.shows("role:menuitem[Check for Updates…]"));
  expect(calls).toHaveLength(0);

  // Selecting About opens About and does not trigger an update check.
  await systemApp.press("role:button[App menu]");
  await systemApp.waitFor("role:menuitem[About]");
  await systemApp.press("role:menuitem[About]");
  await systemApp.waitFor("id:about-dialog");
  expect(calls).toHaveLength(0);
  await systemApp.press("role:button[OK]");
  await systemApp.waitUntil(() => !systemApp.shows("id:about-dialog"));

  // Selecting Check for Updates… with system language omits `locale`.
  await systemApp.press("role:button[App menu]");
  await systemApp.waitFor("role:menuitem[Check for Updates…]");
  await systemApp.press("role:menuitem[Check for Updates…]");
  await systemApp.waitUntil(() => !systemApp.shows("role:menuitem[Check for Updates…]"));
  await systemApp.waitUntil(() => calls.length === 1);
  expect(systemApp.shows("id:about-dialog")).toBe(false);
  expect(calls[0]).toEqual({ quiet: false });
  expect(Object.hasOwn(calls[0] as object, "locale")).toBe(false);

  // Explicit zh-CN language setting passes `locale: "zh-CN"` at selection time.
  const zhCalls: unknown[] = [];
  const zhApp = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "zh-CN" },
    modules: {
      "nsh/updater": {
        promptForUpdate: (options?: unknown) => {
          zhCalls.push(options);
        },
      },
    },
  });
  await zhApp.press("role:button[应用菜单]");
  await zhApp.waitFor("role:menuitem[检查更新…]");
  await zhApp.press("role:menuitem[检查更新…]");
  await zhApp.waitUntil(() => !zhApp.shows("role:menuitem[检查更新…]"));
  await zhApp.waitUntil(() => zhCalls.length === 1);
  expect(zhCalls[0]).toEqual({ quiet: false, locale: "zh-CN" });

  // Explicit en language setting passes `locale: "en"` even when system locale is zh-CN.
  const enCalls: unknown[] = [];
  const enApp = await open(APP_ENTRY, {
    ...viewport,
    locale: "zh-CN",
    storage: { "settings.language": "en" },
    modules: {
      "nsh/updater": {
        promptForUpdate: (options?: unknown) => {
          enCalls.push(options);
        },
      },
    },
  });
  await enApp.press("role:button[App menu]");
  await enApp.waitFor("role:menuitem[Check for Updates…]");
  await enApp.press("role:menuitem[Check for Updates…]");
  await enApp.waitUntil(() => !enApp.shows("role:menuitem[Check for Updates…]"));
  await enApp.waitUntil(() => enCalls.length === 1);
  expect(enCalls[0]).toEqual({ quiet: false, locale: "en" });
});
