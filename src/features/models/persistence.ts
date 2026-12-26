import type { Api, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ProviderChannel } from "../../modules/ai/contracts/channel";
import type {
  CapabilityFlags,
  ProviderModel,
  ProviderModelOrigin,
} from "../../modules/ai/contracts/model";
import { resolveThinkingRuleContext } from "../../modules/ai/runtime/pi-model";
import { aiRegistry } from "../../modules/ai/runtime/registry";
import {
  isModelThinkingLevel,
  validateThinkingLevelEntry,
  type ThinkingLevelMap,
} from "../../modules/ai/runtime/thinking-levels";
import type {
  ConfigurationIssueCode,
  ConfigurationReader,
  ConfigurationResult,
} from "../configuration/result";
import { configurationFailure, readConfigurationItem } from "../configuration/result";
import { inspectBaseUrl } from "./connection";
import { resolveEffectiveApi } from "./model-helpers";

export const PROVIDERS_STORAGE_KEY = "models.v2.providers";
export const MODELS_STORAGE_KEY = "models.v2.items";

const SECTION = "models" as const;

export interface PortableProvider {
  id: string;
  presetId: string;
  displayName: string;
  defaultApi: Api;
  baseUrl: string | null;
  enabled: boolean;
}

export interface PortableModel {
  id: string;
  providerId: string;
  modelKey: string;
  origin: ProviderModelOrigin;
  keepWhenUnused: boolean;
  enabled: boolean;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  capabilities: CapabilityFlags;
  contextLimit: number | null;
  maxTokens: number | null;
  thinkingLevelsCustomized: boolean;
  customThinkingLevelMap: ThinkingLevelMap | null;
}

export interface ModelConfiguration {
  providers: PortableProvider[];
  items: PortableModel[];
}

type Validation<T> = { ok: true; value: T } | { ok: false; code: ConfigurationIssueCode };

function malformed<T>(): Validation<T> {
  return { ok: false, code: "malformed" };
}

function unsupportedKind<T>(): Validation<T> {
  return { ok: false, code: "unsupported_kind" };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecordId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNullableLimit(value: unknown): value is number | null {
  return value === null || isPositiveSafeInteger(value);
}

function isCapabilities(value: unknown): value is CapabilityFlags {
  return (
    isPlainObject(value) &&
    typeof value.text === "boolean" &&
    typeof value.image === "boolean" &&
    typeof value.pdf === "boolean" &&
    typeof value.video === "boolean"
  );
}

function isThinkingLevelMap(value: unknown): value is ThinkingLevelMap {
  if (!isPlainObject(value)) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (!isModelThinkingLevel(key)) return false;
    if (entry !== null && typeof entry !== "string") return false;
  }
  return true;
}

function isThinkingLevelArray(value: unknown): value is ModelThinkingLevel[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || !isModelThinkingLevel(entry)) return false;
    if (seen.has(entry)) return false;
    seen.add(entry);
  }
  return true;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function copyThinkingLevelMap(map: ThinkingLevelMap): ThinkingLevelMap {
  const copy: Record<string, string | null> = {};
  for (const key of Object.keys(map).sort(compareCodeUnits)) {
    copy[key] = map[key as ModelThinkingLevel] ?? null;
  }
  return copy as ThinkingLevelMap;
}

function copyCapabilities(value: CapabilityFlags): CapabilityFlags {
  return { text: value.text, image: value.image, pdf: value.pdf, video: value.video };
}

function decodeProviderRecord(value: unknown): ProviderChannel | null {
  if (!isPlainObject(value)) return null;
  const {
    id,
    presetId,
    displayName,
    defaultApi,
    baseUrl,
    hasCredential,
    enabled,
    sortOrder,
    revision,
    insecureHttpConfirmedAt,
    modelsLastSyncedAt,
    modelsLastSyncError,
    createdAt,
    updatedAt,
  } = value;
  if (!isRecordId(id) || !isRecordId(presetId)) return null;
  if (typeof displayName !== "string" || displayName.trim().length === 0) return null;
  if (typeof defaultApi !== "string" || defaultApi.length === 0) return null;
  if (!isNullableString(baseUrl)) return null;
  if (typeof hasCredential !== "boolean" || typeof enabled !== "boolean") return null;
  if (typeof sortOrder !== "number" || !Number.isSafeInteger(sortOrder) || sortOrder < 0) {
    return null;
  }
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    return null;
  }
  if (
    !isNullableString(insecureHttpConfirmedAt) ||
    !isNullableString(modelsLastSyncedAt) ||
    !isNullableString(modelsLastSyncError)
  ) {
    return null;
  }
  if (typeof createdAt !== "string" || typeof updatedAt !== "string") return null;
  return {
    id,
    presetId,
    displayName,
    defaultApi: defaultApi as Api,
    baseUrl,
    hasCredential,
    enabled,
    sortOrder,
    revision,
    insecureHttpConfirmedAt,
    modelsLastSyncedAt,
    modelsLastSyncError,
    createdAt,
    updatedAt,
  };
}

function decodeModelRecord(value: unknown): ProviderModel | null {
  if (!isPlainObject(value)) return null;
  const id = value.id;
  const providerId = value.providerId;
  const modelKey = value.modelKey;
  const modelType = value.modelType;
  if (modelType !== undefined && modelType !== "generation" && modelType !== "embedding")
    return null;
  const origin = value.origin;
  if (!isRecordId(id) || !isRecordId(providerId)) return null;
  if (typeof modelKey !== "string" || modelKey.trim().length === 0) return null;
  if (origin !== "remote" && origin !== "manual") return null;
  if (typeof value.enabled !== "boolean") return null;
  if (!isCapabilities(value.capabilities)) return null;

  const keepWhenUnused = value.keepWhenUnused === undefined ? true : value.keepWhenUnused;
  if (typeof keepWhenUnused !== "boolean") return null;

  const syncStatus = value.syncStatus === undefined ? "active" : value.syncStatus;
  if (syncStatus !== "active" && syncStatus !== "missing") return null;

  const displayName = value.displayName === undefined ? null : value.displayName;
  if (!isNullableString(displayName)) return null;
  const displayNameOverride =
    value.displayNameOverride === undefined ? null : value.displayNameOverride;
  if (!isNullableString(displayNameOverride)) return null;
  const apiOverride = value.apiOverride === undefined ? null : value.apiOverride;
  if (!isNullableString(apiOverride)) return null;

  const contextLimit = value.contextLimit === undefined ? null : value.contextLimit;
  if (!isNullableLimit(contextLimit)) return null;
  const maxTokens = value.maxTokens === undefined ? null : value.maxTokens;
  if (!isNullableLimit(maxTokens)) return null;

  const reasoning = value.reasoning === undefined ? false : value.reasoning;
  if (typeof reasoning !== "boolean") return null;
  const thinkingLevels = value.thinkingLevels === undefined ? [] : value.thinkingLevels;
  if (!isThinkingLevelArray(thinkingLevels)) return null;
  const thinkingLevelMap = value.thinkingLevelMap === undefined ? null : value.thinkingLevelMap;
  if (thinkingLevelMap !== null && !isThinkingLevelMap(thinkingLevelMap)) return null;
  const thinkingLevelsCustomized =
    value.thinkingLevelsCustomized === undefined ? false : value.thinkingLevelsCustomized;
  if (typeof thinkingLevelsCustomized !== "boolean") return null;
  const customThinkingLevelMap =
    value.customThinkingLevelMap === undefined ? null : value.customThinkingLevelMap;
  if (customThinkingLevelMap !== null && !isThinkingLevelMap(customThinkingLevelMap)) {
    return null;
  }

  const lastSeenAt = value.lastSeenAt === undefined ? null : value.lastSeenAt;
  if (!isNullableString(lastSeenAt)) return null;
  if (typeof value.createdAt !== "string" || typeof value.updatedAt !== "string") return null;

  return {
    id,
    providerId,
    modelKey,
    modelType,
    origin,
    syncStatus,
    enabled: value.enabled,
    keepWhenUnused,
    displayName,
    displayNameOverride,
    apiOverride: apiOverride as Api | null,
    capabilities: copyCapabilities(value.capabilities),
    contextLimit,
    maxTokens,
    reasoning,
    thinkingLevels: [...thinkingLevels],
    thinkingLevelMap: thinkingLevelMap === null ? null : copyThinkingLevelMap(thinkingLevelMap),
    thinkingLevelsCustomized,
    customThinkingLevelMap:
      customThinkingLevelMap === null ? null : copyThinkingLevelMap(customThinkingLevelMap),
    lastSeenAt,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function encodeProviderRecord(item: ProviderChannel): Record<string, unknown> {
  return {
    id: item.id,
    presetId: item.presetId,
    displayName: item.displayName,
    defaultApi: item.defaultApi,
    baseUrl: item.baseUrl,
    hasCredential: item.hasCredential,
    enabled: item.enabled,
    sortOrder: item.sortOrder,
    revision: item.revision,
    insecureHttpConfirmedAt: item.insecureHttpConfirmedAt,
    modelsLastSyncedAt: item.modelsLastSyncedAt,
    modelsLastSyncError: item.modelsLastSyncError,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function encodeModelRecord(item: ProviderModel): Record<string, unknown> {
  return {
    id: item.id,
    providerId: item.providerId,
    modelType: item.modelType,
    modelKey: item.modelKey,
    origin: item.origin,
    syncStatus: item.syncStatus,
    enabled: item.enabled,
    keepWhenUnused: item.keepWhenUnused ?? true,
    displayName: item.displayName,
    displayNameOverride: item.displayNameOverride,
    apiOverride: item.apiOverride,
    capabilities: copyCapabilities(item.capabilities),
    contextLimit: item.contextLimit,
    maxTokens: item.maxTokens,
    reasoning: item.reasoning,
    thinkingLevels: [...item.thinkingLevels],
    thinkingLevelMap:
      item.thinkingLevelMap === null ? null : copyThinkingLevelMap(item.thinkingLevelMap),
    thinkingLevelsCustomized: item.thinkingLevelsCustomized,
    customThinkingLevelMap:
      item.customThinkingLevelMap === null
        ? null
        : copyThinkingLevelMap(item.customThinkingLevelMap),
    lastSeenAt: item.lastSeenAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function decodeStoredProviders(raw: string | null): ProviderChannel[] {
  if (raw === null || raw.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const providers: ProviderChannel[] = [];
  for (const entry of parsed) {
    const decoded = decodeProviderRecord(entry);
    if (decoded !== null) providers.push(decoded);
  }
  return providers;
}

export function decodeStoredModels(raw: string | null): ProviderModel[] {
  if (raw === null || raw.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const models: ProviderModel[] = [];
  for (const entry of parsed) {
    const decoded = decodeModelRecord(entry);
    if (decoded !== null) models.push(decoded);
  }
  return models;
}

export function encodeStoredProviders(providers: readonly ProviderChannel[]): string {
  return JSON.stringify(providers.map(encodeProviderRecord));
}

export function encodeStoredModels(models: readonly ProviderModel[]): string {
  return JSON.stringify(models.map(encodeModelRecord));
}

function validatePortableBaseUrl(raw: string): Validation<string> {
  const check = inspectBaseUrl(raw);
  if (!check.ok || check.normalizedBaseUrl === null) return malformed();
  let parsed: URL;
  try {
    parsed = new URL(check.normalizedBaseUrl);
  } catch {
    return malformed();
  }
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return { ok: false, code: "unsafe_endpoint" };
  }
  return { ok: true, value: check.normalizedBaseUrl };
}

function parseStrictProviders(raw: string | null): Validation<ProviderChannel[]> {
  if (raw === null) return { ok: true, value: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return malformed();
  }
  if (!Array.isArray(parsed)) return malformed();
  const providers: ProviderChannel[] = [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    const record = decodeProviderRecord(entry);
    if (record === null) return malformed();
    if (seen.has(record.id)) return malformed();
    seen.add(record.id);
    let supported = false;
    try {
      aiRegistry.getProvider(record.presetId);
      supported = aiRegistry.isApiSupported(record.presetId, record.defaultApi);
    } catch {
      return unsupportedKind();
    }
    if (!supported) return unsupportedKind();
    if (record.baseUrl !== null) {
      const url = validatePortableBaseUrl(record.baseUrl);
      if (!url.ok) return { ok: false, code: url.code };
      record.baseUrl = url.value;
    }
    providers.push(record);
  }
  return { ok: true, value: providers };
}

function customThinkingMapIsValid(model: ProviderModel, provider: ProviderChannel): boolean {
  const map = model.customThinkingLevelMap;
  if (map === null) return true;
  const keys = Object.keys(map);
  if (keys.length === 0) return true;
  let rules;
  try {
    rules = resolveThinkingRuleContext({
      providerTypeId: provider.presetId,
      api: resolveEffectiveApi(model, provider.defaultApi),
      baseUrl: provider.baseUrl,
      modelId: model.modelKey,
    });
  } catch {
    return false;
  }
  for (const key of keys) {
    if (!isModelThinkingLevel(key)) return false;
    const value = map[key];
    if (value === undefined || value === null) continue;
    const error = validateThinkingLevelEntry(rules, {
      level: key,
      value,
      native: value.trim() === "",
    });
    if (error !== null) return false;
  }
  return true;
}

function parseStrictModels(
  raw: string | null,
  providersById: ReadonlyMap<string, ProviderChannel>,
): Validation<ProviderModel[]> {
  if (raw === null) return { ok: true, value: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return malformed();
  }
  if (!Array.isArray(parsed)) return malformed();
  const models: ProviderModel[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const entry of parsed) {
    const record = decodeModelRecord(entry);
    if (record === null) return malformed();
    if (seenIds.has(record.id)) return malformed();
    seenIds.add(record.id);
    const provider = providersById.get(record.providerId);
    if (provider === undefined) return { ok: false, code: "broken_reference" };
    const key = `${record.providerId}\u0000${record.modelKey}`;
    if (seenKeys.has(key)) return malformed();
    seenKeys.add(key);
    if (record.apiOverride !== null) {
      let supported = false;
      try {
        supported = aiRegistry.isApiSupported(provider.presetId, record.apiOverride);
      } catch {
        return unsupportedKind();
      }
      if (!supported) return unsupportedKind();
    }
    models.push(record);
  }
  for (const record of models) {
    const provider = providersById.get(record.providerId)!;
    if (!customThinkingMapIsValid(record, provider)) return malformed();
  }
  return { ok: true, value: models };
}

function portableProvider(record: ProviderChannel): PortableProvider {
  return {
    id: record.id,
    presetId: record.presetId,
    displayName: record.displayName,
    defaultApi: record.defaultApi,
    baseUrl: record.baseUrl,
    enabled: record.enabled,
  };
}

function portableModel(record: ProviderModel): PortableModel {
  return {
    id: record.id,
    providerId: record.providerId,
    ...(record.modelType ? { modelType: record.modelType } : {}),
    modelKey: record.modelKey,
    origin: record.origin,
    keepWhenUnused: record.keepWhenUnused === true,
    enabled: record.enabled,
    displayNameOverride: record.displayNameOverride,
    apiOverride: record.apiOverride,
    capabilities: copyCapabilities(record.capabilities),
    contextLimit: record.contextLimit,
    maxTokens: record.maxTokens,
    thinkingLevelsCustomized: record.thinkingLevelsCustomized,
    customThinkingLevelMap:
      record.customThinkingLevelMap === null
        ? null
        : copyThinkingLevelMap(record.customThinkingLevelMap),
  };
}

export async function readModelConfiguration(
  reader: ConfigurationReader,
  referencedIds: ReadonlySet<string>,
): Promise<ConfigurationResult<ModelConfiguration>> {
  const providersRead = await readConfigurationItem(reader, PROVIDERS_STORAGE_KEY, SECTION);
  if (!providersRead.ok) return providersRead;
  const providersParsed = parseStrictProviders(providersRead.value);
  if (!providersParsed.ok) return configurationFailure(SECTION, providersParsed.code);
  const providers = providersParsed.value;

  const modelsRead = await readConfigurationItem(reader, MODELS_STORAGE_KEY, SECTION);
  if (!modelsRead.ok) return modelsRead;
  const providersById = new Map(providers.map((provider) => [provider.id, provider]));
  const modelsParsed = parseStrictModels(modelsRead.value, providersById);
  if (!modelsParsed.ok) return configurationFailure(SECTION, modelsParsed.code);
  const models = modelsParsed.value;

  const modelIds = new Set(models.map((item) => item.id));
  for (const referencedId of referencedIds) {
    if (!modelIds.has(referencedId)) return configurationFailure(SECTION, "broken_reference");
  }

  const sortedProviders = [...providers].sort(
    (left, right) => left.sortOrder - right.sortOrder || compareCodeUnits(left.id, right.id),
  );
  const providerOrder = new Map(sortedProviders.map((provider, index) => [provider.id, index]));
  const keptModels = models
    .filter(
      (item) =>
        item.origin === "manual" ||
        item.keepWhenUnused === true ||
        item.enabled ||
        referencedIds.has(item.id),
    )
    .sort(
      (left, right) =>
        providerOrder.get(left.providerId)! - providerOrder.get(right.providerId)! ||
        compareCodeUnits(left.id, right.id),
    );

  return {
    ok: true,
    value: {
      providers: sortedProviders.map(portableProvider),
      items: keptModels.map(portableModel),
    },
  };
}
