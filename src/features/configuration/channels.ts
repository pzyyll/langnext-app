import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  parseChannelCollection,
  type StoredChannel,
} from "../../framework/integrations/channel-collection";
import { parseStrictAiModelChain } from "../../framework/integrations/model-chain";
import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../dictionary/store";
import { DETECT_COLLECTION_STORAGE_KEY } from "../language-detection/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../ocr/store";
import { TTS_CHANNELS_STORAGE_KEY } from "../tts/store";
import type { ConfigurationReader, ConfigurationResult } from "./result";
import { configurationFailure, readConfigurationItem } from "./result";

const SECTION = "channels" as const;

type ChannelCapability = "detect" | "ocr" | "tts" | "dictionary";

type ChannelProjectionKind =
  | "chain"
  | "operation"
  | "region"
  | "voice"
  | "voice-id"
  | "google-tts-preferences"
  | "dictionary-api"
  | "empty";

export interface PortableChainConfig {
  modelIds: string[];
  thinkingLevelsByModelId?: Record<string, ModelThinkingLevel>;
}

export interface PortableChannel {
  id: string;
  enabled: boolean;
  config: unknown;
}

export interface ChannelConfiguration {
  detect: PortableChannel[];
  ocr: PortableChannel[];
  tts: PortableChannel[];
  dictionary: PortableChannel[];
}

const STORAGE_KEYS: Record<ChannelCapability, string> = {
  detect: DETECT_COLLECTION_STORAGE_KEY,
  ocr: OCR_CHANNELS_STORAGE_KEY,
  tts: TTS_CHANNELS_STORAGE_KEY,
  dictionary: DICTIONARY_CHANNELS_STORAGE_KEY,
};

/** Exact portable schema for each known channel; anything else fails capture. */
const PORTABLE_CHANNELS: Record<ChannelCapability, Record<string, ChannelProjectionKind>> = {
  detect: { ai: "chain", google: "empty", "google-cloud": "empty" },
  ocr: { ai: "chain", baidu: "operation", "google-cloud": "empty" },
  tts: {
    azure: "region",
    "google-cloud": "google-tts-preferences",
    deepseek: "voice",
    doubao: "voice-id",
  },
  dictionary: { ai: "chain", "dictionary-api": "dictionary-api" },
};

/** Device-only channels that are excluded before their payloads are inspected. */
const LOCAL_ONLY_CHANNELS: Record<ChannelCapability, ReadonlySet<string>> = {
  detect: new Set(),
  ocr: new Set(["paddle"]),
  tts: new Set(),
  dictionary: new Set(["local"]),
};

type Validation<T> = { ok: true; value: T } | { ok: false };

function invalid<T>(): Validation<T> {
  return { ok: false };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function projectConfiguredChannel(
  kind: ChannelProjectionKind,
  rawConfig: unknown,
  parse: (raw: unknown) => unknown,
): Validation<unknown> {
  if (kind === "chain") {
    const chain = parseStrictAiModelChain(rawConfig);
    if (!chain.ok) return invalid();
    if (parse(rawConfig) === null) return invalid();
    return { ok: true, value: chain.value };
  }
  const parsed = parse(rawConfig);
  if (parsed === null || parsed === undefined) return invalid();
  if (kind === "empty") return { ok: true, value: {} };
  if (!isPlainObject(parsed)) return invalid();

  if (kind === "operation") {
    const operation = parsed.operation;
    if (typeof operation !== "string") return invalid();
    return { ok: true, value: { operation } };
  }
  if (kind === "region") {
    const region = parsed.region;
    if (typeof region !== "string") return invalid();
    return { ok: true, value: { region } };
  }
  if (kind === "voice") {
    const voice = parsed.voice;
    if (typeof voice !== "string") return invalid();
    return { ok: true, value: { voice } };
  }
  if (kind === "voice-id") {
    const voiceId = parsed.voiceId;
    if (typeof voiceId !== "string") return invalid();
    return { ok: true, value: { voiceId } };
  }
  if (kind === "dictionary-api") {
    const api = parsed.api;
    const baseUrl = parsed.baseUrl;
    if (typeof api !== "string" || typeof baseUrl !== "string") return invalid();
    return { ok: true, value: { api, baseUrl } };
  }

  const preferences = parsed.preferences;
  if (!isPlainObject(preferences)) return invalid();
  const { voiceTier, voiceGender, voiceOverrides, speakingRate, pitch } = preferences;
  if (
    typeof voiceTier !== "string" ||
    typeof voiceGender !== "string" ||
    !isPlainObject(voiceOverrides) ||
    typeof speakingRate !== "number" ||
    typeof pitch !== "number"
  ) {
    return invalid();
  }
  const sortedOverrides: Record<string, string> = {};
  for (const language of Object.keys(voiceOverrides).sort(compareCodeUnits)) {
    const voice = voiceOverrides[language];
    if (typeof voice !== "string") return invalid();
    sortedOverrides[language] = voice;
  }
  return {
    ok: true,
    value: {
      preferences: {
        voiceTier,
        voiceGender,
        voiceOverrides: sortedOverrides,
        speakingRate,
        pitch,
      },
    },
  };
}

async function readCapabilityChannels(
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
  capability: ChannelCapability,
): Promise<ConfigurationResult<PortableChannel[]>> {
  const read = await readConfigurationItem(reader, STORAGE_KEYS[capability], SECTION);
  if (!read.ok) return read;
  if (read.value === null) return { ok: true, value: [] };
  const parsed = parseChannelCollection(read.value);
  if (!parsed.ok) {
    return configurationFailure(
      SECTION,
      parsed.key === "storage_unsupported_version" ? "unsupported_version" : "malformed",
    );
  }

  const record = parsed.record;
  const localOnly = LOCAL_ONLY_CHANNELS[capability];
  const portable = PORTABLE_CHANNELS[capability];
  const items: PortableChannel[] = [];
  for (const id of record.order) {
    if (localOnly.has(id)) continue;
    const kind = portable[id];
    if (kind === undefined) return configurationFailure(SECTION, "unsupported_kind");
    const definition = registry.findCapability(capability, id);
    if (definition === null) return configurationFailure(SECTION, "unsupported_kind");
    const stored: StoredChannel = record.channels[id]!;
    if (!stored.configured) {
      items.push({ id, enabled: false, config: null });
      continue;
    }
    const projected = projectConfiguredChannel(kind, stored.config, (raw) =>
      definition.config.parse(raw),
    );
    if (!projected.ok) return configurationFailure(SECTION, "malformed");
    items.push({ id, enabled: stored.enabled, config: projected.value });
  }
  return { ok: true, value: items };
}

export async function readChannelConfiguration(
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
): Promise<ConfigurationResult<ChannelConfiguration>> {
  const detect = await readCapabilityChannels(reader, registry, "detect");
  if (!detect.ok) return detect;
  const ocr = await readCapabilityChannels(reader, registry, "ocr");
  if (!ocr.ok) return ocr;
  const tts = await readCapabilityChannels(reader, registry, "tts");
  if (!tts.ok) return tts;
  const dictionary = await readCapabilityChannels(reader, registry, "dictionary");
  if (!dictionary.ok) return dictionary;
  return {
    ok: true,
    value: { detect: detect.value, ocr: ocr.value, tts: tts.value, dictionary: dictionary.value },
  };
}
