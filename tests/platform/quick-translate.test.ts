import type { Display } from "nsh/desktop";
import { expect, test } from "nsh/test";
import {
  boundsContainPoint,
  boundsMatch,
  canDetectSelectionDrag,
  canMonitorPointerPress,
  canUseDoubleCopy,
  resolveAnchoredDisplayBounds,
  resolveAnchoredDisplayPoint,
  resolvePopupContentFit,
  resolvePopupPlacement,
} from "../../src/platform/quick-translate";

function makeDisplay(overrides: Partial<Display> = {}): Display {
  return {
    id: "disp-primary",
    bounds: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
    visibleBounds: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1040 } },
    primary: true,
    name: "Primary",
    scaleFactor: 1,
    cutouts: [],
    ...overrides,
  };
}

test("quick height: preserves width and fits content within an offset display work area", () => {
  const display = makeDisplay({
    visibleBounds: { origin: { x: -1280, y: -120 }, size: { width: 1280, height: 760 } },
    scaleFactor: 2,
  });
  const state = {
    bounds: { origin: { x: -500, y: 275 }, size: { width: 480, height: 365 } },
    contentBounds: { origin: { x: -498, y: 277 }, size: { width: 476, height: 360 } },
    display,
    scaleFactor: display.scaleFactor,
  };

  // Frame adds 5pt. Shrinking keeps the same top edge and includes the full minimum content area.
  expect(resolvePopupContentFit(state, 230, 280)).toEqual({ size: { height: 285 } });
  expect(resolvePopupContentFit(state, 360, 280)).toBeNull();
  expect(resolvePopupContentFit(state, 359.9, 280)).toBeNull();
  expect(resolvePopupContentFit(state, 360.1, 280)).toEqual({
    size: { height: 365.5 },
    origin: { y: 274.5 },
  });
  expect(resolvePopupContentFit(state, 1200, 280)).toEqual({
    size: { height: 760 },
    origin: { y: -120 },
  });
});

test("quick width fit: widens in place, clamps x at right edge, caps to work area, and shrinks back", () => {
  const display = makeDisplay({
    visibleBounds: { origin: { x: -1280, y: -120 }, size: { width: 1000, height: 760 } },
    scaleFactor: 2,
  });
  const state = {
    bounds: { origin: { x: -1000, y: 100 }, size: { width: 424, height: 365 } },
    contentBounds: { origin: { x: -998, y: 102 }, size: { width: 420, height: 360 } },
    display,
    scaleFactor: display.scaleFactor,
  };

  // Frame adds 4pt width. Widening by 200pt fits inside [-1280, -280] without shifting x.
  expect(
    resolvePopupContentFit(state, 360, 280, { contentWidth: 620, minContentWidth: 340 }),
  ).toEqual({
    size: { width: 624 },
  });

  // Widening further pushes past the right edge (-280), so x shifts left.
  expect(
    resolvePopupContentFit(state, 360, 280, { contentWidth: 760, minContentWidth: 340 }),
  ).toEqual({
    size: { width: 764 },
    origin: { x: -1044 },
  });

  // Exceeding the work area width caps to 1000pt and aligns to the work area origin.
  expect(
    resolvePopupContentFit(state, 360, 280, { contentWidth: 1400, minContentWidth: 340 }),
  ).toEqual({
    size: { width: 1000 },
    origin: { x: -1280 },
  });

  // Closing the aside restores the smaller width (clamped to minContentWidth).
  const widenedState = {
    ...state,
    bounds: { origin: { x: -1000, y: 100 }, size: { width: 764, height: 365 } },
    contentBounds: { origin: { x: -998, y: 102 }, size: { width: 760, height: 360 } },
  };
  expect(
    resolvePopupContentFit(widenedState, 360, 280, { contentWidth: 420, minContentWidth: 340 }),
  ).toEqual({
    size: { width: 424 },
  });
  expect(
    resolvePopupContentFit(widenedState, 360, 280, { contentWidth: 200, minContentWidth: 340 }),
  ).toEqual({
    size: { width: 344 },
  });
});

test("quick placement: right/bottom clamp on negative-origin display yields (-420, 504)", () => {
  const negDisplay = makeDisplay({
    id: "disp-left",
    bounds: { origin: { x: -1280, y: -120 }, size: { width: 1280, height: 1024 } },
    visibleBounds: { origin: { x: -1280, y: -120 }, size: { width: 1280, height: 984 } },
    primary: false,
    scaleFactor: 1,
  });

  // Cursor at (-5, 860) in display points => physical offset (1275, 980) from (-1280, -120) at scale 1.
  const placed = resolvePopupPlacement(
    { displayId: "disp-left", offsetX: 1275, offsetY: 980 },
    [makeDisplay(), negDisplay],
    { width: 420, height: 360 },
    "disp-primary",
  );

  expect(placed).toEqual({
    kind: "cursor",
    display: "disp-left",
    bounds: {
      origin: { x: -420, y: 504 },
      size: { width: 420, height: 360 },
    },
  });
});

test("quick placement: clamps left/top edge against display visibleBounds", () => {
  const display = makeDisplay({
    id: "disp-top",
    bounds: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
    visibleBounds: { origin: { x: 48, y: 32 }, size: { width: 1872, height: 1008 } },
    scaleFactor: 1,
  });

  // Cursor (10, 5) sits above the work area; the -10 pt offset still lands outside it.
  const placed = resolvePopupPlacement(
    { displayId: "disp-top", offsetX: 10, offsetY: 5 },
    [display],
    { width: 420, height: 360 },
    "disp-top",
  );

  expect(placed).toEqual({
    kind: "cursor",
    display: "disp-top",
    bounds: {
      origin: { x: 48, y: 32 },
      size: { width: 420, height: 360 },
    },
  });
});

test("quick placement: converts per-display physical offset using matched display scaleFactor on mixed-DPI displays", () => {
  const primary = makeDisplay({
    id: "disp-1x",
    bounds: { origin: { x: 0, y: 0 }, size: { width: 1707, height: 960 } },
    visibleBounds: { origin: { x: 0, y: 0 }, size: { width: 1707, height: 920 } },
    scaleFactor: 1.5,
  });
  const secondary = makeDisplay({
    id: "disp-2x",
    bounds: { origin: { x: 1707, y: 100 }, size: { width: 1920, height: 1080 } },
    visibleBounds: { origin: { x: 1707, y: 100 }, size: { width: 1920, height: 1040 } },
    primary: false,
    scaleFactor: 2,
  });

  // Offset (1000, 600) px at 2x => (500, 300) pt from (1707, 100) => cursor (2207, 400).
  // Top-left corner is 10 pt left of and above the cursor => (2197, 390).
  const placed = resolvePopupPlacement(
    { displayId: "disp-2x", offsetX: 1000, offsetY: 600 },
    [primary, secondary],
    { width: 420, height: 360 },
    "disp-1x",
  );

  expect(placed).toEqual({
    kind: "cursor",
    display: "disp-2x",
    bounds: {
      origin: { x: 2197, y: 390 },
      size: { width: 420, height: 360 },
    },
  });
});

test("quick placement: caps size to work area when viewport is smaller than desired frame", () => {
  const tiny = makeDisplay({
    id: "disp-tiny",
    bounds: { origin: { x: 100, y: 50 }, size: { width: 320, height: 280 } },
    visibleBounds: { origin: { x: 100, y: 50 }, size: { width: 320, height: 280 } },
    scaleFactor: 1,
  });

  const placed = resolvePopupPlacement(
    { displayId: "disp-tiny", offsetX: 250, offsetY: 200 },
    [tiny],
    { width: 420, height: 360 },
    "disp-tiny",
  );

  expect(placed).toEqual({
    kind: "cursor",
    display: "disp-tiny",
    bounds: {
      origin: { x: 100, y: 50 },
      size: { width: 320, height: 280 },
    },
  });
});

test("quick placement: falls back to centered main-display placement when cursor or display scale is missing", () => {
  const main = makeDisplay({ id: "disp-main" });
  const badScale = makeDisplay({ id: "disp-zero", scaleFactor: 0, primary: false });

  expect(resolvePopupPlacement(null, [main], { width: 420, height: 360 }, "disp-main")).toEqual({
    kind: "center",
    display: "disp-main",
    size: { width: 420, height: 360 },
  });

  expect(
    resolvePopupPlacement(
      { displayId: "unknown-display", offsetX: 100, offsetY: 100 },
      [main],
      { width: 420, height: 360 },
      "disp-main",
    ),
  ).toEqual({
    kind: "center",
    display: "disp-main",
    size: { width: 420, height: 360 },
  });

  expect(
    resolvePopupPlacement(
      { displayId: "disp-zero", offsetX: 100, offsetY: 100 },
      [main, badScale],
      { width: 420, height: 360 },
      "disp-main",
    ),
  ).toEqual({
    kind: "center",
    display: "disp-main",
    size: { width: 420, height: 360 },
  });
});

test("quick press: resolves a press point on its own display and leaves malformed anchors unresolved", () => {
  const primary = makeDisplay({
    id: "disp-1x",
    bounds: { origin: { x: 0, y: 0 }, size: { width: 1707, height: 960 } },
    scaleFactor: 1.5,
  });
  const secondary = makeDisplay({
    id: "disp-2x",
    bounds: { origin: { x: 1707, y: 100 }, size: { width: 1920, height: 1080 } },
    primary: false,
    scaleFactor: 2,
  });

  // Offset (1000, 600) px at 2x => (500, 300) pt from (1707, 100).
  expect(
    resolveAnchoredDisplayPoint({ displayId: "disp-2x", offsetX: 1000, offsetY: 600 }, [
      primary,
      secondary,
    ]),
  ).toEqual({ display: secondary, point: { x: 2207, y: 400 } });

  expect(
    resolveAnchoredDisplayPoint({ displayId: "missing", offsetX: 10, offsetY: 10 }, [primary]),
  ).toBeNull();
  expect(
    resolveAnchoredDisplayPoint({ displayId: "disp-1x", offsetX: Number.NaN, offsetY: 0 }, [
      primary,
    ]),
  ).toBeNull();
  expect(
    resolveAnchoredDisplayPoint({ displayId: "disp-zero", offsetX: 10, offsetY: 10 }, [
      makeDisplay({ id: "disp-zero", scaleFactor: 0 }),
    ]),
  ).toBeNull();
  expect(resolveAnchoredDisplayPoint(undefined, [primary])).toBeNull();
});

test("quick press: popup bounds include their left and top edges and exclude right and bottom", () => {
  const bounds = { origin: { x: 400, y: 300 }, size: { width: 420, height: 360 } };

  expect(boundsContainPoint(bounds, { x: 400, y: 300 })).toBe(true);
  expect(boundsContainPoint(bounds, { x: 610, y: 480 })).toBe(true);
  expect(boundsContainPoint(bounds, { x: 819.5, y: 659.5 })).toBe(true);
  expect(boundsContainPoint(bounds, { x: 820, y: 480 })).toBe(false);
  expect(boundsContainPoint(bounds, { x: 610, y: 660 })).toBe(false);
  expect(boundsContainPoint(bounds, { x: 399.5, y: 480 })).toBe(false);
  expect(boundsContainPoint(bounds, { x: 610, y: 299.5 })).toBe(false);
});

test("quick press: anchored display bounds scale physical rectangles and reject invalid inputs", () => {
  const primary = makeDisplay({ id: "disp-1x", scaleFactor: 1 });
  const secondary = makeDisplay({
    id: "disp-neg-2x",
    bounds: { origin: { x: -1280, y: -120 }, size: { width: 1280, height: 800 } },
    primary: false,
    scaleFactor: 2,
  });

  expect(
    resolveAnchoredDisplayBounds(
      { displayId: "disp-neg-2x", offsetX: 800, offsetY: 600, width: 840, height: 720 },
      [primary, secondary],
    ),
  ).toEqual({
    origin: { x: -880, y: 180 },
    size: { width: 420, height: 360 },
  });

  expect(
    resolveAnchoredDisplayBounds(
      { displayId: "missing", offsetX: 10, offsetY: 10, width: 100, height: 100 },
      [primary],
    ),
  ).toBeNull();
  expect(
    resolveAnchoredDisplayBounds(
      { displayId: "disp-1x", offsetX: 10, offsetY: 10, width: 0, height: 100 },
      [primary],
    ),
  ).toBeNull();
  expect(
    resolveAnchoredDisplayBounds(
      { displayId: "disp-1x", offsetX: 10, offsetY: 10, width: 100, height: -20 },
      [primary],
    ),
  ).toBeNull();
  expect(
    resolveAnchoredDisplayBounds(
      { displayId: "disp-1x", offsetX: Number.NaN, offsetY: 10, width: 100, height: 100 },
      [primary],
    ),
  ).toBeNull();
  expect(resolveAnchoredDisplayBounds(null, [primary])).toBeNull();
  expect(resolveAnchoredDisplayBounds(undefined, [primary])).toBeNull();
});

test("quick press: boundsMatch accepts rounding jitter within tolerance and rejects larger shifts", () => {
  const base = { origin: { x: 400, y: 300 }, size: { width: 420, height: 360 } };

  expect(boundsMatch(base, { origin: { x: 404, y: 296 }, size: { width: 416, height: 364 } })).toBe(
    true,
  );
  expect(
    boundsMatch(base, { origin: { x: 404.1, y: 300 }, size: { width: 420, height: 360 } }),
  ).toBe(false);
  expect(boundsMatch(base, { origin: { x: 400, y: 300 }, size: { width: 425, height: 360 } })).toBe(
    false,
  );
  expect(
    boundsMatch(base, { origin: { x: 400, y: 300 }, size: { width: 420, height: 360 } }, 0),
  ).toBe(true);
});

test("double copy: both desktops read the copy and the pointer, and nothing else does", () => {
  for (const os of ["windows", "macos"]) {
    expect(canUseDoubleCopy(os)).toBe(true);
    expect(canMonitorPointerPress(os)).toBe(true);
    expect(canDetectSelectionDrag(os)).toBe(true);
  }
  for (const os of ["linux", "ios", "android"]) {
    expect(canUseDoubleCopy(os)).toBe(false);
    expect(canMonitorPointerPress(os)).toBe(false);
    expect(canDetectSelectionDrag(os)).toBe(false);
  }
});
