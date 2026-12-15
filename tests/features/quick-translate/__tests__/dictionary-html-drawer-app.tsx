import { mount, signal, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import type { DictionaryEntry } from "../../../../src/integrations/dictionary";
import { loadLanguage } from "../../../../src/features/settings/language";
import {
  DockedDictionaryDrawer,
  type DictionaryDrawerState,
} from "../../../../src/features/quick-translate/dictionary-drawer";
import type { QuickSpeechCoordinator } from "../../../../src/features/quick-translate/speech";

const FIXTURE = "ext/langnext-native/tests/fixtures/mdict/langnext-v2.mdx";

const speech = {
  control: () => ({ disabled: true, label: "Speak", icon: "mdi:volume-high", busy: false }),
  toggle: () => {},
  drawerDictionaryError: () => null,
} as unknown as QuickSpeechCoordinator;

function entryFromHit(
  hit: NonNullable<Awaited<ReturnType<typeof DictionaryNative.lookupLocal>>["hit"]>,
): DictionaryEntry {
  return {
    found: true,
    term: hit.entry.term,
    phonetics: hit.entry.phonetics,
    senses: hit.entry.senses.map((sense) => ({
      partOfSpeech: sense.partOfSpeech,
      glosses: sense.glosses,
      ...(sense.example ? { example: sense.example } : {}),
      ...(sense.exampleTranslation ? { exampleTranslation: sense.exampleTranslation } : {}),
    })),
    ...(hit.entry.notes ? { notes: hit.entry.notes } : {}),
    ...(hit.fullEntry ? { fullEntry: hit.fullEntry } : {}),
  };
}

function HtmlDrawerApp() {
  const ready = signal(false);
  const status = signal("loading");
  const state = signal<DictionaryDrawerState>({ open: true, canGoBack: false, active: null });
  void (async () => {
    try {
      const lookup = await DictionaryNative.lookupLocal("graphic", [FIXTURE], [], [], false, []);
      if (!lookup.hit) {
        status.set("missing");
        return;
      }
      const entry = entryFromHit(lookup.hit);
      state.set({
        open: true,
        canGoBack: false,
        active: {
          status: "entry",
          query: { term: "graphic", explanationLanguage: "zh", region: "drawer" },
          entry,
          anki: { status: "idle" },
        },
      });
      ready.set(true);
      status.set("ready");
    } catch (error) {
      status.set("error:" + String(error));
    }
  })();
  return (
    <View class="h-[720px] flex-col bg-background">
      <Text testID="html-drawer-status">{status()}</Text>
      <If when={ready()}>
        <DockedDictionaryDrawer
          state={state()}
          speech={speech}
          preferHtmlEntry
          onBack={() => {}}
          onPromote={() => {}}
          onClose={() => state.update((current) => ({ ...current, open: false }))}
          onRetry={() => {}}
          onDrillDown={() => {}}
          onLayoutHeight={() => {}}
        />
      </If>
    </View>
  );
}

void (async () => {
  await loadLanguage();
  mount(HtmlDrawerApp);
})();
