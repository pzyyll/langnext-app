import {
  aiModelChainIds,
  getIntegrationRegistry,
  runChain,
  type CapabilityChannelDefinition,
  type ChainStepOutcome,
  type ChannelBinding,
  type ChannelCollection,
  type CredentialRecord,
  type HostModels,
  type HostServices,
} from "../../framework/integrations";
import type { LanguageId } from "../../framework/languages";
import {
  DictionaryChannelError,
  type DictionaryChannelFailure,
  type DictionaryEntry,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
} from "../../integrations/dictionary";
import type { BufferedTextGenerationRequest } from "../../modules/ai/contracts/protocol";
import {
  createAiClient,
  type AiClientCallOptions,
  type AiClientInput,
} from "../../modules/ai/runtime/client";
import { createJsonHttpClient } from "../../modules/ai/runtime/http";
import { aiRegistry } from "../../modules/ai/runtime/registry";
import type { FetchLike } from "../../services/http";
import { createLogger } from "../../services/log";
import { createTextHostModels } from "../models/host-models";
import {
  resolveSavedModelRequest as resolveSavedTextModel,
  type SavedModelRequestResolution,
} from "../models/store";
import { normalizeLookupTerm } from "./lexical-query";
import { dictionaryChannels } from "./store";

const log = createLogger("dictionary/lookup");

const DEFAULT_DICTIONARY_TIMEOUT_MS = 12_000;
const MAX_CACHE_ENTRIES = 50;

/** Channel id reserved for the on-device MDict channel; its sources can change between queries. */
const LOCAL_DICTIONARY_CHANNEL_ID = "local";

export interface LookupWordRequest {
  term: string;
  contextSentence?: string;
  sourceLanguage?: LanguageId | "auto";
  explanationLanguage: string;
}

export interface LookupWordOptions {
  channels?: ChannelCollection;
  signal?: AbortSignal;
  timeoutMs?: number;
  resolveSavedModelRequest?: (modelId: string) => Promise<SavedModelRequestResolution>;
  generateText?: (
    connection: AiClientInput,
    request: BufferedTextGenerationRequest,
    options?: AiClientCallOptions,
  ) => Promise<string>;
  fetchImpl?: FetchLike;
  readCredential?: (credentialRef: string) => Promise<CredentialRecord | null>;
}

export type LookupWordOutcome =
  | { ok: true; result: DictionaryLookupResult; channelId: string }
  | { ok: false; failure: DictionaryChannelFailure };

/** Where a dictionary channel runs. An unmarked channel is on demand, like a future online book. */
export type DictionaryExecution = "on_device" | "on_demand";

export interface DictionaryChannelSource {
  id: string;
  labelKey: CapabilityChannelDefinition["labelKey"];
  execution: DictionaryExecution;
}

export type DictionaryChannelLookup =
  | { kind: "entry"; entry: DictionaryEntry; entries?: DictionaryEntry[] }
  | { kind: "not_found"; term: string }
  | { kind: "unavailable" }
  | { kind: "error"; failure: Exclude<DictionaryChannelFailure, "cancelled"> }
  | { kind: "cancelled" };

type DictionaryChannelDefinition = CapabilityChannelDefinition<
  unknown,
  DictionaryLookupInput,
  DictionaryLookupResult
>;

interface DictionaryAttempt {
  id: string;
  binding: ChannelBinding;
  definition: DictionaryChannelDefinition;
}

interface CacheEntry {
  result: DictionaryLookupResult;
  channelId: string;
}

interface InFlightEntry<T> {
  waiters: number;
  controller: AbortController;
  promise: Promise<T>;
}

const CACHE = new Map<string, CacheEntry>();
const CHANNEL_CACHE = new Map<string, DictionaryChannelLookup>();
const IN_FLIGHT = new Map<string, InFlightEntry<LookupWordOutcome>>();
const CHANNEL_IN_FLIGHT = new Map<string, InFlightEntry<DictionaryChannelLookup>>();
const COLLECTION_TAGS = new WeakMap<ChannelCollection, number>();
let nextCollectionTag = 1;

function collectionTag(channels: ChannelCollection): number {
  let tag = COLLECTION_TAGS.get(channels);
  if (tag === undefined) {
    tag = nextCollectionTag++;
    COLLECTION_TAGS.set(channels, tag);
  }
  return tag;
}

function definitionFor(
  channels: ChannelCollection,
  id: string,
): DictionaryChannelDefinition | null {
  const fromCollection = channels.definition(id) as DictionaryChannelDefinition | null;
  if (fromCollection !== null) return fromCollection;
  return (
    (getIntegrationRegistry()
      .capabilities("dictionary")
      .find((item) => item.id === id) as DictionaryChannelDefinition | undefined) ?? null
  );
}

function enabledAttempts(channels: ChannelCollection): DictionaryAttempt[] {
  const attempts: DictionaryAttempt[] = [];
  for (const id of channels.order()) {
    const binding = channels.binding(id);
    if (!binding || !binding.enabled || !binding.configured) continue;
    const definition = definitionFor(channels, id);
    if (!definition) continue;
    attempts.push({ id, binding, definition });
  }
  return attempts;
}

function dictionaryExecutionOf(definition: DictionaryChannelDefinition): DictionaryExecution {
  const marked = (definition as { dictionaryExecution?: unknown }).dictionaryExecution;
  return marked === "on_device" ? "on_device" : "on_demand";
}

/** Enabled, configured dictionary channels in collection order. */
export function listDictionaryChannels(
  options: { channels?: ChannelCollection } = {},
): DictionaryChannelSource[] {
  const channels = options.channels ?? dictionaryChannels;
  return enabledAttempts(channels).map((attempt) => ({
    id: attempt.id,
    labelKey: attempt.definition.labelKey,
    execution: dictionaryExecutionOf(attempt.definition),
  }));
}

/** Returns true when at least one dictionary channel is enabled and configured. */
export function isDictionaryConfigured(channels: ChannelCollection = dictionaryChannels): boolean {
  return enabledAttempts(channels).length > 0;
}

/** Clears cached dictionary entries. Intended for tests and manual channel resets. */
export function clearDictionaryCache(): void {
  CACHE.clear();
  CHANNEL_CACHE.clear();
}

function readCached(key: string): CacheEntry | undefined {
  const cached = CACHE.get(key);
  if (!cached) return undefined;
  CACHE.delete(key);
  CACHE.set(key, cached);
  return cached;
}

function writeCached(key: string, entry: CacheEntry): void {
  if (CACHE.has(key)) CACHE.delete(key);
  while (CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldest = CACHE.keys().next().value;
    if (oldest === undefined) break;
    CACHE.delete(oldest);
  }
  CACHE.set(key, entry);
}

async function readAttemptCredential(
  attempt: DictionaryAttempt,
  channels: ChannelCollection,
  options: LookupWordOptions,
): Promise<CredentialRecord | null> {
  if (attempt.definition.credential === null) return null;
  const ref = attempt.binding.credentialRef;
  if (ref === null) return null;
  return options.readCredential ? options.readCredential(ref) : channels.readCredential(ref);
}

async function runDictionaryAttempt(
  attempt: DictionaryAttempt,
  input: DictionaryLookupInput,
  channels: ChannelCollection,
  options: LookupWordOptions,
  models: HostModels,
): Promise<
  ChainStepOutcome<{ result: DictionaryLookupResult; channelId: string }, DictionaryChannelFailure>
> {
  const credential = await readAttemptCredential(attempt, channels, options);
  const host: HostServices = {
    credential,
    models,
    fetchImpl: options.fetchImpl,
    log,
  };

  let readiness: Awaited<ReturnType<DictionaryChannelDefinition["readiness"]>>;
  try {
    readiness = await attempt.definition.readiness(attempt.binding, host);
  } catch (error) {
    log.warn(`Dictionary channel ${attempt.id} readiness check failed`, error);
    return { kind: "unavailable", reason: "unconfigured" };
  }

  if (input.signal?.aborted) return { kind: "cancelled" };
  if (!readiness.ready) {
    const unconfigured =
      readiness.reason === "no_eligible_model" || readiness.reason === "unconfigured";
    return {
      kind: "unavailable",
      reason: unconfigured ? "unconfigured" : "unknown",
    };
  }

  try {
    const result = await attempt.definition.execute(attempt.binding, input, host);
    return { kind: "done", value: { result, channelId: attempt.id } };
  } catch (error) {
    if (input.signal?.aborted) return { kind: "cancelled" };
    if (error instanceof DictionaryChannelError) {
      return error.failure === "cancelled"
        ? { kind: "cancelled" }
        : { kind: "failed", failure: error.failure };
    }
    log.warn(`Dictionary channel ${attempt.id} execution failed`, error);
    return { kind: "failed", failure: "unknown" };
  }
}

async function executeLookupChain(
  cacheKey: string,
  channels: ChannelCollection,
  attempts: readonly DictionaryAttempt[],
  input: DictionaryLookupInput,
  options: LookupWordOptions,
  cacheCompleted: boolean,
): Promise<LookupWordOutcome> {
  const generateText =
    options.generateText ??
    (options.fetchImpl
      ? createAiClient({
          registry: aiRegistry,
          http: createJsonHttpClient({ fetchImpl: options.fetchImpl }),
        }).generateText
      : undefined);

  const models = createTextHostModels({
    purpose: "text",
    resolveSavedModelRequest: options.resolveSavedModelRequest,
    generateText,
  });

  log.debug("Running dictionary lookup", {
    term: input.term,
    hasContext: Boolean(input.contextSentence),
    channels: attempts.map((item) => item.id),
  });

  const outcome = await runChain(
    attempts,
    (attempt) => runDictionaryAttempt(attempt, input, channels, options, models),
    {
      continueOn: (failure) => failure !== "cancelled",
      continueOnValue: (value) => value.result.kind === "entry",
    },
    input.signal,
  );

  if (outcome.kind === "done" || outcome.kind === "miss") {
    if (cacheCompleted) writeCached(cacheKey, outcome.value);
    return { ok: true, ...outcome.value };
  }
  if (outcome.kind === "cancelled") {
    return { ok: false, failure: "cancelled" };
  }
  if (outcome.kind === "unavailable") {
    return { ok: false, failure: outcome.reason ?? "unconfigured" };
  }
  return { ok: false, failure: outcome.failure };
}

function awaitWithCallerSignal(
  key: string,
  entry: InFlightEntry<LookupWordOutcome>,
  signal?: AbortSignal,
): Promise<LookupWordOutcome> {
  if (!signal) {
    return entry.promise.finally(() => {
      entry.waiters = Math.max(0, entry.waiters - 1);
    });
  }
  if (signal.aborted) {
    entry.waiters = Math.max(0, entry.waiters - 1);
    if (entry.waiters === 0) entry.controller.abort();
    return Promise.resolve({ ok: false, failure: "cancelled" });
  }

  return new Promise<LookupWordOutcome>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (entry.waiters === 0) {
        entry.controller.abort();
        if (IN_FLIGHT.get(key) === entry) IN_FLIGHT.delete(key);
      }
      resolve({ ok: false, failure: "cancelled" });
    };
    signal.addEventListener("abort", onAbort, { once: true });

    void entry.promise.then((result) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      resolve(result);
    });
  });
}

/**
 * Looks up a lexical term using enabled dictionary channels in priority order,
 * sharing in-flight requests and caching successful AI-only lookups per normalized
 * query and channel config. A chain that includes a local channel stays uncached so
 * a replaced source is visible on the next query.
 */
export async function lookupWord(
  request: LookupWordRequest,
  options: LookupWordOptions = {},
): Promise<LookupWordOutcome> {
  if (options.signal?.aborted) {
    return { ok: false, failure: "cancelled" };
  }

  const normalizedTerm = normalizeLookupTerm(request.term);
  if (!normalizedTerm) {
    log.warn("Dictionary lookup skipped: normalized term was empty", {
      rawLength: request.term.length,
    });
    return { ok: false, failure: "invalid_response" };
  }

  const channels = options.channels ?? dictionaryChannels;
  const attempts = enabledAttempts(channels);
  if (attempts.length === 0) {
    return { ok: false, failure: "unconfigured" };
  }

  const trimmedContext = request.contextSentence?.trim() || undefined;
  const fingerprint = attempts
    .map((attempt) => `${attempt.id}:${JSON.stringify(attempt.binding.config)}`)
    .join("|");
  // A local source can be replaced between queries, so a chain that includes one
  // never serves a completed result; identical live requests still share.
  const localParticipates = attempts.some((attempt) => attempt.id === LOCAL_DICTIONARY_CHANNEL_ID);
  const cacheTerm = localParticipates ? normalizedTerm : normalizedTerm.toLowerCase();
  const cacheKey = [
    collectionTag(channels),
    request.explanationLanguage,
    request.sourceLanguage ?? "auto",
    cacheTerm,
    trimmedContext ?? "",
    fingerprint,
  ].join("\u0000");

  if (!localParticipates) {
    const cached = readCached(cacheKey);
    if (cached) {
      log.debug("Dictionary cache hit", { term: normalizedTerm, channelId: cached.channelId });
      return { ok: true, ...cached };
    }
  }

  let pending = IN_FLIGHT.get(cacheKey);
  if (!pending) {
    const controller = new AbortController();
    const input: DictionaryLookupInput = {
      term: normalizedTerm,
      contextSentence: trimmedContext,
      sourceLanguage: request.sourceLanguage,
      explanationLanguage: request.explanationLanguage,
      signal: controller.signal,
      timeoutMs: options.timeoutMs ?? DEFAULT_DICTIONARY_TIMEOUT_MS,
    };
    pending = {
      waiters: 0,
      controller,
      promise: executeLookupChain(
        cacheKey,
        channels,
        attempts,
        input,
        options,
        !localParticipates,
      ).finally(() => {
        if (IN_FLIGHT.get(cacheKey) === pending) {
          IN_FLIGHT.delete(cacheKey);
        }
      }),
    };
    IN_FLIGHT.set(cacheKey, pending);
  }

  pending.waiters += 1;
  return awaitWithCallerSignal(cacheKey, pending, options.signal);
}

function readChannelCached(key: string): DictionaryChannelLookup | undefined {
  const cached = CHANNEL_CACHE.get(key);
  if (!cached) return undefined;
  CHANNEL_CACHE.delete(key);
  CHANNEL_CACHE.set(key, cached);
  return cached;
}

function writeChannelCached(key: string, outcome: DictionaryChannelLookup): void {
  if (CHANNEL_CACHE.has(key)) CHANNEL_CACHE.delete(key);
  while (CHANNEL_CACHE.size >= MAX_CACHE_ENTRIES) {
    const oldest = CHANNEL_CACHE.keys().next().value;
    if (oldest === undefined) break;
    CHANNEL_CACHE.delete(oldest);
  }
  CHANNEL_CACHE.set(key, outcome);
}

function configuredModelIds(config: unknown): string[] {
  if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  const modelIds = (config as { modelIds?: unknown }).modelIds;
  if (!Array.isArray(modelIds) || !modelIds.every((id) => typeof id === "string")) return [];
  return aiModelChainIds({ modelIds });
}

function routeFingerprint(resolved: SavedModelRequestResolution): string {
  if (!resolved.ok) return `unavailable:${resolved.reason}`;
  return [
    resolved.modelKey,
    resolved.maxTokens ?? "",
    resolved.connection.providerTypeId,
    resolved.connection.protocolId,
    resolved.connection.baseUrl ?? "",
  ].join("\u0002");
}

async function channelCacheKey(
  channels: ChannelCollection,
  attempt: DictionaryAttempt,
  request: LookupWordRequest,
  normalizedTerm: string,
  options: LookupWordOptions,
): Promise<string> {
  const modelIds = configuredModelIds(attempt.binding.config);
  const routes: string[] = [];
  if (modelIds.length > 0) {
    const resolve = options.resolveSavedModelRequest ?? resolveSavedTextModel;
    for (const modelId of modelIds) {
      routes.push(routeFingerprint(await resolve(modelId)));
    }
  }
  return [
    "channel",
    String(collectionTag(channels)),
    attempt.id,
    request.explanationLanguage,
    request.sourceLanguage ?? "auto",
    normalizedTerm,
    request.contextSentence?.trim() ?? "",
    JSON.stringify(attempt.binding.config),
    routes.join("\u0001"),
  ].join("\u0000");
}

function textHostModels(options: LookupWordOptions): HostModels {
  const generateText =
    options.generateText ??
    (options.fetchImpl
      ? createAiClient({
          registry: aiRegistry,
          http: createJsonHttpClient({ fetchImpl: options.fetchImpl }),
        }).generateText
      : undefined);
  return createTextHostModels({
    purpose: "text",
    resolveSavedModelRequest: options.resolveSavedModelRequest,
    generateText,
  });
}

function toChannelLookup(
  step: ChainStepOutcome<
    { result: DictionaryLookupResult; channelId: string },
    DictionaryChannelFailure
  >,
): DictionaryChannelLookup {
  if (step.kind === "cancelled") return { kind: "cancelled" };
  if (step.kind === "unavailable") return { kind: "unavailable" };
  if (step.kind === "failed") {
    return step.failure === "cancelled"
      ? { kind: "cancelled" }
      : { kind: "error", failure: step.failure };
  }
  const result = step.value.result;
  if (result.kind === "not_found") return { kind: "not_found", term: result.term };
  return {
    kind: "entry",
    entry: result.entry,
    ...(result.entries ? { entries: result.entries } : {}),
  };
}

function rememberChannelLookup(
  execution: DictionaryExecution,
  key: string,
  outcome: DictionaryChannelLookup,
): DictionaryChannelLookup {
  if (execution === "on_demand" && (outcome.kind === "entry" || outcome.kind === "not_found")) {
    writeChannelCached(key, outcome);
  }
  return outcome;
}

function awaitChannelFlight(
  key: string,
  entry: InFlightEntry<DictionaryChannelLookup>,
  signal?: AbortSignal,
): Promise<DictionaryChannelLookup> {
  if (!signal) {
    return entry.promise.finally(() => {
      entry.waiters = Math.max(0, entry.waiters - 1);
    });
  }
  if (signal.aborted) {
    entry.waiters = Math.max(0, entry.waiters - 1);
    if (entry.waiters === 0) entry.controller.abort();
    return Promise.resolve({ kind: "cancelled" });
  }

  return new Promise<DictionaryChannelLookup>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (entry.waiters === 0) {
        entry.controller.abort();
        if (CHANNEL_IN_FLIGHT.get(key) === entry) CHANNEL_IN_FLIGHT.delete(key);
      }
      resolve({ kind: "cancelled" });
    };
    signal.addEventListener("abort", onAbort, { once: true });

    void entry.promise.then((result) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      resolve(result);
    });
  });
}

/**
 * Looks up one enabled dictionary channel. On-demand hits and misses stay in memory.
 * On-device results, errors, and cancellations do not.
 */
export async function lookupDictionaryChannel(
  channelId: string,
  request: LookupWordRequest,
  options: LookupWordOptions = {},
): Promise<DictionaryChannelLookup> {
  if (options.signal?.aborted) return { kind: "cancelled" };

  const normalizedTerm = normalizeLookupTerm(request.term);
  if (!normalizedTerm) return { kind: "error", failure: "invalid_response" };

  const channels = options.channels ?? dictionaryChannels;
  const attempt = enabledAttempts(channels).find((item) => item.id === channelId);
  if (!attempt) return { kind: "unavailable" };

  const execution = dictionaryExecutionOf(attempt.definition);
  const cacheKey = await channelCacheKey(channels, attempt, request, normalizedTerm, options);
  if (execution === "on_demand") {
    const cached = readChannelCached(cacheKey);
    if (cached) return cached;
  }

  let pending = CHANNEL_IN_FLIGHT.get(cacheKey);
  if (!pending) {
    const controller = new AbortController();
    const input: DictionaryLookupInput = {
      term: normalizedTerm,
      contextSentence: request.contextSentence?.trim() || undefined,
      sourceLanguage: request.sourceLanguage,
      explanationLanguage: request.explanationLanguage,
      signal: controller.signal,
      timeoutMs: options.timeoutMs ?? DEFAULT_DICTIONARY_TIMEOUT_MS,
    };
    const models = textHostModels(options);
    pending = {
      waiters: 0,
      controller,
      promise: runDictionaryAttempt(attempt, input, channels, options, models)
        .then((step) => rememberChannelLookup(execution, cacheKey, toChannelLookup(step)))
        .finally(() => {
          if (CHANNEL_IN_FLIGHT.get(cacheKey) === pending) CHANNEL_IN_FLIGHT.delete(cacheKey);
        }),
    };
    CHANNEL_IN_FLIGHT.set(cacheKey, pending);
  }

  pending.waiters += 1;
  return awaitChannelFlight(cacheKey, pending, options.signal);
}
