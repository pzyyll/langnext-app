// ABOUTME: Windows gate app for the native SQLite dictionary index.
// ABOUTME: It imports the fixture, checks status, and performs an indexed lookup and render.
import { mount, signal, Text } from "nsh";
import { DictionaryNative } from "langnext-native";

const FIXTURE = "ext/langnext-native/tests/fixtures/mdict/langnext-v2.mdx";

function IndexApp() {
  const result = signal("loading");
  void (async () => {
    try {
      const report = await DictionaryNative.indexLocal([FIXTURE], [], false);
      const status = await DictionaryNative.indexStatus([FIXTURE], [], false);
      const lookup = await DictionaryNative.lookupLocal("css", [FIXTURE], [], [], false, []);
      const token = lookup.hit?.fullEntry?.dictionary;
      const render = token ? await DictionaryNative.renderEntry(token, "css", false) : null;
      result.set(JSON.stringify({ report, status, lookup, html: render?.html ?? "" }));
    } catch (error) {
      result.set(`error:${String(error)}`);
    }
  })();
  return <Text testID="index-result">{result()}</Text>;
}

mount(IndexApp);
