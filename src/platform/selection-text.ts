import { platform } from "nsh";
import { SelectionTextNative } from "langnext-native";
import { createLogger } from "../services/log";

const log = createLogger("platform/selection-text");

/** How one on-demand selection read ended. Only `selected` carries text. */
export type SelectionTextRead =
  | { status: "selected"; text: string }
  | { status: "noSelection" }
  | { status: "unavailable" }
  | { status: "stale" };

/** How one read may obtain the text. */
export interface SelectionTextReadOptions {
  /** Forbids the simulated copy: only UI Automation may answer. */
  uiaOnly?: boolean;
}

/** Reads the foreground selection captured by `snapshot`. Tests substitute this port. */
export interface SelectionTextPort {
  /** Opaque foreground target, or `null` when no window is in front. */
  snapshot(): string | null;
  /** Whether `target` still names the foreground window and its focused control. */
  isCurrent(target: string): boolean;
  /** Reads the selection captured in `target`. */
  read(target: string, options?: SelectionTextReadOptions): Promise<SelectionTextRead>;
}

/** Foreground selection uses UI Automation, so only Windows offers it. */
export function canReadSelectionText(os: string): boolean {
  return os === "windows";
}

/** Production reader. Copy fallback permission is sampled for each read. */
export function createSelectionTextPort(allowCopyFallback: () => boolean): SelectionTextPort {
  return {
    snapshot() {
      if (!canReadSelectionText(platform.os)) return null;
      try {
        return SelectionTextNative.snapshot();
      } catch (error) {
        log.debug("Could not capture the foreground target", error);
        return null;
      }
    },
    isCurrent(target) {
      if (!canReadSelectionText(platform.os)) return false;
      try {
        return SelectionTextNative.isCurrent(target);
      } catch (error) {
        log.debug("Could not compare the foreground target", error);
        return false;
      }
    },
    async read(target, options) {
      if (!canReadSelectionText(platform.os)) return { status: "unavailable" };
      const uiaOnly = options?.uiaOnly === true;
      const allowCopy = !uiaOnly && allowCopyFallback();
      let result: SelectionTextRead = { status: "unavailable" };
      try {
        const answer = await SelectionTextNative.read(target, allowCopy);
        if (answer.status === "selected" && typeof answer.text === "string") {
          result = { status: "selected", text: answer.text };
        } else if (
          answer.status === "noSelection" ||
          answer.status === "unavailable" ||
          answer.status === "stale"
        ) {
          result = { status: answer.status };
        }
      } catch (error) {
        log.debug("Selection read failed", error);
      }
      if (result.status !== "selected") {
        // The copy fallback stays off for the drag hint, and for a setting that never loaded:
        // this line says which of the two the failure had.
        const details = {
          status: result.status,
          uiaOnly,
          allowCopy,
          copyEnabled: allowCopyFallback(),
          target,
        };
        if (result.status === "unavailable") log.info("Selection read without text", details);
        else log.debug("Selection read without text", details);
      }
      return result;
    },
  };
}
