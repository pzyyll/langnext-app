import { signal, type Bounds } from "nsh";

/** Colors the surface draws with; the caller takes them from the theme tokens. */
export interface ScreenSelectionTheme {
  /** Instruction line and crosshair color. */
  textColor: string;
  /** Fill behind the instruction line. */
  backdropColor: string;
  /** Selection outline color. */
  accentColor: string;
}

/** The pending request's answer, or null when no surface is up. */
let settle: ((selection: Bounds | null) => void) | null = null;

/** Whether the selection surface should be on screen. */
export const screenSelectionOpen = signal(false);

/** The colors of the request in flight; the surface reads them while it is up. */
export const screenSelectionTheme = signal<ScreenSelectionTheme>({
  textColor: "#000000",
  backdropColor: "#ffffff",
  accentColor: "#000000",
});

/** Asks the user for a screen rectangle; `null` when they cancel. */
export function requestScreenSelection(theme?: ScreenSelectionTheme): Promise<Bounds | null> {
  return new Promise((resolve) => {
    settle?.(null);
    settle = resolve;
    if (theme) screenSelectionTheme.set(theme);
    screenSelectionOpen.set(true);
  });
}

/** Answers the pending request, closing the surface. */
export function finishScreenSelection(selection: Bounds | null): void {
  const answer = settle;
  settle = null;
  screenSelectionOpen.set(false);
  answer?.(selection);
}
