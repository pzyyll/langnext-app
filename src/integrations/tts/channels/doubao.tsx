import { signal } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import doubaoIcon from "../../../../assets/icons/volcengine-color.svg";
import { CredentialInput } from "../../../components/ui/credential-input";
import { Select } from "../../../components/ui/select";
import type {
  CapabilityChannelDefinition,
  ChannelBinding,
  ChannelSettingsProps,
  ConfigSchema,
} from "../../../framework/integrations";
import type { LanguageId } from "../../../framework/languages";
import { FormField } from "../../../modules/ai/ui/form-field";
import type { TtsChannelInput, TtsFailure, TtsSynthesis } from "../types";
import {
  DOUBAO_TTS_DEFAULT_VOICE_ID,
  DOUBAO_TTS_MAX_CHARACTERS,
  createDoubaoTtsClient,
  parseDoubaoVoiceId,
} from "../vendor/doubao-tts";
import { DOUBAO_TTS_VOICES, doubaoTtsVoice } from "../vendor/doubao-voices";
import { TTS_SAMPLE_TEXT } from "../vendor/google-cloud";
import { TtsSamplePreview } from "./sample-preview";

export const DOUBAO_SAMPLE_LANGUAGE: LanguageId = "en";

/** Saved Doubao voice id. The API key stays in the credential vault. */
export interface DoubaoTtsConfig {
  voiceId: string;
}

export const doubaoTtsConfig: ConfigSchema<DoubaoTtsConfig> = {
  parse: (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const voiceId = (raw as { voiceId?: unknown }).voiceId;
    if (typeof voiceId !== "string") return null;
    const parsed = catalogVoiceId(voiceId);
    if (parsed !== null) return { voiceId: parsed };
    return voiceId.trim().length === 0 ? { voiceId: "" } : null;
  },
  defaults: () => ({ voiceId: DOUBAO_TTS_DEFAULT_VOICE_ID }),
};

const FAILURE_KEYS: Partial<Record<TtsFailure, TranslationKey>> = {
  text_blank: "quickTranslate.error.blankInput",
  text_too_long: "quickTranslate.speakTooLongDoubao",
  invalid_voice: "settings.tts.error.invalidDoubaoVoice",
  auth: "settings.tts.failure.doubaoAuth",
  rate_limited: "settings.tts.failure.doubaoRateLimited",
  timeout: "settings.tts.failure.playback",
  network: "settings.tts.failure.playback",
  rejected: "settings.tts.failure.playback",
  malformed: "settings.tts.failure.playback",
};

function textCharacters(text: string): number {
  let count = 0;
  for (const _char of text) count += 1;
  return count;
}

export const doubaoTtsDefinition: CapabilityChannelDefinition<
  DoubaoTtsConfig,
  TtsChannelInput,
  TtsSynthesis
> = {
  id: "doubao",
  capability: "tts",
  labelKey: "settings.tts.doubao.channel",
  icon: doubaoIcon,
  iconTone: "brand",
  configurable: true,
  portability: { kind: "portable", project: (config) => ({ voiceId: config.voiceId }) },
  config: doubaoTtsConfig,
  credential: [{ key: "apiKey", labelKey: "settings.tts.apiKey", masked: true }],
  describe: (binding) => doubaoTtsVoice(binding.config.voiceId)?.name ?? binding.config.voiceId,
  signature: (binding) => binding.config.voiceId,
  validate: ({ config, credentialDraft, savedCredential }) => {
    if (catalogVoiceId(config.voiceId) === null) {
      return { ok: false, key: "settings.tts.error.invalidDoubaoVoice", field: "voiceId" };
    }
    const draft = (credentialDraft.apiKey ?? "").trim();
    if (draft.length === 0 && !savedCredential) {
      return { ok: false, key: "settings.tts.error.apiKeyRequired", field: "apiKey" };
    }
    return { ok: true };
  },
  saveAvailable: ({ config, credentialDraft }) =>
    (credentialDraft.apiKey ?? "").trim().length > 0 && catalogVoiceId(config.voiceId) !== null,
  prepare: (binding, input) => {
    const voiceId = catalogVoiceId(binding.config.voiceId);
    if (voiceId === null) {
      return { ok: false, message: t("settings.tts.error.invalidDoubaoVoice") };
    }
    const text = input.sample === true ? TTS_SAMPLE_TEXT : input.text;
    if (text.trim().length === 0) {
      return { ok: false, message: t("quickTranslate.error.blankInput") };
    }
    if (textCharacters(text) > DOUBAO_TTS_MAX_CHARACTERS) {
      return { ok: false, message: t("quickTranslate.speakTooLongDoubao") };
    }
    return {
      ok: true,
      input: {
        ...input,
        text,
        voice: { languageCode: "auto", voiceName: voiceId },
      },
    };
  },
  readiness: async (_binding, host) =>
    (host.credential?.apiKey ?? "").trim().length > 0
      ? { ready: true }
      : { ready: false, reason: "credential" },
  execute: async (binding, input, host) => {
    const apiKey = host.credential?.apiKey ?? "";
    if (apiKey.trim().length === 0) return { status: "failed", failure: "auth" };
    const voiceId = input.voice?.voiceName ?? binding.config.voiceId;
    return createDoubaoTtsClient({ fetchImpl: host.fetchImpl }).synthesize(
      { apiKey, text: input.text, voiceId },
      { signal: input.signal },
    );
  },
  failureKey: (failure) => FAILURE_KEYS[failure as TtsFailure] ?? null,
  Settings: DoubaoTtsSettings,
};

function catalogVoiceId(value: string): string | null {
  const parsed = parseDoubaoVoiceId(value);
  if (parsed === null || doubaoTtsVoice(parsed) === null) return null;
  return parsed;
}

function DoubaoTtsSettings(props: ChannelSettingsProps<DoubaoTtsConfig>) {
  const draft = signal<DoubaoTtsConfig>({ voiceId: props.binding.config.voiceId });
  const voiceId = () => draft().voiceId;
  const updateVoiceId = (value: string) => {
    const next = { voiceId: value.trim() };
    draft.set(next);
    props.onChange(next);
  };
  const controlsLocked = () => props.disabled;
  const apiKeyDraft = () => props.credentialDraft.apiKey ?? "";
  const draftKeyPresent = () => apiKeyDraft().trim().length > 0;
  const savedVoiceId = () => props.savedBinding.config.voiceId.trim();
  const voiceDirty = () => voiceId().trim() !== savedVoiceId();
  const voiceProblem = () => catalogVoiceId(voiceId()) === null;
  const savedVoiceProblem = () => catalogVoiceId(savedVoiceId()) === null;
  const voiceItems = () =>
    DOUBAO_TTS_VOICES.map((voice) => ({
      value: voice.id,
      title: `${voice.name} · ${t(voice.languageKey)}`,
    }));
  const savedKeyReadable = () => props.savedCredential && props.credentialState === "readable";
  const previewBinding = (): ChannelBinding<DoubaoTtsConfig> => ({
    enabled: props.binding.enabled,
    configured: props.binding.configured,
    config: { voiceId: savedVoiceId() },
    credentialRef: props.binding.credentialRef,
  });

  return (
    <>
      <FormField label={t("settings.tts.doubao.voice")}>
        <Select
          testID="settings-tts-doubao-voice"
          items={voiceItems()}
          value={voiceId() || null}
          disabled={controlsLocked()}
          accessibilityLabel={t("settings.tts.doubao.voice")}
          onChange={(value) => {
            if (value !== null) updateVoiceId(value);
          }}
        />
      </FormField>

      <FormField label={t("settings.tts.apiKey")}>
        <CredentialInput
          testID="settings-tts-api-key"
          toggleTestID="settings-tts-api-key-toggle"
          value={apiKeyDraft()}
          hasSavedValue={savedKeyReadable()}
          revealKey={props.binding.credentialRef ?? ""}
          readSavedValue={async () => (await props.host.readSavedCredential())?.apiKey ?? null}
          disabled={controlsLocked()}
          accessibilityLabel={t("settings.tts.apiKey")}
          onChange={(value) => props.onCredentialChange("apiKey", value)}
        />
      </FormField>

      <TtsSamplePreview
        definition={doubaoTtsDefinition}
        binding={previewBinding()}
        host={props.host}
        language={() => DOUBAO_SAMPLE_LANGUAGE}
        disabled={() =>
          draftKeyPresent() ||
          !savedKeyReadable() ||
          voiceDirty() ||
          voiceProblem() ||
          savedVoiceProblem()
        }
        note={() => {
          if (draftKeyPresent()) return t("settings.tts.previewUnsaved");
          if (!savedKeyReadable()) return t("settings.tts.previewNeedsKey");
          if (voiceDirty()) return t("settings.tts.previewUnsavedVoice");
          return voiceProblem() ? t("settings.tts.error.invalidDoubaoVoice") : undefined;
        }}
      />
    </>
  );
}
