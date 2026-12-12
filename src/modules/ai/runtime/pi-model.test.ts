import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../app/ai-setup";
import { resolvePiModel } from "./pi-model";

initializeAiModules();

test("Pi isolates credentials and roots for two channels with the same manual Chat model", async () => {
  const calls: string[] = [];
  const routes = ["one", "two"].map((id) =>
    resolvePiModel({
      providerTypeId: "openai",
      protocolId: "openai-compatible",
      baseUrl: `https://proxy.test/${id}/v1/`,
      credential: `key-${id}`,
      modelId: "manual",
      fetchImpl: async (url, init) => {
        calls.push(`${url} ${new Headers(init.headers).get("authorization")}`);
        return new Response(
          'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    }),
  );
  const results = await Promise.all(
    routes.reverse().map(({ models, model }) => {
      expect(model.api).toBe("openai-completions");
      expect(JSON.stringify(model).includes("key-")).toBe(false);
      return models
        .streamSimple(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] })
        .result();
    }),
  );
  expect(results.map((message) => message.stopReason)).toEqual(["stop", "stop"]);
  expect(calls.sort()).toEqual([
    "https://proxy.test/one/v1/chat/completions Bearer key-one",
    "https://proxy.test/two/v1/chat/completions Bearer key-two",
  ]);
});

test("Pi requires a configured key even for local Chat gateways", () => {
  expect(() =>
    resolvePiModel({
      providerTypeId: "custom",
      protocolId: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
      credential: "  ",
      modelId: "local",
    }),
  ).toThrow(t("protocol.error.keyRequired"));
});

test("Pi keeps the explicit model limit and official DeepSeek Chat compatibility", () => {
  const { model } = resolvePiModel({
    providerTypeId: "deepseek",
    protocolId: "openai-compatible",
    baseUrl: null,
    credential: "key",
    modelId: "deepseek-flash",
    maxTokens: 4096,
  });
  expect(model.maxTokens).toBe(4096);
  expect((model.compat as { maxTokensField?: string } | undefined)?.maxTokensField).toBe(
    "max_tokens",
  );
  expect(model.provider).toBe("deepseek");
});

test("Pi hides private server diagnostics in successful HTTP streams", async () => {
  const { model, models } = resolvePiModel({
    providerTypeId: "custom",
    protocolId: "openai-compatible",
    baseUrl: "https://proxy.test/v1",
    credential: "key",
    modelId: "manual",
    privatePayloads: true,
    fetchImpl: async () =>
      new Response('data: {"error":{"message":"secret-diagnostic"}}\n\n', {
        headers: { "content-type": "text/event-stream" },
      }),
  });
  const message = await models
    .streamSimple(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] })
    .result();
  expect(message.stopReason).toBe("error");
  expect(message.errorMessage).toBe(t("protocol.error.unexpectedShape"));
});

test("Pi retains the HTTP category without passing remote error text to the caller", async () => {
  const errors: string[] = [];
  const { model, models } = resolvePiModel({
    providerTypeId: "custom",
    protocolId: "openai-compatible",
    baseUrl: "https://proxy.test/v1",
    credential: "key",
    modelId: "manual",
    privatePayloads: true,
    onError: (error) => errors.push(error.kind),
    fetchImpl: async () => new Response("secret-diagnostic", { status: 401 }),
  });
  const message = await models
    .stream(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] })
    .result();
  expect(errors).toEqual(["auth"]);
  expect(message.errorMessage).toBe(t("protocol.error.auth", { status: 401 }));
});
