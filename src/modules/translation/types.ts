import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { LanguageId } from "../../framework/languages";
import type { ProviderErrorKind } from "../ai/contracts/errors";
import type { TextGenerationRequest } from "../ai/contracts/generation";
import type {
  AiClientInput,
  AiClientStreamOptions,
  SavedModelRequestResolution,
} from "../ai/runtime/client";
import type { DeepLTranslateInput } from "../deepl/client";
import type { DeepLXTranslateInput, DeepLXTranslateOptions } from "../deeplx/client";
import type { GoogleCloudTranslateInput } from "../google-cloud-translation/client";
import type {
  GoogleWebTranslateInput,
  GoogleWebTranslateOptions,
} from "../google-web-translation/client";

export interface PromptTemplate {
  id: string;
  name: string;
  systemTemplate: string;
  userTemplate: string;
}

export interface AiPresetEngine {
  kind: "ai";
  modelIds: string[];
  /**
   * Sparse per-model thinking level selection keyed by the local ProviderModel id.
   * A missing key means Default; only standard Pi levels are stored.
   */
  thinkingLevelsByModelId?: Record<string, ModelThinkingLevel>;
  templates: PromptTemplate[];
  defaultTemplateId: string;
}

/** DeepL engine: stores only a storage reference; the API key never lives in preset JSON. */
export interface DeepLPresetEngine {
  kind: "deepl";
  /** Null only after a restored credential-free preset waits for a local key. */
  credentialRef: string | null;
  /**
   * Opts this account into document translation. Missing on older records, which stay off.
   * Text translation does not read this flag.
   */
  documentTranslationEnabled?: boolean;
}

export interface DeepLXPresetEngine {
  kind: "deeplx";
  endpointUrl: string;
  credentialRef: string | null;
}

/** Google Cloud Translation engine: stores only a storage reference; the API key never lives in preset JSON. */
export interface GoogleCloudPresetEngine {
  kind: "google-cloud";
  /** Null only after a restored credential-free preset waits for a local key. */
  credentialRef: string | null;
}

/** Google Web engine: the free undocumented endpoint needs no stored configuration. */
export interface GoogleWebPresetEngine {
  kind: "google-web";
}

export type PresetEngine =
  | AiPresetEngine
  | DeepLPresetEngine
  | DeepLXPresetEngine
  | GoogleCloudPresetEngine
  | GoogleWebPresetEngine;

export interface TranslationPreset {
  id: string;
  name: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  engine: PresetEngine;
}

export interface TranslateWithPresetInput {
  preset: TranslationPreset;
  sourceText: string;
  /** Concrete languages resolved by the caller; a preset never stores or detects them. */
  sourceLanguage: LanguageId;
  targetLanguage: LanguageId;
  templateId?: string;
  purpose?: "back-translation";
}

export interface TranslateWithPresetOptions {
  /**
   * Marks text that must stay out of logs: document jobs and image translation
   * both use the redacted transports. Ordinary Quick Translate omits this policy.
   */
  privacy?: "document" | "image";
  /** Opaque random task session ID shared across retries/fallbacks when provided by the caller. */
  sessionId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  resolveModelRequest?: (modelId: string) => Promise<SavedModelRequestResolution>;
  /** Translation seam: one streamed generation. */
  streamText?: (
    connection: AiClientInput,
    request: TextGenerationRequest,
    options: AiClientStreamOptions,
  ) => Promise<string>;
  /** Receives the complete translated text after each streamed delta. */
  onText?: (text: string) => void;
  /** Reads a DeepL preset's stored key; defaults to the shared Presets Store. */
  readDeepLCredential?: (presetId: string) => Promise<string | null>;
  /** DeepL transport seam for isolated tests; the production adapter is built on demand. */
  deepLTranslate?: (input: DeepLTranslateInput, options?: DeepLTranslateOptions) => Promise<string>;
  readDeepLXToken?: (credentialRef: string | null) => Promise<string | null>;
  /** DeepLX transport seam for isolated tests; the production client is built on demand. */
  deepLXTranslate?: (
    input: DeepLXTranslateInput,
    options?: DeepLXTranslateOptions,
  ) => Promise<string>;
  /** Reads a Google Cloud preset's stored key; defaults to the shared Presets Store. */
  readGoogleCloudCredential?: (presetId: string) => Promise<string | null>;
  /** Google Cloud v2 transport seam for isolated tests; the production client is built on demand. */
  googleCloudTranslate?: (
    input: GoogleCloudTranslateInput,
    options?: GoogleCloudTranslateOptions,
  ) => Promise<string>;
  /** Google Web transport seam for isolated tests; the production client is built on demand. */
  googleWebTranslate?: (
    input: GoogleWebTranslateInput,
    options?: GoogleWebTranslateOptions,
  ) => Promise<string>;
  /** Adds a successful Google Cloud request's characters to the preset's local monthly usage. */
  recordGoogleCloudUsage?: (presetId: string, characters: number) => void | Promise<void>;
  /** Counts the Google Cloud source characters recorded after a successful request. */
  countUsageCharacters?: (text: string) => number;
}

export interface DeepLTranslateOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface GoogleCloudTranslateOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type TranslationError =
  | { kind: "input" | "preset" | "credential" | "unavailable"; message: string }
  | { kind: "provider"; code: Exclude<ProviderErrorKind, "cancelled">; message: string };

export type TranslateWithPresetResult =
  | {
      status: "success";
      text: string;
      /** The AI model that produced the text; null for non-AI engines. */
      modelId: string | null;
      /** The prompt template used; null when no prompt was rendered. */
      templateId: string | null;
    }
  | { status: "cancelled" }
  | { status: "failed"; error: TranslationError };

/** Environment reads the configured executor needs; `createPresetTranslator` fills them lazily. */
export interface PresetTranslatorDefaults {
  resolveModelRequest: (modelId: string) => Promise<SavedModelRequestResolution>;
  readDeepLCredential: (presetId: string) => Promise<string | null>;
  readDeepLXToken: (credentialRef: string | null) => Promise<string | null>;
  readGoogleCloudCredential: (presetId: string) => Promise<string | null>;
  recordGoogleCloudUsage: (presetId: string, characters: number) => void | Promise<void>;
  countUsageCharacters: (text: string) => number;
}

export type PresetTranslator = (
  input: TranslateWithPresetInput,
  options?: TranslateWithPresetOptions,
) => Promise<TranslateWithPresetResult>;
