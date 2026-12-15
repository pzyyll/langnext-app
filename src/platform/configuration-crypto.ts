import { ConfigurationCryptoNative } from "langnext-native";
import type { SyncUnlockInput } from "langnext-native";

/** File kinds that use the password-bound Argon2id profile. */
export type ConfigurationFileKind = "file" | "history";

/** Largest plaintext carried by one configuration, history or sync envelope. */
export const CONFIGURATION_FILE_PLAINTEXT_LIMIT = 3 * 1024 * 1024;
/** Largest encoded envelope for one configuration, history or sync head. */
export const CONFIGURATION_FILE_ENCODED_LIMIT = 4_718_592;
/** Separate plaintext cap for one local recovery record or ledger. */
export const LOCAL_PROTECTED_PLAINTEXT_LIMIT = 16 * 1024 * 1024;

/** Fixed native error codes surfaced by this platform seam. */
export type ConfigurationCryptoErrorCode =
  | "authentication_failed"
  | "invalid_password"
  | "invalid_purpose"
  | "invalid_envelope"
  | "invalid_salt"
  | "invalid_context"
  | "context_required"
  | "wrong_purpose"
  | "wrong_profile"
  | "wrong_dataset"
  | "unsupported_version"
  | "session_closed"
  | "missing_key"
  | "account_required"
  | "head_required"
  | "oversized"
  | "crypto_unavailable"
  | "invalid_digest"
  | "recovery_verification_failed"
  | "protected_store_unavailable"
  | "protected_store_denied"
  | "protected_store_write_failed"
  | "protected_store_invalid_slot"
  | "protected_store_invalid_secret"
  | "crypto_failed";

const KNOWN_CODES: ReadonlySet<string> = new Set<ConfigurationCryptoErrorCode>([
  "authentication_failed",
  "invalid_password",
  "invalid_purpose",
  "invalid_envelope",
  "invalid_salt",
  "invalid_context",
  "context_required",
  "wrong_purpose",
  "wrong_profile",
  "wrong_dataset",
  "unsupported_version",
  "session_closed",
  "missing_key",
  "account_required",
  "head_required",
  "oversized",
  "crypto_unavailable",
  "invalid_digest",
  "recovery_verification_failed",
  "protected_store_unavailable",
  "protected_store_denied",
  "protected_store_write_failed",
  "protected_store_invalid_slot",
  "protected_store_invalid_secret",
]);

export class ConfigurationCryptoError extends Error {
  readonly code: ConfigurationCryptoErrorCode;

  constructor(code: ConfigurationCryptoErrorCode) {
    super(code);
    this.name = "ConfigurationCryptoError";
    this.code = code;
  }
}

function toCryptoError(error: unknown): ConfigurationCryptoError {
  if (error instanceof ConfigurationCryptoError) {
    return error;
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return new ConfigurationCryptoError(
    KNOWN_CODES.has(message) ? (message as ConfigurationCryptoErrorCode) : "crypto_failed",
  );
}

async function guard<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw toCryptoError(error);
  }
}

function guardSync<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw toCryptoError(error);
  }
}

/** Looks up the authenticated salt returned for an unlocked sync session. */
export interface SyncSession {
  readonly handle: string;
  readonly salt: string;
}

export interface CreateSyncSessionOptions {
  /** The verified Google account permission ID; required only to remember the key. */
  account?: string;
  /** Store the derived root key in the OS slot after creating the dataset. */
  remember?: boolean;
}

export interface UnlockSyncSessionOptions {
  /** The authenticated dataset salt; the root key itself is never accepted from TypeScript. */
  salt: string;
  /** The dataset password. Never stored or remembered. */
  password?: string;
  /** Verified account permission ID for account-bound context or the remembered key slot. */
  account?: string;
  /** Reserved Drive file ID for the head's authenticated context. */
  fileId?: string;
  /** An authenticated head, required before a password-derived key may be remembered. */
  head?: string;
  /** Explicit consent to persist the key in the account/salt OS slot. Defaults to false. */
  remember?: boolean;
}

/** Seals configuration or history bytes with the caller-selected password profile. */
export function sealFile(
  kind: ConfigurationFileKind,
  password: string,
  plaintext: Uint8Array,
): Promise<string> {
  return guard(() => ConfigurationCryptoNative.sealFile(kind, password, plaintext));
}

/** Opens configuration or history bytes for the caller-selected kind only. */
export function openFile(
  kind: ConfigurationFileKind,
  password: string,
  envelope: string,
): Promise<Uint8Array> {
  return guard(() => ConfigurationCryptoNative.openFile(kind, password, envelope));
}

/** Creates a new sync dataset (fresh salt and root key) and returns its opaque session. */
export async function createSyncSession(
  password: string,
  options: CreateSyncSessionOptions = {},
): Promise<SyncSession> {
  const session = await guard(() =>
    ConfigurationCryptoNative.createSyncSession(
      password,
      options.account ?? null,
      options.remember === true,
    ),
  );
  return session;
}

/** Unlocks an existing sync dataset, deriving once or using an explicitly remembered key. */
export function unlockSyncSession(options: UnlockSyncSessionOptions): Promise<SyncSession> {
  const input: SyncUnlockInput = {
    salt: options.salt,
    password: options.password ?? null,
    account: options.account ?? null,
    fileId: options.fileId ?? null,
    head: options.head ?? null,
    remember: options.remember === true,
  };
  return guard(() => ConfigurationCryptoNative.unlockSyncSession(input));
}

/** Closes one session. A closed handle fails closed on every later use. */
export function closeSession(handle: string): Promise<boolean> {
  return guard(() => Promise.resolve(ConfigurationCryptoNative.closeSession(handle)));
}

/** Closes every session for an account change, lock or shutdown. */
export function closeAllSessions(): Promise<number> {
  return guard(() => Promise.resolve(ConfigurationCryptoNative.closeAllSessions()));
}

/** Seals one sync head authenticated to the session salt, account permission ID and file ID. */
export function sealSync(
  handle: string,
  account: string,
  fileId: string,
  plaintext: Uint8Array,
): Promise<string> {
  return guard(() => ConfigurationCryptoNative.sealSync(handle, account, fileId, plaintext));
}

/** Opens one sync head only with the same session, account and file ID. */
export function openSync(
  handle: string,
  account: string,
  fileId: string,
  envelope: string,
): Promise<Uint8Array> {
  return guard(() => ConfigurationCryptoNative.openSync(handle, account, fileId, envelope));
}

/** Generates a fresh transaction key in the OS store and seals its recovery record. */
export function sealRecovery(transaction: string, plaintext: Uint8Array): Promise<string> {
  return guard(() => ConfigurationCryptoNative.sealRecovery(transaction, plaintext));
}

/** Opens one recovery record only with its transaction-bound OS key. */
export function openRecovery(transaction: string, envelope: string): Promise<Uint8Array> {
  return guard(() => ConfigurationCryptoNative.openRecovery(transaction, envelope));
}

/** Removes a recovery key once the transfer journal no longer needs it (idempotent). */
export function removeRecovery(transaction: string): Promise<void> {
  return guard(() => ConfigurationCryptoNative.removeRecovery(transaction));
}

/** Seals the local sync ledger under the account's independent OS-managed key. */
export function sealLedger(account: string, plaintext: Uint8Array): Promise<string> {
  return guard(() => ConfigurationCryptoNative.sealLedger(account, plaintext));
}

/** Opens the local sync ledger only under the same account; a missing key stays missing. */
export function openLedger(account: string, envelope: string): Promise<Uint8Array> {
  return guard(() => ConfigurationCryptoNative.openLedger(account, envelope));
}

/** Explicitly forgets one account's ledger key (idempotent). */
export function removeLedgerKey(account: string): Promise<void> {
  return guard(() => ConfigurationCryptoNative.removeLedgerKey(account));
}

/** Forgets a remembered sync key for one account and dataset salt (idempotent). */
export function removeSyncKey(account: string, salt: string): Promise<void> {
  return guard(() => ConfigurationCryptoNative.removeSyncKey(account, salt));
}

/** Bounded SHA-256 hex of canonical UTF-8 supplied by the caller; never a password verifier. */
export function sha256Hex(canonical: string): string {
  return guardSync(() => ConfigurationCryptoNative.sha256Hex(canonical));
}

/** Constant-time SHA-256 comparison for canonical UTF-8 data; a digest is not an auth tag. */
export function sha256Matches(canonical: string, expectedHex: string): boolean {
  return guardSync(() => ConfigurationCryptoNative.sha256Matches(canonical, expectedHex));
}
