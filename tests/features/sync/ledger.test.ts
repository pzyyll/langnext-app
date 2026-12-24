import { expect, test } from "nsh/test";
import { SyncLedgerNative } from "langnext-native";
import {
  clearSyncLedger,
  emptySyncLedger,
  isResettableSyncLedgerError,
  loadOrCreateSyncLedger,
  loadSyncLedger,
  saveSyncLedger,
  type SyncLedgerState,
} from "../../../src/features/sync/ledger";
import { sealLedger } from "../../../src/platform/configuration-crypto";

const ACCOUNT = `ledger-test-${crypto.randomUUID()}`;
const OTHER = `ledger-other-${crypto.randomUUID()}`;
const WRITER = crypto.randomUUID();

async function cleanup() {
  for (const account of [ACCOUNT, OTHER]) {
    try {
      await clearSyncLedger(account);
    } catch {
      // best effort fixture cleanup
    }
  }
}

function state(account: string): SyncLedgerState {
  return {
    ...emptySyncLedger(account),
    writer: WRITER,
    ownedFileId: "owned-file-1",
    includeCredentials: true,
    acceptedClock: { [WRITER]: 4 },
    acceptedDigest: "digest-1",
    knownHeads: [
      {
        fileId: "other-file",
        writer: "22222222-2222-4222-8222-222222222222",
        version: "7",
        clock: { [WRITER]: 4, "22222222-2222-4222-8222-222222222222": 1 },
        includeCredentials: true,
        payloadDigest: "digest-1",
      },
    ],
    pendingTransferId: "11111111-1111-4111-8111-111111111111",
    pendingTransfer: {
      transactionId: "11111111-1111-4111-8111-111111111111",
      reviewed: [
        {
          fileId: "other-file",
          writer: "22222222-2222-4222-8222-222222222222",
          clock: { [WRITER]: 4, "22222222-2222-4222-8222-222222222222": 1 },
          includeCredentials: true,
          payloadDigest: "digest-1",
        },
      ],
      chosenFileId: "other-file",
      chosenVersion: "7",
    },
    uploadIntent: {
      id: crypto.randomUUID(),
      operation: "update",
      fileId: "owned-file-1",
      expectedVersion: "6",
      bytes: "sealed-bytes",
      clock: { [WRITER]: 5 },
      digest: "digest-2",
      includeCredentials: true,
    },
    lastConfirmedAt: 1700000000000,
  };
}

test("sync ledger: encrypted account state round-trips without plaintext at rest", async () => {
  await cleanup();
  try {
    expect(await loadOrCreateSyncLedger(ACCOUNT)).toEqual(emptySyncLedger(ACCOUNT));
    expect(await loadSyncLedger(ACCOUNT)).toBeNull();
    const value = state(ACCOUNT);
    await saveSyncLedger(ACCOUNT, value);
    expect(await loadSyncLedger(ACCOUNT)).toEqual(value);
    const envelope = await SyncLedgerNative.loadSyncLedger(ACCOUNT);
    expect(envelope).not.toBeNull();
    expect(envelope).not.toContain("digest-1");
    expect(envelope).not.toContain("sealed-bytes");
    expect(envelope).not.toContain("dataset-salt-1");
    expect(envelope).not.toContain("22222222-2222-4222-8222-222222222222");
  } finally {
    await cleanup();
  }
});

test("sync ledger: accounts are isolated and clearing one leaves the other intact", async () => {
  await cleanup();
  try {
    const first = state(ACCOUNT);
    const second = state(OTHER);
    await saveSyncLedger(ACCOUNT, first);
    await saveSyncLedger(OTHER, { ...second, acceptedDigest: "other-digest" });
    expect((await loadSyncLedger(ACCOUNT))?.acceptedDigest).toBe("digest-1");
    expect((await loadSyncLedger(OTHER))?.acceptedDigest).toBe("other-digest");
    expect(await clearSyncLedger(ACCOUNT)).toBe(true);
    expect(await loadSyncLedger(ACCOUNT)).toBeNull();
    expect((await loadSyncLedger(OTHER))?.acceptedDigest).toBe("other-digest");
  } finally {
    await cleanup();
  }
});

test("sync ledger: tampered ciphertext and invalid plaintext shapes are errors, never an empty ledger", async () => {
  await cleanup();
  try {
    const value = state(ACCOUNT);
    await saveSyncLedger(ACCOUNT, value);
    const envelope = (await SyncLedgerNative.loadSyncLedger(ACCOUNT))!;
    await SyncLedgerNative.saveSyncLedger(ACCOUNT, envelope.slice(0, -2) + "xx");
    let tamper: unknown;
    try {
      await loadSyncLedger(ACCOUNT);
    } catch (error) {
      tamper = error;
    }
    expect(tamper instanceof Error).toBe(true);

    await expect(
      saveSyncLedger(ACCOUNT, { ...value, acceptedClock: { [WRITER]: -1 } }),
    ).rejects.toMatchObject({ code: "ledger_invalid" });
    await expect(saveSyncLedger(OTHER, state(ACCOUNT))).rejects.toMatchObject({
      code: "ledger_invalid",
    });
  } finally {
    await cleanup();
  }
});

test("sync ledger: validates acknowledgedReceiptId invariants and round-trips safely", async () => {
  await cleanup();
  try {
    const receiptId = "11111111-1111-4111-8111-111111111111";
    const ordinaryCleanup: SyncLedgerState = {
      ...state(ACCOUNT),
      pendingTransferId: null,
      pendingTransfer: null,
      acknowledgedReceiptId: receiptId,
    };
    await saveSyncLedger(ACCOUNT, ordinaryCleanup);
    expect(await loadSyncLedger(ACCOUNT)).toEqual(ordinaryCleanup);

    const conflictCleanup: SyncLedgerState = {
      ...state(ACCOUNT),
      acknowledgedReceiptId: receiptId,
      pendingTransfer: {
        ...state(ACCOUNT).pendingTransfer!,
        resolution: "ready",
      },
    };
    await saveSyncLedger(ACCOUNT, conflictCleanup);
    expect(await loadSyncLedger(ACCOUNT)).toEqual(conflictCleanup);

    await expect(
      saveSyncLedger(ACCOUNT, { ...ordinaryCleanup, acknowledgedReceiptId: "not-a-uuid" }),
    ).rejects.toMatchObject({ code: "ledger_invalid" });
    await expect(
      saveSyncLedger(ACCOUNT, { ...ordinaryCleanup, acknowledgedReceiptId: "" }),
    ).rejects.toMatchObject({ code: "ledger_invalid" });
    await expect(
      saveSyncLedger(ACCOUNT, {
        ...state(ACCOUNT),
        acknowledgedReceiptId: "99999999-9999-4999-8999-999999999999",
      }),
    ).rejects.toMatchObject({ code: "ledger_invalid" });
    await expect(
      saveSyncLedger(ACCOUNT, {
        ...state(ACCOUNT),
        acknowledgedReceiptId: receiptId,
      }),
    ).rejects.toMatchObject({ code: "ledger_invalid" });
  } finally {
    await cleanup();
  }
});

test("sync ledger: validates credentialSummary invariants and round-trips safely", async () => {
  await cleanup();
  try {
    const withPolicyAndSummary: SyncLedgerState = {
      ...state(ACCOUNT),
      credentialSummary: [
        { owner: "provider:ch-a", destination: "dest-hash-1", digest: "val-hash-1" },
      ],
    };
    await saveSyncLedger(ACCOUNT, withPolicyAndSummary);
    expect(await loadSyncLedger(ACCOUNT)).toEqual(withPolicyAndSummary);

    await expect(
      saveSyncLedger(ACCOUNT, {
        ...withPolicyAndSummary,
        credentialSummary: [{ owner: "", destination: "d", digest: "v" }],
      }),
    ).rejects.toMatchObject({ code: "ledger_invalid" });

    for (const decisionKind of ["stage_remote", "conflict", "first_use_existing"] as const) {
      const withKind: SyncLedgerState = {
        ...withPolicyAndSummary,
        pendingTransfer: {
          ...withPolicyAndSummary.pendingTransfer!,
          decisionKind,
        },
      };
      await saveSyncLedger(ACCOUNT, withKind);
      expect((await loadSyncLedger(ACCOUNT))?.pendingTransfer?.decisionKind).toBe(decisionKind);
    }

    await expect(
      saveSyncLedger(ACCOUNT, {
        ...withPolicyAndSummary,
        pendingTransfer: {
          ...withPolicyAndSummary.pendingTransfer!,
          decisionKind: "other" as unknown as "conflict",
        },
      }),
    ).rejects.toMatchObject({ code: "ledger_invalid" });
  } finally {
    await cleanup();
  }
});

test("sync ledger: classifies resettable vs transient error codes and rejects invalid UTF-8 or duplicate JSON as ledger_invalid", async () => {
  await cleanup();
  try {
    for (const code of [
      "missing_key",
      "authentication_failed",
      "ledger_invalid",
      "invalid_envelope",
      "wrong_purpose",
      "wrong_profile",
      "wrong_dataset",
      "unsupported_version",
      "invalid_digest",
      "oversized",
    ]) {
      expect(isResettableSyncLedgerError(code)).toBe(true);
    }
    for (const code of [
      "protected_store_unavailable",
      "protected_store_denied",
      "ledger_unavailable",
      "crypto_unavailable",
      "crypto_failed",
      "invalid_account",
    ]) {
      expect(isResettableSyncLedgerError(code)).toBe(false);
    }

    const badUtf8 = await sealLedger(ACCOUNT, new Uint8Array([0xff, 0xfe]));
    await SyncLedgerNative.saveSyncLedger(ACCOUNT, badUtf8);
    await expect(loadSyncLedger(ACCOUNT)).rejects.toMatchObject({ code: "ledger_invalid" });

    const duplicateJson = await sealLedger(
      ACCOUNT,
      new TextEncoder().encode('{"version":1,"version":1}'),
    );
    await SyncLedgerNative.saveSyncLedger(ACCOUNT, duplicateJson);
    await expect(loadSyncLedger(ACCOUNT)).rejects.toMatchObject({ code: "ledger_invalid" });
  } finally {
    await cleanup();
  }
});
