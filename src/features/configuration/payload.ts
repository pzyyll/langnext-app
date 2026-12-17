import { ConfigurationJsonNative } from "langnext-native";
import type { HistorySnapshot } from "langnext-native";
import type { IntegrationRegistry } from "../../framework/integrations/registry";
import type { LanguageId } from "../../framework/languages";
import type { ProviderChannel } from "../../modules/ai/contracts/channel";
import type { ProviderModel } from "../../modules/ai/contracts/model";
import type { TranslationPreset } from "../../modules/translation/types";
import {
  serializeChannelCollection,
  type StoredChannel,
} from "../../framework/integrations/channel-collection";
import {
  LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY,
  serializePreferences,
} from "../language-detection/preferences";
import { DETECT_COLLECTION_STORAGE_KEY } from "../language-detection/store";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../dictionary/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../ocr/store";
import { TTS_CHANNELS_STORAGE_KEY } from "../tts/store";
import {
  DOCUMENT_PREFERENCES_STORAGE_KEY,
  encodeDocumentPreferences,
} from "../document-translation/preferences";
import {
  IMAGE_PREFERENCES_STORAGE_KEY,
  encodeImagePreferences,
} from "../image-translation/preferences";
import {
  PROVIDERS_STORAGE_KEY,
  MODELS_STORAGE_KEY,
  encodeStoredModels,
  encodeStoredProviders,
  readModelConfiguration,
} from "../models/persistence";
import { PRESETS_STORAGE_KEY, readPresetConfiguration } from "../presets/persistence";
import {
  QUICK_TRANSLATE_PREFERENCES_KEY,
  encodeQuickTranslatePreferences,
} from "../quick-translate/preferences";
import { APPEARANCE_STORAGE_KEY } from "../settings/appearance";
import { LANGUAGE_STORAGE_KEY } from "../settings/language";
import { collectReferencedModelIds, pruneStaleTranslationChoices } from "./references";
import type { ConfigurationReader, ConfigurationResult } from "./result";
import { configurationFailure } from "./result";
import { readChannelConfiguration, type ChannelConfiguration } from "./channels";
import { readGeneralSettings } from "./general";
import { readTranslationPreferences } from "./translation";
import type { ConfigurationV1 } from "./snapshot";
import { parsePortableCredentials, type PortableCredential } from "./credentials";
import { QUICK_HISTORY_MAX_BYTES } from "../quick-translate/history";
import { validateQuickHistorySnapshots } from "../quick-translate/history-transfer";

/** Which container holds the configuration object. The container is chosen by the command. */
export type ConfigurationPayloadMode = "plain" | "encrypted";

/** The authenticated or plaintext value inside one configuration document. */
export interface ConfigurationPayload {
  configuration: ConfigurationV1;
  /** Present only in an explicitly encrypted document. Validated by the credential seam. */
  credentials?: PortableCredential[];
  /** Complete retained Quick Translate history, present only in an encrypted backup. */
  history?: HistorySnapshot[];
}

export type ConfigurationPayloadResult = ConfigurationResult<ConfigurationPayload>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function equalJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => equalJson(value, right[index]));
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) &&
      equalJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
  );
}

function malformed(): never {
  throw new Error("malformed");
}

const EPOCH = "2000-01-01T00:00:00.000Z";

function toStoredEngine(engine: unknown): TranslationPreset["engine"] {
  if (!isRecord(engine) || typeof engine.kind !== "string") malformed();
  const kind = engine.kind;
  if (kind === "ai") {
    return {
      kind: "ai",
      modelIds: engine.modelIds,
      ...(engine.thinkingLevelsByModelId === undefined
        ? {}
        : { thinkingLevelsByModelId: engine.thinkingLevelsByModelId }),
      templates: engine.templates,
      defaultTemplateId: engine.defaultTemplateId,
    } as TranslationPreset["engine"];
  }
  if (kind === "deepl") {
    return { kind: "deepl", credentialRef: "payload-placeholder" } as TranslationPreset["engine"];
  }
  if (kind === "google-cloud") {
    return {
      kind: "google-cloud",
      credentialRef: "payload-placeholder",
    } as TranslationPreset["engine"];
  }
  if (kind === "deeplx") {
    return {
      kind: "deeplx",
      endpointUrl: engine.endpointUrl,
      credentialRef: null,
    } as TranslationPreset["engine"];
  }
  if (kind === "google-web") {
    return { kind: "google-web" };
  }
  malformed();
}

function storedChannelFrom(raw: unknown): StoredChannel {
  if (!isRecord(raw) || typeof raw.id !== "string") malformed();
  if (raw.config === null) {
    return { enabled: false, configured: false, config: {}, credentialRef: null };
  }
  return {
    enabled: raw.enabled as boolean,
    configured: true,
    config: raw.config,
    credentialRef: null,
  };
}

const CHANNEL_STORAGE_KEYS: Record<keyof ChannelConfiguration, string> = {
  detect: DETECT_COLLECTION_STORAGE_KEY,
  ocr: OCR_CHANNELS_STORAGE_KEY,
  tts: TTS_CHANNELS_STORAGE_KEY,
  dictionary: DICTIONARY_CHANNELS_STORAGE_KEY,
};

/** Builds the storage-shaped inputs stage A already knows how to validate strictly. */
function storageForConfiguration(raw: Record<string, unknown>): Record<string, string> {
  const general = raw.general;
  const models = raw.models;
  const presets = raw.presets;
  const channels = raw.channels;
  const translation = raw.translation;
  if (
    !isRecord(general) ||
    !isRecord(models) ||
    !isRecord(presets) ||
    !isRecord(channels) ||
    !isRecord(translation)
  ) {
    malformed();
  }
  if (
    !Array.isArray(models.providers) ||
    !Array.isArray(models.items) ||
    !Array.isArray(presets.items)
  ) {
    malformed();
  }
  const storage: Record<string, string> = {};
  storage[LANGUAGE_STORAGE_KEY] = general.language as string;
  storage[APPEARANCE_STORAGE_KEY] = general.appearance as string;
  storage[LANGUAGE_DETECTION_PREFERENCES_STORAGE_KEY] = serializePreferences({
    nativeLanguage: general.nativeLanguage as LanguageId | null,
    preferredTranslationLanguage: general.preferredTranslationLanguage as LanguageId | null,
  });

  const providers: ProviderChannel[] = models.providers.map((item, index) => {
    if (!isRecord(item)) malformed();
    return {
      id: item.id as string,
      presetId: item.presetId as string,
      displayName: item.displayName as string,
      defaultApi: item.defaultApi as ProviderChannel["defaultApi"],
      baseUrl: item.baseUrl as string | null,
      hasCredential: false,
      enabled: item.enabled as boolean,
      sortOrder: index,
      revision: 0,
      insecureHttpConfirmedAt: null,
      modelsLastSyncedAt: null,
      modelsLastSyncError: null,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    };
  });
  const items: ProviderModel[] = models.items.map((item) => {
    if (!isRecord(item)) malformed();
    return {
      id: item.id as string,
      providerId: item.providerId as string,
      modelKey: item.modelKey as string,
      origin: item.origin as ProviderModel["origin"],
      syncStatus: "active",
      enabled: item.enabled as boolean,
      keepWhenUnused: item.keepWhenUnused as boolean,
      displayName: null,
      displayNameOverride: item.displayNameOverride as string | null,
      apiOverride: item.apiOverride as ProviderModel["apiOverride"],
      capabilities: item.capabilities as ProviderModel["capabilities"],
      contextLimit: item.contextLimit as number | null,
      maxTokens: item.maxTokens as number | null,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: item.thinkingLevelsCustomized as boolean,
      customThinkingLevelMap:
        item.customThinkingLevelMap as ProviderModel["customThinkingLevelMap"],
      lastSeenAt: null,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    };
  });
  storage[PROVIDERS_STORAGE_KEY] = encodeStoredProviders(providers);
  storage[MODELS_STORAGE_KEY] = encodeStoredModels(items);

  const presetItems = presets.items.map((item) => {
    if (!isRecord(item)) malformed();
    return {
      id: item.id,
      name: item.name,
      enabled: item.enabled,
      createdAt: EPOCH,
      updatedAt: EPOCH,
      engine: toStoredEngine(item.engine),
    };
  });
  storage[PRESETS_STORAGE_KEY] = JSON.stringify({ version: 1, items: presetItems });

  for (const capability of ["detect", "ocr", "tts", "dictionary"] as const) {
    const list = channels[capability];
    if (!Array.isArray(list)) malformed();
    const order: string[] = [];
    const records: Record<string, StoredChannel> = {};
    for (const item of list) {
      if (!isRecord(item) || typeof item.id !== "string") malformed();
      order.push(item.id);
      records[item.id] = storedChannelFrom(item);
    }
    storage[CHANNEL_STORAGE_KEYS[capability]] = serializeChannelCollection({
      version: 1,
      order,
      channels: records,
    });
  }

  const quick = translation.quick;
  const image = translation.image;
  const document = translation.document;
  if (!isRecord(quick) || !isRecord(image) || !isRecord(document)) malformed();
  if (!Array.isArray(quick.cards)) malformed();
  const quickRecords = quick.cards.map((card) => {
    if (!isRecord(card)) malformed();
    return {
      id: card.id as string,
      presetId: card.presetId as string,
      templateId: card.templateId as string | null,
      collapsed: false,
    };
  });
  storage[QUICK_TRANSLATE_PREFERENCES_KEY] = encodeQuickTranslatePreferences({
    version: 1,
    doubleCopyEnabled: false,
    autoTranslate: quick.autoTranslate as boolean,
    markdownEnabled: quick.markdownEnabled as boolean,
    sourceLanguage: quick.sourceLanguage as never,
    targetLanguage: quick.targetLanguage as never,
    cards: quickRecords,
  });
  storage[IMAGE_PREFERENCES_STORAGE_KEY] = encodeImagePreferences({
    presetId: image.presetId as string | null,
    sourceLanguage: image.sourceLanguage as never,
    targetLanguage: image.targetLanguage as never,
  });
  storage[DOCUMENT_PREFERENCES_STORAGE_KEY] = encodeDocumentPreferences({
    presetId: document.presetId as string | null,
    route: document.route as never,
    sourceLanguage: document.sourceLanguage as never,
    targetLanguage: document.targetLanguage as never,
  });
  return storage;
}

function storageReader(storage: Record<string, string>): ConfigurationReader {
  return { getItem: async (key) => storage[key] ?? null };
}

/**
 * Reconstructs every portable section through stage A's strict readers. Input that is not
 * byte-for-byte equivalent after that validated round trip is rejected: the readers never
 * silently repair an inbound document.
 */
export async function validateConfiguration(
  raw: unknown,
  registry: IntegrationRegistry,
): Promise<ConfigurationResult<ConfigurationV1>> {
  if (!isRecord(raw)) return configurationFailure("snapshot", "malformed");
  let reader: ConfigurationReader;
  try {
    reader = storageReader(storageForConfiguration(raw));
  } catch {
    return configurationFailure("snapshot", "malformed");
  }
  try {
    const general = await readGeneralSettings(reader);
    if (!general.ok) return general;
    const presets = await readPresetConfiguration(reader);
    if (!presets.ok) return presets;
    const channels = await readChannelConfiguration(reader, registry);
    if (!channels.ok) return channels;
    const referenced = collectReferencedModelIds(presets.value, channels.value);
    const models = await readModelConfiguration(reader, referenced);
    if (!models.ok) return models;
    const translation = await readTranslationPreferences(reader);
    if (!translation.ok) return translation;
    const pruned = pruneStaleTranslationChoices(presets.value, translation.value);
    const value: ConfigurationV1 = {
      version: 1,
      general: general.value,
      models: models.value,
      presets: presets.value,
      channels: channels.value,
      translation: pruned,
    };
    const rootKeys = Object.keys(raw).sort().join(",");
    if (rootKeys !== "channels,general,models,presets,translation,version") {
      return configurationFailure("snapshot", "malformed");
    }
    if (!equalJson(general.value, raw.general)) return configurationFailure("general", "malformed");
    if (!equalJson(presets.value, raw.presets)) return configurationFailure("presets", "malformed");
    if (!equalJson(channels.value, raw.channels))
      return configurationFailure("channels", "malformed");
    if (!equalJson(models.value, raw.models)) return configurationFailure("models", "malformed");
    if (!equalJson(pruned, raw.translation))
      return configurationFailure("translation", "malformed");
    return { ok: true, value };
  } catch {
    return configurationFailure("snapshot", "malformed");
  }
}

/** Encodes the single v1 configuration document with two-space indentation and a final newline. */
export function encodePayload(
  configuration: ConfigurationV1,
  credentials?: PortableCredential[],
  history?: readonly HistorySnapshot[],
): string {
  const payload: Record<string, unknown> = {
    format: "langnext.config",
    version: 1,
    configuration,
  };
  if (credentials !== undefined) payload.credentials = credentials;
  if (history !== undefined && history.length > 0) payload.history = history;
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Decodes strict JSON text for the container selected by the caller. */
export async function decodePayload(
  text: string,
  mode: ConfigurationPayloadMode,
  registry: IntegrationRegistry,
  options: { allowHistory?: boolean } = {},
): Promise<ConfigurationPayloadResult> {
  try {
    ConfigurationJsonNative.validateStrictJson(text);
  } catch {
    return configurationFailure("snapshot", "malformed");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return configurationFailure("snapshot", "malformed");
  }
  if (!isRecord(parsed)) return configurationFailure("snapshot", "malformed");
  if (parsed.format !== "langnext.config")
    return configurationFailure("snapshot", "unsupported_kind");
  if (parsed.version !== 1) {
    return configurationFailure(
      "snapshot",
      typeof parsed.version === "number" ? "unsupported_version" : "malformed",
    );
  }
  const encrypted = mode === "encrypted";
  const hasCredentials = Object.prototype.hasOwnProperty.call(parsed, "credentials");
  const hasHistory = Object.prototype.hasOwnProperty.call(parsed, "history");
  if (!encrypted && hasCredentials) {
    return configurationFailure("snapshot", "malformed");
  }
  if (hasHistory && (!encrypted || options.allowHistory !== true)) {
    return configurationFailure("snapshot", "malformed");
  }
  const allowedKeys = ["configuration", "format", "version"];
  if (hasCredentials) allowedKeys.push("credentials");
  if (hasHistory) allowedKeys.push("history");
  const keys = Object.keys(parsed).sort().join(",");
  if (keys !== allowedKeys.sort().join(",")) {
    return configurationFailure("snapshot", "malformed");
  }
  if (hasCredentials && !Array.isArray(parsed.credentials)) {
    return configurationFailure("snapshot", "malformed");
  }
  const configuration = await validateConfiguration(parsed.configuration, registry);
  if (!configuration.ok) return configuration;
  let credentials: PortableCredential[] | undefined;
  if (hasCredentials) {
    const checked = parsePortableCredentials(parsed.credentials, configuration.value, registry);
    if (!checked.ok) return checked;
    credentials = checked.value;
  }
  let history: HistorySnapshot[] | undefined;
  if (hasHistory) {
    try {
      const checked = validateQuickHistorySnapshots(parsed.history);
      if (new TextEncoder().encode(JSON.stringify(checked)).byteLength > QUICK_HISTORY_MAX_BYTES) {
        return configurationFailure("snapshot", "malformed");
      }
      history = checked;
    } catch {
      return configurationFailure("snapshot", "malformed");
    }
  }
  return {
    ok: true,
    value: {
      configuration: configuration.value,
      ...(credentials === undefined ? {} : { credentials }),
      ...(history === undefined ? {} : { history }),
    },
  };
}
