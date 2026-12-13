import type { RemoteModelRecord } from "../../contracts/model";
import type {
  ProtocolConnection,
  ProtocolContext,
  ResolvedRequestTarget,
} from "../../contracts/protocol";
import {
  discoverGoogleModels,
  GEMINI_MAX_CATALOG_PAGES,
  googleCatalogTarget,
  googleRoot,
} from "../../discovery/google";
import { requireModelId } from "../shared";

/** Custom API identifier for Gemini Interactions (API Key + `/v1/interactions`). */
export const GEMINI_INTERACTIONS_API = "gemini-interactions" as const;

export { GEMINI_MAX_CATALOG_PAGES };

/** Strips one trailing `/v1` or `/v1beta` so the version segment is added once. */
export function geminiRoot(baseUrl: string): string {
  return googleRoot(baseUrl);
}

/** Strips the `models/` prefix so a model ID can be sent as an Interactions field. */
export function normalizeGeminiModelId(rawModelId: string): string {
  return requireModelId({ kind: "model", modelId: rawModelId }).replace(/^models\//, "");
}

/** Builds the `v1beta/models` catalog target; both Gemini protocols list models there. */
export function geminiCatalogTarget(
  connection: ProtocolConnection,
  extras: Record<string, string> = {},
): ResolvedRequestTarget {
  return googleCatalogTarget(connection, extras);
}

export async function listGeminiModels(
  connection: ProtocolConnection,
  context: ProtocolContext,
): Promise<RemoteModelRecord[]> {
  return discoverGoogleModels(connection, context);
}
