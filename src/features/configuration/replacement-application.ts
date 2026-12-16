import { ConfigurationJournalNative } from "langnext-native";
import { withConfigurationRead } from "../../framework/configuration-access";
import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { removeRecovery } from "../../platform/configuration-crypto";
import { collectCredentials, type PortableCredential } from "./credentials";
import { previewReplacement } from "./replacement";
import {
  applyConfigurationJournal,
  cancelPreparedConfigurationJournal,
  newConfigurationTransactionId,
  readConfigurationJournalPayload,
  recoverConfigurationJournal,
  stageConfigurationJournal,
  type ConfigurationRecoveryOutcome,
} from "./recovery";
import type { ConfigurationReader } from "./result";
import { readConfigurationValue, type ConfigurationV1 } from "./snapshot";
import { buildConfigurationWriteEntries } from "./storage-reconstruction";

export class ConfigurationReplacementError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ConfigurationReplacementError";
    this.code = code;
  }
}

export interface StageConfigurationReplacementInput {
  previous: ConfigurationV1;
  next: ConfigurationV1;
  reader: ConfigurationReader;
  registry: IntegrationRegistry;
  credentials?: readonly PortableCredential[];
  /** Local credential snapshot read privately when the preview digest was built. */
  localCredentials?: readonly PortableCredential[];
  /** The private digest returned with the reviewed preview. */
  approvalDigest?: string;
  now?: string;
  /** Pre-reserved by sync before it persists its pending transfer ID. */
  transactionId?: string;
  /** Defaults to a local file import. Sync-originated replacements use sync. */
  origin?: "file" | "sync";
}

export type StageConfigurationReplacementResult =
  | { status: "staged"; transactionId: string }
  | { status: "unchanged" };

/**
 * Recaptures the current baseline and the affected old values under the stage A read guard,
 * checks the reviewed digest and writes only a sealed `prepared` journal entry. Live
 * configuration is never modified until the separate apply step.
 */
export async function stageConfigurationReplacement(
  input: StageConfigurationReplacementInput,
): Promise<StageConfigurationReplacementResult> {
  const transactionId = input.transactionId ?? newConfigurationTransactionId();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(transactionId)) {
    throw new ConfigurationReplacementError("invalid_transaction_id");
  }
  let expectedDigest = input.approvalDigest;
  if (expectedDigest !== undefined) {
    const computed = previewReplacement({
      current: input.previous,
      next: input.next,
      credentials: input.credentials,
      localCredentials: input.localCredentials,
    }).digest;
    if (computed !== expectedDigest) throw new ConfigurationReplacementError("stale_preview");
  }

  const guarded = await withConfigurationRead(async (isCurrent) => {
    const fresh = await readConfigurationValue(input.reader, input.registry);
    if (!fresh.ok) throw new ConfigurationReplacementError(fresh.issue.code);
    if (JSON.stringify(fresh.value) !== JSON.stringify(input.previous)) {
      throw new ConfigurationReplacementError("stale_preview");
    }
    if (input.localCredentials !== undefined) {
      const freshCredentials = await collectCredentials(fresh.value, {
        include: true,
        registry: input.registry,
      });
      if (!freshCredentials.ok) {
        throw new ConfigurationReplacementError("credential_read_failed");
      }
      if (JSON.stringify(freshCredentials.value) !== JSON.stringify(input.localCredentials)) {
        throw new ConfigurationReplacementError("stale_preview");
      }
    }

    const existing = await ConfigurationJournalNative.loadConfigurationJournal();
    if (existing !== null && existing.state !== "committed") {
      throw new ConfigurationReplacementError("pending_restore");
    }

    const entries = await buildConfigurationWriteEntries(
      input.previous,
      input.next,
      input.reader,
      input.registry,
      input.now,
      input.credentials,
    );
    if (entries.length === 0) return { status: "unchanged" as const };

    if (existing !== null) {
      const cleared = await ConfigurationJournalNative.clearConfigurationJournal(
        existing.transactionId,
      );
      if (!cleared) throw new ConfigurationReplacementError("pending_restore");
      try {
        await removeRecovery(existing.transactionId);
      } catch {
        // The old committed receipt is retired; an orphaned OS slot grants no access.
      }
    }

    const journalEntries = [];
    for (const entry of entries) {
      journalEntries.push({
        key: entry.key,
        previous: await input.reader.getItem(entry.key),
        next: entry.next,
      });
    }
    if (!isCurrent()) throw new ConfigurationReplacementError("busy");
    const payload = {
      version: 1 as const,
      transactionId,
      origin: input.origin ?? ("file" as const),
      entries: journalEntries,
      expected: input.next,
    };
    try {
      await stageConfigurationJournal(payload);
    } catch (error) {
      throw new ConfigurationReplacementError(
        error instanceof Error && error.message ? error.message : "journal_unavailable",
      );
    }
    if (!isCurrent()) {
      await cancelPreparedConfigurationJournal(payload.transactionId);
      throw new ConfigurationReplacementError("busy");
    }
    return { status: "staged" as const, transactionId: payload.transactionId };
  });
  if (!guarded.ok) throw new ConfigurationReplacementError("busy");
  return guarded.value;
}

/** Applies exactly one prepared journal entry. A committed or applying journal is handled by
 * the same recovery state machine and is never replayed as a new transaction. */
export async function applyPreparedConfigurationReplacement(): Promise<ConfigurationRecoveryOutcome> {
  const loaded = await readConfigurationJournalPayload();
  if (loaded === null) return { status: "none" };
  return applyConfigurationJournal(loaded.payload);
}

export interface ActivatePreparedOptions {
  reader: ConfigurationReader;
  registry: IntegrationRegistry;
}

/**
 * Next-launch activation of the single prepared journal. Compares every affected value,
 * including explicit absence, with its recorded original before any write, then verifies
 * the normalized portable snapshot against `expected` before the durable committed marker.
 */
export async function activatePreparedConfigurationReplacement(
  options: ActivatePreparedOptions,
): Promise<ConfigurationRecoveryOutcome> {
  const loaded = await readConfigurationJournalPayload();
  if (loaded === null) return { status: "none" };
  if (loaded.record.state !== "prepared") return recoverConfigurationJournal();
  for (const entry of loaded.payload.entries) {
    let current: string | null;
    try {
      current = await options.reader.getItem(entry.key);
    } catch {
      return { status: "blocked", code: "journal_read_failed" };
    }
    if (current !== entry.previous) {
      return { status: "review_required", transactionId: loaded.record.transactionId };
    }
  }
  const expected = loaded.payload.expected;
  return applyConfigurationJournal(loaded.payload, {
    verify: async () => {
      const snapshot = await readConfigurationValue(options.reader, options.registry);
      return snapshot.ok && JSON.stringify(snapshot.value) === JSON.stringify(expected);
    },
  });
}
