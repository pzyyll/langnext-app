import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { initializeAiModules } from "../../../src/app/ai-setup";
import type { TextGenerationRequest } from "../../../src/modules/ai/contracts/generation";
import type { AiClientCallOptions, AiClientInput } from "../../../src/modules/ai/runtime/client";
import { makeChannel, makeModel, makeSeedStorage } from "./__tests__/fixtures";
import { createTextHostModels } from "../../../src/features/models/host-models";
import {
  loadModelsState,
  resolveSavedModelApi,
  updateChannel,
  updateModelConfig,
} from "../../../src/features/models/store";

initializeAiModules();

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
    structuredOutput: { name: "legacy", schema: { type: "object" } },
  };
  const result = await hostModels.generateText(
    {
      providerTypeId: "openai",
      api: "openai-responses",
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
    api: "openai-responses",
    baseUrl: "https://api.example.com/v1",
    credential: "sk-test",
  });
  expect(received[0]!.request).toEqual({
    modelId: "gpt-4.1-mini",
    system: "System prompt",
    user: "User prompt",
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
        api: "anthropic-messages",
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
      api: "anthropic-messages",
      baseUrl: "https://api.deepseek.com/anthropic",
      credential: "sk-ds",
    },
  });

  await hostModels.generateText(
    {
      providerTypeId: "deepseek",
      api: "anthropic-messages",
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

test("host models: forwards thinkingLevel only when provided", async () => {
  const received: TextGenerationRequest[] = [];
  const hostModels = createTextHostModels({
    generateText: async (_connection, request) => {
      received.push(request);
      return "ok";
    },
  });
  const connection = {
    providerTypeId: "openai",
    api: "openai-responses" as const,
    baseUrl: "https://api.example.com/v1",
    credential: "sk-test",
  };

  await hostModels.generateText(connection, {
    modelId: "gpt-4.1",
    system: "Sys",
    user: "User",
  });
  await hostModels.generateText(connection, {
    modelId: "gpt-4.1",
    system: "Sys",
    user: "User",
    thinkingLevel: "high",
  });

  expect(received).toHaveLength(2);
  expect("thinkingLevel" in received[0]!).toBe(false);
  expect(received[1]!.thinkingLevel).toBe("high");
});

test("host models: resolveSavedModelApi and resolveSaved track inheritance, explicit override immunity, and credential rotation", async () => {
  const channel = makeChannel({
    id: "ch-host-inherit",
    presetId: "openai",
    defaultApi: "openai-completions",
    baseUrl: "https://host-models.example.test/v1",
  });
  const inheritedModel = makeModel({
    id: "m-host-inherited",
    providerId: channel.id,
    modelKey: "gpt-4.1-mini",
    apiOverride: null,
    enabled: true,
  });
  const overrideModel = makeModel({
    id: "m-host-override",
    providerId: channel.id,
    modelKey: "gpt-4.1",
    apiOverride: "openai-completions",
    enabled: true,
  });
  const seed = makeSeedStorage({
    channels: [channel],
    models: [inheritedModel, overrideModel],
    credentials: { [channel.id]: "sk-initial" },
  });
  for (const [key, value] of Object.entries(seed)) {
    await Storage.setItem(key, value);
  }
  await loadModelsState();

  expect(resolveSavedModelApi("missing-id")).toBeNull();
  expect(resolveSavedModelApi(inheritedModel.id)).toBe("openai-completions");
  expect(resolveSavedModelApi(overrideModel.id)).toBe("openai-completions");

  // Updating channel defaultApi updates inherited models without affecting explicit overrides.
  const updatedChannel = await updateChannel({
    id: channel.id,
    expectedRevision: channel.revision,
    displayName: channel.displayName,
    defaultApi: "openai-responses",
    baseUrl: channel.baseUrl,
    credentialUpdate: { mode: "keep" },
    enabled: true,
    allowInsecureHttp: false,
  });
  expect(resolveSavedModelApi(inheritedModel.id)).toBe("openai-responses");
  expect(resolveSavedModelApi(overrideModel.id)).toBe("openai-completions");

  // Changing inherit -> explicit override matching the active API keeps the same effective API, and key rotation preserves it.
  await updateModelConfig({
    id: inheritedModel.id,
    displayNameOverride: null,
    apiOverride: "openai-responses",
    capabilities: inheritedModel.capabilities,
    contextLimit: inheritedModel.contextLimit,
    maxTokens: inheritedModel.maxTokens,
  });
  expect(resolveSavedModelApi(inheritedModel.id)).toBe("openai-responses");
  await updateChannel({
    id: channel.id,
    expectedRevision: updatedChannel.revision,
    displayName: updatedChannel.displayName,
    defaultApi: updatedChannel.defaultApi,
    baseUrl: updatedChannel.baseUrl,
    credentialUpdate: { mode: "replace", value: "sk-rotated" },
    enabled: true,
    allowInsecureHttp: false,
  });
  expect(resolveSavedModelApi(inheritedModel.id)).toBe("openai-responses");

  const resolvedInherited = await createTextHostModels().resolveSaved(inheritedModel.id, "text");
  const resolvedOverride = await createTextHostModels().resolveSaved(overrideModel.id, "text");
  expect(resolvedInherited.ok && resolvedInherited.connection.api).toBe("openai-responses");
  expect(resolvedInherited.ok && resolvedInherited.connection.credential).toBe("sk-rotated");
  expect(resolvedOverride.ok && resolvedOverride.connection.api).toBe("openai-completions");
});
