import { expect, test } from "nsh/test";
import { buildShellTrayOptions } from "./shell";

test("shell tray: Screenshot Translate appears only where a screen selection exists", () => {
  const macos = buildShellTrayOptions({
    onQuickTranslate: () => {},
    onScreenshotTranslate: () => {},
    canScreenshotTranslate: true,
  });
  const labels = macos.menu.flatMap((item) => (item ? [item.label] : []));
  expect(labels).toContain("Screenshot Translate");

  const linux = buildShellTrayOptions({
    onQuickTranslate: () => {},
    onScreenshotTranslate: () => {},
    canScreenshotTranslate: false,
  });
  const hidden = linux.menu.flatMap((item) => (item ? [item.label] : []));
  expect(hidden).not.toContain("Screenshot Translate");
});
