import { signal } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { runConfigurationWrite } from "../configuration-access";
import type {
  CapabilityChannelDefinition,
  ChannelBinding,
  ChannelPortability,
  CredentialInput,
  CredentialRecord,
  Result,
} from "./contracts";
import { createLogger } from "../../services/log";
import type { CredentialVault, VaultStorage } from "./credential-vault";

const log = createLogger("framework/channel-collection");

/** Marks a channel whose stored config stays on the current device. */
export const LOCAL_ONLY_CHANNEL_PORTABILITY: ChannelPortability<unknown> = {
  kind: "local-only",
};

/** Projects a configuration-free channel to an empty portable object. */
export const EMPTY_CHANNEL_PORTABILITY: ChannelPortability<Record<string, never>> = {
  kind: "portable",
  project: () => ({}),
};

/** Storage version written by this framework. */
export const CHANNEL_COLLECTION_VERSION = 1;

/** One stored channel record; `config` is the raw JSON a definition parses. */
export interface StoredChannel {
  enabled: boolean;
  configured: boolean;
  config: unknown;
  credentialRef: string | null;
}

/** The complete versioned JSON record one collection stores. */
export interface StoredCollection {
  version: number;
  order: string[];
  channels: Record<string, StoredChannel>;
}

/** Per-domain behavior a capability decides once. */
export interface ChannelCollectionPolicy {
  /** Turn a channel on the first time it is saved. */
  enableOnFirstSave: boolean;
  /** Refuse to enable a channel whose saved credential cannot be read. */
  requireReadableCredentialOnEnable?: boolean;
}

export type ChannelCollectionErrorKey =
  | "storage_read_failed"
  | "storage_malformed"
  | "storage_unsupported_version"
  | "storage_write_failed"
  | "credential_write_failed"
  | "credential_required"
  | "credential_unreadable"
  | "channel_unconfigured"
  | "channel_not_configurable"
  | "unknown_channel"
  | "invalid_config";

export interface ChannelCollectionError {
  key: ChannelCollectionErrorKey;
  message: string;
}

const ERROR_KEYS: Record<ChannelCollectionErrorKey, TranslationKey> = {
  storage_read_failed: "settings.capabilities.error.storageReadFailed",
  storage_malformed: "settings.capabilities.error.storageMalformed",
  storage_unsupported_version: "settings.capabilities.error.storageUnsupportedVersion",
  storage_write_failed: "settings.capabilities.error.storageWriteFailed",
  credential_write_failed: "settings.capabilities.error.credentialWriteFailed",
  credential_required: "settings.capabilities.error.credentialRequired",
  credential_unreadable: "settings.capabilities.error.credentialUnreadable",
  channel_unconfigured: "settings.capabilities.error.channelUnconfigured",
  channel_not_configurable: "settings.capabilities.error.channelNotConfigurable",
  unknown_channel: "settings.capabilities.error.unknownChannel",
  invalid_config: "settings.capabilities.error.invalidConfig",
};

function failure(key: ChannelCollectionErrorKey): {
  ok: false;
  key: ChannelCollectionErrorKey;
  message: string;
} {
  return { ok: false, key, message: t(ERROR_KEYS[key]) };
}

function emptyCollection(): StoredCollection {
  return { version: CHANNEL_COLLECTION_VERSION, order: [], channels: {} };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type ErasedChannelDefinition = CapabilityChannelDefinition<unknown, unknown, unknown>;

/** The shared settings host's view of one capability's channel collection. */
export interface ChannelCollection {
  readonly capability: string;
  load(): Promise<void>;
  loadError(): ChannelCollectionError | null;
  /** Visible channel ids in priority order; stored ids without a definition are hidden. */
  order(): readonly string[];
  /** Registered ids not yet added, in registration order. */
  available(): readonly string[];
  /** Stored ids this build has no definition for, counted on load. */
  skippedCount(): number;
  definition(id: string): ErasedChannelDefinition | null;
  binding(id: string): ChannelBinding | null;
  isEnabled(id: string): boolean;
  activeBinding(): ChannelBinding | null;
  /** The first enabled channel in priority order, with its id. */
  activeChannel(): { id: string; binding: ChannelBinding } | null;
  add(id: string): Promise<Result>;
  save(id: string, config: unknown, credential: CredentialInput): Promise<Result>;
  setEnabled(id: string, enabled: boolean): Promise<Result>;
  moveTo(id: string, targetIndex: number): Promise<Result>;
  remove(id: string): Promise<Result>;
  readCredential(credentialRef: string | null): Promise<CredentialRecord | null>;
  /** Strict owner read: rejects on storage failure instead of masking it as absent. */
  readCredentialStrict(credentialRef: string | null): Promise<CredentialRecord | null>;
  describe(id: string): string;
}

export interface ChannelCollectionOptions {
  capability: string;
  storage: VaultStorage;
  storageKey: string;
  vault: CredentialVault;
  /** Read lazily so startup assembly can register definitions after the store exists. */
  definitions: () => readonly ErasedChannelDefinition[];
  policy: ChannelCollectionPolicy;
}

function isVisibleRecord(value: unknown): value is StoredChannel {
  if (!isPlainObject(value)) return false;
  if (typeof value.enabled !== "boolean" || typeof value.configured !== "boolean") return false;
  if (value.credentialRef !== null && typeof value.credentialRef !== "string") return false;
  return "config" in value;
}

export type ParsedChannelCollection =
  | { ok: true; record: StoredCollection }
  | { ok: false; key: ChannelCollectionErrorKey };

export function parseChannelCollection(raw: string): ParsedChannelCollection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, key: "storage_malformed" };
  }
  if (!isPlainObject(parsed) || typeof parsed.version !== "number") {
    return { ok: false, key: "storage_malformed" };
  }
  if (parsed.version !== CHANNEL_COLLECTION_VERSION) {
    return { ok: false, key: "storage_unsupported_version" };
  }
  const order = parsed.order;
  if (!Array.isArray(order)) return { ok: false, key: "storage_malformed" };
  const seen = new Set<string>();
  for (const id of order) {
    if (typeof id !== "string" || id.length === 0 || seen.has(id)) {
      return { ok: false, key: "storage_malformed" };
    }
    seen.add(id);
  }
  if (!isPlainObject(parsed.channels)) return { ok: false, key: "storage_malformed" };
  const channels: Record<string, StoredChannel> = {};
  for (const [id, value] of Object.entries(parsed.channels)) {
    if (!seen.has(id) || !isVisibleRecord(value)) return { ok: false, key: "storage_malformed" };
    channels[id] = {
      enabled: value.enabled,
      configured: value.configured,
      config: value.config,
      credentialRef: value.credentialRef,
    };
  }
  if (Object.keys(channels).length !== order.length) {
    return { ok: false, key: "storage_malformed" };
  }
  return { ok: true, record: { version: CHANNEL_COLLECTION_VERSION, order, channels } };
}

export function serializeChannelCollection(record: StoredCollection): string {
  return JSON.stringify({
    version: CHANNEL_COLLECTION_VERSION,
    order: record.order,
    channels: record.channels,
  });
}

export function createChannelCollection(options: ChannelCollectionOptions): ChannelCollection {
  const { capability, storage, storageKey, vault, definitions, policy } = options;
  const stateSignal = signal<StoredCollection>(emptyCollection());
  const errorSignal = signal<ChannelCollectionError | null>(null);
  const skippedSignal = signal(0);
  let writeQueue: Promise<unknown> = Promise.resolve();

  function definitionOf(id: string): ErasedChannelDefinition | null {
    return definitions().find((entry) => entry.id === id) ?? null;
  }

  function knownOrder(record: StoredCollection): string[] {
    return record.order.filter((id) => definitionOf(id) !== null);
  }

  function bindingOf(record: StoredCollection, id: string): ChannelBinding | null {
    const stored = record.channels[id];
    if (stored === undefined) return null;
    const definition = definitionOf(id);
    if (definition === null) return null;
    const config = definition.config.parse(stored.config) ?? definition.config.defaults();
    return {
      enabled: stored.enabled,
      configured: stored.configured,
      config,
      credentialRef: stored.credentialRef,
    };
  }

  /**
   * Serializes writes and refuses every one while a load error is outstanding,
   * so a malformed record stays byte-for-byte intact until a successful reload.
   */
  function enqueueWrite<T extends Result>(
    task: (setCredentialOnly: (value: boolean) => void) => Promise<T>,
  ): Promise<T> {
    const queued = writeQueue.then(async (): Promise<T> => {
      const outstanding = errorSignal();
      if (outstanding !== null) {
        return {
          ok: false,
          key: outstanding.key,
          message: outstanding.message,
        } as T;
      }
      let credentialOnly = false;
      return runConfigurationWrite(
        "channels",
        () =>
          task((value) => {
            credentialOnly = value;
          }),
        {
          isSuccess: (result) => result.ok,
          credentialOnly: () => credentialOnly,
        },
      );
    });
    writeQueue = queued.catch(() => undefined);
    return queued;
  }

  function countSkipped(record: StoredCollection): number {
    return record.order.filter((id) => definitionOf(id) === null).length;
  }

  function persist(record: StoredCollection): Promise<Result> {
    return (async () => {
      try {
        await storage.setItem(storageKey, serializeChannelCollection(record));
      } catch {
        return failure("storage_write_failed");
      }
      stateSignal.set(clone(record));
      errorSignal.set(null);
      skippedSignal.set(countSkipped(record));
      return { ok: true as const };
    })();
  }

  async function discardCredential(ref: string | null): Promise<void> {
    if (ref === null) return;
    try {
      await vault.remove(ref);
    } catch {
      log.warn("Could not remove an unused channel credential.");
    }
  }

  async function readableCredential(ref: string | null): Promise<boolean> {
    if (ref === null) return false;
    try {
      return (await vault.read(ref)) !== null;
    } catch {
      return false;
    }
  }

  return {
    capability,
    load: async () => {
      let raw: string | null;
      try {
        raw = await storage.getItem(storageKey);
      } catch {
        stateSignal.set(emptyCollection());
        skippedSignal.set(0);
        errorSignal.set(failure("storage_read_failed"));
        return;
      }
      if (raw === null) {
        stateSignal.set(emptyCollection());
        skippedSignal.set(0);
        errorSignal.set(null);
        return;
      }
      const parsed = parseChannelCollection(raw);
      if (!parsed.ok) {
        stateSignal.set(emptyCollection());
        skippedSignal.set(0);
        errorSignal.set(failure(parsed.key));
        return;
      }
      // A channel an older config schema wrote is dropped instead of failing the
      // whole collection: its siblings and new channels must stay usable.
      const record: StoredCollection = {
        version: CHANNEL_COLLECTION_VERSION,
        order: [],
        channels: {},
      };
      let dropped = 0;
      for (const id of parsed.record.order) {
        const stored = parsed.record.channels[id]!;
        const definition = definitionOf(id);
        if (definition !== null && definition.config.parse(stored.config) === null) {
          dropped += 1;
          continue;
        }
        record.order.push(id);
        record.channels[id] = stored;
      }
      stateSignal.set(record);
      skippedSignal.set(countSkipped(record) + dropped);
      errorSignal.set(null);
    },
    loadError: () => errorSignal(),
    order: () => knownOrder(stateSignal()),
    available: () => {
      const added = new Set(stateSignal().order);
      return definitions()
        .filter((entry) => !added.has(entry.id))
        .map((entry) => entry.id);
    },
    skippedCount: () => skippedSignal(),
    definition: (id) => definitionOf(id),
    binding: (id) => bindingOf(stateSignal(), id),
    isEnabled: (id) => stateSignal().channels[id]?.enabled === true,
    activeChannel: () => {
      const record = stateSignal();
      for (const id of knownOrder(record)) {
        const binding = bindingOf(record, id);
        if (binding?.enabled === true) return { id, binding };
      }
      return null;
    },
    activeBinding: () => {
      const record = stateSignal();
      for (const id of knownOrder(record)) {
        const binding = bindingOf(record, id);
        if (binding?.enabled === true) return binding;
      }
      return null;
    },
    add: (id) =>
      enqueueWrite(async () => {
        const definition = definitionOf(id);
        if (definition === null) return failure("unknown_channel");
        const current = clone(stateSignal());
        if (current.order.includes(id)) return { ok: true as const };
        current.order = [...current.order, id];
        current.channels[id] = {
          enabled: !definition.configurable,
          configured: !definition.configurable,
          config: definition.config.defaults(),
          credentialRef: null,
        };
        return persist(current);
      }),
    save: (id, config, credential) =>
      enqueueWrite(async (setCredentialOnly) => {
        const definition = definitionOf(id);
        if (definition === null) return failure("unknown_channel");
        if (!definition.configurable) return failure("channel_not_configurable");
        const parsedConfig = definition.config.parse(config);
        if (parsedConfig === null) return failure("invalid_config");
        const current = clone(stateSignal());
        const existing = current.channels[id] ?? null;
        const previousRef = existing?.credentialRef ?? null;
        if (!current.order.includes(id)) current.order = [...current.order, id];

        let credentialRef: string | null;
        let wroteCredential = false;
        if (credential.mode === "keep") {
          const needsReadable =
            policy.requireReadableCredentialOnEnable === true && definition.credential !== null;
          if (needsReadable && !(await readableCredential(previousRef))) {
            return failure("credential_unreadable");
          }
          credentialRef = previousRef;
        } else if (credential.mode === "clear") {
          credentialRef = null;
        } else {
          const hasValue = Object.values(credential.value).some(
            (value) => typeof value === "string" && value.trim().length > 0,
          );
          if (!hasValue) return failure("credential_required");
          try {
            credentialRef = await vault.put(credential.value);
          } catch {
            return failure("credential_write_failed");
          }
          wroteCredential = true;
        }

        const configured = definition.isConfigured?.(parsedConfig) ?? true;
        let enabled = configured && existing?.enabled === true;
        if (configured && !enabled && policy.enableOnFirstSave && existing?.configured !== true) {
          const requiresCredential =
            policy.requireReadableCredentialOnEnable === true && definition.credential !== null;
          if (requiresCredential && !(await readableCredential(credentialRef))) {
            if (wroteCredential) await discardCredential(credentialRef);
            return failure("credential_unreadable");
          }
          enabled = true;
        }

        current.channels[id] = {
          enabled,
          configured,
          config: parsedConfig,
          credentialRef,
        };
        const written = await persist(current);
        if (!written.ok) {
          if (wroteCredential) await discardCredential(credentialRef);
          return written;
        }
        if (credentialRef !== previousRef) await discardCredential(previousRef);
        setCredentialOnly(
          existing !== null &&
            credential.mode !== "keep" &&
            enabled === existing.enabled &&
            configured === existing.configured &&
            JSON.stringify(parsedConfig) === JSON.stringify(existing.config),
        );
        return { ok: true as const };
      }),
    setEnabled: (id, enabled) =>
      enqueueWrite(async () => {
        const current = clone(stateSignal());
        const stored = current.channels[id] ?? null;
        if (stored === null || !stored.configured) return failure("channel_unconfigured");
        if (stored.enabled === enabled) return { ok: true as const };
        const definition = definitionOf(id);
        if (definition === null) return failure("unknown_channel");
        if (
          enabled &&
          policy.requireReadableCredentialOnEnable === true &&
          definition.credential !== null &&
          !(await readableCredential(stored.credentialRef))
        ) {
          return failure("credential_unreadable");
        }
        current.channels[id] = { ...stored, enabled };
        return persist(current);
      }),
    moveTo: (id, targetIndex) =>
      enqueueWrite(async () => {
        const current = clone(stateSignal());
        const visible = knownOrder(current);
        const from = visible.indexOf(id);
        if (from === -1) return { ok: true as const };
        const requested = Number.isFinite(targetIndex) ? Math.trunc(targetIndex) : from;
        const target = Math.min(Math.max(requested, 0), visible.length - 1);
        if (target === from) return { ok: true as const };
        const anchor = visible[target] ?? null;
        const order = current.order.filter((entry) => entry !== id);
        const anchorIndex = anchor === null ? -1 : order.indexOf(anchor);
        const insertion =
          anchorIndex === -1 ? order.length : target > from ? anchorIndex + 1 : anchorIndex;
        order.splice(insertion, 0, id);
        current.order = order;
        return persist(current);
      }),
    remove: (id) =>
      enqueueWrite(async () => {
        const current = clone(stateSignal());
        if (!current.order.includes(id)) return { ok: true as const };
        const removed = current.channels[id] ?? null;
        current.order = current.order.filter((entry) => entry !== id);
        delete current.channels[id];
        const written = await persist(current);
        if (written.ok) await discardCredential(removed?.credentialRef ?? null);
        return written;
      }),
    readCredential: async (credentialRef) => {
      if (credentialRef === null) return null;
      try {
        return await vault.read(credentialRef);
      } catch {
        return null;
      }
    },
    readCredentialStrict: async (credentialRef) => {
      if (credentialRef === null) return null;
      return vault.read(credentialRef);
    },
    describe: (id) => {
      const binding = bindingOf(stateSignal(), id);
      const definition = definitionOf(id);
      if (binding === null || definition === null) return "";
      return definition.describe(binding);
    },
  };
}
