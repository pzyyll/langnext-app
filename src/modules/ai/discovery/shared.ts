import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../contracts/errors";
import type { RemoteModelRecord } from "../contracts/model";

/** Trims trailing slashes from an endpoint root before appending discovery paths. */
export function normalizeDiscoveryRoot(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/** Trims a transient credential, treating whitespace-only strings as absent. */
export function normalizeDiscoveryCredential(credential: string | null | undefined): string | null {
  const token = credential?.trim();
  return token ? token : null;
}

/** Adds an `Authorization: Bearer` header when a credential is present. */
export function withBearer(
  headers: Record<string, string>,
  credential: string | null,
): Record<string, string> {
  const token = normalizeDiscoveryCredential(credential);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/** Truncates a positive finite number; anything else is treated as unknown. */
export function normalizePositiveInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.trunc(value);
  return rounded > 0 ? rounded : null;
}

/** Decodes one OpenAI/Anthropic-style `{ data: [...] }` catalog page. */
export function decodeOpenAICatalogPage(payload: Record<string, unknown>): RemoteModelRecord[] {
  if (!Array.isArray(payload.data)) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingModels"));
  }

  const records: RemoteModelRecord[] = [];
  for (const raw of payload.data) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const modelKey = typeof item.id === "string" ? item.id.trim() : "";
    if (!modelKey) continue;
    const displayName =
      typeof item.display_name === "string" && item.display_name.trim()
        ? item.display_name.trim()
        : null;
    records.push({
      modelKey,
      displayName,
      contextLimit: normalizePositiveInt(item.context_window ?? item.context_length),
      maxTokens: normalizePositiveInt(item.max_tokens ?? item.max_output_tokens),
      capabilities: null,
    });
  }
  return records;
}

/** Deduplicates discovered remote models by `modelKey`, keeping the first occurrence. */
export function dedupeRemoteModels(records: readonly RemoteModelRecord[]): RemoteModelRecord[] {
  const unique = new Map<string, RemoteModelRecord>();
  for (const record of records) {
    if (!unique.has(record.modelKey)) {
      unique.set(record.modelKey, record);
    }
  }
  return Array.from(unique.values());
}
