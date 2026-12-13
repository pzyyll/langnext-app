import { t } from "nsh/i18n";
import type { DiscoveryConnection, DiscoveryContext } from "../contracts/discovery";
import { ProviderProtocolError } from "../contracts/errors";
import type { RemoteModelRecord } from "../contracts/model";
import type { ResolvedRequestTarget } from "../contracts/protocol";
import {
  dedupeRemoteModels,
  normalizeDiscoveryCredential,
  normalizeDiscoveryRoot,
  normalizePositiveInt,
} from "./shared";

/** Catalog pages fetched at most, so a broken page token cannot loop forever. */
export const GEMINI_MAX_CATALOG_PAGES = 10;

/** Strips one trailing `/v1` or `/v1beta` so the version segment is added once. */
export function googleRoot(baseUrl: string): string {
  return normalizeDiscoveryRoot(baseUrl)
    .replace(/\/v1beta$/, "")
    .replace(/\/v1$/, "");
}

/** Builds the `GET /v1beta/models` target shared by Google GenerateContent and Interactions. */
export function googleCatalogTarget(
  connection: DiscoveryConnection,
  extras: Record<string, string> = {},
): ResolvedRequestTarget {
  const query = new URLSearchParams(extras);
  const path = `${googleRoot(connection.baseUrl)}/v1beta/models`;
  const token = normalizeDiscoveryCredential(connection.credential);
  if (token) query.set("key", token);
  const qs = query.toString();
  return {
    method: "GET",
    url: qs.length > 0 ? `${path}?${qs}` : path,
    headers: { Accept: "application/json" },
  };
}

function decodeGooglePage(payload: Record<string, unknown>): {
  models: RemoteModelRecord[];
  nextPageToken: string | null;
} {
  if (!Array.isArray(payload.models)) {
    throw new ProviderProtocolError("invalid_response", t("protocol.error.missingGeminiModels"));
  }

  const models: RemoteModelRecord[] = [];
  for (const raw of payload.models) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const rawName = typeof item.name === "string" ? item.name.trim() : "";
    const modelKey = rawName.replace(/^models\//, "");
    if (!modelKey) continue;
    const displayName =
      typeof item.displayName === "string" && item.displayName.trim()
        ? item.displayName.trim()
        : null;
    models.push({
      modelKey,
      displayName,
      contextLimit: normalizePositiveInt(item.inputTokenLimit),
      maxTokens: normalizePositiveInt(item.outputTokenLimit),
      capabilities: null,
    });
  }

  const nextPageToken =
    typeof payload.nextPageToken === "string" && payload.nextPageToken.trim()
      ? payload.nextPageToken.trim()
      : null;

  return { models, nextPageToken };
}

/** Lists unique normalized Gemini models across `pageToken` cursor pages. */
export async function discoverGoogleModels(
  connection: DiscoveryConnection,
  context: DiscoveryContext,
): Promise<RemoteModelRecord[]> {
  const collected: RemoteModelRecord[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < GEMINI_MAX_CATALOG_PAGES; page++) {
    const target = googleCatalogTarget(connection, pageToken === null ? {} : { pageToken });
    const payload = await context.http.getJson(target, {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
    });
    const parsed = decodeGooglePage(payload);
    collected.push(...parsed.models);
    if (!parsed.nextPageToken || parsed.nextPageToken === pageToken) break;
    pageToken = parsed.nextPageToken;
  }
  return dedupeRemoteModels(collected);
}
