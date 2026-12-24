import { effect, signal, untracked, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import bookOpenIcon from "../../../../assets/icons/mdi--book-open-variant-outline.svg";
import { Input } from "../../../components/ui/input";
import { Select } from "../../../components/ui/select";
import type {
  CapabilityChannelDefinition,
  ChannelSettingsProps,
  HostServices,
} from "../../../framework/integrations";
import { FormField } from "../../../modules/ai/ui/form-field";
import { createHttpFetch, type HttpResponseLike } from "../../../services/http";
import {
  parseDictionaryApiEntries,
  parseDictionaryApiTranslations,
  summarizeDictionaryApiDocument,
} from "../api-document";
import {
  DictionaryChannelError,
  dictionaryFailureKey,
  isDictionaryChannelFailure,
  type DictionaryEntry,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
  type DictionaryPhonetic,
  type DictionarySense,
} from "../types";

export type DictionaryApiVersion = "v2" | "v3";

export interface DictionaryApiConfig {
  api: DictionaryApiVersion;
  baseUrl: string;
}

export const DEFAULT_DICTIONARY_API_VERSION: DictionaryApiVersion = "v2";
export const DEFAULT_DICTIONARY_API_BASE_URL = "https://api.opendictionary.dev";

/** Validates an HTTP or HTTPS origin with no user info, path, query, or fragment. */
export function normalizeDictionaryApiBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("?") || trimmed.includes("#")) return null;
  const withoutTrailingSlash = trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
  if (!withoutTrailingSlash || withoutTrailingSlash.endsWith("/")) return null;
  let parsed: URL;
  try {
    parsed = new URL(withoutTrailingSlash);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (parsed.pathname !== "/") return null;
  return parsed.origin;
}

function parseDictionaryApiConfig(raw: unknown): DictionaryApiConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.api !== "v2" && record.api !== "v3") return null;
  const baseUrl =
    record.baseUrl === undefined
      ? DEFAULT_DICTIONARY_API_BASE_URL
      : normalizeDictionaryApiBaseUrl(record.baseUrl);
  if (baseUrl === null) return null;
  return { api: record.api, baseUrl };
}

function describeDictionaryApi(config: DictionaryApiConfig): string {
  const versionLabel = t(
    config.api === "v3" ? "settings.dictionary.api.v3" : "settings.dictionary.api.v2",
  );
  if (config.baseUrl === DEFAULT_DICTIONARY_API_BASE_URL) return versionLabel;
  let host = config.baseUrl;
  try {
    host = new URL(config.baseUrl).host;
  } catch {
    // Keep the validated origin string if URL parsing unexpectedly fails.
  }
  return `${versionLabel} · ${host}`;
}

const USER_AGENT = "Langnext Dictionary API";
const HTTP_SCOPE = "dictionary/dictionary-api";
const NON_ENGLISH_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const ALLOWED_SOURCE_LANGUAGES = new Set(["en", "en-US", "en-GB"]);

function normalizePathTerm(raw: string): string {
  return raw
    .replace(/[\u2018\u2019]/g, "'")
    .trim()
    .toLowerCase();
}

function isSupportedEnglishLookup(input: DictionaryLookupInput, pathTerm: string): boolean {
  if (!pathTerm || NON_ENGLISH_SCRIPT_RE.test(pathTerm)) return false;
  if (
    input.sourceLanguage !== undefined &&
    input.sourceLanguage !== "auto" &&
    !ALLOWED_SOURCE_LANGUAGES.has(input.sourceLanguage)
  ) {
    return false;
  }
  return true;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function readLicenseName(value: unknown): string | undefined {
  const direct = trimmedString(value);
  if (direct) return direct;
  const record = asRecord(value);
  return record ? trimmedString(record.name) : undefined;
}

function appendUniqueStrings(target: string[], seen: Set<string>, raw: unknown): void {
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    const value = trimmedString(item);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    target.push(value);
  }
}

function parseV2Phonetics(raw: unknown): DictionaryPhonetic[] {
  if (!Array.isArray(raw)) return [];
  const phonetics: DictionaryPhonetic[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const ipa = trimmedString(record.text) ?? "";
    const audioUrl = trimmedString(record.audio);
    if (!ipa && !audioUrl) continue;
    const phonetic: DictionaryPhonetic = { label: "", ipa };
    if (audioUrl) {
      phonetic.audioUrl = audioUrl;
      const audioSourceUrl = trimmedString(record.sourceUrl);
      if (audioSourceUrl) phonetic.audioSourceUrl = audioSourceUrl;
      const audioLicense = readLicenseName(record.license);
      if (audioLicense) phonetic.audioLicense = audioLicense;
    }
    phonetics.push(phonetic);
  }
  return phonetics;
}

function parseV2Entry(raw: unknown, fallbackTerm: string): DictionaryEntry | null {
  const record = asRecord(raw);
  if (!record) return null;

  const meanings = Array.isArray(record.meanings) ? record.meanings : [];
  const senses: DictionarySense[] = [];
  const synonyms: string[] = [];
  const seenSynonyms = new Set<string>();
  const antonyms: string[] = [];
  const seenAntonyms = new Set<string>();

  for (const meaningRaw of meanings) {
    const meaning = asRecord(meaningRaw);
    if (!meaning) continue;
    const partOfSpeech = trimmedString(meaning.partOfSpeech) ?? "";
    appendUniqueStrings(synonyms, seenSynonyms, meaning.synonyms);
    appendUniqueStrings(antonyms, seenAntonyms, meaning.antonyms);
    const definitions = Array.isArray(meaning.definitions) ? meaning.definitions : [];
    for (const defRaw of definitions) {
      const def = asRecord(defRaw);
      if (!def) continue;
      const definition = trimmedString(def.definition);
      if (!definition) continue;
      const sense: DictionarySense = { partOfSpeech, glosses: [definition] };
      const example = trimmedString(def.example);
      if (example) sense.example = example;
      senses.push(sense);
      appendUniqueStrings(synonyms, seenSynonyms, def.synonyms);
      appendUniqueStrings(antonyms, seenAntonyms, def.antonyms);
    }
  }

  if (senses.length === 0) return null;

  const entry: DictionaryEntry = {
    found: true,
    term: trimmedString(record.word) ?? fallbackTerm,
    phonetics: parseV2Phonetics(record.phonetics),
    senses,
  };

  const etymology = trimmedString(record.origin);
  if (etymology) entry.etymology = etymology;
  if (synonyms.length > 0) entry.synonyms = synonyms;
  if (antonyms.length > 0) entry.antonyms = antonyms;
  const licenseName = readLicenseName(record.license);
  if (licenseName) entry.licenseName = licenseName;
  const sourceUrls: string[] = [];
  appendUniqueStrings(sourceUrls, new Set<string>(), record.sourceUrls);
  if (sourceUrls.length > 0) entry.sourceUrls = sourceUrls;

  return entry;
}

function buildRequestSignal(input: DictionaryLookupInput): {
  signal: AbortSignal;
  timeoutSignal: AbortSignal | undefined;
} {
  const timeoutSignal =
    typeof input.timeoutMs === "number" && input.timeoutMs > 0
      ? AbortSignal.timeout(input.timeoutMs)
      : undefined;
  if (input.signal && timeoutSignal) {
    return { signal: AbortSignal.any([input.signal, timeoutSignal]), timeoutSignal };
  }
  if (input.signal) return { signal: input.signal, timeoutSignal: undefined };
  if (timeoutSignal) return { signal: timeoutSignal, timeoutSignal };
  return { signal: new AbortController().signal, timeoutSignal: undefined };
}

function throwIfAborted(
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal | undefined,
): void {
  if (callerSignal?.aborted) throw new DictionaryChannelError("cancelled");
  if (timeoutSignal?.aborted) throw new DictionaryChannelError("timeout");
}

async function fetchDictionaryJson(
  url: string,
  input: DictionaryLookupInput,
  host: HostServices,
  signals: { signal: AbortSignal; timeoutSignal: AbortSignal | undefined },
): Promise<{ kind: "not_found" } | { kind: "ok"; body: unknown }> {
  const httpFetch = createHttpFetch({ scope: HTTP_SCOPE, fetchImpl: host.fetchImpl });
  let response: HttpResponseLike;
  try {
    response = await httpFetch(url, {
      method: "GET",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
      },
      signal: signals.signal,
    });
  } catch {
    throwIfAborted(input.signal, signals.timeoutSignal);
    throw new DictionaryChannelError("network");
  }

  throwIfAborted(input.signal, signals.timeoutSignal);
  if (response.status === 404) return { kind: "not_found" };
  if (response.status === 429) throw new DictionaryChannelError("rate_limit");
  if (!response.ok) throw new DictionaryChannelError("network");

  try {
    const body = await response.json();
    throwIfAborted(input.signal, signals.timeoutSignal);
    return { kind: "ok", body };
  } catch (error) {
    if (error instanceof DictionaryChannelError) throw error;
    throwIfAborted(input.signal, signals.timeoutSignal);
    throw new DictionaryChannelError("invalid_response");
  }
}

async function executeV2(
  baseUrl: string,
  pathTerm: string,
  input: DictionaryLookupInput,
  host: HostServices,
): Promise<DictionaryLookupResult> {
  const signals = buildRequestSignal(input);
  const url = `${baseUrl}/api/v2/entries/en/${encodeURIComponent(pathTerm)}`;
  const fetched = await fetchDictionaryJson(url, input, host, signals);
  if (fetched.kind === "not_found") return { kind: "not_found", term: pathTerm };
  if (!Array.isArray(fetched.body)) throw new DictionaryChannelError("invalid_response");

  const entries: DictionaryEntry[] = [];
  for (const item of fetched.body) {
    const entry = parseV2Entry(item, pathTerm);
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) return { kind: "not_found", term: pathTerm };
  return entries.length === 1
    ? { kind: "entry", entry: entries[0]! }
    : { kind: "entry", entry: entries[0]!, entries };
}

async function executeV3(
  baseUrl: string,
  pathTerm: string,
  input: DictionaryLookupInput,
  host: HostServices,
): Promise<DictionaryLookupResult> {
  const baseSignals = buildRequestSignal(input);
  const childController = new AbortController();
  const combinedSignal = AbortSignal.any([baseSignals.signal, childController.signal]);
  const signals = { signal: combinedSignal, timeoutSignal: baseSignals.timeoutSignal };
  const encodedTerm = encodeURIComponent(pathTerm);
  const entriesUrl = `${baseUrl}/api/v3/entries/en/${encodedTerm}`;
  const translationsUrl = `${baseUrl}/api/v3/translations/en/${encodedTerm}`;

  const entriesPromise = fetchDictionaryJson(entriesUrl, input, host, signals);
  const translationsPromise = fetchDictionaryJson(translationsUrl, input, host, signals).then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );

  let entriesFetched: { kind: "not_found" } | { kind: "ok"; body: unknown };
  try {
    entriesFetched = await entriesPromise;
  } catch (error) {
    childController.abort();
    throw error;
  }

  if (entriesFetched.kind === "not_found") {
    childController.abort();
    return { kind: "not_found", term: pathTerm };
  }

  const parsedEntries = parseDictionaryApiEntries(entriesFetched.body, pathTerm);
  if (!parsedEntries) {
    childController.abort();
    throw new DictionaryChannelError("invalid_response");
  }

  const translationsOutcome = await translationsPromise;
  let translations = [] as ReturnType<typeof parseDictionaryApiTranslations>;
  if (translationsOutcome.ok) {
    if (translationsOutcome.result.kind === "ok") {
      translations = parseDictionaryApiTranslations(translationsOutcome.result.body);
    }
  } else if (
    translationsOutcome.error instanceof DictionaryChannelError &&
    (translationsOutcome.error.failure === "cancelled" ||
      translationsOutcome.error.failure === "timeout")
  ) {
    throw translationsOutcome.error;
  } else {
    host.log.warn("Dictionary API v3 translations request failed", {
      failure:
        translationsOutcome.error instanceof DictionaryChannelError
          ? translationsOutcome.error.failure
          : "unknown",
    });
  }

  const entry = summarizeDictionaryApiDocument({
    ...parsedEntries,
    translations,
  });
  if (!entry) return { kind: "not_found", term: pathTerm };
  return { kind: "entry", entry };
}

function dictionaryApiFailureKey(reason: string): TranslationKey | null {
  if (reason === "unsupported") return "dictionary.error.englishOnly";
  return isDictionaryChannelFailure(reason) ? dictionaryFailureKey(reason) : null;
}

function DictionaryApiSettings(props: ChannelSettingsProps<DictionaryApiConfig>) {
  let lastSavedBaseUrl = props.binding.config.baseUrl;
  const baseUrlDraft = signal(lastSavedBaseUrl);
  const baseUrlError = signal<string | null>(null);

  effect(() => {
    const saved = props.binding.config.baseUrl;
    untracked(() => {
      if (saved === lastSavedBaseUrl) return;
      lastSavedBaseUrl = saved;
      baseUrlDraft.set(saved);
      baseUrlError.set(null);
    });
  });

  const changeApi = (value: string | null) => {
    if (value !== "v2" && value !== "v3") return;
    if (value === props.binding.config.api) return;
    void props.onChange({ api: value, baseUrl: props.binding.config.baseUrl });
  };

  const commitBaseUrl = () => {
    const normalized = normalizeDictionaryApiBaseUrl(baseUrlDraft());
    if (normalized === null) {
      baseUrlError.set(t("settings.dictionary.api.error.baseUrl"));
      return;
    }
    baseUrlError.set(null);
    baseUrlDraft.set(normalized);
    if (normalized === props.binding.config.baseUrl) return;
    lastSavedBaseUrl = normalized;
    void props.onChange({ api: props.binding.config.api, baseUrl: normalized });
  };

  return (
    <View class="gap-5">
      <FormField
        label={t("settings.dictionary.api.version")}
        hint={t("settings.dictionary.api.disclosure")}
      >
        <Select
          testID="settings-dictionary-api-version"
          variant="default"
          size="md"
          value={props.binding.config.api}
          items={[
            { value: "v2", title: t("settings.dictionary.api.v2") },
            { value: "v3", title: t("settings.dictionary.api.v3") },
          ]}
          accessibilityLabel={t("settings.dictionary.api.version")}
          disabled={props.disabled}
          class="w-full"
          popupClass="min-w-56"
          onChange={changeApi}
        />
      </FormField>

      <FormField label={t("settings.dictionary.api.baseUrl")} error={baseUrlError()}>
        <Input
          testID="settings-dictionary-api-base-url"
          value={baseUrlDraft()}
          placeholder={DEFAULT_DICTIONARY_API_BASE_URL}
          accessibilityLabel={t("settings.dictionary.api.baseUrl")}
          keyboardType="url"
          disabled={props.disabled}
          onChange={(value) => {
            baseUrlDraft.set(value);
            if (baseUrlError() !== null) baseUrlError.set(null);
          }}
          onBlur={commitBaseUrl}
          onSubmit={commitBaseUrl}
        />
      </FormField>
    </View>
  );
}

export const dictionaryApiChannel: CapabilityChannelDefinition<
  DictionaryApiConfig,
  DictionaryLookupInput,
  DictionaryLookupResult
> & { dictionaryExecution: "on_demand" } = {
  id: "dictionary-api",
  capability: "dictionary",
  dictionaryExecution: "on_demand",
  labelKey: "settings.dictionary.api.title",
  icon: bookOpenIcon,
  configurable: true,
  portability: {
    kind: "portable",
    project: (config) => ({ api: config.api, baseUrl: config.baseUrl }),
  },
  settingsSave: "automatic",
  config: {
    parse: parseDictionaryApiConfig,
    defaults: () => ({
      api: DEFAULT_DICTIONARY_API_VERSION,
      baseUrl: DEFAULT_DICTIONARY_API_BASE_URL,
    }),
  },
  credential: null,
  describe: (binding) => describeDictionaryApi(binding.config),
  readiness: async () => ({ ready: true }),
  execute: async (binding, input, host) => {
    if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");
    const baseUrl =
      binding.config.baseUrl === undefined
        ? DEFAULT_DICTIONARY_API_BASE_URL
        : normalizeDictionaryApiBaseUrl(binding.config.baseUrl);
    if (!baseUrl) throw new DictionaryChannelError("unconfigured");
    const pathTerm = normalizePathTerm(input.term);
    if (!isSupportedEnglishLookup(input, pathTerm)) {
      throw new DictionaryChannelError("unsupported");
    }
    if (binding.config.api === "v2") {
      return executeV2(baseUrl, pathTerm, input, host);
    }
    return executeV3(baseUrl, pathTerm, input, host);
  },
  failureKey: dictionaryApiFailureKey,
  Settings: DictionaryApiSettings,
};
