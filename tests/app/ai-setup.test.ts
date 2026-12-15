import { expect, test } from "nsh/test";
import { registerAiIntegrations } from "../../src/integrations/ai";
import { detectChannelDefinitions } from "../../src/integrations/detect";
import { ocrChannelDefinitions } from "../../src/integrations/ocr";
import {
  createIntegrationRegistry,
  getIntegrationRegistry,
  setIntegrationRegistry,
} from "../../src/framework/integrations";
import { initializeIntegrations } from "../../src/app/integrations-setup";
import { discoverOpenAIModels } from "../../src/modules/ai/discovery/openai";
import { aiRegistry } from "../../src/modules/ai/runtime/registry";
import { providerSettingsRegistry } from "../../src/modules/ai/ui/registry";
import { initializeAiModules } from "../../src/app/ai-setup";

test("ai setup: initializing twice keeps one ordered built-in set", () => {
  initializeAiModules();
  initializeAiModules();

  expect(aiRegistry.listProviders().map((provider) => provider.id)).toEqual([
    "openai",
    "gemini",
    "anthropic",
    "deepseek",
    "opencode-go",
    "custom",
  ]);
  expect(
    providerSettingsRegistry.list().map((presentation) => presentation.providerTypeId),
  ).toEqual(["openai", "gemini", "anthropic", "deepseek", "opencode-go", "custom"]);
  expect(aiRegistry.getProvider("deepseek").discovery).toEqual({
    kind: "remote",
    discover: discoverOpenAIModels,
  });
  expect(aiRegistry.getProvider("gemini").labelKey).toBe("models.preset.gemini");
});

test("ai setup: registers built-in providers and presentations in a fresh registry", () => {
  const fresh = createIntegrationRegistry();

  registerAiIntegrations(fresh);

  expect(fresh.list("provider").map((provider) => provider.id)).toEqual([
    "openai",
    "gemini",
    "anthropic",
    "deepseek",
    "opencode-go",
    "custom",
  ]);
  expect(
    fresh.list("provider-presentation").map((presentation) => presentation.providerTypeId),
  ).toEqual(["openai", "gemini", "anthropic", "deepseek", "opencode-go", "custom"]);
  expect(fresh.diagnostics()).toEqual([]);
});
function expectStartupRejectsDuplicate(definition: unknown) {
  const duplicate = createIntegrationRegistry();
  duplicate.registerCapability(definition as never);
  const previous = getIntegrationRegistry();
  setIntegrationRegistry(duplicate);
  try {
    expect(() => initializeIntegrations()).toThrow("already registered");
  } finally {
    setIntegrationRegistry(previous);
  }
}

test("pre-acceptance: startup rejects a duplicate OCR channel", () => {
  expectStartupRejectsDuplicate(ocrChannelDefinitions[0]);
});

test("pre-acceptance: startup rejects a duplicate detection channel", () => {
  expectStartupRejectsDuplicate(detectChannelDefinitions[0]);
});
