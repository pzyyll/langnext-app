import { expect, test } from "nsh/test";
import type { TextGenerationRequest } from "../../modules/ai/contracts/protocol";
import type { AiClientCallOptions, AiClientInput } from "../../modules/ai/runtime/client";
import { createTextHostModels } from "./host-models";

test("host models: forwards only supported text parameters", async () => {
  const received: Array<{
    connection: AiClientInput;
    request: TextGenerationRequest;
    options?: AiClientCallOptions;
  }> = [];

  const hostModels = createTextHostModels({
    generateText: async (connection, request, options) => {
      received.push({ connection, request, options });
      return '{"found":true,"term":"ephemeral"}';
    },
  });

  const controller = new AbortController();
  const request = {
    modelId: "gpt-4.1-mini",
    system: "System prompt",
    user: "User prompt",
    disableReasoning: true,
    structuredOutput: { name: "legacy", schema: { type: "object" } },
  };
  const result = await hostModels.generateText(
    {
      providerTypeId: "openai",
      protocolId: "openai-responses",
      baseUrl: "https://api.example.com/v1",
      credential: "sk-test",
    },
    request,
    { signal: controller.signal, timeoutMs: 4321 },
  );

  expect(result).toBe('{"found":true,"term":"ephemeral"}');
  expect(received).toHaveLength(1);
  expect(received[0]!.connection).toEqual({
    providerTypeId: "openai",
    protocolId: "openai-responses",
    baseUrl: "https://api.example.com/v1",
    credential: "sk-test",
  });
  expect(received[0]!.request).toEqual({
    modelId: "gpt-4.1-mini",
    system: "System prompt",
    user: "User prompt",
    disableReasoning: true,
  });
  expect(received[0]!.options).toEqual({
    signal: controller.signal,
    timeoutMs: 4321,
  });
});

test("host models: resolves and forwards channel maxTokens and request maxOutputTokens", async () => {
  const received: TextGenerationRequest[] = [];
  const hostModels = createTextHostModels({
    resolveSavedModelRequest: async (modelId) => ({
      ok: true,
      modelId,
      modelKey: "deepseek-flash",
      maxTokens: 393_216,
      connection: {
        providerTypeId: "deepseek",
        protocolId: "anthropic",
        baseUrl: "https://api.deepseek.com/anthropic",
        credential: "sk-ds",
      },
    }),
    generateText: async (_connection, request) => {
      received.push(request);
      return "ok";
    },
  });

  const route = await hostModels.resolveSaved("m-ds", "text");
  expect(route).toEqual({
    ok: true,
    modelId: "m-ds",
    modelKey: "deepseek-flash",
    maxTokens: 393_216,
    connection: {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      credential: "sk-ds",
    },
  });

  await hostModels.generateText(
    {
      providerTypeId: "deepseek",
      protocolId: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      credential: "sk-ds",
    },
    {
      modelId: "deepseek-flash",
      system: "Sys",
      user: "User",
      maxOutputTokens: 393_216,
    },
  );

  expect(received).toHaveLength(1);
  expect(received[0]!.maxOutputTokens).toBe(393_216);
});
