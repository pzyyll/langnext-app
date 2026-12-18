import type { IntegrationRegistry } from "../../framework/integrations/registry";
import type { HistorySnapshot } from "langnext-native";
import { CONFIGURATION_FILE_PLAINTEXT_LIMIT } from "../../platform/configuration-crypto";
import {
  asConfigurationBytes,
  configurationFilePorts,
  type ConfigurationFilePorts,
} from "../../platform/configuration-files";
import { readConfigurationForExport } from "./credentials";
import { decodePayload, encodePayload, type ConfigurationPayload } from "./payload";
import type { ConfigurationReader } from "./result";
import { readAllQuickHistory } from "../quick-translate/history";
import { validateQuickHistorySnapshots } from "../quick-translate/history-transfer";

export type ConfigurationFileErrorCode =
  | "cancelled"
  | "exists"
  | "too_large"
  | "unsupported"
  | "empty"
  | "failed"
  | "malformed"
  | "unsupported_version"
  | "unsupported_kind"
  | "unsafe_endpoint"
  | "broken_reference"
  | "busy"
  | "read_failed";

export class ConfigurationFileError extends Error {
  readonly code: ConfigurationFileErrorCode;
  readonly section?: string;

  constructor(code: ConfigurationFileErrorCode, section?: string) {
    super(section === undefined ? code : `${section}: ${code}`);
    this.name = "ConfigurationFileError";
    this.code = code;
    if (section !== undefined) this.section = section;
  }
}

function readStatusError(status: string): ConfigurationFileError {
  if (status === "cancelled") return new ConfigurationFileError("cancelled");
  if (status === "tooLarge") return new ConfigurationFileError("too_large");
  if (status === "empty") return new ConfigurationFileError("empty");
  if (status === "unsupported") return new ConfigurationFileError("unsupported");
  return new ConfigurationFileError("failed");
}

function saveStatusError(status: string): ConfigurationFileError {
  if (status === "cancelled") return new ConfigurationFileError("cancelled");
  if (status === "exists") return new ConfigurationFileError("exists");
  if (status === "tooLarge") return new ConfigurationFileError("too_large");
  if (status === "unsupported") return new ConfigurationFileError("unsupported");
  return new ConfigurationFileError("failed");
}

const encoder = new TextEncoder();

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ConfigurationFileError("malformed");
  }
}

function suggestedName(base?: string): string {
  const raw = (base ?? "langnext-configuration").trim() || "langnext-configuration";
  return `${raw.replace(/\.json$/i, "")}.json`;
}

export interface ExportConfigurationOptions {
  reader: ConfigurationReader;
  registry: IntegrationRegistry;
  /** Explicit opt-in: credentials are read and included only when true, and then encryption is required. */
  includeCredentials: boolean;
  /** Also package every retained Quick Translate action. */
  includeHistory?: boolean;
  /** Private source for all history actions; defaults to the local Quick Translate history. */
  readHistory?: () => Promise<readonly HistorySnapshot[]>;
  suggestedName?: string;
  ports?: ConfigurationFilePorts;
}

export interface ExportedConfiguration {
  format: "json";
}

/**
 * Validates the current snapshot (and only opt-in credentials), then publishes one plain JSON
 * file. Nothing is written when validation, the dialog or the no-overwrite check fails.
 */
export async function exportConfiguration(
  options: ExportConfigurationOptions,
): Promise<ExportedConfiguration> {
  const ports = options.ports ?? configurationFilePorts;
  const snapshot = await readConfigurationForExport(
    options.reader,
    options.registry,
    options.includeCredentials,
  );
  if (!snapshot.ok) throw new ConfigurationFileError(snapshot.issue.code, snapshot.issue.section);

  let history: HistorySnapshot[] | undefined;
  if (options.includeHistory === true) {
    const readHistory = options.readHistory ?? readAllQuickHistory;
    const entries = await readHistory();
    history = entries.length === 0 ? undefined : validateQuickHistorySnapshots(entries);
  }
  const text = encodePayload(snapshot.value.configuration, snapshot.value.credentials, history);
  const validated = await decodePayload(text, options.registry, { allowHistory: true });
  if (!validated.ok)
    throw new ConfigurationFileError(validated.issue.code, validated.issue.section);

  const bytes = encoder.encode(text);
  if (bytes.byteLength > CONFIGURATION_FILE_PLAINTEXT_LIMIT) {
    throw new ConfigurationFileError("too_large");
  }
  const saved = await ports.save("json", suggestedName(options.suggestedName), bytes);
  if (saved.status !== "saved") throw saveStatusError(saved.status);
  return { format: "json" };
}

export interface InspectConfigurationOptions {
  registry: IntegrationRegistry;
  ports?: ConfigurationFilePorts;
}

export interface InspectedConfiguration {
  format: "json";
  payload: ConfigurationPayload;
}

export interface PickedConfigurationFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * Picks one JSON configuration or backup file and validates only its name and bounded size.
 * Bytes stay in memory until the caller inspects them.
 */
export async function pickConfigurationFile(
  ports: ConfigurationFilePorts = configurationFilePorts,
): Promise<PickedConfigurationFile> {
  const picked = await ports.pick("configuration");
  if (picked.status !== "read") throw readStatusError(picked.status);
  const name = picked.name ?? "";
  const bytes = asConfigurationBytes(picked.bytes);
  if (bytes === null) throw new ConfigurationFileError("failed");
  const lower = name.toLowerCase();
  if (name.length === 0 || name.includes("/") || name.includes("\\")) {
    throw new ConfigurationFileError("unsupported");
  }
  if (!lower.endsWith(".json")) throw new ConfigurationFileError("unsupported");
  if (bytes.byteLength > CONFIGURATION_FILE_PLAINTEXT_LIMIT) {
    throw new ConfigurationFileError("too_large");
  }
  return { name, bytes };
}

/**
 * Inspects a previously picked JSON backup without touching live stores.
 */
export async function inspectPickedConfigurationFile(options: {
  source: PickedConfigurationFile;
  registry: IntegrationRegistry;
}): Promise<InspectedConfiguration> {
  const { source } = options;
  if (
    source.name.length === 0 ||
    source.name.includes("/") ||
    source.name.includes("\\") ||
    !source.name.toLowerCase().endsWith(".json")
  ) {
    throw new ConfigurationFileError("unsupported");
  }
  if (source.bytes.byteLength > CONFIGURATION_FILE_PLAINTEXT_LIMIT) {
    throw new ConfigurationFileError("too_large");
  }
  const text = decodeUtf8(source.bytes);
  const decoded = await decodePayload(text, options.registry, { allowHistory: true });
  if (!decoded.ok) throw new ConfigurationFileError(decoded.issue.code, decoded.issue.section);
  return { format: "json", payload: decoded.value };
}

/**
 * Picks one configuration or backup file and inspects it without touching live stores.
 */
export async function inspectFile(
  options: InspectConfigurationOptions,
): Promise<InspectedConfiguration> {
  const source = await pickConfigurationFile(options.ports);
  return inspectPickedConfigurationFile({
    source,
    registry: options.registry,
  });
}
