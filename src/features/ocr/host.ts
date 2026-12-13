import type { HostModels, HostServices, CredentialRecord } from "../../framework/integrations";
import { aiClient } from "../../modules/ai/runtime/client";
import { createLogger, type Logger } from "../../services/log";
import { toAiClientInput, toResolvedModelRoute } from "../models/host-models";
import { resolveSavedModelRequest } from "../models/store";

export const ocrLog = createLogger("ocr/recognize");

/** Saved-model access for one recognition call; the routes come from the models store. */
export const ocrHostModels: HostModels = {
  resolveSaved: async (modelId, purpose) =>
    toResolvedModelRoute(await resolveSavedModelRequest(modelId, purpose)),
  generateText: (connection, request, options) =>
    aiClient.generateText(toAiClientInput(connection), request, options),
  generateTextFromImage: (connection, request, options) =>
    aiClient.generateTextFromImage(toAiClientInput(connection), request, options),
};

/** What one OCR definition receives for a single call. */
export function ocrHostServices(
  credential: CredentialRecord | null,
  log: Logger = ocrLog,
): HostServices {
  return { credential, models: ocrHostModels, log };
}
