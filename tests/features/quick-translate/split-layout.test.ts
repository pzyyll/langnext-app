import { expect, test } from "nsh/test";
import {
  DEFAULT_DICTIONARY_ASIDE_WIDTH,
  MAX_DICTIONARY_ASIDE_HEIGHT,
  MAX_DICTIONARY_ASIDE_WIDTH,
  MIN_DICTIONARY_ASIDE_HEIGHT,
  MIN_DICTIONARY_ASIDE_WIDTH,
  resolveAsideFitHeight,
  resolveDrawerNaturalHeight,
  resolveEffectiveAsideWidth,
} from "../../../src/features/quick-translate/split-layout";

test("resolveEffectiveAsideWidth: uses default width before user resize and respects preference", () => {
  expect(
    resolveEffectiveAsideWidth({
      preferredWidth: null,
      screenMaxWidth: 520,
    }),
  ).toEqual({ width: DEFAULT_DICTIONARY_ASIDE_WIDTH, maxWidth: 520 });

  expect(
    resolveEffectiveAsideWidth({
      preferredWidth: 420,
      screenMaxWidth: 520,
    }),
  ).toEqual({ width: 420, maxWidth: 520 });
});

test("resolveEffectiveAsideWidth: clamps width to screen budget, minimum floor, and max cap", () => {
  expect(
    resolveEffectiveAsideWidth({
      preferredWidth: 460,
      screenMaxWidth: 300,
    }),
  ).toEqual({ width: 300, maxWidth: 300 });

  expect(
    resolveEffectiveAsideWidth({
      preferredWidth: 120,
      screenMaxWidth: 520,
    }),
  ).toEqual({ width: MIN_DICTIONARY_ASIDE_WIDTH, maxWidth: 520 });

  expect(
    resolveEffectiveAsideWidth({
      preferredWidth: 700,
      screenMaxWidth: 900,
    }),
  ).toEqual({ width: MAX_DICTIONARY_ASIDE_WIDTH, maxWidth: MAX_DICTIONARY_ASIDE_WIDTH });

  expect(
    resolveEffectiveAsideWidth({
      preferredWidth: null,
      screenMaxWidth: 180,
    }),
  ).toEqual({ width: MIN_DICTIONARY_ASIDE_WIDTH, maxWidth: MIN_DICTIONARY_ASIDE_WIDTH });
});

test("resolveAsideFitHeight: fits natural entry height within min floor, max cap, and screen budget", () => {
  expect(
    resolveAsideFitHeight({
      naturalHeight: 148,
      screenMaxHeight: 600,
    }),
  ).toBe(148);

  expect(
    resolveAsideFitHeight({
      naturalHeight: 48,
      screenMaxHeight: 600,
    }),
  ).toBe(MIN_DICTIONARY_ASIDE_HEIGHT);

  expect(
    resolveAsideFitHeight({
      naturalHeight: 720,
      screenMaxHeight: 600,
    }),
  ).toBe(MAX_DICTIONARY_ASIDE_HEIGHT);

  expect(
    resolveAsideFitHeight({
      naturalHeight: 420,
      screenMaxHeight: 320,
    }),
  ).toBe(320);
});

test("resolveDrawerNaturalHeight: the active body selects the natural height", () => {
  const controls = 38;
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
  const controls = 38;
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
  ).toBe(MIN_DICTIONARY_ASIDE_HEIGHT);
});
