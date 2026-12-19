import { host, mount, signal, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { DocumentTranslationPage } from "../../../../src/features/document-translation/page";
import { createDocumentSession } from "../../../../src/features/document-translation/session";
import type {
  AiDocumentActivity,
  AiDocumentJobFailureCode,
  AiDocumentJobResult,
} from "../../../../src/features/document-translation/agent/ai-job";
import type { AiDocumentProgress } from "../../../../src/features/document-translation/agent/ai-tools";
import { loadModelsState } from "../../../../src/features/models/store";
import { presetsStore } from "../../../../src/features/presets/store";
import { loadLanguage } from "../../../../src/features/settings/language";
import { createPlatformDocumentFiles } from "../../../../src/platform/document-files";

initializeAiModules();

function StageApp() {
  const params = host.params as {
    fileName: string;
    mediaType: string;
    fail?: { code: AiDocumentJobFailureCode; reason?: string; detail?: string };
    activities?: AiDocumentActivity[];
  };
  const ready = signal(false);
  let publish: () => void = () => {};
  let progressSink: ((progress: AiDocumentProgress) => void) | null = null;
  host.on("progress", (payload) => {
    progressSink?.(payload as unknown as AiDocumentProgress);
  });
  const session = createDocumentSession({
    presets: () => presetsStore.records(),
    readCredential: async () => null,
    channel: () => null,
    sleep: async () => {},
    save: async () => ({ ok: true, path: "C:\\Out\\result.txt" }),
    createAiJob: (request) => {
      progressSink = request.onProgress ?? null;
      for (const activity of params.activities ?? []) request.onActivity?.(activity);
      let finish: ((value: { ok: false; cancelled: true; code: "model" }) => void) | null = null;
      const pending = new Promise<{ ok: false; cancelled: true; code: "model" }>((resolve) => {
        finish = resolve;
      });
      const failed: AiDocumentJobResult | null = params.fail
        ? {
            ok: false,
            cancelled: false,
            code: params.fail.code,
            ...(params.fail.reason ? { reason: params.fail.reason } : {}),
            ...(params.fail.detail ? { detail: params.fail.detail } : {}),
          }
        : null;
      return {
        start: () => (failed ? Promise.resolve(failed) : pending),
        cancel: () => finish?.({ ok: false, cancelled: true, code: "model" }),
      };
    },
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
      targetLanguage: "zh",
    });
    session.select({
      name: params.fileName,
      bytes: Uint8Array.from([1, 2, 3]),
      mediaType: params.mediaType,
      sourcePath: `C:\\Docs\\${params.fileName}`,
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

mount(StageApp);
