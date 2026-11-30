// ABOUTME: Headless harness for the full-entry drawer: a fake local hit and a stub speech host.
// ABOUTME: The real WebView is absent headless, so these tests cover the fallback and gating.
import { mount, signal, Storage, Text, View } from "nsh";
import type { DictionaryEntry } from "../../../integrations/dictionary";
import { DockedDictionaryDrawer, type DictionaryDrawerState } from "../dictionary-drawer";
import { loadLanguage } from "../../settings/language";
import type { QuickSpeechCoordinator } from "../speech";

const speech = {
  control: () => ({ disabled: true, label: "Speak", icon: "mdi:volume-high", busy: false }),
  toggle: () => {},
  drawerDictionaryError: () => null,
} as unknown as QuickSpeechCoordinator;

function buildEntry(fullEntry: boolean): DictionaryEntry {
  const entry: DictionaryEntry = {
    found: true,
    term: "css",
    phonetics: [{ label: "", ipa: "/ˌsiː ɛs ˈɛs/" }],
    senses: [
      {
        partOfSpeech: "n.",
        glosses: ["a style sheet language"],
        example: "CSS defines the presentation.",
        exampleTranslation: "CSS 定义呈现方式。",
      },
    ],
    notes: ["-K3", "(中高 2238/2319)"],
  };
  if (fullEntry) entry.fullEntry = { dictionary: "source-1", term: "css" };
  return entry;
}

function HarnessApp(props: { fullEntry: boolean }) {
  const state = signal<DictionaryDrawerState>({
    open: true,
    canGoBack: false,
    active: {
      status: "entry",
      query: { term: "css", explanationLanguage: "zh", region: "drawer" },
      entry: buildEntry(props.fullEntry),
      anki: { status: "idle" },
    },
  });

  return (
    <View class="flex-1 bg-background">
      <Text testID="drawer-test-ready">ready</Text>
      <DockedDictionaryDrawer
        state={state()}
        speech={speech}
        onBack={() => state.update((current) => ({ ...current, canGoBack: false }))}
        onPromote={() => {}}
        onClose={() => state.update((current) => ({ ...current, open: false }))}
        onRetry={() => {}}
        onDrillDown={() => {}}
        onLayoutHeight={() => {}}
      />
    </View>
  );
}

void (async () => {
  const fullEntry = (await Storage.getItem("__test.fullEntry")) === "1";
  await loadLanguage();
  mount(() => <HarnessApp fullEntry={fullEntry} />);
})();
