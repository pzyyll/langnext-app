import type { ChannelAudioHost, ModelPurpose } from "../../framework/integrations";
import {
  readAvailableModelChoices,
  resolveModelBindingInfo,
  resolveModelThinkingLevelInfo,
} from "../presets/model-choices";
import { canPlayTts, playMp3Bytes, playWavBytes } from "../tts/playback";
import type { CapabilitySectionHostServices } from "./capability-section";

export function modelHostServices(
  purpose: ModelPurpose,
  onManageModels?: () => void,
): CapabilitySectionHostServices {
  return {
    modelChoices: () => readAvailableModelChoices(purpose),
    resolveModelBinding: (modelId) => {
      const info = resolveModelBindingInfo(modelId, purpose);
      return info.available
        ? {
            ok: true,
            label: info.label,
            ...(info.providerTypeId !== undefined ? { providerTypeId: info.providerTypeId } : {}),
          }
        : {
            ok: false,
            reason: info.reason ?? "",
            label: info.label,
            ...(info.providerTypeId !== undefined ? { providerTypeId: info.providerTypeId } : {}),
          };
    },
    resolveModelThinkingLevels: (modelId) => resolveModelThinkingLevelInfo(modelId),
    ...(onManageModels !== undefined ? { onManageModels } : {}),
  };
}

export const ttsAudioHost: ChannelAudioHost = {
  canPlay: canPlayTts,
  playMp3: (bytes, hooks) => playMp3Bytes(bytes, hooks),
  playWav: (bytes, hooks) => playWavBytes(bytes, hooks),
};
