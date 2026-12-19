import {
  getSupportedThinkingLevels,
  type AssistantMessageEventStream,
  type Model,
  type ModelThinkingLevel,
  type ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import type {
  Api,
  SimpleStreamOptions,
  StreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import {
  stream as responsesStream,
  streamSimple as responsesStreamSimple,
} from "@earendil-works/pi-ai/api/openai-responses";
import {
  stream as anthropicStream,
  streamSimple as anthropicStreamSimple,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  stream as googleStream,
  streamSimple as googleStreamSimple,
} from "@earendil-works/pi-ai/api/google-generative-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { t } from "nsh/i18n";
import type { FetchLike } from "../../../services/http";
import { GEMINI_INTERACTIONS_API, geminiInteractionsApi } from "../apis/gemini-interactions/pi-api";
import { ProviderProtocolError, type ProviderErrorKind } from "../contracts/errors";
import type { ProviderTypeId } from "../contracts/channel";
import type {
  OfficialThinkingCatalogEntry,
  OfficialThinkingValues,
  ProviderDefinition,
} from "../contracts/provider";
import type { AiClientInput, AiClientCallOptions } from "./client";
import { createPiFetch, type PiFetchOptions } from "./pi-fetch";
import { installStructuredClone } from "./quickjs";
import { aiRegistry, type AiRegistry } from "./registry";
import { EXECUTABLE_APIS, isExecutableApi } from "./executable-apis";
import { assertSameOrigin, resolveOperation, unsupportedProtocol } from "./route";
import {
  isOfficialRoot,
  officialPiChatModels,
  officialTargetApiCompat,
  officialThinkingValues,
  resolveOfficialPiProvider,
  type OfficialPiMatch,
} from "./pi-providers";
import {
  completeThinkingLevelMap,
  effectiveThinkingFacts,
  googleThinkingScratchModel,
  usesGoogleThinkingLevel,
  validateThinkingLevelEntry,
  type ThinkingLevelRuleContext,
} from "./thinking-levels";
import type { CapabilityFlags, ModelFacts } from "../contracts/model";

// Technical fallbacks for a model whose deployment and official catalog omit limits.
// They are never written back to discovery or treated as published model facts.
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 8_192;

export interface PiModelOptions extends AiClientInput, AiClientCallOptions {
  modelId: string;
  displayName?: string | null;
  contextWindow?: number;
  maxTokens?: number;
  modelFacts?: ModelFacts;
  thinkingMode?: "default" | "off" | "level";
  /** `per-call` generates an ephemeral session ID when a session-aware factory needs one; `preserve-caller` keeps Pi's own session ID unless an explicit task ID is supplied. */
  sessionMode?: "per-call" | "preserve-caller";
  fetchImpl?: FetchLike;
  onSend?: () => void | Promise<void>;
  onError?: (error: ProviderProtocolError) => void;
  wrapFetch?: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch;
}

// The durable retry classifier matches English transport wording. Keep that signal even when the
// visible message is localized, so transient failures get the same retries in every language.
const RETRY_MARKERS: Partial<Record<ProviderErrorKind, string>> = {
  timeout: "timeout",
  network: "network_error",
  rate_limited: "rate_limit",
  server: "server_error",
};

export function providerErrorMessageForRetry(
  error: Pick<ProviderProtocolError, "kind" | "message">,
): string {
  const marker = RETRY_MARKERS[error.kind];
  return marker ? `${error.message} [${marker}]` : error.message;
}

// Capture the transport failure per stream. Pi may include provider diagnostics in error events.
function protectedStream(
  options: PiFetchOptions,
  start: (policy: {
    fetch: typeof globalThis.fetch;
    maxRetries: number;
  }) => AssistantMessageEventStream,
): AssistantMessageEventStream {
  let failure: ProviderProtocolError | undefined;
  const transport = createPiFetch({
    ...options,
    onError(error) {
      failure = error;
      options.onError?.(error);
    },
  });
  const wrapped = options.wrapFetch ? options.wrapFetch(transport) : transport;
  const source = start({ fetch: wrapped, maxRetries: 0 });
  const events = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of source) {
      if (event.type === "error") {
        if (!failure) {
          failure =
            event.reason === "aborted"
              ? new ProviderProtocolError("cancelled", t("protocol.error.cancelled"))
              : new ProviderProtocolError("invalid_response", t("protocol.error.unexpectedShape"));
          options.onError?.(failure);
        }
        event.error.errorMessage = providerErrorMessageForRetry(failure);
      }
      events.push(event);
    }
    events.end();
  })();
  return events;
}

/** Each route owns its provider and transport, even when two channels share an id in Pi. */
function googleBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return /\/v1beta$/i.test(trimmed) ? trimmed : `${trimmed}/v1beta`;
}

function anthropicBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

function stripAnthropicBeta(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    if (typeof input !== "string") return fetch(input, init);
    return fetch(input.replace(/\?beta=true$/, ""), init);
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Removes reasoning controls the SDK may synthesize when the caller deliberately sends none. */
function stripReasoningPayload(api: Api, payload: unknown): void {
  if (!isRecord(payload)) return;
  if (api === "openai-completions") {
    delete payload.reasoning_effort;
    delete payload.reasoning;
    delete payload.thinking;
    delete payload.enable_thinking;
    return;
  }
  if (api === "openai-responses") {
    delete payload.reasoning;
    return;
  }
  if (api === "anthropic-messages") {
    delete payload.thinking;
    const outputConfig = payload.output_config;
    if (isRecord(outputConfig)) {
      delete outputConfig.effort;
      if (Object.keys(outputConfig).length === 0) delete payload.output_config;
    }
    return;
  }
  if (api === "google-generative-ai") {
    for (const key of ["generationConfig", "config"]) {
      const config = payload[key];
      if (isRecord(config)) delete config.thinkingConfig;
    }
    return;
  }
  if (api === "gemini-interactions") {
    const config = payload.generation_config;
    if (isRecord(config)) {
      delete config.thinking_level;
      delete config.thinking_budget;
      if (Object.keys(config).length === 0) delete payload.generation_config;
    }
  }
}

function withPayloadPolicy<T extends StreamOptions | SimpleStreamOptions>(
  api: Api,
  settings: T,
  thinkingMode?: "default" | "off" | "level",
): T {
  const previous = settings.onPayload;
  return {
    ...settings,
    onPayload: (payload: unknown, selected: Model<Api>) => {
      const shouldStrip =
        thinkingMode === "default" ||
        (thinkingMode === undefined && (!("reasoning" in settings) || !settings.reasoning));
      if (shouldStrip) stripReasoningPayload(api, payload);
      return previous?.(payload, selected as never);
    },
  } as T;
}

interface PiBinding {
  api: Api;
  stream: (
    model: Model<Api>,
    context: TranscriptContext,
    options?: StreamOptions,
  ) => AssistantMessageEventStream;
  streamSimple: (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
}

export { EXECUTABLE_APIS, isExecutableApi };

function apiBinding(api: Api): PiBinding | null {
  if (api === "openai-completions") {
    return {
      api,
      stream: chatStream as PiBinding["stream"],
      streamSimple: chatStreamSimple as PiBinding["streamSimple"],
    };
  }
  if (api === "openai-responses") {
    return {
      api,
      stream: responsesStream as PiBinding["stream"],
      streamSimple: responsesStreamSimple as PiBinding["streamSimple"],
    };
  }
  if (api === "anthropic-messages") {
    return {
      api,
      stream: anthropicStream as PiBinding["stream"],
      streamSimple: anthropicStreamSimple as PiBinding["streamSimple"],
    };
  }
  if (api === GEMINI_INTERACTIONS_API) {
    return { api: GEMINI_INTERACTIONS_API, ...geminiInteractionsApi() };
  }
  if (api === "google-generative-ai") {
    return {
      api,
      stream: googleStream as PiBinding["stream"],
      streamSimple: googleStreamSimple as PiBinding["streamSimple"],
    };
  }
  return null;
}

function inputModalities(
  capabilities: CapabilityFlags | undefined,
  fallback: readonly string[],
): ("text" | "image")[] {
  if (!capabilities) return fallback as ("text" | "image")[];
  const values: ("text" | "image")[] = [];
  if (capabilities.text) values.push("text");
  if (capabilities.image) values.push("image");
  return values;
}

function requireModelId(rawModelId: string): string {
  const modelId = rawModelId.trim();
  if (!modelId) {
    throw new ProviderProtocolError("invalid_request", t("models.error.modelIdRequired"));
  }
  return modelId;
}

function normalizeSessionId(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function collectManagedSessionHeaders(registry: AiRegistry): ReadonlySet<string> {
  const names = new Set<string>();
  for (const entry of registry.listProviders()) {
    const header = entry.managedSessionHeader?.trim().toLowerCase();
    if (header) names.add(header);
  }
  return names;
}

function stripManagedSessionHeaders<T extends Record<string, string | null | undefined>>(
  headers: T | undefined,
  managedSessionHeaders: ReadonlySet<string>,
): T | undefined {
  if (!headers || managedSessionHeaders.size === 0) return headers;
  const entries = Object.entries(headers).filter(
    ([key]) => !managedSessionHeaders.has(key.toLowerCase()),
  );
  if (entries.length === Object.keys(headers).length) return headers;
  return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined;
}

function withCallSettings<T extends StreamOptions | SimpleStreamOptions>(
  api: Api,
  settings: T,
  thinkingMode: "default" | "off" | "level" | undefined,
  sessionId: string | undefined,
  clearUnsetSessionId: boolean,
  managedSessionHeaders: ReadonlySet<string>,
): T {
  const cleanedHeaders = stripManagedSessionHeaders(settings.headers, managedSessionHeaders);
  let base = settings;
  if (
    cleanedHeaders !== settings.headers ||
    sessionId !== undefined ||
    (clearUnsetSessionId && "sessionId" in settings)
  ) {
    const next = { ...settings } as T;
    if (cleanedHeaders !== settings.headers) {
      if (cleanedHeaders) next.headers = cleanedHeaders;
      else delete next.headers;
    }
    if (sessionId !== undefined) {
      next.sessionId = sessionId;
    } else if (clearUnsetSessionId) {
      delete next.sessionId;
    }
    base = next;
  }
  return withPayloadPolicy(api, base, thinkingMode);
}

export interface PiThinkingModelOptions {
  providerTypeId: ProviderTypeId;
  api: Api;
  baseUrl: string | null;
  modelId: string;
  displayName?: string | null;
  contextWindow?: number;
  maxTokens?: number;
  modelFacts?: ModelFacts;
}

export interface ResolvedThinkingModel {
  model: Model<Api>;
  /** Pi levels whose saved mapping can execute on this wire, in Pi order. */
  levels: ModelThinkingLevel[];
  /** Validation message for each saved row that cannot execute as configured. */
  levelErrors: Partial<Record<ModelThinkingLevel, string>>;
  /** Resolved data for validating unsaved editor rows without another lookup. */
  rules: ThinkingLevelRuleContext;
  provider: ProviderDefinition;
  official: OfficialPiMatch | null;
  configuredRoot: string;
}

/** Saved facts stay authoritative; Pi never adds back the levels they omit. */
function effectiveModelFacts(facts: ModelFacts): ModelFacts {
  return {
    ...facts,
    ...effectiveThinkingFacts({
      reasoning: facts.reasoning,
      thinkingLevels: facts.thinkingLevels,
      thinkingLevelMap: facts.thinkingLevelMap,
      thinkingLevelsCustomized: false,
      customThinkingLevelMap: null,
    }),
  };
}

/** Fills the official close value when the saved row leaves off at native conversion. */
function applyOfficialThinkingValues(
  map: ThinkingLevelMap | undefined,
  levels: readonly ModelThinkingLevel[],
  reasoning: boolean,
  officialValues: OfficialThinkingValues | null,
): ThinkingLevelMap | undefined {
  if (!reasoning || !officialValues?.off || !levels.includes("off")) return map;
  // An explicit mapping, including an exclusion, always wins over the official default.
  if (map && map.off !== undefined) return map;
  return { ...map, off: officialValues.off };
}

function toOfficialThinkingCatalogEntry(model: Model<Api>): OfficialThinkingCatalogEntry {
  return {
    api: model.api,
    reasoning: model.reasoning,
    supportedLevels: model.reasoning ? getSupportedThinkingLevels(model) : [],
    thinkingLevelMap: model.thinkingLevelMap ? { ...model.thinkingLevelMap } : null,
  };
}

/**
 * The known official catalog model for this route. A Gemini Interactions request uses the
 * Google GenerateContent catalog entry for target constraints only, never for wire fields.
 */
function targetCatalogModel(
  api: Api,
  sameIdCatalogModels: readonly Model<Api>[],
): Model<Api> | null {
  const exact = sameIdCatalogModels.find((entry) => entry.api === api);
  if (exact) return exact;
  return api === GEMINI_INTERACTIONS_API ? (sameIdCatalogModels[0] ?? null) : null;
}

interface ResolvedThinkingRoute {
  route: ReturnType<typeof resolveOperation>;
  official: OfficialPiMatch | null;
  officialModel: Model<Api> | null;
  compat: Model<Api>["compat"];
  rules: ThinkingLevelRuleContext;
}

function resolveThinkingRoute(
  options: PiThinkingModelOptions,
  registry: AiRegistry,
): ResolvedThinkingRoute {
  const id = requireModelId(options.modelId);
  const operation = { kind: "model", modelId: id } as const;
  const route = resolveOperation(
    registry,
    {
      providerTypeId: options.providerTypeId,
      api: options.api,
      baseUrl: options.baseUrl,
      credential: null,
    },
    operation,
  );
  const { api, provider, configuredRoot } = route;
  const officialRoot = isOfficialRoot(provider, configuredRoot);
  const chatModels = officialRoot ? officialPiChatModels(provider) : [];
  const official = officialRoot
    ? resolveOfficialPiProvider({
        provider,
        api,
        baseUrl: configuredRoot,
        modelId: id,
        chatModels,
      })
    : null;
  const officialModel = official?.model ?? null;
  const targetCompat = officialRoot
    ? officialTargetApiCompat({
        provider,
        api,
        baseUrl: configuredRoot,
        modelId: id,
        compat: (officialModel?.compat as Readonly<Record<string, unknown>> | undefined) ?? null,
      })
    : null;
  const baseCompat = officialModel?.compat as Readonly<Record<string, unknown>> | undefined;
  const compat = (
    targetCompat ? { ...baseCompat, ...targetCompat } : baseCompat
  ) as Model<Api>["compat"];
  const sameIdCatalogModels = officialRoot ? chatModels.filter((entry) => entry.id === id) : [];
  const officialValues = officialRoot
    ? officialThinkingValues({
        provider,
        api,
        baseUrl: configuredRoot,
        modelId: id,
        compat: (compat as Readonly<Record<string, unknown>> | undefined) ?? null,
        catalogModels: sameIdCatalogModels.map(toOfficialThinkingCatalogEntry),
      })
    : null;
  const catalogModel = targetCatalogModel(api, sameIdCatalogModels);
  const supportedLevels =
    catalogModel?.reasoning === true ? getSupportedThinkingLevels(catalogModel) : null;
  const targetValues =
    supportedLevels && catalogModel
      ? supportedLevels.map((level) => catalogModel.thinkingLevelMap?.[level] ?? level)
      : null;
  const offUnsupported =
    catalogModel !== null &&
    (catalogModel.thinkingLevelMap?.off === null || catalogModel.id === "gemini-2.5-pro");
  const googleUsesLevels =
    api === "google-generative-ai" || api === GEMINI_INTERACTIONS_API
      ? usesGoogleThinkingLevel(catalogModel ?? googleThinkingScratchModel(id))
      : false;
  const rules: ThinkingLevelRuleContext = {
    api,
    modelId: id,
    compat: (compat as Readonly<Record<string, unknown>> | undefined) ?? null,
    officialValues,
    targetValues,
    supportedLevels,
    offUnsupported,
    googleUsesLevels,
  };
  return { route, official, officialModel, compat, rules };
}

/** Resolved data for unsaved editor rows, without a model, credential, or network. */
export function resolveThinkingRuleContext(
  options: PiThinkingModelOptions,
  registry: AiRegistry = aiRegistry,
): ThinkingLevelRuleContext {
  return resolveThinkingRoute(options, registry).rules;
}

/**
 * Resolves one effective model: route, official root, catalog constraints, saved facts,
 * executable levels, and per-row errors. Editor previews and real requests share it.
 */
export function resolveThinkingModel(
  options: PiThinkingModelOptions,
  registry: AiRegistry = aiRegistry,
): ResolvedThinkingModel {
  const { route, official, officialModel, compat, rules } = resolveThinkingRoute(options, registry);
  const { connection, api, provider, configuredRoot } = route;
  const id = rules.modelId;
  const facts = options.modelFacts ? effectiveModelFacts(options.modelFacts) : undefined;
  const reasoning = facts !== undefined ? facts.reasoning : (officialModel?.reasoning ?? false);
  const rawLevels =
    facts !== undefined
      ? facts.thinkingLevels
      : reasoning && officialModel
        ? getSupportedThinkingLevels(officialModel)
        : [];
  const thinkingLevelMap = applyOfficialThinkingValues(
    facts !== undefined
      ? completeThinkingLevelMap(facts.thinkingLevels, facts.thinkingLevelMap)
      : officialModel?.thinkingLevelMap,
    rawLevels,
    reasoning,
    rules.officialValues ?? null,
  );
  const contextWindow =
    facts !== undefined
      ? (facts.contextLimit ?? DEFAULT_CONTEXT_WINDOW)
      : (options.contextWindow ?? officialModel?.contextWindow ?? DEFAULT_CONTEXT_WINDOW);
  const maxTokens =
    facts !== undefined
      ? (facts.maxTokens ?? DEFAULT_MAX_TOKENS)
      : (options.maxTokens ?? officialModel?.maxTokens ?? DEFAULT_MAX_TOKENS);
  let verifiedOfficialBaseUrl: string | undefined;
  if (officialModel?.baseUrl) {
    assertSameOrigin(configuredRoot, officialModel.baseUrl);
    verifiedOfficialBaseUrl = officialModel.baseUrl;
  }
  const rawModelBaseUrl = verifiedOfficialBaseUrl ?? connection.baseUrl;
  const resolvedModelBaseUrl =
    api === "google-generative-ai"
      ? googleBaseUrl(rawModelBaseUrl)
      : api === "anthropic-messages"
        ? anthropicBaseUrl(rawModelBaseUrl)
        : rawModelBaseUrl;
  assertSameOrigin(configuredRoot, resolvedModelBaseUrl);

  const candidate: Model<Api> = {
    ...officialModel,
    api,
    id,
    name: options.displayName ?? officialModel?.name ?? id,
    provider: officialModel?.provider ?? official?.provider.id ?? provider.id,
    baseUrl: resolvedModelBaseUrl,
    input: inputModalities(facts?.capabilities, officialModel?.input ?? ["text"]),
    reasoning,
    thinkingLevelMap,
    cost: officialModel?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat,
    contextWindow,
    maxTokens,
    headers:
      officialModel?.headers ??
      (api === "anthropic-messages" &&
      provider.id === "anthropic" &&
      isOfficialRoot(provider, configuredRoot)
        ? { "anthropic-version": "2026-10-21" }
        : undefined),
  };
  // Validate the saved rows before filtering so the editor keeps every rejection reason.
  const levelErrors: Partial<Record<ModelThinkingLevel, string>> = {};
  const levels: ModelThinkingLevel[] = [];
  for (const level of rawLevels) {
    const value = thinkingLevelMap?.[level];
    const error = validateThinkingLevelEntry(rules, {
      level,
      value,
      native: value === undefined,
    });
    if (error === null) levels.push(level);
    else levelErrors[level] = error;
  }
  const model: Model<Api> = {
    ...candidate,
    thinkingLevelMap: completeThinkingLevelMap(levels, thinkingLevelMap),
  };
  return { model, levels, levelErrors, rules, provider, official, configuredRoot };
}

export function resolvePiModel(options: PiModelOptions, registry: AiRegistry = aiRegistry) {
  installStructuredClone();
  const { model, levels, levelErrors, provider, official, configuredRoot } = resolveThinkingModel(
    options,
    registry,
  );
  const credential = options.credential?.trim() || null;
  if (!credential) throw new ProviderProtocolError("auth", t("protocol.error.keyRequired"));
  const managedSessionHeaders = collectManagedSessionHeaders(registry);
  const binding: PiBinding | null = official
    ? {
        api: model.api,
        stream: (selected, context, settings) =>
          official.provider.stream(selected, context, { ...settings, apiKey: credential }),
        streamSimple: (selected, context, settings) =>
          official.provider.streamSimple(selected, context, {
            ...settings,
            apiKey: credential,
          }),
      }
    : apiBinding(model.api);
  if (!binding) throw unsupportedProtocol();

  const acceptsFactorySession = provider.usesProviderSession === true && official !== null;
  const pinnedSessionId = acceptsFactorySession ? normalizeSessionId(options.sessionId) : undefined;
  const perCallSessionId =
    acceptsFactorySession && !pinnedSessionId && options.sessionMode !== "preserve-caller"
      ? crypto.randomUUID()
      : undefined;

  const resolveOutgoingSessionId = (callerSessionId: string | undefined): string | undefined => {
    if (!acceptsFactorySession) return callerSessionId;
    return pinnedSessionId ?? normalizeSessionId(callerSessionId) ?? perCallSessionId;
  };

  const effectiveCallModel = (selected: Model<Api> | undefined): Model<Api> => {
    if (!selected || selected === model) return model;
    return {
      ...model,
      thinkingLevelMap: selected.thinkingLevelMap ?? model.thinkingLevelMap,
    };
  };

  const transport: PiFetchOptions = {
    baseUrl: configuredRoot || model.baseUrl,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    privatePayloads: options.privatePayloads,
    fetchImpl: options.fetchImpl,
    onSend: options.onSend,
    onError: options.onError,
    wrapFetch: (fetch) => {
      const base = binding.api === "anthropic-messages" ? stripAnthropicBeta(fetch) : fetch;
      return options.wrapFetch ? options.wrapFetch(base) : base;
    },
  };
  const models = createModels();
  models.setProvider(
    createProvider<Api>({
      id: model.provider,
      baseUrl: model.baseUrl,
      models: [model],
      auth: {
        apiKey: {
          name: "Langnext",
          resolve: async () => ({ auth: { apiKey: credential }, source: "configured" }),
        },
      },
      api: {
        [binding.api]: {
          stream: (selected, context, settings) =>
            protectedStream(transport, (policy) =>
              binding.stream(
                effectiveCallModel(selected),
                context,
                withCallSettings(
                  binding.api,
                  { ...settings, ...policy },
                  options.thinkingMode,
                  resolveOutgoingSessionId(settings?.sessionId),
                  acceptsFactorySession,
                  managedSessionHeaders,
                ),
              ),
            ),
          streamSimple: (selected, context, settings) =>
            protectedStream(transport, (policy) =>
              binding.streamSimple(
                effectiveCallModel(selected),
                context,
                withCallSettings(
                  binding.api,
                  { ...settings, ...policy },
                  options.thinkingMode,
                  resolveOutgoingSessionId(settings?.sessionId),
                  acceptsFactorySession,
                  managedSessionHeaders,
                ),
              ),
            ),
        },
      },
    }),
  );
  return { models, model, levels, levelErrors, providerId: model.provider, configuredRoot };
}
