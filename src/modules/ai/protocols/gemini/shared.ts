import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../../contracts/errors";
import type { RemoteModelRecord } from "../../contracts/model";
import type {
  BufferedTextGenerationRequest,
  ProtocolConnection,
  ProtocolContext,
  ResolvedRequestTarget,
} from "../../contracts/protocol";
import { dedupeRemoteModels, normalizePositiveInt } from "../openai-common";
import {
  classifyInvalidRequestError,
  hasUnsupportedDiagnostic,
  normalizeCredential,
  normalizeRequestRoot,
  requireModelId,
} from "../shared";

/** Catalog pages fetched at most, so a broken page token cannot loop forever. */
export const GEMINI_MAX_CATALOG_PAGES = 10;

/** Strips one trailing `/v1` or `/v1beta` so the version segment is added once. */
export function geminiRoot(baseUrl: string): string {
  return normalizeRequestRoot(baseUrl)
    .replace(/\/v1beta$/, "")
    .replace(/\/v1$/, "");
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
  const query = new URLSearchParams(extras);
  const path = `${geminiRoot(connection.baseUrl)}/v1beta/models`;
  const token = normalizeCredential(connection.credential);
  if (token) query.set("key", token);
  const qs = query.toString();
  return {
    method: "GET",
    url: qs.length > 0 ? `${path}?${qs}` : path,
    headers: { Accept: "application/json" },
  };
}

function decodeGeminiPage(payload: Record<string, unknown>): {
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

/** Lists every model once, following page tokens until the catalog ends. */
export async function listGeminiModels(
  connection: ProtocolConnection,
  context: ProtocolContext,
): Promise<RemoteModelRecord[]> {
  const collected: RemoteModelRecord[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < GEMINI_MAX_CATALOG_PAGES; page++) {
    const target = geminiCatalogTarget(connection, pageToken === null ? {} : { pageToken });
    const payload = await context.http.getJson(target, {
      signal: context.signal,
      timeoutMs: context.timeoutMs,
    });
    const parsed = decodeGeminiPage(payload);
    collected.push(...parsed.models);
    if (!parsed.nextPageToken || parsed.nextPageToken === pageToken) break;
    pageToken = parsed.nextPageToken;
  }
  return dedupeRemoteModels(collected);
}

/** Maps an explicit Gemini rejection of reasoning or structured output onto a retryable error. */
export function classifyGeminiError(
  status: number,
  body: unknown,
  request: BufferedTextGenerationRequest,
): ProviderProtocolError | null {
  return classifyInvalidRequestError(status, body, {
    allowReasoningUnsupported: Boolean(request.disableReasoning),
    allowStructuredOutputUnsupported: Boolean(request.structuredOutput),
    matchesReasoningUnsupported: ({ message }) =>
      /\b(?:thinking_?budget|thinking_?config|thinking_?level|thinking)\b/i.test(message) &&
      (hasUnsupportedDiagnostic(message) ||
        /\bonly\s+works\s+in\s+thinking\s+mode\b/i.test(message) ||
        /\bbudget\s+0\s+is\s+invalid\b/i.test(message)),
    matchesStructuredOutputUnsupported: ({ message }) =>
      /\b(?:response_?format|response_?mime_?type|structured\s+outputs?|controlled\s+generation|json\s+mode|application\/json)\b/i.test(
        message,
      ) && hasUnsupportedDiagnostic(message),
  });
}
