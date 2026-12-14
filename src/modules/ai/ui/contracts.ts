import type { Api } from "@earendil-works/pi-ai";
import type { ImageAsset, JSX } from "nsh";
import type { ProviderTypeId } from "../contracts/channel";
import type { ProviderDefinition } from "../contracts/provider";

export type ProviderSettingsMode = "draft" | "saved";

/** Credential edit intent kept by the controller, not the provider settings view. */
export type ProviderCredentialMode = "keep" | "replace" | "clear";

/**
 * Controlled connection fields a provider Settings component renders. The host
 * owns these values; the view reports edits through the callbacks.
 */
export interface ProviderSettingsProps {
  provider: ProviderDefinition;
  mode: ProviderSettingsMode;
  api: Api;
  baseUrl: string;
  credential: string;
  hasSavedCredential: boolean;
  credentialMode: ProviderCredentialMode;
  /** Whether credential text is shown in plain text instead of masked. */
  credentialVisible: boolean;
  /** Saved credential loaded for reveal in keep mode; not the edit draft. */
  revealedSavedCredential: string | null;
  onToggleCredentialVisibility: () => void;
  urlError: string | null;
  isInsecureHttp: boolean;
  allowInsecureHttp: boolean;
  compact: boolean;
  disabled: boolean;
  onApiChange: (api: Api) => void;
  onBaseUrlChange: (value: string) => void;
  onCredentialChange: (value: string) => void;
  onCredentialModeChange: (mode: ProviderCredentialMode) => void;
  onInsecureHttpChange: (checked: boolean) => void;
}

/**
 * How a provider mark draws: its own brand colors, or a monochrome template the
 * host tints with the foreground so it stays legible in both themes.
 */
export type ProviderMarkStyle = "brand" | "monochrome";

/** One provider type's configuration view and brand mark. */
export interface ProviderPresentation {
  providerTypeId: ProviderTypeId;
  Settings: (props: ProviderSettingsProps) => JSX.Element;
  icon: ImageAsset;
  /** Defaults to `monochrome`; `brand` keeps the asset's own colors. */
  markStyle?: ProviderMarkStyle;
}
