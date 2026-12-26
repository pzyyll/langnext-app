import type { ImageAsset, JSX } from "nsh";
import type { Api, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { TranslationKey } from "nsh/i18n";
import type { FetchLike } from "../../services/http";
import type { Logger } from "../../services/log";
import type { ModelFacts } from "../../modules/ai/contracts/model";

/** The three definition axes the app assembles at startup. */
export type IntegrationAxis = "provider" | "provider-presentation" | "capability";

/** Capability domains that render through one shared settings host. */
export type CapabilityId =
  | "tts"
  | "ocr"
  | "detect"
  | "dictionary"
  | "wordbook"
  | "document-translation";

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

export interface ChannelBinding<C = unknown> {
  enabled: boolean;
  configured: boolean;
  config: C;
  credentialRef: string | null;
}

/** What a channel's own saved record reported when it could not be used. */
export interface ChannelStoreError {
  key: string;
  message: string;
}

/** What an editor host needs from the store behind one destination. */
export interface ChannelBindingHost {
  binding(id: string): ChannelBinding | null;
  save(id: string, config: unknown, credential: CredentialInput): Promise<Result>;
  readCredential(ref: string | null): Promise<CredentialRecord | null>;
}

/**
 * A destination's own saved record, for a channel that keeps its storage
 * outside a capability collection. The host reads bindings and hands drafts
 * back without parsing the record itself.
 */
export interface ChannelBindingStore<C = unknown> {
  /** The saved binding, or null when nothing is saved; it never contacts the destination. */
  load(): Promise<ChannelBinding<C> | null>;
  /** Writes a draft the host holds, with the credential change it collected. */
  save(config: C, credential: CredentialInput): Promise<Result>;
  /** Turns the saved destination on or off. */
  setEnabled(enabled: boolean): Promise<Result>;
  /** The credential record the saved binding references, or null when it is absent or unreadable. */
  readCredential(ref: string | null): Promise<CredentialRecord | null>;
  /** What the last load reported, such as an unreadable credential. */
  loadError(): ChannelStoreError | null;
}

/** One saved model the host offers to a channel's Settings component. */
export interface ModelChoiceOption {
  id: string;
  channelId: string;
  modelKey: string;
  label: string;
}

export type ModelBindingStatus =
  | { ok: true; label: string; providerTypeId?: string }
  | { ok: false; reason: string; label?: string; providerTypeId?: string };

export interface ModelThinkingLevelStatus {
  known: boolean;
  levels: readonly ModelThinkingLevel[];
}

/** The protocol route plus transient credential a model call runs with. */
export interface ModelConnectionRoute {
  providerTypeId: string;
  api: Api;
  baseUrl: string | null;
  credential: string | null;
  facts?: ModelFacts;
}

export type ResolvedModelRoute =
  | {
      ok: true;
      modelId: string;
      modelKey: string;
      maxTokens?: number | null;
      facts?: ModelFacts;
      connection: ModelConnectionRoute;
    }
  | { ok: false; reason: string };

export interface HostTextRequest {
  modelId: string;
  system: string;
  user: string;
  maxOutputTokens?: number | null;
  /** Selected level for this request; omitted means the provider default. */
  thinkingLevel?: ModelThinkingLevel;
}

export interface HostImageRequest {
  modelId: string;
  system: string;
  user: string;
  maxOutputTokens?: number | null;
  /** Selected level for this request; omitted means the provider default. */
  thinkingLevel?: ModelThinkingLevel;
  image: { mimeType: "image/png"; base64: string };
}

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
  playWav(
    bytes: Uint8Array,
    hooks?: { onPlaying?: () => void },
  ): { stop(): void; result: Promise<{ status: "ended" | "stopped" | "failed" }> };
}

/** A secondary control a definition adds to the host's action row, before the primary action. */
export interface ChannelActionControl {
  /** Test id for the rendered button, as the panel names it in tests. */
  readonly testID?: string;
  /** Label the button shows now, such as a Play sample that becomes Stop while playing. */
  label(): string;
  /** Whether the control refuses input; the host disables the button. */
  disabled(): boolean;
  /** Reason shown while disabled, such as why a sample cannot play yet. */
  tooltip?(): string | undefined;
  /** Runs the control's action. */
  press(): void;
}

/** Host-owned controls a definition's Settings component may use. */
export interface ChannelSettingsHost {
  /** Reports whether a sample preview holds playback; the host locks editing and Save. */
  onPreviewBusyChange?: (busy: boolean) => void;
  /** Publishes a control the host renders in its action row before Save; null when the panel leaves. */
  onActionControlChange?: (control: ChannelActionControl | null) => void;
  modelChoices?: () => readonly ModelChoiceOption[];
  resolveModelBinding?: (modelId: string, purpose: ModelPurpose) => ModelBindingStatus;
  resolveModelThinkingLevels?: (modelId: string) => ModelThinkingLevelStatus;
  onManageModels?: () => void;
  onDialogOpenChange: (open: boolean) => void;
  readSavedCredential(): Promise<CredentialRecord | null>;
  audio?: ChannelAudioHost;
}

export interface ChannelSettingsProps<C = unknown> {
  /** The current settings: a draft for manual save, otherwise the saved values. */
  binding: ChannelBinding<C>;
  /** The saved binding, for rules that compare a draft with what is stored. */
  savedBinding: ChannelBinding<C>;
  compact: boolean;
  disabled: boolean;
  savedCredential: boolean;
  credentialState: "unknown" | "readable" | "missing";
  /** A saved credential is marked for removal when the draft is saved. */
  credentialClearing?: boolean;
  credentialDraft: CredentialRecord;
  host: ChannelSettingsHost;
  /** Update the draft, or return whether the automatic write succeeded. */
  onChange(patch: Partial<C>): void | Promise<boolean>;
  onCredentialChange(field: string, value: string): void;
  onClearCredential(): void;
  /** Keep the saved credential instead of removing it on the next save. */
  onCancelClearCredential?: () => void;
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
  resolveModelThinkingLevels?: (modelId: string) => ModelThinkingLevelStatus;
}

export interface HostServices {
  /** Credential read for this single channel call; never exposes other channel refs. */
  credential: CredentialRecord | null;
  models: HostModels;
  fetchImpl?: FetchLike;
  log: Logger;
}

export type Readiness = { ready: true } | { ready: false; reason: string };

export type ValidationResult = { ok: true } | { ok: false; key: TranslationKey; field?: string };

export type PrepareResult<In> = { ok: true; input: In } | { ok: false; message: string };

/** A store action result with a localization key and its resolved message. */
export type Result = { ok: true } | { ok: false; key: string; message: string };

export type CredentialInput =
  | { mode: "keep" }
  | { mode: "replace"; value: CredentialRecord }
  | { mode: "clear" };

/** Declares whether a capability channel stays device-local or projects into backups and sync. */
export type ChannelPortability<C = unknown> =
  | { kind: "local-only" }
  | { kind: "portable"; project(config: C, raw: unknown): unknown | null };

export interface CapabilityChannelDefinition<
  C = unknown,
  In = unknown,
  Out = unknown,
> extends IntegrationMeta {
  capability: CapabilityId;
  configurable: boolean;
  /** Required backup/sync classification so every registered channel declares its portability. */
  portability: ChannelPortability<C>;
  /** Present on a configuration-free channel to open a read-only detail page with this copy. */
  detailsKey?: TranslationKey;
  /** Credential-free settings can commit each config patch without a Save action. */
  settingsSave?: "automatic";
  config: ConfigSchema<C>;
  /** Whether valid saved settings contain enough information to configure the channel. */
  isConfigured?(config: C): boolean;
  credential: readonly CredentialField[] | null;
  /** Existing recovery message for an unreadable saved credential; the host renders it once. */
  credentialUnreadableKey?: TranslationKey;
  /** Present when the destination keeps its own record instead of a capability collection. */
  bindingStore?: ChannelBindingStore<C>;
  describe(binding: ChannelBinding<C>, host?: ChannelDescribeHost): string;
  signature?(binding: ChannelBinding<C>): string;
  validate?(draft: {
    config: C;
    credentialDraft: CredentialRecord;
    savedCredential: boolean;
  }): ValidationResult;
  /** Whether the current draft may be submitted; the host disables Save and guards the write. */
  saveAvailable?(draft: ChannelSaveDraft<C>): boolean;
  /** Cleans or normalizes a drafted config before persistence. */
  sanitizeForSave?(draft: ChannelSaveDraft<C>): C;
  prepare?(binding: ChannelBinding<C>, input: In): PrepareResult<In>;
  readiness(binding: ChannelBinding<C>, host: HostServices): Promise<Readiness>;
  execute(binding: ChannelBinding<C>, input: In, host: HostServices): Promise<Out>;
  failureKey(failure: string): TranslationKey | null;
  Settings?: (props: ChannelSettingsProps<C>) => JSX.Element;
}
