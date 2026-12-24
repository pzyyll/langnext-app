import type { IntegrationRegistry } from "../../framework/integrations/registry";
import {
  serializeChannelCollection,
  type StoredChannel,
} from "../../framework/integrations/channel-collection";
import { credentialStorageKey as channelCredentialStorageKey } from "../../framework/integrations/credential-vault";
import {
  LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
  serializePreferences,
} from "../language-detection/preferences";
import {
  DETECT_COLLECTION_STORAGE_KEY,
  DETECT_CREDENTIAL_NAMESPACE,
} from "../language-detection/store";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../dictionary/store";
import { OCR_CHANNELS_STORAGE_KEY, OCR_CREDENTIAL_NAMESPACE } from "../ocr/store";
import { TTS_CHANNELS_STORAGE_KEY } from "../tts/store";
import {
  DOCUMENT_PREFERENCES_STORAGE_KEY,
  encodeDocumentPreferences,
  parseDocumentPreferencesStrict,
  defaultDocumentTranslationPreferences,
} from "../document-translation/preferences";
import {
  IMAGE_PREFERENCES_STORAGE_KEY,
  encodeImagePreferences,
  parseImagePreferencesStrict,
  defaultImageTranslationPreferences,
} from "../image-translation/preferences";
import {
  PROVIDERS_STORAGE_KEY,
  MODELS_STORAGE_KEY,
  decodeStoredModels,
  decodeStoredProviders,
  encodeStoredModels,
  encodeStoredProviders,
} from "../models/persistence";
import { PRESETS_STORAGE_KEY } from "../presets/persistence";
import {
  deepLCredentialStorageKey,
  deeplxTokenStorageKey,
  googleCloudCredentialStorageKey,
} from "../presets/store";
import { credentialStorageKey as providerCredentialStorageKey } from "../models/store";
import {
  QUICK_TRANSLATE_PREFERENCES_KEY,
  defaultQuickTranslatePreferences,
  encodeQuickTranslatePreferences,
  parseQuickTranslatePreferencesResult,
} from "../quick-translate/preferences";
import { APPEARANCE_STORAGE_KEY } from "../settings/appearance";
import { LANGUAGE_STORAGE_KEY } from "../settings/language";
import type { PortablePreset } from "../presets/persistence";
import type { TranslationPreset } from "../../modules/translation/types";
import type { ChannelConfiguration } from "./channels";
import type { ConfigurationReader } from "./result";
import type { ConfigurationV1 } from "./snapshot";
import {
  collectCredentials,
  credentialDestinationMatches,
  type PortableCredential,
} from "./credentials";
import { reconstructModelRecords } from "./model-reconstruction";

type ChannelCapability = keyof ChannelConfiguration;

const CHANNEL_KEYS: Record<ChannelCapability, string> = {
  detect: DETECT_COLLECTION_STORAGE_KEY,
  ocr: OCR_CHANNELS_STORAGE_KEY,
  tts: TTS_CHANNELS_STORAGE_KEY,
  dictionary: DICTIONARY_CHANNELS_STORAGE_KEY,
};

export interface ConfigurationWriteEntry {
  key: string;
  next: string | null;
}

const CHANNEL_CREDENTIAL_NAMESPACES = {
  detect: DETECT_CREDENTIAL_NAMESPACE,
  ocr: OCR_CREDENTIAL_NAMESPACE,
  tts: "secret.tts",
} as const;

function credentialIdentity(credential: PortableCredential): string {
  if (credential.kind === "provider") return `provider:${credential.id}`;
  if (credential.kind === "preset") {
    return `preset:${credential.id}:${credential.engine}`;
  }
  return `channel:${credential.capability}:${credential.id}`;
}

function sameCredentialValue(left: PortableCredential, right: PortableCredential): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function presetSecretKey(engine: "deepl" | "google-cloud" | "deeplx", ref: string): string {
  if (engine === "deepl") return deepLCredentialStorageKey(ref);
  if (engine === "google-cloud") return googleCloudCredentialStorageKey(ref);
  return deeplxTokenStorageKey(ref);
}

function channelSecretKey(
  capability: keyof typeof CHANNEL_CREDENTIAL_NAMESPACES,
  ref: string,
): string {
  return channelCredentialStorageKey(CHANNEL_CREDENTIAL_NAMESPACES[capability], ref);
}

interface LegacyCollection {
  order: string[];
  channels: Record<string, StoredChannel>;
}

function parseLegacyCollection(raw: string | null): LegacyCollection {
  if (raw === null) return { order: [], channels: {} };
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (value.version !== 1 || !Array.isArray(value.order) || typeof value.channels !== "object") {
      return { order: [], channels: {} };
    }
    return {
      order: value.order.filter((item): item is string => typeof item === "string"),
      channels: value.channels as Record<string, StoredChannel>,
    };
  } catch {
    return { order: [], channels: {} };
  }
}

function presetRefFor(
  previous: ConfigurationV1,
  next: ConfigurationV1,
  preset: PortablePreset,
  oldItems: readonly TranslationPreset[],
): string | null {
  const engine = preset.engine;
  if (engine.kind !== "deepl" && engine.kind !== "google-cloud" && engine.kind !== "deeplx") {
    return null;
  }
  const old = oldItems.find((item) => item.id === preset.id);
  if (old === undefined || old.engine.kind !== engine.kind) return null;
  const matches = credentialDestinationMatches(previous, next, {
    kind: "preset",
    id: preset.id,
    engine: engine.kind,
    value: "",
  });
  if (!matches) return null;
  return (old.engine as { credentialRef?: string | null }).credentialRef ?? null;
}

function storedPreset(
  previous: ConfigurationV1,
  next: ConfigurationV1,
  preset: PortablePreset,
  oldItems: readonly TranslationPreset[],
  now: string,
): TranslationPreset {
  const old = oldItems.find((item) => item.id === preset.id);
  const engine = preset.engine;
  let storedEngine: TranslationPreset["engine"];
  if (engine.kind === "ai") {
    storedEngine = { ...engine, templates: [...engine.templates], modelIds: [...engine.modelIds] };
  } else if (engine.kind === "deepl") {
    storedEngine = {
      kind: "deepl",
      credentialRef: presetRefFor(previous, next, preset, oldItems),
      documentTranslationEnabled: false,
    };
  } else if (engine.kind === "google-cloud") {
    storedEngine = {
      kind: "google-cloud",
      credentialRef: presetRefFor(previous, next, preset, oldItems),
    };
  } else if (engine.kind === "deeplx") {
    storedEngine = {
      kind: "deeplx",
      endpointUrl: engine.endpointUrl,
      credentialRef: presetRefFor(previous, next, preset, oldItems),
    };
  } else {
    storedEngine = { kind: "google-web" };
  }
  return {
    id: preset.id,
    name: preset.name,
    enabled: preset.enabled,
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
    engine: storedEngine,
  };
}

function oldPresetItems(raw: string | null): TranslationPreset[] {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; items?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.items)) return [];
    return parsed.items as TranslationPreset[];
  } catch {
    return [];
  }
}

function channelWrites(
  previous: ConfigurationV1,
  next: ConfigurationV1,
  capability: ChannelCapability,
  oldRaw: string | null,
  registry: IntegrationRegistry,
  recovering: boolean,
): string {
  const old = parseLegacyCollection(oldRaw);
  const previousIds = new Set(previous.channels[capability].map((item) => item.id));
  const nextIds = next.channels[capability].map((item) => item.id);
  const order = [...nextIds];
  for (let index = 0; index < old.order.length; index += 1) {
    const id = old.order[index]!;
    if (previousIds.has(id) || order.includes(id)) continue;
    if (recovering && registry.findCapability(capability, id)?.portability.kind !== "local-only") {
      continue;
    }
    order.splice(Math.min(index, order.length), 0, id);
  }
  const channels: Record<string, StoredChannel> = {};
  for (const id of order) {
    const item = next.channels[capability].find((candidate) => candidate.id === id);
    if (item === undefined) {
      const retained = old.channels[id];
      if (retained !== undefined) channels[id] = retained;
      continue;
    }
    if (item.config === null) {
      channels[id] = { enabled: false, configured: false, config: {}, credentialRef: null };
      continue;
    }
    const same =
      capability === "dictionary"
        ? false
        : credentialDestinationMatches(previous, next, {
            kind: "channel",
            capability,
            id,
            fields: {},
          });
    channels[id] = {
      enabled: item.enabled,
      configured: true,
      config: item.config as Record<string, unknown>,
      credentialRef: same ? (old.channels[id]?.credentialRef ?? null) : null,
    };
  }
  return serializeChannelCollection({ version: 1, order, channels });
}

function textFieldsEqual(left: string | null, right: string): boolean {
  return left === right;
}

/**
 * Builds the exact owner-generated storage writes for an approved replacement. Local-only
 * fields are carried from the current records: provider/model metadata, credential references
 * only for unchanged destinations, local-only channel order/records, quick card collapse,
 * double copy, image OCR choice and document route. Unrelated storage keys are never touched.
 */
function emptyPreviousConfiguration(): ConfigurationV1 {
  const quickDefaults = defaultQuickTranslatePreferences();
  const imageDefaults = defaultImageTranslationPreferences();
  const documentDefaults = defaultDocumentTranslationPreferences();
  return {
    version: 1,
    general: {
      language: "system",
      appearance: "system",
      nativeLanguage: null,
      preferredTranslationLanguage: null,
    },
    models: { providers: [], items: [] },
    presets: { items: [] },
    channels: { detect: [], ocr: [], tts: [], dictionary: [] },
    translation: {
      quick: {
        sourceLanguage: quickDefaults.sourceLanguage,
        targetLanguage: quickDefaults.targetLanguage,
        autoTranslate: quickDefaults.autoTranslate,
        markdownEnabled: quickDefaults.markdownEnabled,
        cards: [],
      },
      image: {
        sourceLanguage: imageDefaults.sourceLanguage,
        targetLanguage: imageDefaults.targetLanguage,
        presetId: imageDefaults.presetId,
      },
      document: {
        sourceLanguage: documentDefaults.sourceLanguage,
        targetLanguage: documentDefaults.targetLanguage,
        presetId: documentDefaults.presetId,
        route: documentDefaults.route,
      },
    },
  };
}

export async function buildConfigurationWriteEntries(
  previous: ConfigurationV1 | null,
  next: ConfigurationV1,
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
  now: string = new Date().toISOString(),
  credentials?: readonly PortableCredential[],
): Promise<ConfigurationWriteEntry[]> {
  const recovering = previous === null;
  const baseline = previous ?? emptyPreviousConfiguration();
  const desired = new Map<string, string>();
  desired.set(LANGUAGE_STORAGE_KEY, next.general.language);
  desired.set(APPEARANCE_STORAGE_KEY, next.general.appearance);
  desired.set(LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY, serializePreferences(next.general));

  const approved = new Set<string>();
  const nextRefFor = new Map<string, string>();
  const secretWrites = new Map<string, string | null>();
  const localCredentials = new Map<string, PortableCredential>();
  if (credentials !== undefined) {
    if (!recovering) {
      const collected = await collectCredentials(baseline, { include: true, registry });
      if (!collected.ok) throw new Error("credential_read_failed");
      for (const credential of collected.value) {
        localCredentials.set(credentialIdentity(credential), credential);
      }
    }
    for (const credential of credentials) {
      const identity = credentialIdentity(credential);
      approved.add(identity);
      const local = localCredentials.get(identity);
      const unchanged =
        !recovering &&
        local !== undefined &&
        credentialDestinationMatches(baseline, next, credential) &&
        sameCredentialValue(local, credential);
      if (unchanged) continue;
      if (credential.kind === "provider") {
        secretWrites.set(providerCredentialStorageKey(credential.id), credential.key.trim());
        continue;
      }
      const ref = crypto.randomUUID();
      nextRefFor.set(identity, ref);
      if (credential.kind === "preset") {
        secretWrites.set(presetSecretKey(credential.engine, ref), credential.value.trim());
        continue;
      }
      const fields: Record<string, string> = {};
      for (const key of Object.keys(credential.fields).sort()) {
        fields[key] = credential.fields[key]!.trim();
      }
      secretWrites.set(channelSecretKey(credential.capability, ref), JSON.stringify(fields));
    }
  }

  const oldProviders = decodeStoredProviders(await reader.getItem(PROVIDERS_STORAGE_KEY));
  const oldModels = decodeStoredModels(await reader.getItem(MODELS_STORAGE_KEY));
  const rebuilt = reconstructModelRecords(
    baseline,
    next,
    { providers: oldProviders, models: oldModels },
    now,
  );
  const providers =
    credentials === undefined
      ? rebuilt.providers
      : rebuilt.providers.map((provider) => ({
          ...provider,
          hasCredential: approved.has(`provider:${provider.id}`),
        }));
  desired.set(PROVIDERS_STORAGE_KEY, encodeStoredProviders(providers));
  desired.set(MODELS_STORAGE_KEY, encodeStoredModels(rebuilt.models));

  const oldPresets = oldPresetItems(await reader.getItem(PRESETS_STORAGE_KEY));
  const presetRecords = next.presets.items.map((preset) => {
    const record = storedPreset(baseline, next, preset, oldPresets, now);
    if (credentials === undefined) return record;
    const engine = record.engine;
    if (engine.kind !== "deepl" && engine.kind !== "google-cloud" && engine.kind !== "deeplx") {
      return record;
    }
    const identity = `preset:${record.id}:${engine.kind}`;
    if (!approved.has(identity)) {
      return { ...record, engine: { ...engine, credentialRef: null } };
    }
    const nextRef = nextRefFor.get(identity);
    return nextRef === undefined
      ? record
      : { ...record, engine: { ...engine, credentialRef: nextRef } };
  });
  desired.set(PRESETS_STORAGE_KEY, JSON.stringify({ version: 1, items: presetRecords }));

  const oldChannelRaw: Partial<Record<ChannelCapability, string | null>> = {};
  for (const capability of ["detect", "ocr", "tts", "dictionary"] as const) {
    const oldRaw = await reader.getItem(CHANNEL_KEYS[capability]);
    oldChannelRaw[capability] = oldRaw;
    let serialized = channelWrites(baseline, next, capability, oldRaw, registry, recovering);
    if (credentials !== undefined && capability !== "dictionary") {
      const collection = JSON.parse(serialized) as {
        version: 1;
        order: string[];
        channels: Record<string, StoredChannel>;
      };
      for (const id of collection.order) {
        const stored = collection.channels[id];
        if (stored === undefined || !stored.configured) continue;
        const definition = registry.findCapability(capability, id);
        if (definition === null || definition.credential === null) continue;
        const identity = `channel:${capability}:${id}`;
        if (!approved.has(identity)) {
          stored.credentialRef = null;
        } else {
          const nextRef = nextRefFor.get(identity);
          if (nextRef !== undefined) stored.credentialRef = nextRef;
        }
      }
      serialized = JSON.stringify(collection);
    }
    desired.set(CHANNEL_KEYS[capability], serialized);
  }

  const oldQuick = parseQuickTranslatePreferencesResult(
    (await reader.getItem(QUICK_TRANSLATE_PREFERENCES_KEY)) ?? "",
  );
  const currentQuick = oldQuick.ok ? oldQuick.value : defaultQuickTranslatePreferences();
  const collapsed = new Map(currentQuick.cards.map((card) => [card.id, card.collapsed]));
  desired.set(
    QUICK_TRANSLATE_PREFERENCES_KEY,
    encodeQuickTranslatePreferences({
      ...currentQuick,
      autoTranslate: next.translation.quick.autoTranslate,
      markdownEnabled: next.translation.quick.markdownEnabled,
      sourceLanguage: next.translation.quick.sourceLanguage,
      targetLanguage: next.translation.quick.targetLanguage,
      cards: next.translation.quick.cards.map((card) => ({
        ...card,
        collapsed: collapsed.get(card.id) ?? false,
      })),
    }),
  );

  const oldImageRaw = await reader.getItem(IMAGE_PREFERENCES_STORAGE_KEY);
  const oldImageParsed = oldImageRaw === null ? null : parseImagePreferencesStrict(oldImageRaw);
  const currentImage =
    oldImageParsed?.ok === true ? oldImageParsed.value : defaultImageTranslationPreferences();
  desired.set(
    IMAGE_PREFERENCES_STORAGE_KEY,
    encodeImagePreferences({
      ...currentImage,
      presetId: next.translation.image.presetId,
      sourceLanguage: next.translation.image.sourceLanguage,
      targetLanguage: next.translation.image.targetLanguage,
    }),
  );

  const oldDocumentRaw = await reader.getItem(DOCUMENT_PREFERENCES_STORAGE_KEY);
  const oldDocumentParsed =
    oldDocumentRaw === null ? null : parseDocumentPreferencesStrict(oldDocumentRaw);
  const currentDocument =
    oldDocumentParsed?.ok === true
      ? oldDocumentParsed.value
      : defaultDocumentTranslationPreferences();
  desired.set(
    DOCUMENT_PREFERENCES_STORAGE_KEY,
    encodeDocumentPreferences({
      ...currentDocument,
      presetId: next.translation.document.presetId,
      route: next.translation.document.route,
      sourceLanguage: next.translation.document.sourceLanguage,
      targetLanguage: next.translation.document.targetLanguage,
    }),
  );

  for (const provider of oldProviders) {
    const key = providerCredentialStorageKey(provider.id);
    if (secretWrites.has(key)) continue;
    const nextHas = providers.find((item) => item.id === provider.id)?.hasCredential === true;
    if (provider.hasCredential && !nextHas) secretWrites.set(key, null);
  }
  for (const old of oldPresets) {
    const engine = old.engine;
    if (engine.kind !== "deepl" && engine.kind !== "google-cloud" && engine.kind !== "deeplx")
      continue;
    if (engine.credentialRef === null) continue;
    const nowRecord = presetRecords.find((item) => item.id === old.id);
    const nowEngine = nowRecord?.engine;
    const nowRef =
      nowEngine !== undefined && nowEngine.kind === engine.kind && "credentialRef" in nowEngine
        ? nowEngine.credentialRef
        : null;
    if (nowRef !== engine.credentialRef) {
      secretWrites.set(presetSecretKey(engine.kind, engine.credentialRef), null);
    }
  }
  for (const capability of ["detect", "ocr", "tts"] as const) {
    const old = parseLegacyCollection(oldChannelRaw[capability] ?? null);
    const final = JSON.parse(desired.get(CHANNEL_KEYS[capability])!) as {
      channels: Record<string, StoredChannel>;
    };
    for (const [id, item] of Object.entries(old.channels)) {
      const oldRef = item.credentialRef;
      if (typeof oldRef !== "string" || oldRef.length === 0) continue;
      const finalRef = final.channels[id]?.credentialRef ?? null;
      if (finalRef !== oldRef) secretWrites.set(channelSecretKey(capability, oldRef), null);
    }
  }

  const entries: ConfigurationWriteEntry[] = [];
  for (const [key, value] of desired) {
    const old = await reader.getItem(key);
    if (!textFieldsEqual(old, value)) entries.push({ key, next: value });
  }
  for (const [key, value] of secretWrites) {
    const old = await reader.getItem(key);
    if (old !== value) entries.push({ key, next: value });
  }
  return entries;
}
