import { mount, signal, Text, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { loadModelsState } from "../../../../src/features/models/store";
import { PRESETS_STORAGE_KEY, presetsStore } from "../../../../src/features/presets/store";
import { loadLanguage } from "../../../../src/features/settings/language";
import { translateWithPreset } from "../../../../src/features/presets/translate";

initializeAiModules();

function TranslateHarnessApp() {
  const status = signal("running");
  const resultJson = signal("");

  void (async () => {
    try {
      await loadLanguage();
      await loadModelsState();
      await presetsStore.load();

      const preset = presetsStore.records()[0];
      if (!preset) {
        resultJson.set(
          JSON.stringify({
            status: "failed",
            error: { kind: "unavailable", message: "missing preset" },
          }),
        );
        status.set("done");
        return;
      }

      // The caller supplies the resolved pair; presets never store languages.
      const outcome = await translateWithPreset({
        preset,
        sourceText: "Hello {{target_language}}",
        sourceLanguage: "en",
        targetLanguage: "zh",
      });

      resultJson.set(JSON.stringify(outcome));
      status.set("done");
    } catch (error) {
      resultJson.set(
        JSON.stringify({
          status: "failed",
          error: {
            kind: "unavailable",
            message: error instanceof Error ? error.message : String(error),
          },
        }),
      );
      status.set("error");
    }
  })();

  return (
    <View class="p-4">
      <Text testID="qt-status">{status()}</Text>
      <Text testID="qt-result">{resultJson()}</Text>
      <Text testID="qt-presets-key">{PRESETS_STORAGE_KEY}</Text>
    </View>
  );
}

mount(TranslateHarnessApp);
