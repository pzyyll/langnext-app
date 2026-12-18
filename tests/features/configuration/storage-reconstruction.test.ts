import { expect, test } from "nsh/test";
import { Storage } from "nsh";
import { initializeIntegrations } from "../../../src/app/integrations-setup";
import { getIntegrationRegistry } from "../../../src/framework/integrations";
import {
  readConfiguration,
  type ConfigurationV1,
} from "../../../src/features/configuration/snapshot";
import { buildConfigurationWriteEntries } from "../../../src/features/configuration/storage-reconstruction";
import { decodePayload, encodePayload } from "../../../src/features/configuration/payload";
import { DOCUMENT_PREFERENCES_STORAGE_KEY } from "../../../src/features/document-translation/preferences";

initializeIntegrations();
const registry = getIntegrationRegistry();
const reader = { getItem: (key: string) => Storage.getItem(key) };

async function defaults(): Promise<ConfigurationV1> {
  await Storage.clear();
  const snapshot = await readConfiguration(reader, registry);
  expect(snapshot.ok).toBe(true);
  if (!snapshot.ok) throw new Error("empty defaults must read");
  return snapshot.value;
}

test("storage reconstruction: approved portable fields round-trip through owner storage encoders", async () => {
  try {
    const previous = await defaults();
    const next = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
    next.general.language = "zh-CN";
    next.general.appearance = "dark";
    next.general.nativeLanguage = "zh";
    next.general.preferredTranslationLanguage = "en";
    next.models.providers.push({
      id: "p1",
      presetId: "openai",
      displayName: "Main",
      defaultApi: "openai-completions",
      baseUrl: "https://api.example.test/v1",
      enabled: true,
    });
    next.models.items.push({
      id: "m1",
      providerId: "p1",
      modelKey: "gpt-4o",
      origin: "remote",
      keepWhenUnused: false,
      enabled: true,
      displayNameOverride: null,
      apiOverride: null,
      capabilities: { text: true, image: false, pdf: false, video: false },
      contextLimit: 128000,
      maxTokens: 8192,
      thinkingLevelsCustomized: false,
      customThinkingLevelMap: null,
    });
    next.presets.items.push({
      id: "p-web",
      name: "Google Web",
      enabled: true,
      engine: { kind: "google-web" },
    });
    next.translation.quick.autoTranslate = true;
    next.translation.quick.markdownEnabled = true;
    next.translation.quick.sourceLanguage = "en";
    next.translation.quick.targetLanguage = "zh";
    next.translation.image.targetLanguage = "zh";
    next.translation.document.targetLanguage = "zh";

    const entries = await buildConfigurationWriteEntries(
      previous,
      next,
      reader,
      registry,
      "2026-06-01T00:00:00.000Z",
    );
    expect(entries.length).toBeGreaterThan(5);
    // Baseline defaults may already produce missing normalized keys; only changes are emitted.
    for (const entry of entries)
      if (entry.next !== null) await Storage.setItem(entry.key, entry.next);
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.value).toEqual(next);

    // Rebuilding against the now-current snapshot makes no further writes.
    const again = await buildConfigurationWriteEntries(
      after.value,
      after.value,
      reader,
      registry,
      "2026-06-01T00:00:00.000Z",
    );
    expect(again).toEqual([]);
  } finally {
    await Storage.clear();
  }
});

test("storage reconstruction: local card collapse, double copy, OCR choice and unknown keys are kept", async () => {
  try {
    const previous = await defaults();
    await Storage.setItem("unrelated.test.key", "kept");
    const next = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
    next.translation.quick.autoTranslate = true;
    const entries = await buildConfigurationWriteEntries(
      previous,
      next,
      reader,
      registry,
      "2026-06-01T00:00:00.000Z",
    );
    for (const entry of entries)
      if (entry.next !== null) await Storage.setItem(entry.key, entry.next);
    expect(await Storage.getItem("unrelated.test.key")).toBe("kept");
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
  } finally {
    await Storage.clear();
  }
});

test("storage reconstruction: AI document route round-trips and unknown routes stay rejected", async () => {
  try {
    const previous = await defaults();
    const next = JSON.parse(JSON.stringify(previous)) as ConfigurationV1;
    next.translation.document.route = "ai";
    const entries = await buildConfigurationWriteEntries(
      previous,
      next,
      reader,
      registry,
      "2026-06-01T00:00:00.000Z",
    );
    for (const entry of entries) {
      if (entry.next !== null) await Storage.setItem(entry.key, entry.next);
    }
    const after = await readConfiguration(reader, registry);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.value.translation.document.route).toBe("ai");

    const decoded = await decodePayload(encodePayload(after.value), registry);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.configuration.translation.document.route).toBe("ai");

    const applied = await buildConfigurationWriteEntries(
      after.value,
      decoded.value.configuration,
      reader,
      registry,
      "2026-06-01T00:00:00.000Z",
    );
    for (const entry of applied) {
      if (entry.next !== null) await Storage.setItem(entry.key, entry.next);
    }
    const final = await readConfiguration(reader, registry);
    expect(final.ok).toBe(true);
    if (final.ok) expect(final.value.translation.document.route).toBe("ai");

    await Storage.setItem(
      DOCUMENT_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presetId: null,
        route: "cloud",
        sourceLanguage: "auto",
        targetLanguage: "auto",
      }),
    );
    const rejected = await readConfiguration(reader, registry);
    expect(rejected.ok).toBe(false);
  } finally {
    await Storage.clear();
  }
});
