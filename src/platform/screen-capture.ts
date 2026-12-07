import { platform } from "nsh";
import { displays, Window } from "nsh/desktop";
import { ScreenCaptureNative } from "langnext-native";
import { createLogger } from "../services/log";
import { finishScreenSelection, requestScreenSelection } from "../app/screen-selection";

const log = createLogger("platform/screen-capture");

/** Instruction line and theme colors the native selection overlay draws. */
export interface ScreenCaptureOverlayConfig {
  /** Localized instruction shown on every display's overlay. */
  caption: string;
  /** Keyboard crosshair color, as `#rrggbbaa` or `#rrggbb`. */
  accentColor: string;
  /** Instruction text color, as `#rrggbbaa` or `#rrggbb`. */
  textColor: string;
  /** Fill behind the instruction text, as `#rrggbbaa` or `#rrggbb`. */
  backdropColor: string;
}

export type ScreenCaptureOutcome =
  | { status: "captured"; png: Uint8Array }
  | { status: "cancelled" }
  | { status: "tooLarge" }
  | { status: "failed" }
  /** The platform has no native selection surface. */
  | { status: "unavailable" };

/** One screen region selection: hides nothing itself, cancels through `signal`. */
export interface ScreenCapturePort {
  capture(options: {
    signal?: AbortSignal;
    overlay: ScreenCaptureOverlayConfig;
  }): Promise<ScreenCaptureOutcome>;
}

/** Windows draws its own Win32 surface; macOS draws one with the app's views. */
export function canCaptureScreen(os: string): boolean {
  return os === "windows" || os === "macos";
}

/** A rectangle in the app's screen coordinates: points, origin at the primary display's top left. */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The rectangle to capture for a selection.
 *
 * `CGWindowListCreateImage` takes screen coordinates with the origin at the primary display's
 * top left and Y growing down, which is the same space the app's displays report, so the
 * rectangle passes through unchanged. The `primaryHeight` argument stays in the signature
 * because the platform's own coordinate flip is the one thing this adapter owns.
 */
export function toCaptureRect(selection: ScreenRect, _primaryHeight: number): ScreenRect {
  return {
    x: selection.x,
    y: selection.y,
    width: selection.width,
    height: selection.height,
  };
}

/**
 * Captures one rectangle of the screen as a PNG on macOS, where the selection surface is the
 * app's own; the other desktops answer `null` and keep their native surface.
 */
export async function captureScreenRect(
  selection: ScreenRect,
  primaryHeight: number,
): Promise<Uint8Array | null> {
  if (platform.os !== "macos") return null;
  const rect = toCaptureRect(selection, primaryHeight);
  try {
    return (await ScreenCaptureNative.captureRect(rect.x, rect.y, rect.width, rect.height)) ?? null;
  } catch (error) {
    log.warn("Could not capture the screen region.", error);
    return null;
  }
}

/** The overlay closes before the capture, so the pixels never include the surface itself. */
const OVERLAY_CLOSE_TIMEOUT_MS = 400;
const OVERLAY_CLOSE_POLL_MS = 8;

/** Waits for every selection window to be gone, or gives up after a short bound. */
async function waitForSelectionSurfaceClosed(displayIds: readonly string[]): Promise<void> {
  const deadline = Date.now() + OVERLAY_CLOSE_TIMEOUT_MS;
  const stillOpen = () =>
    displayIds.some((id) => {
      const state = Window.get(`screen-selection-${id}`)?.state();
      return state !== null && state !== undefined && state.visible !== false;
    });
  while (stillOpen()) {
    if (Date.now() >= deadline) {
      log.warn("The selection surface was still visible when the capture began.");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, OVERLAY_CLOSE_POLL_MS));
  }
}

/** Requests are numbered so one cancellation can never end another session. */
let nextRequestId = 1;

export const ScreenCapture: ScreenCapturePort = {
  async capture({ signal, overlay }) {
    if (!canCaptureScreen(platform.os)) return { status: "unavailable" };
    if (signal?.aborted) return { status: "cancelled" };
    if (platform.os === "macos") {
      const selection = await requestScreenSelection(overlay);
      if (signal?.aborted || selection === null) {
        finishScreenSelection(null);
        return { status: "cancelled" };
      }
      const primary = displays().find((display) => display.primary);
      await waitForSelectionSurfaceClosed(displays().map((display) => display.id));
      const png = await captureScreenRect(
        {
          x: selection.origin.x,
          y: selection.origin.y,
          width: selection.size.width,
          height: selection.size.height,
        },
        primary?.bounds.size.height ?? 0,
      );
      return png === null ? { status: "failed" } : { status: "captured", png };
    }

    const requestId = nextRequestId;
    nextRequestId += 1;
    const cancel = () => {
      ScreenCaptureNative.cancel(requestId);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const result = await ScreenCaptureNative.capture(requestId, overlay);
      if (result.status === "captured" && result.png) {
        return { status: "captured", png: result.png };
      }
      if (result.status === "tooLarge") return { status: "tooLarge" };
      if (result.status === "cancelled") return { status: "cancelled" };
      return { status: "failed" };
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  },
};
