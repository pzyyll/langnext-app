import { expect, test } from "nsh/test";
import { canCaptureScreen, captureScreenRect, toCaptureRect } from "./screen-capture";

test("screen capture: a selection flips into the window server's coordinates", () => {
  // A 200-point screen with a 40×30 selection 10 points below its top edge.
  expect(toCaptureRect({ x: 0, y: 10, width: 40, height: 30 }, 200)).toEqual({
    x: 0,
    y: 160,
    width: 40,
    height: 30,
  });
});

test("screen capture: displays left of the primary keep their negative coordinates", () => {
  // A display at x = -1280, with a selection in its bottom right corner.
  expect(toCaptureRect({ x: -100, y: 950, width: 80, height: 50 }, 1000)).toEqual({
    x: -100,
    y: 0,
    width: 80,
    height: 50,
  });
});

test("screen capture: a selection on the primary's bottom edge ends at the origin", () => {
  expect(toCaptureRect({ x: 5, y: 170, width: 20, height: 30 }, 200)).toEqual({
    x: 5,
    y: 0,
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
