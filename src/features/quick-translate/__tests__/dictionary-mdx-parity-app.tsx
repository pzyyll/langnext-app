// ABOUTME: Windows parity harness for drawer link navigation, anchors, and Back.
// ABOUTME: It reads prepared fixtures and exposes the drawer term, source, and scroll.
import { mount, signal, Storage, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import type {
  DictionaryEntry,
  DictionaryFullEntryReference,
} from "../../../integrations/dictionary";
import { DockedDictionaryDrawer, type DictionaryDrawerState } from "../dictionary-drawer";
import { loadLanguage } from "../../settings/language";
import type { QuickSpeechCoordinator } from "../speech";

const FIXTURES = [
  "ext/langnext-native/tests/fixtures/mdict/navigation-v2.mdx",
  "ext/langnext-native/tests/fixtures/mdict/navigation-other.mdx",
  "ext/langnext-native/tests/fixtures/mdict/resources-v2.mdx",
];

const speech = {
  control: () => ({ disabled: true, label: "Speak", icon: "mdi:volume-high", busy: false }),
  toggle: () => {},
  drawerDictionaryError: () => null,
} as unknown as QuickSpeechCoordinator;

type LocalHit = NonNullable<Awaited<ReturnType<typeof DictionaryNative.lookupLocal>>["hit"]>;

function toEntry(hit: LocalHit): DictionaryEntry {
  const entry: DictionaryEntry = {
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
  return entry;
}

function ParityApp(props: { entry: string }) {
  const state = signal<DictionaryDrawerState>({
    open: true,
    canGoBack: false,
    active: null,
  });
  const status = signal("loading");
  const scroll = signal(0);
  const restored = signal(false);
  const deep = signal(false);
  let lastScroll = 0;
  let expectedRestore: number | null = null;

  const follow = async (
    current: DictionaryFullEntryReference,
    term: string,
  ): Promise<DictionaryEntry[]> => {
    lastScroll = scroll();
    let direct: Awaited<ReturnType<typeof DictionaryNative.lookupInDictionary>> | null = null;
    try {
      direct = await DictionaryNative.lookupInDictionary(current.dictionary, term);
    } catch {
      direct = null;
    }
    const directHits = direct?.hits?.length ? direct.hits : direct?.hit ? [direct.hit] : [];
    if (directHits.length > 0) return directHits.map(toEntry);
    const lookup = await DictionaryNative.lookupLocal(term, FIXTURES, [], [], false, []);
    const hits = lookup.hits?.length ? lookup.hits : lookup.hit ? [lookup.hit] : [];
    return hits.map(toEntry);
  };

  void (async () => {
    try {
      const lookup = await DictionaryNative.lookupLocal(props.entry, FIXTURES, [], [], false, []);
      if (!lookup.hit) {
        status.set("missing");
        return;
      }
      state.set({
        open: true,
        canGoBack: false,
        active: {
          status: "entry",
          query: {
            term: props.entry,
            explanationLanguage: "en",
            region: "drawer",
          },
          entry: toEntry(lookup.hit),
          anki: { status: "idle" },
        },
      });
      status.set("ready");
    } catch (error) {
      status.set("error:" + String(error));
    }
  })();

  return (
    <View class="h-[820px] flex-col bg-background">
      <Text testID="parity-status">{status()}</Text>
      <Text testID="parity-scroll">{Math.round(scroll())}</Text>
      <Text testID="parity-deep">{deep() ? "deep" : "shallow"}</Text>
      <Text testID="parity-restored">{restored() ? "restored" : "waiting"}</Text>
      <If when={status() === "ready"}>
        <DockedDictionaryDrawer
          state={state()}
          speech={speech}
          preferHtmlEntry
          onBack={() => {}}
          onPromote={() => {}}
          onClose={() => {}}
          onRetry={() => {}}
          onDrillDown={() => {}}
          onLayoutHeight={() => {}}
          onFollowLink={follow}
          onScrollOffset={(offset) => {
            scroll.set(offset);
            if (offset > 300) deep.set(true);
            if (expectedRestore !== null && Math.abs(offset - expectedRestore) <= 40) {
              restored.set(true);
              expectedRestore = null;
            }
          }}
          onLinkBack={() => {
            expectedRestore = lastScroll;
            restored.set(false);
          }}
        />
      </If>
    </View>
  );
}

void (async () => {
  const entry = (await Storage.getItem("__test.entry")) ?? "start-local";
  await loadLanguage();
  mount(() => <ParityApp entry={entry} />);
})();
