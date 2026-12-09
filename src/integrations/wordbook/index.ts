import type { IntegrationRegistry } from "../../framework/integrations";
import { ankiDestination } from "./channels/anki";

/** Every destination this build ships for the wordbook capability. */
export const wordbookChannelDefinitions = [ankiDestination];

/** Registers the wordbook destinations; removing one removes it from every surface. */
export function registerWordbookIntegrations(registry: IntegrationRegistry): void {
  for (const definition of wordbookChannelDefinitions) registry.registerCapability(definition);
}
