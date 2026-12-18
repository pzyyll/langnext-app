/** Plain, non-secret preferences that select the active sync account and automation. */
export const SYNC_ACCOUNT_STORAGE_KEY = "settings.sync.account";
export const SYNC_ACCOUNT_EMAIL_STORAGE_KEY = "settings.sync.accountEmail";
export const SYNC_AUTO_STORAGE_KEY = "settings.sync.auto";
export const SYNC_AUTO_ACCOUNT_STORAGE_KEY = "settings.sync.auto.account";

export interface SyncPreferencesReader {
  getItem(key: string): Promise<string | null>;
}

export interface SyncPreferencesStorage extends SyncPreferencesReader {
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** True only when automation is enabled and bound to the exact verified active account. */
export async function isAutomaticSyncEnabledForAccount(
  reader: SyncPreferencesReader,
  account: string | null,
): Promise<boolean> {
  if (account === null || account.length === 0) return false;
  const [enabled, boundAccount] = await Promise.all([
    reader.getItem(SYNC_AUTO_STORAGE_KEY),
    reader.getItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY),
  ]);
  return enabled === "true" && boundAccount === account;
}

export async function saveAutomaticSyncPreference(
  storage: SyncPreferencesStorage,
  account: string | null,
  enabled: boolean,
): Promise<void> {
  if (enabled && account !== null && account.length > 0) {
    await storage.setItem(SYNC_AUTO_STORAGE_KEY, "true");
    await storage.setItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY, account);
    return;
  }
  await storage.setItem(SYNC_AUTO_STORAGE_KEY, "false");
  await storage.removeItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY);
}

export async function clearAutomaticSyncPreference(
  storage: Pick<SyncPreferencesStorage, "removeItem">,
): Promise<void> {
  await storage.removeItem(SYNC_AUTO_STORAGE_KEY).catch(() => {});
  await storage.removeItem(SYNC_AUTO_ACCOUNT_STORAGE_KEY).catch(() => {});
}
