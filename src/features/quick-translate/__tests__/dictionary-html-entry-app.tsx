// ABOUTME: Windows gate for the read-only HTML/CSS dictionary entry.
// ABOUTME: It resolves a real fixture reference and renders it without JavaScript.
import { mount, signal, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import type { DictionaryFullEntryReference } from "../../../integrations/dictionary";
import { DictionaryFullEntry, dictionaryEntryTheme } from "../dictionary-full-entry";

const FIXTURE = "ext/langnext-native/tests/fixtures/mdict/langnext-v2.mdx";

function HtmlEntryApp() {
  const reference = signal<DictionaryFullEntryReference | null>(null);
  const status = signal("loading");
  void (async () => {
    try {
      const lookup = await DictionaryNative.lookupLocal("graphic", [FIXTURE], [], [], false, []);
      const full = lookup.hit?.fullEntry;
      if (!full) {
        status.set("missing");
        return;
      }
      reference.set(full);
      status.set("ready");
    } catch (error) {
      status.set("error:" + String(error));
    }
  })();
  return (
    <View class="h-96 flex-col">
      <Text testID="html-entry-status">{status()}</Text>
      <If when={reference() !== null}>
        <DictionaryFullEntry
          reference={reference()!}
          readOnly
          theme={dictionaryEntryTheme()}
          onFallback={(reason) => status.set("fallback:" + String(reason))}
          onClose={() => {}}
        />
      </If>
    </View>
  );
}

mount(HtmlEntryApp);
