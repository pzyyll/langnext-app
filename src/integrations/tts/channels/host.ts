import type { CredentialRecord, HostServices } from "../../../framework/integrations";
import { createLogger } from "../../../services/log";

const log = createLogger("tts/channels");

const unsupportedModels: HostServices["models"] = {
  resolveSaved: async () => ({ ok: false, reason: "TTS does not resolve saved models." }),
  generateText: async () => {
    throw new Error("TTS does not generate text through a model.");
  },
  generateTextFromImage: async () => {
    throw new Error("TTS does not read images through a model.");
  },
};

export function ttsHostServices(
  credential: CredentialRecord | null,
  fetchImpl?: HostServices["fetchImpl"],
): HostServices {
  return {
    credential,
    models: unsupportedModels,
    log,
    ...(fetchImpl !== undefined ? { fetchImpl } : {}),
  };
}
