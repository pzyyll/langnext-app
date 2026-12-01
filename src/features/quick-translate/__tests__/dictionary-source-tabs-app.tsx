// ABOUTME: A press on a dictionary tab selects that hit in the drawer.
// ABOUTME: It mounts the real tab row and shows which index the press reported.
import { effect, mount, signal, Text, View } from "nsh";
import { loadLanguage } from "../../settings/language";
import { DictionarySourceTabs } from "../dictionary-source-tabs";

const TITLES = ["牛津高阶", "简明英汉字典增强版", "柯林斯高阶"];

const DICTIONARY_TEXT: Record<string, string> = {
  牛津高阶: "牛津高阶的词条",
  简明英汉字典增强版: "简明英汉字典增强版的词条",
  柯林斯高阶: "柯林斯高阶的词条",
};

let mounts = 0;

/** A child that reads its state once, so a new text means a new mount. */
function Mounted(props: { title: string }) {
  const at = signal(`挂载${(mounts += 1)}`);
  return <Text testID="dictionary-entry-mount">{`${props.title}:${at()}`}</Text>;
}

/** A child that loads its text from a prop, as the entry view does from its reference. */
function EntryBody(props: { title: string }) {
  const loaded = signal("");
  effect(() => {
    const title = props.title;
    loaded.set(DICTIONARY_TEXT[title] ?? "");
  });
  return <Text testID="dictionary-entry-body">{loaded()}</Text>;
}

function App() {
  const selected = signal(0);
  const show = signal(true);
  return (
    <View class="w-[480px] flex-col gap-2 bg-background p-4">
      <If when={show()}>
        <DictionarySourceTabs
          titles={TITLES}
          selected={selected()}
          testIdPrefix="dictionary-source-tab"
          onSelect={(index) => selected.set(index)}
        />
      </If>
      <Text testID="dictionary-source-chosen">{`选中:${TITLES[selected()]}`}</Text>
      <EntryBody title={TITLES[selected()]} />
      <Each of={[TITLES[selected()]]} key={(title) => title}>
        {(title) => <Mounted title={title()} />}
      </Each>
    </View>
  );
}

void (async () => {
  await loadLanguage();
  mount(App);
})();
