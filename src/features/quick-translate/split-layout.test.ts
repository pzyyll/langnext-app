import { expect, test } from "nsh/test";
import {
  DEFAULT_DICTIONARY_DRAWER_HEIGHT,
  MIN_DICTIONARY_DRAWER_HEIGHT,
  heightChanged,
  resolveDrawerNaturalHeight,
  resolveEffectiveDrawerBounds,
} from "./split-layout";

test("heightChanged: ignores the pixel of jitter the fit and the drawer trade", () => {
  expect(heightChanged(null, 180)).toBe(true);
  expect(heightChanged(180, 181)).toBe(false);
  expect(heightChanged(181, 180)).toBe(false);
  expect(heightChanged(180, 182)).toBe(true);
  expect(heightChanged(575, 574)).toBe(false);
  expect(heightChanged(575, 573)).toBe(true);
});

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

test("resolveDrawerNaturalHeight: the active body selects the natural height", () => {
  const controls = 34;
  expect(
    resolveDrawerNaturalHeight({
      mode: "summary",
      summaryBodyHeight: 98,
      fullEntryBodyHeight: 600,
      controlsHeight: controls,
    }),
  ).toBe(controls + 98);

  expect(
    resolveDrawerNaturalHeight({
      mode: "full",
      summaryBodyHeight: 98,
      fullEntryBodyHeight: 600,
      controlsHeight: controls,
    }),
  ).toBe(controls + 600);
});

test("resolveDrawerNaturalHeight: a full entry keeps the summary height until it measures", () => {
  const controls = 34;
  expect(
    resolveDrawerNaturalHeight({
      mode: "full",
      summaryBodyHeight: 98,
      fullEntryBodyHeight: null,
      controlsHeight: controls,
    }),
  ).toBe(controls + 98);

  expect(
    resolveDrawerNaturalHeight({
      mode: "summary",
      summaryBodyHeight: 40,
      fullEntryBodyHeight: null,
      controlsHeight: 20,
    }),
  ).toBe(MIN_DICTIONARY_DRAWER_HEIGHT);
});

test("resolveEffectiveDrawerBounds: a long full entry is reachable and the summary restores its bounds", () => {
  const controls = 34;
  const summaryNatural = resolveDrawerNaturalHeight({
    mode: "summary",
    summaryBodyHeight: 98,
    fullEntryBodyHeight: null,
    controlsHeight: controls,
  });
  const fullNatural = resolveDrawerNaturalHeight({
    mode: "full",
    summaryBodyHeight: 98,
    fullEntryBodyHeight: 520,
    controlsHeight: controls,
  });

  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: fullNatural,
      preferredHeight: 420,
      screenMaxHeight: 900,
    }),
  ).toEqual({ size: 420, maxHeight: fullNatural });

  expect(
    resolveEffectiveDrawerBounds({
      naturalHeight: summaryNatural,
      preferredHeight: 420,
      screenMaxHeight: 900,
    }),
  ).toEqual({ size: summaryNatural, maxHeight: summaryNatural });
});
