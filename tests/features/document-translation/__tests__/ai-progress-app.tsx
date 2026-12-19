import { host, mount, signal, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { DocumentTranslationPage } from "../../../../src/features/document-translation/page";
import { ToastViewport } from "../../../../src/components/ui/toast";
import { createPlatformDocumentSession } from "../../../../src/features/document-translation/platform";
import { loadModelsState } from "../../../../src/features/models/store";
import { presetsStore } from "../../../../src/features/presets/store";
import { loadLanguage } from "../../../../src/features/settings/language";

initializeAiModules();

function AiProgressApp() {
  const params = host.params as { dataDirectory?: string };
  const dataDirectory = params.dataDirectory ?? "target/agent-test-data/ai-page-progress";
  const ready = signal(false);
  let publish: () => void = () => {};
  const platform = createPlatformDocumentSession(() => publish(), { dataDirectory });
  const view = signal(platform.session.view());
  publish = () => view.set(platform.session.view());

  void (async () => {
    await Promise.all([loadModelsState(), presetsStore.load(), loadLanguage()]);
    platform.session.restorePreferences({
      presetId: "ai-page",
      route: "ai",
      sourceLanguage: "en",
      targetLanguage: "zh",
    });
    platform.session.select({
      name: "Sun.txt",
      bytes: new TextEncoder().encode("Sun\nMoon\n"),
      mediaType: "text/plain",
      sourcePath: "C:\\Docs\\Sun.txt",
    });
    ready.set(true);
  })();

  return (
    <View class="flex-1">
      <If when={ready()}>
        <DocumentTranslationPage
          view={view()}
          session={platform.session}
          files={platform.files}
          onOpenPresets={() => {}}
        />
      </If>
      <ToastViewport />
    </View>
  );
}

mount(AiProgressApp);
