import type { Api } from "@earendil-works/pi-ai";
import type { TranslationKey } from "nsh/i18n";
import type { ProviderTypeId } from "./channel";
import type { ProviderDiscoveryStrategy } from "./discovery";
import type { RequestOperation } from "./protocol";

/** Input for an optional provider root-path policy. It receives no credential. */
export interface ProviderBaseUrlInput {
  baseUrl: string;
  api: Api;
  operation: RequestOperation;
}

/**
 * Plain policy for one provider type. It owns no component, Store, Storage, or
 * credential access, and its optional root resolver may change the path only.
 */
export interface ProviderDefinition {
  id: ProviderTypeId;
  labelKey: TranslationKey;
  supportedApis: readonly Api[];
  defaultApi: Api;
  defaultBaseUrl: string | null;
  /** Catalog discovery strategy; defaults to remote discovery selected by `api`. */
  discovery?: ProviderDiscoveryStrategy;
  /** models.dev provider ID, or `null` for model-ID-only lookup. */
  catalogProviderId: string | null;
  resolveBaseUrl?: (input: ProviderBaseUrlInput) => string;
}
