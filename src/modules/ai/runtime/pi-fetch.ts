import { t } from "nsh/i18n";
import { createHttpFetch, type FetchLike, type HttpResponseLike } from "../../../services/http";
import { createHttpLog, httpLogTarget } from "../../../services/http-log";
import { ProviderProtocolError } from "../contracts/errors";
import { DEFAULT_HTTP_TIMEOUT_MS, statusError } from "./http";
import { assertSameOrigin } from "./route";

const log = createHttpLog("ai/http");

export interface PiFetchOptions {
  baseUrl: string;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
  privatePayloads?: boolean;
  /** Wraps the standard Fetch boundary, for protocol-specific compatibility shims. */
  wrapFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
  /** Pi translates fetch rejections into provider events. Keep the original category for callers. */
  onError?: (error: ProviderProtocolError) => void;
  onSend?: () => void | Promise<void>;
}

function unreadable(): ProviderProtocolError {
  return new ProviderProtocolError("invalid_response", t("protocol.error.unreadable"));
}

/** A buffered FetchLike may expose only text() or json(). */
async function bufferedBody(response: HttpResponseLike): Promise<string | null> {
  if (response.status === 204 || response.status === 205 || response.body === null) return null;
  try {
    return response.text ? await response.text() : JSON.stringify(await response.json());
  } catch {
    throw unreadable();
  }
}

/** A request and its stream share one deadline. Each chunk restarts the idle timer. */
export function createPiFetch(options: PiFetchOptions): typeof fetch {
  const logLabel = options.privatePayloads ? "/ai/generate" : undefined;
  const send = createHttpFetch({
    scope: "ai/http",
    fetchImpl: options.fetchImpl,
    logLabel,
    logFailures: false,
  });
  return async (input, init) => {
    const request = new Request(input, init);
    const signal = options.signal
      ? AbortSignal.any([options.signal, request.signal])
      : request.signal;
    const controller = new AbortController();
    let timer: number | undefined;
    let failure: ProviderProtocolError | undefined;
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let rejectPending: (error: ProviderProtocolError) => void;
    const stopped = new Promise<never>((_, reject) => {
      rejectPending = reject;
    });

    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }

    function fail(error: ProviderProtocolError) {
      if (failure) return failure;
      failure = error;
      finish();
      output?.error(error);
      options.onError?.(error);
      controller.abort();
      reader?.cancel().catch(() => {});
      log.failure(
        request.method,
        httpLogTarget(request.url, logLabel),
        error,
        options.privatePayloads,
      );
      return error;
    }

    function cancel() {
      rejectPending(fail(new ProviderProtocolError("cancelled", t("protocol.error.cancelled"))));
    }

    function arm() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        rejectPending(fail(new ProviderProtocolError("timeout", t("protocol.error.timeout"))));
      }, options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS);
    }

    try {
      assertSameOrigin(options.baseUrl, request.url);
      if (signal.aborted)
        throw new ProviderProtocolError("cancelled", t("protocol.error.cancelled"));
      signal.addEventListener("abort", cancel, { once: true });
      arm();
      const body = request.body ? await Promise.race([request.text(), stopped]) : undefined;
      if (failure) throw failure;
      const headers = Object.fromEntries(request.headers);
      await options.onSend?.();
      const response = await Promise.race([
        send(request.url, {
          method: request.method,
          headers,
          body,
          redirect: "error",
          signal: controller.signal,
        }),
        stopped,
      ]);
      if (failure) throw failure;
      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        throw statusError(response.status);
      }
      const metadata = {
        status: response.status,
        headers:
          response.headers instanceof Headers
            ? response.headers
            : (() => {
                const contentType = response.headers?.get("content-type");
                return contentType ? { "content-type": contentType } : undefined;
              })(),
      };
      arm();
      if (!response.body) {
        const text = await Promise.race([bufferedBody(response), stopped]);
        finish();
        return new Response(text, metadata);
      }

      const source = response.body.getReader();
      reader = source;
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(destination) {
          output = destination;
        },
        async pull(destination) {
          try {
            const next = await source.read();
            if (failure || cancelled) return;
            if (next.done) {
              finish();
              destination.close();
            } else {
              arm();
              destination.enqueue(next.value);
            }
          } catch {
            if (!cancelled) fail(unreadable());
          }
        },
        cancel() {
          cancelled = true;
          finish();
          return source.cancel();
        },
      });
      return new Response(stream, metadata);
    } catch (error) {
      throw fail(
        error instanceof ProviderProtocolError
          ? error
          : new ProviderProtocolError("network", t("protocol.error.networkDefault")),
      );
    }
  };
}
