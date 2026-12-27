import theme from "../../../../theme.json";
import { mount, signal, Text, View } from "nsh";
import { Button } from "../../../../src/components/ui/button";
import { InlineNotice } from "../../../../src/components/ui/inline-notice";
import type { DictionaryFullEntryReference } from "../../../../src/integrations/dictionary";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
} from "../../../../src/platform/dictionary-native";
import { loadAppearance } from "../../../../src/features/settings/appearance";
import { loadLanguage } from "../../../../src/features/settings/language";
import type { CardAnkiState } from "../../../../src/features/quick-translate/anki-control";
import {
  DictionaryFullEntry,
  dictionaryEntryTheme,
} from "../../../../src/features/quick-translate/dictionary-full-entry";

interface TabSnapshot {
  fullEntry: DictionaryFullEntryReference;
  anki: CardAnkiState;
}

function StabilityApp() {
  const renderCount = signal(0);
  const tab = signal<TabSnapshot>({
    fullEntry: { dictionary: "dict-1", term: "grok", title: "ODE" },
    anki: { status: "idle" },
  });

  const countingRuntime: LocalDictionaryRuntime = {
    ...nativeDictionaryRuntime,
    renderLinkedEntry: undefined,
    async renderEntry(_dictionary, term) {
      renderCount.update((count) => count + 1);
      return {
        html: `<p>${term}</p>`,
        oversize: false,
        skippedAssets: 0,
        assetsDropped: false,
      };
    },
  };

  const errorMessage = () => {
    const anki = tab().anki;
    return anki.status === "error" ? anki.message : null;
  };

  return (
    <View class="h-[640px] flex-col gap-2 bg-background p-4">
      <View class="flex-row items-center gap-2">
        <Text testID="full-entry-render-count">{String(renderCount())}</Text>
        <Text>
          {dictionaryEntryTheme("drawer").background === theme.cssVars.light["surface-subtle"] &&
          dictionaryEntryTheme("drawer").colorScheme === "light"
            ? "Light entry"
            : "Other entry"}
        </Text>
        <Button
          testID="stability-set-error"
          size="xs"
          label="Set error"
          onPress={() =>
            tab.update((current) => ({
              fullEntry: { ...current.fullEntry },
              anki: { status: "error", message: "duplicate" },
            }))
          }
        />
        <Button
          testID="stability-dismiss-error"
          size="xs"
          label="Dismiss error"
          onPress={() =>
            tab.update((current) => ({
              fullEntry: { ...current.fullEntry },
              anki: { status: "idle" },
            }))
          }
        />
        <Button
          testID="stability-switch-term"
          size="xs"
          label="Switch term"
          onPress={() =>
            tab.set({
              fullEntry: { dictionary: "dict-1", term: "present", title: "ODE" },
              anki: { status: "idle" },
            })
          }
        />
      </View>

      <If when={errorMessage() !== null}>
        <InlineNotice testID="stability-notice" message={errorMessage() ?? ""} />
      </If>

      <DictionaryFullEntry
        readOnly
        reference={tab().fullEntry}
        theme={dictionaryEntryTheme("drawer")}
        runtime={countingRuntime}
        webViewAvailable={() => Promise.resolve(true)}
        onFallback={() => {}}
        onClose={() => {}}
      />
    </View>
  );
}

void (async () => {
  await loadAppearance();
  await loadLanguage();
  mount(StabilityApp);
})();
