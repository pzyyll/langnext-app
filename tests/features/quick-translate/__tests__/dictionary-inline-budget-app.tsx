import { mount, signal, Storage, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import type { DictionaryFullEntryReference } from "../../../../src/integrations/dictionary";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
} from "../../../../src/platform/dictionary-native";
import {
  DictionaryFullEntry,
  dictionaryEntryTheme,
} from "../../../../src/features/quick-translate/dictionary-full-entry";
import { loadAppearance } from "../../../../src/features/settings/appearance";
import { loadLanguage } from "../../../../src/features/settings/language";

const FIXTURE = "ext/langnext-native/tests/fixtures/mdict/resources-v2.mdx";

function InlineBudgetApp(props: { reference: DictionaryFullEntryReference }) {
  const events = signal<string[]>([]);
  const record = (key: string) => events.update((list) => [...list, key]);
  const runtime: LocalDictionaryRuntime = {
    ...nativeDictionaryRuntime,
    renderLinkedEntry: undefined,
    async renderEntry(dictionary, term, includeAssets) {
      const result = await DictionaryNative.renderEntry(dictionary, term, includeAssets);
      if (result.html.includes("Inline budget entry")) {
        result.html += `<script>window.addEventListener("load", function () {
          var link = document.createElement("a");
          link.href = "entry://" + (document.body.textContent.includes("Inline budget entry")
            ? "inline-entry-shown" : "inline-entry-missing");
          document.body.appendChild(link);
          link.click();
          link.remove();
        });</script>`;
      }
      return result;
    },
  };
  return (
    <View class="h-[640px] flex-col bg-background">
      <Text>{events().join(" | ") || "Waiting for inline entry"}</Text>
      <DictionaryFullEntry
        readOnly
        reference={props.reference}
        runtime={runtime}
        theme={dictionaryEntryTheme("drawer")}
        onFallback={(reason) => record(`inline-fallback-${reason}`)}
        onClose={() => {}}
        onLink={({ key }) => {
          if (key) record(key);
        }}
      />
    </View>
  );
}

void (async () => {
  await loadAppearance();
  await loadLanguage();
  const path = (await Storage.getItem("__test.inline.path")) ?? FIXTURE;
  const result = await DictionaryNative.lookupLocal("inline-budget", [path], [], [], false, []);
  const fullEntry = result.hit?.fullEntry;
  if (!fullEntry) throw new Error("Inline budget fixture is missing");
  mount(() => <InlineBudgetApp reference={fullEntry} />);
})();
