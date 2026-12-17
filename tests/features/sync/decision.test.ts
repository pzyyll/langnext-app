import { expect, test } from "nsh/test";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import { readConfiguration } from "../../../src/features/configuration/snapshot";
import {
  decodeSyncHead,
  encodeSyncHead,
  summarizeSyncHead,
  syncPayloadDigest,
  type SyncHead,
  type SyncHeadSummary,
} from "../../../src/features/sync/head";
import {
  compareSyncClocks,
  decideSync,
  joinSyncClocks,
  nextSyncClock,
  type SyncBaseline,
} from "../../../src/features/sync/decision";

initializeIntegrations();
const registry = getIntegrationRegistry();
const WRITER = "11111111-1111-4111-8111-111111111111";

async function defaultPayload() {
  const snapshot = await readConfiguration({ getItem: async () => null }, registry);
  expect(snapshot.ok).toBe(true);
  if (!snapshot.ok) throw new Error("default snapshot must read");
  return { configuration: snapshot.value };
}

test("sync head: decodes a valid strict head and rejects wrong shape, clocks and policy", async () => {
  const payload = await defaultPayload();
  const head: SyncHead = {
    version: 1,
    writer: WRITER,
    clock: { [WRITER]: 1 },
    includeCredentials: false,
    payload,
  };
  const text = encodeSyncHead(head);
  const decoded = await decodeSyncHead(text, registry);
  expect(decoded).toEqual(head);
  expect(syncPayloadDigest(decoded.payload)).toBe(syncPayloadDigest(payload));

  const duplicated = text.replace('"version":1', '"version":1,"version":1');
  await expect(decodeSyncHead(duplicated, registry)).rejects.toMatchObject({
    code: "duplicate_json_key",
  });
  const parsed = JSON.parse(text) as Record<string, unknown>;
  await expect(
    decodeSyncHead(JSON.stringify({ ...parsed, history: [] }), registry),
  ).rejects.toMatchObject({ code: "unsupported_kind" });
  await expect(
    decodeSyncHead(JSON.stringify({ ...parsed, version: 2 }), registry),
  ).rejects.toMatchObject({ code: "unsupported_version" });
  await expect(
    decodeSyncHead(JSON.stringify({ ...parsed, writer: "hostname" }), registry),
  ).rejects.toMatchObject({ code: "invalid_writer" });
  await expect(
    decodeSyncHead(JSON.stringify({ ...parsed, clock: {} }), registry),
  ).rejects.toMatchObject({ code: "invalid_clock" });
  await expect(
    decodeSyncHead(JSON.stringify({ ...parsed, clock: { [WRITER]: 0 } }), registry),
  ).rejects.toMatchObject({ code: "invalid_clock" });
  await expect(
    decodeSyncHead(
      JSON.stringify({
        ...parsed,
        includeCredentials: true,
      }),
      registry,
    ),
  ).rejects.toMatchObject({ code: "invalid_policy" });
  await expect(
    decodeSyncHead(
      JSON.stringify({
        ...parsed,
        payload: { configuration: payload.configuration, credentials: [] },
      }),
      registry,
    ),
  ).rejects.toMatchObject({ code: "invalid_policy" });
  await expect(
    decodeSyncHead(
      JSON.stringify({
        ...parsed,
        payload: { format: "langnext.quickHistory", version: 1, actions: [] },
      }),
      registry,
    ),
  ).rejects.toMatchObject({ code: "invalid_payload" });
});

function summary(
  fileId: string,
  writer: string,
  clock: Record<string, number>,
  payloadDigest: string,
  includeCredentials = false,
): SyncHeadSummary {
  return { fileId, writer, clock, includeCredentials, payloadDigest };
}

function baseline(clock: Record<string, number>, digest: string): SyncBaseline {
  return { clock, digest, includeCredentials: false };
}

function input(
  base: SyncBaseline | null,
  localDigest: string,
  heads: SyncHeadSummary[],
  writer = "A",
) {
  return {
    baseline: base,
    localDigest,
    includeCredentials: false,
    writer,
    heads,
    completeListing: true,
  };
}

test("sync decision: A/B clock skew conflicts, then a dominating resolution adds exactly one counter", () => {
  const left = { A: 2 };
  const right = { A: 1, B: 1 };
  expect(compareSyncClocks(left, right)).toBe("concurrent");
  const a = summary("file-a", "A", left, "digest-a");
  const b = summary("file-b", "B", right, "digest-b");
  const decision = decideSync(
    input(baseline({ A: 1 }, "digest-base"), "digest-local", [a, b], "B"),
  );
  expect(decision.kind).toBe("conflict");
  if (decision.kind === "conflict") expect(decision.candidates).toHaveLength(2);

  const resolved = nextSyncClock("B", [a.clock, b.clock]);
  expect(resolved).toEqual({ A: 2, B: 2 });
  expect(Object.values(resolved).reduce((sum, value) => sum + value, 0)).toBe(
    Object.values(joinSyncClocks([a.clock, b.clock])).reduce((sum, value) => sum + value, 0) + 1,
  );
  const newHead = summary("file-b", "B", resolved, "digest-b");
  expect(decideSync(input(baseline(resolved, "digest-b"), "digest-b", [a, newHead], "B"))).toEqual({
    kind: "none",
  });
});

test("sync decision: local-only change publishes, one remote successor stages, and both conflict", () => {
  const base = baseline({ A: 1 }, "d1");
  const sameHead = summary("fa", "A", { A: 1 }, "d1");
  expect(decideSync(input(base, "d1", [sameHead]))).toEqual({ kind: "none" });
  expect(decideSync(input(base, "d-local", [sameHead]))).toEqual({
    kind: "publish",
    reason: "local_only",
    nextClock: { A: 2 },
  });
  const successor = summary("fb", "B", { A: 1, B: 1 }, "d-remote");
  expect(decideSync(input(base, "d1", [successor]))).toEqual({
    kind: "stage_remote",
    head: successor,
  });
  expect(decideSync(input(base, "d-local", [successor])).kind).toBe("conflict");
});

test("sync decision: concurrent equal payloads publish one joined clock without reapplying", () => {
  const base = baseline({ A: 1 }, "d1");
  const local = summary("fa", "A", { A: 2 }, "d-new");
  const remote = summary("fb", "B", { A: 1, B: 1 }, "d-new");
  expect(decideSync(input(base, "d-new", [local, remote], "B"))).toEqual({
    kind: "publish",
    reason: "joined_equal_heads",
    nextClock: { A: 2, B: 2 },
  });
  const unchangedSuccessor = summary("fc", "B", { A: 1, B: 1 }, "d1");
  expect(decideSync(input(base, "d1", [unchangedSuccessor]))).toEqual({
    kind: "accept_remote_clock",
    clock: { A: 1, B: 1 },
    digest: "d1",
  });
});

test("sync decision: first use, incomplete observation, regression, invalid state and overflow pause or offer review", () => {
  const base = baseline({ A: 1 }, "d1");
  expect(decideSync(input(null, "d1", []))).toEqual({ kind: "first_use_empty" });
  const existing = summary("fb", "B", { B: 1 }, "d-local");
  expect(decideSync(input(null, "d-local", [existing]))).toMatchObject({
    kind: "first_use_existing",
    identicalToLocal: true,
  });
  expect(decideSync({ ...input(base, "d1", []), completeListing: false })).toMatchObject({
    kind: "paused",
    reason: "incomplete_listing",
  });
  expect(decideSync({ ...input(base, "d1", []), knownHeadMissing: true })).toMatchObject({
    kind: "paused",
    reason: "known_head_missing",
  });
  expect(decideSync(input(base, "d1", []))).toMatchObject({
    kind: "paused",
    reason: "remote_empty",
  });
  const older = summary("fa", "A", { A: 0 }, "d1");
  expect(decideSync(input(base, "d1", [older]))).toMatchObject({
    kind: "paused",
    reason: "invalid_head",
  });
  const olderValid = summary("fa", "A", { A: 1 } as never, "d1");
  expect(decideSync(input(baseline({ A: 2 }, "d1"), "d1", [olderValid]))).toMatchObject({
    kind: "paused",
    reason: "clock_regression",
  });
  const sameClockDiff = summary("fa", "A", { A: 1 }, "different");
  expect(decideSync(input(base, "d1", [sameClockDiff]))).toMatchObject({
    kind: "paused",
    reason: "same_clock_different_content",
  });
  const duplicateWriter = [summary("fa", "A", { A: 1 }, "d1"), summary("fb", "A", { A: 2 }, "d2")];
  expect(decideSync(input(base, "d1", duplicateWriter))).toMatchObject({
    kind: "paused",
    reason: "invalid_head",
  });
  const hugeClock = baseline({ A: Number.MAX_SAFE_INTEGER }, "d1");
  expect(
    decideSync(
      input(hugeClock, "d-local", [summary("fa", "A", { A: Number.MAX_SAFE_INTEGER }, "d1")]),
    ),
  ).toMatchObject({ kind: "paused", reason: "counter_overflow" });
});

test("sync head: a canonical payload digest changes with portable configuration but not with credentials omission", async () => {
  const payload = await defaultPayload();
  const other = await defaultPayload();
  other.configuration.general.language = "zh-CN";
  expect(syncPayloadDigest(other)).not.toBe(syncPayloadDigest(payload));
  const withEmpty = { ...payload, credentials: [] } as never;
  expect(syncPayloadDigest(withEmpty)).not.toBe(syncPayloadDigest(payload));
  const head: SyncHead = {
    version: 1,
    writer: WRITER,
    clock: { [WRITER]: 2 },
    includeCredentials: false,
    payload,
  };
  expect(summarizeSyncHead("file-1", head)).toEqual({
    fileId: "file-1",
    writer: WRITER,
    clock: { [WRITER]: 2 },
    includeCredentials: false,
    payloadDigest: syncPayloadDigest(payload),
  });
});

test("sync decision: first join considers only undominated frontier heads and pauses equal clocks with differing content", () => {
  const dominated = summary("fo", "O", { O: 1 }, "d-old");
  const dominantMatching = summary("fb", "B", { O: 1, B: 1 }, "d-local");
  expect(decideSync(input(null, "d-local", [dominated, dominantMatching]))).toEqual({
    kind: "first_use_existing",
    heads: [dominantMatching],
    identicalToLocal: true,
  });

  const forkA = summary("fa", "A", { O: 1, A: 1 }, "d-a");
  const forkB = summary("fb", "B", { O: 1, B: 1 }, "d-local");
  expect(decideSync(input(null, "d-local", [dominated, forkA, forkB]))).toEqual({
    kind: "first_use_existing",
    heads: [forkA, forkB],
    identicalToLocal: false,
  });

  const equalClockA = summary("fa", "A", { A: 1, B: 1 }, "d-1");
  const equalClockB = summary("fb", "B", { A: 1, B: 1 }, "d-2");
  expect(decideSync(input(null, "d-1", [equalClockA, equalClockB]))).toMatchObject({
    kind: "paused",
    reason: "same_clock_different_content",
  });
});
