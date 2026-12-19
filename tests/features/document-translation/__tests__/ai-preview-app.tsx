import { host, mount, signal, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { DocumentTranslationPage } from "../../../../src/features/document-translation/page";
import { createDocumentSession } from "../../../../src/features/document-translation/session";
import { loadModelsState } from "../../../../src/features/models/store";
import { presetsStore } from "../../../../src/features/presets/store";
import { loadLanguage } from "../../../../src/features/settings/language";
import { createPlatformDocumentFiles } from "../../../../src/platform/document-files";

initializeAiModules();

function PreviewApp() {
  const params = host.params as { cancelFirstSave?: boolean; holdSave?: boolean };
  const ready = signal(false);
  let saveAttempts = 0;
  let publish: () => void = () => {};
  const session = createDocumentSession({
    presets: () => presetsStore.records(),
    readCredential: async () => null,
    channel: () => null,
    sleep: async () => {},
    detectionSnapshot: () => ({
      detectors: [],
      nativeLanguage: "zh",
      preferredTranslationLanguage: "en",
    }),
    save: async () => {
      if (params.holdSave === true) return new Promise<never>(() => {});
      saveAttempts += 1;
      if (params.cancelFirstSave === true && saveAttempts === 1) {
        return { ok: false, reason: "cancelled" };
      }
      return { ok: true, path: "C:\\Out\\Budget_2026.zh.xlsx" };
    },
    createAiJob: (request) => ({
      start: async () => ({
        ok: true,
        bytes: Uint8Array.from([1, 2, 3]),
        format: "xlsx",
        byteLength: 3,
        targetLanguage: request.targetLanguage,
        sourceLanguage: request.sourceLanguage,
      }),
      cancel: () => {},
    }),
    onChange: () => publish(),
  });
  const view = signal(session.view());
  publish = () => view.set(session.view());
  const files = createPlatformDocumentFiles();

  void (async () => {
    await Promise.all([loadModelsState(), presetsStore.load(), loadLanguage()]);
    session.restorePreferences({
      presetId: "ai-page",
      route: "ai",
      sourceLanguage: "en",
      targetLanguage: "auto",
    });
    session.select({
      name: "Budget_2026.xlsx",
      bytes: Uint8Array.from([1, 2, 3, 4]),
      mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sourcePath: "C:\\Docs\\Budget_2026.xlsx",
    });
    ready.set(true);
  })();

  return (
    <View class="flex-1">
      <If when={ready()}>
        <DocumentTranslationPage
          view={view()}
          session={session}
          files={files}
          onOpenPresets={() => {}}
        />
      </If>
    </View>
  );
}

mount(PreviewApp);
