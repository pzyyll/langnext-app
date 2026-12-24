import { signal } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import deepseekIcon from "../../../../assets/icons/deepseek.svg";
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
import { TTS_SAMPLE_TEXT } from "../vendor/google-cloud";
import {
  DEEPSEEK_TTS_MAX_BILLING_CHARACTERS,
  createDeepSeekTtsClient,
  deepSeekBillingCharacters,
  deepSeekTtsSupports,
  parseDeepSeekTtsVoice,
} from "../vendor/deepseek-tts";
import { TtsSamplePreview } from "./sample-preview";

export const DEEPSEEK_SAMPLE_LANGUAGE: LanguageId = "en";

/** Saved DeepSeek speech voice. The API key stays in the credential vault. */
export interface DeepSeekTtsConfig {
  voice: string;
}

export const deepseekTtsConfig: ConfigSchema<DeepSeekTtsConfig> = {
  parse: (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const voice = (raw as { voice?: unknown }).voice;
    if (typeof voice !== "string") return null;
    const parsed = parseDeepSeekTtsVoice(voice);
    if (parsed !== null) return { voice: parsed };
    return voice.trim().length === 0 ? { voice: "" } : null;
  },
  defaults: () => ({ voice: "stella" }),
};

const FAILURE_KEYS: Partial<Record<TtsFailure, TranslationKey>> = {
  text_blank: "quickTranslate.error.blankInput",
  text_too_long: "quickTranslate.speakTooLongDeepSeek",
  invalid_voice: "settings.tts.error.invalidDeepSeekVoice",
  auth: "settings.tts.failure.deepseekAuth",
  rate_limited: "settings.tts.failure.deepseekRateLimited",
  timeout: "settings.tts.failure.playback",
  network: "settings.tts.failure.playback",
  rejected: "settings.tts.failure.playback",
  malformed: "settings.tts.failure.playback",
};

export const deepseekTtsDefinition: CapabilityChannelDefinition<
  DeepSeekTtsConfig,
  TtsChannelInput,
  TtsSynthesis
> = {
  id: "deepseek",
  capability: "tts",
  labelKey: "settings.tts.deepseek.channel",
  icon: deepseekIcon,
  configurable: true,
  portability: { kind: "portable", project: (config) => ({ voice: config.voice }) },
  config: deepseekTtsConfig,
  credential: [{ key: "apiKey", labelKey: "settings.tts.apiKey", masked: true }],
  describe: (binding) => binding.config.voice,
  signature: (binding) => binding.config.voice,
  validate: ({ config, credentialDraft, savedCredential }) => {
    if (parseDeepSeekTtsVoice(config.voice) === null) {
      return { ok: false, key: "settings.tts.error.invalidDeepSeekVoice", field: "voice" };
    }
    const draft = (credentialDraft.apiKey ?? "").trim();
    if (draft.length === 0 && !savedCredential) {
      return { ok: false, key: "settings.tts.error.apiKeyRequired", field: "apiKey" };
    }
    return { ok: true };
  },
  saveAvailable: ({ config, credentialDraft }) =>
    (credentialDraft.apiKey ?? "").trim().length > 0 &&
    parseDeepSeekTtsVoice(config.voice) !== null,
  prepare: (binding, input) => {
    const voice = parseDeepSeekTtsVoice(binding.config.voice);
    if (voice === null) {
      return { ok: false, message: t("settings.tts.error.invalidDeepSeekVoice") };
    }
    const language = input.sample === true ? DEEPSEEK_SAMPLE_LANGUAGE : input.language;
    if (!deepSeekTtsSupports(language)) {
      return { ok: false, message: t("quickTranslate.speakUnsupportedDeepSeek") };
    }
    const text = input.sample === true ? TTS_SAMPLE_TEXT : input.text;
    if (text.trim().length === 0) {
      return { ok: false, message: t("quickTranslate.error.blankInput") };
    }
    if (deepSeekBillingCharacters(text) > DEEPSEEK_TTS_MAX_BILLING_CHARACTERS) {
      return { ok: false, message: t("quickTranslate.speakTooLongDeepSeek") };
    }
    return {
      ok: true,
      input: { ...input, text, language, voice: { languageCode: language, voiceName: voice } },
    };
  },
  readiness: async (_binding, host) =>
    (host.credential?.apiKey ?? "").trim().length > 0
      ? { ready: true }
      : { ready: false, reason: "credential" },
  execute: async (binding, input, host) => {
    const apiKey = host.credential?.apiKey ?? "";
    if (apiKey.trim().length === 0) return { status: "failed", failure: "auth" };
    const voice = input.voice?.voiceName ?? binding.config.voice;
    return createDeepSeekTtsClient({ fetchImpl: host.fetchImpl }).synthesize(
      { apiKey, text: input.text, voice },
      { signal: input.signal },
    );
  },
  failureKey: (failure) => FAILURE_KEYS[failure as TtsFailure] ?? null,
  Settings: DeepSeekTtsSettings,
};

function DeepSeekTtsSettings(props: ChannelSettingsProps<DeepSeekTtsConfig>) {
  const draft = signal<DeepSeekTtsConfig>({ voice: props.binding.config.voice });
  const voice = () => draft().voice;
  const updateVoice = (value: string) => {
    const next = { voice: value.trim().toLowerCase() };
    draft.set(next);
    props.onChange(next);
  };
  const controlsLocked = () => props.disabled;
  const apiKeyDraft = () => props.credentialDraft.apiKey ?? "";
  const draftKeyPresent = () => apiKeyDraft().trim().length > 0;
  const savedVoice = () => props.savedBinding.config.voice.trim().toLowerCase();
  const voiceDirty = () => voice().trim().toLowerCase() !== savedVoice();
  const voiceProblem = () => parseDeepSeekTtsVoice(voice()) === null;
  const savedVoiceProblem = () => parseDeepSeekTtsVoice(savedVoice()) === null;
  const savedKeyReadable = () => props.savedCredential && props.credentialState === "readable";
  const previewBinding = (): ChannelBinding<DeepSeekTtsConfig> => ({
    enabled: props.binding.enabled,
    configured: props.binding.configured,
    config: { voice: savedVoice() },
    credentialRef: props.binding.credentialRef,
  });
  const voiceItems = () => [
    { value: "stella", title: t("settings.tts.deepseek.stella") },
    { value: "tide", title: t("settings.tts.deepseek.tide") },
  ];

  return (
    <>
      <FormField label={t("settings.tts.deepseek.voice")}>
        <Select
          testID="settings-tts-deepseek-voice"
          items={voiceItems()}
          value={voice() || null}
          disabled={controlsLocked()}
          accessibilityLabel={t("settings.tts.deepseek.voice")}
          onChange={(value) => {
            if (value !== null) updateVoice(value);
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
        definition={deepseekTtsDefinition}
        binding={previewBinding()}
        host={props.host}
        language={() => DEEPSEEK_SAMPLE_LANGUAGE}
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
          return voiceProblem() ? t("settings.tts.error.invalidDeepSeekVoice") : undefined;
        }}
      />
    </>
  );
}
