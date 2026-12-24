import { t, type TranslationKey } from "nsh/i18n";
import bookIcon from "../../../../assets/icons/mdi--book-open-variant-outline.svg";
import type {
  CapabilityChannelDefinition,
  ChannelBinding,
  ChannelBindingStore,
  CredentialRecord,
  HostServices,
  Readiness,
} from "../../../framework/integrations";
import {
  createAnkiClient,
  type AnkiAddFailure,
  type AnkiTarget,
} from "../../../features/wordbook/anki-client";
import { ankiBindingStore, isCompleteAnkiConfig } from "../../../features/wordbook/settings";
import { AnkiSettings } from "./anki-settings";
import {
  EMPTY_ANKI_CONFIG,
  type AnkiDestinationConfig,
  type WordbookEntryInput,
  type WordbookFailure,
  type WordbookResult,
} from "../types";

/** One Anki failure as a domain failure and the message this destination shows. */
const ANKI_FAILURES: Record<AnkiAddFailure, { failure: WordbookFailure; key: TranslationKey }> = {
  unreachable: { failure: "unavailable", key: "quickTranslate.ankiError.unreachable" },
  unauthorized: { failure: "unavailable", key: "quickTranslate.ankiError.unauthorized" },
  forbidden: { failure: "unavailable", key: "quickTranslate.ankiError.forbidden" },
  unavailable: { failure: "unavailable", key: "quickTranslate.ankiError.unavailable" },
  noCollection: { failure: "unavailable", key: "quickTranslate.ankiError.noCollection" },
  staleSession: { failure: "unavailable", key: "quickTranslate.ankiError.staleSession" },
  malformed: { failure: "unavailable", key: "quickTranslate.ankiError.malformed" },
  timeout: { failure: "timeout", key: "quickTranslate.ankiError.timeout" },
  blank: { failure: "rejected", key: "quickTranslate.ankiError.rejected" },
  profileMismatch: { failure: "unavailable", key: "quickTranslate.ankiError.profileMismatch" },
  missingTarget: { failure: "unavailable", key: "quickTranslate.ankiError.missingTarget" },
  incompatible: { failure: "unavailable", key: "quickTranslate.ankiError.incompatible" },
  notCurrent: { failure: "notCurrent", key: "quickTranslate.ankiError.notCurrent" },
  duplicate: { failure: "duplicate", key: "quickTranslate.ankiError.duplicate" },
  rejected: { failure: "rejected", key: "quickTranslate.ankiError.rejected" },
  unconfirmed: { failure: "unconfirmed", key: "quickTranslate.ankiError.unconfirmed" },
};

function isConfig(value: unknown): value is AnkiDestinationConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const config = value as Record<string, unknown>;
  for (const key of [
    "profile",
    "deckId",
    "deckName",
    "noteTypeId",
    "noteTypeName",
    "sourceField",
    "translationField",
  ]) {
    if (typeof config[key] !== "string") return false;
  }
  return true;
}

function targetOf(config: AnkiDestinationConfig): AnkiTarget {
  return {
    profile: config.profile,
    deckId: config.deckId,
    noteTypeId: config.noteTypeId,
    sourceField: config.sourceField,
    translationField: config.translationField,
  };
}

function savedApiKey(credential: CredentialRecord | null): string {
  return credential?.apiKey?.trim() ?? "";
}

function readinessOf(
  binding: ChannelBinding<AnkiDestinationConfig>,
  host: HostServices,
): Readiness {
  if (!isCompleteAnkiConfig(binding.config)) {
    return { ready: false, reason: t("settings.wordbook.error.targetIncomplete") };
  }
  // A saved key that cannot be read means the write would run without its credential.
  if (binding.credentialRef !== null && host.credential === null) {
    return { ready: false, reason: t("settings.wordbook.error.credentialUnreadable") };
  }
  return { ready: true };
}

const ankiBindingStoreForChannel: ChannelBindingStore<AnkiDestinationConfig> = ankiBindingStore;

/** The Anki destination: connection settings, one saved target, and one entry write. */
export const ankiDestination: CapabilityChannelDefinition<
  AnkiDestinationConfig,
  WordbookEntryInput,
  WordbookResult
> = {
  id: "anki",
  capability: "wordbook",
  labelKey: "settings.wordbook.provider",
  icon: bookIcon,
  configurable: true,
  portability: { kind: "local-only" },
  config: {
    parse: (raw) => (isConfig(raw) ? { ...raw } : null),
    defaults: () => ({ ...EMPTY_ANKI_CONFIG }),
  },
  isConfigured: (config) => isCompleteAnkiConfig(config),
  saveAvailable: (draft) => isCompleteAnkiConfig(draft.config as AnkiDestinationConfig),
  credential: [{ key: "apiKey", labelKey: "settings.wordbook.key", masked: true }],
  credentialUnreadableKey: "settings.wordbook.error.credentialUnreadable",
  describe: (binding) => binding.config.deckName,
  readiness: async (binding, host) => readinessOf(binding, host),
  execute: async (binding, input, host) => {
    const apiKey = savedApiKey(host.credential);
    const result = await createAnkiClient(apiKey.length > 0 ? { apiKey } : {}).addTranslation({
      target: targetOf(binding.config),
      sourceText: input.sourceText,
      translatedText: input.translatedText,
      isCurrent: input.isCurrent,
    });
    if (result.ok) return { ok: true };
    const mapped = ANKI_FAILURES[result.failure];
    return { ok: false, failure: mapped.failure, message: t(mapped.key) };
  },
  // The adapter reports a localized message with each outcome, so no key is left to map.
  failureKey: () => null,
  bindingStore: ankiBindingStoreForChannel,
  Settings: AnkiSettings,
};
