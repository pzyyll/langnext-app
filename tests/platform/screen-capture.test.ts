import { expect, test } from "nsh/test";
import {
  canCaptureScreen,
  captureScreenRect,
  toCaptureRect,
} from "../../src/platform/screen-capture";

// Both the app's displays and CGWindowListCreateImage put the origin at the primary display's
// top left with Y growing down, so a selection is already the rectangle to capture.
test("screen capture: a selection keeps its coordinates", () => {
  expect(toCaptureRect({ x: 0, y: 10, width: 40, height: 30 }, 200)).toEqual({
    x: 0,
    y: 10,
    width: 40,
    height: 30,
  });
});

test("screen capture: a display left of the primary keeps its negative origin", () => {
  expect(toCaptureRect({ x: -100, y: 950, width: 80, height: 50 }, 1000)).toEqual({
    x: -100,
    y: 950,
    width: 80,
    height: 50,
  });
});

test("screen capture: a selection on the primary's bottom edge keeps its top edge", () => {
  expect(toCaptureRect({ x: 5, y: 170, width: 20, height: 30 }, 200)).toEqual({
    x: 5,
    y: 170,
    width: 20,
    height: 30,
  });
});

test("screen capture: only macOS captures through the app's own surface", async () => {
  // The headless app runs as iOS, so the rectangle path answers nothing here.
  expect(await captureScreenRect({ x: 0, y: 0, width: 10, height: 10 }, 100)).toBeNull();
});

test("screen capture: both desktops capture, and no other platform does", () => {
  expect(canCaptureScreen("windows")).toBe(true);
  expect(canCaptureScreen("macos")).toBe(true);
  for (const os of ["linux", "ios", "android"]) expect(canCaptureScreen(os)).toBe(false);
});
