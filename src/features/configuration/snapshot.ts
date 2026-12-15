import type { IntegrationRegistry } from "../../framework/integrations/registry";
import {
  beginConfigurationRead,
  isConfigurationReadCurrent,
} from "../../framework/configuration-access";
import type { ModelConfiguration } from "../models/persistence";
import { readModelConfiguration } from "../models/persistence";
import type { PresetConfiguration } from "../presets/persistence";
import { readPresetConfiguration } from "../presets/persistence";
import type { ChannelConfiguration } from "./channels";
import { readChannelConfiguration } from "./channels";
import type { GeneralSettings } from "./general";
import { readGeneralSettings } from "./general";
import { collectReferencedModelIds, pruneStaleTranslationChoices } from "./references";
import type { ConfigurationReader, ConfigurationResult } from "./result";
import { configurationFailure } from "./result";
import type { TranslationPreferences } from "./translation";
import { readTranslationPreferences } from "./translation";

export interface ConfigurationV1 {
  version: 1;
  general: GeneralSettings;
  models: ModelConfiguration;
  presets: PresetConfiguration;
  channels: ChannelConfiguration;
  translation: TranslationPreferences;
}

/**
 * Reads the whole portable configuration graph strictly. The read order is general, presets,
 * channels, models, translation; the returned root is in declared field order with a fresh
 * value. Nothing here writes storage, contacts a network, or reads credentials.
 */
export async function readConfiguration(
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
): Promise<ConfigurationResult<ConfigurationV1>> {
  const token = beginConfigurationRead();
  if (token === null) return configurationFailure("snapshot", "busy");
  const result = await readConfigurationValue(reader, registry);
  if (!isConfigurationReadCurrent(token)) return configurationFailure("snapshot", "busy");
  return result;
}

export async function readConfigurationValue(
  reader: ConfigurationReader,
  registry: IntegrationRegistry,
): Promise<ConfigurationResult<ConfigurationV1>> {
  const general = await readGeneralSettings(reader);
  if (!general.ok) return general;
  const presets = await readPresetConfiguration(reader);
  if (!presets.ok) return presets;
  const channels = await readChannelConfiguration(reader, registry);
  if (!channels.ok) return channels;
  const referencedModelIds = collectReferencedModelIds(presets.value, channels.value);
  const models = await readModelConfiguration(reader, referencedModelIds);
  if (!models.ok) return models;
  const translation = await readTranslationPreferences(reader);
  if (!translation.ok) return translation;

  return {
    ok: true,
    value: {
      version: 1,
      general: general.value,
      models: models.value,
      presets: presets.value,
      channels: channels.value,
      translation: pruneStaleTranslationChoices(presets.value, translation.value),
    },
  };
}
