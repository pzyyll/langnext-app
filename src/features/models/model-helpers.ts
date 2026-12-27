import type { Api } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { ProviderChannel, ProviderTypeId } from "../../modules/ai/contracts/channel";
import type { CapabilityFlags, ProviderModel } from "../../modules/ai/contracts/model";
import type { ProviderDefinition } from "../../modules/ai/contracts/provider";
import { getApiCapabilities, isExecutableApi } from "../../modules/ai/runtime/executable-apis";
import { aiRegistry } from "../../modules/ai/runtime/registry";
import { getApiLabel } from "../../modules/ai/ui/labels";

export const MODEL_DEFAULT_API_VALUE = "__default__";
export const MODEL_AUTO_NATIVE_API_VALUE = "__auto_native__";

export function getModelApiTypeItems(
  presetId: ProviderTypeId,
  currentValue?: string | null,
  options: { includeAutoNative?: boolean } = {},
): Array<{ value: string; title: string }> {
  let provider: ProviderDefinition | null = null;
  try {
    provider = aiRegistry.getProvider(presetId);
  } catch {
    provider = null;
  }
  const selectableApis = provider ? provider.supportedApis.filter(isExecutableApi) : [];
  const items = [
    ...(options.includeAutoNative && provider?.modelApiInitialization === "native"
      ? [{ value: MODEL_AUTO_NATIVE_API_VALUE, title: t("models.model.autoNativeApi") }]
      : []),
    { value: MODEL_DEFAULT_API_VALUE, title: t("models.model.useChannelDefault") },
    ...selectableApis.map((id) => ({
      value: id,
      title: getApiLabel(id),
    })),
  ];
  if (
    currentValue &&
    currentValue !== MODEL_DEFAULT_API_VALUE &&
    currentValue !== MODEL_AUTO_NATIVE_API_VALUE &&
    !selectableApis.includes(currentValue as Api)
  ) {
    // Keep an unsupported stored override visible so the user can replace it.
    items.push({ value: currentValue, title: getApiLabel(currentValue as Api) });
  }
  return items;
}

export function resolveEffectiveDisplayName(model: ProviderModel): string {
  const overrideName = model.displayNameOverride?.trim();
  if (overrideName) return overrideName;
  const remoteName = model.displayName?.trim();
  if (remoteName) return remoteName;
  return model.modelKey;
}

export function resolveEffectiveCapabilities(model: ProviderModel): CapabilityFlags {
  return { ...model.capabilities };
}

export function resolveEffectiveApi(
  model: Pick<ProviderModel, "apiOverride">,
  channelDefaultApi: Api,
): Api {
  return model.apiOverride ?? channelDefaultApi;
}

export function inferModelType(key: string): NonNullable<ProviderModel["modelType"]> {
  return /(?:^|[^a-z0-9])(?:embed(?:ding)?s?|bge|e5|gte)(?:$|[^a-z0-9])/i.test(key) &&
    !/rerank/i.test(key)
    ? "embedding"
    : "generation";
}

export function isEmbeddingModel(model: Pick<ProviderModel, "modelType" | "modelKey">): boolean {
  return (model.modelType ?? inferModelType(model.modelKey)) === "embedding";
}

export function modelTypeItems() {
  return [
    { value: "generation", title: t("models.model.generation") },
    { value: "embedding", title: t("models.model.embedding") },
  ];
}

export type ModelPurpose = "text" | "image";

/**
 * Returns whether the channel's effective API for this model is supported, registered, and
 * able to serve the purpose. Model listing and runtime resolution share this one rule.
 */
export function isEffectiveApiSupported(
  channel: ProviderChannel,
  model: ProviderModel,
  purpose: ModelPurpose = "text",
): boolean {
  if (isEmbeddingModel(model)) return false;
  try {
    const provider = aiRegistry.getProvider(channel.presetId);
    const effectiveApi = resolveEffectiveApi(model, channel.defaultApi);
    if (!provider.supportedApis.includes(effectiveApi)) {
      return false;
    }
    const capabilities = getApiCapabilities(effectiveApi);
    if (!capabilities) {
      return false;
    }
    return purpose === "text" ? capabilities.text : capabilities.image;
  } catch {
    return false;
  }
}

export function formatModelApiTypeDisplay(model: ProviderModel, channelDefaultApi: Api): string {
  if (isEmbeddingModel(model)) {
    return t("models.api.embedding");
  }
  const effectiveApi = resolveEffectiveApi(model, channelDefaultApi);
  if (model.apiOverride) {
    return getApiLabel(effectiveApi);
  }
  return t("models.api.default", { name: getApiLabel(effectiveApi) });
}

export function formatTokenCount(count: number | null): string | null {
  if (count === null || !Number.isFinite(count) || count <= 0) return null;
  if (count >= 1_000_000 && count % 1_000_000 === 0) {
    return `${count / 1_000_000}M`;
  }
  if (count >= 1_000 && count % 1_000 === 0) {
    return `${count / 1_000}K`;
  }
  return String(count);
}

export function formatSyncTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}
