import type { IntegrationRegistry } from "../../framework/integrations/registry";
import type { HistorySnapshot } from "langnext-native";
import {
  CONFIGURATION_FILE_ENCODED_LIMIT,
  CONFIGURATION_FILE_PLAINTEXT_LIMIT,
  ConfigurationCryptoError,
  openFile,
  sealFile,
  type ConfigurationCryptoErrorCode,
} from "../../platform/configuration-crypto";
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
  | "read_failed"
  | "password_required"
  | ConfigurationCryptoErrorCode;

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

function cryptoError(error: unknown): ConfigurationFileError {
  if (error instanceof ConfigurationCryptoError) {
    return new ConfigurationFileError(error.code as ConfigurationFileErrorCode);
  }
  return new ConfigurationFileError("failed");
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

function suggestedName(format: "json" | "langnext", base?: string): string {
  const raw = (base ?? "langnext-configuration").trim() || "langnext-configuration";
  const stem = raw.replace(/\.(json|langnext)$/i, "");
  return `${stem}.${format}`;
}

export interface ExportConfigurationOptions {
  reader: ConfigurationReader;
  registry: IntegrationRegistry;
  /** Explicit opt-in: credentials are read and included only when true, and then encryption is required. */
  includeCredentials: boolean;
  /** Also package every retained Quick Translate action; combined backups are always encrypted. */
  includeHistory?: boolean;
  /** Private source for all history actions; defaults to the local Quick Translate history. */
  readHistory?: () => Promise<readonly HistorySnapshot[]>;
  /** Supplying a non-empty password forces an encrypted `.langnext` export. */
  password?: string;
  suggestedName?: string;
  ports?: ConfigurationFilePorts;
}

export interface ExportedConfiguration {
  format: "json" | "langnext";
}

/**
 * Validates the current snapshot (and only opt-in credentials), then publishes one new file.
 * JSON is the default; credentials or a password select the encrypted file after validation.
 * Nothing is written when validation, sealing, the dialog or the no-overwrite check fails.
 */
export async function exportConfiguration(
  options: ExportConfigurationOptions,
): Promise<ExportedConfiguration> {
  const ports = options.ports ?? configurationFilePorts;
  if (
    (options.includeCredentials || options.includeHistory === true) &&
    (options.password === undefined || options.password.length === 0)
  ) {
    throw new ConfigurationFileError("password_required");
  }
  const snapshot = await readConfigurationForExport(
    options.reader,
    options.registry,
    options.includeCredentials,
  );
  if (!snapshot.ok) throw new ConfigurationFileError(snapshot.issue.code, snapshot.issue.section);

  const encrypted =
    options.includeCredentials ||
    options.includeHistory === true ||
    (options.password !== undefined && options.password.length > 0);
  const mode = encrypted ? ("encrypted" as const) : ("plain" as const);
  let history: HistorySnapshot[] | undefined;
  if (options.includeHistory === true) {
    const readHistory = options.readHistory ?? readAllQuickHistory;
    const entries = await readHistory();
    history = entries.length === 0 ? undefined : validateQuickHistorySnapshots(entries);
  }
  const text = encodePayload(
    snapshot.value.configuration,
    encrypted ? snapshot.value.credentials : undefined,
    history,
  );
  const validated = await decodePayload(text, mode, options.registry, { allowHistory: true });
  if (!validated.ok)
    throw new ConfigurationFileError(validated.issue.code, validated.issue.section);

  let bytes: Uint8Array;
  if (encrypted) {
    const plaintext = encoder.encode(text);
    if (plaintext.byteLength > CONFIGURATION_FILE_PLAINTEXT_LIMIT) {
      throw new ConfigurationFileError("too_large");
    }
    let sealed: string;
    try {
      sealed = await sealFile("file", options.password!, plaintext);
    } catch (error) {
      throw cryptoError(error);
    }
    bytes = encoder.encode(sealed);
  } else {
    bytes = encoder.encode(text);
  }
  const format = encrypted ? ("langnext" as const) : ("json" as const);
  const saved = await ports.save(format, suggestedName(format, options.suggestedName), bytes);
  if (saved.status !== "saved") throw saveStatusError(saved.status);
  return { format };
}

export interface InspectConfigurationOptions {
  registry: IntegrationRegistry;
  /** Required only for a `.langnext` file; a `.json` file never reads or needs it. */
  password?: string;
  ports?: ConfigurationFilePorts;
}

export interface InspectedConfiguration {
  format: "json" | "langnext";
  payload: ConfigurationPayload;
}

export interface PickedConfigurationFile {
  name: string;
  bytes: Uint8Array;
  /** `.langnext` is sealed; plain `.json` carries only portable configuration. */
  encrypted: boolean;
}

/**
 * Picks one configuration or backup file and validates only its name, container kind and
 * bounded size. Bytes stay in memory until the caller supplies a password and inspects it.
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
  const encrypted = lower.endsWith(".langnext");
  if (!encrypted && !lower.endsWith(".json")) throw new ConfigurationFileError("unsupported");
  if (
    bytes.byteLength >
    (encrypted ? CONFIGURATION_FILE_ENCODED_LIMIT : CONFIGURATION_FILE_PLAINTEXT_LIMIT)
  ) {
    throw new ConfigurationFileError("too_large");
  }
  return { name, bytes, encrypted };
}

/**
 * Inspects a previously picked file without touching live stores. The extension selects the
 * expected container; sealed backups open only with the caller-selected password and are
 * decoded only after authentication succeeds.
 */
export async function inspectPickedConfigurationFile(options: {
  source: PickedConfigurationFile;
  registry: IntegrationRegistry;
  password?: string;
}): Promise<InspectedConfiguration> {
  const { source } = options;
  if (
    source.name.length === 0 ||
    source.name.includes("/") ||
    source.name.includes("\\") ||
    (!source.encrypted && !source.name.toLowerCase().endsWith(".json"))
  ) {
    throw new ConfigurationFileError("unsupported");
  }
  if (
    source.bytes.byteLength >
    (source.encrypted ? CONFIGURATION_FILE_ENCODED_LIMIT : CONFIGURATION_FILE_PLAINTEXT_LIMIT)
  ) {
    throw new ConfigurationFileError("too_large");
  }
  const text = decodeUtf8(source.bytes);
  if (!source.encrypted) {
    const decoded = await decodePayload(text, "plain", options.registry, { allowHistory: true });
    if (!decoded.ok) throw new ConfigurationFileError(decoded.issue.code, decoded.issue.section);
    return { format: "json", payload: decoded.value };
  }
  if (options.password === undefined || options.password.length === 0) {
    throw new ConfigurationFileError("password_required");
  }
  let plain: Uint8Array;
  try {
    plain = await openFile("file", options.password, text);
  } catch (error) {
    throw cryptoError(error);
  }
  const decoded = await decodePayload(decodeUtf8(plain), "encrypted", options.registry, {
    allowHistory: true,
  });
  if (!decoded.ok) throw new ConfigurationFileError(decoded.issue.code, decoded.issue.section);
  return { format: "langnext", payload: decoded.value };
}

/**
 * Picks one configuration or backup file and inspects it without touching live stores.
 * Callers that show the chosen file before asking for its password use the two-step helpers.
 */
export async function inspectFile(
  options: InspectConfigurationOptions,
): Promise<InspectedConfiguration> {
  const source = await pickConfigurationFile(options.ports);
  return inspectPickedConfigurationFile({
    source,
    registry: options.registry,
    password: options.password,
  });
}
