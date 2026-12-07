import { AppPathsNative } from "langnext-native";
import { createLogger } from "../services/log";

const log = createLogger("platform/folders");

/** A folder opens in the system file manager on the desktops. */
export function canOpenFolder(os: string): boolean {
  return os === "windows" || os === "macos";
}

/** Opens an existing folder in the system file manager; false when it could not. */
export async function openFolder(path: string): Promise<boolean> {
  try {
    return await AppPathsNative.openFolder(path);
  } catch (error) {
    log.warn("Could not open the folder.", error);
    return false;
  }
}
