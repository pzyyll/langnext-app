import { expect, test } from "nsh/test";
import type { KeyEvent } from "nsh";
import {
  DEFAULT_QUICK_TRANSLATE_SHORTCUT,
  DEFAULT_SCREENSHOT_TRANSLATE_SHORTCUT,
  DEFAULT_SELECTION_TRANSLATE_SHORTCUT,
  defaultTranslationShortcut,
  formatShortcut,
  parseQuickTranslateShortcut,
  recordQuickTranslateShortcut,
} from "../../../src/features/settings/shortcuts";

test("shortcuts: each platform gets its own defaults", () => {
  expect(defaultTranslationShortcut("quick-translate", "windows")).toBe(
    DEFAULT_QUICK_TRANSLATE_SHORTCUT,
  );
  expect(defaultTranslationShortcut("screenshot-translate", "linux")).toBe(
    DEFAULT_SCREENSHOT_TRANSLATE_SHORTCUT,
  );
  expect(defaultTranslationShortcut("selection-translate", "windows")).toBe(
    DEFAULT_SELECTION_TRANSLATE_SHORTCUT,
  );

  // macOS keeps Command chords off Save and Don't Save.
  expect(defaultTranslationShortcut("quick-translate", "macos")).toBe("shift+win+d");
  expect(defaultTranslationShortcut("screenshot-translate", "macos")).toBe("shift+win+s");
  expect(defaultTranslationShortcut("selection-translate", "macos")).toBe("shift+win+t");
});

test("shortcuts: labels follow the platform's own notation", () => {
  expect(formatShortcut("alt+shift+d", "windows")).toBe("Alt+Shift+D");
  expect(formatShortcut("win+shift+d", "linux")).toBe("Win+Shift+D");
  // Apple writes its modifiers Control, Option, Shift, Command.
  expect(formatShortcut("shift+win+d", "macos")).toBe("⇧⌘D");
  expect(formatShortcut("alt+s", "macos")).toBe("⌥S");
  expect(formatShortcut("ctrl+alt+shift+win+k", "macos")).toBe("⌃⌥⇧⌘K");
});

test("shortcuts: the copy chord is never assignable", () => {
  expect(parseQuickTranslateShortcut("ctrl+c")).toBeNull();
  expect(parseQuickTranslateShortcut("win+c")).toBeNull();
  expect(parseQuickTranslateShortcut("win+shift+c")).toBe("shift+win+c");
  expect(parseQuickTranslateShortcut("win+shift+d")).toBe("shift+win+d");
  expect(parseQuickTranslateShortcut("shift+d")).toBeNull();
});

test("shortcuts: a recorded Command chord is stored as the platform key", () => {
  const event: KeyEvent = {
    key: "d",
    code: "KeyD",
    repeat: false,
    modifiers: { control: false, alt: false, shift: true, platform: true },
  } as KeyEvent;
  expect(recordQuickTranslateShortcut(event)).toBe("shift+win+d");
  expect(formatShortcut("shift+win+d", "macos")).toBe("⇧⌘D");
});
