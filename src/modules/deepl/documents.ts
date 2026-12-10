import { t } from "nsh/i18n";
import { AUTO_LANGUAGE, type LanguageId } from "../../framework/languages";
import { ProviderProtocolError } from "../ai/contracts/errors";
import {
  createHttpFetch,
  type FetchLike,
  type HttpRequestInit,
  type HttpResponseLike,
} from "../../services/http";
import { deeplApiUrl, deepLAuthorization, mapTransportError, requireApiKey } from "./client";
import { toDeepLSourceLanguage, toDeepLTargetLanguage } from "./languages";

/** Largest translated document this app will accept. Decimal megabytes, like the input limit. */
export const DEEPL_DOCUMENT_RESULT_LIMIT_BYTES = 50_000_000;

/** Bound for one document upload, status, or download. Callers may pass a shorter wait. */
export const DEEPL_DOCUMENT_TIMEOUT_MS = 120_000;

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export interface DeepLDocumentClientOptions {
  fetchImpl?: FetchLike;
  /** Test override. Production uses {@link DEEPL_DOCUMENT_RESULT_LIMIT_BYTES}. */
  resultLimitBytes?: number;
}

export interface DeepLDocumentCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DeepLDocumentUploadInput {
  apiKey: string;
  filename: string;
  bytes: Uint8Array;
  sourceLanguage: LanguageId | typeof AUTO_LANGUAGE;
  targetLanguage: LanguageId;
}

export interface DeepLDocumentReceipt {
  documentId: string;
  documentKey: string;
}

export interface DeepLDocumentHandle {
  apiKey: string;
  documentId: string;
  documentKey: string;
}

export type DeepLDocumentStatus =
  | { status: "queued" | "translating"; retryAfterMs: number | null }
  | { status: "done"; billedCharacters: number | null }
  | { status: "error" };

export interface DeepLDocumentClient {
  upload(
    input: DeepLDocumentUploadInput,
    options?: DeepLDocumentCallOptions,
  ): Promise<DeepLDocumentReceipt>;
  status(
    input: DeepLDocumentHandle,
    options?: DeepLDocumentCallOptions,
  ): Promise<DeepLDocumentStatus>;
  download(input: DeepLDocumentHandle, options?: DeepLDocumentCallOptions): Promise<Uint8Array>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(): never {
  throw new ProviderProtocolError("invalid_response", t("deepl.error.invalidResponse"));
}

function documentTooLarge(): never {
  throw new ProviderProtocolError("invalid_request", t("deepl.error.documentTooLarge"));
}

function unsupportedLanguage(): never {
  throw new ProviderProtocolError("invalid_request", t("deepl.error.unsupportedLanguage"));
}

function fileType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".docx")) return DOCX_TYPE;
  if (lower.endsWith(".pptx")) return PPTX_TYPE;
  if (lower.endsWith(".txt")) return "text/plain";
  return "application/pdf";
}

function retryAfterMs(response: HttpResponseLike): number | null {
  const raw = response.headers?.get("Retry-After");
  if (!raw) return null;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1000);
}

function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function declaredLength(response: HttpResponseLike): number | null {
  const raw = response.headers?.get("Content-Length");
  if (!raw) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function looksLikeJsonObject(bytes: Uint8Array): boolean {
  const start = bytes.findIndex(
    (byte) => byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d,
  );
  if (start < 0 || bytes[start] !== 0x7b) return false;
  try {
    return isPlainObject(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return false;
  }
}

async function send(
  fetchImpl: FetchLike,
  url: string,
  init: HttpRequestInit,
  options: DeepLDocumentCallOptions,
): Promise<HttpResponseLike> {
  if (options.signal?.aborted) {
    throw new ProviderProtocolError("cancelled", t("protocol.error.cancelled"));
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEEPL_DOCUMENT_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      mapTransportError(
        new ProviderProtocolError("invalid_request", t("deepl.error.rejected"), response.status),
      );
    }
    return response;
  } catch (error) {
    if (timedOut) throw new ProviderProtocolError("timeout", t("protocol.error.timeout"));
    if (options.signal?.aborted) {
      throw new ProviderProtocolError("cancelled", t("protocol.error.cancelled"));
    }
    if (error instanceof ProviderProtocolError) mapTransportError(error);
    throw new ProviderProtocolError("network", t("protocol.error.networkDefault"));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

async function readJson(response: HttpResponseLike): Promise<Record<string, unknown>> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    invalidResponse();
  }
  if (!isPlainObject(payload)) invalidResponse();
  return payload;
}

async function readFile(response: HttpResponseLike, limit: number): Promise<Uint8Array> {
  const declared = declaredLength(response);
  if (declared !== null && declared > limit) documentTooLarge();
  const type = response.headers?.get("Content-Type") ?? "";
  if (/json/i.test(type)) invalidResponse();
  if (!response.body) invalidResponse();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      total += step.value.byteLength;
      if (total > limit) {
        await reader.cancel();
        documentTooLarge();
      }
      chunks.push(step.value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) invalidResponse();
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (looksLikeJsonObject(bytes)) invalidResponse();
  return bytes;
}

function receipt(payload: Record<string, unknown>): DeepLDocumentReceipt {
  const documentId = payload.document_id;
  const documentKey = payload.document_key;
  if (typeof documentId !== "string" || documentId.length === 0) invalidResponse();
  if (typeof documentKey !== "string" || documentKey.length === 0) invalidResponse();
  return { documentId, documentKey };
}

function phase(payload: Record<string, unknown>, response: HttpResponseLike): DeepLDocumentStatus {
  if (payload.status === "queued" || payload.status === "translating") {
    return { status: payload.status, retryAfterMs: retryAfterMs(response) };
  }
  if (payload.status === "done") {
    return { status: "done", billedCharacters: readCount(payload.billed_characters) };
  }
  if (payload.status === "error") return { status: "error" };
  invalidResponse();
}

/** Creates the DeepL document client. It performs no I/O until a call. */
export function createDeepLDocumentClient(
  options: DeepLDocumentClientOptions = {},
): DeepLDocumentClient {
  const limit = options.resultLimitBytes ?? DEEPL_DOCUMENT_RESULT_LIMIT_BYTES;
  const http = createHttpFetch({
    fetchImpl: options.fetchImpl,
    scope: "deepl/document",
    logBodies: false,
  });

  const authorized = (apiKey: string): Record<string, string> => ({
    Authorization: deepLAuthorization(apiKey),
  });

  const keyBody = (documentKey: string): string => JSON.stringify({ document_key: documentKey });

  return {
    upload: async (input, callOptions = {}) => {
      const apiKey = requireApiKey(input.apiKey);
      const targetLang = toDeepLTargetLanguage(input.targetLanguage);
      if (targetLang === null) unsupportedLanguage();
      const sourceLang =
        input.sourceLanguage === AUTO_LANGUAGE ? null : toDeepLSourceLanguage(input.sourceLanguage);
      if (input.sourceLanguage !== AUTO_LANGUAGE && sourceLang === null) unsupportedLanguage();

      const form = new FormData();
      form.append(
        "file",
        new File([input.bytes], input.filename, { type: fileType(input.filename) }),
      );
      form.append("target_lang", targetLang);
      if (sourceLang !== null) form.append("source_lang", sourceLang);

      const response = await send(
        http,
        deeplApiUrl(apiKey, "/v2/document"),
        {
          method: "POST",
          headers: authorized(apiKey),
          body: form,
          redirect: "error",
          signal: callOptions.signal ?? new AbortController().signal,
          logLabel: "/v2/document",
        },
        callOptions,
      );
      return receipt(await readJson(response));
    },

    status: async (input, callOptions = {}) => {
      const apiKey = requireApiKey(input.apiKey);
      const response = await send(
        http,
        deeplApiUrl(apiKey, `/v2/document/${encodeURIComponent(input.documentId)}`),
        {
          method: "POST",
          headers: { ...authorized(apiKey), "Content-Type": "application/json" },
          body: keyBody(input.documentKey),
          redirect: "error",
          signal: callOptions.signal ?? new AbortController().signal,
          logLabel: "/v2/document/status",
        },
        callOptions,
      );
      return phase(await readJson(response), response);
    },

    download: async (input, callOptions = {}) => {
      const apiKey = requireApiKey(input.apiKey);
      const response = await send(
        http,
        deeplApiUrl(apiKey, `/v2/document/${encodeURIComponent(input.documentId)}/result`),
        {
          method: "POST",
          headers: { ...authorized(apiKey), "Content-Type": "application/json" },
          body: keyBody(input.documentKey),
          redirect: "error",
          signal: callOptions.signal ?? new AbortController().signal,
          logLabel: "/v2/document/result",
        },
        callOptions,
      );
      return readFile(response, limit);
    },
  };
}
