import { ConfigurationJournalNative, SyncLedgerNative } from "langnext-native";

/**
 * Bridges native SQLite journal and sync ledger calls from a headless app's
 * isolated dataDir (NSH 0.12.0+) back to the test runner's native context so
 * tests can seed and inspect state across `open()`.
 */
export function sharedNativeJournalModules() {
  return {
    "SyncLedgerNative.loadSyncLedger": (account: string) =>
      SyncLedgerNative.loadSyncLedger(account),
    "SyncLedgerNative.saveSyncLedger": (account: string, envelope: string) =>
      SyncLedgerNative.saveSyncLedger(account, envelope),
    "SyncLedgerNative.removeSyncLedger": (account: string) =>
      SyncLedgerNative.removeSyncLedger(account),
    "ConfigurationJournalNative.loadConfigurationJournal": () =>
      ConfigurationJournalNative.loadConfigurationJournal(),
    "ConfigurationJournalNative.writeConfigurationJournal": (
      transactionId: string,
      state: string,
      envelope: string,
    ) => ConfigurationJournalNative.writeConfigurationJournal(transactionId, state, envelope),
    "ConfigurationJournalNative.exchangeCommittedConfigurationJournal": (
      expectedTransactionId: string,
      transactionId: string,
      envelope: string,
    ) =>
      ConfigurationJournalNative.exchangeCommittedConfigurationJournal(
        expectedTransactionId,
        transactionId,
        envelope,
      ),
    "ConfigurationJournalNative.clearConfigurationJournal": (transactionId: string) =>
      ConfigurationJournalNative.clearConfigurationJournal(transactionId),
  };
}
