import type {
  CapabilityChannelDefinition,
  IntegrationRegistry,
} from "../../framework/integrations";
import { aiDictionaryChannel } from "./channels/ai";
import { localDictionaryChannel } from "./channels/local";
import type { DictionaryLookupInput, DictionaryLookupResult } from "./types";

export {
  buildDictionaryPrompt,
  buildNativeDictionaryPrompt,
  DictionaryChannelError,
  dictionaryFailureKey,
  isDictionaryChannelFailure,
  parseDictionaryResponse,
  parseDictionaryResponseDetailed,
  parseNativeDictionaryResponse,
  parseNativeDictionaryResponseDetailed,
  type DictionaryChannelFailure,
  type DictionaryChannelOutcome,
  type DictionaryEntry,
  type DictionaryForm,
  type DictionaryFullEntryReference,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
  type DictionaryParseFailureReason,
  type DictionaryParseOutcome,
  type DictionaryPhonetic,
  type DictionarySense,
} from "./types";
export { aiDictionaryChannel, type AiDictionaryConfig } from "./channels/ai";
export {
  createLocalDictionaryChannel,
  localDictionaryChannel,
  type LocalDictionaryConfig,
} from "./channels/local";

/** A dictionary channel after erasing its config type for the shared registry. */
export type DictionaryChannelDefinition = CapabilityChannelDefinition<
  unknown,
  DictionaryLookupInput,
  DictionaryLookupResult
>;

export const dictionaryChannelDefinitions = [
  aiDictionaryChannel,
  localDictionaryChannel,
] as unknown as readonly DictionaryChannelDefinition[];

export function registerDictionaryIntegrations(registry: IntegrationRegistry): void {
  for (const definition of dictionaryChannelDefinitions) {
    registry.registerCapability(definition);
  }
}
