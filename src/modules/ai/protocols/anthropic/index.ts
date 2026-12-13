import type { RemoteModelRecord } from "../../contracts/model";
import type {
  ProtocolConnection,
  ProtocolContext,
  ProtocolDefinition,
  RequestOperation,
  ResolvedRequestTarget,
} from "../../contracts/protocol";
import { decodeOpenAICatalogPage } from "../openai-common";
import { normalizeCredential, normalizeRequestRoot, requireModelId } from "../shared";

/** Anthropic API version sent with gateway and compatible Messages requests. */
export const ANTHROPIC_API_VERSION = "2023-06-01";
/** Current Anthropic API version sent to the official first-party root. */
export const ANTHROPIC_OFFICIAL_API_VERSION = "2026-10-21";
const ANTHROPIC_OFFICIAL_ORIGIN = "https://api.anthropic.com";
/** Catalog pages fetched at most, so a broken cursor cannot loop forever. */
export const ANTHROPIC_MAX_CATALOG_PAGES = 10;

/** Strips one trailing `/v1` so the standard version segment is added once. */
function anthropicRoot(baseUrl: string): string {
  return normalizeRequestRoot(baseUrl).replace(/\/v1$/, "");
}

function isOfficialAnthropicRoot(baseUrl: string): boolean {
  try {
    const parsed = new URL(anthropicRoot(baseUrl));
    return parsed.origin === ANTHROPIC_OFFICIAL_ORIGIN && parsed.pathname === "/";
  } catch {
    return false;
  }
}

function anthropicHeaders(connection: ProtocolConnection): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "anthropic-version": isOfficialAnthropicRoot(connection.baseUrl)
      ? ANTHROPIC_OFFICIAL_API_VERSION
      : ANTHROPIC_API_VERSION,
  };
  const token = normalizeCredential(connection.credential);
  if (token) headers["x-api-key"] = token;
  return headers;
}

function catalogTarget(
  connection: ProtocolConnection,
  queryExtras?: Record<string, string>,
): ResolvedRequestTarget {
  const query = new URLSearchParams(queryExtras ?? {});
  const path = `${anthropicRoot(connection.baseUrl)}/v1/models`;
  const qs = query.toString();
  return {
    method: "GET",
    url: qs.length > 0 ? `${path}?${qs}` : path,
    headers: anthropicHeaders(connection),
  };
}

function cursorFrom(payload: Record<string, unknown>): {
  hasMore: boolean;
  lastId: string | null;
} {
  const hasMore = payload.has_more === true;
  const lastId = typeof payload.last_id === "string" ? payload.last_id.trim() : "";
  return { hasMore, lastId: lastId || null };
}

/** Anthropic Messages wire API; generation is handled by Pi. */
export const anthropicProtocol: ProtocolDefinition = {
  id: "anthropic-messages",
  labelKey: "ai.protocol.anthropic",
  capabilities: { text: true, image: true },

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      return catalogTarget(connection, operation.queryExtras);
    }
    requireModelId(operation);
    return {
      method: "POST",
      url: `${anthropicRoot(connection.baseUrl)}/v1/messages`,
      headers: {
        ...anthropicHeaders(connection),
        "Content-Type": "application/json",
      },
    };
  },

  async listModels(connection: ProtocolConnection, context: ProtocolContext) {
    const unique = new Map<string, RemoteModelRecord>();
    let afterId: string | null = null;
    for (let page = 0; page < ANTHROPIC_MAX_CATALOG_PAGES; page++) {
      const target = catalogTarget(connection, afterId ? { after_id: afterId } : undefined);
      const payload = await context.http.getJson(target, {
        signal: context.signal,
        timeoutMs: context.timeoutMs,
      });
      for (const record of decodeOpenAICatalogPage(payload)) {
        if (!unique.has(record.modelKey)) unique.set(record.modelKey, record);
      }
      const { hasMore, lastId } = cursorFrom(payload);
      if (!hasMore || !lastId || lastId === afterId) break;
      afterId = lastId;
    }
    return Array.from(unique.values());
  },
};
