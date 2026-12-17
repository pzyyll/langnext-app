import { withConfigurationRead } from "../../framework/configuration-access";
import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { sha256Hex } from "../../platform/configuration-crypto";
import {
  collectCredentials,
  collectLocalCredentialBindings,
  type LocalCredentialBinding,
  type PortableCredential,
} from "./credentials";
import { previewReplacement } from "./replacement";
import {
  ConfigurationRecoveryError,
  applyConfigurationJournal,
  cancelPreparedConfigurationJournal,
  newConfigurationTransactionId,
  readConfigurationJournalPayload,
  recoverConfigurationJournal,
  stageConfigurationJournal,
  stageSuccessorConfigurationJournal,
  type ConfigurationJournalOrigin,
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

export interface UndoConfigurationPreview {
  transactionId: string;
  digest: string;
  changes: number;
}

export type UndoConfigurationPreviewResult =
  | { status: "available"; preview: UndoConfigurationPreview }
  | { status: "unavailable" }
  | { status: "stale" }
  | { status: "blocked"; code: string };

type UndoCapture =
  | {
      ok: true;
      transactionId: string;
      payload: NonNullable<Awaited<ReturnType<typeof readConfigurationJournalPayload>>>["payload"];
      target: ConfigurationV1;
      digest: string;
    }
  | { ok: false; status: "unavailable" | "stale" | "blocked"; code?: string };

async function captureUndoBasis(
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
): Promise<UndoCapture> {
  let loaded: Awaited<ReturnType<typeof readConfigurationJournalPayload>>;
  try {
    loaded = await readConfigurationJournalPayload();
  } catch {
    return { ok: false, status: "blocked", code: "journal_unreadable" };
  }
  if (loaded === null) return { ok: false, status: "unavailable" };
  if (loaded.record.state !== "committed") {
    return { ok: false, status: "blocked", code: "no_committed_transaction" };
  }
  if (loaded.payload.origin === "sync") {
    return { ok: false, status: "blocked", code: "pending_sync_receipt" };
  }
  const previousByKey = new Map(loaded.payload.entries.map((entry) => [entry.key, entry.previous]));
  for (const entry of loaded.payload.entries) {
    let current: string | null;
    try {
      current = await reader.getItem(entry.key);
    } catch {
      return { ok: false, status: "blocked", code: "journal_read_failed" };
    }
    if (current !== entry.next) return { ok: false, status: "stale" };
  }
  const target = await readConfigurationValue(
    {
      getItem: async (key: string) => {
        if (previousByKey.has(key)) return previousByKey.get(key) ?? null;
        return reader.getItem(key);
      },
    },
    registry,
  );
  if (!target.ok) return { ok: false, status: "blocked", code: target.issue.code };
  const digest = await sha256Hex(
    JSON.stringify({
      version: 1,
      transactionId: loaded.record.transactionId,
      entries: loaded.payload.entries,
      expected: target.value,
    }),
  );
  return {
    ok: true,
    transactionId: loaded.record.transactionId,
    payload: loaded.payload,
    target: target.value,
    digest,
  };
}

export async function previewUndoConfigurationReplacement(
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
): Promise<UndoConfigurationPreviewResult> {
  const guarded = await withConfigurationRead(async () => captureUndoBasis(reader, registry));
  if (!guarded.ok) return { status: "blocked", code: "busy" };
  const capture = guarded.value;
  if (!capture.ok) {
    if (capture.status === "blocked") {
      return { status: "blocked", code: capture.code ?? "journal_unreadable" };
    }
    return { status: capture.status };
  }
  return {
    status: "available",
    preview: {
      transactionId: capture.transactionId,
      digest: capture.digest,
      changes: capture.payload.entries.length,
    },
  };
}

export async function stageUndoConfigurationReplacement(input: {
  reader: ConfigurationReader;
  registry: IntegrationRegistry;
  approvalDigest?: string;
}): Promise<{ status: "staged"; transactionId: string }> {
  const guarded = await withConfigurationRead(async (isCurrent) => {
    const capture = await captureUndoBasis(input.reader, input.registry);
    if (!capture.ok) {
      if (capture.status === "stale") throw new ConfigurationReplacementError("stale_preview");
      throw new ConfigurationReplacementError(
        capture.status === "blocked" ? (capture.code ?? "journal_unavailable") : "undo_unavailable",
      );
    }
    if (input.approvalDigest !== undefined && capture.digest !== input.approvalDigest) {
      throw new ConfigurationReplacementError("stale_preview");
    }
    const transactionId = newConfigurationTransactionId();
    const undo = {
      version: 1 as const,
      transactionId,
      origin: "undo" as const,
      entries: capture.payload.entries.map((entry) => ({
        key: entry.key,
        previous: entry.next,
        next: entry.previous,
      })),
      expected: capture.target,
    };
    if (!isCurrent()) throw new ConfigurationReplacementError("busy");
    try {
      await stageSuccessorConfigurationJournal(undo, capture.transactionId);
    } catch (error) {
      throw new ConfigurationReplacementError(
        error instanceof Error && error.message ? error.message : "journal_unavailable",
      );
    }
    if (!isCurrent()) {
      await cancelPreparedConfigurationJournal(transactionId);
      throw new ConfigurationReplacementError("busy");
    }
    return { status: "staged" as const, transactionId };
  });
  if (!guarded.ok) throw new ConfigurationReplacementError("busy");
  return guarded.value;
}

export interface StageConfigurationReplacementInput {
  previous: ConfigurationV1;
  next: ConfigurationV1;
  reader: ConfigurationReader;
  registry: IntegrationRegistry;
  credentials?: readonly PortableCredential[];
  /** Local credential snapshot read privately when the preview digest was built. */
  localCredentials?: readonly PortableCredential[];
  /** Metadata-only local bindings checked when secrets must not be read. */
  localBindings?: readonly LocalCredentialBinding[];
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
      localBindings: input.localBindings,
      registry: input.registry,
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
    } else if (input.localBindings !== undefined) {
      const freshBindings = await collectLocalCredentialBindings(
        fresh.value,
        input.reader,
        input.registry,
      );
      if (!freshBindings.ok) {
        throw new ConfigurationReplacementError("credential_read_failed");
      }
      if (JSON.stringify(freshBindings.value) !== JSON.stringify(input.localBindings)) {
        throw new ConfigurationReplacementError("stale_preview");
      }
    }

    let existing: Awaited<ReturnType<typeof readConfigurationJournalPayload>>;
    try {
      existing = await readConfigurationJournalPayload();
    } catch (error) {
      throw new ConfigurationReplacementError(
        error instanceof ConfigurationRecoveryError ? error.code : "journal_unavailable",
      );
    }
    if (existing !== null) {
      if (existing.record.state !== "committed") {
        throw new ConfigurationReplacementError("pending_restore");
      }
      if (existing.payload.origin === "sync") {
        throw new ConfigurationReplacementError("pending_sync_receipt");
      }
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
      if (existing !== null) {
        await stageSuccessorConfigurationJournal(payload, existing.record.transactionId);
      } else {
        await stageConfigurationJournal(payload);
      }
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
  let loaded;
  try {
    loaded = await readConfigurationJournalPayload();
  } catch (error) {
    if (error instanceof ConfigurationRecoveryError) {
      return { status: "blocked", code: error.code };
    }
    return { status: "blocked", code: "journal_unavailable" };
  }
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

export type CancelStaleReplacementResult =
  | { status: "cancelled"; origin: ConfigurationJournalOrigin }
  | { status: "failed"; code: string };

/**
 * Rechecks the authenticated journal ID, state and origin before cancelling a stale prepared
 * proposal from startup recovery. Different, applying, unreadable or committed rows stay intact.
 */
export async function cancelStaleConfigurationReplacement(options: {
  transactionId: string;
  cancelSync: (transactionId: string) => Promise<boolean>;
}): Promise<CancelStaleReplacementResult> {
  let loaded;
  try {
    loaded = await readConfigurationJournalPayload();
  } catch (error) {
    if (error instanceof ConfigurationRecoveryError) {
      return { status: "failed", code: error.code };
    }
    return { status: "failed", code: "journal_unavailable" };
  }
  if (loaded === null) {
    // Allow retrying a sync cancellation whose journal row was already cleared before ledger save failed.
    try {
      const cancelled = await options.cancelSync(options.transactionId);
      if (cancelled) return { status: "cancelled", origin: "sync" };
    } catch {
      return { status: "failed", code: "cancel_failed" };
    }
    return { status: "failed", code: "journal_missing" };
  }
  if (loaded.record.transactionId !== options.transactionId || loaded.record.state !== "prepared") {
    return { status: "failed", code: "journal_conflict" };
  }
  const origin = loaded.payload.origin;
  if (origin === "sync") {
    try {
      const cancelled = await options.cancelSync(options.transactionId);
      return cancelled
        ? { status: "cancelled", origin }
        : { status: "failed", code: "cancel_failed" };
    } catch {
      return { status: "failed", code: "cancel_failed" };
    }
  }
  try {
    const cancelled = await cancelPreparedConfigurationJournal(options.transactionId, {
      expectedOrigin: origin,
    });
    return cancelled
      ? { status: "cancelled", origin }
      : { status: "failed", code: "cancel_failed" };
  } catch {
    return { status: "failed", code: "cancel_failed" };
  }
}
