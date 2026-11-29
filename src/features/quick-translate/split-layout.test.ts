import { expect, test } from "nsh/test";
import {
  DEFAULT_DICTIONARY_DRAWER_HEIGHT,
  MIN_DICTIONARY_DRAWER_HEIGHT,
  resolveEffectiveDrawerBounds,
} from "./split-layout";

test("resolveEffectiveDrawerBounds: defaults to min(default, natural) before user resize", () => {
  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: 132,
      preferredHeight: null,
      screenMaxHeight: 520,
    }),
  ).toEqual({ size: 132, maxHeight: 132 });

  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: 360,
      preferredHeight: null,
      screenMaxHeight: 520,
    }),
  ).toEqual({ size: DEFAULT_DICTIONARY_DRAWER_HEIGHT, maxHeight: 360 });
});

test("resolveEffectiveDrawerBounds: converges preferred height down on short entries and up on tall entries", () => {
  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: 124,
      preferredHeight: 340,
      screenMaxHeight: 520,
    }),
  ).toEqual({ size: 124, maxHeight: 124 });

  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: 380,
      preferredHeight: 340,
      screenMaxHeight: 520,
    }),
  ).toEqual({ size: 340, maxHeight: 380 });

  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: 380,
      preferredHeight: 140,
      screenMaxHeight: 520,
    }),
  ).toEqual({ size: 140, maxHeight: 380 });
});

test("resolveEffectiveDrawerBounds: clamps to screen budget and minimum floor", () => {
  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: 420,
      preferredHeight: 400,
      screenMaxHeight: 260,
    }),
  ).toEqual({ size: 260, maxHeight: 260 });

  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: 48,
      preferredHeight: 40,
      screenMaxHeight: 520,
    }),
  ).toEqual({ size: MIN_DICTIONARY_DRAWER_HEIGHT, maxHeight: MIN_DICTIONARY_DRAWER_HEIGHT });
});
