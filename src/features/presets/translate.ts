import { createPresetTranslator } from "../../modules/translation/execute";
import type {
  PresetTranslator,
  TranslateWithPresetInput,
  TranslateWithPresetOptions,
  TranslateWithPresetResult,
} from "../../modules/translation/types";
import { resolveSavedModelRequest } from "../models/store";
import { countUsageCharacters, googleCloudUsageStore } from "./google-cloud-usage";
import { presetsStore } from "./store";

/** Saved settings are bound here; callers execute through the shared translation module. */
const executePresetTranslation: PresetTranslator = createPresetTranslator({
  resolveModelRequest: (modelId) => resolveSavedModelRequest(modelId),
  readDeepLCredential: (presetId) => presetsStore.readDeepLCredential(presetId),
  readDeepLXToken: (credentialRef) => presetsStore.readDeepLXToken(credentialRef),
  readGoogleCloudCredential: (presetId) => presetsStore.readGoogleCloudCredential(presetId),
  recordGoogleCloudUsage: (presetId, characters) =>
    googleCloudUsageStore.record(presetId, characters),
  countUsageCharacters,
});

/** Executes one saved preset; only document calls expose normalized engine failure categories. */
export async function translateWithPreset(
  input: TranslateWithPresetInput,
  options: TranslateWithPresetOptions = {},
): Promise<TranslateWithPresetResult> {
  const result = await executePresetTranslation(input, options);
  if (options.privacy !== undefined || result.ok || result.failureKind === undefined) {
    return result;
  }
  // Preserve the exact ordinary Quick Translate result shape for existing callers.
  const { failureKind: _failureKind, ...ordinary } = result;
  return ordinary;
}
