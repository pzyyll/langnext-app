import { expect, test } from "nsh/test";
import { readPresetConfiguration } from "../../../src/features/presets/persistence";
import { PRESETS_STORAGE_KEY } from "../../../src/features/presets/store";
import { parseStrictAiModelChain } from "../../../src/framework/integrations/model-chain";

function readerOf(initial: Record<string, string>) {
  const reads: string[] = [];
  let fail = false;
  return {
    reads,
    failReads: () => {
      fail = true;
    },
    reader: {
      getItem: async (key: string) => {
        reads.push(key);
        if (fail) throw new Error("read failed");
        return initial[key] ?? null;
      },
    },
  };
}

function stored(items: unknown[], version: unknown = 1): Record<string, string> {
  return { [PRESETS_STORAGE_KEY]: JSON.stringify({ version, items }) };
}

function template(id = "tpl-1") {
  return {
    id,
    name: `Template ${id}`,
    systemTemplate: "Translate accurately.",
    userTemplate: "Translate {{text}}",
  };
}

function aiPreset(overrides: Record<string, unknown> = {}) {
  return {
    id: "preset-ai",
    name: "AI Preset",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    engine: {
      kind: "ai",
      modelIds: ["m-1"],
      templates: [template()],
      defaultTemplateId: "tpl-1",
    },
    ...overrides,
  };
}

test("preset configuration: reads a DeepL preset by reference without looking up its secret", async () => {
  const { reader, reads } = readerOf(
    stored([
      {
        id: "preset-deepl",
        name: "DeepL",
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        engine: {
          kind: "deepl",
          credentialRef: "ref-absent",
          documentTranslationEnabled: true,
        },
      },
      {
        id: "preset-gc",
        name: "Google Cloud",
        enabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        engine: { kind: "google-cloud", credentialRef: "ref-gc" },
      },
      {
        id: "preset-web",
        name: "Google Web",
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        engine: { kind: "google-web" },
      },
    ]),
  );

  const result = await readPresetConfiguration(reader);

  expect(result).toEqual({
    ok: true,
    value: {
      items: [
        { id: "preset-deepl", name: "DeepL", enabled: true, engine: { kind: "deepl" } },
        { id: "preset-gc", name: "Google Cloud", enabled: false, engine: { kind: "google-cloud" } },
        { id: "preset-web", name: "Google Web", enabled: true, engine: { kind: "google-web" } },
      ],
    },
  });
  expect(reads).toEqual([PRESETS_STORAGE_KEY]);
  expect(JSON.stringify(result)).not.toContain("credentialRef");
  expect(JSON.stringify(result)).not.toContain("documentTranslationEnabled");
});

test("preset configuration: preserves order, templates and sorted sparse thinking choices", async () => {
  const engine = aiPreset().engine as Record<string, unknown>;
  const preset = aiPreset({
    engine: {
      ...engine,
      modelIds: ["m-z", "m-a"],
      thinkingLevelsByModelId: { "m-z": "high", "m-a": "low" },
      templates: [template("tpl-b"), template("tpl-a")],
      defaultTemplateId: "tpl-b",
    },
  });
  const deeplx = {
    id: "preset-deeplx",
    name: "DeepLX",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    engine: {
      kind: "deeplx",
      endpointUrl: "https://deeplx.example.test/mount/translate/",
      credentialRef: "token-ref",
    },
  };
  const { reader } = readerOf(stored([preset, deeplx]));

  const result = await readPresetConfiguration(reader);

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.items.map((item) => item.id)).toEqual(["preset-ai", "preset-deeplx"]);
  const ai = result.value.items[0]!.engine;
  expect(ai.kind).toBe("ai");
  if (ai.kind !== "ai") return;
  expect(ai.modelIds).toEqual(["m-z", "m-a"]);
  expect(JSON.stringify(ai.thinkingLevelsByModelId)).toBe('{"m-a":"low","m-z":"high"}');
  expect(ai.templates.map((entry) => entry.id)).toEqual(["tpl-b", "tpl-a"]);
  expect(ai.defaultTemplateId).toBe("tpl-b");
  expect(result.value.items[1]!.engine).toEqual({
    kind: "deeplx",
    endpointUrl: "https://deeplx.example.test/mount/translate",
  });
  expect(JSON.stringify(result)).not.toContain("token-ref");
});

test("preset configuration: omits an empty thinking map and keeps prompt text exact", async () => {
  const engine = aiPreset().engine as Record<string, unknown>;
  const prompt = "  Keep {{text}} exactly\n";
  const preset = aiPreset({
    name: "  Spaced name  ",
    engine: {
      ...engine,
      thinkingLevelsByModelId: {},
      templates: [{ ...template(), systemTemplate: prompt, userTemplate: prompt }],
    },
  });
  const { reader } = readerOf(stored([preset]));
  const result = await readPresetConfiguration(reader);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(JSON.stringify(result.value)).not.toContain("thinkingLevelsByModelId");
  expect(result.value.items[0]!.name).toBe("  Spaced name  ");
  const ai = result.value.items[0]!.engine;
  expect(ai.kind).toBe("ai");
  if (ai.kind !== "ai") return;
  expect(ai.templates[0]!.systemTemplate).toBe(prompt);
  expect(ai.templates[0]!.userTemplate).toBe(prompt);
});

test("preset configuration: rejects orphan thinking keys, duplicate ids and invalid engines", async () => {
  const read = (items: unknown[]) => readPresetConfiguration(readerOf(stored(items)).reader);
  const baseEngine = aiPreset().engine as Record<string, unknown>;
  const malformed = { ok: false, issue: { section: "presets", code: "malformed" } };

  expect(
    await read([
      aiPreset({
        engine: { ...baseEngine, thinkingLevelsByModelId: { "m-ghost": "high" } },
      }),
    ]),
  ).toEqual(malformed);
  expect(await read([aiPreset({ engine: { ...baseEngine, modelIds: ["m-1", "m-1"] } })])).toEqual(
    malformed,
  );
  expect(
    await read([
      aiPreset({ engine: { ...baseEngine, thinkingLevelsByModelId: { "m-1": "turbo" } } }),
    ]),
  ).toEqual(malformed);
  expect(await read([aiPreset({ engine: { ...baseEngine, modelIds: [] } })])).toEqual(malformed);
  expect(
    await read([aiPreset({ engine: { ...baseEngine, templates: [template(), template()] } })]),
  ).toEqual(malformed);
  expect(
    await read([aiPreset({ engine: { ...baseEngine, defaultTemplateId: "tpl-missing" } })]),
  ).toEqual(malformed);
  expect(await read([aiPreset(), aiPreset()])).toEqual(malformed);
  expect(await read([aiPreset({ name: " " })])).toEqual(malformed);
  expect(
    await read([
      aiPreset(),
      {
        id: "x",
        name: "x",
        enabled: true,
        createdAt: "x",
        updatedAt: "x",
        engine: { kind: "future" },
      },
    ]),
  ).toEqual({
    ok: false,
    issue: { section: "presets", code: "unsupported_kind" },
  });
});

test("preset configuration: versioned envelope, malformed raw and thrown read failures", async () => {
  const empty = await readPresetConfiguration(readerOf({}).reader);
  expect(empty).toEqual({ ok: true, value: { items: [] } });

  const malformed = { ok: false, issue: { section: "presets", code: "malformed" } };
  for (const raw of [
    "not json",
    JSON.stringify({ version: 1 }),
    JSON.stringify({ version: "1", items: [] }),
    JSON.stringify({ version: 1, items: {} }),
  ]) {
    expect(await readPresetConfiguration(readerOf({ [PRESETS_STORAGE_KEY]: raw }).reader)).toEqual(
      malformed,
    );
  }
  expect(await readPresetConfiguration(readerOf(stored([], 2)).reader)).toEqual({
    ok: false,
    issue: { section: "presets", code: "unsupported_version" },
  });

  const { reader, failReads } = readerOf(stored([aiPreset()]));
  failReads();
  expect(await readPresetConfiguration(reader)).toEqual({
    ok: false,
    issue: { section: "presets", code: "read_failed" },
  });
});

test("preset configuration: preset and channel chain choices for one model stay independent", async () => {
  const preset = aiPreset({
    engine: {
      ...(aiPreset().engine as Record<string, unknown>),
      thinkingLevelsByModelId: { "m-1": "high" },
    },
  });
  const read = await readPresetConfiguration(readerOf(stored([preset])).reader);
  expect(read.ok).toBe(true);
  if (!read.ok) return;
  const presetEngine = read.value.items[0]!.engine;
  expect(presetEngine.kind).toBe("ai");
  if (presetEngine.kind !== "ai") return;

  const channel = parseStrictAiModelChain({
    modelIds: ["m-1"],
    thinkingLevelsByModelId: { "m-1": "low" },
  });
  expect(channel.ok).toBe(true);
  if (!channel.ok) return;
  expect(presetEngine.thinkingLevelsByModelId).toEqual({ "m-1": "high" });
  expect(channel.value.thinkingLevelsByModelId).toEqual({ "m-1": "low" });

  expect(parseStrictAiModelChain({ modelIds: ["m-1"], thinkingLevelsByModelId: {} })).toEqual({
    ok: true,
    value: { modelIds: ["m-1"] },
  });
  expect(
    parseStrictAiModelChain({ modelIds: ["m-1"], thinkingLevelsByModelId: { "m-2": "low" } }),
  ).toEqual({
    ok: false,
    code: "malformed",
  });
  expect(parseStrictAiModelChain({ modelIds: ["m-1", "m-1"] })).toEqual({
    ok: false,
    code: "malformed",
  });
});
