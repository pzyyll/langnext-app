import { DocumentFilesNative } from "langnext-native";
import { getIntegrationRegistry } from "../../framework/integrations";
import { createPlatformDocumentFiles } from "../../platform/document-files";
import { detectLanguage } from "../language-detection/detect";
import { languageDetectionPreferences } from "../language-detection/preferences";
import { deepLUsageStore } from "../presets/deepl-usage";
import { presetsStore } from "../presets/store";
import { documentHistoryStore } from "./history";
import { createDocumentSession, type DocumentSessionPorts } from "./session";

type DocumentChannel = NonNullable<ReturnType<DocumentSessionPorts["channel"]>>;

/** The app session: one preset's key, Quick Translate language resolution, and local save. */
export function createPlatformDocumentSession(onChange?: () => void) {
  const files = createPlatformDocumentFiles();
  const session = createDocumentSession({
    presets: () => presetsStore.records(),
    readCredential: (presetId) => presetsStore.readDeepLCredential(presetId),
    channel: () => {
      const found = getIntegrationRegistry().findCapability("document-translation", "deepl");
      return found ? (found as unknown as DocumentChannel) : null;
    },
    detectionSnapshot: () => languageDetectionPreferences.snapshot(),
    detectSourceLanguage: async (file, detectors, signal) => {
      if (detectors.length === 0) return { ok: false, code: "unconfigured" };
      const sample = await DocumentFilesNative.extractSample(file.name, file.bytes);
      if (!sample || sample.trim().length === 0) {
        return { ok: false, code: "unreadable-sample" };
      }
      return detectLanguage(sample, detectors, { signal });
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
