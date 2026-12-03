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
import { fixtureSpeech, toDrawerEntry } from "./dictionary-drawer-fixture";

const FIXTURES = [
  "ext/langnext-native/tests/fixtures/mdict/navigation-v2.mdx",
  "ext/langnext-native/tests/fixtures/mdict/navigation-other.mdx",
  "ext/langnext-native/tests/fixtures/mdict/resources-v2.mdx",
];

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
  const observation = signal("");
  let lastScroll = 0;
  let expectedRestore: number | null = null;

  const follow = async (
    current: DictionaryFullEntryReference,
    term: string,
  ): Promise<DictionaryEntry[]> => {
    if (
      term === "fixture-media-failed" ||
      term === "fixture-media-omitted" ||
      term === "fixture-style-retained" ||
      term === "fixture-style-changed"
    ) {
      observation.set(term);
      return [];
    }
    lastScroll = scroll();
    let direct: Awaited<ReturnType<typeof DictionaryNative.lookupInDictionary>> | null = null;
    try {
      direct = await DictionaryNative.lookupInDictionary(current.dictionary, term);
    } catch {
      direct = null;
    }
    const directHits = direct?.hits?.length ? direct.hits : direct?.hit ? [direct.hit] : [];
    if (directHits.length > 0) return directHits.map(toDrawerEntry);
    const lookup = await DictionaryNative.lookupLocal(term, FIXTURES, [], [], false, []);
    const hits = lookup.hits?.length ? lookup.hits : lookup.hit ? [lookup.hit] : [];
    return hits.map(toDrawerEntry);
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
          entry: toDrawerEntry(lookup.hit),
          anki: { status: "idle" },
        },
      });
      status.set("ready");
    } catch (error) {
      status.set("error:" + String(error));
    }
  })();

  return (
    <View testID="parity-test-surface" class="h-[820px] flex-col bg-background" onPress={() => {}}>
      <Text testID="parity-status">{status()}</Text>
      <Text testID="parity-scroll">{Math.round(scroll())}</Text>
      <Text testID="parity-deep">{deep() ? "deep" : "shallow"}</Text>
      <Text testID="parity-restored">{restored() ? "restored" : "waiting"}</Text>
      <Text>{observation() || "waiting for media probe"}</Text>
      <If when={status() === "ready"}>
        <DockedDictionaryDrawer
          state={state()}
          speech={fixtureSpeech}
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
