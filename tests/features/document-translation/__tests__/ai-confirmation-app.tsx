import { mount, signal, Text, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { DocumentTranslationPage } from "../../../../src/features/document-translation/page";
import {
  createDocumentSession,
  type AiDocumentJobControl,
} from "../../../../src/features/document-translation/session";
import { loadModelsState } from "../../../../src/features/models/store";
import { presetsStore } from "../../../../src/features/presets/store";
import { loadLanguage } from "../../../../src/features/settings/language";
import { createPlatformDocumentFiles } from "../../../../src/platform/document-files";

initializeAiModules();

function ConfirmationApp() {
  let starts = 0;
  let cancels = 0;
  const resumes: string[] = [];
  const startCount = signal("starts:0");
  const cancelCount = signal("cancels:0");
  const resumeCount = signal("resumes:0:");
  const ready = signal(false);
  const updateCounters = () => {
    startCount.set(`starts:${starts}`);
    cancelCount.set(`cancels:${cancels}`);
    resumeCount.set(`resumes:${resumes.length}:${resumes.join(",")}`);
  };
  let publish: () => void = () => {};
  const session = createDocumentSession({
    presets: () => presetsStore.records(),
    readCredential: async () => null,
    channel: () => null,
    sleep: async () => {},
    save: async () => ({ ok: true, path: "C:\\Out\\notes.zh.txt" }),
    createAiJob: () => {
      const control = {
        start: async () => {
          starts += 1;
          updateCounters();
          return { ok: false as const, cancelled: false, code: "needs-confirmation" as const };
        },
        resume: async (options?: { confirmUnknown?: boolean }) => {
          resumes.push(options?.confirmUnknown === true ? "confirm" : "plain");
          updateCounters();
          return {
            ok: true as const,
            bytes: new TextEncoder().encode("太阳"),
            format: "txt",
            byteLength: 6,
            targetLanguage: "zh" as const,
            sourceLanguage: "en" as const,
          };
        },
        cancel: () => {
          cancels += 1;
          updateCounters();
        },
      };
      return control satisfies AiDocumentJobControl;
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
      name: "notes.txt",
      bytes: new TextEncoder().encode("Sun\nMoon\n"),
      mediaType: "text/plain",
      sourcePath: "C:\\Docs\\notes.txt",
    });
    ready.set(true);
  })();

  return (
    <View class="flex-1 flex-row">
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
      <View class="w-40 gap-1">
        <Text testID="harness-starts">{startCount()}</Text>
        <Text testID="harness-cancels">{cancelCount()}</Text>
        <Text testID="harness-resumes">{resumeCount()}</Text>
      </View>
    </View>
  );
}

mount(ConfirmationApp);
