/** The key and modifiers a paste shortcut reports, as a view's `onKeyDown` gives them. */
export interface PasteShortcutEvent {
  key: string;
  modifiers: { control: boolean; platform: boolean };
  /** True when a mounted `captureKeys` policy already took this transition. */
  defaultPrevented: boolean;
}

/**
 * Whether one key transition is Ctrl+V (Windows, Linux, the web) or Cmd+V (macOS).
 * The Images page binds it on its own root so it applies only while that page has the
 * keyboard focus, and both the button and the shortcut call the same paste function.
 */
export function isPasteShortcut(event: PasteShortcutEvent): boolean {
  if (event.defaultPrevented) return false;
  if (!(event.modifiers.control || event.modifiers.platform)) return false;
  return event.key.toLowerCase() === "v";
}
