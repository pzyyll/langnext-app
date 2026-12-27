import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../src/app/ai-setup";
import { embeddingChoices, embedTexts, isE5 } from "../../../src/features/models/embeddings";
import { loadModelsState } from "../../../src/features/models/store";
import { makeChannel, makeModel, makeSeedStorage } from "./__tests__/fixtures";

initializeAiModules();

test("embedding choices: only enabled compatible routes can receive texts", async () => {
  const channels = [
    makeChannel({ baseUrl: null }),
    makeChannel({
      id: "local",
      hasCredential: false,
      presetId: "custom",
      baseUrl: "http://localhost:1234/v1/",
    }),
    makeChannel({ id: "query", baseUrl: "https://example.org/?key=secret" }),
    makeChannel({ id: "userinfo", baseUrl: "https://secret@example.org" }),
    makeChannel({ id: "unconfirmed", baseUrl: "http://example.org" }),
    makeChannel({ id: "disabled", enabled: false }),
    makeChannel({ id: "incompatible", presetId: "custom", defaultApi: "anthropic-messages" }),
  ];
  const models = [
    ...channels.map(({ id }) =>
      makeModel({
        id,
        displayNameOverride: "Friendly",
        providerId: id,
        modelKey: id === "local" ? "intfloat/multilingual-e5-base" : "text-embedding-3-small",
        modelType: "embedding",
        enabled: true,
      }),
    ),
    makeModel({
      id: "local-stale-override",
      displayNameOverride: "Inferred",
      providerId: "local",
      modelKey: "mxbai-embed-large:latest",
      apiOverride: "anthropic-messages",
      enabled: true,
    }),
  ];
  const storage = makeSeedStorage({ channels, models });
  for (const [key, value] of Object.entries(storage)) await Storage.setItem(key, value);
  await loadModelsState();
  const choices = embeddingChoices();
  expect(choices.map((c) => c.id).sort()).toEqual(["ch-openai", "local", "local-stale-override"]);
  expect(choices.every((c) => c.endpoint.endsWith("/v1/embeddings"))).toBe(true);
  const local = choices.find((choice) => choice.id === "local")!;
  expect(local.name).toBe("Friendly (intfloat/multilingual-e5-base)");
  expect(isE5(local)).toBe(true);
  expect(isE5(choices.find((item) => item.id === "ch-openai")!)).toBe(false);
  const controller = new AbortController();
  controller.abort();
  await expect(embedTexts(local, ["private"], controller.signal)).rejects.toMatchObject({
    kind: "cancelled",
  });
  await expect(
    embedTexts(
      { ...choices[0]!, endpoint: "https://example.org/embeddings" },
      ["private"],
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ kind: "invalid_request" });
});
