import { mount, signal, Storage, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import { DICTIONARY_WEBVIEW_LOOPBACK as LOOPBACK } from "../../../../.mise/tests/dictionary-webview-loopback";
import type { DictionaryEntry } from "../../../../src/integrations/dictionary";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
} from "../../../../src/platform/dictionary-native";
import { DockedDictionaryDrawer } from "../../../../src/features/quick-translate/dictionary-drawer";
import {
  DictionaryFullEntry,
  dictionaryEntryTheme,
} from "../../../../src/features/quick-translate/dictionary-full-entry";
import { loadLanguage } from "../../../../src/features/settings/language";
import { fixtureSpeech, toDrawerEntry } from "./dictionary-drawer-fixture";

const DIR = "ext/langnext-native/tests/fixtures/mdict";
const CURRENT = `${DIR}/resources-v2.mdx`;
const OTHER = `${DIR}/langnext-v2.mdx`;

async function find(term: string, source: string) {
  const result = await DictionaryNative.lookupLocal(term, [source], [], [], false, []);
  if (!result.hit?.fullEntry) throw new Error(`Missing fixture entry: ${term}`);
  return toDrawerEntry(result.hit);
}

function firstImage(html: string) {
  const src = /<img src="([^"]+)"/.exec(html)?.[1];
  if (!src) throw new Error("The renderer did not issue an image URL");
  return src;
}

function GateApp(props: {
  first: DictionaryEntry;
  second: DictionaryEntry;
  foreignOwner: DictionaryEntry;
  navigation: string;
  subresource: string;
  media: string;
  top: string;
}) {
  const results = signal<string[]>([]);
  const scroll = signal(0);
  const state = {
    open: true,
    canGoBack: false,
    active: {
      status: "entry" as const,
      query: { term: props.first.term, region: "drawer" as const, explanationLanguage: "en" },
      entry: props.first,
      anki: { status: "idle" as const },
    },
  };
  let previousImage = "";
  let foreignImage = "";
  let residentFrame = "";
  let refusedNavigation = false;
  const addResult = (key: string) => results.update((lines) => [...lines, key]);
  const ownerRuntime: LocalDictionaryRuntime = {
    ...nativeDictionaryRuntime,
    async renderLinkedEntry(dictionary, term, documentId) {
      const record = await DictionaryNative.renderLinkedEntry(dictionary, term, documentId);
      foreignImage = firstImage(record.entry.html);
      record.entry.html += `<script>
        function checkOwner(phase) {
          var image = new Image();
          function report(state) {
            var link = document.createElement("a");
            link.href = "entry://foreign-owner-" + phase + "-" + state;
            document.body.appendChild(link);
            link.click();
            link.remove();
          }
          image.src = ${JSON.stringify(foreignImage)};
          image.decode().then(function () {
            report(image.naturalWidth > 0 ? "loaded" : "refused");
          }, function () { report("refused"); });
        }
        window.addEventListener("load", function () { checkOwner("before"); });
        document.body.insertAdjacentHTML("beforeend", '<button id="foreign-owner-control" type="button" style="position:absolute;top:0;left:0">Recheck owner</button>');
        document.getElementById("foreign-owner-control").addEventListener("click", function (event) {
          if (event.isTrusted) checkOwner("after");
        });
      </script>`;
      return record;
    },
  };
  const runtime: LocalDictionaryRuntime = {
    ...nativeDictionaryRuntime,
    async renderLinkedEntry(dictionary, term, documentId) {
      const result = await DictionaryNative.renderLinkedEntry(dictionary, term, documentId);
      const own = firstImage(result.entry.html);
      const retired = previousImage;
      previousImage = own;
      const boundary = own.slice(0, own.lastIndexOf("/") + 1);
      const code = retired
        ? `document.getElementById("gate-probes").addEventListener("click", function () {
        Promise.all([
          check("current", ${JSON.stringify(own)}),
          check("cross-source", ${JSON.stringify(foreignImage)}),
          check("out-of-bounds", ${JSON.stringify(boundary + result.resourceKeys.length)}),
          check("escaped", ${JSON.stringify(boundary + "../outside.png")}),
          check("retired", ${JSON.stringify(retired)}),
          check("external-image", ${JSON.stringify(props.subresource)}),
          checkMedia(${JSON.stringify(props.media)})
        ]).then(function () {
          report("top-attempted");
          try { window.top.location.assign(${JSON.stringify(props.top)}); } catch {}
          report("frame-attempted");
          try { window.location.assign(${JSON.stringify(props.navigation)}); } catch {}
        });
        }, { once: true });
        var frameNonce = String(performance.timeOrigin);
        var image = document.images[0];
        image.decode().then(function () {
          if (image.naturalWidth > 0) report("gate-image-decoded-" + frameNonce);
        }, function () { report("gate-ready-refused"); });`
        : `check("old-current", ${JSON.stringify(own)}).then(function () {
          report(${JSON.stringify(props.second.term + "#gate-probes")});
        });`;
      if (retired) {
        const lines = "<p>Dictionary article line</p>".repeat(48);
        result.entry.html +=
          lines + '<button id="gate-probes" type="button">Run gate probes</button>' + lines;
      }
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
    <View testID="gate-test-surface" class="flex-1 flex-col" onPress={() => {}}>
      <Text class="truncate">{results().join(" | ") || "Waiting for probes"}</Text>
      <Text>{"gate-scroll:" + Math.round(scroll())}</Text>
      <View testID="gate-foreign-owner" class="h-20 shrink-0">
        <DictionaryFullEntry
          reference={props.foreignOwner.fullEntry!}
          theme={dictionaryEntryTheme("drawer")}
          readOnly
          runtime={ownerRuntime}
          onClose={() => {}}
          onFallback={(reason) => addResult("foreign-owner-" + reason)}
          onLink={({ key }) => {
            if (key) addResult(key);
          }}
        />
      </View>
      <If when={results().includes("foreign-owner-before-loaded")}>
        <DockedDictionaryDrawer
          state={state}
          speech={fixtureSpeech}
          preferHtmlEntry
          runtime={runtime}
          onBack={() => {}}
          onPromote={() => {}}
          onClose={() => {}}
          onRetry={() => {}}
          onDrillDown={() => {}}
          onScrollOffset={scroll.set}
          onFollowLink={async (_current, key) => {
            if (key === props.second.term) return [props.second];
            if (key === "frame-attempted") refusedNavigation = true;
            if (key.startsWith("gate-image-decoded-")) {
              const nonce = key.slice("gate-image-decoded-".length);
              if (!residentFrame && !refusedNavigation) {
                residentFrame = nonce;
                addResult("gate-ready-loaded");
              } else if (refusedNavigation && nonce !== residentFrame) {
                addResult("restored-new-frame-image-decoded");
              }
            } else {
              addResult(key);
            }
            return [];
          }}
        />
      </If>
    </View>
  );
}

void (async () => {
  const origin = await Storage.getItem("__test.resourceGate.origin");
  const first = await find("only-numbered", CURRENT);
  const second = await find("volumes", CURRENT);
  const other = await find("graphic", OTHER);
  await loadLanguage();
  mount(() => (
    <GateApp
      first={first}
      second={second}
      foreignOwner={other}
      navigation={origin + LOOPBACK.resourceFramePath}
      top={origin + LOOPBACK.resourceTopPath}
      subresource={origin + LOOPBACK.resourceImagePath}
      media={origin + LOOPBACK.resourceMediaPath}
    />
  ));
})();
