import { signal } from "nsh";
import { t } from "nsh/i18n";
import {
  getIntegrationRegistry,
  type CapabilityChannelDefinition,
  type ChannelBinding,
  type ChannelStoreError,
  type CredentialInput,
  type CredentialRecord,
  type Result,
} from "../../framework/integrations";
import { createLogger } from "../../services/log";

const log = createLogger("wordbook/destinations");

export type WordbookDestinationDefinition = CapabilityChannelDefinition<unknown, unknown, unknown>;

interface DestinationState {
  binding: ChannelBinding | null;
  error: ChannelStoreError | null;
}

/** One registered destination the user can configure or collect into. */
export interface WordbookDestination {
  id: string;
  definition: WordbookDestinationDefinition;
  binding: ChannelBinding;
}

const stateSignal = signal<Readonly<Record<string, DestinationState>>>({});

function definitions(): WordbookDestinationDefinition[] {
  return getIntegrationRegistry().capabilities("wordbook") as WordbookDestinationDefinition[];
}

function definitionOf(id: string): WordbookDestinationDefinition | null {
  return definitions().find((definition) => definition.id === id) ?? null;
}

function stateOf(id: string): DestinationState | null {
  return stateSignal()[id] ?? null;
}

function identityOf(binding: ChannelBinding | null): string | null {
  if (binding === null) return null;
  return JSON.stringify({
    enabled: binding.enabled,
    configured: binding.configured,
    config: binding.config,
    credentialRef: binding.credentialRef,
  });
}

/**
 * The one explicitly enabled, configured destination. Two enabled ones are an
 * ambiguous selection, so nothing is selected rather than the first registered.
 */
function selected(): WordbookDestination | null {
  const enabled = definitions().filter((definition) => {
    const binding = stateOf(definition.id)?.binding ?? null;
    return binding?.enabled === true && binding.configured;
  });
  if (enabled.length !== 1) return null;
  const definition = enabled[0]!;
  const state = stateOf(definition.id);
  if (!state?.binding || state.error !== null) return null;
  const binding = state.binding;
  return { id: definition.id, definition, binding };
}

/** Reads every registered destination through its own store and keeps the result. */
async function load(): Promise<void> {
  const next: Record<string, DestinationState> = {};
  for (const definition of definitions()) {
    const store = definition.bindingStore;
    if (store === undefined) continue;
    try {
      next[definition.id] = {
        binding: (await store.load()) as ChannelBinding | null,
        error: store.loadError(),
      };
    } catch (cause) {
      log.warn("Could not load a Wordbook destination.", cause);
      next[definition.id] = {
        binding: null,
        error: {
          key: "storage_read_failed",
          message: t("settings.wordbook.error.storageReadFailed"),
        },
      };
    }
  }
  stateSignal.set(next);
}

function unknownDestination(): Result {
  return {
    ok: false,
    key: "unknown_destination",
    message: t("settings.capabilities.error.unknownChannel"),
  };
}

async function save(id: string, config: unknown, credential: CredentialInput): Promise<Result> {
  const store = definitionOf(id)?.bindingStore;
  if (store === undefined) return unknownDestination();
  const result = await store.save(config, credential);
  await load();
  return result;
}

/** Turns one destination on, turning any other enabled destination off first. */
async function setEnabled(id: string, enabled: boolean): Promise<Result> {
  const definition = definitionOf(id);
  const store = definition?.bindingStore;
  if (definition === undefined || store === undefined) return unknownDestination();
  if (enabled) {
    for (const other of definitions()) {
      const otherStore = other.bindingStore;
      if (other.id === id || otherStore === undefined) continue;
      if (stateOf(other.id)?.binding?.enabled !== true) continue;
      const disabled = await otherStore.setEnabled(false);
      if (!disabled.ok) return disabled;
    }
  }
  const result = await store.setEnabled(enabled);
  await load();
  return result;
}

async function readCredential(id: string): Promise<CredentialRecord | null> {
  const binding = stateOf(id)?.binding ?? null;
  const store = definitionOf(id)?.bindingStore;
  if (binding === null || store === undefined) return null;
  return store.readCredential(binding.credentialRef);
}

/** Whether the destination is still the one whose identity the caller captured. */
async function isCurrent(id: string, identity: string | null): Promise<boolean> {
  if (identity === null) return false;
  const store = definitionOf(id)?.bindingStore;
  if (store === undefined) return false;
  try {
    return identityOf(await store.load()) === identity;
  } catch {
    return false;
  }
}

export const wordbookDestinations = {
  load,
  /** Registered destinations whose store loaded, in registration order. */
  ids: () =>
    definitions()
      .filter((definition) => stateOf(definition.id) !== null)
      .map((d) => d.id),
  definition: definitionOf,
  binding: (id: string) => stateOf(id)?.binding ?? null,
  error: (id: string) => stateOf(id)?.error ?? null,
  selected,
  /** The string isCurrent compares, captured before a submission. */
  identity: (id: string) => identityOf(stateOf(id)?.binding ?? null),
  isCurrent,
  save,
  setEnabled,
  readCredential,
  /** The selected destination’s localized name, for collection labels. */
  selectedLabel: () => {
    const destination = selected();
    return destination === null ? null : t(destination.definition.labelKey);
  },
};
