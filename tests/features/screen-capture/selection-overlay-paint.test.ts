import { expect, test } from "nsh/test";
import type { CanvasPaint } from "nsh";
import {
  drawSelectionOverlay,
  type SelectionCanvasContext,
} from "../../../src/features/screen-capture/selection-overlay";

/** Minimal pixel grid recording `clearRect` and `fillRect` calls like a 2D canvas. */
function createPixelSurface(width: number, height: number) {
  const pixels = Array.from({ length: width * height }, () => "transparent");
  let fillStyle: CanvasPaint = "#000000";

  const paintRect = (x: number, y: number, w: number, h: number, color: string) => {
    const startX = Math.max(0, Math.floor(x));
    const endX = Math.min(width, Math.ceil(x + w));
    const startY = Math.max(0, Math.floor(y));
    const endY = Math.min(height, Math.ceil(y + h));
    for (let py = startY; py < endY; py += 1) {
      for (let px = startX; px < endX; px += 1) {
        pixels[py * width + px] = color;
      }
    }
  };

  const context: SelectionCanvasContext = {
    get fillStyle(): CanvasPaint {
      return fillStyle;
    },
    set fillStyle(value: CanvasPaint) {
      fillStyle = value;
    },
    clearRect(x, y, w, h) {
      paintRect(x, y, w, h, "transparent");
    },
    fillRect(x, y, w, h) {
      paintRect(x, y, w, h, typeof fillStyle === "string" ? fillStyle : "non-string");
    },
  };

  return {
    context,
    pixel(x: number, y: number): string {
      return pixels[y * width + x] ?? "out-of-bounds";
    },
  };
}

test("overlay mask dims only unselected area and keeps the selection interior clear", () => {
  const surface = createPixelSurface(40, 40);
  const mask = "#00000066";

  drawSelectionOverlay(surface.context, { width: 40, height: 40 }, null, mask);
  expect(surface.pixel(4, 4)).toBe(mask);
  expect(surface.pixel(20, 20)).toBe(mask);

  drawSelectionOverlay(
    surface.context,
    { width: 40, height: 40 },
    { origin: { x: 10, y: 10 }, size: { width: 20, height: 20 } },
    mask,
  );
  // Outside the selection stays covered by the 40% black mask.
  expect(surface.pixel(4, 4)).toBe(mask);
  expect(surface.pixel(9, 20)).toBe(mask);
  expect(surface.pixel(30, 20)).toBe(mask);
  expect(surface.pixel(20, 9)).toBe(mask);
  expect(surface.pixel(20, 30)).toBe(mask);
  // Selection interior stays completely transparent (unmasked).
  expect(surface.pixel(20, 20)).toBe("transparent");
  expect(surface.pixel(11, 11)).toBe("transparent");
  expect(surface.pixel(28, 28)).toBe("transparent");
});

test("overlay selection frame draws 1pt alternating black and white dashes around the clear interior", () => {
  const surface = createPixelSurface(40, 40);
  const mask = "#00000066";

  drawSelectionOverlay(
    surface.context,
    { width: 40, height: 40 },
    { origin: { x: 8, y: 8 }, size: { width: 16, height: 16 } },
    mask,
  );

  expect(surface.pixel(7, 16)).toBe(mask);
  expect(surface.pixel(9, 16)).toBe("transparent");
  expect(surface.pixel(16, 16)).toBe("transparent");
  expect(surface.pixel(22, 16)).toBe("transparent");

  const assertDashedEdge = (samples: string[]) => {
    const runs: { color: string; count: number }[] = [];
    for (const color of samples) {
      expect(color === "#000000" || color === "#ffffff").toBe(true);
      const last = runs[runs.length - 1];
      if (last && last.color === color) last.count += 1;
      else runs.push({ color, count: 1 });
    }
    expect(runs.some((run) => run.color === "#000000")).toBe(true);
    expect(runs.some((run) => run.color === "#ffffff")).toBe(true);
    expect(runs.every((run) => run.count <= 6)).toBe(true);
  };

  const leftEdge = Array.from({ length: 14 }, (_, i) => surface.pixel(8, 9 + i));
  const rightEdge = Array.from({ length: 14 }, (_, i) => surface.pixel(23, 9 + i));
  const topEdge = Array.from({ length: 14 }, (_, i) => surface.pixel(9 + i, 8));
  const bottomEdge = Array.from({ length: 14 }, (_, i) => surface.pixel(9 + i, 23));

  assertDashedEdge(leftEdge);
  assertDashedEdge(rightEdge);
  assertDashedEdge(topEdge);
  assertDashedEdge(bottomEdge);
});

test("dashed frame keeps its pattern anchored to the display origin while resizing", () => {
  const sampleEdge = (
    origin: { x: number; y: number },
    size: { width: number; height: number },
    horizontal: boolean,
  ): string[] => {
    const surface = createPixelSurface(40, 40);
    drawSelectionOverlay(surface.context, { width: 40, height: 40 }, { origin, size }, "#00000066");
    if (horizontal) {
      return Array.from({ length: size.width }, (_, i) => surface.pixel(origin.x + i, origin.y));
    }
    return Array.from({ length: size.height }, (_, i) => surface.pixel(origin.x, origin.y + i));
  };

  const wider = sampleEdge({ x: 8, y: 8 }, { width: 16, height: 16 }, true);
  const narrow = sampleEdge({ x: 10, y: 8 }, { width: 14, height: 16 }, true);
  expect(wider.every((color) => color === "#000000" || color === "#ffffff")).toBe(true);
  expect(narrow).toEqual(wider.slice(2));

  const taller = sampleEdge({ x: 8, y: 8 }, { width: 16, height: 16 }, false);
  const shorter = sampleEdge({ x: 8, y: 10 }, { width: 16, height: 14 }, false);
  expect(taller.every((color) => color === "#000000" || color === "#ffffff")).toBe(true);
  expect(shorter).toEqual(taller.slice(2));
});

test("empty or sub-pixel selection keeps full mask and draws no frame", () => {
  const surface = createPixelSurface(24, 24);
  const mask = "#00000066";

  drawSelectionOverlay(
    surface.context,
    { width: 24, height: 24 },
    { origin: { x: 8, y: 8 }, size: { width: 0.5, height: 10 } },
    mask,
  );
  expect(surface.pixel(8, 12)).toBe(mask);
  expect(surface.pixel(12, 12)).toBe(mask);
});
