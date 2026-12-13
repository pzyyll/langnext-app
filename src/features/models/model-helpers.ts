import type { Api } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import type { ProviderTypeId } from "../../modules/ai/contracts/channel";
import type { ProviderChannel } from "../../modules/ai/contracts/channel";
import type { CapabilityFlags, ProviderModel } from "../../modules/ai/contracts/model";
import { aiRegistry } from "../../modules/ai/runtime/registry";

export const MODEL_DEFAULT_API_VALUE = "__default__";
export const MODEL_AUTO_NATIVE_API_VALUE = "__auto_native__";

/** Resolves a translated API label, tolerating a reference this build lacks. */
export function getProtocolLabel(api: Api): string {
  try {
    return t(aiRegistry.getProtocol(api).labelKey);
  } catch {
    return api;
  }
}

export function getModelApiTypeItems(
  presetId: ProviderTypeId,
  currentValue?: string | null,
  options: { includeAutoNative?: boolean } = {},
): Array<{ value: string; title: string }> {
  const provider = aiRegistry.getProvider(presetId);
  const items = [
    ...(options.includeAutoNative && provider.modelApiInitialization === "native"
      ? [{ value: MODEL_AUTO_NATIVE_API_VALUE, title: t("models.model.autoNativeApi") }]
      : []),
    { value: MODEL_DEFAULT_API_VALUE, title: t("models.model.useChannelDefault") },
    ...provider.supportedApis.map((id) => ({
      value: id,
      title: getProtocolLabel(id),
    })),
  ];
  if (
    currentValue &&
    currentValue !== MODEL_DEFAULT_API_VALUE &&
    currentValue !== MODEL_AUTO_NATIVE_API_VALUE &&
    !provider.supportedApis.includes(currentValue as Api)
  ) {
    // Keep an unsupported stored override visible so the user can replace it.
    items.push({ value: currentValue, title: getProtocolLabel(currentValue as Api) });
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

export type ModelPurpose = "text" | "image";

/**
 * Returns whether the channel's effective API for this model is supported, registered, and
 * able to serve the purpose. Model listing and runtime resolution share this one rule.
 */
export function isEffectiveProtocolSupported(
  channel: ProviderChannel,
  model: ProviderModel,
  purpose: ModelPurpose = "text",
): boolean {
  try {
    const provider = aiRegistry.getProvider(channel.presetId);
    const effectiveApi = resolveEffectiveApi(model, channel.defaultApi);
    if (!provider.supportedApis.includes(effectiveApi)) {
      return false;
    }
    const protocol = aiRegistry.getProtocol(effectiveApi);
    const capabilities = protocol.capabilities ?? { text: true, image: false };
    return purpose === "text" ? capabilities.text : capabilities.image;
  } catch {
    return false;
  }
}

export function formatModelApiTypeDisplay(model: ProviderModel, channelDefaultApi: Api): string {
  const effectiveApi = resolveEffectiveApi(model, channelDefaultApi);
  if (model.apiOverride) {
    return getProtocolLabel(effectiveApi);
  }
  return t("models.api.default", { name: getProtocolLabel(effectiveApi) });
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
