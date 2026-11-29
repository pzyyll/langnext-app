import { expect, test } from "nsh/test";
import type { StructuredOutputRequest } from "../../modules/ai/contracts/json-schema";
import type { BufferedTextGenerationRequest } from "../../modules/ai/contracts/protocol";
import type { AiClientCallOptions, AiClientInput } from "../../modules/ai/runtime/client";
import { createTextHostModels } from "./host-models";

const TEST_SCHEMA: StructuredOutputRequest = {
  name: "dictionary_entry",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["found", "term"],
    properties: {
      found: { type: "boolean" },
      term: { type: "string" },
    },
  },
};

test("host models: buffered schema forwarding", async () => {
  const received: Array<{
    connection: AiClientInput;
    request: BufferedTextGenerationRequest;
    options?: AiClientCallOptions;
  }> = [];

  const hostModels = createTextHostModels({
    generateText: async (connection, request, options) => {
      received.push({ connection, request, options });
      return '{"found":true,"term":"ephemeral"}';
    },
  });

  const controller = new AbortController();
  const result = await hostModels.generateText(
    {
      providerTypeId: "openai",
      protocolId: "openai-responses",
      baseUrl: "https://api.example.com/v1",
      credential: "sk-test",
    },
    {
      modelId: "gpt-4.1-mini",
      system: "System prompt",
      user: "User prompt",
      disableReasoning: true,
      structuredOutput: TEST_SCHEMA,
    },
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
    structuredOutput: TEST_SCHEMA,
  });
  expect(received[0]!.options).toEqual({
    signal: controller.signal,
    timeoutMs: 4321,
  });
});
