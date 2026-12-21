import type { HttpResponseLike } from "../../../services/http";

export interface AbortWait {
  promise: Promise<never>;
  stop: () => void;
}

/** Rejects when `signal` aborts. The returned promise never resolves. */
export function trackAbort(signal: AbortSignal): AbortWait {
  let rejectAbort: (error: Error) => void = () => {};
  let stopped = false;
  const promise = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  promise.catch(() => {});
  const onAbort = () => {
    if (!stopped) rejectAbort(new Error("aborted"));
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  return {
    promise,
    stop: () => {
      stopped = true;
      signal.removeEventListener("abort", onAbort);
    },
  };
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function headerValue(response: HttpResponseLike, name: string): string | null {
  const headers = response.headers;
  if (!headers) return null;
  return headers.get(name) ?? headers.get(name.toLowerCase());
}

export function discardBody(body: ReadableStream<Uint8Array> | null | undefined): void {
  if (!body) return;
  try {
    void Promise.resolve(body.cancel()).catch(() => {});
  } catch {
    // The caller already has its result. Cleanup must not change it or block it.
  }
}

export type BoundedBody = Uint8Array | "too_large" | "empty" | "aborted";

/** Reads one response body, stopping at `maxBytes` or when `signal` aborts. */
export async function readBoundedBody(
  response: HttpResponseLike,
  maxBytes: number,
  abortPromise: Promise<never>,
  signal: AbortSignal,
): Promise<BoundedBody> {
  if (signal.aborted) {
    discardBody(response.body);
    return "aborted";
  }
  const declared = headerValue(response, "content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      discardBody(response.body);
      return "too_large";
    }
  }

  const stream = response.body;
  if (!stream) return "empty";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const stopReader = () => {
    try {
      void Promise.resolve(reader.cancel()).catch(() => {});
    } catch {
      // Same as discardBody: do not wait for a stalled cancel.
    }
  };
  try {
    while (true) {
      if (signal.aborted) return "aborted";
      const readPromise = reader.read();
      readPromise.catch(() => {});
      const next = await Promise.race([readPromise, abortPromise]);
      if (next.done) break;
      const value = next.value;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) return "too_large";
      chunks.push(value);
    }
  } catch {
    return "aborted";
  } finally {
    stopReader();
  }
  return total === 0 ? "empty" : concatBytes(chunks, total);
}
