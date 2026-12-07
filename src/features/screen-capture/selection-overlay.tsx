import { signal, Text, View, type Bounds, type Point } from "nsh";
import { Window, type Display } from "nsh/desktop";
import { t } from "nsh/i18n";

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

/**
 * The same color at a given alpha, for the surface's dimming.
 *
 * A theme token arrives as `#rrggbb` or `#rrggbbaa`; appending a suffix to the latter would
 * build a ten-digit value the renderer rejects, so the alpha is replaced instead.
 */
export function withAlpha(color: string, alpha: string): string {
  const match = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(color.trim());
  if (match === null) return color;
  const hex = color.trim().slice(1);
  const rgb =
    hex.length === 3
      ? hex
          .split("")
          .map((part) => part + part)
          .join("")
      : hex.slice(0, 6);
  return `#${rgb}${alpha}`;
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
              class="relative flex-1"
              // The dimming, the crosshair and the selection outline are pointer-driven colors.
              style={{ backgroundColor: withAlpha(props.backdropColor, "66") }}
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
              <View
                class="absolute top-4 self-center rounded-full px-3 py-1"
                style={{ backgroundColor: props.backdropColor }}
              >
                <Text class="text-xs" style={{ color: props.textColor }}>
                  {t("ocr.capture.instructionMacos")}
                </Text>
              </View>
              <If when={local() !== null}>
                <View
                  class="absolute border-2"
                  style={{
                    left: local()?.origin.x ?? 0,
                    top: local()?.origin.y ?? 0,
                    width: local()?.size.width ?? 0,
                    height: local()?.size.height ?? 0,
                    borderColor: props.accentColor,
                  }}
                />
              </If>
            </View>
          </Window>
        );
      }}
    </Each>
  );
}
