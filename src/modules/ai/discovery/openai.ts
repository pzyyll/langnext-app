import type { DiscoveryConnection, DiscoveryContext } from "../contracts/discovery";
import type { RemoteModelRecord } from "../contracts/model";
import type { ResolvedRequestTarget } from "../contracts/protocol";
import {
  decodeOpenAICatalogPage,
  dedupeRemoteModels,
  normalizeDiscoveryRoot,
  withBearer,
} from "./shared";

/** Builds the standard `GET /models` target while preserving any configured path prefix. */
export function openAICatalogTarget(
  connection: DiscoveryConnection,
  queryExtras?: Record<string, string>,
): ResolvedRequestTarget {
  const query = new URLSearchParams(queryExtras ?? {});
  const path = `${normalizeDiscoveryRoot(connection.baseUrl)}/models`;
  const qs = query.toString();
  return {
    method: "GET",
    url: qs.length > 0 ? `${path}?${qs}` : path,
    headers: withBearer({ Accept: "application/json" }, connection.credential),
  };
}

/** Lists unique normalized OpenAI-style models from `GET /models`. */
export async function discoverOpenAIModels(
  connection: DiscoveryConnection,
  context: DiscoveryContext,
): Promise<RemoteModelRecord[]> {
  const target = openAICatalogTarget(connection);
  const payload = await context.http.getJson(target, {
    signal: context.signal,
    timeoutMs: context.timeoutMs,
  });
  return dedupeRemoteModels(decodeOpenAICatalogPage(payload));
}
