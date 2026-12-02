// ABOUTME: Integration contracts shared by the framework, integration implementations, and features.
// ABOUTME: Framework code stays free of feature and app imports, so a runtime loader can reuse it.
import type { ImageAsset, JSX } from "nsh";
import type { TranslationKey } from "nsh/i18n";
import type { StructuredOutputRequest } from "../../modules/ai/contracts/json-schema";
import type { FetchLike } from "../../services/http";
import type { Logger } from "../../services/log";

/** The four definition axes the app assembles at startup. */
export type IntegrationAxis = "protocol" | "provider" | "provider-presentation" | "capability";

/** Capability domains that render through one shared settings host. */
export type CapabilityId = "tts" | "ocr" | "detect" | "dictionary";

/** Which saved-model purpose a capability asks for. */
export type ModelPurpose = "text" | "image";

/** Identity every definition carries into lists and detail views. */
export interface IntegrationMeta {
  id: string;
  labelKey: TranslationKey;
  icon: ImageAsset;
  /** Defaults to `monochrome`; `brand` keeps the asset's own colors. */
  iconTone?: "brand" | "monochrome";
}

/** Parses one stored or drafted configuration value and supplies the channel defaults. */
export interface ConfigSchema<C> {
  parse(raw: unknown): C | null;
  defaults(): C;
}

/** One credential input a definition renders and stores in the vault. */
export interface CredentialField {
  key: string;
  labelKey: TranslationKey;
  masked: boolean;
}

/** A channel's credential values; it never enters the configuration record or a log. */
export type CredentialRecord = Readonly<Record<string, string>>;

/** One channel as the host and a definition see it. */
export interface ChannelBinding<C = unknown> {
  enabled: boolean;
  configured: boolean;
  config: C;
  credentialRef: string | null;
}

/** One saved model the host offers to a channel's Settings component. */
export interface ModelChoiceOption {
  id: string;
  channelId: string;
  modelKey: string;
  label: string;
}

/** Whether a saved model can serve a purpose, with its label and reason when it cannot. */
export type ModelBindingStatus =
  | { ok: true; label: string }
  | { ok: false; reason: string; label?: string };

/** The protocol route plus transient credential a model call runs with. */
export interface ModelConnectionRoute {
  providerTypeId: string;
  protocolId: string;
  baseUrl: string | null;
  credential: string | null;
}

/** A saved model resolved to a callable route, or the reason it is unavailable. */
export type ResolvedModelRoute =
  | {
      ok: true;
      modelId: string;
      modelKey: string;
      maxTokens?: number | null;
      connection: ModelConnectionRoute;
    }
  | { ok: false; reason: string };

/** Text request a capability sends through a saved model. */
export interface HostTextRequest {
  modelId: string;
  system: string;
  user: string;
  maxOutputTokens?: number | null;
  disableReasoning?: boolean;
  structuredOutput?: StructuredOutputRequest;
}

/** Image request a capability sends through a saved model. */
export interface HostImageRequest {
  modelId: string;
  system: string;
  user: string;
  maxOutputTokens?: number | null;
  image: { mimeType: "image/png"; base64: string };
}

/** One call's cancellation and timeout policy. */
export interface HostCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** AI access a capability definition receives for one call. */
export interface HostModels {
  resolveSaved(modelId: string, purpose: ModelPurpose): Promise<ResolvedModelRoute>;
  generateText(
    connection: ModelConnectionRoute,
    request: HostTextRequest,
    options?: HostCallOptions,
  ): Promise<string>;
  generateTextFromImage(
    connection: ModelConnectionRoute,
    request: HostImageRequest,
    options?: HostCallOptions,
  ): Promise<string>;
}

/** Audio playback a channel uses for its settings sample. */
export interface ChannelAudioHost {
  canPlay(): Promise<boolean>;
  playMp3(
    bytes: Uint8Array,
    hooks?: { onPlaying?: () => void },
  ): { stop(): void; result: Promise<{ status: "ended" | "stopped" | "failed" }> };
}

/** Host-owned controls a definition's Settings component may use. */
export interface ChannelSettingsHost {
  /** Reports whether a sample preview holds playback; the host locks editing and Save. */
  onPreviewBusyChange?: (busy: boolean) => void;
  modelChoices?: () => readonly ModelChoiceOption[];
  resolveModelBinding?: (modelId: string, purpose: ModelPurpose) => ModelBindingStatus;
  onManageModels?: () => void;
  onDialogOpenChange: (open: boolean) => void;
  readSavedCredential(): Promise<CredentialRecord | null>;
  audio?: ChannelAudioHost;
}

/** Controlled values a definition's Settings component renders and reports. */
export interface ChannelSettingsProps<C = unknown> {
  /** The current settings: a draft for manual save, otherwise the saved values. */
  binding: ChannelBinding<C>;
  /** The saved binding, for rules that compare a draft with what is stored. */
  savedBinding: ChannelBinding<C>;
  compact: boolean;
  disabled: boolean;
  savedCredential: boolean;
  credentialState: "unknown" | "readable" | "missing";
  credentialDraft: CredentialRecord;
  host: ChannelSettingsHost;
  /** Update the draft, or return whether the automatic write succeeded. */
  onChange(patch: Partial<C>): void | Promise<boolean>;
  onCredentialChange(field: string, value: string): void;
  onClearCredential(): void;
}

/** Resolvers a list summary may use without importing feature state. */
export interface ChannelDescribeHost {
  resolveModelBinding?: (modelId: string, purpose: ModelPurpose) => ModelBindingStatus;
}

/** Values one Save-availability check sees before the host writes anything. */
export interface ChannelSaveDraft<C = unknown> {
  config: C;
  credentialDraft: CredentialRecord;
  savedBinding: ChannelBinding<C>;
  /** Whether the saved credential record can be read; false when there is no saved reference. */
  credentialReadable: boolean;
  resolveModelBinding?: (modelId: string, purpose: ModelPurpose) => ModelBindingStatus;
}

/** Everything one capability call receives: its credential plus host services. */
export interface HostServices {
  /** Credential read for this single channel call; never exposes other channel refs. */
  credential: CredentialRecord | null;
  models: HostModels;
  fetchImpl?: FetchLike;
  log: Logger;
}

/** Whether a configured channel can run now, and why not when it cannot. */
export type Readiness = { ready: true } | { ready: false; reason: string };

/** A configuration or credential validation result. */
export type ValidationResult = { ok: true } | { ok: false; key: TranslationKey; field?: string };

/** A request the definition prepared, or the reason it cannot run. */
export type PrepareResult<In> = { ok: true; input: In } | { ok: false; message: string };

/** A store action result with a localization key and its resolved message. */
export type Result = { ok: true } | { ok: false; key: string; message: string };

/** What a save does with the channel's stored credential. */
export type CredentialInput =
  | { mode: "keep" }
  | { mode: "replace"; value: CredentialRecord }
  | { mode: "clear" };

/** One capability channel: metadata, configuration, runtime hooks, and optional Settings. */
export interface CapabilityChannelDefinition<
  C = unknown,
  In = unknown,
  Out = unknown,
> extends IntegrationMeta {
  capability: CapabilityId;
  configurable: boolean;
  /** Credential-free settings can commit each config patch without a Save action. */
  settingsSave?: "automatic";
  config: ConfigSchema<C>;
  /** Whether valid saved settings contain enough information to configure the channel. */
  isConfigured?(config: C): boolean;
  credential: readonly CredentialField[] | null;
  /** Existing recovery message for an unreadable saved credential; the host renders it once. */
  credentialUnreadableKey?: TranslationKey;
  describe(binding: ChannelBinding<C>, host?: ChannelDescribeHost): string;
  signature?(binding: ChannelBinding<C>): string;
  validate?(draft: {
    config: C;
    credentialDraft: CredentialRecord;
    savedCredential: boolean;
  }): ValidationResult;
  /** Whether the current draft may be submitted; the host disables Save and guards the write. */
  saveAvailable?(draft: ChannelSaveDraft<C>): boolean;
  prepare?(binding: ChannelBinding<C>, input: In): PrepareResult<In>;
  readiness(binding: ChannelBinding<C>, host: HostServices): Promise<Readiness>;
  execute(binding: ChannelBinding<C>, input: In, host: HostServices): Promise<Out>;
  failureKey(failure: string): TranslationKey | null;
  Settings?: (props: ChannelSettingsProps<C>) => JSX.Element;
}
