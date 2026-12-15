import { ConfigurationFilesNative } from "langnext-native";
import type { ConfigurationFileReadResult, ConfigurationFileSaveResult } from "langnext-native";

/** Picker kind chosen by the command before it reads the file. */
export type ConfigurationPickKind = "configuration" | "history";
/** The exact save format selected before encryption or plaintext publication. */
export type ConfigurationSaveKind = "json" | "langnext" | "history";

export interface ConfigurationFilePorts {
  pick(kind: ConfigurationPickKind): Promise<ConfigurationFileReadResult>;
  save(
    kind: ConfigurationSaveKind,
    suggestedName: string,
    bytes: Uint8Array,
  ): Promise<ConfigurationFileSaveResult>;
}

/** Native dialogs keep the chosen path inside the picker operation. */
export const configurationFilePorts: ConfigurationFilePorts = {
  pick: (kind) => ConfigurationFilesNative.pickConfigurationFile(kind),
  save: (kind, suggestedName, bytes) =>
    ConfigurationFilesNative.saveConfigurationFile(kind, suggestedName, bytes),
};
