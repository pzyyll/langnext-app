import {
  isEmbeddingModel,
  isEffectiveApiSupported,
} from "../../../src/features/models/model-helpers";
import type { Api } from "@earendil-works/pi-ai";
import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../src/app/ai-setup";
import { createChannelDraft } from "../../../src/features/models/channel-draft";
import {
  applyModelConfigUpdate,
  createManualProviderModel,
  mergeDiscoveredCatalog,
} from "../../../src/features/models/model-collection";
import {
  encodeStoredModels,
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
  readModelConfiguration,
} from "../../../src/features/models/persistence";
import type { ProviderChannel } from "../../../src/modules/ai/contracts/channel";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";

initializeAiModules();

const CHANNEL: ProviderChannel = {
  id: "ch-openai",
  presetId: "openai",
  displayName: "OpenAI Main",
  defaultApi: "openai-completions",
  baseUrl: null,
  hasCredential: true,
  enabled: true,
  sortOrder: 0,
  revision: 1,
  insecureHttpConfirmedAt: null,
  modelsLastSyncedAt: null,
  modelsLastSyncError: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function model(overrides: Partial<ProviderModel> = {}): ProviderModel {
  return {
    id: "m-1",
    providerId: "ch-openai",
    modelKey: "gpt-4o",
    origin: "remote",
    syncStatus: "active",
    enabled: false,
    displayName: "GPT-4o",
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: null,
    maxTokens: null,
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
    lastSeenAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storageOf(channels: unknown, models: unknown): Record<string, string> {
  return {
    [PROVIDERS_STORAGE_KEY]: JSON.stringify(channels),
    [MODELS_STORAGE_KEY]: JSON.stringify(models),
  };
}

function readerOf(storage: Record<string, string>) {
  const reads: string[] = [];
  let failKey: string | null = null;
  return {
    reads,
    failReadOf: (key: string) => {
      failKey = key;
    },
    reader: {
      getItem: async (key: string) => {
        reads.push(key);
        if (key === failKey) throw new Error("read failed");
        return storage[key] ?? null;
      },
    },
  };
}

function removedChannel(overrides: Partial<ProviderChannel> = {}): ProviderChannel {
  return {
    ...CHANNEL,
    id: "ch-custom",
    presetId: "custom",
    displayName: "Custom Gateway",
    defaultApi: "anthropic-messages",
    baseUrl: "https://gateway.example.test/v1",
    ...overrides,
  };
}

test("model configuration: projects only portable fields and sorts providers and models", async () => {
  const channels = [
    {
      ...CHANNEL,
      id: "ch-beta",
      sortOrder: 1,
      displayName: "Beta",
      baseUrl: "https://beta.example.test/v1",
      defaultApi: "openai-responses" as Api,
    },
    {
      ...CHANNEL,
      id: "ch-alpha",
      sortOrder: 0,
      displayName: "Alpha",
      baseUrl: "https://alpha.example.test/v1",
      hasCredential: false,
      enabled: false,
    },
    { ...CHANNEL, id: "ch-alpha-zero", sortOrder: 0, displayName: "Alpha Zero" },
  ];
  const models = [
    model({ id: "m-b", providerId: "ch-beta", modelKey: "gpt-b", enabled: true }),
    model({ id: "m-a2", providerId: "ch-alpha", modelKey: "gpt-a2", enabled: true }),
    model({ id: "m-a1", providerId: "ch-alpha", modelKey: "gpt-a1", enabled: true }),
    model({ id: "m-z", providerId: "ch-alpha-zero", modelKey: "gpt-z", enabled: true }),
  ];
  const { reader, reads } = readerOf(storageOf(channels, models));

  const result = await readModelConfiguration(reader, new Set());

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.providers.map((provider) => provider.id)).toEqual([
    "ch-alpha",
    "ch-alpha-zero",
    "ch-beta",
  ]);
  expect(result.value.items.map((item) => item.id)).toEqual(["m-a1", "m-a2", "m-z", "m-b"]);
  expect(result.value.providers[0]).toEqual({
    id: "ch-alpha",
    presetId: "openai",
    displayName: "Alpha",
    defaultApi: "openai-completions",
    baseUrl: "https://alpha.example.test/v1",
    enabled: false,
  });
  expect(JSON.stringify(result.value.providers[0])).toBe(
    '{"id":"ch-alpha","presetId":"openai","displayName":"Alpha","defaultApi":"openai-completions","baseUrl":"https://alpha.example.test/v1","enabled":false}',
  );
  expect(result.value.items[0]).toEqual({
    id: "m-a1",
    providerId: "ch-alpha",
    modelKey: "gpt-a1",
    origin: "remote",
    keepWhenUnused: true,
    enabled: true,
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: null,
    maxTokens: null,
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
  });
  expect(JSON.stringify(result.value.items[0])).toBe(
    '{"id":"m-a1","providerId":"ch-alpha","modelKey":"gpt-a1","origin":"remote","keepWhenUnused":true,"enabled":true,"displayNameOverride":null,"apiOverride":null,"capabilities":{"text":true,"image":true,"pdf":false,"video":false},"contextLimit":null,"maxTokens":null,"thinkingLevelsCustomized":false,"customThinkingLevelMap":null}',
  );
  expect(JSON.stringify(result.value)).not.toContain("hasCredential");
  expect(JSON.stringify(result.value)).not.toContain("syncStatus");
  expect(JSON.stringify(result.value)).not.toContain('displayName":"GPT-4o"');
  expect([...reads].sort()).toEqual([MODELS_STORAGE_KEY, PROVIDERS_STORAGE_KEY].sort());
});

test("model configuration: filters untouched remote inventory but keeps flagged, manual, enabled and referenced models", async () => {
  const models = [
    model({ id: "m-untouched", modelKey: "k1", keepWhenUnused: false, enabled: false }),
    model({
      id: "m-manual",
      modelKey: "k2",
      origin: "manual",
      keepWhenUnused: false,
      enabled: false,
    }),
    model({ id: "m-flagged", modelKey: "k3", keepWhenUnused: true, enabled: false }),
    model({ id: "m-enabled", modelKey: "k4", keepWhenUnused: false, enabled: true }),
    model({ id: "m-referenced", modelKey: "k5", keepWhenUnused: false, enabled: false }),
  ];
  const storage = storageOf([CHANNEL], models);
  // A legacy record has no keepWhenUnused flag and must count as kept.
  const legacy = model({ id: "m-legacy", modelKey: "k6", enabled: false });
  delete legacy.keepWhenUnused;
  const legacyModels = [...models, legacy];
  storage[MODELS_STORAGE_KEY] = JSON.stringify(legacyModels);
  const { reader } = readerOf(storage);

  const result = await readModelConfiguration(reader, new Set(["m-referenced"]));

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.items.map((item) => item.id)).toEqual([
    "m-enabled",
    "m-flagged",
    "m-legacy",
    "m-manual",
    "m-referenced",
  ]);
  expect(result.value.items.find((item) => item.id === "m-legacy")!.keepWhenUnused).toBe(true);
  expect(result.value.items.find((item) => item.id === "m-untouched")).toBeUndefined();
});

test("model configuration: discovery refresh changes local metadata but not the portable item", async () => {
  const channel = removedChannel();
  const original = model({
    id: "m-edit",
    providerId: channel.id,
    modelKey: "gateway-model",
    keepWhenUnused: false,
    enabled: false,
  });
  const facts = {
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 128000,
    maxTokens: 8000,
    reasoning: true,
    thinkingLevels: ["high"] as const,
    thinkingLevelMap: { high: "8192" },
  };
  const edited = applyModelConfigUpdate(
    [original],
    {
      id: original.id,
      presetId: channel.presetId,
      displayNameOverride: "My Gateway Model",
      apiOverride: null,
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 64000,
      maxTokens: facts.maxTokens,
      thinkingLevelsCustomized: true,
      customThinkingLevelMap: { high: "8192", low: null },
    },
    "2026-02-01T00:00:00.000Z",
  ).updated;
  expect(edited.keepWhenUnused).toBe(true);

  const before = await readModelConfiguration(
    readerOf(storageOf([channel], [edited])).reader,
    new Set(),
  );
  expect(before.ok).toBe(true);
  if (!before.ok) return;
  expect(before.value.items[0]!.contextLimit).toBe(64000);
  expect(before.value.items[0]!.thinkingLevelsCustomized).toBe(true);
  expect(before.value.items[0]!.customThinkingLevelMap).toEqual({ high: "8192", low: null });

  const merged = mergeDiscoveredCatalog({
    existingChannelModels: [edited],
    providerId: channel.id,
    discovered: [
      {
        modelKey: "gateway-model",
        displayName: "Fresh Remote Name",
        capabilities: { text: true, image: true, pdf: true, video: false },
        contextLimit: 999999,
        maxTokens: 123456,
        reasoning: true,
        thinkingLevels: ["high"],
        thinkingLevelMap: { high: "8192" },
      },
      {
        modelKey: "brand-new",
        displayName: "Brand New",
        capabilities: { text: true, image: false, pdf: false, video: false },
        contextLimit: 4096,
        maxTokens: 1024,
        reasoning: false,
        thinkingLevels: [],
        thinkingLevelMap: null,
      },
    ],
    timestamp: "2026-02-02T00:00:00.000Z",
  }).models;
  const refreshed = merged.find((item) => item.id === "m-edit")!;
  expect(refreshed.displayName).toBe("Fresh Remote Name");
  expect(refreshed.lastSeenAt).toBe("2026-02-02T00:00:00.000Z");
  const untouched = merged.find((item) => item.modelKey === "brand-new")!;
  expect(untouched.keepWhenUnused).toBe(false);

  const after = await readModelConfiguration(
    readerOf(storageOf([channel], merged)).reader,
    new Set(),
  );
  expect(after.ok).toBe(true);
  if (!after.ok) return;
  expect(JSON.stringify(after.value)).toBe(JSON.stringify(before.value));
  expect(after.value.items.map((item) => item.id)).toEqual(["m-edit"]);
});

test("model configuration: manual creation and explicit edits set keepWhenUnused while discovery and toggles preserve it", () => {
  const created = createManualProviderModel(
    [],
    {
      providerId: "ch-openai",
      presetId: "openai",
      modelKey: "manual-model",
      displayNameOverride: null,
      apiOverride: null,
      enabled: false,
    },
    "2026-01-01T00:00:00.000Z",
  );
  expect(created.keepWhenUnused).toBe(true);

  const draft = createChannelDraft("openai");
  const discovered = draft.applyDiscoveredModels([
    {
      modelKey: "draft-remote",
      displayName: "Draft Remote",
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: null,
      maxTokens: null,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  ]);
  expect(discovered.addedCount).toBe(1);
  const remote = draft.models()[0]!;
  expect(remote.keepWhenUnused).toBe(false);
  draft.setModelEnabled(remote.id, true);
  expect(draft.models()[0]!.keepWhenUnused).toBe(false);
  expect(draft.models()[0]!.enabled).toBe(true);
  const edited = draft.updateModel({
    id: remote.id,
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: 2048,
    maxTokens: 512,
  });
  expect(edited.keepWhenUnused).toBe(true);
  const manual = draft.addManualModel({
    modelKey: "draft-manual",
    displayNameOverride: null,
    apiOverride: null,
    enabled: false,
  });
  expect(manual.keepWhenUnused).toBe(true);
  draft.dispose();
});

test("model configuration: a saved custom map survives disabled customization and keeps null versus absent entries", async () => {
  const channel = removedChannel();
  const maps: Array<ProviderModel["customThinkingLevelMap"]> = [
    { low: null, high: "8192" },
    {},
    null,
    { low: null },
  ];
  const items = [];
  for (const [index, map] of maps.entries()) {
    const result = await readModelConfiguration(
      readerOf(
        storageOf(
          [channel],
          [
            model({
              id: `m-${index}`,
              providerId: channel.id,
              modelKey: `gateway-${index}`,
              enabled: true,
              thinkingLevelsCustomized: false,
              customThinkingLevelMap: map,
            }),
          ],
        ),
      ).reader,
      new Set(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    items.push(result.value.items[0]!);
    expect(result.value.items[0]!.thinkingLevelsCustomized).toBe(false);
  }
  expect(items[0]!.customThinkingLevelMap).toEqual({ low: null, high: "8192" });
  expect(JSON.stringify(items[0]!.customThinkingLevelMap)).toBe('{"high":"8192","low":null}');
  expect(items[1]!.customThinkingLevelMap).toEqual({});
  expect(items[2]!.customThinkingLevelMap).toBeNull();
  expect(items[3]!.customThinkingLevelMap).toEqual({ low: null });
  expect(JSON.stringify(items[0])).not.toBe(JSON.stringify(items[1]));
  expect(JSON.stringify(items[1])).not.toBe(JSON.stringify(items[2]));
  expect(JSON.stringify(items[3])).not.toBe(JSON.stringify(items[1]));
});

test("model configuration: a model-specific thinking value is validated with Pi rules", async () => {
  const channel = removedChannel();
  const readWithMap = async (customThinkingLevelMap: unknown) => {
    const { reader } = readerOf(
      storageOf(
        [channel],
        [
          model({
            id: "m-1",
            providerId: channel.id,
            modelKey: "gateway-model",
            enabled: true,
            thinkingLevelsCustomized: true,
            customThinkingLevelMap:
              customThinkingLevelMap as ProviderModel["customThinkingLevelMap"],
          }),
        ],
      ),
    );
    return readModelConfiguration(reader, new Set());
  };

  const budget = await readWithMap({ high: "8192" });
  expect(budget.ok).toBe(true);
  if (budget.ok) expect(budget.value.items[0]!.customThinkingLevelMap).toEqual({ high: "8192" });
  const disabledLevel = await readWithMap({ high: null });
  expect(disabledLevel.ok).toBe(true);
  const invalidBudget = await readWithMap({ high: "fast" });
  expect(invalidBudget).toEqual({ ok: false, issue: { section: "models", code: "malformed" } });
  const unknownKey = await readWithMap({ turbo: "x" });
  expect(unknownKey).toEqual({ ok: false, issue: { section: "models", code: "malformed" } });
  const wrongType = await readWithMap({ high: 5 });
  expect(wrongType).toEqual({ ok: false, issue: { section: "models", code: "malformed" } });
  const notAnObject = await readWithMap(["high"]);
  expect(notAnObject).toEqual({ ok: false, issue: { section: "models", code: "malformed" } });
});

test("model configuration: API choices must belong to the registered provider", async () => {
  const read = async (channel: ProviderChannel, item: ProviderModel) =>
    readModelConfiguration(readerOf(storageOf([channel], [item])).reader, new Set());

  expect(await read(CHANNEL, model({ enabled: true, apiOverride: "not-an-api" as Api }))).toEqual({
    ok: false,
    issue: { section: "models", code: "unsupported_kind" },
  });
  expect(
    await read(CHANNEL, model({ enabled: true, apiOverride: "openai-responses" as Api })),
  ).toMatchObject({
    ok: true,
  });
  expect(
    await read({ ...CHANNEL, defaultApi: "not-an-api" as Api }, model({ enabled: true })),
  ).toEqual({
    ok: false,
    issue: { section: "models", code: "unsupported_kind" },
  });
  expect(await read({ ...CHANNEL, presetId: "not-a-provider" }, model({ enabled: true }))).toEqual({
    ok: false,
    issue: { section: "models", code: "unsupported_kind" },
  });
});

test("model configuration: malformed records, duplicate identity and orphan models fail before filtering", async () => {
  const read = (channels: unknown, models: unknown, referenced = new Set<string>()) =>
    readModelConfiguration(readerOf(storageOf(channels, models)).reader, referenced);
  const malformed = { ok: false, issue: { section: "models", code: "malformed" } };
  const broken = { ok: false, issue: { section: "models", code: "broken_reference" } };

  expect(await read([CHANNEL, { ...CHANNEL }], [])).toEqual(malformed);
  expect(
    await read(
      [CHANNEL],
      [
        model({ id: "dup", enabled: false, keepWhenUnused: false }),
        model({ id: "dup", modelKey: "other", enabled: false, keepWhenUnused: false }),
      ],
    ),
  ).toEqual(malformed);
  expect(
    await read(
      [CHANNEL],
      [
        model({ id: "a", modelKey: "same", enabled: false, keepWhenUnused: false }),
        model({ id: "b", modelKey: "same", enabled: false, keepWhenUnused: false }),
      ],
    ),
  ).toEqual(malformed);
  expect(await read([CHANNEL], [model({ enabled: true, providerId: "ch-missing" })])).toEqual(
    broken,
  );
  expect(await read([CHANNEL], [model({ enabled: true })], new Set(["m-absent"]))).toEqual(broken);
  expect(await read([CHANNEL], { items: [] })).toEqual(malformed);
  expect(
    await read(
      [CHANNEL],
      [
        model({
          enabled: true,
          capabilities: {
            text: true,
            image: true,
            pdf: false,
          } as unknown as ProviderModel["capabilities"],
        }),
      ],
    ),
  ).toEqual(malformed);
  expect(await read([CHANNEL], [model({ enabled: true, contextLimit: 0 })])).toEqual(malformed);
  expect(await read([CHANNEL], [model({ enabled: true, maxTokens: 1.5 })])).toEqual(malformed);
  expect(
    await read([CHANNEL], [model({ enabled: true, origin: "unknown" as ProviderModel["origin"] })]),
  ).toEqual(malformed);
  expect(await read([{ ...CHANNEL, displayName: " " }], [])).toEqual(malformed);
});

test("model configuration: portable URLs reject unsafe components and normalize the accepted endpoint", async () => {
  const read = (baseUrl: string) =>
    readModelConfiguration(
      readerOf(storageOf([{ ...CHANNEL, baseUrl }], [model({ enabled: true })])).reader,
      new Set(),
    );

  for (const unsafe of [
    "https://user@example.com/v1",
    "https://user:secret@example.com/v1",
    "https://example.com/v1?key=1",
    "https://example.com/v1#fragment",
  ]) {
    expect(await read(unsafe)).toEqual({
      ok: false,
      issue: { section: "models", code: "unsafe_endpoint" },
    });
  }
  expect(await read("not a url")).toEqual({
    ok: false,
    issue: { section: "models", code: "malformed" },
  });
  const loopback = await read("http://localhost:11434/v1///");
  expect(loopback.ok).toBe(true);
  if (loopback.ok) {
    expect(loopback.value.providers[0]!.baseUrl).toBe("http://localhost:11434/v1");
    expect(JSON.stringify(loopback.value.providers[0])).not.toContain("allowInsecure");
  }
});

test("model configuration: missing storage is an empty configuration and thrown reads are read_failed", async () => {
  const empty = readerOf({});
  expect(await readModelConfiguration(empty.reader, new Set())).toEqual({
    ok: true,
    value: { providers: [], items: [] },
  });

  for (const key of [PROVIDERS_STORAGE_KEY, MODELS_STORAGE_KEY]) {
    const { reader, failReadOf } = readerOf(storageOf([CHANNEL], [model({ enabled: true })]));
    failReadOf(key);
    expect(await readModelConfiguration(reader, new Set())).toEqual({
      ok: false,
      issue: { section: "models", code: "read_failed" },
    });
  }
});

test("model configuration: unclassified nested fields never leak into the value or issue", async () => {
  const marker = "PRIVATE-MARKER-123";
  const channel = { ...CHANNEL, marker } as ProviderChannel & { marker: string };
  const item = model({ enabled: true, displayName: marker }) as ProviderModel & { marker?: string };
  item.marker = marker;
  const { reader } = readerOf(storageOf([channel], [item]));
  const result = await readModelConfiguration(reader, new Set());
  expect(result.ok).toBe(true);
  expect(JSON.stringify(result)).not.toContain(marker);

  const bad = { ...item, contextLimit: 0 };
  const failed = await readModelConfiguration(
    readerOf(storageOf([channel], [bad])).reader,
    new Set(),
  );
  expect(JSON.stringify(failed)).not.toContain(marker);
});

test("embedding models cannot serve generation and explicit types override detection", () => {
  for (const modelKey of [
    "text-embedding-3-small",
    "Qwen/Qwen3-Embedding-8B",
    "BAAI/bge-m3",
    "nomic-embed-text",
  ]) {
    const candidate = model({ modelKey });
    expect(isEmbeddingModel(candidate)).toBe(true);
    expect(isEffectiveApiSupported(CHANNEL, candidate)).toBe(false);
    expect(isEmbeddingModel({ ...candidate, modelType: "generation" })).toBe(false);
  }
  expect(isEmbeddingModel(model({ modelKey: "embedded-chat" }))).toBe(false);
  expect(isEmbeddingModel(model({ modelType: "embedding" }))).toBe(true);
});

test("portable configuration preserves an edited custom model type", async () => {
  const manual = createManualProviderModel(
    [],
    {
      providerId: CHANNEL.id,
      presetId: CHANNEL.presetId,
      modelKey: "custom",
      modelType: "embedding",
      displayNameOverride: null,
      apiOverride: null,
      enabled: true,
    },
    CHANNEL.createdAt,
  );
  expect(isEmbeddingModel(manual)).toBe(true);
  const edited = applyModelConfigUpdate(
    [manual],
    { ...manual, presetId: CHANNEL.presetId, modelType: "generation" },
    CHANNEL.updatedAt,
  ).updated;
  expect(isEmbeddingModel(edited)).toBe(false);
  for (const item of [manual, edited]) {
    const storage = storageOf([CHANNEL], []);
    storage[MODELS_STORAGE_KEY] = encodeStoredModels([item]);
    const result = await readModelConfiguration(readerOf(storage).reader, new Set());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.items[0]!.modelType).toBe(item.modelType);
  }
});
