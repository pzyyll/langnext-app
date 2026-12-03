// ABOUTME: Reads a real MDX/MDD fixture and measures its styles in Windows WebView2.
import { mount, signal, Storage, Text, View, WebView, type WebViewRef } from "nsh";
import { DictionaryNative } from "langnext-native";
import { buildEntryDocument, type EntryDocument } from "../dictionary-document";
import { dictionaryEntryTheme } from "../dictionary-full-entry";

const FIXTURE = "ext/langnext-native/tests/fixtures/mdict/resources-v2.mdx";

function StyleProbe(props: { document: EntryDocument }) {
  const result = signal("");
  let web: WebViewRef | null = null;
  let measured = false;
  return (
    <View class="flex-1">
      <Text>{result() ? "styles measured" : "waiting for styles"}</Text>
      <Text>{result()}</Text>
      <WebView
        class="min-h-0 flex-1"
        html={props.document.html}
        injectedJavaScript={props.document.bridgeScript}
        ref={(node) => {
          web = node;
        }}
        onMessage={({ data }) => {
          if (data.startsWith("style: ")) {
            result.set(data);
          } else if (!measured && data.includes('"type":"ready"')) {
            measured = true;
            web?.injectJavaScript(`(function () {
              var target = document.getElementById("style-probe");
              if (!target) return;
              var label = document.getElementById("style-toggle-label");
              if (label) {
                var before = getComputedStyle(target).display;
                label.click();
                window.nsh.postMessage("style: " + before + " to " + getComputedStyle(target).display);
                return;
              }
              var style = getComputedStyle(target);
              var background = style.backgroundImage.includes("data:image/png;base64,")
                ? "local background" : "no local background";
              window.nsh.postMessage("style: " + style.color + "; " + background);
            })()`);
          }
        }}
      />
    </View>
  );
}

void (async () => {
  const term = (await Storage.getItem("__test.styles.entry")) ?? "";
  const { hit } = await DictionaryNative.lookupLocal(term, [FIXTURE], [], [], false, []);
  const reference = hit?.fullEntry;
  if (!reference) throw new Error("missing style fixture entry");
  const entry = await DictionaryNative.renderEntry(reference.dictionary, reference.term, true);
  mount(() => {
    const document = buildEntryDocument(entry.html, dictionaryEntryTheme("drawer"));
    if ("oversize" in document) throw new Error("style fixture exceeded the document budget");
    return <StyleProbe document={document} />;
  });
})();
