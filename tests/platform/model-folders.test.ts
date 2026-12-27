import { expect, test } from "nsh/test";
import { PaddleOcrNative, SentenceAlignmentNative } from "langnext-native";

test("native model folder openers answer before the reactive runtime is entered", async () => {
  // Sync native module calls run in the JS call, before the reactive runtime.
  // They must read the engine-level data directory instead of the ambient one,
  // which panics there (the error a UI catch used to swallow).
  expect(await PaddleOcrNative.openModelFolder()).toBe(false);
  expect(await SentenceAlignmentNative.openSemanticModelFolder()).toBe(false);
});
