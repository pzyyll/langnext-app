import { createPresetTranslator } from "../../modules/translation/execute";
import { resolveSavedModelRequest } from "../models/store";
import { countUsageCharacters, googleCloudUsageStore } from "./google-cloud-usage";
import { presetsStore } from "./store";

/** Saved settings are bound here; callers execute through the shared translation module. */
export const translateWithPreset = createPresetTranslator({
  resolveModelRequest: (modelId) => resolveSavedModelRequest(modelId),
  readDeepLCredential: (presetId) => presetsStore.readDeepLCredential(presetId),
  readDeepLXToken: (credentialRef) => presetsStore.readDeepLXToken(credentialRef),
  readGoogleCloudCredential: (presetId) => presetsStore.readGoogleCloudCredential(presetId),
  recordGoogleCloudUsage: (presetId, characters) =>
    googleCloudUsageStore.record(presetId, characters),
  countUsageCharacters,
});
