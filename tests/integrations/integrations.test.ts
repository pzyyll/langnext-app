import { expect, test } from "nsh/test";
import { initializeIntegrations } from "../../src/app/integrations-setup";
import {
  createIntegrationRegistry,
  getIntegrationRegistry,
  IntegrationError,
  type CapabilityChannelDefinition,
} from "../../src/framework/integrations";
import { detectChannelDefinitions } from "../../src/integrations/detect";
import { dictionaryChannelDefinitions } from "../../src/integrations/dictionary";
import { ocrChannelDefinitions } from "../../src/integrations/ocr";
import { ttsChannelDefinitions } from "../../src/integrations/tts";
import {
  registerWordbookIntegrations,
  wordbookChannelDefinitions,
} from "../../src/integrations/wordbook";

type ErasedChannel = CapabilityChannelDefinition<unknown, unknown, unknown>;

function builtInChannels(): ErasedChannel[] {
  return [
    ...(ttsChannelDefinitions as unknown as ErasedChannel[]),
    ...(ocrChannelDefinitions as unknown as ErasedChannel[]),
    ...(detectChannelDefinitions as unknown as ErasedChannel[]),
    ...(dictionaryChannelDefinitions as unknown as ErasedChannel[]),
    ...(wordbookChannelDefinitions as unknown as ErasedChannel[]),
  ];
}

test("integrations: every built-in channel's default config parses", () => {
  for (const definition of builtInChannels()) {
    expect(definition.config.parse(definition.config.defaults())).not.toBeNull();
  }
});

test("integrations: every built-in channel id is unique within its capability", () => {
  const seen = new Set<string>();
  for (const definition of builtInChannels()) {
    const key = `${definition.capability}:${definition.id}`;
    expect(seen.has(key)).toBe(false);
    seen.add(key);
  }
});

test("wordbook: the production registry resolves the Anki destination", () => {
  initializeIntegrations();
  const definition = getIntegrationRegistry().findCapability("wordbook", "anki");
  expect(definition).not.toBeNull();
  expect(definition).toMatchObject({ id: "anki", capability: "wordbook" });
});

test("document translation: production resolves DeepL and a fresh registry does not", () => {
  const fresh = createIntegrationRegistry();
  expect(fresh.findCapability("document-translation", "deepl")).toBeNull();
  expect(fresh.diagnostics()).toEqual([]);
  initializeIntegrations();
  expect(getIntegrationRegistry().findCapability("document-translation", "deepl")).toMatchObject({
    id: "deepl",
    capability: "document-translation",
  });
  expect(getIntegrationRegistry().diagnostics()).toEqual([]);
});

test("wordbook: a registry without the registration resolves no destination", () => {
  const registry = createIntegrationRegistry();
  expect(registry.findCapability("wordbook", "anki")).toBeNull();
  registerWordbookIntegrations(registry);
  expect(registry.findCapability("wordbook", "anki")?.id).toBe("anki");
});

test("wordbook: registering the same destination twice fails", () => {
  const registry = createIntegrationRegistry();
  registerWordbookIntegrations(registry);
  const anki = registry.findCapability("wordbook", "anki")!;
  let caught: unknown = null;
  try {
    registry.registerCapability(anki);
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof IntegrationError).toBe(true);
  expect(caught).toMatchObject({ name: "IntegrationError", axis: "capability", id: "anki" });
});
