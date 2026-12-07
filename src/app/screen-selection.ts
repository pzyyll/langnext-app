import { signal, type Bounds } from "nsh";

/** The pending request's answer, or null when no surface is up. */
let settle: ((selection: Bounds | null) => void) | null = null;

/** Whether the selection surface should be on screen. */
export const screenSelectionOpen = signal(false);

/** Asks the user for a screen rectangle; `null` when they cancel. */
export function requestScreenSelection(): Promise<Bounds | null> {
  return new Promise((resolve) => {
    settle?.(null);
    settle = resolve;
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
