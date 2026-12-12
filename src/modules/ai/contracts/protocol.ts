import type { TranslationKey } from "nsh/i18n";
import type { ProviderProtocolError } from "./errors";
import type { RemoteModelRecord } from "./model";

/** An open wire-protocol identifier, validated when a module registers and when used. */
export type ProtocolId = string;

/** A resolved request root plus a transient credential for this request only. */
export interface ProtocolConnection {
  baseUrl: string;
  credential: string | null;
}

export type RequestOperation =
  | { kind: "catalog"; queryExtras?: Record<string, string> }
  | { kind: "model"; modelId: string; stream?: boolean };

export interface TextGenerationRequest {
  modelId: string;
  system: string;
  user: string;
  temperature?: number | null;
  maxOutputTokens?: number | null;
  /** Asks the model to skip reasoning or thinking where the protocol can turn it off. */
  disableReasoning?: boolean;
}

export interface ImageInput {
  mimeType: "image/png";
  base64: string;
}

export interface ImageTextGenerationRequest {
  modelId: string;
  system: string;
  user: string;
  maxOutputTokens?: number | null;
  image: ImageInput;
}

export interface ResolvedRequestTarget {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
}

/** Optional classifier for buffered non-2xx responses; returning null falls back to defaults. */
export type ErrorResponseClassifier = (
  status: number,
  body: unknown,
) => ProviderProtocolError | null;

export interface JsonHttpOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  redirect?: "follow" | "manual" | "error";
  classifyErrorResponse?: ErrorResponseClassifier;
}

/** Event-stream call options; `timeoutMs` bounds inactivity between events, not the whole run. */
export interface JsonEventStreamOptions extends JsonHttpOptions {
  /**
   * Receives one `data:` payload from a server-sent event stream. When the response is a
   * single buffered body instead of an event stream, it receives that body once.
   */
  onEvent: (data: string) => void;
}

/** External JSON HTTP boundary that protocol modules call. */
export interface JsonHttpClient {
  getJson(
    target: ResolvedRequestTarget,
    options?: JsonHttpOptions,
  ): Promise<Record<string, unknown>>;
  postJson(
    target: ResolvedRequestTarget,
    body: Record<string, unknown>,
    options?: JsonHttpOptions,
  ): Promise<Record<string, unknown>>;
  /** Posts a body and reads the response as server-sent events, letting the caller consume as it arrives. */
  postEventStream(
    target: ResolvedRequestTarget,
    body: Record<string, unknown>,
    options: JsonEventStreamOptions,
  ): Promise<void>;
}

/** Per-call protocol context: transport plus cancellation and timeout policy. */
export interface ProtocolContext {
  http: JsonHttpClient;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Streaming protocol context: the transport plus a sink that receives the text generated so far. */
export interface StreamContext extends ProtocolContext {
  /** Receives the complete generated text after each delta, so a consumer can replace its own copy. */
  onText: (text: string) => void;
}

/** A registered wire API. It never receives provider identity, feature state, or UI. */
export interface ProtocolCapabilities {
  /** The API can generate text from a text prompt. */
  readonly text: boolean;
  /** The API can accept one image with the prompt. */
  readonly image: boolean;
}

export interface ProtocolDefinition {
  id: ProtocolId;
  labelKey: TranslationKey;
  /** Declared capabilities used to reject unsupported requests before any network call. */
  capabilities?: ProtocolCapabilities;
  resolveTarget(connection: ProtocolConnection, operation: RequestOperation): ResolvedRequestTarget;
  listModels(
    connection: ProtocolConnection,
    context: ProtocolContext,
  ): Promise<RemoteModelRecord[]>;
  /** @deprecated Generation is routed through Pi; retained for protocol-level compatibility tests. */
  generateText?(
    connection: ProtocolConnection,
    request: TextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string>;
  /** @deprecated Generation is routed through Pi. */
  generateTextFromImage?(
    connection: ProtocolConnection,
    request: ImageTextGenerationRequest,
    context: ProtocolContext,
  ): Promise<string>;
  /** @deprecated Generation is routed through Pi. */
  streamText?(
    connection: ProtocolConnection,
    request: TextGenerationRequest,
    context: StreamContext,
  ): Promise<string>;
}
