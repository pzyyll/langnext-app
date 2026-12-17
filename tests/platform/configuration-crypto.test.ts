import { expect, test } from "nsh/test";
import {
  ConfigurationCryptoError,
  closeAllSessions,
  closeSession,
  createSyncSession,
  openFile,
  openLedger,
  openRecovery,
  openSync,
  removeLedgerKey,
  removeRecovery,
  sealFile,
  sealLedger,
  sealRecovery,
  sealSync,
  sha256Hex,
  sha256Matches,
  unlockSyncSession,
} from "../../src/platform/configuration-crypto";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function tamperBody(envelope: string): string {
  const parsed = JSON.parse(envelope) as { body: string };
  const first = parsed.body.startsWith("A") ? "B" : "A";
  return envelope.replace(parsed.body, first + parsed.body.slice(1));
}

test("configuration crypto: file envelopes roundtrip and reject wrong kind, password or tampering", async () => {
  const password = " 密码 with spaces \t";
  const plaintext = encoder.encode("  configuration 世界\n");
  const sealed = await sealFile("file", password, plaintext);
  expect(decoder.decode(await openFile("file", password, sealed))).toBe("  configuration 世界\n");
  await expect(openFile("history", password, sealed)).rejects.toMatchObject({
    code: "wrong_purpose",
  });
  await expect(openFile("file", "wrong password", sealed)).rejects.toMatchObject({
    code: "authentication_failed",
  });
  await expect(openFile("file", password, tamperBody(sealed))).rejects.toMatchObject({
    code: "authentication_failed",
  });
  await expect(sealFile("file", "", plaintext)).rejects.toMatchObject({ code: "invalid_password" });
  await expect(sealFile("bogus" as never, password, plaintext)).rejects.toMatchObject({
    code: "invalid_purpose",
  });
  await expect(
    sealFile("file", password, new Uint8Array(3 * 1024 * 1024 + 1)),
  ).rejects.toMatchObject({ code: "oversized" });
});

test("configuration crypto: sync heads bind to dataset, account, file and session lifetime", async () => {
  const password = "sync password 世界";
  const created = await createSyncSession(password);
  expect(Object.keys(created).sort()).toEqual(["handle", "salt"]);
  expect(created.salt.length).toBeGreaterThan(0);
  expect(created.handle.length).toBeGreaterThan(20);

  const head = await sealSync(created.handle, "account-a", "file-a", encoder.encode("head bytes"));
  expect(decoder.decode(await openSync(created.handle, "account-a", "file-a", head))).toBe(
    "head bytes",
  );
  await expect(openSync(created.handle, "account-b", "file-a", head)).rejects.toMatchObject({
    code: "authentication_failed",
  });
  await expect(openSync(created.handle, "account-a", "file-b", head)).rejects.toMatchObject({
    code: "authentication_failed",
  });
  await expect(openFile("file", password, head)).rejects.toMatchObject({ code: "wrong_purpose" });

  const reopened = await unlockSyncSession({
    salt: created.salt,
    password,
    account: "account-a",
    fileId: "file-a",
    head,
  });
  expect(reopened.handle).not.toBe(created.handle);
  expect(decoder.decode(await openSync(reopened.handle, "account-a", "file-a", head))).toBe(
    "head bytes",
  );

  expect(await closeSession(created.handle)).toBe(true);
  expect(await closeSession(created.handle)).toBe(false);
  await expect(
    sealSync(created.handle, "account-a", "file-a", encoder.encode("more")),
  ).rejects.toMatchObject({
    code: "session_closed",
  });
  await expect(openSync(created.handle, "account-a", "file-a", head)).rejects.toMatchObject({
    code: "session_closed",
  });

  await closeAllSessions();
  await expect(openSync(reopened.handle, "account-a", "file-a", head)).rejects.toMatchObject({
    code: "session_closed",
  });
});

test("configuration crypto: unlock rejects wrong passwords, salts and unauthenticated remembering", async () => {
  const created = await createSyncSession("pass-1");
  const head = await sealSync(created.handle, "acct", "file", encoder.encode("head"));
  await expect(
    unlockSyncSession({
      salt: created.salt,
      password: "pass-2",
      account: "acct",
      fileId: "file",
      head,
    }),
  ).rejects.toMatchObject({ code: "authentication_failed" });
  await expect(
    unlockSyncSession({ salt: "not base64!", password: "pass-1" }),
  ).rejects.toMatchObject({ code: "invalid_salt" });

  const other = await createSyncSession("pass-1");
  await expect(
    unlockSyncSession({
      salt: other.salt,
      password: "pass-1",
      account: "acct",
      fileId: "file",
      head,
    }),
  ).rejects.toMatchObject({ code: "wrong_dataset" });
  await expect(
    unlockSyncSession({
      salt: created.salt,
      password: "pass-1",
      account: "acct",
      fileId: "file",
      remember: true,
    }),
  ).rejects.toMatchObject({ code: "head_required" });
  await closeAllSessions();
});

test("configuration crypto: bounded SHA-256 comparison matches canonical UTF-8", () => {
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  expect(sha256Hex("abc")).toBe(abc);
  expect(sha256Matches("abc", abc)).toBe(true);
  expect(sha256Matches("abd", abc)).toBe(false);
  let error: unknown;
  try {
    sha256Matches("abc", "zz");
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code: "invalid_digest" });
  expect(error instanceof ConfigurationCryptoError).toBe(true);
});

test("configuration crypto: recovery and ledger records are transaction- and account-bound", async () => {
  const nonce = crypto.randomUUID();
  const transaction = `test-recovery-${nonce}`;
  const otherTransaction = `test-recovery-other-${nonce}`;
  const account = `test-ledger-${nonce}`;
  const otherAccount = `test-ledger-other-${nonce}`;
  const payload = encoder.encode("local protected payload");
  try {
    const ledger = await sealLedger(account, payload);
    expect(decoder.decode(await openLedger(account, ledger))).toBe("local protected payload");
    await expect(openLedger(otherAccount, ledger)).rejects.toMatchObject({ code: "missing_key" });
    await sealLedger(otherAccount, encoder.encode("other"));
    await expect(openLedger(otherAccount, ledger)).rejects.toMatchObject({
      code: "authentication_failed",
    });

    const recovery = await sealRecovery(transaction, payload);
    expect(decoder.decode(await openRecovery(transaction, recovery))).toBe(
      "local protected payload",
    );
    await expect(openRecovery(transaction, ledger)).rejects.toMatchObject({
      code: "wrong_purpose",
    });
    await expect(openRecovery(otherTransaction, recovery)).rejects.toMatchObject({
      code: "missing_key",
    });
    await sealRecovery(otherTransaction, encoder.encode("other recovery"));
    await expect(openRecovery(otherTransaction, recovery)).rejects.toMatchObject({
      code: "authentication_failed",
    });

    await removeRecovery(transaction);
    await expect(openRecovery(transaction, recovery)).rejects.toMatchObject({
      code: "missing_key",
    });
    await removeLedgerKey(account);
    await expect(openLedger(account, ledger)).rejects.toMatchObject({ code: "missing_key" });
  } finally {
    await removeRecovery(transaction).catch(() => undefined);
    await removeRecovery(otherTransaction).catch(() => undefined);
    await removeLedgerKey(account).catch(() => undefined);
    await removeLedgerKey(otherAccount).catch(() => undefined);
  }
});
