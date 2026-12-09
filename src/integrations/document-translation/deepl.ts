import { t } from "nsh/i18n";
import deeplMark from "../../../assets/icons/deepl.svg";
import type { CapabilityChannelDefinition, ConfigSchema } from "../../framework/integrations";
import {
  createDeepLDocumentClient,
  type DeepLDocumentCallOptions,
  type DeepLDocumentHandle,
  type DeepLDocumentReceipt,
  type DeepLDocumentStatus,
  type DeepLDocumentUploadInput,
} from "../../modules/deepl/documents";

export type DeepLDocumentConfig = Record<string, never>;

export type DeepLDocumentTranslationInput = DeepLDocumentCallOptions &
  (
    | ({ action: "upload" } & DeepLDocumentUploadInput)
    | ({ action: "status" } & DeepLDocumentHandle)
    | ({ action: "download" } & DeepLDocumentHandle)
  );

export type DeepLDocumentTranslationResult =
  | DeepLDocumentReceipt
  | DeepLDocumentStatus
  | Uint8Array;

const config: ConfigSchema<DeepLDocumentConfig> = {
  parse: (raw) => (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? {} : null),
  defaults: () => ({}),
};

/**
 * DeepL document translation. The preset store owns the key and the opt-in;
 * this channel only answers whether the build can run the file protocol.
 */
export const deeplDocumentDefinition: CapabilityChannelDefinition<
  DeepLDocumentConfig,
  DeepLDocumentTranslationInput,
  DeepLDocumentTranslationResult
> = {
  id: "deepl",
  capability: "document-translation",
  labelKey: "presets.engine.deepl",
  icon: deeplMark,
  iconTone: "brand",
  configurable: false,
  config,
  credential: null,
  describe: () => t("presets.engine.deepl"),
  readiness: async () => ({ ready: true }),
  execute: async (_binding, input, host) => {
    const client = createDeepLDocumentClient({ fetchImpl: host.fetchImpl });
    const options = { signal: input.signal, timeoutMs: input.timeoutMs };
    if (input.action === "upload") {
      return client.upload(
        {
          apiKey: input.apiKey,
          filename: input.filename,
          bytes: input.bytes,
          sourceLanguage: input.sourceLanguage,
          targetLanguage: input.targetLanguage,
        },
        options,
      );
    }
    if (input.action === "status") {
      return client.status(
        { apiKey: input.apiKey, documentId: input.documentId, documentKey: input.documentKey },
        options,
      );
    }
    return client.download(
      { apiKey: input.apiKey, documentId: input.documentId, documentKey: input.documentKey },
      options,
    );
  },
  failureKey: () => null,
};
