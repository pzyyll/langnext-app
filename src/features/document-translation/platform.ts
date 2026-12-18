import { AiDocumentNative, DocumentFilesNative, LocalDocumentNative } from "langnext-native";
import { getIntegrationRegistry } from "../../framework/integrations";
import { createPlatformDocumentFiles } from "../../platform/document-files";
import { detectLanguage } from "../language-detection/detect";
import { languageDetectionPreferences } from "../language-detection/preferences";
import { deepLUsageStore } from "../presets/deepl-usage";
import { presetsStore } from "../presets/store";
import { documentHistoryStore } from "./history";
import { createLocalTextJob } from "./local-text-job";
import { createAiDocumentAgentJob } from "./agent/ai-job";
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
    createAiJob: (request) =>
      createAiDocumentAgentJob({
        name: request.name,
        bytes: request.bytes,
        sourceLanguage: request.sourceLanguage,
        targetLanguage: request.targetLanguage,
        providerSessionId: request.providerSessionId,
        presetFingerprint: request.presetFingerprint,
        signal: request.signal,
        onProgress: request.onProgress,
        model: {
          providerTypeId: request.connection.providerTypeId,
          api: request.connection.api,
          baseUrl: request.connection.baseUrl,
          credential: request.connection.credential,
          modelId: request.modelKey,
          ...(request.maxTokens != null ? { maxTokens: request.maxTokens } : {}),
          ...((request.facts ?? request.connection.modelFacts)
            ? { modelFacts: request.facts ?? request.connection.modelFacts }
            : {}),
        },
      }),
    detectionSnapshot: () => languageDetectionPreferences.snapshot(),
    detectSourceLanguage: async (file, detectors, signal) => {
      if (detectors.length === 0) return { ok: false, code: "unconfigured" };
      const sample = await DocumentFilesNative.extractSample(file.name, file.bytes);
      if (!sample || sample.trim().length === 0) {
        return { ok: false, code: "unreadable-sample" };
      }
      return detectLanguage(sample, detectors, { signal });
    },
    detectTextLanguage: async (sample, detectors, signal) => {
      if (detectors.length === 0) return { ok: false, code: "unconfigured" };
      return detectLanguage(sample, detectors, { signal });
    },
    detectAiSourceLanguage: async (file, detectors, signal) => {
      if (detectors.length === 0) return { ok: false, code: "unconfigured" };
      const opened = await AiDocumentNative.openSource(file.name, file.bytes);
      if (opened.status !== "ready" || opened.docHandle == null) {
        return { ok: false, code: "unreadable-sample" };
      }
      let sample = "";
      try {
        const inspected = await AiDocumentNative.inspect(opened.docHandle, {});
        sample = inspected.languageSample ?? "";
      } finally {
        AiDocumentNative.releaseSource(opened.docHandle);
      }
      if (sample.trim().length === 0) {
        return { ok: false, code: "unreadable-sample" };
      }
      return detectLanguage(sample, detectors, { signal });
    },
    createLocalJob: (onProgress) =>
      createLocalTextJob({
        native: {
          prepare: async (name, bytes) => {
            const result = await LocalDocumentNative.prepare(name, bytes);
            if (result.status === "ready" && result.handle != null && result.segments != null) {
              return {
                status: "ready",
                handle: result.handle,
                segments: result.segments.map((segment) => ({
                  id: segment.id,
                  text: segment.text,
                  ...(segment.location
                    ? {
                        location: {
                          kind: segment.location.kind,
                          ...(segment.location.index == null
                            ? {}
                            : { index: segment.location.index }),
                        },
                      }
                    : {}),
                })),
              };
            }
            return {
              status:
                result.status === "ready"
                  ? "invalid"
                  : (result.status as "empty" | "unsupported" | "too-large" | "invalid" | "failed"),
              ...(result.location
                ? {
                    location: {
                      kind: result.location.kind,
                      ...(result.location.index == null ? {} : { index: result.location.index }),
                    },
                  }
                : {}),
            };
          },
          render: async (handle, translations) => {
            const result = await LocalDocumentNative.render(handle, translations);
            if (result.status === "ready" && result.bytes != null) {
              return { status: "ready", bytes: result.bytes };
            }
            return {
              status: result.status === "ready" ? "failed" : result.status,
              ...(result.location
                ? {
                    location: {
                      kind: result.location.kind,
                      ...(result.location.index == null ? {} : { index: result.location.index }),
                    },
                  }
                : {}),
            };
          },
          release: (handle) => {
            void LocalDocumentNative.release(handle);
          },
        },
        onProgress,
      }),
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
