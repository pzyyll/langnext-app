import type {
  CapabilityChannelDefinition,
  IntegrationRegistry,
} from "../../framework/integrations";
import { getIntegrationRegistry } from "../../framework/integrations";
import { deeplDocumentDefinition } from "./channels/deepl";

type ErasedChannel = CapabilityChannelDefinition<unknown, unknown, unknown>;

/** True when this build registered the DeepL document channel. */
export function documentTranslationAvailable(
  registry: IntegrationRegistry = getIntegrationRegistry(),
): boolean {
  return registry.findCapability("document-translation", "deepl") !== null;
}

/** Registers document translation. A build that omits this call has no document channel. */
export function registerDocumentTranslationIntegrations(registry: IntegrationRegistry): void {
  registry.registerCapability(deeplDocumentDefinition as unknown as ErasedChannel);
}

export { deeplDocumentDefinition } from "./channels/deepl";
export type { DeepLDocumentConfig } from "./channels/deepl";
export type {
  DocumentTranslationCall,
  DocumentTranslationInput,
  DocumentTranslationJob,
  DocumentTranslationPhase,
} from "./types";
