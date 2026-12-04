// ABOUTME: Test-only online dictionary channel. It is not a product source.
// ABOUTME: Popup tests register it to observe unavailable, miss, and hit requests.
import cubeMark from "../../../../assets/icons/cube-outline.svg";
import {
  getIntegrationRegistry,
  type CapabilityChannelDefinition,
} from "../../../framework/integrations";
import { createHttpFetch } from "../../../services/http";
import {
  DictionaryChannelError,
  dictionaryFailureKey,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
} from "../../../integrations/dictionary";

const ONLINE_DICTIONARY_URL = "https://online.test/dictionary";

interface OnlineDictionaryConfig {
  ready: boolean;
}

export const onlineDictionaryChannel: CapabilityChannelDefinition<
  OnlineDictionaryConfig,
  DictionaryLookupInput,
  DictionaryLookupResult
> & { dictionaryExecution: "on_demand" } = {
  id: "online",
  capability: "dictionary",
  dictionaryExecution: "on_demand",
  labelKey: "settings.dictionary.online",
  icon: cubeMark,
  configurable: true,
  config: {
    parse: (raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const ready = (raw as { ready?: unknown }).ready;
      if (ready !== undefined && typeof ready !== "boolean") return null;
      return { ready: ready !== false };
    },
    defaults: () => ({ ready: true }),
  },
  credential: null,
  describe: () => "Online",
  readiness: async (binding) =>
    binding.config.ready ? { ready: true } : { ready: false, reason: "unconfigured" },
  execute: async (_binding, input) => {
    const signal = input.signal ?? new AbortController().signal;
    const http = createHttpFetch({ scope: "dictionary/online-test" });
    let response;
    try {
      response = await http(ONLINE_DICTIONARY_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ term: input.term }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw new DictionaryChannelError("cancelled");
      throw error instanceof DictionaryChannelError ? error : new DictionaryChannelError("network");
    }
    if (!response.ok) throw new DictionaryChannelError("network");
    const body = (await response.json()) as { found?: boolean; gloss?: string };
    if (body.found !== true) return { kind: "not_found", term: input.term };
    return {
      kind: "entry",
      entry: {
        found: true,
        term: input.term,
        phonetics: [],
        senses: [{ partOfSpeech: "n.", glosses: [body.gloss ?? ""] }],
      },
    };
  },
  failureKey: (failure) => dictionaryFailureKey(failure as never),
};

/** Registers the test channel once. A second call is ignored. */
export function registerOnlineDictionaryChannel(): void {
  const registry = getIntegrationRegistry();
  if (registry.capabilities("dictionary").some((entry) => entry.id === "online")) return;
  registry.registerCapability(onlineDictionaryChannel);
}
