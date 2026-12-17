import { mount, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { DictionaryNative } from "langnext-native";
import { Button } from "../../../../src/components/ui/button";
import type { DictionaryEntry } from "../../../../src/integrations/dictionary";
import { loadAppearance } from "../../../../src/features/settings/appearance";
import { loadLanguage } from "../../../../src/features/settings/language";
import {
  DockedDictionaryDrawer,
  type DictionaryDrawerState,
} from "../../../../src/features/quick-translate/dictionary-drawer";
import type { QuickSpeechCoordinator } from "../../../../src/features/quick-translate/speech";

const FIRST = "ext/langnext-native/tests/fixtures/mdict/langnext-v2.mdx";
const SECOND = "ext/langnext-native/tests/fixtures/mdict/engine-v3.mdx";

const speechError = signal<string | null>(null);

const speech = {
  control: () => ({ disabled: true, label: "Speak", icon: "mdi:volume-high", busy: false }),
  toggle: () => {},
  drawerDictionaryError: () => speechError(),
  dismissDrawerDictionaryError: () => speechError.set(null),
} as unknown as QuickSpeechCoordinator;

function toEntry(
  hit: NonNullable<Awaited<ReturnType<typeof DictionaryNative.lookupLocal>>["hit"]>,
): DictionaryEntry {
  return {
    found: true,
    term: hit.entry.term,
    phonetics: hit.entry.phonetics,
    senses: hit.entry.senses.map((sense) => ({
      partOfSpeech: sense.partOfSpeech,
      glosses: sense.glosses,
    })),
    ...(hit.entry.notes ? { notes: hit.entry.notes } : {}),
  };
}

function App() {
  const ready = signal(false);
  const status = signal("loading");
  const state = signal<DictionaryDrawerState>({ open: true, canGoBack: false, active: null });
  void (async () => {
    try {
      const lookup = await DictionaryNative.lookupLocal("css", [FIRST, SECOND], [], [], false, []);
      const hits = lookup.hits ?? (lookup.hit ? [lookup.hit] : []);
      if (hits.length < 2) {
        status.set(`hits:${hits.length}`);
        return;
      }
      const entries = hits.map(toEntry);
      state.set({
        open: true,
        canGoBack: false,
        active: {
          status: "entry",
          query: { term: "css", explanationLanguage: "zh", region: "drawer" },
          entry: entries[0],
          entries,
          anki: { status: "idle" },
        },
      });
      ready.set(true);
      status.set("ready");
    } catch (error) {
      status.set("error:" + String(error));
    }
  })();
  const setAnkiError = (message: string | null) => {
    state.update((current) => {
      if (!current.active || current.active.status !== "entry") return current;
      return {
        ...current,
        active: {
          ...current.active,
          anki: message === null ? { status: "idle" } : { status: "error", message },
        },
      };
    });
  };
  return (
    <View class="h-[720px] flex-col bg-background">
      <View class="flex-row items-center gap-2">
        <Text testID="multi-drawer-status">{status()}</Text>
        <Button
          testID="multi-drawer-trigger-anki-error"
          size="xs"
          label="Anki error"
          onPress={() => setAnkiError(t("quickTranslate.ankiError.duplicate"))}
        />
        <Button
          testID="multi-drawer-trigger-speech-error"
          size="xs"
          label="Speech error"
          onPress={() => speechError.set("Speech failed.")}
        />
      </View>
      <If when={ready()}>
        <DockedDictionaryDrawer
          state={state()}
          speech={speech}
          preferHtmlEntry
          onBack={() => {}}
          onPromote={() => {}}
          onClose={() => state.update((current) => ({ ...current, open: false }))}
          onRetry={() => {}}
          onDismissAnkiError={() => setAnkiError(null)}
          onDrillDown={() => {}}
          onLayoutHeight={() => {}}
        />
      </If>
    </View>
  );
}

void (async () => {
  await loadAppearance();
  await loadLanguage();
  mount(App);
})();
