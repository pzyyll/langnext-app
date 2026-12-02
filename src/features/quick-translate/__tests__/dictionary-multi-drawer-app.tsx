// ABOUTME: Two dictionaries hit the same word, so the drawer shows one tab each.
// ABOUTME: It reports the state the press produced, for the desktop window test.
import { mount, signal, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import type { DictionaryEntry } from "../../../integrations/dictionary";
import { loadLanguage } from "../../settings/language";
import { DockedDictionaryDrawer, type DictionaryDrawerState } from "../dictionary-drawer";
import type { QuickSpeechCoordinator } from "../speech";

const FIRST = "ext/langnext-native/tests/fixtures/mdict/langnext-v2.mdx";
const SECOND = "ext/langnext-native/tests/fixtures/mdict/engine-v3.mdx";

const speech = {
  control: () => ({ disabled: true, label: "Speak", icon: "mdi:volume-high", busy: false }),
  toggle: () => {},
  drawerDictionaryError: () => null,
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
  return (
    <View class="h-[720px] flex-col bg-background">
      <Text testID="multi-drawer-status">{status()}</Text>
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
  mount(App);
})();
