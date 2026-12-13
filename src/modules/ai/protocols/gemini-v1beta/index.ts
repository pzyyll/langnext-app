import type {
  ProtocolConnection,
  ProtocolContext,
  ProtocolDefinition,
  RequestOperation,
  ResolvedRequestTarget,
} from "../../contracts/protocol";
import { normalizeCredential, requireModelId } from "../shared";
import { geminiCatalogTarget, geminiRoot, listGeminiModels } from "../gemini/shared";

/** Legacy Gemini `generateContent` route; generation is handled by Pi. */
export const geminiV1BetaProtocol: ProtocolDefinition = {
  id: "google-generative-ai",
  labelKey: "ai.protocol.geminiV1Beta",
  capabilities: { text: true, image: true },

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      return geminiCatalogTarget(connection, operation.queryExtras ?? {});
    }

    const modelId = requireModelId(operation).replace(/^models\//, "");
    const stream = operation.stream === true;
    const query = new URLSearchParams();
    if (stream) query.set("alt", "sse");
    const token = normalizeCredential(connection.credential);
    if (token) query.set("key", token);
    const qs = query.toString();
    const method = stream ? "streamGenerateContent" : "generateContent";
    const path = `${geminiRoot(connection.baseUrl)}/v1beta/models/${encodeURIComponent(modelId)}:${method}`;
    return {
      method: "POST",
      url: qs.length > 0 ? `${path}?${qs}` : path,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    };
  },

  async listModels(connection: ProtocolConnection, context: ProtocolContext) {
    return listGeminiModels(connection, context);
  },
};
