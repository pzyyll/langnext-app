import {
  Canvas,
  signal,
  Text,
  token,
  View,
  type Bounds,
  type CanvasPaint,
  type CanvasSize,
  type Point,
} from "nsh";
import { Window, type Display } from "nsh/desktop";
import { t } from "nsh/i18n";

/** Minimal 2D drawing target used by the selection overlay and its unit tests. */
export interface SelectionCanvasContext {
  fillStyle: CanvasPaint;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
}

/** One drag in progress: where it started and where the pointer is, in the surface's own points. */
interface SelectionDrag {
  display: string;
  start: Point;
  current: Point;
}

export interface ScreenSelectionSurfaceProps {
  /** The displays the user may select on; the surface covers each of them. */
  displays: readonly Display[];
  /** Keyboard crosshair color, as `#rrggbbaa` or `#rrggbb`. */
  accentColor: string;
  /** Instruction text color. */
  textColor: string;
  /** Fill behind the instruction text. */
  backdropColor: string;
  /** The confirmed selection, in the app's screen points. */
  onConfirm: (selection: Bounds) => void;
  onCancel: () => void;
}

/** Thickness and dash length of the selection frame, aligned with Win32 `screen_capture/windows.rs`. */
const FRAME_STROKE = 1;
const FRAME_DASH = 6;
// Pure black and white raster dashes keep the boundary readable over any screen content.
const FRAME_DARK_DASH = "#000000";
const FRAME_LIGHT_DASH = "#ffffff";

/**
 * Paints the selection edge as alternating dark and light dashes, matching Windows
 * `draw_selection_frame`. Dash positions come from the display origin, so resizing reveals or
 * hides dashes instead of sliding them.
 */
function drawSelectionFrame(
  cx: SelectionCanvasContext,
  left: number,
  top: number,
  right: number,
  bottom: number,
): void {
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return;
  const stroke = Math.max(1, Math.min(FRAME_STROKE, width / 2, height / 2));

  const edges: readonly [from: number, to: number, horizontal: boolean, band: number][] = [
    [left, right, true, top],
    [top, bottom, false, right - stroke],
    [left, right, true, bottom - stroke],
    [top, bottom, false, left],
  ];

  for (const [from, to, horizontal, band] of edges) {
    let index = Math.floor(from / FRAME_DASH);
    while (index * FRAME_DASH < to) {
      const dashStart = Math.max(index * FRAME_DASH, from);
      const dashEnd = Math.min((index + 1) * FRAME_DASH, to);
      if (dashEnd > dashStart) {
        cx.fillStyle = ((index % 2) + 2) % 2 === 0 ? FRAME_DARK_DASH : FRAME_LIGHT_DASH;
        if (horizontal) {
          cx.fillRect(dashStart, band, dashEnd - dashStart, stroke);
        } else {
          cx.fillRect(band, dashStart, stroke, dashEnd - dashStart);
        }
      }
      index += 1;
    }
  }
}

/**
 * Paints the non-selection black transparent mask around `selection` and the dashed frame around
 * the selection edge, keeping the interior completely clear.
 */
export function drawSelectionOverlay(
  cx: SelectionCanvasContext,
  size: CanvasSize,
  selection: Bounds | null,
  maskColor: string,
): void {
  const width = Math.max(0, size.width);
  const height = Math.max(0, size.height);
  cx.clearRect(0, 0, width, height);
  if (width <= 0 || height <= 0) return;

  cx.fillStyle = maskColor;
  if (selection === null || selection.size.width < 1 || selection.size.height < 1) {
    cx.fillRect(0, 0, width, height);
    return;
  }

  const left = Math.max(0, Math.min(width, Math.round(selection.origin.x)));
  const top = Math.max(0, Math.min(height, Math.round(selection.origin.y)));
  const right = Math.max(0, Math.min(width, Math.round(selection.origin.x + selection.size.width)));
  const bottom = Math.max(
    0,
    Math.min(height, Math.round(selection.origin.y + selection.size.height)),
  );
  if (right - left < 1 || bottom - top < 1) {
    cx.fillRect(0, 0, width, height);
    return;
  }

  // Four non-overlapping outer bands leave the selected rectangle completely unmasked.
  if (top > 0) cx.fillRect(0, 0, width, top);
  if (bottom < height) cx.fillRect(0, bottom, width, height - bottom);
  if (left > 0) cx.fillRect(0, top, left, bottom - top);
  if (right < width) cx.fillRect(right, top, width - right, bottom - top);

  drawSelectionFrame(cx, left, top, right, bottom);
}

/** The animated outline of a drag: normalized so either direction reads the same. */
function selectionBounds(drag: SelectionDrag): Bounds {
  const left = Math.min(drag.start.x, drag.current.x);
  const top = Math.min(drag.start.y, drag.current.y);
  return {
    origin: { x: left, y: top },
    size: {
      width: Math.abs(drag.current.x - drag.start.x),
      height: Math.abs(drag.current.y - drag.start.y),
    },
  };
}

/**
 * The macOS selection surface: one transparent window per display, drawn by the app.
 *
 * The window server reports the screen once the surface has closed, so the app captures the
 * confirmed rectangle itself (`ScreenCaptureNative.captureRect`) instead of drawing a snapshot
 * under the surface as Windows does.
 */
export function ScreenSelectionSurface(props: ScreenSelectionSurfaceProps) {
  const drag = signal<SelectionDrag | null>(null);
  const visible = signal(true);
  // A mouse drag reports its release on `onMouseUp`, and cancels the press early on
  // `onPressUp`; a touch drag reports only the press, so it is the release there.
  let mouseDrag = false;

  const close = (confirmed: Bounds | null) => {
    if (!visible()) return;
    visible.set(false);
    drag.set(null);
    if (confirmed === null) props.onCancel();
    else props.onConfirm(confirmed);
  };

  const begin = (display: Display, point: Point) => {
    drag.set({ display: display.id, start: point, current: point });
  };

  const move = (display: Display, point: Point) => {
    const current = drag();
    // A drag belongs to the display it started on, as the capture does.
    if (!current || current.display !== display.id) return;
    if (current.current.x === point.x && current.current.y === point.y) return;
    drag.set({ ...current, current: point });
  };

  const end = (display: Display, point: Point) => {
    const current = drag();
    if (!current || current.display !== display.id) return;
    const local = selectionBounds({ ...current, current: point });
    drag.set(null);
    if (local.size.width < 1 || local.size.height < 1) {
      close(null);
      return;
    }
    close({
      origin: {
        x: display.bounds.origin.x + local.origin.x,
        y: display.bounds.origin.y + local.origin.y,
      },
      size: local.size,
    });
  };

  return (
    <Each of={props.displays} key={(display) => display.id}>
      {(display, index) => {
        const current = () => {
          const value = drag();
          return value && value.display === display().id ? value : null;
        };
        const local = () => {
          const value = current();
          return value === null ? null : selectionBounds(value);
        };
        return (
          <Window
            id={`screen-selection-${display().id}`}
            open={visible()}
            title={t("app.name")}
            kind="overlay"
            frame="none"
            transparent={true}
            level="floating"
            // An overlay passes the pointer through by default; this one drags with it.
            pointerEvents="auto"
            taskbar={false}
            closable={false}
            focusable={true}
            activate={index() === 0}
            closeOnEscape={true}
            defaultPosition={{
              x: display().bounds.origin.x,
              y: display().bounds.origin.y,
            }}
            defaultSize={{
              width: display().bounds.size.width,
              height: display().bounds.size.height,
            }}
            onOpenChange={({ open }) => {
              if (!open) close(null);
            }}
          >
            <View
              testID={`screen-selection-surface-${display().id}`}
              class="relative flex-1 cursor-crosshair"
              onPressDown={(event) => {
                mouseDrag = false;
                begin(display(), event.pagePosition);
              }}
              onMouseMove={(event) => {
                if (event.pressedButton === "left") mouseDrag = true;
                move(display(), event.pagePosition);
              }}
              onMouseUp={(event) => end(display(), event.pagePosition)}
              onPressUp={(event) => {
                if (!mouseDrag) end(display(), event.pagePosition);
              }}
            >
              <Canvas
                testID={`screen-selection-canvas-${display().id}`}
                class="pointer-events-none absolute inset-0"
                draw={(cx, size) => {
                  drawSelectionOverlay(cx, size, local(), token("overlay"));
                }}
              />
              <View
                class="pointer-events-none absolute top-4 self-center rounded-full px-3 py-1"
                style={{ backgroundColor: props.backdropColor }}
              >
                <Text class="text-xs" style={{ color: props.textColor }}>
                  {t("ocr.capture.instructionMacos")}
                </Text>
              </View>
            </View>
          </Window>
        );
      }}
    </Each>
  );
}
