import { platform } from "nsh";
import { ScreenCaptureNative } from "langnext-native";
import { createLogger } from "../services/log";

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

/** Screen selection uses Win32 surfaces and snapshots, so only Windows offers it. */
export function canCaptureScreen(os: string): boolean {
  return os === "windows";
}

/** A rectangle in the app's screen coordinates: points, origin at the primary display's top left. */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The rectangle Core Graphics wants for a selection: the same pixels, with the origin at the
 * primary display's bottom left, because that is how the window server reports the screen.
 */
export function toCaptureRect(selection: ScreenRect, primaryHeight: number): ScreenRect {
  return {
    x: selection.x,
    y: primaryHeight - selection.y - selection.height,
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

/** Requests are numbered so one cancellation can never end another session. */
let nextRequestId = 1;

export const ScreenCapture: ScreenCapturePort = {
  async capture({ signal, overlay }) {
    if (!canCaptureScreen(platform.os)) return { status: "unavailable" };
    if (signal?.aborted) return { status: "cancelled" };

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
