import { t } from "nsh/i18n";
import deeplMark from "../../../../assets/icons/deepl.svg";
import type { CapabilityChannelDefinition, ConfigSchema } from "../../../framework/integrations";
import { createDeepLDocumentClient } from "../../../modules/deepl/documents";
import type { DocumentTranslationInput, DocumentTranslationJob } from "../types";

export type DeepLDocumentConfig = Record<string, never>;

const config: ConfigSchema<DeepLDocumentConfig> = {
  parse: (raw) => (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? {} : null),
  defaults: () => ({}),
};

function accountKey(credential: Readonly<Record<string, string>> | null): string {
  const value = credential?.apiKey;
  return typeof value === "string" ? value : "";
}

/**
 * DeepL document translation. The preset store owns the key and the opt-in;
 * this channel uploads once and keeps the receipt inside the returned job.
 */
export const deeplDocumentDefinition: CapabilityChannelDefinition<
  DeepLDocumentConfig,
  DocumentTranslationInput,
  DocumentTranslationJob
> = {
  id: "deepl",
  capability: "document-translation",
  labelKey: "presets.engine.deepl",
  icon: deeplMark,
  iconTone: "brand",
  configurable: false,
  portability: { kind: "local-only" },
  config,
  credential: null,
  describe: () => t("presets.engine.deepl"),
  readiness: async () => ({ ready: true }),
  execute: async (_binding, input, host) => {
    const apiKey = accountKey(host.credential);
    const client = createDeepLDocumentClient({ fetchImpl: host.fetchImpl });
    const receipt = await client.upload(
      {
        apiKey,
        filename: input.filename,
        bytes: input.bytes,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
      },
      { signal: input.signal, timeoutMs: input.timeoutMs },
    );
    const handle = { apiKey, documentId: receipt.documentId, documentKey: receipt.documentKey };
    return {
      status: (options) => client.status(handle, options),
      download: (options) => client.download(handle, options),
    };
  },
  failureKey: () => null,
};
