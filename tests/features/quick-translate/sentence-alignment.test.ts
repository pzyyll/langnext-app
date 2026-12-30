import type { SentenceAlignmentPair } from "langnext-native";
import { expect, test } from "nsh/test";
import type { EmbeddingChoice } from "../../../src/features/models/embeddings";
import {
  alignSentences,
  type AlignSentencesDeps,
  type AlignSentencesNative,
} from "../../../src/features/quick-translate/sentence-alignment";

const CHOICE: EmbeddingChoice = {
  id: "emb",
  name: "text-embedding-3-small",
  channel: "OpenAI",
  endpoint: "https://api.openai.com/v1/embeddings",
};

const PAIR: SentenceAlignmentPair = {
  sourceStart: 0,
  sourceEnd: 5,
  targetBlockIndex: 0,
  targetStart: 0,
  targetEnd: 3,
};

function makeRemoteFixture(overrides: Partial<AlignSentencesNative> = {}) {
  const embedCalls: string[][] = [];
  let alignEmbeddingsCalls = 0;
  let alignRefinedCalls: { base: number[][]; refinement: number[][] }[] = [];
  const native: AlignSentencesNative = {
    alignSemantic: async () => null,
    embeddingInputs: () => ["a", "b"],
    alignEmbeddings: async () => {
      alignEmbeddingsCalls += 1;
      return [PAIR];
    },
    refinementInputs: async () => [],
    alignRefinedEmbeddings: async (_src, _blocks, base, refinement) => {
      alignRefinedCalls.push({ base, refinement });
      return [PAIR];
    },
    ...overrides,
  };
  const deps: AlignSentencesDeps = {
    native,
    embedTexts: async (_choice, texts) => {
      embedCalls.push(texts);
      return texts.map((_, index) => [index === 0 ? 1 : 0, index === 0 ? 0 : 1]);
    },
    isE5: () => false,
  };
  return {
    deps,
    embedCalls,
    alignEmbeddingsCalls: () => alignEmbeddingsCalls,
    alignRefinedCalls,
  };
}

test("alignSentences: remote 1:1 fast path embeds once and skips refinement", async () => {
  const fixture = makeRemoteFixture({ refinementInputs: async () => [] });
  const pairs = await alignSentences(
    CHOICE,
    "a",
    ["b"],
    new AbortController().signal,
    fixture.deps,
  );
  expect(pairs).toEqual([PAIR]);
  expect(fixture.embedCalls).toEqual([["a", "b"]]);
  expect(fixture.alignEmbeddingsCalls()).toBe(1);
  expect(fixture.alignRefinedCalls).toEqual([]);
});

test("alignSentences: remote gap path fetches a second batch and calls alignRefinedEmbeddings", async () => {
  const fixture = makeRemoteFixture({ refinementInputs: async () => ["a b"] });
  const pairs = await alignSentences(
    CHOICE,
    "a",
    ["b"],
    new AbortController().signal,
    fixture.deps,
  );
  expect(pairs).toEqual([PAIR]);
  expect(fixture.embedCalls).toEqual([["a", "b"], ["a b"]]);
  expect(fixture.alignEmbeddingsCalls()).toBe(0);
  expect(fixture.alignRefinedCalls).toEqual([
    {
      base: [
        [1, 0],
        [0, 1],
      ],
      refinement: [[1, 0]],
    },
  ]);
});

test("alignSentences: aborts between Phase 1 and Phase 2 without a second embed request", async () => {
  const controller = new AbortController();
  const fixture = makeRemoteFixture({
    refinementInputs: async () => {
      controller.abort();
      return ["a b"];
    },
  });
  const pairs = await alignSentences(CHOICE, "a", ["b"], controller.signal, fixture.deps);
  expect(pairs).toEqual([]);
  expect(fixture.embedCalls).toEqual([["a", "b"]]);
  expect(fixture.alignRefinedCalls).toEqual([]);
});

test("alignSentences: legacy mock without refinement methods falls back to alignEmbeddings", async () => {
  const fixture = makeRemoteFixture({
    refinementInputs: undefined,
    alignRefinedEmbeddings: undefined,
  });
  const pairs = await alignSentences(
    CHOICE,
    "a",
    ["b"],
    new AbortController().signal,
    fixture.deps,
  );
  expect(pairs).toEqual([PAIR]);
  expect(fixture.embedCalls).toEqual([["a", "b"]]);
  expect(fixture.alignEmbeddingsCalls()).toBe(1);
});

test("alignSentences: offline E5 forwards abort to cancelSemantic and removes the listener", async () => {
  const controller = new AbortController();
  let cancelCalls = 0;
  let resolveAlign!: (pairs: SentenceAlignmentPair[] | null) => void;
  const pending = new Promise<SentenceAlignmentPair[] | null>((resolve) => {
    resolveAlign = resolve;
  });
  const baseNative: AlignSentencesNative = {
    alignSemantic: () => pending,
    cancelSemantic: () => {
      cancelCalls += 1;
    },
    embeddingInputs: () => [],
    alignEmbeddings: async () => [],
  };
  const deps: AlignSentencesDeps = {
    native: baseNative,
    embedTexts: async () => [],
    isE5: () => false,
  };

  const promise = alignSentences(null, "a", ["b"], controller.signal, deps);
  controller.abort();
  expect(cancelCalls).toBe(1);
  resolveAlign([PAIR]);
  expect(await promise).toEqual([PAIR]);

  // Verify the listener was removed after completion.
  const settledController = new AbortController();
  let settledCancels = 0;
  const settledDeps: AlignSentencesDeps = {
    ...deps,
    native: {
      ...baseNative,
      alignSemantic: async () => [PAIR],
      cancelSemantic: () => {
        settledCancels += 1;
      },
    },
  };
  await alignSentences(null, "a", ["b"], settledController.signal, settledDeps);
  settledController.abort();
  expect(settledCancels).toBe(0);
});
