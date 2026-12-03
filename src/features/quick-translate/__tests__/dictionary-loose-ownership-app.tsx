// ABOUTME: Loads two same-directory dictionaries to prove loose assets keep one owner.
import { mount, signal, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import type { DictionaryFullEntryReference } from "../../../integrations/dictionary";
import { DictionaryFullEntry, dictionaryEntryTheme } from "../dictionary-full-entry";
import { loadLanguage } from "../../settings/language";

const DIR = "ext/langnext-native/tests/fixtures/mdict";
const OWNER = `${DIR}/resources-v2.mdx`;
const FOREIGN = `${DIR}/langnext-v2.mdx`;

async function reference(term: string, path: string) {
  const result = await DictionaryNative.lookupLocal(term, [path], [], [], false, []);
  const fullEntry = result.hit?.fullEntry;
  if (!fullEntry) throw new Error(`Missing loose fixture entry: ${term}`);
  return fullEntry;
}

function LooseApp(props: {
  owner: DictionaryFullEntryReference;
  foreign: DictionaryFullEntryReference;
}) {
  const events = signal<string[]>([]);
  const record = (key: string) => events.update((list) => [...list, key]);
  const probe = (prefix: string, entry: DictionaryFullEntryReference) => (
    <View testID={`loose-${prefix}`} class="h-40 shrink-0">
      <DictionaryFullEntry
        readOnly
        reference={entry}
        theme={dictionaryEntryTheme("drawer")}
        onFallback={(reason) => record(`${prefix}-fallback-${reason}`)}
        onClose={() => {}}
        onLink={({ key }) => {
          if (key) record(key);
        }}
      />
    </View>
  );
  return (
    <View testID="loose-test-surface" class="h-[640px] flex-col bg-background">
      <Text>{events().join(" | ") || "Waiting for loose probes"}</Text>
      {probe("owner", props.owner)}
      {probe("foreign", props.foreign)}
    </View>
  );
}

void (async () => {
  await loadLanguage();
  const [owner, foreign] = await Promise.all([
    reference("loose-ownership", OWNER),
    reference("loose-foreign", FOREIGN),
  ]);
  mount(() => <LooseApp owner={owner} foreign={foreign} />);
})();
