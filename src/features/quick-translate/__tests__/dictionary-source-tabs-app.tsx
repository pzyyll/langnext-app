// ABOUTME: A press on a dictionary tab or switcher selects that hit in the drawer.
// ABOUTME: Supports default, overflowing ("many"), and short ("two") dictionary lists via storage.
import { effect, mount, signal, Storage, Text, View } from "nsh";
import { loadLanguage } from "../../settings/language";
import { DictionarySourceTabs } from "../dictionary-source-tabs";

const SCENARIO_STORAGE_KEY = "test.dictionaryTabs.scenario";

const SCENARIOS = {
  default: {
    titles: ["牛津高阶", "简明英汉字典增强版", "柯林斯高阶"],
    containerClass: "w-[480px] flex-col gap-2 bg-background p-4",
    drawerStyle: false,
  },
  many: {
    titles: [
      "ODE",
      "牛朗韦柯反查合集",
      "简明英汉字典增强版",
      "柯林斯 COBUILD 高阶英汉双解词典",
      "朗文当代高级英语辞典",
      "韦氏高阶",
    ],
    containerClass: "w-full flex-col gap-2 bg-surface-subtle",
    drawerStyle: true,
  },
  resize: {
    titles: ["ODE", "牛朗韦柯反查合集", "简明英汉字典增强版"],
    containerClass: "w-full flex-col gap-2 bg-surface-subtle",
    drawerStyle: true,
  },
  two: {
    titles: ["ODE", "朗文"],
    containerClass: "w-[340px] flex-col gap-2 bg-surface-subtle",
    drawerStyle: true,
  },
} as const;

type ScenarioName = keyof typeof SCENARIOS;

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
    loaded.set(`${title}的词条`);
  });
  return <Text testID="dictionary-entry-body">{loaded()}</Text>;
}

function App(props: { scenario: ScenarioName }) {
  const config = SCENARIOS[props.scenario];
  const titles = config.titles;
  const selected = signal(0);
  const menuOpen = signal(false);
  return (
    <View class={config.containerClass}>
      <View class={config.drawerStyle ? "border-b border-border/70 px-4" : undefined}>
        <DictionarySourceTabs
          titles={[...titles]}
          selected={selected()}
          testIdPrefix="dictionary-source-tab"
          onSelect={(index) => selected.set(index)}
          onMenuOpenChange={(open) => menuOpen.set(open)}
        />
      </View>
      <View class={config.drawerStyle ? "gap-1 px-4 pb-3" : "gap-1"}>
        <Text testID="dictionary-source-chosen">{`选中:${titles[selected()]}`}</Text>
        <Text testID="dictionary-source-menu-open">{`菜单:${menuOpen() ? "开" : "关"}`}</Text>
        <EntryBody title={titles[selected()]} />
        <Each of={[titles[selected()]]} key={(title) => title}>
          {(title) => <Mounted title={title()} />}
        </Each>
      </View>
    </View>
  );
}

void (async () => {
  await loadLanguage();
  const saved = await Storage.getItem(SCENARIO_STORAGE_KEY);
  const scenario: ScenarioName =
    saved === "many" || saved === "two" || saved === "resize" ? saved : "default";
  mount(() => <App scenario={scenario} />);
})();
