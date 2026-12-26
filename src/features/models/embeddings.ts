import { t } from "nsh/i18n";
import type { ProviderChannel } from "../../modules/ai/contracts/channel";
import { ProviderProtocolError } from "../../modules/ai/contracts/errors";
import { requestEmbeddings, isE5Model } from "../../modules/ai/runtime/embeddings";
import { aiRegistry } from "../../modules/ai/runtime/registry";
import { inspectBaseUrl, isLoopbackHost } from "./connection";
import {
  isEmbeddingModel,
  resolveEffectiveApi,
  resolveEffectiveDisplayName,
} from "./model-helpers";
import { getSavedChannelCredential, modelsStore } from "./store";

export interface EmbeddingChoice {
  id: string;
  name: string;
  channel: string;
  endpoint: string;
}

function embeddingEndpoint(channel: ProviderChannel): string | null {
  if (!channel.enabled || (channel.presetId !== "openai" && channel.presetId !== "custom"))
    return null;
  const root = channel.baseUrl ?? aiRegistry.getProvider(channel.presetId).defaultBaseUrl;
  const check = inspectBaseUrl(root ?? "");
  if (!check.normalizedBaseUrl || (check.isInsecureHttp && !channel.insecureHttpConfirmedAt))
    return null;
  const url = new URL(check.normalizedBaseUrl);
  if (url.username || url.password || /[?#]/.test(check.normalizedBaseUrl)) return null;
  return `${check.normalizedBaseUrl}/embeddings`;
}

export function embeddingChoices(): EmbeddingChoice[] {
  if (modelsStore.channelsError() !== null || modelsStore.channelsLoading()) return [];
  const choices: EmbeddingChoice[] = [];
  for (const channel of modelsStore.channels()) {
    const endpoint = embeddingEndpoint(channel);
    if (!endpoint) continue;
    for (const model of modelsStore.modelsForChannel(channel.id)) {
      if (
        !model.enabled ||
        model.syncStatus === "missing" ||
        !model.modelKey.trim() ||
        !isEmbeddingModel(model)
      )
        continue;
      const api = resolveEffectiveApi(model, channel.defaultApi);
      if (api !== "openai-completions" && api !== "openai-responses") continue;
      const name = resolveEffectiveDisplayName(model);
      choices.push({
        id: model.id,
        name: name === model.modelKey ? name : `${name} (${model.modelKey})`,
        channel: channel.displayName,
        endpoint,
      });
    }
  }
  return choices;
}

function currentModel(choice: EmbeddingChoice) {
  const model = modelsStore.models().find((item) => item.id === choice.id);
  const valid = embeddingChoices().some(
    (item) =>
      item.id === choice.id &&
      item.endpoint === choice.endpoint &&
      item.name === choice.name &&
      item.channel === choice.channel,
  );
  if (!model || !valid)
    throw new ProviderProtocolError("invalid_request", t("presets.model.reasonUnsupported"));
  return model;
}

export function isE5(choice: EmbeddingChoice): boolean {
  return isE5Model(currentModel(choice).modelKey);
}

export async function embedTexts(
  choice: EmbeddingChoice,
  texts: string[],
  signal: AbortSignal,
): Promise<number[][]> {
  const model = currentModel(choice);
  const channel = modelsStore.channels().find((item) => item.id === model.providerId);
  const credential = await getSavedChannelCredential(model.providerId).catch(() => {
    throw new ProviderProtocolError("auth", t("common.savedCredentialUnavailable"));
  });
  const anonymous =
    channel?.presetId === "custom" &&
    !channel.hasCredential &&
    isLoopbackHost(new URL(choice.endpoint).hostname);
  if (!credential && !anonymous)
    throw new ProviderProtocolError("auth", t("protocol.error.keyRequired"));
  const validate = () => {
    if (currentModel(choice) !== model || !channel || !modelsStore.channels().includes(channel))
      throw new ProviderProtocolError("invalid_request", t("presets.model.reasonUnsupported"));
  };
  return requestEmbeddings(
    { endpoint: choice.endpoint, model: model.modelKey, credential, validate },
    texts,
    signal,
  );
}
