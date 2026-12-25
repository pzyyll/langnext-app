import type { Display, WindowRef, WindowState } from "nsh/desktop";
import { expect, test } from "nsh/test";
import { createQuickTranslateController } from "../../src/app/quick-translate-controller";
import type { PointerPressPoint } from "../../src/platform/quick-translate";

const PRIMARY_DISPLAY: Display = {
  id: "disp-primary",
  bounds: { origin: { x: 0, y: 0 }, size: { width: 1280, height: 800 } },
  visibleBounds: { origin: { x: 0, y: 0 }, size: { width: 1280, height: 760 } },
  primary: true,
  name: "Primary",
  scaleFactor: 2,
  cutouts: [],
};

const SECONDARY_DISPLAY: Display = {
  id: "disp-secondary",
  bounds: { origin: { x: 1280, y: 0 }, size: { width: 1920, height: 1080 } },
  visibleBounds: { origin: { x: 1280, y: 0 }, size: { width: 1920, height: 1040 } },
  primary: false,
  name: "Secondary",
  scaleFactor: 1,
  cutouts: [],
};

function createOpenHarness() {
  // Popup outer bounds (400, 300) 420x360 pt; client content bounds inset by 1pt on each side.
  const popupBounds = { origin: { x: 400, y: 300 }, size: { width: 420, height: 360 } };
  const contentBounds = { origin: { x: 401, y: 301 }, size: { width: 418, height: 358 } };
  const popupState: WindowState = {
    mode: "normal",
    minimized: false,
    visible: true,
    focused: true,
    bounds: popupBounds,
    contentBounds,
    placement: { bounds: popupBounds },
    display: PRIMARY_DISPLAY,
    scaleFactor: 2,
  };
  const fakeWindow: Pick<WindowRef, "focus" | "setBounds" | "state"> = {
    focus: () => {},
    setBounds: () => {},
    state: () => popupState,
  };

  let pressListener: ((press: PointerPressPoint) => void) | null = null;
  const controller = createQuickTranslateController({
    getDisplays: () => [PRIMARY_DISPLAY, SECONDARY_DISPLAY],
    onPointerPress: (listener) => {
      pressListener = listener;
      return () => {
        if (pressListener === listener) pressListener = null;
      };
    },
  });

  controller.open();
  controller.attachWindow(fakeWindow as WindowRef);

  return {
    controller,
    emitPress: (press: PointerPressPoint) => {
      expect(pressListener).not.toBeNull();
      pressListener!(press);
    },
  };
}

test("quick press: protruding popup click matching owner contentBounds keeps the unpinned window open", () => {
  const { controller, emitPress } = createOpenHarness();

  // Click lands on the secondary monitor outside the popup, owned by the HiDPI quick window.
  emitPress({
    displayId: SECONDARY_DISPLAY.id,
    offsetX: 60,
    offsetY: 500,
    ownerBounds: {
      displayId: PRIMARY_DISPLAY.id,
      offsetX: 802,
      offsetY: 602,
      width: 836,
      height: 716,
    },
  });

  expect(controller.isOpen()).toBe(true);
});

test("quick press: outside click owned by a different window closes the unpinned popup", () => {
  const { controller, emitPress } = createOpenHarness();

  // Click lands on a popup owned by the main window (1040x720 pt at 2x).
  emitPress({
    displayId: PRIMARY_DISPLAY.id,
    offsetX: 200,
    offsetY: 200,
    ownerBounds: {
      displayId: PRIMARY_DISPLAY.id,
      offsetX: 0,
      offsetY: 0,
      width: 2080,
      height: 1440,
    },
  });

  expect(controller.isOpen()).toBe(false);
});

test("quick press: outside click with null or omitted ownerBounds closes the unpinned popup", () => {
  const first = createOpenHarness();
  first.emitPress({
    displayId: PRIMARY_DISPLAY.id,
    offsetX: 100,
    offsetY: 100,
    ownerBounds: null,
  });
  expect(first.controller.isOpen()).toBe(false);

  const second = createOpenHarness();
  second.emitPress({
    displayId: PRIMARY_DISPLAY.id,
    offsetX: 100,
    offsetY: 100,
  });
  expect(second.controller.isOpen()).toBe(false);
});
