import { expect, test } from "nsh/test";
import { withAlpha } from "./selection-overlay";

test("withAlpha: a theme token keeps six digits and takes the new alpha", () => {
  expect(withAlpha("#0c111a", "66")).toBe("#0c111a66");
  // The macOS token resolves with its own alpha; the new one replaces it.
  expect(withAlpha("#0c111aff", "66")).toBe("#0c111a66");
  expect(withAlpha("#fff", "cc")).toBe("#ffffffcc");
});

test("withAlpha: a color it cannot read is left as it came", () => {
  expect(withAlpha("oklch(0.178 0.019 260)", "66")).toBe("oklch(0.178 0.019 260)");
  expect(withAlpha("transparent", "66")).toBe("transparent");
});
