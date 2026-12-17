import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { parseStrictAiModelChain } from "../../framework/integrations/model-chain";
import { isModelThinkingLevel } from "../../modules/ai/runtime/thinking-levels";
import { normalizeDeepLXEndpoint } from "../../modules/deeplx/endpoint";
import type {
  AiPresetEngine,
  PromptTemplate,
  TranslationPreset,
} from "../../modules/translation/types";
import type { ConfigurationReader, ConfigurationResult } from "../configuration/result";
import { configurationFailure, readConfigurationItem } from "../configuration/result";

export const PRESETS_STORAGE_KEY = "presets.v1.items";

const SECTION = "presets" as const;

export interface PortableAiPresetEngine {
  kind: "ai";
  modelIds: string[];
  thinkingLevelsByModelId?: Record<string, ModelThinkingLevel>;
  templates: PromptTemplate[];
  defaultTemplateId: string;
}

export type PortablePresetEngine =
  | PortableAiPresetEngine
  | { kind: "deepl" }
  | { kind: "deeplx"; endpointUrl: string }
  | { kind: "google-cloud" }
  | { kind: "google-web" };

export interface PortablePreset {
  id: string;
  name: string;
  enabled: boolean;
  engine: PortablePresetEngine;
}

export interface PresetConfiguration {
  items: PortablePreset[];
}

type Validation<T> = { ok: true; value: T } | { ok: false; code: "malformed" };

function malformed<T>(): Validation<T> {
  return { ok: false, code: "malformed" };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidAiEngine(engine: Record<string, unknown>): boolean {
  if (engine.kind !== "ai") return false;
  if (!Array.isArray(engine.modelIds) || engine.modelIds.length === 0) return false;
  if (engine.modelIds.some((id) => typeof id !== "string" || id.trim().length === 0)) return false;

  const thinkingLevels = engine.thinkingLevelsByModelId;
  if (thinkingLevels !== undefined) {
    if (!isPlainObject(thinkingLevels)) return false;
    for (const [modelId, level] of Object.entries(thinkingLevels)) {
      if (modelId.trim().length === 0) return false;
      if (typeof level !== "string" || !isModelThinkingLevel(level)) return false;
    }
  }

  if (!Array.isArray(engine.templates) || engine.templates.length === 0) return false;
  const tplIds = new Set<string>();
  for (const tpl of engine.templates) {
    if (!isPlainObject(tpl)) return false;
    if (typeof tpl.id !== "string" || tpl.id.trim().length === 0) return false;
    if (tplIds.has(tpl.id)) return false;
    if (typeof tpl.name !== "string" || tpl.name.trim().length === 0) return false;
    if (typeof tpl.systemTemplate !== "string" || typeof tpl.userTemplate !== "string") {
      return false;
    }
    tplIds.add(tpl.id);
  }
  if (typeof engine.defaultTemplateId !== "string" || !tplIds.has(engine.defaultTemplateId)) {
    return false;
  }
  return true;
}

type CredentialEngineKind = "deepl" | "google-cloud";

function isValidCredentialEngine(
  engine: Record<string, unknown>,
  kind: CredentialEngineKind,
): boolean {
  const ref = engine.credentialRef;
  return (
    engine.kind === kind && (ref === null || (typeof ref === "string" && ref.trim().length > 0))
  );
}

/** A DeepL record may omit the opt-in; only a real boolean is otherwise accepted. */
function isValidDeepLEngine(engine: Record<string, unknown>): boolean {
  if (!isValidCredentialEngine(engine, "deepl")) return false;
  const flag = engine.documentTranslationEnabled;
  return flag === undefined || typeof flag === "boolean";
}

export function isValidStoredPreset(value: unknown): value is TranslationPreset {
  if (!isPlainObject(value)) return false;
  if (typeof value.id !== "string" || value.id.trim().length === 0) return false;
  if (typeof value.name !== "string" || value.name.trim().length === 0) return false;
  if (typeof value.enabled !== "boolean") return false;
  if (typeof value.createdAt !== "string" || typeof value.updatedAt !== "string") return false;
  if (!isPlainObject(value.engine)) return false;
  if (value.engine.kind === "ai") return isValidAiEngine(value.engine);
  if (value.engine.kind === "deepl") return isValidDeepLEngine(value.engine);
  if (value.engine.kind === "deeplx") {
    if (typeof value.engine.endpointUrl !== "string") return false;
    if (normalizeDeepLXEndpoint(value.engine.endpointUrl) === null) return false;
    const ref = value.engine.credentialRef;
    return ref === null || (typeof ref === "string" && ref.trim().length > 0);
  }
  if (value.engine.kind === "google-cloud") {
    return isValidCredentialEngine(value.engine, "google-cloud");
  }
  // Google Web stores no configuration: the engine tag is the whole record.
  if (value.engine.kind === "google-web") return true;
  return false;
}

export type PresetEnvelopeParse =
  | { ok: true; items: unknown[] }
  | { ok: false; code: "malformed" | "unsupported_version" };

/** Shared versioned-envelope parse for the local store and strict capture. */
export function parsePresetEnvelope(raw: string): PresetEnvelopeParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "malformed" };
  }
  if (!isPlainObject(parsed)) return { ok: false, code: "malformed" };
  if (typeof parsed.version !== "number") return { ok: false, code: "malformed" };
  if (parsed.version !== 1) return { ok: false, code: "unsupported_version" };
  if (!Array.isArray(parsed.items)) return { ok: false, code: "malformed" };
  return { ok: true, items: parsed.items };
}

const KNOWN_ENGINE_KINDS = new Set(["ai", "deepl", "deeplx", "google-cloud", "google-web"]);

function projectAiPresetEngine(engine: AiPresetEngine): Validation<PortableAiPresetEngine> {
  const chain = parseStrictAiModelChain(engine);
  if (!chain.ok) return malformed();
  const templates: PromptTemplate[] = engine.templates.map((template) => ({
    id: template.id,
    name: template.name,
    systemTemplate: template.systemTemplate,
    userTemplate: template.userTemplate,
  }));
  return {
    ok: true,
    value: {
      kind: "ai",
      modelIds: [...chain.value.modelIds],
      ...(chain.value.thinkingLevelsByModelId === undefined
        ? {}
        : { thinkingLevelsByModelId: chain.value.thinkingLevelsByModelId }),
      templates,
      defaultTemplateId: engine.defaultTemplateId,
    },
  };
}

function projectPresetEngine(
  engine: TranslationPreset["engine"],
): Validation<PortablePresetEngine> {
  if (engine.kind === "ai") return projectAiPresetEngine(engine);
  if (engine.kind === "deepl") return { ok: true, value: { kind: "deepl" } };
  if (engine.kind === "google-cloud") return { ok: true, value: { kind: "google-cloud" } };
  if (engine.kind === "google-web") return { ok: true, value: { kind: "google-web" } };
  const endpointUrl = normalizeDeepLXEndpoint(engine.endpointUrl);
  if (endpointUrl === null) return malformed();
  return { ok: true, value: { kind: "deeplx", endpointUrl } };
}

export async function readPresetConfiguration(
  reader: ConfigurationReader,
): Promise<ConfigurationResult<PresetConfiguration>> {
  const read = await readConfigurationItem(reader, PRESETS_STORAGE_KEY, SECTION);
  if (!read.ok) return read;
  if (read.value === null) return { ok: true, value: { items: [] } };
  const envelope = parsePresetEnvelope(read.value);
  if (!envelope.ok) return configurationFailure(SECTION, envelope.code);

  const items: PortablePreset[] = [];
  const seenIds = new Set<string>();
  for (const entry of envelope.items) {
    if (isPlainObject(entry) && isPlainObject(entry.engine)) {
      const kind = entry.engine.kind;
      if (typeof kind === "string" && !KNOWN_ENGINE_KINDS.has(kind)) {
        return configurationFailure(SECTION, "unsupported_kind");
      }
    }
    if (!isValidStoredPreset(entry)) return configurationFailure(SECTION, "malformed");
    if (seenIds.has(entry.id)) return configurationFailure(SECTION, "malformed");
    seenIds.add(entry.id);
    const engine = projectPresetEngine(entry.engine);
    if (!engine.ok) return configurationFailure(SECTION, engine.code);
    items.push({ id: entry.id, name: entry.name, enabled: entry.enabled, engine: engine.value });
  }
  return { ok: true, value: { items } };
}
