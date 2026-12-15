import { expect, test } from "nsh/test";
import { buildShellTrayOptions, type ShellTrayOptions } from "../../src/app/shell";

/** The labels of a tray menu, skipping separators and the entries a platform leaves out. */
function trayLabels(options: ShellTrayOptions): string[] {
  const menu = buildShellTrayOptions(options).menu ?? [];
  return menu.flatMap((item) => (item && "label" in item && item.label ? [item.label] : []));
}

test("shell tray: Screenshot Translate appears only where a screen selection exists", () => {
  const base = { onQuickTranslate: () => {}, onScreenshotTranslate: () => {} };
  expect(trayLabels({ ...base, canScreenshotTranslate: true })).toContain("Screenshot Translate");
  expect(trayLabels({ ...base, canScreenshotTranslate: false })).not.toContain(
    "Screenshot Translate",
  );
});
