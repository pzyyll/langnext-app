import { setColorScheme, signal, Storage } from "nsh";
import { t } from "nsh/i18n";
import { beginConfigurationWrite } from "../../framework/configuration-access";
import { createLogger } from "../../services/log";

export type Appearance = "light" | "dark" | "system";

export const APPEARANCE_STORAGE_KEY = "settings.appearance";

const log = createLogger("settings/appearance");
const preference = signal<Appearance>("system");
const saveError = signal<string | null>(null);

export const appearance = () => preference();
export const appearanceError = () => saveError();

export function isAppearance(value: string | null): value is Appearance {
  return value === "light" || value === "dark" || value === "system";
}

export async function loadAppearance() {
  try {
    const saved = await Storage.getItem(APPEARANCE_STORAGE_KEY);
    const value = isAppearance(saved) ? saved : "system";
    preference.set(value);
    setColorScheme(value);
  } catch (error) {
    log.warn("Could not load appearance settings.", error);
  }
}

export async function selectAppearance(value: Appearance) {
  preference.set(value);
  setColorScheme(value);
  saveError.set(null);
  const write = beginConfigurationWrite("general");
  try {
    await Storage.setItem(APPEARANCE_STORAGE_KEY, value);
    write.commit();
  } catch {
    write.fail();
    saveError.set(t("settings.appearance.error"));
  }
}
