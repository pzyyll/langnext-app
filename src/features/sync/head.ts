import { ConfigurationJsonNative } from "langnext-native";
import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { CONFIGURATION_FILE_ENCODED_LIMIT, sha256Hex } from "../../platform/configuration-crypto";
import type { PortableCredential } from "../configuration/credentials";
import { decodePayload, encodePayload, type ConfigurationPayload } from "../configuration/payload";

export const SYNC_HEAD_VERSION = 1;
export const SYNC_HEAD_PLAINTEXT_LIMIT = CONFIGURATION_FILE_ENCODED_LIMIT;
export const SYNC_PROTOCOL_MARKER = "config-v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SyncHead {
  version: 1;
  writer: string;
  clock: Readonly<Record<string, number>>;
  includeCredentials: boolean;
  payload: ConfigurationPayload;
}

export type SyncHeadErrorCode =
  | "oversized"
  | "duplicate_json_key"
  | "malformed"
  | "unsupported_version"
  | "invalid_writer"
  | "invalid_clock"
  | "invalid_policy"
  | "invalid_payload"
  | "unsupported_kind";

export class SyncHeadError extends Error {
  readonly code: SyncHeadErrorCode;

  constructor(code: SyncHeadErrorCode) {
    super(code);
    this.name = "SyncHeadError";
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && allowed.every((key) => Object.hasOwn(value, key));
}

export function isSyncWriterId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function validClock(value: unknown, writer: string): value is Record<string, number> {
  if (!isRecord(value) || !Object.hasOwn(value, writer)) return false;
  for (const [key, counter] of Object.entries(value)) {
    if (!isSyncWriterId(key)) return false;
    if (typeof counter !== "number" || !Number.isSafeInteger(counter) || counter <= 0) return false;
  }
  return true;
}

/** Canonical digest over the validated stage C payload only; never over ciphertext. */
export function syncPayloadDigest(payload: ConfigurationPayload): string {
  return sha256Hex(encodePayload(payload.configuration, payload.credentials));
}

export function summarizeSyncHead(fileId: string, head: SyncHead) {
  return {
    fileId,
    writer: head.writer,
    clock: { ...head.clock },
    includeCredentials: head.includeCredentials,
    payloadDigest: syncPayloadDigest(head.payload),
  };
}

export type SyncHeadSummary = ReturnType<typeof summarizeSyncHead>;

/**
 * Validates the authenticated plaintext of one sync envelope: strict JSON with duplicate-key
 * rejection, the exact five head fields, a writer-owned positive clock, policy/presence
 * agreement for credentials, then the full stage C configuration payload through its own codec.
 */
export async function decodeSyncHead(
  text: string,
  registry: IntegrationRegistry,
): Promise<SyncHead> {
  if (new TextEncoder().encode(text).byteLength > SYNC_HEAD_PLAINTEXT_LIMIT) {
    throw new SyncHeadError("oversized");
  }
  let parsed: unknown;
  try {
    ConfigurationJsonNative.validateStrictJson(text);
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "duplicate_json_key") throw new SyncHeadError("duplicate_json_key");
    throw new SyncHeadError("malformed");
  }
  if (!isRecord(parsed)) throw new SyncHeadError("malformed");
  if (!exactKeys(parsed, ["version", "writer", "clock", "includeCredentials", "payload"])) {
    throw new SyncHeadError("unsupported_kind");
  }
  if (parsed.version !== SYNC_HEAD_VERSION) throw new SyncHeadError("unsupported_version");
  if (!isSyncWriterId(parsed.writer)) throw new SyncHeadError("invalid_writer");
  const writer = parsed.writer;
  if (!validClock(parsed.clock, writer)) throw new SyncHeadError("invalid_clock");
  if (typeof parsed.includeCredentials !== "boolean") throw new SyncHeadError("invalid_policy");
  const includeCredentials = parsed.includeCredentials;
  if (!isRecord(parsed.payload)) throw new SyncHeadError("invalid_payload");
  const payloadKeys = Object.keys(parsed.payload);
  if (
    !payloadKeys.includes("configuration") ||
    payloadKeys.some((key) => key !== "configuration" && key !== "credentials")
  ) {
    throw new SyncHeadError("invalid_payload");
  }
  const hasCredentials = Object.hasOwn(parsed.payload, "credentials");
  if (includeCredentials !== hasCredentials) throw new SyncHeadError("invalid_policy");
  if (hasCredentials && !Array.isArray(parsed.payload.credentials)) {
    throw new SyncHeadError("invalid_payload");
  }
  let textPayload: string;
  try {
    textPayload = encodePayload(
      parsed.payload.configuration as never,
      parsed.payload.credentials as PortableCredential[] | undefined,
    );
  } catch {
    throw new SyncHeadError("invalid_payload");
  }
  const decoded = await decodePayload(textPayload, "encrypted", registry);
  if (!decoded.ok) throw new SyncHeadError("invalid_payload");
  return {
    version: SYNC_HEAD_VERSION,
    writer,
    clock: { ...(parsed.clock as Record<string, number>) },
    includeCredentials,
    payload: decoded.value,
  };
}

/** Encodes one already validated head with a deterministic field order. */
export function encodeSyncHead(head: SyncHead): string {
  if (head.version !== SYNC_HEAD_VERSION) throw new SyncHeadError("unsupported_version");
  if (!isSyncWriterId(head.writer)) throw new SyncHeadError("invalid_writer");
  if (!validClock(head.clock, head.writer)) throw new SyncHeadError("invalid_clock");
  const hasCredentials = head.payload.credentials !== undefined;
  if (head.includeCredentials !== hasCredentials) throw new SyncHeadError("invalid_policy");
  const payload: Record<string, unknown> = { configuration: head.payload.configuration };
  if (hasCredentials) payload.credentials = head.payload.credentials;
  return JSON.stringify({
    version: SYNC_HEAD_VERSION,
    writer: head.writer,
    clock: head.clock,
    includeCredentials: head.includeCredentials,
    payload,
  });
}
