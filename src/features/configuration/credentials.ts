import { withConfigurationRead } from "../../framework/configuration-access";
import {
  parseChannelCollection,
  type ChannelCollection,
} from "../../framework/integrations/channel-collection";
import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { normalizeDeepLXEndpoint } from "../../modules/deeplx/endpoint";
import { detectChannels, DETECT_COLLECTION_STORAGE_KEY } from "../language-detection/store";
import { ocrChannels, OCR_CHANNELS_STORAGE_KEY } from "../ocr/store";
import { ttsChannels, TTS_CHANNELS_STORAGE_KEY } from "../tts/store";
import { inspectBaseUrl } from "../models/connection";
import { PROVIDERS_STORAGE_KEY, decodeStoredProviders } from "../models/persistence";
import { getSavedChannelCredential } from "../models/store";
import { resolveEffectiveApi } from "../models/model-helpers";
import { PRESETS_STORAGE_KEY, presetsStore } from "../presets/store";
import type { ConfigurationReader, ConfigurationResult } from "./result";
import { configurationFailure } from "./result";
import type { ConfigurationV1 } from "./snapshot";
import { readConfigurationValue } from "./snapshot";

/** Capabilities whose channels may own a saved credential record. */
export type CredentialCapability = "detect" | "ocr" | "tts";

export interface ProviderCredential {
  kind: "provider";
  id: string;
  key: string;
}

export interface PresetCredential {
  kind: "preset";
  id: string;
  engine: "deepl" | "google-cloud" | "deeplx";
  value: string;
}

export interface ChannelCredential {
  kind: "channel";
  capability: CredentialCapability;
  id: string;
  fields: Record<string, string>;
}

/** A credential owner is exactly one provider, preset engine destination or capability channel. */
export type PortableCredential = ProviderCredential | PresetCredential | ChannelCredential;

/** Metadata-only presence of a bound local secret; never reads or carries a secret value. */
export type LocalCredentialBinding =
  | { kind: "provider"; id: string }
  | {
      kind: "preset";
      id: string;
      engine: "deepl" | "google-cloud" | "deeplx";
      credentialRef: string;
    }
  | { kind: "channel"; capability: CredentialCapability; id: string; credentialRef: string };

export type BindingTarget =
  | { kind: "provider"; id: string }
  | { kind: "preset"; id: string; engine: "deepl" | "google-cloud" | "deeplx" }
  | { kind: "channel"; capability: CredentialCapability; id: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function malformed(): ConfigurationResult<never> {
  return configurationFailure("snapshot", "malformed");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function credentialKey(credential: PortableCredential): string {
  if (credential.kind === "provider") return `provider\u0000${credential.id}`;
  if (credential.kind === "preset") {
    return `preset\u0000${credential.id}\u0000${credential.engine}`;
  }
  return `channel\u0000${credential.capability}\u0000${credential.id}`;
}

/** Stable order: kind, capability (empty when absent), ID, engine; field names by code unit. */
export function sortPortableCredentials(
  credentials: readonly PortableCredential[],
): PortableCredential[] {
  return [...credentials].sort((left, right) => {
    const leftKey = credentialKey(left);
    const rightKey = credentialKey(right);
    return compareCodeUnits(leftKey, rightKey);
  });
}

function channelCredentialFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
): Record<string, string> | null {
  if (!hasExactKeys(record, allowed)) return null;
  const fields: Record<string, string> = {};
  for (const key of [...allowed].sort(compareCodeUnits)) {
    const value = record[key];
    if (!nonEmptyString(value)) return null;
    fields[key] = value;
  }
  return fields;
}

/**
 * Validates an optional credential array against the already validated configuration and the
 * live capability definitions. Every entry must name a real owner in this package; unknown
 * kinds, extra fields, partial Baidu pairs and duplicate owners fail as a unit.
 */
export function parsePortableCredentials(
  value: unknown,
  configuration: ConfigurationV1,
  registry: IntegrationRegistry,
): ConfigurationResult<PortableCredential[]> {
  if (!Array.isArray(value)) return malformed();
  const seen = new Set<string>();
  const result: PortableCredential[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.kind !== "string") return malformed();
    let credential: PortableCredential;
    if (raw.kind === "provider") {
      if (!hasExactKeys(raw, ["kind", "id", "key"])) return malformed();
      if (!nonEmptyString(raw.id) || !nonEmptyString(raw.key)) return malformed();
      if (!configuration.models.providers.some((provider) => provider.id === raw.id)) {
        return configurationFailure("models", "broken_reference");
      }
      credential = { kind: "provider", id: raw.id, key: raw.key };
    } else if (raw.kind === "preset") {
      if (!hasExactKeys(raw, ["kind", "id", "engine", "value"])) return malformed();
      if (typeof raw.engine !== "string" || !nonEmptyString(raw.id) || !nonEmptyString(raw.value)) {
        return malformed();
      }
      if (raw.engine !== "deepl" && raw.engine !== "google-cloud" && raw.engine !== "deeplx") {
        return malformed();
      }
      const preset = configuration.presets.items.find((item) => item.id === raw.id);
      if (preset === undefined) return configurationFailure("presets", "broken_reference");
      if (preset.engine.kind !== raw.engine)
        return configurationFailure("presets", "broken_reference");
      credential = { kind: "preset", id: raw.id, engine: raw.engine, value: raw.value };
    } else if (raw.kind === "channel") {
      if (!hasExactKeys(raw, ["kind", "capability", "id", "fields"])) return malformed();
      if (raw.capability !== "detect" && raw.capability !== "ocr" && raw.capability !== "tts") {
        return malformed();
      }
      if (!nonEmptyString(raw.id) || !isRecord(raw.fields)) return malformed();
      const capability = raw.capability;
      const channel = configuration.channels[capability].find((item) => item.id === raw.id);
      if (channel === undefined) {
        return configurationFailure("channels", "broken_reference");
      }
      if (channel.config === null) return malformed();
      const definition = registry.findCapability(capability, raw.id);
      if (definition === null || definition.credential === null) return malformed();
      const allowed = definition.credential.map((field) => field.key);
      const fields = channelCredentialFields(raw.fields, allowed);
      if (fields === null) return malformed();
      credential = { kind: "channel", capability, id: raw.id, fields };
    } else {
      return malformed();
    }
    const key = credentialKey(credential);
    if (seen.has(key)) return malformed();
    seen.add(key);
    result.push(credential);
  }
  return { ok: true, value: sortPortableCredentials(result) };
}

const CHANNEL_COLLECTIONS: Record<CredentialCapability, ChannelCollection> = {
  detect: detectChannels,
  ocr: ocrChannels,
  tts: ttsChannels,
};

/**
 * Collects the opt-in, declared credentials for one validated snapshot. With `include` false
 * it returns an empty list without calling any credential reader. A missing key is optional; a
 * declared credential that cannot be read is a failure with no secret text in its issue.
 */
export async function collectCredentials(
  configuration: ConfigurationV1,
  options: { include: boolean; registry: IntegrationRegistry },
): Promise<ConfigurationResult<PortableCredential[]>> {
  if (!options.include) return { ok: true, value: [] };
  const result: PortableCredential[] = [];

  for (const provider of configuration.models.providers) {
    let value: string | null;
    try {
      value = await getSavedChannelCredential(provider.id);
    } catch {
      return configurationFailure("models", "read_failed");
    }
    if (value !== null && value.trim().length > 0) {
      result.push({ kind: "provider", id: provider.id, key: value });
    }
  }

  for (const preset of configuration.presets.items) {
    const engine = preset.engine.kind;
    if (engine !== "deepl" && engine !== "google-cloud" && engine !== "deeplx") continue;
    let value: string | null = null;
    try {
      if (engine === "deepl") value = await presetsStore.readDeepLCredential(preset.id);
      if (engine === "google-cloud") {
        value = await presetsStore.readGoogleCloudCredential(preset.id);
      }
      if (engine === "deeplx") {
        const record = presetsStore.records().find((item) => item.id === preset.id);
        if (record !== undefined && record.engine.kind === "deeplx") {
          value = await presetsStore.readDeepLXToken(record.engine.credentialRef);
        }
      }
    } catch {
      return configurationFailure("presets", "read_failed");
    }
    if (value !== null && value.trim().length > 0) {
      result.push({ kind: "preset", id: preset.id, engine, value });
    }
  }

  for (const capability of ["detect", "ocr", "tts"] as const) {
    const collection = CHANNEL_COLLECTIONS[capability];
    for (const item of configuration.channels[capability]) {
      if (item.config === null) continue;
      const definition = options.registry.findCapability(capability, item.id);
      if (definition === null || definition.credential === null) continue;
      const binding = collection.binding(item.id);
      if (binding === null || binding.credentialRef === null) continue;
      let record;
      try {
        record = await collection.readCredentialStrict(binding.credentialRef);
      } catch {
        return configurationFailure("channels", "read_failed");
      }
      if (record === null) return configurationFailure("channels", "read_failed");
      const fields: Record<string, string> = {};
      for (const field of definition.credential) {
        const value = record[field.key];
        if (!nonEmptyString(value)) return configurationFailure("channels", "read_failed");
        fields[field.key] = value;
      }
      const sortedFields: Record<string, string> = {};
      for (const key of Object.keys(fields).sort(compareCodeUnits))
        sortedFields[key] = fields[key]!;
      result.push({ kind: "channel", capability, id: item.id, fields: sortedFields });
    }
  }

  return { ok: true, value: sortPortableCredentials(result) };
}

function bindingKey(binding: LocalCredentialBinding): string {
  if (binding.kind === "provider") return `provider\u0000\u0000${binding.id}`;
  if (binding.kind === "preset") {
    return `preset\u0000\u0000${binding.id}\u0000${binding.engine}`;
  }
  return `channel\u0000${binding.capability}\u0000${binding.id}`;
}

const CHANNEL_STORAGE_KEYS: Record<CredentialCapability, string> = {
  detect: DETECT_COLLECTION_STORAGE_KEY,
  ocr: OCR_CHANNELS_STORAGE_KEY,
  tts: TTS_CHANNELS_STORAGE_KEY,
};

/**
 * Collects local credential binding flags and reference IDs without reading any secret key or
 * owner secret store. Fails closed if owner metadata cannot be read or decoded.
 */
export async function collectLocalCredentialBindings(
  configuration: ConfigurationV1,
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
): Promise<ConfigurationResult<LocalCredentialBinding[]>> {
  const bindings: LocalCredentialBinding[] = [];

  if (configuration.models.providers.length > 0) {
    let rawProviders: string | null;
    try {
      rawProviders = await reader.getItem(PROVIDERS_STORAGE_KEY);
    } catch {
      return configurationFailure("models", "read_failed");
    }
    let storedProviders;
    try {
      storedProviders = decodeStoredProviders(rawProviders);
    } catch {
      return configurationFailure("models", "malformed");
    }
    const storedById = new Map(storedProviders.map((item) => [item.id, item]));
    for (const provider of configuration.models.providers) {
      if (storedById.get(provider.id)?.hasCredential === true) {
        bindings.push({ kind: "provider", id: provider.id });
      }
    }
  }

  const keyedPresets = configuration.presets.items.filter(
    (preset) =>
      preset.engine.kind === "deepl" ||
      preset.engine.kind === "google-cloud" ||
      preset.engine.kind === "deeplx",
  );
  if (keyedPresets.length > 0) {
    let rawPresets: string | null;
    try {
      rawPresets = await reader.getItem(PRESETS_STORAGE_KEY);
    } catch {
      return configurationFailure("presets", "read_failed");
    }
    if (rawPresets !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawPresets);
      } catch {
        return configurationFailure("presets", "malformed");
      }
      if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.items)) {
        return configurationFailure("presets", "malformed");
      }
      const storedPresets = new Map<string, Record<string, unknown>>();
      for (const item of parsed.items) {
        if (isRecord(item) && typeof item.id === "string") storedPresets.set(item.id, item);
      }
      for (const preset of keyedPresets) {
        const engineKind = preset.engine.kind;
        if (engineKind !== "deepl" && engineKind !== "google-cloud" && engineKind !== "deeplx") {
          continue;
        }
        const stored = storedPresets.get(preset.id);
        const engine = stored !== undefined && isRecord(stored.engine) ? stored.engine : null;
        if (engine === null || engine.kind !== engineKind) continue;
        if (typeof engine.credentialRef === "string" && engine.credentialRef.length > 0) {
          bindings.push({
            kind: "preset",
            id: preset.id,
            engine: engineKind,
            credentialRef: engine.credentialRef,
          });
        }
      }
    }
  }

  for (const capability of ["detect", "ocr", "tts"] as const) {
    const candidates = configuration.channels[capability].filter((item) => {
      if (item.config === null) return false;
      const definition = registry.findCapability(capability, item.id);
      return definition !== null && definition.credential !== null;
    });
    if (candidates.length === 0) continue;
    let rawCollection: string | null;
    try {
      rawCollection = await reader.getItem(CHANNEL_STORAGE_KEYS[capability]);
    } catch {
      return configurationFailure("channels", "read_failed");
    }
    if (rawCollection === null) continue;
    const parsed = parseChannelCollection(rawCollection);
    if (!parsed.ok) return configurationFailure("channels", "malformed");
    for (const item of candidates) {
      const stored = parsed.record.channels[item.id];
      if (
        stored !== undefined &&
        stored.configured &&
        typeof stored.credentialRef === "string" &&
        stored.credentialRef.length > 0
      ) {
        bindings.push({
          kind: "channel",
          capability,
          id: item.id,
          credentialRef: stored.credentialRef,
        });
      }
    }
  }

  bindings.sort((left, right) => compareCodeUnits(bindingKey(left), bindingKey(right)));
  return { ok: true, value: bindings };
}

/**
 * Reads a snapshot and its opt-in credentials under one generation token, so a secret-only
 * edit also invalidates the bundle and never yields a mixed configuration plus credentials.
 */
export async function readConfigurationForExport(
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
  includeCredentials: boolean,
): Promise<
  ConfigurationResult<{ configuration: ConfigurationV1; credentials?: PortableCredential[] }>
> {
  const outcome = await withConfigurationRead(
    async (
      isCurrent,
    ): Promise<
      ConfigurationResult<{ configuration: ConfigurationV1; credentials?: PortableCredential[] }>
    > => {
      const snapshot = await readConfigurationValue(reader, registry);
      if (!snapshot.ok) return snapshot;
      if (!includeCredentials)
        return { ok: true as const, value: { configuration: snapshot.value } };
      const credentials = await collectCredentials(snapshot.value, { include: true, registry });
      if (!credentials.ok) return credentials;
      if (!isCurrent()) return configurationFailure("snapshot", "busy");
      return {
        ok: true as const,
        value: { configuration: snapshot.value, credentials: credentials.value },
      };
    },
  );
  if (!outcome.ok) return configurationFailure("snapshot", "busy");
  return outcome.value;
}

function endpointOf(baseUrl: string | null): string | null {
  if (baseUrl === null) return null;
  const check = inspectBaseUrl(baseUrl);
  return check.ok ? check.normalizedBaseUrl : baseUrl;
}

function providerDestination(configuration: ConfigurationV1, providerId: string): string | null {
  const provider = configuration.models.providers.find((item) => item.id === providerId);
  if (provider === undefined) return null;
  const routing = configuration.models.items
    .filter((model) => model.providerId === providerId)
    .map((model) =>
      [model.id, model.modelKey, resolveEffectiveApi(model, provider.defaultApi)].join("\u0000"),
    )
    .sort(compareCodeUnits)
    .join("\u0001");
  return JSON.stringify([
    provider.presetId,
    provider.defaultApi,
    endpointOf(provider.baseUrl),
    routing,
  ]);
}

function presetDestination(configuration: ConfigurationV1, presetId: string): string | null {
  const preset = configuration.presets.items.find((item) => item.id === presetId);
  if (preset === undefined) return null;
  if (preset.engine.kind === "deeplx") {
    return JSON.stringify(["deeplx", normalizeDeepLXEndpoint(preset.engine.endpointUrl)]);
  }
  return JSON.stringify([preset.engine.kind]);
}

function sameChannelDestination(
  previous: ConfigurationV1 | null,
  next: ConfigurationV1,
  capability: CredentialCapability,
  id: string,
): boolean {
  if (previous === null) return false;
  const before = previous.channels[capability].find((item) => item.id === id);
  const after = next.channels[capability].find((item) => item.id === id);
  if (before === undefined || after === undefined) return false;
  if (before.config === null || after.config === null) return false;
  return JSON.stringify(before.config) === JSON.stringify(after.config);
}

/** Whether an owner's local destination in `previous` matches its destination in `next`. */
export function bindingDestinationMatches(
  previous: ConfigurationV1 | null,
  next: ConfigurationV1,
  target: BindingTarget,
): boolean {
  if (previous === null) return false;
  if (target.kind === "provider") {
    return (
      providerDestination(previous, target.id) !== null &&
      providerDestination(previous, target.id) === providerDestination(next, target.id)
    );
  }
  if (target.kind === "preset") {
    const before = presetDestination(previous, target.id);
    const after = presetDestination(next, target.id);
    if (before === null || after === null || before !== after) return false;
    const preset = next.presets.items.find((item) => item.id === target.id);
    return preset !== undefined && preset.engine.kind === target.engine;
  }
  return sameChannelDestination(previous, next, target.capability, target.id);
}

/** Whether an incoming credential names exactly an unchanged local destination. */
export function credentialDestinationMatches(
  previous: ConfigurationV1 | null,
  next: ConfigurationV1,
  credential: PortableCredential,
): boolean {
  return bindingDestinationMatches(previous, next, credential);
}

export interface CredentialBindingPlan {
  /** Incoming credentials whose exact previous local destination is unchanged. */
  preserved: PortableCredential[];
  /** Incoming credentials that need a fresh local reference after explicit consent. */
  replacements: PortableCredential[];
}

/**
 * Classifies incoming credentials without reading any local secret. A reused provider ID with a
 * different endpoint path, a changed DeepLX endpoint or a changed Azure region is never reused.
 */
export function planBindings(
  previous: ConfigurationV1 | null,
  next: ConfigurationV1,
  credentials: readonly PortableCredential[],
): CredentialBindingPlan {
  const preserved: PortableCredential[] = [];
  const replacements: PortableCredential[] = [];
  for (const credential of credentials) {
    if (credentialDestinationMatches(previous, next, credential)) preserved.push(credential);
    else replacements.push(credential);
  }
  return {
    preserved: sortPortableCredentials(preserved),
    replacements: sortPortableCredentials(replacements),
  };
}
