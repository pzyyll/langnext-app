export interface SyncFileEntry {
  /** Drive file ID; never a name or modification time. */
  id: string;
  /** Opaque Drive version observed with the metadata. */
  version: string;
  size: number;
}

export interface SyncFileContents {
  fileId: string;
  version: string;
  bytes: Uint8Array;
}

export type SyncWriteResult =
  | { status: "ok"; fileId: string; version: string }
  | { status: "uncertain"; fileId: string; reason: string };

/** Minimum provider contract for one verified account. No delete or directory browsing. */
export interface SyncProvider {
  readonly account: string;
  /** Lists every marked head in the hidden app data space, following complete pagination. */
  listFiles(): Promise<SyncFileEntry[]>;
  /** Reserves one new app data file ID before encryption and uploading. */
  reserveFileId(): Promise<string>;
  /** Reads one bounded head and verifies its version did not change during the read. */
  readFile(fileId: string, expectedVersion?: string): Promise<SyncFileContents>;
  /** Creates exactly the reserved ID; an uncertain response is read back, never retried with a new ID. */
  createFile(fileId: string, bytes: Uint8Array): Promise<SyncWriteResult>;
  /** Updates one owned file ID with complete media bytes. */
  updateFile(fileId: string, bytes: Uint8Array): Promise<SyncWriteResult>;
}

export type SyncProviderErrorCode =
  | "invalid_metadata"
  | "invalid_listing"
  | "wrong_id"
  | "not_found"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "redirected"
  | "server_error"
  | "http_error"
  | "too_large"
  | "read_failed"
  | "version_changed"
  | "invalid_response"
  | "invalid_file_id";

export class SyncProviderError extends Error {
  readonly code: SyncProviderErrorCode;

  constructor(code: SyncProviderErrorCode) {
    super(code);
    this.name = "SyncProviderError";
    this.code = code;
  }
}
