// ABOUTME: One deterministic fallback chain for OCR, language detection, and dictionary channels.
// ABOUTME: Stops on a hit, cancellation, or a non-retryable failure; keeps misses and the last failure.

/** One step's result: the value, a skip, a retryable-or-not failure, or cancellation. */
export type ChainStepOutcome<T, F = string> =
  | { kind: "done"; value: T }
  | { kind: "cancelled" }
  | { kind: "unavailable"; reason: F }
  | { kind: "failed"; failure: F };

/**
 * Decides whether a failure lets the next entry run, and optionally whether a done
 * value is a hit or a miss. Omitting `continueOnValue` makes every value a hit.
 */
export interface ChainPolicy<F = string, T = unknown> {
  /** Returns false to stop the chain on this failure. */
  continueOn(failure: F): boolean;
  /** Returns false to treat a `done` value as a miss and run the next entry. */
  continueOnValue?(value: T): boolean;
}

/** A policy that supplies a value predicate; only such a chain can report a miss. */
export interface ChainValuePolicy<F = string, T = unknown> extends ChainPolicy<F, T> {
  continueOnValue(value: T): boolean;
}

/**
 * The chain's result; `unavailable` carries the first reason and `failed` the last
 * failure.
 */
export type ChainOutcome<T, F = string> =
  | { kind: "done"; value: T }
  | { kind: "cancelled" }
  | { kind: "unavailable"; reason: F | null }
  | { kind: "failed"; failure: F };

/** The result of a chain with a value predicate; `miss` carries the first non-hit value. */
export type ChainFallbackOutcome<T, F = string> = ChainOutcome<T, F> | { kind: "miss"; value: T };

function cancelled<T, F>(): ChainOutcome<T, F> {
  return { kind: "cancelled" };
}

/**
 * Runs entries in order until a hit, cancellation, or a failure the policy does not
 * retry. Without a hit, the last retryable failure wins over the first remembered
 * miss, which in turn wins over the first unavailable reason. A policy without
 * `continueOnValue` treats every value as a hit and never reports a miss.
 */
export function runChain<T, F, E>(
  entries: readonly E[],
  run: (entry: E) => ChainStepOutcome<T, F> | Promise<ChainStepOutcome<T, F>>,
  policy: ChainValuePolicy<F, T>,
  signal?: AbortSignal,
): Promise<ChainFallbackOutcome<T, F>>;
export function runChain<T, F, E>(
  entries: readonly E[],
  run: (entry: E) => ChainStepOutcome<T, F> | Promise<ChainStepOutcome<T, F>>,
  policy: ChainPolicy<F, T>,
  signal?: AbortSignal,
): Promise<ChainOutcome<T, F>>;
export async function runChain<T, F, E>(
  entries: readonly E[],
  run: (entry: E) => ChainStepOutcome<T, F> | Promise<ChainStepOutcome<T, F>>,
  policy: ChainPolicy<F, T>,
  signal?: AbortSignal,
): Promise<ChainFallbackOutcome<T, F>> {
  let firstMiss: T | undefined;
  let hasMiss = false;
  let firstUnavailable: F | null = null;
  let lastFailure: F | null = null;

  for (const entry of entries) {
    if (signal?.aborted) return cancelled();
    const outcome = await run(entry);
    if (signal?.aborted) return cancelled();
    if (outcome.kind === "done") {
      if (policy.continueOnValue === undefined || policy.continueOnValue(outcome.value)) {
        return { kind: "done", value: outcome.value };
      }
      if (!hasMiss) {
        hasMiss = true;
        firstMiss = outcome.value;
      }
      continue;
    }
    if (outcome.kind === "cancelled") return cancelled();
    if (outcome.kind === "unavailable") {
      firstUnavailable ??= outcome.reason;
      continue;
    }
    lastFailure = outcome.failure;
    if (!policy.continueOn(outcome.failure)) {
      return { kind: "failed", failure: outcome.failure };
    }
  }

  if (lastFailure !== null) return { kind: "failed", failure: lastFailure };
  if (hasMiss) return { kind: "miss", value: firstMiss as T };
  return { kind: "unavailable", reason: firstUnavailable };
}
