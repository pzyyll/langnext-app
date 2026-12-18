import { signal, Storage } from "nsh";
import { createLogger } from "../../services/log";

/** Local backup scope choices. These decide which categories future backups read or apply. */
export const BACKUP_INCLUDE_CREDENTIALS_STORAGE_KEY = "settings.backup.includeCredentials";
export const BACKUP_INCLUDE_HISTORY_STORAGE_KEY = "settings.backup.includeHistory";

const log = createLogger("settings/backup-preferences");
const credentialsIncluded = signal(true);
const historyIncluded = signal(true);

export const backupIncludesCredentials = () => credentialsIncluded();
export const backupIncludesHistory = () => historyIncluded();

export async function loadBackupPreferences(): Promise<void> {
  try {
    const [credentials, history] = await Promise.all([
      Storage.getItem(BACKUP_INCLUDE_CREDENTIALS_STORAGE_KEY),
      Storage.getItem(BACKUP_INCLUDE_HISTORY_STORAGE_KEY),
    ]);
    credentialsIncluded.set(credentials !== "false");
    historyIncluded.set(history !== "false");
  } catch (error) {
    log.warn("Could not load backup preferences.", error);
  }
}

export async function selectBackupIncludeCredentials(included: boolean): Promise<void> {
  if (included === credentialsIncluded()) return;
  credentialsIncluded.set(included);
  try {
    await Storage.setItem(BACKUP_INCLUDE_CREDENTIALS_STORAGE_KEY, String(included));
  } catch (error) {
    log.warn("Could not save backup preference.", error);
  }
}

export async function selectBackupIncludeHistory(included: boolean): Promise<void> {
  if (included === historyIncluded()) return;
  historyIncluded.set(included);
  try {
    await Storage.setItem(BACKUP_INCLUDE_HISTORY_STORAGE_KEY, String(included));
  } catch (error) {
    log.warn("Could not save backup preference.", error);
  }
}
