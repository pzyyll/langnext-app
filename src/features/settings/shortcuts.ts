import { signal, Storage, type KeyEvent } from "nsh";
import { canCaptureScreen } from "../../platform/screen-capture";
import { canReadSelectionText } from "../../platform/selection-text";
import type { GlobalShortcutModule } from "nsh/desktop";
import { createLogger } from "../../services/log";

const log = createLogger("settings/shortcuts");

export const DEFAULT_QUICK_TRANSLATE_SHORTCUT = "alt+shift+d";
export const QUICK_TRANSLATE_SHORTCUT_STORAGE_KEY = "settings.shortcuts.quickTranslate";
export const DEFAULT_SCREENSHOT_TRANSLATE_SHORTCUT = "alt+s";
export const SCREENSHOT_TRANSLATE_SHORTCUT_STORAGE_KEY = "settings.shortcuts.screenshotTranslate";
export const DEFAULT_SELECTION_TRANSLATE_SHORTCUT = "alt+d";
export const SELECTION_TRANSLATE_SHORTCUT_STORAGE_KEY = "settings.shortcuts.selectionTranslate";
const UNASSIGNED_SHORTCUT = "";

/**
 * macOS takes Command chords: a global Command+S or Command+D would take Save and
 * Don't Save from every application, so each action gets its own shifted letter.
 */
const APPLE_QUICK_TRANSLATE_SHORTCUT = "shift+win+d";
const APPLE_SCREENSHOT_TRANSLATE_SHORTCUT = "shift+win+s";
const APPLE_SELECTION_TRANSLATE_SHORTCUT = "shift+win+t";

export const TRANSLATION_SHORTCUTS = {
  "quick-translate": {
    defaultChord: DEFAULT_QUICK_TRANSLATE_SHORTCUT,
    appleChord: APPLE_QUICK_TRANSLATE_SHORTCUT,
    storageKey: QUICK_TRANSLATE_SHORTCUT_STORAGE_KEY,
    labelKey: "settings.shortcuts.quickTranslate",
  },
  "screenshot-translate": {
    defaultChord: DEFAULT_SCREENSHOT_TRANSLATE_SHORTCUT,
    appleChord: APPLE_SCREENSHOT_TRANSLATE_SHORTCUT,
    storageKey: SCREENSHOT_TRANSLATE_SHORTCUT_STORAGE_KEY,
    labelKey: "settings.shortcuts.screenshotTranslate",
  },
  "selection-translate": {
    defaultChord: DEFAULT_SELECTION_TRANSLATE_SHORTCUT,
    appleChord: APPLE_SELECTION_TRANSLATE_SHORTCUT,
    storageKey: SELECTION_TRANSLATE_SHORTCUT_STORAGE_KEY,
    labelKey: "settings.shortcuts.selectionTranslate",
  },
} as const;

export type TranslationShortcutId = keyof typeof TRANSLATION_SHORTCUTS;

/** Apple platforms draw their shortcuts as glyphs, which the app's labels follow. */
export function usesAppleKeys(os: string): boolean {
  return os === "macos" || os === "ios";
}

/** Whether the action behind a shortcut runs on `os` today. */
export function translationShortcutAvailable(id: TranslationShortcutId, os: string): boolean {
  switch (id) {
    case "quick-translate":
      return os === "windows" || os === "macos";
    case "screenshot-translate":
      return canCaptureScreen(os);
    case "selection-translate":
      return canReadSelectionText(os);
  }
}

/** The chord an action starts with on `os`. */
export function defaultTranslationShortcut(id: TranslationShortcutId, os: string): string {
  const definition = TRANSLATION_SHORTCUTS[id];
  return usesAppleKeys(os) ? definition.appleChord : definition.defaultChord;
}

const MODIFIERS = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", win: "Win" } as const;
const MODIFIER_ORDER = Object.keys(MODIFIERS) as (keyof typeof MODIFIERS)[];

/** Apple writes its modifiers in this order, and loses the plain ones to glyphs. */
const APPLE_MODIFIERS = { ctrl: "\u2303", alt: "\u2325", shift: "\u21e7", win: "\u2318" } as const;

/** `Alt+Shift+D` on Windows, `⇧⌘D` on macOS. */
export function formatShortcut(shortcut: string, os: string): string {
  const parts = shortcut.split("+");
  const key = parts.pop()?.toUpperCase() ?? "";
  if (!usesAppleKeys(os)) {
    const modifiers = parts.map(
      (part) => MODIFIERS[part as keyof typeof MODIFIERS] ?? part.toUpperCase(),
    );
    return [...modifiers, key].join("+");
  }
  const modifiers = MODIFIER_ORDER.filter((modifier) => parts.includes(modifier));
  return `${modifiers.map((modifier) => APPLE_MODIFIERS[modifier]).join("")}${key}`;
}

/** Normalizes a single chord. The copy chord belongs to the fixed double-copy trigger. */
export function parseQuickTranslateShortcut(value: string): string | null {
  const parts = value
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const key = parts.pop()!;
  const modifiers = MODIFIER_ORDER.filter((modifier) => parts.includes(modifier));
  if (
    !/^(?:[a-z0-9]|f(?:[1-9]|1[01]))$/.test(key) ||
    modifiers.length !== parts.length ||
    !modifiers.some((modifier) => modifier !== "shift")
  ) {
    return null;
  }
  const chord = [...modifiers, key].join("+");
  // Ctrl+C copies on Windows and Linux; Command+C does on Apple platforms.
  return chord === "ctrl+c" || chord === "win+c" ? null : chord;
}

export function recordQuickTranslateShortcut(event: KeyEvent): string | null | undefined {
  const { key, code, modifiers, repeat } = event;
  if (repeat || ["Control", "Alt", "Shift", "Meta", "Tab", "Enter", " "].includes(key)) {
    return undefined;
  }

  // Shift can report a symbol (e.g. "!" for Digit1). Retain the underlying digit.
  const digit = /^Digit([0-9])$/.exec(code)?.[1];
  return parseQuickTranslateShortcut(
    [
      modifiers.control && "ctrl",
      modifiers.alt && "alt",
      modifiers.shift && "shift",
      modifiers.platform && "win",
      digit ?? key,
    ]
      .filter(Boolean)
      .join("+"),
  );
}

export type TranslationShortcutBinding = Pick<GlobalShortcutModule, "register" | "unregister">;
type ShortcutSaveError = "invalid" | "unavailable" | "saveError";

/** Owns the chosen chord and its native registration for one action. */
export function createTranslationShortcutSetting(
  id: TranslationShortcutId,
  defaultChord: string,
  binding: TranslationShortcutBinding,
  onPress: () => void,
  shouldSuppress: () => boolean,
  claimed: Set<string>,
) {
  const { storageKey } = TRANSLATION_SHORTCUTS[id];
  const shortcut = signal<string | null>(defaultChord);
  const busy = signal(true);
  const unavailable = signal(false);
  const recording = signal(false);
  let active: string | null = null;
  let pending: string | null = null;
  let disposed = false;

  function unregister(chord: string | null) {
    if (chord === null) return;
    try {
      binding.unregister(chord);
    } catch {
      // A native window may already be closing. Its stale callback cannot activate the popup.
    } finally {
      claimed.delete(chord);
    }
  }

  async function register(chord: string): Promise<boolean> {
    // NSH replaces the callback if this application registers the same chord twice.
    if (claimed.has(chord)) return false;
    claimed.add(chord);
    pending = chord;
    try {
      return await binding.register(chord, () => {
        if (!disposed && active === chord && !shouldSuppress()) onPress();
      });
    } catch {
      return false;
    }
  }

  async function load(): Promise<void> {
    try {
      const saved = await Storage.getItem(storageKey);
      if (!disposed && saved !== null) {
        shortcut.set(
          saved === UNASSIGNED_SHORTCUT
            ? null
            : (parseQuickTranslateShortcut(saved) ?? defaultChord),
        );
      }
    } catch {
      // Use the default if storage is not readable at startup.
    }
  }

  async function start(): Promise<void> {
    if (disposed) return;
    const chord = shortcut();
    if (chord === null) {
      busy.set(false);
      return;
    }
    const accepted = await register(chord);
    if (disposed) return;
    if (accepted) {
      active = chord;
      log.info("Registered the shortcut", { id, chord });
    } else {
      // A chord another app holds is refused; the row shows it, and the log keeps the reason.
      log.warn("The system refused the shortcut", { id, chord });
      unregister(pending);
    }
    pending = null;
    unavailable.set(!accepted);
    busy.set(false);
  }

  async function save(value: string | null): Promise<ShortcutSaveError | null> {
    if (busy() || disposed) return null;
    const chord = value === null ? null : parseQuickTranslateShortcut(value);
    if (value !== null && chord === null) return "invalid";
    if (chord === shortcut() && chord === active) return null;

    busy.set(true);
    try {
      if (chord !== null && !(await register(chord))) return "unavailable";
      if (disposed) return null;
      if (shortcut() !== chord) {
        try {
          await Storage.setItem(storageKey, chord ?? UNASSIGNED_SHORTCUT);
        } catch {
          return "saveError";
        }
      }
      if (disposed) return null;

      // Do not give back the old binding until the setting is saved.
      const previous = active;
      active = chord;
      pending = null;
      unregister(previous);
      shortcut.set(chord);
      unavailable.set(false);
      return null;
    } finally {
      if (!disposed) {
        unregister(pending);
        pending = null;
        busy.set(false);
      }
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unregister(pending);
    unregister(active);
  }

  return {
    shortcut,
    busy,
    unavailable,
    load,
    start,
    save,
    dispose,
    recording,
    setRecording: (value: boolean) => recording.set(value),
  };
}

/** One action's setting, which registers itself and goes with the shell. */
export type TranslationShortcutOwner = ReturnType<typeof createTranslationShortcutSetting>;

/** The shortcut settings the platform offers; an unavailable action has none. */
export type TranslationShortcutSettings = Partial<
  Record<TranslationShortcutId, TranslationShortcutOwner>
>;

/** What the shell keeps of the registered shortcuts. */
export interface TranslationShortcutRegistration {
  settings: TranslationShortcutSettings;
  /** Whether the user is recording a chord in the settings window. */
  isRecordingInForeground: () => boolean;
}

export type TranslationShortcutSetting = Pick<
  TranslationShortcutOwner,
  "shortcut" | "busy" | "unavailable" | "save" | "recording" | "setRecording"
>;
