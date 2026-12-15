import type { SyncHeadSummary } from "./head";

export type SyncClock = Readonly<Record<string, number>>;
export type SyncClockRelation = "equal" | "left_dominates" | "right_dominates" | "concurrent";

export interface SyncBaseline {
  clock: SyncClock;
  digest: string;
  includeCredentials: boolean;
}

export type SyncPauseReason =
  | "incomplete_listing"
  | "known_head_missing"
  | "mixed_salts"
  | "policy_changed"
  | "duplicate_writer"
  | "invalid_head"
  | "same_clock_different_content"
  | "clock_regression"
  | "remote_empty"
  | "counter_overflow";

export type SyncDecision =
  | { kind: "none" }
  | { kind: "first_use_empty" }
  | { kind: "first_use_existing"; heads: SyncHeadSummary[]; identicalToLocal: boolean }
  | { kind: "publish"; reason: "local_only" | "joined_equal_heads"; nextClock: SyncClock }
  | { kind: "stage_remote"; head: SyncHeadSummary }
  | { kind: "accept_remote_clock"; clock: SyncClock; digest: string }
  | { kind: "conflict"; candidates: SyncHeadSummary[] }
  | { kind: "paused"; reason: SyncPauseReason };

export interface SyncDecisionInput {
  baseline: SyncBaseline | null;
  localDigest: string;
  includeCredentials: boolean;
  writer: string;
  heads: readonly SyncHeadSummary[];
  completeListing: boolean;
  knownHeadMissing?: boolean;
  mixedSalts?: boolean;
  policyChanged?: boolean;
}

function paused(reason: SyncPauseReason): SyncDecision {
  return { kind: "paused", reason };
}

export function compareSyncClocks(left: SyncClock, right: SyncClock): SyncClockRelation {
  let leftGreater = false;
  let rightGreater = false;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    const a = left[key] ?? 0;
    const b = right[key] ?? 0;
    if (a > b) leftGreater = true;
    else if (a < b) rightGreater = true;
  }
  if (leftGreater && rightGreater) return "concurrent";
  if (leftGreater) return "left_dominates";
  if (rightGreater) return "right_dominates";
  return "equal";
}

/** Component-wise maximum, with keys sorted for a stable object. */
export function joinSyncClocks(clocks: readonly SyncClock[]): SyncClock {
  const joined: Record<string, number> = {};
  for (const clock of clocks) {
    for (const [writer, value] of Object.entries(clock)) {
      joined[writer] = Math.max(joined[writer] ?? 0, value);
    }
  }
  const sorted: Record<string, number> = {};
  for (const writer of Object.keys(joined).sort()) sorted[writer] = joined[writer]!;
  return sorted;
}

/** Joins only the accepted clocks and increments this writer exactly once. */
export function nextSyncClock(writer: string, accepted: readonly SyncClock[]): SyncClock {
  const joined = joinSyncClocks(accepted);
  const next = (joined[writer] ?? 0) + 1;
  if (!Number.isSafeInteger(next)) throw new RangeError("counter_overflow");
  return { ...joined, [writer]: next };
}

function validClock(clock: SyncClock, writer: string): boolean {
  if (typeof clock !== "object" || clock === null) return false;
  if (typeof clock[writer] !== "number" || clock[writer]! <= 0) return false;
  for (const [key, value] of Object.entries(clock)) {
    if (key.length === 0) return false;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return false;
  }
  return true;
}

function frontierOf(heads: readonly SyncHeadSummary[]): SyncHeadSummary[] {
  return heads.filter(
    (head) =>
      !heads.some(
        (other) =>
          other !== head && compareSyncClocks(other.clock, head.clock) === "left_dominates",
      ),
  );
}

function conflict(candidates: readonly SyncHeadSummary[]): SyncDecision {
  return { kind: "conflict", candidates: [...candidates] };
}

function attemptNextClock(writer: string, accepted: readonly SyncClock[]): SyncDecision {
  try {
    return { kind: "publish", reason: "local_only", nextClock: nextSyncClock(writer, accepted) };
  } catch {
    return paused("counter_overflow");
  }
}

/**
 * Pure decision table over validated heads and a last-accepted baseline. Clocks are compared
 * only by counter dominance; timestamps never order them. Concurrent or ambiguous states
 * require an explicit reviewed choice instead of manufacturing a join.
 */
export function decideSync(input: SyncDecisionInput): SyncDecision {
  if (!input.completeListing) return paused("incomplete_listing");
  if (input.knownHeadMissing === true) return paused("known_head_missing");
  if (input.mixedSalts === true) return paused("mixed_salts");
  if (input.policyChanged === true) return paused("policy_changed");
  if (input.baseline !== null && input.includeCredentials !== input.baseline.includeCredentials) {
    return paused("policy_changed");
  }
  const files = new Set<string>();
  const writers = new Set<string>();
  for (const head of input.heads) {
    if (head.fileId.length === 0 || files.has(head.fileId)) return paused("invalid_head");
    if (writers.has(head.writer) || !validClock(head.clock, head.writer)) {
      return paused("invalid_head");
    }
    files.add(head.fileId);
    writers.add(head.writer);
    if (input.baseline !== null && head.includeCredentials !== input.baseline.includeCredentials) {
      return paused("policy_changed");
    }
  }

  if (input.baseline === null) {
    if (input.heads.length === 0) return { kind: "first_use_empty" };
    return {
      kind: "first_use_existing",
      heads: [...input.heads],
      identicalToLocal: input.heads.every((head) => head.payloadDigest === input.localDigest),
    };
  }
  const baseline = input.baseline;
  const frontier = frontierOf(input.heads);
  if (frontier.length === 0) return paused("remote_empty");
  for (let left = 0; left < frontier.length; left += 1) {
    for (let right = left + 1; right < frontier.length; right += 1) {
      const first = frontier[left]!;
      const second = frontier[right]!;
      if (
        compareSyncClocks(first.clock, second.clock) === "equal" &&
        first.payloadDigest !== second.payloadDigest
      ) {
        return paused("same_clock_different_content");
      }
    }
  }
  for (const head of frontier) {
    if (
      compareSyncClocks(head.clock, baseline.clock) === "equal" &&
      head.payloadDigest !== baseline.digest
    ) {
      return paused("same_clock_different_content");
    }
  }
  const successors = frontier.filter(
    (head) => compareSyncClocks(head.clock, baseline.clock) === "left_dominates",
  );
  const unchanged = frontier.filter(
    (head) =>
      compareSyncClocks(head.clock, baseline.clock) === "equal" &&
      head.payloadDigest === baseline.digest,
  );
  const concurrent = frontier.filter(
    (head) => compareSyncClocks(head.clock, baseline.clock) === "concurrent",
  );
  if (successors.length === 0 && unchanged.length === 0) {
    if (concurrent.length > 0) return conflict(concurrent);
    return paused("clock_regression");
  }
  if (successors.length === 0) {
    if (concurrent.length > 0) return conflict([...unchanged, ...concurrent]);
    if (input.localDigest !== baseline.digest) {
      return attemptNextClock(input.writer, [baseline.clock]);
    }
    return { kind: "none" };
  }
  if (concurrent.length > 0) return conflict([...successors, ...concurrent]);
  const firstDigest = successors[0]!.payloadDigest;
  const sameDigest = successors.every((head) => head.payloadDigest === firstDigest);
  const localChanged = input.localDigest !== baseline.digest;
  if (!sameDigest) return conflict(successors);
  if (localChanged && firstDigest !== input.localDigest) return conflict(successors);
  if (localChanged && firstDigest === input.localDigest) {
    try {
      return {
        kind: "publish",
        reason: "joined_equal_heads",
        nextClock: nextSyncClock(
          input.writer,
          successors.map((head) => head.clock),
        ),
      };
    } catch {
      return paused("counter_overflow");
    }
  }
  if (firstDigest === baseline.digest) {
    return {
      kind: "accept_remote_clock",
      clock: joinSyncClocks(successors.map((head) => head.clock)),
      digest: baseline.digest,
    };
  }
  return { kind: "stage_remote", head: successors[0]! };
}
