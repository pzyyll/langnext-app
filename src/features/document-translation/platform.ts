import { getIntegrationRegistry } from "../../framework/integrations";
import { createPlatformDocumentFiles } from "../../platform/document-files";
import { deepLUsageStore } from "../presets/deepl-usage";
import { presetsStore } from "../presets/store";
import { documentHistoryStore } from "./history";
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
    onTranslated: (presetId) => {
      if (deepLUsageStore.state(presetId) !== null) {
        void deepLUsageStore.load(presetId, { refresh: true });
      }
    },
    onSaved: (entry) => {
      void documentHistoryStore.record(entry);
    },
    onChange,
  });
  return { session, files };
}
