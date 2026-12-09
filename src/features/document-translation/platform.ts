import { getIntegrationRegistry } from "../../framework/integrations";
import { createPlatformDocumentFiles } from "../../platform/document-files";
import { presetsStore } from "../presets/store";
import { createDocumentSession, type DocumentSessionPorts } from "./session";

type DocumentChannel = NonNullable<ReturnType<DocumentSessionPorts["channel"]>>;

/** The app session: one preset's key, the registered DeepL job, and local save. */
export function createPlatformDocumentSession(onChange?: () => void) {
  const files = createPlatformDocumentFiles();
  const session = createDocumentSession({
    presets: () => presetsStore.records(),
    readCredential: (presetId) => presetsStore.readDeepLCredential(presetId),
    channel: () => {
      const found = getIntegrationRegistry().findCapability("document-translation", "deepl");
      return found ? (found as unknown as DocumentChannel) : null;
    },
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    save: (input) => files.save(input),
    onChange,
  });
  return { session, files };
}
