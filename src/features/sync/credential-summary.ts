import { sha256Hex } from "../../platform/configuration-crypto";
import type { PortableCredential } from "../configuration/credentials";
import type { ConfigurationV1 } from "../configuration/snapshot";

/** One owner/destination binding. Only a hash of the credential value is stored. */
export interface SyncCredentialSummaryEntry {
  owner: string;
  destination: string;
  digest: string;
}

export type SyncCredentialSummary = SyncCredentialSummaryEntry[];

export interface SyncCredentialSummaryChanges {
  additions: number;
  replacements: number;
  removals: number;
  missing: number;
  destinations: string[];
}

export function credentialSummaryOwner(credential: PortableCredential): string {
  if (credential.kind === "provider") return `provider:${credential.id}`;
  if (credential.kind === "preset") return `preset:${credential.id}:${credential.engine}`;
  return `channel:${credential.capability}:${credential.id}`;
}

function destinationMaterial(
  configuration: ConfigurationV1,
  credential: PortableCredential,
): string {
  if (credential.kind === "provider") {
    const provider = configuration.models.providers.find((item) => item.id === credential.id);
    const routing = configuration.models.items
      .filter((model) => model.providerId === credential.id)
      .map((model) =>
        [model.id, model.modelKey, model.apiOverride ?? provider?.defaultApi ?? ""].join("\u0000"),
      )
      .sort()
      .join("\u0001");
    return JSON.stringify([
      "provider",
      provider?.presetId ?? "",
      provider?.defaultApi ?? "",
      provider?.baseUrl ?? "",
      routing,
    ]);
  }
  if (credential.kind === "preset") {
    const preset = configuration.presets.items.find((item) => item.id === credential.id);
    const endpoint = preset?.engine.kind === "deeplx" ? preset.engine.endpointUrl : "";
    return JSON.stringify(["preset", credential.engine, endpoint]);
  }
  const channel = configuration.channels[credential.capability].find(
    (item) => item.id === credential.id,
  );
  return JSON.stringify(["channel", credential.capability, channel?.config ?? null]);
}

export async function buildCredentialSummary(
  configuration: ConfigurationV1,
  credentials: readonly PortableCredential[],
): Promise<SyncCredentialSummary> {
  const entries: SyncCredentialSummaryEntry[] = [];
  for (const credential of credentials) {
    entries.push({
      owner: credentialSummaryOwner(credential),
      destination: await sha256Hex(destinationMaterial(configuration, credential)),
      digest: await sha256Hex(JSON.stringify(credential)),
    });
  }
  entries.sort((left, right) => left.owner.localeCompare(right.owner));
  return entries;
}

export function sameCredentialSummary(
  left: readonly SyncCredentialSummaryEntry[] | null | undefined,
  right: readonly SyncCredentialSummaryEntry[] | null | undefined,
): boolean {
  return JSON.stringify(left ?? []) === JSON.stringify(right ?? []);
}

export function credentialSummaryChanges(
  baseline: readonly SyncCredentialSummaryEntry[] | null | undefined,
  current: readonly SyncCredentialSummaryEntry[],
): SyncCredentialSummaryChanges {
  const before = new Map((baseline ?? []).map((entry) => [entry.owner, entry]));
  const after = new Map(current.map((entry) => [entry.owner, entry]));
  const changes: SyncCredentialSummaryChanges = {
    additions: 0,
    replacements: 0,
    removals: 0,
    missing: 0,
    destinations: [],
  };
  for (const [owner, entry] of after) {
    const old = before.get(owner);
    if (old === undefined) {
      changes.additions += 1;
      changes.destinations.push(owner);
    } else if (old.destination !== entry.destination || old.digest !== entry.digest) {
      changes.replacements += 1;
      changes.destinations.push(owner);
    }
  }
  for (const owner of before.keys()) {
    if (!after.has(owner)) {
      changes.removals += 1;
      changes.destinations.push(owner);
    }
  }
  changes.destinations.sort();
  return changes;
}
