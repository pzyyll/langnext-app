import { getIntegrationRegistry, type Diagnostic } from "../framework/integrations";
import type { IntegrationRegistry } from "../framework/integrations";
import { registerAiIntegrations } from "../integrations/ai";
import { registerDetectIntegrations } from "../integrations/detect";
import { registerDocumentTranslationIntegrations } from "../integrations/document-translation";
import { registerDictionaryIntegrations } from "../integrations/dictionary";
import { registerOcrIntegrations } from "../integrations/ocr";
import { ttsChannelDefinitions } from "../integrations/tts";
import { registerWordbookIntegrations } from "../integrations/wordbook";
import { createLogger } from "../services/log";

const log = createLogger("app/integrations");

const initialized = new WeakSet<object>();

function diagnosticSummary(diagnostics: readonly Diagnostic[]): string {
  return diagnostics.map((entry) => entry.message).join(" ");
}

/** Every integration except the wordbook destinations; a build without them starts here. */
export function registerCoreIntegrations(registry: IntegrationRegistry): void {
  registerAiIntegrations(registry);
  registerOcrIntegrations(registry);
  registerDetectIntegrations(registry);
  registerDictionaryIntegrations(registry);
  registerDocumentTranslationIntegrations(registry);
  for (const definition of ttsChannelDefinitions) {
    registry.registerCapability(definition);
  }
}

/** Every integration this build ships. */
export function registerBuiltinIntegrations(registry: IntegrationRegistry): void {
  registerCoreIntegrations(registry);
  registerWordbookIntegrations(registry);
}

/**
 * Populates the production registry once per registry instance with the
 * registrations the entry supplies. Startup errors throw, so `App.tsx` shows
 * them instead of running with a broken assembly.
 */
export function initializeIntegrations(
  register: (registry: IntegrationRegistry) => void = registerBuiltinIntegrations,
): void {
  const registry = getIntegrationRegistry();
  if (initialized.has(registry)) return;
  register(registry);
  const diagnostics = registry.diagnostics();
  if (diagnostics.length > 0) {
    log.error("Integration registry is inconsistent", diagnostics);
    throw new Error(diagnosticSummary(diagnostics));
  }
  initialized.add(registry);
}
