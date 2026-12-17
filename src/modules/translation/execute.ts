import { t } from "nsh/i18n";
import {
  positiveModelMaxTokens,
  runChain,
  type ChainStepOutcome,
} from "../../framework/integrations";
import { getLanguageLabel, type LanguageId } from "../../framework/languages";
import { createLogger } from "../../services/log";
import { ProviderProtocolError, type ProviderErrorKind } from "../ai/contracts/errors";
import { aiClient, privateAiClient } from "../ai/runtime/client";
import { resolveRequestThinkingLevel } from "../ai/runtime/thinking-levels";
import { createDeepLClient } from "../deepl/client";
import { createDeepLXClient } from "../deeplx/client";
import { createGoogleCloudTranslateClient } from "../google-cloud-translation/client";
import { createGoogleWebTranslateClient } from "../google-web-translation/client";
import type {
  PresetTranslator,
  PresetTranslatorDefaults,
  PromptTemplate,
  TranslateWithPresetInput,
  TranslateWithPresetOptions,
  TranslateWithPresetResult,
  TranslationPreset,
} from "./types";

const log = createLogger("translation/execute");
const TEMPLATE_TOKEN_PATTERN = /\{\{\s*(source_language|target_language|text)\s*\}\}/g;
const RETRYABLE_ERROR_KINDS = new Set(["timeout", "network", "rate_limited", "server"]);
const BACK_TRANSLATION_PROMPT: Pick<PromptTemplate, "systemTemplate" | "userTemplate"> = {
  systemTemplate:
    "You are a professional translator. Translate the user's text from {{source_language}} to {{target_language}}. Return only the translation, with no extra explanation.",
  userTemplate: "{{text}}",
};

/** One attempt's terminal provider failure; only classified kinds may try the next model. */
interface PresetChainFailure {
  kind: "provider";
  code: Exclude<ProviderErrorKind, "cancelled">;
  message: string;
  fallbackAllowed: boolean;
}

interface PresetChainUnavailable {
  kind: "unavailable";
  message: string;
}

type PresetChainReason = PresetChainFailure | PresetChainUnavailable;

interface PresetTranslationValue {
  text: string;
  modelId: string;
  templateId: string | null;
}

/** Resolves a card template override against a saved preset, falling back to default when missing. */
export function resolvePresetTemplate(
  preset: Pick<TranslationPreset, "engine">,
  templateId?: string | null,
): { template: PromptTemplate; fellBackToDefault: boolean } | null {
  const engine = preset.engine;
  if (engine.kind !== "ai") {
    return null;
  }
  const templates = engine.templates;
  if (templateId) {
    const exact = templates.find((item) => item.id === templateId);
    if (exact) {
      return { template: exact, fellBackToDefault: false };
    }
  }
  const fallback = templates.find((item) => item.id === engine.defaultTemplateId);
  if (!fallback) {
    return null;
  }
  return {
    template: fallback,
    fellBackToDefault: Boolean(templateId && templateId !== fallback.id),
  };
}

/**
 * Renders template placeholders in one pass so braces inside source text stay literal.
 */
export function renderPromptTemplate(
  template: Pick<PromptTemplate, "systemTemplate" | "userTemplate">,
  params: {
    sourceLanguage: LanguageId;
    targetLanguage: LanguageId;
    text: string;
  },
): { system: string; user: string } {
  const values: Record<"source_language" | "target_language" | "text", string> = {
    source_language: getLanguageLabel(params.sourceLanguage),
    target_language: getLanguageLabel(params.targetLanguage),
    text: params.text,
  };

  const replaceOnce = (raw: string): string =>
    raw.replace(TEMPLATE_TOKEN_PATTERN, (_match, key: string) => {
      return values[key as keyof typeof values];
    });

  return {
    system: replaceOnce(template.systemTemplate),
    user: replaceOnce(template.userTemplate),
  };
}

function cancelledResult(): TranslateWithPresetResult {
  return { status: "cancelled" };
}

function failureResult(
  kind: "input" | "preset" | "credential" | "unavailable",
  message: string,
): TranslateWithPresetResult {
  return { status: "failed", error: { kind, message } };
}

function providerFailure(error: ProviderProtocolError): TranslateWithPresetResult {
  if (error.kind === "cancelled") return cancelledResult();
  return {
    status: "failed",
    error: { kind: "provider", code: error.kind, message: error.message },
  };
}

function networkFailure(): TranslateWithPresetResult {
  return {
    status: "failed",
    error: { kind: "provider", code: "network", message: t("protocol.error.networkDefault") },
  };
}

/** Exhausted retryable attempts keep the localized summary; terminal causes keep their own message. */
function chainFailureResult(failure: PresetChainFailure): TranslateWithPresetResult {
  const message = failure.fallbackAllowed
    ? t("quickTranslate.error.translationFailed", { detail: failure.message })
    : failure.message;
  return { status: "failed", error: { kind: "provider", code: failure.code, message } };
}

/**
 * Sends the caller's resolved pair and stored key to DeepL.
 * The result arrives whole: no model lookup, prompt rendering, or streaming.
 */
async function translateWithDeepL(
  preset: TranslationPreset,
  input: TranslateWithPresetInput,
  options: TranslateWithPresetOptions,
  defaults: PresetTranslatorDefaults,
): Promise<TranslateWithPresetResult> {
  const readCredential = options.readDeepLCredential ?? defaults.readDeepLCredential;
  let apiKey: string | null;
  try {
    apiKey = await readCredential(preset.id);
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    return failureResult(
      "credential",
      error instanceof Error ? error.message : t("deepl.error.missingKey"),
    );
  }
  if (options.signal?.aborted) {
    return cancelledResult();
  }
  if (!apiKey) {
    return failureResult("credential", t("deepl.error.missingKey"));
  }

  const runDeepL =
    options.deepLTranslate ??
    createDeepLClient({ privatePayloads: options.privacy !== undefined }).translate;
  try {
    const text = await runDeepL(
      {
        apiKey,
        text: input.sourceText,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
      },
      { signal: options.signal, timeoutMs: options.timeoutMs },
    );
    if (options.signal?.aborted) {
      return cancelledResult();
    }
    return { status: "success", text, modelId: null, templateId: null };
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    if (error instanceof ProviderProtocolError) return providerFailure(error);
    return networkFailure();
  }
}

/**
 * Sends the caller's resolved pair and optional server token to a saved DeepLX endpoint.
 * The result arrives whole: no model lookup, prompt rendering, or streaming.
 */
async function translateWithDeepLX(
  preset: TranslationPreset,
  input: TranslateWithPresetInput,
  options: TranslateWithPresetOptions,
  defaults: PresetTranslatorDefaults,
): Promise<TranslateWithPresetResult> {
  if (preset.engine.kind !== "deeplx") {
    return failureResult("preset", t("presets.error.engineUnsupported"));
  }
  const engine = preset.engine;

  let token: string | null = null;
  if (engine.credentialRef !== null) {
    const readToken = options.readDeepLXToken ?? defaults.readDeepLXToken;
    try {
      token = await readToken(engine.credentialRef);
    } catch (error) {
      if (options.signal?.aborted) return cancelledResult();
      return failureResult(
        "credential",
        error instanceof Error ? error.message : t("deeplx.error.tokenUnavailable"),
      );
    }
    if (options.signal?.aborted) {
      return cancelledResult();
    }
    if (token === null) {
      return failureResult("credential", t("deeplx.error.tokenUnavailable"));
    }
  }

  const runTranslate =
    options.deepLXTranslate ??
    createDeepLXClient({ privatePayloads: options.privacy !== undefined }).translate;
  try {
    const text = await runTranslate(
      {
        endpointUrl: engine.endpointUrl,
        token,
        text: input.sourceText,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
      },
      { signal: options.signal, timeoutMs: options.timeoutMs },
    );
    if (options.signal?.aborted) {
      return cancelledResult();
    }
    return { status: "success", text, modelId: null, templateId: null };
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    if (error instanceof ProviderProtocolError) return providerFailure(error);
    return networkFailure();
  }
}

/**
 * Sends the caller's resolved pair and stored key to Google Cloud Translation v2.
 * The result arrives whole: no model lookup, prompt rendering, or streaming.
 */
async function translateWithGoogleCloud(
  preset: TranslationPreset,
  input: TranslateWithPresetInput,
  options: TranslateWithPresetOptions,
  defaults: PresetTranslatorDefaults,
): Promise<TranslateWithPresetResult> {
  const readCredential = options.readGoogleCloudCredential ?? defaults.readGoogleCloudCredential;
  let apiKey: string | null;
  try {
    apiKey = await readCredential(preset.id);
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    return failureResult(
      "credential",
      error instanceof Error ? error.message : t("googleCloud.error.missingKey"),
    );
  }
  if (options.signal?.aborted) {
    return cancelledResult();
  }
  if (!apiKey) {
    return failureResult("credential", t("googleCloud.error.missingKey"));
  }

  const runTranslate =
    options.googleCloudTranslate ??
    createGoogleCloudTranslateClient({
      privatePayloads: options.privacy !== undefined,
    }).translate;
  const recordUsage = options.recordGoogleCloudUsage ?? defaults.recordGoogleCloudUsage;
  const countCharacters = options.countUsageCharacters ?? defaults.countUsageCharacters;
  try {
    const text = await runTranslate(
      {
        apiKey,
        text: input.sourceText,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
      },
      { signal: options.signal, timeoutMs: options.timeoutMs },
    );
    if (options.signal?.aborted) {
      return cancelledResult();
    }
    // Google bills the source text, so the local monthly total counts it too.
    try {
      await recordUsage(preset.id, countCharacters(input.sourceText));
    } catch (error) {
      log.warn("Could not record Google Cloud character usage.", error);
    }
    if (options.signal?.aborted) return cancelledResult();
    return { status: "success", text, modelId: null, templateId: null };
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    if (error instanceof ProviderProtocolError) return providerFailure(error);
    return networkFailure();
  }
}

/**
 * Sends the caller's resolved pair to Google's free web endpoint.
 * The result arrives whole: no credential, model lookup, prompt rendering, or streaming.
 */
async function translateWithGoogleWeb(
  input: TranslateWithPresetInput,
  options: TranslateWithPresetOptions,
): Promise<TranslateWithPresetResult> {
  const runTranslate =
    options.googleWebTranslate ??
    createGoogleWebTranslateClient({ privatePayloads: options.privacy !== undefined }).translate;
  try {
    const text = await runTranslate(
      {
        text: input.sourceText,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
      },
      { signal: options.signal, timeoutMs: options.timeoutMs },
    );
    if (options.signal?.aborted) {
      return cancelledResult();
    }
    return { status: "success", text, modelId: null, templateId: null };
  } catch (error) {
    if (options.signal?.aborted) return cancelledResult();
    if (error instanceof ProviderProtocolError) return providerFailure(error);
    return networkFailure();
  }
}

/**
 * Executes a saved preset's model chain in order with single-pass prompt rendering.
 */
async function executePresetTranslation(
  input: TranslateWithPresetInput,
  options: TranslateWithPresetOptions,
  defaults: PresetTranslatorDefaults,
): Promise<TranslateWithPresetResult> {
  if (options.signal?.aborted) {
    return cancelledResult();
  }

  const { preset, sourceText } = input;
  if (!preset.enabled) {
    return failureResult("preset", t("quickTranslate.error.presetDisabled"));
  }
  if (sourceText.trim().length === 0) {
    return failureResult("input", t("quickTranslate.error.blankInput"));
  }

  if (preset.engine.kind === "deepl") {
    return translateWithDeepL(preset, input, options, defaults);
  }

  if (preset.engine.kind === "google-cloud") {
    return translateWithGoogleCloud(preset, input, options, defaults);
  }

  if (preset.engine.kind === "google-web") {
    return translateWithGoogleWeb(input, options);
  }

  if (preset.engine.kind === "deeplx") {
    return translateWithDeepLX(preset, input, options, defaults);
  }

  const engine = preset.engine;
  const isBackTranslation = input.purpose === "back-translation";
  const effectiveTemplateId = input.templateId ?? engine.defaultTemplateId;
  const template = isBackTranslation
    ? null
    : engine.templates.find((item) => item.id === effectiveTemplateId);
  if (!isBackTranslation && !template) {
    return failureResult("preset", t("quickTranslate.error.missingTemplate"));
  }

  if (engine.modelIds.length === 0) {
    return failureResult("preset", t("quickTranslate.error.noModels"));
  }

  const { system, user } = renderPromptTemplate(
    isBackTranslation ? BACK_TRANSLATION_PROMPT : template!,
    {
      sourceLanguage: input.sourceLanguage,
      targetLanguage: input.targetLanguage,
      text: sourceText,
    },
  );

  const resolveModel = options.resolveModelRequest ?? defaults.resolveModelRequest;
  const runGeneration =
    options.streamText ??
    (options.privacy !== undefined ? privateAiClient.streamText : aiClient.streamText);
  const taskSessionId = options.sessionId?.trim() || crypto.randomUUID();
  const templateId = isBackTranslation ? null : template!.id;

  const outcome = await runChain<PresetTranslationValue, PresetChainReason, string>(
    engine.modelIds,
    async (modelId): Promise<ChainStepOutcome<PresetTranslationValue, PresetChainReason>> => {
      if (options.signal?.aborted) return { kind: "cancelled" };

      let resolved: Awaited<ReturnType<typeof resolveModel>>;
      try {
        resolved = await resolveModel(modelId);
      } catch (error) {
        if (options.signal?.aborted) return { kind: "cancelled" };
        throw error;
      }
      if (options.signal?.aborted) return { kind: "cancelled" };
      if (!resolved.ok) {
        return { kind: "unavailable", reason: { kind: "unavailable", message: resolved.reason } };
      }

      try {
        const selectedLevel = engine.thinkingLevelsByModelId?.[resolved.modelId];
        const thinkingLevel =
          selectedLevel && resolved.facts
            ? resolveRequestThinkingLevel(selectedLevel, resolved.facts)
            : undefined;
        if (options.signal?.aborted) return { kind: "cancelled" };
        const text = await runGeneration(
          resolved.connection,
          {
            modelId: resolved.modelKey,
            system,
            user,
            maxOutputTokens: positiveModelMaxTokens(resolved.maxTokens),
            ...(thinkingLevel ? { thinkingLevel } : {}),
          },
          {
            signal: options.signal,
            timeoutMs: options.timeoutMs,
            sessionId: taskSessionId,
            onText: (partial) => options.onText?.(partial),
          },
        );
        if (options.signal?.aborted) return { kind: "cancelled" };
        return { kind: "done", value: { text, modelId: resolved.modelId, templateId } };
      } catch (error) {
        if (options.signal?.aborted) return { kind: "cancelled" };
        if (error instanceof ProviderProtocolError) {
          if (error.kind === "cancelled") return { kind: "cancelled" };
          return {
            kind: "failed",
            failure: {
              kind: "provider",
              code: error.kind,
              message: error.message,
              fallbackAllowed: RETRYABLE_ERROR_KINDS.has(error.kind),
            },
          };
        }
        return {
          kind: "failed",
          failure: {
            kind: "provider",
            code: "network",
            message: t("protocol.error.networkDefault"),
            fallbackAllowed: false,
          },
        };
      }
    },
    {
      continueOn: (failure) => failure.kind === "provider" && failure.fallbackAllowed,
    },
    options.signal,
  );

  if (outcome.kind === "done") {
    return { status: "success", ...outcome.value };
  }
  if (outcome.kind === "cancelled") {
    return cancelledResult();
  }
  if (outcome.kind === "failed") {
    const failure = outcome.failure;
    if (failure.kind !== "provider") {
      return { status: "failed", error: { kind: "unavailable", message: failure.message } };
    }
    return chainFailureResult(failure);
  }
  const reason = outcome.reason;
  if (reason === null) {
    return {
      status: "failed",
      error: { kind: "unavailable", message: t("quickTranslate.error.noEligibleModel") },
    };
  }
  if (reason.kind === "provider") {
    return chainFailureResult(reason);
  }
  return {
    status: "failed",
    error: {
      kind: "unavailable",
      message: t("quickTranslate.error.translationFailed", { detail: reason.message }),
    },
  };
}

/**
 * Creates the shared preset executor. The supplied environment reads are used only when a
 * call omits the matching override, and only when the selected engine needs the read.
 */
export function createPresetTranslator(defaults: PresetTranslatorDefaults): PresetTranslator {
  return (input, options = {}) => executePresetTranslation(input, options, defaults);
}
