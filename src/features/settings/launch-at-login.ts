import { signal } from "nsh";
import { Application } from "nsh/desktop";
import { t } from "nsh/i18n";

export function createLaunchAtLoginSetting() {
  const enabled = signal<boolean | null>(null);
  const pending = signal(false);
  const error = signal<string | null>(null);

  async function refresh() {
    try {
      enabled.set(await Application.launchAtLogin());
    } catch {
      enabled.set(null);
      error.set(t("settings.launchAtLogin.readError"));
    }
  }

  async function select(value: boolean) {
    if (pending() || enabled() === null) return;
    pending.set(true);
    error.set(null);
    try {
      await Application.setLaunchAtLogin(value);
    } catch {
      error.set(t("settings.launchAtLogin.error"));
    } finally {
      // The system may still require approval after a successful write.
      await refresh();
      if (enabled() !== value && !error()) error.set(t("settings.launchAtLogin.error"));
      pending.set(false);
    }
  }

  void refresh();
  return { enabled, pending, error, select };
}
