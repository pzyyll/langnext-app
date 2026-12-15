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

/** Accepts both native Uint8Array bytes and cloned array-shaped native stub results. */
export function asConfigurationBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) {
    if (!raw.every((value): value is number => typeof value === "number")) return null;
    return Uint8Array.from(raw);
  }
  if (typeof raw === "object" && raw !== null) {
    const record = raw as Record<string, unknown>;
    const collected: number[] = [];
    for (let index = 0; Object.hasOwn(record, String(index)); index += 1) {
      const value = record[String(index)];
      if (typeof value !== "number") return null;
      collected.push(value);
    }
    if (collected.length > 0 || Object.keys(record).length === 0) return Uint8Array.from(collected);
  }
  return null;
}
