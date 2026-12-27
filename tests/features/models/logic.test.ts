import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../src/app/ai-setup";
import { createChannelDraft } from "../../../src/features/models/channel-draft";
import { inspectBaseUrl } from "../../../src/features/models/connection";
import {
  formatModelApiTypeDisplay,
  formatTokenCount,
  resolveEffectiveApi,
  resolveEffectiveCapabilities,
  resolveEffectiveDisplayName,
} from "../../../src/features/models/model-helpers";
import type { Api } from "@earendil-works/pi-ai";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";

initializeAiModules();

function makeModel(overrides: Partial<ProviderModel> = {}): ProviderModel {
  return {
    id: "m1",
    providerId: "p1",
    modelKey: "gpt-4o",
    origin: "remote",
    syncStatus: "active",
    enabled: false,
    displayName: null,
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: true, pdf: false, video: false },
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
    contextLimit: null,
    maxTokens: null,
    lastSeenAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("inspectBaseUrl allows empty, https, and loopback http without warning", () => {
  expect(inspectBaseUrl("   ")).toEqual({
    ok: true,
    normalizedBaseUrl: null,
    isInsecureHttp: false,
    error: null,
  });

  expect(inspectBaseUrl("https://api.example.com/v1///")).toEqual({
    ok: true,
    normalizedBaseUrl: "https://api.example.com/v1",
    isInsecureHttp: false,
    error: null,
  });

  for (const loopback of [
    "http://localhost:11434/v1",
    "http://127.0.0.1:8080",
    "http://[::1]:8000",
  ]) {
    expect(inspectBaseUrl(loopback)).toMatchObject({
      ok: true,
      isInsecureHttp: false,
      error: null,
    });
  }
});

test("inspectBaseUrl flags non-loopback http and rejects invalid URLs", () => {
  expect(inspectBaseUrl("http://192.168.1.25:8080/v1")).toEqual({
    ok: true,
    normalizedBaseUrl: "http://192.168.1.25:8080/v1",
    isInsecureHttp: true,
    error: null,
  });

  expect(inspectBaseUrl("http://127.example.com/v1").isInsecureHttp).toBe(true);
  expect(inspectBaseUrl("ftp://example.com").ok).toBe(false);
  expect(inspectBaseUrl("not-a-url").ok).toBe(false);
});

test("model helpers resolve names, capabilities, and token counts", () => {
  expect(resolveEffectiveDisplayName(makeModel())).toBe("gpt-4o");
  expect(resolveEffectiveDisplayName(makeModel({ displayName: "GPT-4o" }))).toBe("GPT-4o");
  expect(
    resolveEffectiveDisplayName(
      makeModel({ displayName: "GPT-4o", displayNameOverride: "My GPT" }),
    ),
  ).toBe("My GPT");

  expect(
    resolveEffectiveCapabilities(
      makeModel({ capabilities: { text: true, image: false, pdf: true, video: false } }),
    ),
  ).toEqual({ text: true, image: false, pdf: true, video: false });

  expect(formatTokenCount(null)).toBeNull();
  expect(formatTokenCount(128_000)).toBe("128K");
  expect(formatTokenCount(2_000_000)).toBe("2M");
  expect(formatTokenCount(8_192)).toBe("8192");
});

test("provider channels: inherited API follows the channel default", () => {
  const inherited = makeModel({
    origin: "remote",
    apiOverride: null,
  });

  expect(formatModelApiTypeDisplay(inherited, "openai-responses")).toBe(
    "Default (OpenAI Responses)",
  );
  expect(resolveEffectiveApi(inherited, "openai-responses")).toBe("openai-responses");
  expect(resolveEffectiveApi(inherited, "openai-completions")).toBe("openai-completions");
});

test("provider channels: explicit override takes precedence over channel default", () => {
  const overridden = makeModel({
    origin: "remote",
    apiOverride: "openai-completions",
  });

  expect(resolveEffectiveApi(overridden, "openai-responses")).toBe("openai-completions");
  expect(resolveEffectiveApi(overridden, "anthropic-messages")).toBe("openai-completions");
  expect(formatModelApiTypeDisplay(overridden, "openai-responses")).toBe("OpenAI Chat Completions");
});

test("provider channels: clearing override restores dynamic channel default inheritance", () => {
  const overridden = makeModel({
    origin: "remote",
    apiOverride: "openai-completions",
  });
  const cleared: ProviderModel = {
    ...overridden,
    apiOverride: null,
  };

  expect(resolveEffectiveApi(cleared, "openai-responses")).toBe("openai-responses");
  expect(formatModelApiTypeDisplay(cleared, "openai-responses")).toBe("Default (OpenAI Responses)");

  expect(resolveEffectiveApi(cleared, "openai-completions")).toBe("openai-completions");
  expect(formatModelApiTypeDisplay(cleared, "openai-completions")).toBe(
    "Default (OpenAI Chat Completions)",
  );
});

test("provider channels: unsupported apiOverride is not silently rewritten to Chat", () => {
  const unsupportedApi = "example:unsupported" as Api;
  const unsupported = makeModel({
    origin: "remote",
    apiOverride: unsupportedApi,
  });

  expect(resolveEffectiveApi(unsupported, "openai-completions")).toBe(unsupportedApi);
  expect(resolveEffectiveApi(unsupported, "openai-responses")).toBe(unsupportedApi);
  expect(formatModelApiTypeDisplay(unsupported, "openai-completions")).toBe(unsupportedApi);
});

test("provider channels: embedding models use the OpenAI Embeddings interface without a chat API override", () => {
  expect(
    formatModelApiTypeDisplay(
      makeModel({ modelKey: "mxbai-embed-large:latest" }),
      "openai-completions",
    ),
  ).toBe("OpenAI Embeddings");
  expect(
    formatModelApiTypeDisplay(
      makeModel({ modelKey: "text-embedding-3-small", apiOverride: "anthropic-messages" }),
      "openai-responses",
    ),
  ).toBe("OpenAI Embeddings");

  const draft = createChannelDraft("openai");
  const explicit = draft.addManualModel({
    modelKey: "text-embedding-3-small",
    modelType: "embedding",
    displayNameOverride: null,
    apiOverride: "openai-responses",
    enabled: true,
  });
  expect(explicit.apiOverride).toBeNull();

  const inferred = draft.addManualModel({
    modelKey: "bge-m3",
    displayNameOverride: null,
    apiOverride: "openai-completions",
    enabled: true,
  });
  expect(inferred.apiOverride).toBeNull();

  const updated = draft.updateModel({
    id: explicit.id,
    modelType: "embedding",
    displayNameOverride: "Embedding",
    apiOverride: "openai-responses",
    capabilities: explicit.capabilities,
    contextLimit: null,
    maxTokens: null,
  });
  expect(updated.apiOverride).toBeNull();
});

test("provider channels: draft catalog merge deduplicates by model ID and preserves edits", () => {
  const draft = createChannelDraft("deepseek");
  const baseCapabilities = { text: true, image: false, pdf: false, video: false };
  const baseThinking = { reasoning: false, thinkingLevels: [], thinkingLevelMap: null };

  draft.addManualModel({
    modelKey: "manual-local",
    displayNameOverride: "Local",
    apiOverride: null,
    enabled: true,
  });

  draft.applyDiscoveredModels([
    {
      modelKey: "deepseek-chat",
      displayName: "DeepSeek Chat",
      capabilities: baseCapabilities,
      ...baseThinking,
      contextLimit: 64_000,
      maxTokens: 4096,
    },
    {
      modelKey: "legacy-ds",
      displayName: "Legacy DS",
      capabilities: baseCapabilities,
      ...baseThinking,
      contextLimit: null,
      maxTokens: null,
    },
  ]);

  const chatModel = draft.models().find((m) => m.modelKey === "deepseek-chat")!;
  draft.setModelEnabled(chatModel.id, true);
  draft.updateModel({
    id: chatModel.id,
    displayNameOverride: "Custom DS",
    apiOverride: "anthropic-messages",
    capabilities: { ...baseCapabilities, pdf: true },
    contextLimit: 128_000,
    maxTokens: 8192,
  });

  expect(() =>
    draft.addManualModel({
      modelKey: "deepseek-chat",
      displayNameOverride: null,
      apiOverride: "openai-responses",
      enabled: false,
    }),
  ).toThrow();

  const resyncSummary = draft.applyDiscoveredModels([
    {
      modelKey: "deepseek-chat",
      displayName: "DeepSeek V4",
      capabilities: baseCapabilities,
      ...baseThinking,
      contextLimit: 64_000,
      maxTokens: 4096,
    },
    {
      modelKey: "deepseek-reasoner",
      displayName: "DeepSeek R1",
      capabilities: baseCapabilities,
      ...baseThinking,
      contextLimit: null,
      maxTokens: null,
    },
  ]);

  expect(resyncSummary).toEqual({
    discoveredCount: 2,
    addedCount: 1,
    updatedCount: 1,
    missingCount: 1,
  });
  expect(draft.models().filter((m) => m.modelKey === "deepseek-chat")).toHaveLength(1);

  const keptChat = draft.models().find((m) => m.modelKey === "deepseek-chat")!;
  expect(keptChat.id).toBe(chatModel.id);
  expect(keptChat.enabled).toBe(true);
  expect(keptChat.displayNameOverride).toBe("Custom DS");
  expect(keptChat.apiOverride).toBe("anthropic-messages");
  expect(Object.prototype.hasOwnProperty.call(keptChat, "sourceAdapterId")).toBe(false);
  expect(keptChat.contextLimit).toBe(128_000);
  expect(draft.models().find((m) => m.modelKey === "deepseek-reasoner")?.apiOverride).toBeNull();
  expect(draft.models().find((m) => m.modelKey === "legacy-ds")?.syncStatus).toBe("missing");
  expect(draft.models().find((m) => m.modelKey === "manual-local")?.syncStatus).toBe("active");
});

test("provider channels: a manual model inherits catalog facts", () => {
  const draft = createChannelDraft("anthropic");
  const created = draft.addManualModel({
    modelKey: "claude-sonnet-4-5",
    displayNameOverride: null,
    apiOverride: null,
    enabled: true,
    facts: {
      capabilities: { text: true, image: true, pdf: true, video: false },
      contextLimit: 200_000,
      maxTokens: 64_000,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  });

  expect(created.origin).toBe("manual");
  expect(created.capabilities).toEqual({ text: true, image: true, pdf: true, video: false });
  expect(created.contextLimit).toBe(200_000);
  expect(created.maxTokens).toBe(64_000);
  expect(created.thinkingLevelsCustomized).toBe(false);

  const bare = draft.addManualModel({
    modelKey: "local-model",
    displayNameOverride: null,
    apiOverride: null,
    enabled: true,
  });
  expect(bare.capabilities).toEqual({ text: true, image: false, pdf: false, video: false });
  expect(bare.contextLimit).toBeNull();
  expect(bare.maxTokens).toBeNull();
});
test("provider channels: an empty remote list marks remote models missing and keeps manual overrides", () => {
  const draft = createChannelDraft("deepseek");
  draft.applyDiscoveredModels([
    {
      modelKey: "deepseek-flash",
      displayName: "Remote DS",
      capabilities: { text: true, image: false, pdf: false, video: false },
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      contextLimit: null,
      maxTokens: null,
    },
  ]);
  const remote = draft.models().find((model) => model.modelKey === "deepseek-flash")!;
  draft.setModelEnabled(remote.id, true);
  const manual = draft.addManualModel({
    modelKey: "manual-local",
    displayNameOverride: "Local",
    apiOverride: "openai-responses",
    enabled: true,
  });
  draft.updateModel({
    id: remote.id,
    displayNameOverride: "User DS",
    apiOverride: "openai-completions",
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 222_000,
    maxTokens: 12_000,
  });

  draft.applyDiscoveredModels([]);

  const keptRemote = draft.models().find((model) => model.id === remote.id)!;
  const keptManual = draft.models().find((model) => model.id === manual.id)!;
  expect(keptRemote.syncStatus).toBe("missing");
  expect(keptRemote.displayNameOverride).toBe("User DS");
  expect(keptRemote.apiOverride).toBe("openai-completions");
  expect(keptRemote.capabilities).toEqual({
    text: true,
    image: false,
    pdf: false,
    video: false,
  });
  expect(keptRemote.contextLimit).toBe(222_000);
  expect(keptRemote.maxTokens).toBe(12_000);
  expect(keptManual.syncStatus).toBe("active");
  expect(keptManual.apiOverride).toBe("openai-responses");
});
test("provider channels: resync keeps saved capabilities and limits when remote changes", () => {
  const draft = createChannelDraft("deepseek");
  const thinking = { reasoning: false, thinkingLevels: [], thinkingLevelMap: null };
  draft.applyDiscoveredModels([
    {
      modelKey: "stable-model",
      displayName: "Stable",
      capabilities: { text: true, image: false, pdf: false, video: false },
      ...thinking,
      contextLimit: 64_000,
      maxTokens: 512,
    },
  ]);
  const model = draft.models()[0]!;
  draft.updateModel({
    id: model.id,
    displayNameOverride: "Saved",
    apiOverride: null,
    capabilities: { text: true, image: true, pdf: true, video: false },
    contextLimit: 64_000,
    maxTokens: 512,
  });
  draft.applyDiscoveredModels([
    {
      modelKey: "stable-model",
      displayName: "Changed remotely",
      capabilities: { text: true, image: false, pdf: false, video: false },
      ...thinking,
      contextLimit: 999_000,
      maxTokens: 9_999,
    },
  ]);
  const kept = draft.models()[0]!;
  expect(kept.id).toBe(model.id);
  expect(kept.displayName).toBe("Changed remotely");
  expect(kept.displayNameOverride).toBe("Saved");
  expect(kept.capabilities).toEqual({ text: true, image: true, pdf: true, video: false });
  expect(kept.contextLimit).toBe(64_000);
  expect(kept.maxTokens).toBe(512);
});

test("provider channels: manual model with the same ID survives rediscovery without duplication", () => {
  const draft = createChannelDraft("deepseek");
  const manual = draft.addManualModel({
    modelKey: "same-model",
    displayNameOverride: "Manual",
    apiOverride: "openai-completions",
    enabled: true,
  });
  draft.updateModel({
    id: manual.id,
    displayNameOverride: "Manual",
    apiOverride: "openai-completions",
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 10_000,
    maxTokens: 512,
  });
  draft.applyDiscoveredModels([
    {
      modelKey: "same-model",
      displayName: "Remote",
      capabilities: { text: true, image: false, pdf: false, video: false },
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      contextLimit: 20_000,
      maxTokens: 2_000,
    },
  ]);
  expect(draft.models().filter((model) => model.modelKey === "same-model")).toHaveLength(1);
  const kept = draft.models()[0]!;
  expect(kept.id).toBe(manual.id);
  expect(kept.origin).toBe("manual");
  expect(kept.capabilities.image).toBe(true);
  expect(kept.contextLimit).toBe(10_000);
  expect(kept.maxTokens).toBe(512);
});
