import { SystemPermissionsNative } from "langnext-native";
import { createLogger } from "../services/log";

const log = createLogger("platform/system-permissions");

/** The grants macOS asks for beside its windows. */
export type SystemPermission = "screenRecording" | "inputMonitoring";

/** Whether the system grants an access, or waits for the user to switch it on. */
export type SystemPermissionState = "granted" | "denied";

/** The privacy pane that grants each access, in the form `openUrl` takes. */
export const SYSTEM_PERMISSION_PANES: Record<SystemPermission, string> = {
  screenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  inputMonitoring: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
};

/** macOS asks for the screen and the event stream; the other desktops take them directly. */
export function usesSystemPermission(os: string): boolean {
  return os === "macos";
}

/** The system's answer for this app; the other desktops are always granted. */
export async function systemPermissionState(
  permission: SystemPermission,
): Promise<SystemPermissionState> {
  try {
    return await (permission === "screenRecording"
      ? SystemPermissionsNative.screenRecording()
      : SystemPermissionsNative.inputMonitoring());
  } catch (error) {
    log.debug("Could not read the system permission", { permission, error });
    return "denied";
  }
}

/** Asks the system for the grant once; the user answers in System Settings. */
export async function requestSystemPermission(
  permission: SystemPermission,
): Promise<SystemPermissionState> {
  try {
    return await (permission === "screenRecording"
      ? SystemPermissionsNative.requestScreenRecording()
      : SystemPermissionsNative.requestInputMonitoring());
  } catch (error) {
    log.debug("Could not request the system permission", { permission, error });
    return "denied";
  }
}
