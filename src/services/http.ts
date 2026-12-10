import {
  createHttpLog,
  httpLogTarget,
  HTTP_LOG_PAYLOAD_LIMIT,
  isCredentialName,
  type HttpLog,
} from "./http-log";

/** What one call sends. `logLabel` stays here; every other field maps onto `RequestInit`. */
export interface HttpRequestInit {
  method: string;
  headers: Record<string, string>;
  /** Text, or multipart form data whose boundary the runtime sets. */
  body?: string | FormData;
  redirect?: "follow" | "manual" | "error";
  signal: AbortSignal;
  /**
   * Static route used in place of the URL. Document calls set it so ids in the
   * path, and the body, never reach the log.
   */
  logLabel?: string;
}

/** Minimal response shape the app reads; a real `Response` satisfies it. */
export interface HttpResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** Real responses expose headers; a buffered test double may omit them. */
  headers?: { get(name: string): string | null };
  text?(): Promise<string>;
  /** Present on real responses; absent means the body can only be read whole. */
  body?: ReadableStream<Uint8Array> | null;
}

/** Fetch boundary replacement point for isolated tests. */
export type FetchLike = (url: string, init: HttpRequestInit) => Promise<HttpResponseLike>;

export interface CreateHttpFetchOptions {
  /** Replaces the global `fetch`; isolated tests pass a double. */
  fetchImpl?: FetchLike;
  /** Log scope, `<area>/<module>`. */
  scope: string;
  /** Set false when the caller maps errors itself and writes its own failure line. */
  logFailures?: boolean;
  /** Set false to keep request and response bodies out of the log. Defaults to true. */
  logBodies?: boolean;
  /** Static route in place of a potentially sensitive URL on every log line. */
  logLabel?: string;
}

/** Only network calls are logged; `asset:` and `data:` reads stay out of the log. */
const NETWORK_URL = /^https?:\/\//i;

/** Content types whose body is text worth keeping; everything else is only counted. */
const TEXTUAL_BODY = /(?:json|xml|text\/)/i;

/**
 * Wraps the fetch boundary so every call logs its method, URL, status, and failure. A response
 * body the caller reads is logged at debug level unless logBodies is false.
 */
export function createHttpFetch(options: CreateHttpFetchOptions): FetchLike {
  const httpLog = createHttpLog(options.scope);
  const logBodies = options.logBodies !== false;
  const send: FetchLike =
    options.fetchImpl ?? ((url: string, init: HttpRequestInit) => fetch(url, init));
  return async (url, init) => {
    const request = options.logLabel === undefined ? init : { ...init, logLabel: options.logLabel };
    const logged = NETWORK_URL.test(url);
    const labeled = request.logLabel !== undefined;
    const target = httpLogTarget(url, request.logLabel);
    const textBody =
      !labeled && logBodies && typeof request.body === "string" ? request.body : undefined;
    if (logged) httpLog.request(init.method, target, textBody);
    let response: HttpResponseLike;
    try {
      response = await send(url, requestInit(request));
    } catch (error) {
      if (!logged) throw error;
      if (init.signal.aborted) httpLog.aborted(init.method, target);
      else if (options.logFailures !== false) httpLog.failure(init.method, target, error, labeled);
      throw error;
    }
    if (!logged) return response;
    httpLog.response(init.method, target, response.status);
    // A labeled document call never logs a body, even when other callers do.
    if (labeled || !logBodies) return response;
    return watchResponse(response, init.method, target, httpLog);
  };
}

function hasCredentialHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((name) => isCredentialName(name));
}

/** Drops the log label and refuses to follow a redirect that could carry a document credential. */
function requestInit(init: HttpRequestInit): HttpRequestInit {
  const { logLabel, ...request } = init;
  if (logLabel !== undefined && hasCredentialHeader(init.headers) && init.redirect !== "manual") {
    return { ...request, redirect: "error" };
  }
  return request;
}

/** Wraps the response so the log sees the body once the caller reads it. */
function watchResponse(
  response: HttpResponseLike,
  method: string,
  url: string,
  httpLog: HttpLog,
): HttpResponseLike {
  const textual = TEXTUAL_BODY.test(response.headers?.get("content-type") ?? "");
  let reported = false;
  const report = (body: unknown) => {
    if (reported) return;
    reported = true;
    httpLog.responseBody(method, url, response.status, body);
  };

  const watched: HttpResponseLike = {
    ok: response.ok,
    status: response.status,
    headers: response.headers,
    json: async () => {
      const value = await response.json();
      report(value);
      return value;
    },
  };

  const readText = response.text?.bind(response);
  if (readText) {
    watched.text = async () => {
      const text = await readText();
      report(text);
      return text;
    };
  }

  if (response.body) watched.body = watchBody(response.body, textual, report);
  return watched;
}

/**
 * Wraps a response body so the log counts what the caller reads. The reader is taken only on
 * the first read, so a body the caller discards is never pulled; only `read` and `cancel` are
 * replaced, which is all the app uses from a stream.
 */
function watchBody(
  body: ReadableStream<Uint8Array>,
  textual: boolean,
  report: (body: unknown) => void,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const decoder = new TextDecoder();
  let bytes = 0;
  let chars = 0;
  let preview = "";

  const record = (value: Uint8Array) => {
    bytes += value.byteLength;
    if (!textual) return;
    const chunk = decoder.decode(value, { stream: true });
    chars += chunk.length;
    if (preview.length < HTTP_LOG_PAYLOAD_LIMIT) {
      preview += chunk.slice(0, HTTP_LOG_PAYLOAD_LIMIT - preview.length);
    }
  };

  const watched = {
    getReader() {
      reader ??= body.getReader();
      const reading = reader;
      return {
        read: async () => {
          const result = await reading.read();
          if (!result.done) {
            record(result.value);
            return result;
          }
          report(
            textual
              ? { streamedBytes: bytes, streamedChars: chars, preview }
              : { streamedBytes: bytes },
          );
          return result;
        },
        cancel: () => reading.cancel(),
        releaseLock: () => reading.releaseLock(),
        get closed() {
          return reading.closed;
        },
      };
    },
    cancel: () => (reader ? reader.cancel() : body.cancel()),
  };
  return watched as unknown as ReadableStream<Uint8Array>;
}
