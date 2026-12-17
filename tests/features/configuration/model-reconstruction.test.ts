import { expect, test } from "nsh/test";
import type { ProviderChannel } from "../../../src/modules/ai/contracts/channel";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";
import type { ConfigurationV1 } from "../../../src/features/configuration/snapshot";
import { reconstructModelRecords } from "../../../src/features/configuration/model-reconstruction";

function configuration(): ConfigurationV1 {
  return {
    version: 1,
    general: {
      language: "system",
      appearance: "system",
      nativeLanguage: null,
      preferredTranslationLanguage: null,
    },
    models: { providers: [], items: [] },
    presets: { items: [] },
    channels: { detect: [], ocr: [], tts: [], dictionary: [] },
    translation: {
      quick: {
        sourceLanguage: null,
        targetLanguage: null,
        autoTranslate: false,
        markdownEnabled: false,
        cards: [],
      },
      image: { sourceLanguage: "auto", targetLanguage: "auto", presetId: null },
      document: { sourceLanguage: "auto", targetLanguage: "auto", presetId: null, route: null },
    },
  };
}

function portableModel(id = "m-main", overrides: Record<string, unknown> = {}) {
  return {
    id,
    providerId: "p1",
    modelKey: "gpt-4o",
    origin: "remote" as const,
    keepWhenUnused: false,
    enabled: true,
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 32000,
    maxTokens: 4096,
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
    ...overrides,
  };
}

function localProvider(overrides: Record<string, unknown> = {}): ProviderChannel {
  return {
    id: "p1",
    presetId: "openai",
    displayName: "Main",
    defaultApi: "openai-completions",
    baseUrl: "https://api.example.test/v1",
    hasCredential: true,
    enabled: true,
    sortOrder: 9,
    revision: 7,
    insecureHttpConfirmedAt: "2025-01-01T00:00:00.000Z",
    modelsLastSyncedAt: "2025-01-02T00:00:00.000Z",
    modelsLastSyncError: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-02T00:00:00.000Z",
    ...overrides,
  };
}

function localModel(overrides: Record<string, unknown> = {}): ProviderModel {
  return {
    id: "m-main",
    providerId: "p1",
    modelKey: "gpt-4o",
    origin: "remote",
    syncStatus: "missing",
    enabled: true,
    keepWhenUnused: false,
    displayName: "Friendly local name",
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 32000,
    maxTokens: 4096,
    reasoning: true,
    thinkingLevels: ["low", "high"],
    thinkingLevelMap: { low: "low", high: "high" },
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
    lastSeenAt: "2025-03-01T00:00:00.000Z",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-02T00:00:00.000Z",
    ...overrides,
  };
}

function previousWithMain(): ConfigurationV1 {
  const previous = configuration();
  previous.models.providers.push({
    id: "p1",
    presetId: "openai",
    displayName: "Main",
    defaultApi: "openai-completions",
    baseUrl: "https://api.example.test/v1",
    enabled: true,
  });
  previous.models.items.push(portableModel());
  return previous;
}

test("model reconstruction: keeps local metadata only for an unchanged destination and model key", () => {
  const previous = previousWithMain();
  const next = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
  next.models.items[0]!.contextLimit = 99999;
  next.models.items[0]!.capabilities.video = true;
  const rebuilt = reconstructModelRecords(
    previous,
    next,
    { providers: [localProvider()], models: [localModel()] },
    "2026-06-01T00:00:00.000Z",
  );
  expect(rebuilt.providers[0]!.sortOrder).toBe(0);
  expect(rebuilt.providers[0]!.revision).toBe(7);
  expect(rebuilt.providers[0]!.hasCredential).toBe(true);
  expect(rebuilt.providers[0]!.insecureHttpConfirmedAt).toBe("2025-01-01T00:00:00.000Z");
  expect(rebuilt.providers[0]!.modelsLastSyncedAt).toBe("2025-01-02T00:00:00.000Z");
  expect(rebuilt.providers[0]!.createdAt).toBe("2024-01-01T00:00:00.000Z");
  expect(rebuilt.providers[0]!.updatedAt).toBe("2026-06-01T00:00:00.000Z");
  expect(rebuilt.models[0]!.displayName).toBe("Friendly local name");
  expect(rebuilt.models[0]!.reasoning).toBe(true);
  expect(rebuilt.models[0]!.thinkingLevels).toEqual(["low", "high"]);
  expect(rebuilt.models[0]!.lastSeenAt).toBe("2025-03-01T00:00:00.000Z");
  expect(rebuilt.models[0]!.syncStatus).toBe("missing");
  expect(rebuilt.models[0]!.contextLimit).toBe(99999);
  expect(rebuilt.models[0]!.capabilities.video).toBe(true);
});

test("model reconstruction: changed endpoint or effective routing resets trust and discovery facts", () => {
  const previous = previousWithMain();
  const changedUrl = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
  changedUrl.models.providers[0]!.baseUrl = "https://api.example.test/v2";
  const rebuilt = reconstructModelRecords(
    previous,
    changedUrl,
    { providers: [localProvider()], models: [localModel()] },
    "2026-06-01T00:00:00.000Z",
  );
  expect(rebuilt.providers[0]!.hasCredential).toBe(false);
  expect(rebuilt.providers[0]!.insecureHttpConfirmedAt).toBeNull();
  expect(rebuilt.providers[0]!.modelsLastSyncedAt).toBeNull();
  expect(rebuilt.models[0]!.displayName).toBeNull();
  expect(rebuilt.models[0]!.reasoning).toBe(false);
  expect(rebuilt.models[0]!.thinkingLevels).toEqual([]);
  expect(rebuilt.models[0]!.lastSeenAt).toBeNull();
  expect(rebuilt.models[0]!.syncStatus).toBe("active");

  const changedRouting = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
  changedRouting.models.items[0]!.apiOverride = "openai-responses";
  expect(
    reconstructModelRecords(
      previous,
      changedRouting,
      { providers: [localProvider()], models: [localModel()] },
      "2026-06-01T00:00:00.000Z",
    ).providers[0]!.hasCredential,
  ).toBe(false);
});

test("model reconstruction: new definitions are active without a date and unused inventory survives only when eligible", () => {
  const previous = previousWithMain();
  const next = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
  next.models.items[0]!.keepWhenUnused = false;
  next.models.items.push(portableModel("m-new", { modelKey: "new-model", contextLimit: 128000 }));
  const unused = localModel({
    id: "m-unused",
    modelKey: "unused-model",
    enabled: false,
    displayName: "Unused but compatible",
  });
  const rebuilt = reconstructModelRecords(
    previous,
    next,
    {
      providers: [localProvider()],
      models: [
        localModel(),
        unused,
        localModel({ id: "m-collide", modelKey: "gpt-4o", enabled: false }),
        localModel({ id: "m-manual", modelKey: "manual", origin: "manual", enabled: false }),
        localModel({ id: "m-kept", modelKey: "kept", keepWhenUnused: true, enabled: false }),
        localModel({ id: "m-enabled", modelKey: "enabled", enabled: true }),
      ],
    },
    "2026-06-01T00:00:00.000Z",
  );
  const ids = rebuilt.models.map((item) => item.id);
  expect(ids).toContain("m-unused");
  expect(ids).not.toContain("m-collide");
  expect(ids).not.toContain("m-manual");
  expect(ids).not.toContain("m-kept");
  expect(ids).not.toContain("m-enabled");
  const fresh = rebuilt.models.find((item) => item.id === "m-new")!;
  expect(fresh.syncStatus).toBe("active");
  expect(fresh.lastSeenAt).toBeNull();
  expect(fresh.reasoning).toBe(false);
  expect(fresh.thinkingLevels).toEqual([]);
  expect(fresh.contextLimit).toBe(128000);
  expect(fresh.createdAt).toBe("2026-06-01T00:00:00.000Z");
  expect(fresh.updatedAt).toBe("2026-06-01T00:00:00.000Z");
  expect(rebuilt.models.find((item) => item.id === "m-unused")!.displayName).toBe(
    "Unused but compatible",
  );
  // Provider order drives model order; IDs break ties for the same provider.
  const p1Order = rebuilt.models.map((item) => item.id);
  expect(p1Order).toEqual([...p1Order].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
});
