/** Shared result types for strict, read-only configuration capture. */

export type ConfigurationSection = "general" | "models" | "presets" | "channels" | "translation";

export type ConfigurationIssueSection = ConfigurationSection | "snapshot";

export type ConfigurationIssueCode =
  | "read_failed"
  | "malformed"
  | "unsupported_version"
  | "unsupported_kind"
  | "unsafe_endpoint"
  | "broken_reference"
  | "busy";

export interface ConfigurationIssue {
  section: ConfigurationIssueSection;
  code: ConfigurationIssueCode;
}

export interface ConfigurationIssueResult {
  ok: false;
  issue: ConfigurationIssue;
}

export interface ConfigurationSuccess<T> {
  ok: true;
  value: T;
}

export type ConfigurationResult<T> = ConfigurationSuccess<T> | ConfigurationIssueResult;

/** The only storage surface a strict reader may use. */
export interface ConfigurationReader {
  getItem(key: string): Promise<string | null>;
}

export function configurationIssue(
  section: ConfigurationIssueSection,
  code: ConfigurationIssueCode,
): ConfigurationIssueResult {
  return { ok: false, issue: { section, code } };
}

export function configurationFailure<T>(
  section: ConfigurationIssueSection,
  code: ConfigurationIssueCode,
): ConfigurationResult<T> {
  return configurationIssue(section, code);
}

export type ConfigurationItemRead =
  | { ok: true; value: string | null }
  | ConfigurationIssueResult;

/** Reads one exact key, turning a thrown storage error into a fixed-code issue. */
export async function readConfigurationItem(
  reader: ConfigurationReader,
  key: string,
  section: ConfigurationIssueSection,
): Promise<ConfigurationItemRead> {
  try {
    return { ok: true, value: await reader.getItem(key) };
  } catch {
    return configurationIssue(section, "read_failed");
  }
}
