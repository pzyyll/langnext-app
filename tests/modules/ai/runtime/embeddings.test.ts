import { expect, test } from "nsh/test";
import { requestEmbeddings } from "../../../../src/modules/ai/runtime/embeddings";

const target = {
  endpoint: "https://example.org/v1/embeddings",
  model: "intfloat/multilingual-e5-small",
  credential: "test",
  validate: () => {},
};

test("embeddings: batches unique E5 inputs and restores normalized vectors in input order", async () => {
  const texts = Array.from({ length: 65 }, (_, i) => String(i));
  const batches: string[][] = [];
  const result = await requestEmbeddings(
    target,
    [...texts, "0"],
    new AbortController().signal,
    async (url, init) => {
      expect(url).toBe(target.endpoint);
      expect(init.redirect).toBe("error");
      expect(init.headers.Authorization).toBe("Bearer test");
      const { model, input } = JSON.parse(String(init.body));
      expect(model).toBe(target.model);
      batches.push(input);
      const data = input
        .map((text: string, index: number) => ({
          index,
          embedding: text === "query: 0" ? [3, 4] : [0, 2],
        }))
        .reverse();
      return { ok: true, status: 200, json: async () => ({ data }) };
    },
  );
  expect(batches.length > 1).toBe(true);
  expect(batches.flat()).toEqual(texts.map((text) => `query: ${text}`));
  expect(result).toEqual([[0.6, 0.8], ...texts.slice(1).map(() => [0, 1]), [0.6, 0.8]]);
});

test("embeddings: rejects incomplete, ambiguous or unusable responses", async () => {
  const first = { index: 0, embedding: [1, 2] };
  for (const data of [
    [first],
    [first, first],
    [first, { index: 2, embedding: [2, 1] }],
    [first, { index: 1, embedding: [0, 0] }],
    [first, { index: 1, embedding: [1] }],
    [first, { index: 1, embedding: ["0", 1] }],
    null,
  ]) {
    await expect(
      requestEmbeddings(target, ["a", "b"], new AbortController().signal, async () => ({
        ok: true,
        status: 200,
        json: async () => ({ data }),
      })),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  }
});

test("embeddings: stops before sending more private text when selection changes", async () => {
  let calls = 0;
  const texts = Array.from({ length: 65 }, (_, i) => String(i));
  await expect(
    requestEmbeddings(
      {
        ...target,
        model: "text-embedding-3-small",
        credential: null,
        validate: () => {
          if (calls) throw new Error("revoked");
        },
      },
      texts,
      new AbortController().signal,
      async (_, init) => {
        calls++;
        expect(init.headers.Authorization).toBeUndefined();
        const { input } = JSON.parse(String(init.body));
        const data = input.map((_: string, index: number) => ({ index, embedding: [1] }));
        return { ok: true, status: 200, json: async () => ({ data }) };
      },
    ),
  ).rejects.toMatchObject({ message: "revoked" });
  expect(calls).toBe(1);
});
