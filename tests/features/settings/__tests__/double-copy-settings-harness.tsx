import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { initializeIntegrations } from "../../../../src/app/integrations-setup";
import { AppShell } from "../../../../src/app/shell";
import { Button } from "../../../../src/components/ui/button";
import { loadSplitRailWidths } from "../../../../src/components/layout/split-rail";
import type { DoubleCopyActivationEvent } from "../../../../src/platform/quick-translate";
import { loadModelsState } from "../../../../src/features/models/store";
import { presetsStore } from "../../../../src/features/presets/store";
import {
  doubleCopyEnabled,
  loadQuickTranslatePreferences,
} from "../../../../src/features/quick-translate/preferences";
import { loadAppearance } from "../../../../src/features/settings/appearance";
import { loadLanguage } from "../../../../src/features/settings/language";
import { loadTransparency } from "../../../../src/features/settings/transparency";

initializeIntegrations();

function SettingsDoubleCopyHarness(props: { failMode: "ok" | "throw" }) {
  let listener: ((event: DoubleCopyActivationEvent) => void) | null = null;
  const reads = signal(0);

  return [
    <AppShell
      platformOs="windows"
      quickTranslateOptions={{
        readClipboardText: async () => {
          reads.set(reads() + 1);
          return "Simulated clipboard";
        },
      }}
      doubleCopy={{
        onDoubleCopy(cb) {
          if (props.failMode === "throw") {
            throw new Error("raw input busy");
          }
          listener = cb;
          return () => {
            if (listener === cb) {
              listener = null;
            }
          };
        },
      }}
    />,
    <Window id="harness" focusable={false} activate={false}>
      <View class="flex-row items-center gap-2 px-4 py-1">
        <Button
          testID="dc-harness-trigger"
          label="Trigger DC"
          size="sm"
          onPress={() => listener?.({ hasValidCopy: true })}
        />
        <Text testID="dc-harness-state">{`active=${doubleCopyEnabled()}|reads=${reads()}`}</Text>
      </View>
    </Window>,
  ];
}

void Promise.all([
  loadAppearance(),
  loadLanguage(),
  loadTransparency(),
  loadQuickTranslatePreferences(),
  loadModelsState(),
  presetsStore.load(),
  loadSplitRailWidths(),
  Storage.getItem("__test.dc.failMode"),
]).then(([, , , , , , , failMode]) => {
  mount(() => <SettingsDoubleCopyHarness failMode={failMode === "throw" ? "throw" : "ok"} />);
});
