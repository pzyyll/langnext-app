import { Storage } from "nsh";
import {
  createChannelCollection,
  createCredentialVault,
  getIntegrationRegistry,
  type ChannelCollection,
  type VaultStorage,
} from "../../framework/integrations";

export const OCR_CHANNELS_STORAGE_KEY = "integrations.ocr.v1";

/** The vault namespace one OCR credential record is stored under. */
export const OCR_CREDENTIAL_NAMESPACE = "secret.ocr";

/** Creates the OCR collection over injected storage; isolated tests pass a double. */
export function createOcrChannelCollection(storage: VaultStorage): ChannelCollection {
  return createChannelCollection({
    capability: "ocr",
    storage,
    storageKey: OCR_CHANNELS_STORAGE_KEY,
    vault: createCredentialVault({ storage, namespace: OCR_CREDENTIAL_NAMESPACE }),
    definitions: () => getIntegrationRegistry().capabilities("ocr"),
    // A configured OCR channel runs until the user turns it off; a broken key never enables.
    policy: { enableOnFirstSave: true, requireReadableCredentialOnEnable: true },
  });
}

export const ocrChannels = createOcrChannelCollection(Storage);
