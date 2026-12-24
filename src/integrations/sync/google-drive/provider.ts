import { CONFIGURATION_FILE_ENCODED_LIMIT } from "../../../platform/configuration-crypto";
import { createHttpFetch, type FetchLike, type HttpResponseLike } from "../../../services/http";
import {
  SyncProviderError,
  type SyncFileEntry,
  type SyncProvider,
  type SyncWriteResult,
} from "../../../features/sync/provider";

const FILES_URL = "https://www.googleapis.com/drive/v3/files";
const UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const METADATA_LIMIT = 1024 * 1024;
const HEAD_LIMIT = CONFIGURATION_FILE_ENCODED_LIMIT;
const MARKER_KEY = "langnextProtocol";
const MARKER_VALUE = "config-v1";
const LIST_QUERY = "appProperties has { key='langnextProtocol' and value='config-v1' }";
const LIST_FIELDS = "files(id,appProperties,version,size),nextPageToken";
const OBJECT_FIELDS = "id,appProperties,version,size";

export interface GoogleDriveProviderOptions {
  /** Verified Drive permission ID; never an email or display name. */
  account: string;
  /** Returns a currently valid access token for this same verified account. */
  accessToken(signal?: AbortSignal): Promise<string>;
  fetchImpl?: FetchLike;
  /** Optional cancellation signal linked cleanly into outgoing HTTP requests. */
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validFileId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value) && value.length <= 1024;
}

function requireFileId(value: string): string {
  if (!validFileId(value)) throw new SyncProviderError("invalid_file_id");
  return encodeURIComponent(value);
}

function normalizeVersion(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return null;
}

function normalizeSize(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^[0-9]+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

function fileEntryFrom(raw: unknown): SyncFileEntry | null {
  if (!isRecord(raw) || !validFileId(raw.id)) return null;
  const version = normalizeVersion(raw.version);
  const size = normalizeSize(raw.size);
  const properties = raw.appProperties;
  if (version === null || size === null) return null;
  if (!isRecord(properties) || properties[MARKER_KEY] !== MARKER_VALUE) return null;
  return { id: raw.id, version, size };
}

function statusError(status: number): SyncProviderError {
  if (status >= 300 && status < 400) return new SyncProviderError("redirected");
  if (status === 401) return new SyncProviderError("unauthorized");
  if (status === 403) return new SyncProviderError("forbidden");
  if (status === 404) return new SyncProviderError("not_found");
  if (status === 429) return new SyncProviderError("rate_limited");
  if (status >= 500) return new SyncProviderError("server_error");
  return new SyncProviderError("http_error");
}

async function readBounded(
  response: HttpResponseLike,
  limit: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) throw new SyncProviderError("read_failed");
  const contentLength = response.headers?.get("content-length");
  if (contentLength !== null && contentLength !== undefined) {
    const number = Number(contentLength);
    if (Number.isFinite(number) && number > limit) throw new SyncProviderError("too_large");
  }
  const body = response.body;
  if (body !== null && body !== undefined && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw new SyncProviderError("read_failed");
        }
        const next = await reader.read();
        if (next.done) break;
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw new SyncProviderError("read_failed");
        }
        const chunk = next.value;
        if (!chunk || chunk.byteLength === 0) continue;
        total += chunk.byteLength;
        if (total > limit) {
          await reader.cancel().catch(() => {});
          throw new SyncProviderError("too_large");
        }
        chunks.push(chunk);
      }
    } catch (error) {
      if (error instanceof SyncProviderError) throw error;
      throw new SyncProviderError("read_failed");
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }
  if (typeof response.text === "function") {
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new SyncProviderError("read_failed");
    }
    if (signal?.aborted) throw new SyncProviderError("read_failed");
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > limit) throw new SyncProviderError("too_large");
    return bytes;
  }
  throw new SyncProviderError("invalid_response");
}

function isReconnectError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === "GoogleDriveAuthError" &&
    (error.message === "reconnect_required" ||
      error.message === "invalid_grant" ||
      error.message === "not_configured")
  );
}

function parseJson(bytes: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(value)) throw new Error("not object");
    return value;
  } catch {
    throw new SyncProviderError("invalid_response");
  }
}

export function createGoogleDriveProvider(options: GoogleDriveProviderOptions): SyncProvider {
  const send = createHttpFetch({
    scope: "sync/google-drive/provider",
    logBodies: false,
    logFailures: false,
    fetchImpl: options.fetchImpl,
  });
  async function request(
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string },
    logLabel: string,
  ): Promise<HttpResponseLike> {
    if (options.signal?.aborted) {
      throw new Error("aborted");
    }
    const token = await options.accessToken(options.signal);
    if (options.signal?.aborted) {
      throw new Error("aborted");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await send(url, {
        method: init.method,
        headers: { ...init.headers, authorization: `Bearer ${token}` },
        body: init.body,
        redirect: "manual",
        signal: controller.signal,
        logLabel,
      });
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  async function metadata(fileId: string): Promise<SyncFileEntry> {
    const encoded = requireFileId(fileId);
    let response: HttpResponseLike;
    try {
      response = await request(
        `${FILES_URL}/${encoded}?fields=${encodeURIComponent(OBJECT_FIELDS)}`,
        { method: "GET" },
        "google-drive/metadata",
      );
    } catch (error) {
      if (isReconnectError(error)) throw error;
      throw new SyncProviderError("http_error");
    }
    if (!response.ok) throw statusError(response.status);
    const parsed = parseJson(await readBounded(response, METADATA_LIMIT, options.signal));
    const entry = fileEntryFrom(parsed);
    if (entry === null) throw new SyncProviderError("invalid_metadata");
    if (entry.id !== fileId) throw new SyncProviderError("wrong_id");
    return entry;
  }

  async function outcome(
    response: HttpResponseLike | null,
    fileId: string,
  ): Promise<SyncWriteResult> {
    if (response === null) {
      return {
        status: "uncertain",
        fileId,
        reason: options.signal?.aborted ? "aborted" : "network",
      };
    }
    if (response.ok) {
      let parsed: Record<string, unknown>;
      try {
        parsed = parseJson(await readBounded(response, METADATA_LIMIT, options.signal));
      } catch {
        return { status: "uncertain", fileId, reason: "invalid_response" };
      }
      if (parsed.id !== fileId) throw new SyncProviderError("wrong_id");
      const version = normalizeVersion(parsed.version);
      if (version === null) return { status: "uncertain", fileId, reason: "invalid_response" };
      return { status: "ok", fileId, version };
    }
    if (response.status === 409) return { status: "uncertain", fileId, reason: "conflict" };
    if (response.status === 408) return { status: "uncertain", fileId, reason: "timeout" };
    if (response.status === 429) return { status: "uncertain", fileId, reason: "rate_limited" };
    if (response.status >= 500) return { status: "uncertain", fileId, reason: "server_error" };
    throw statusError(response.status);
  }

  return {
    account: options.account,

    async listFiles() {
      const all: SyncFileEntry[] = [];
      const seenIds = new Set<string>();
      const seenTokens = new Set<string>();
      let pageToken: string | null = null;
      for (;;) {
        const url = new URL(FILES_URL);
        url.searchParams.set("spaces", "appDataFolder");
        url.searchParams.set("q", LIST_QUERY);
        url.searchParams.set("fields", LIST_FIELDS);
        url.searchParams.set("pageSize", "1000");
        if (pageToken !== null) url.searchParams.set("pageToken", pageToken);
        let response: HttpResponseLike;
        try {
          response = await request(url.toString(), { method: "GET" }, "google-drive/list");
        } catch (error) {
          if (isReconnectError(error)) throw error;
          throw new SyncProviderError("http_error");
        }
        if (!response.ok) throw statusError(response.status);
        const parsed = parseJson(await readBounded(response, METADATA_LIMIT, options.signal));
        if (!Array.isArray(parsed.files)) throw new SyncProviderError("invalid_listing");
        for (const raw of parsed.files) {
          const entry = fileEntryFrom(raw);
          if (entry === null) throw new SyncProviderError("invalid_metadata");
          if (seenIds.has(entry.id)) throw new SyncProviderError("invalid_listing");
          seenIds.add(entry.id);
          all.push(entry);
        }
        const next = parsed.nextPageToken;
        if (next === undefined) break;
        if (typeof next !== "string" || next.length === 0 || seenTokens.has(next)) {
          throw new SyncProviderError("invalid_listing");
        }
        seenTokens.add(next);
        pageToken = next;
      }
      return all;
    },

    async reserveFileId() {
      const url = `${FILES_URL}/generateIds?space=appDataFolder&count=1`;
      let response: HttpResponseLike;
      try {
        response = await request(url, { method: "GET" }, "google-drive/generate-ids");
      } catch (error) {
        if (isReconnectError(error)) throw error;
        throw new SyncProviderError("http_error");
      }
      if (!response.ok) throw statusError(response.status);
      const parsed = parseJson(await readBounded(response, METADATA_LIMIT, options.signal));
      const ids = parsed.ids;
      if (!Array.isArray(ids) || ids.length !== 1 || !validFileId(ids[0])) {
        throw new SyncProviderError("invalid_response");
      }
      return ids[0];
    },

    async readFile(fileId, expectedVersion) {
      requireFileId(fileId);
      const before = await metadata(fileId);
      if (expectedVersion !== undefined && before.version !== expectedVersion) {
        throw new SyncProviderError("version_changed");
      }
      if (before.size > HEAD_LIMIT) throw new SyncProviderError("too_large");
      let response: HttpResponseLike;
      try {
        response = await request(
          `${FILES_URL}/${encodeURIComponent(fileId)}?alt=media`,
          { method: "GET" },
          "google-drive/read-head",
        );
      } catch (error) {
        if (isReconnectError(error)) throw error;
        throw new SyncProviderError("http_error");
      }
      if (!response.ok) throw statusError(response.status);
      const bytes = await readBounded(response, HEAD_LIMIT, options.signal);
      if (bytes.byteLength === 0) throw new SyncProviderError("invalid_response");
      const after = await metadata(fileId);
      if (after.version !== before.version) throw new SyncProviderError("version_changed");
      return { fileId, version: before.version, bytes };
    },

    async createFile(fileId, bytes) {
      requireFileId(fileId);
      if (bytes.byteLength > HEAD_LIMIT) throw new SyncProviderError("too_large");
      const boundary = `langnext_${crypto.randomUUID().replaceAll("-", "")}`;
      const metadataJson = JSON.stringify({
        id: fileId,
        name: `langnext-config-${fileId}`,
        parents: ["appDataFolder"],
        appProperties: { [MARKER_KEY]: MARKER_VALUE },
      });
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n` +
        `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n` +
        new TextDecoder().decode(bytes) +
        `\r\n--${boundary}--\r\n`;
      const url = `${UPLOAD_URL}?uploadType=multipart&fields=id%2Cversion`;
      let response: HttpResponseLike | null;
      try {
        response = await request(
          url,
          {
            method: "POST",
            headers: { "content-type": `multipart/related; boundary=${boundary}` },
            body,
          },
          "google-drive/create-head",
        );
      } catch {
        response = null;
      }
      return outcome(response, fileId);
    },

    async updateFile(fileId, bytes) {
      requireFileId(fileId);
      if (bytes.byteLength > HEAD_LIMIT) throw new SyncProviderError("too_large");
      const url = `${UPLOAD_URL}/${encodeURIComponent(fileId)}?uploadType=media&fields=id%2Cversion`;
      let response: HttpResponseLike | null;
      try {
        response = await request(
          url,
          {
            method: "PATCH",
            headers: { "content-type": "text/plain; charset=UTF-8" },
            body: new TextDecoder().decode(bytes),
          },
          "google-drive/update-head",
        );
      } catch {
        response = null;
      }
      return outcome(response, fileId);
    },
  };
}
