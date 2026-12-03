// ABOUTME: Exercises the production entry WebView with local fixtures and an HTTP test listener.
import { mount, signal, Storage, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import { DICTIONARY_WEBVIEW_LOOPBACK as LOOPBACK } from "../../../../.mise/tests/dictionary-webview-loopback";
import type { DictionaryFullEntryReference } from "../../../integrations/dictionary";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
} from "../../../platform/dictionary-native";
import { dictionaryEntryTheme, DictionaryFullEntry } from "../dictionary-full-entry";
import { loadLanguage } from "../../settings/language";

const DIR = "ext/langnext-native/tests/fixtures/mdict";
const CURRENT = `${DIR}/resources-v2.mdx`;
const OTHER = `${DIR}/langnext-v2.mdx`;

async function find(term: string, source: string) {
  const result = await DictionaryNative.lookupLocal(term, [source], [], [], false, []);
  const reference = result.hit?.fullEntry;
  if (!reference) throw new Error(`Missing fixture entry: ${term}`);
  return reference;
}

function firstImage(html: string) {
  const src = /<img src="([^"]+)"/.exec(html)?.[1];
  if (!src) throw new Error("The renderer did not issue an image URL");
  return src;
}

function GateApp(props: {
  first: DictionaryFullEntryReference;
  second: DictionaryFullEntryReference;
  foreign: string;
  navigation: string;
  subresource: string;
  media: string;
  top: string;
}) {
  const reference = signal(props.first);
  const results = signal<string[]>([]);
  let previousImage = "";
  const runtime: LocalDictionaryRuntime = {
    ...nativeDictionaryRuntime,
    async renderLinkedEntry(dictionary, term, documentId) {
      const result = await DictionaryNative.renderLinkedEntry(dictionary, term, documentId);
      const own = firstImage(result.entry.html);
      const retired = previousImage;
      previousImage = own;
      const boundary = own.slice(0, own.lastIndexOf("/") + 1);
      const code = retired
        ? `Promise.all([
          check("current", ${JSON.stringify(own)}),
          check("cross-source", ${JSON.stringify(props.foreign)}),
          check("out-of-bounds", ${JSON.stringify(boundary + result.resourceKeys.length)}),
          check("escaped", ${JSON.stringify(boundary + "../outside.png")}),
          check("retired", ${JSON.stringify(retired)}),
          check("external-image", ${JSON.stringify(props.subresource)}),
          checkMedia(${JSON.stringify(props.media)})
        ]).then(function () {
          report("top-attempted");
          try { window.top.location.assign(${JSON.stringify(props.top)}); } catch {}
          report("frame-attempted");
          window.location.assign(${JSON.stringify(props.navigation)});
        });`
        : `check("old-current", ${JSON.stringify(own)});`;
      result.entry.html += `<script>
        function report(name) {
          var link = document.createElement("a");
          link.href = "entry://" + name;
          document.body.appendChild(link);
          link.click();
          link.remove();
        }
        function check(name, url) {
          return new Promise(function (resolve) {
            var img = new Image();
            function finish(status) { report(name + "-" + status); resolve(); }
            img.onload = function () { finish(img.naturalWidth > 0 ? "loaded" : "refused"); };
            img.onerror = function () { finish("refused"); };
            img.src = url;
          });
        }
        function checkMedia(url) {
          return new Promise(function (resolve) {
            var audio = document.createElement("audio");
            function finish(status) {
              report("external-media-" + status);
              audio.remove();
              resolve();
            }
            audio.addEventListener("error", function () { finish("refused"); }, { once: true });
            audio.addEventListener("loadedmetadata", function () { finish("loaded"); }, { once: true });
            audio.preload = "auto";
            audio.src = url;
            document.body.appendChild(audio);
            audio.load();
          });
        }
        window.addEventListener("load", function () { ${code} });
      </script>`;
      return result;
    },
  };
  return (
    <View class="flex-1 flex-col">
      <Text>{results().join(" | ")}</Text>
      <DictionaryFullEntry
        reference={reference()}
        theme={dictionaryEntryTheme("drawer")}
        readOnly
        runtime={runtime}
        onClose={() => {}}
        onFallback={(reason) => results.update((lines) => [...lines, reason])}
        onLink={({ key }) => {
          if (!key) return;
          results.update((lines) => [...lines, key]);
          if (key === "old-current-loaded") reference.set(props.second);
        }}
      />
    </View>
  );
}

void (async () => {
  const origin = await Storage.getItem("__test.resourceGate.origin");
  const first = await find("only-numbered", CURRENT);
  const second = await find("volumes", CURRENT);
  const other = await find("graphic", OTHER);
  const foreign = await DictionaryNative.renderLinkedEntry(
    other.dictionary,
    other.term,
    crypto.randomUUID(),
  );
  await loadLanguage();
  mount(() => (
    <GateApp
      first={first}
      second={second}
      foreign={firstImage(foreign.entry.html)}
      navigation={origin + LOOPBACK.resourceFramePath}
      top={origin + LOOPBACK.resourceTopPath}
      subresource={origin + LOOPBACK.resourceImagePath}
      media={origin + LOOPBACK.resourceMediaPath}
    />
  ));
})();
