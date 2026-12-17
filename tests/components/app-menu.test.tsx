import { appInfo } from "nsh";
import { expect, open, test } from "nsh/test";
import type { AppUpdate } from "nsh/updater";

const APP_ENTRY = "../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };

test("app menu: calls checkForUpdate only on selection and renders compact up-to-date dialog", async () => {
  const calls: unknown[] = [];
  const app = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      "nsh/updater": {
        checkForUpdate: (options?: unknown) => {
          calls.push(options);
          return null;
        },
      },
    },
  });

  // Never triggers on startup.
  expect(calls).toHaveLength(0);

  // Never triggers when dismissed with Escape.
  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[Check for Updates…]");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("role:menuitem[Check for Updates…]"));
  expect(calls).toHaveLength(0);
  expect(app.shows("id:update-dialog")).toBe(false);

  // Never triggers when dismissed by pressing the trigger again.
  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[Check for Updates…]");
  await app.press("role:button[App menu]");
  await app.waitUntil(() => !app.shows("role:menuitem[Check for Updates…]"));
  expect(calls).toHaveLength(0);

  // Selecting About opens About and does not trigger an update check.
  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[About]");
  await app.press("role:menuitem[About]");
  await app.waitFor("id:about-dialog");
  expect(calls).toHaveLength(0);
  await app.press("role:button[OK]");
  await app.waitUntil(() => !app.shows("id:about-dialog"));

  // Selecting Check for Updates… with system language omits `locale` and opens compact dialog.
  await app.press("role:button[App menu]");
  await app.waitFor("role:menuitem[Check for Updates…]");
  await app.press("role:menuitem[Check for Updates…]");
  await app.waitUntil(() => !app.shows("role:menuitem[Check for Updates…]"));
  await app.waitFor("id:update-dialog");
  await app.waitFor("id:update-ok-button");
  expect(calls).toEqual([{}]);
  expect(Object.hasOwn(calls[0] as object, "locale")).toBe(false);
  expect(app.shows("id:about-dialog")).toBe(false);

  const headerBox = app.layout("id:update-dialog-header");
  const okBox = app.layout("id:update-ok-button");
  expect(headerBox).not.toBeNull();
  expect(okBox).not.toBeNull();
  expect(headerBox!.width).toBeLessThanOrEqual(340);
  expect(okBox!.width).toBeGreaterThanOrEqual(headerBox!.width - 48);
  expect(okBox!.height).toBeGreaterThanOrEqual(34);
  // The version comes from nsh.json, which release-please bumps on every release.
  expect(app.texts()).toContain(`Current version: ${appInfo().version}`);

  await app.press("id:update-ok-button");
  await app.waitUntil(() => !app.shows("id:update-dialog"));
});

test("app menu: forwards explicit language preference to checkForUpdate", async () => {
  const zhCalls: unknown[] = [];
  const zhApp = await open(APP_ENTRY, {
    ...viewport,
    storage: { "settings.language": "zh-CN" },
    modules: {
      "nsh/updater": {
        checkForUpdate: (options?: unknown) => {
          zhCalls.push(options);
          return null;
        },
      },
    },
  });
  await zhApp.press("role:button[应用菜单]");
  await zhApp.waitFor("role:menuitem[检查更新…]");
  await zhApp.press("role:menuitem[检查更新…]");
  await zhApp.waitFor("role:button[确定]");
  expect(zhCalls).toEqual([{ locale: "zh-CN" }]);
  expect(zhApp.texts()).toContain(`当前版本：${appInfo().version}`);
  await zhApp.press("role:button[确定]");
  await zhApp.waitUntil(() => !zhApp.shows("id:update-dialog"));

  const enCalls: unknown[] = [];
  const enApp = await open(APP_ENTRY, {
    ...viewport,
    locale: "zh-CN",
    storage: { "settings.language": "en" },
    modules: {
      "nsh/updater": {
        checkForUpdate: (options?: unknown) => {
          enCalls.push(options);
          return null;
        },
      },
    },
  });
  await enApp.press("role:button[App menu]");
  await enApp.waitFor("role:menuitem[Check for Updates…]");
  await enApp.press("role:menuitem[Check for Updates…]");
  await enApp.waitFor("id:update-ok-button");
  expect(enCalls).toEqual([{ locale: "en" }]);
});

test("update dialog: completes install on quit and install and restart flows", async () => {
  const sampleUpdate: AppUpdate = {
    version: "0.2.0",
    notes: "## What changed\n\n- Compact themed updater.",
    url: "https://github.com/pzyyll/langnext-app/releases/download/v0.2.0/Langnext-0.2.0.zip",
    canInstall: true,
    shell: false,
  };
  const openedUrls: string[] = [];
  let installOnQuitCalls = 0;
  let installAndRestartCalls = 0;

  const quitApp = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      nsh: {
        openUrl: (url: string) => {
          openedUrls.push(url);
          return { opened: true };
        },
      },
      "nsh/updater": {
        checkForUpdate: () => sampleUpdate,
        downloadUpdate: () => {},
        installOnQuit: () => {
          installOnQuitCalls += 1;
        },
        installAndRestart: () => {
          installAndRestartCalls += 1;
        },
      },
    },
  });

  await quitApp.press("role:button[App menu]");
  await quitApp.waitFor("role:menuitem[Check for Updates…]");
  await quitApp.press("role:menuitem[Check for Updates…]");
  await quitApp.waitFor("id:update-install-button");
  expect(quitApp.texts()).toContain("Update 0.2.0 available");
  expect(quitApp.shows("id:update-release-notes")).toBe(false);
  expect(quitApp.shows("role:link[What's new]")).toBe(true);
  expect(quitApp.texts()).not.toContain("Compact themed updater.");

  await quitApp.press("role:link[What's new]");
  await quitApp.waitUntil(() => openedUrls.length === 1);
  expect(openedUrls).toEqual(["https://github.com/pzyyll/langnext-app/releases/tag/v0.2.0"]);
  expect(quitApp.shows("id:update-dialog")).toBe(true);

  await quitApp.press("id:update-install-button");
  await quitApp.waitFor("id:update-restart-button");
  expect(quitApp.shows("id:update-install-on-quit-button")).toBe(true);

  await quitApp.press("id:update-install-on-quit-button");
  await quitApp.waitUntil(() => !quitApp.shows("id:update-dialog"));
  expect(installOnQuitCalls).toBe(1);
  expect(installAndRestartCalls).toBe(0);

  const restartApp = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      "nsh/updater": {
        checkForUpdate: () => sampleUpdate,
        downloadUpdate: () => {},
        installAndRestart: () => {
          installAndRestartCalls += 1;
        },
      },
    },
  });
  await restartApp.press("role:button[App menu]");
  await restartApp.waitFor("role:menuitem[Check for Updates…]");
  await restartApp.press("role:menuitem[Check for Updates…]");
  await restartApp.waitFor("id:update-install-button");
  await restartApp.press("id:update-install-button");
  await restartApp.waitFor("id:update-restart-button");
  await restartApp.press("id:update-restart-button");
  await restartApp.waitUntil(() => installAndRestartCalls === 1);
});

test("update dialog: shows a localized GitHub Release link instead of changelog details", async () => {
  const openedUrls: string[] = [];
  const update: AppUpdate = {
    version: "0.5.0",
    notes: "## Features\n\n- **ai:** register provider ([8882e1f](https://example.com/commit))",
    url: "https://github.com/pzyyll/langnext-app/releases/download/v0.5.0/Langnext-0.5.0-windows-x86_64.zip",
    canInstall: true,
    shell: false,
  };
  const app = await open(APP_ENTRY, {
    ...viewport,
    locale: "zh-CN",
    storage: { "settings.language": "zh-CN" },
    modules: {
      nsh: {
        openUrl: (url: string) => {
          openedUrls.push(url);
          return { opened: true };
        },
      },
      "nsh/updater": { checkForUpdate: () => update },
    },
  });

  await app.press("role:button[应用菜单]");
  await app.waitFor("role:menuitem[检查更新…]");
  await app.press("role:menuitem[检查更新…]");
  await app.waitFor("id:update-release-link");

  expect(app.shows("id:update-release-notes")).toBe(false);
  expect(app.shows("role:link[更新内容]")).toBe(true);
  expect(app.texts()).not.toContain("Features");
  expect(app.texts()).not.toContain("register provider");

  await app.press("role:link[更新内容]");
  await app.waitUntil(() => openedUrls.length === 1);
  expect(openedUrls).toEqual(["https://github.com/pzyyll/langnext-app/releases/tag/v0.5.0"]);
  expect(app.shows("id:update-dialog")).toBe(true);

  await app.press("id:update-later-button");
  await app.waitUntil(() => !app.shows("id:update-dialog"));
});

test("update dialog: handles read-only fallback and retry recovery after failures", async () => {
  const openedUrls: string[] = [];
  let downloads = 0;
  const readOnlyUpdate: AppUpdate = {
    version: "0.2.0",
    notes: null,
    url: "https://example.com/releases/v0.2.0",
    canInstall: false,
    shell: false,
  };

  const readOnlyApp = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      nsh: {
        openUrl: (url: string) => {
          openedUrls.push(url);
          return { opened: true };
        },
      },
      "nsh/updater": {
        checkForUpdate: () => readOnlyUpdate,
        downloadUpdate: () => {
          downloads += 1;
        },
      },
    },
  });

  await readOnlyApp.press("role:button[App menu]");
  await readOnlyApp.waitFor("role:menuitem[Check for Updates…]");
  await readOnlyApp.press("role:menuitem[Check for Updates…]");
  await readOnlyApp.waitFor("id:update-readonly-notice");
  expect(readOnlyApp.shows("id:update-install-button")).toBe(false);
  expect(readOnlyApp.shows("role:link[What's new]")).toBe(true);
  await readOnlyApp.press("id:update-download-button");
  await readOnlyApp.waitUntil(() => !readOnlyApp.shows("id:update-dialog"));
  expect(openedUrls).toEqual(["https://example.com/releases/v0.2.0"]);
  expect(downloads).toBe(0);

  let checkAttempt = 0;
  let downloadAttempt = 0;
  const writableUpdate: AppUpdate = { ...readOnlyUpdate, canInstall: true };

  const recoveryApp = await open(APP_ENTRY, {
    ...viewport,
    modules: {
      "nsh/updater": {
        checkForUpdate: () => {
          checkAttempt += 1;
          if (checkAttempt === 1) throw new Error("network offline");
          return writableUpdate;
        },
        downloadUpdate: () => {
          downloadAttempt += 1;
          if (downloadAttempt === 1) throw new Error("sha256 mismatch");
        },
      },
    },
  });

  await recoveryApp.press("role:button[App menu]");
  await recoveryApp.waitFor("role:menuitem[Check for Updates…]");
  await recoveryApp.press("role:menuitem[Check for Updates…]");
  await recoveryApp.waitFor("id:update-error-notice");
  expect(recoveryApp.texts()).toContain("network offline");

  await recoveryApp.press("id:update-retry-button");
  await recoveryApp.waitFor("id:update-install-button");
  await recoveryApp.press("id:update-install-button");
  await recoveryApp.waitFor("id:update-error-notice");
  expect(recoveryApp.texts()).toContain("sha256 mismatch");

  await recoveryApp.press("id:update-retry-button");
  await recoveryApp.waitFor("id:update-restart-button");
});

test("update dialog: tracks live byte progress and supports cancelling an active download", async () => {
  const harness = await open("./__tests__/update-dialog-harness.tsx", viewport);

  await harness.press("id:harness-open");
  await harness.waitFor("id:update-install-button");
  await harness.press("id:update-install-button");
  await harness.waitFor("id:update-download-progress");

  await harness.waitUntil(() => harness.texts().includes("5.0 MB / 10.0 MB"));

  await harness.press("id:update-cancel-button");
  await harness.waitUntil(() => !harness.shows("id:update-dialog"));

  // Late download settlement after Cancel stays dismissed without reopening or throwing.
  await harness.press("id:harness-finish");
  await harness.waitUntil(() => !harness.shows("id:update-dialog"));
});
