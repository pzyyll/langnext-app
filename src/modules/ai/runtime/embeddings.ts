import { t } from "nsh/i18n";
import type { FetchLike } from "../../../services/http";
import { ProviderProtocolError } from "../contracts/errors";
import { withBearer } from "../discovery/shared";
import { createJsonHttpClient } from "./http";

const BATCH_SIZE = 32;

interface EmbeddingTarget {
  endpoint: string;
  model: string;
  credential: string | null;
  validate: () => void;
}

function invalidResponse(): never {
  throw new ProviderProtocolError("invalid_response", t("protocol.error.unexpectedShape"));
}

export function isE5Model(key: string): boolean {
  return /(?:^|[-_/])e5(?:[-_/:]|$)/i.test(key);
}

export async function requestEmbeddings(
  target: EmbeddingTarget,
  texts: string[],
  signal: AbortSignal,
  fetchImpl?: FetchLike,
): Promise<number[][]> {
  const { endpoint, model, credential } = target;
  const http = createJsonHttpClient({ fetchImpl, privatePayloads: true, logLabel: "embeddings" });
  const headers = withBearer({ "Content-Type": "application/json" }, credential);
  const unique = [...new Set(texts)];
  const vectors = new Map<string, number[]>();
  let dimensions: number | undefined;
  // Symmetric similarity uses the same E5 prefix on both sides.
  const prefix = isE5Model(model) ? "query: " : "";
  for (let start = 0; start < unique.length; start += BATCH_SIZE) {
    const batch = unique.slice(start, start + BATCH_SIZE);
    target.validate();
    const { data } = await http.postJson(
      { method: "POST", url: endpoint, headers },
      { model, input: batch.map((text) => prefix + text) },
      { signal },
    );
    if (!Array.isArray(data) || data.length !== batch.length) invalidResponse();
    for (const row of data) {
      const index = row?.index;
      const values: unknown = row?.embedding;
      if (!Number.isInteger(index) || index < 0 || index >= batch.length) invalidResponse();
      const text = batch[index];
      if (vectors.has(text) || !Array.isArray(values) || !values.every(Number.isFinite))
        invalidResponse();
      dimensions ??= values.length;
      if (values.length !== dimensions) invalidResponse();
      const norm = Math.sqrt(values.reduce((sum, x) => sum + x * x, 0));
      if (!Number.isFinite(norm) || norm === 0) invalidResponse();
      vectors.set(
        text,
        values.map((x) => x / norm),
      );
    }
  }
  return texts.map((text) => vectors.get(text) ?? invalidResponse());
}
