import { expect, test } from "nsh/test";
import { isPasteShortcut } from "../../../src/features/image-translation/shortcuts";

function event(overrides: Partial<Parameters<typeof isPasteShortcut>[0]> = {}) {
  return {
    key: "v",
    modifiers: { control: false, platform: false },
    defaultPrevented: false,
    ...overrides,
  };
}

test("image shortcuts: Ctrl+V and Cmd+V paste, and nothing else does", () => {
  expect(isPasteShortcut(event({ modifiers: { control: true, platform: false } }))).toBe(true);
  expect(isPasteShortcut(event({ modifiers: { control: false, platform: true } }))).toBe(true);
  expect(isPasteShortcut(event({ key: "V", modifiers: { control: true, platform: false } }))).toBe(
    true,
  );
  expect(isPasteShortcut(event())).toBe(false);
  expect(isPasteShortcut(event({ key: "c", modifiers: { control: true, platform: false } }))).toBe(
    false,
  );
  expect(
    isPasteShortcut(
      event({
        modifiers: { control: true, platform: false },
        defaultPrevented: true,
      }),
    ),
  ).toBe(false);
});
