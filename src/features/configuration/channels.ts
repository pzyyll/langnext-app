import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  parseChannelCollection,
  type StoredChannel,
} from "../../framework/integrations/channel-collection";
import type { IntegrationRegistry } from "../../framework/integrations/registry";
import { DICTIONARY_CHANNELS_STORAGE_KEY } from "../dictionary/store";
import { DETECT_COLLECTION_STORAGE_KEY } from "../language-detection/store";
import { OCR_CHANNELS_STORAGE_KEY } from "../ocr/store";
import { TTS_CHANNELS_STORAGE_KEY } from "../tts/store";
import type { ConfigurationReader, ConfigurationResult } from "./result";
import { configurationFailure, readConfigurationItem } from "./result";

const SECTION = "channels" as const;

type ChannelCapability = "detect" | "ocr" | "tts" | "dictionary";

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
  const items: PortableChannel[] = [];
  for (const id of record.order) {
    const definition = registry.findCapability(capability, id);
    if (definition === null) return configurationFailure(SECTION, "unsupported_kind");
    if (definition.portability.kind === "local-only") continue;
    const stored: StoredChannel = record.channels[id]!;
    if (!stored.configured) {
      items.push({ id, enabled: false, config: null });
      continue;
    }
    const config = definition.config.parse(stored.config);
    if (config === null || config === undefined) return configurationFailure(SECTION, "malformed");
    const projected = definition.portability.project(config, stored.config);
    if (projected === null) return configurationFailure(SECTION, "malformed");
    items.push({ id, enabled: stored.enabled, config: projected });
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
