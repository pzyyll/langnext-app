import { host, mount, signal, Text, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { Picker } from "nsh";
import { ImageTranslationNative, DocumentFilesNative } from "langnext-native";
import { readLocalResourceBytes } from "../../../../src/services/http";
import { createImageFiles, type ImageFilePorts } from "../../../../src/platform/image-files";
import { PageSurface } from "../../../../src/components/layout/page-surface";
import { ToastViewport } from "../../../../src/components/ui/toast";
import { loadModelsState } from "../../../../src/features/models/store";
import { presetsStore } from "../../../../src/features/presets/store";
import { loadLanguage } from "../../../../src/features/settings/language";
import { ocrChannels } from "../../../../src/features/ocr/store";
import { ImageTranslationPage } from "../../../../src/features/image-translation/page";
import {
  createPlatformImageSession,
  imageHistory,
} from "../../../../src/features/image-translation/platform";
import { imagePreferences } from "../../../../src/features/image-translation/preferences";

initializeAiModules();

interface HarnessParams {
  /** The data URL the clipboard reports; absent: the clipboard holds no image. */
  clipboardUrl?: string;
  /** The bytes the dropped or picked file read reports, as Base64. */
  fileBase64?: string;
  fileName?: string;
}

function HarnessApp() {
  const params = host.params as HarnessParams;
  const status = signal("loading");
  const history = imageHistory();
  const files = createImageFiles({
    pickFiles: (options) => Picker.pickFiles(options),
    readFile: async (path, limit) => {
      const result = await ImageTranslationNative.readFile(path, limit);
      return {
        status: result.status,
        bytes: result.bytes ?? undefined,
        name: result.name ?? undefined,
      };
    },
    readClipboardImage: async () => (params.clipboardUrl ? { url: params.clipboardUrl } : null),
    readResource: (url, limit) => readLocalResourceBytes(url, limit),
    analyze: async (bytes, limit) => {
      const result = await ImageTranslationNative.analyze(bytes, limit);
      return {
        status: result.status,
        format: result.format ?? null,
        width: result.width ?? null,
        height: result.height ?? null,
        png: result.png ?? null,
      };
    },
    chooseSavePath: (name) => DocumentFilesNative.chooseSavePath(name),
    writeNewFile: async (path, bytes) =>
      (await DocumentFilesNative.writeDocument(path, bytes)).status,
  } satisfies ImageFilePorts);

  let publish: () => void = () => {};
  const images = createPlatformImageSession(history, () => publish(), files);
  const view = signal(images.session.view());
  publish = () => view.set(images.session.view());

  void (async () => {
    await loadLanguage();
    await loadModelsState();
    await presetsStore.load();
    await ocrChannels.load();
    // The shell applies the saved toolbar choices before it renders the page.
    await imagePreferences.load();
    const saved = imagePreferences.snapshot();
    if (saved.presetId !== null) images.session.setPreset(saved.presetId);
    images.session.setSource(saved.sourceLanguage);
    images.session.setTarget(saved.targetLanguage);
    if (params.fileBase64) {
      // A picked file arrives through the picker double; the page reads it the same way.
      void params.fileBase64;
    }
    status.set("ready");
  })();

  return (
    <PageSurface testID="image-translation-page">
      <ImageTranslationPage
        view={view()}
        session={images.session}
        files={files}
        onOpenOcrSettings={() => status.set("ocr-settings")}
        onOpenPresets={() => status.set("presets")}
      />
      <View testID="harness-status">
        <Text>{status()}</Text>
      </View>
      <ToastViewport />
    </PageSurface>
  );
}

mount(HarnessApp);
