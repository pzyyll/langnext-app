// ABOUTME: Windows gate app for the inline dictionary WebView.
// ABOUTME: It runs the shared document builder and bridge, then tries a refused navigation.
import { mount, signal, Storage, Text, View, WebView, type WebViewRef } from "nsh";
import {
  DICTIONARY_WEBVIEW_LOOPBACK,
  DICTIONARY_WEBVIEW_ORIGIN,
} from "../../../../.mise/tests/dictionary-webview-loopback";
import {
  buildEntryDocument,
  buildEntryMeasureScript,
  buildIsolatedEntryDocument,
  type EntryDocument,
  type EntryDocumentTheme,
} from "../dictionary-document";

const THEME: EntryDocumentTheme = {
  background: "#ffffff",
  foreground: "#1a1a1a",
  mutedForeground: "#666666",
  border: "#dddddd",
  accent: "#0a66ff",
  fontFamily: "system-ui, sans-serif",
  fontSize: 16,
  colorScheme: "light",
};

const PAD = "x".repeat(700_000);

function gateDocument(origin: string, large: boolean): EntryDocument | { oversize: true } {
  if (!origin) return buildEntryDocument(`<p>gate</p>${large ? PAD : ""}`, THEME);
  const navigation = JSON.stringify(origin + DICTIONARY_WEBVIEW_LOOPBACK.navigationPath);
  const built = buildIsolatedEntryDocument(
    `<img src="${origin}${DICTIONARY_WEBVIEW_LOOPBACK.subresourcePath}" alt="">
    <script>window.addEventListener("load", function () {
      var isolated = false;
      try { void window.top.document; } catch { isolated = true; }
      var link = document.createElement("a");
      link.href = "entry://" + (isolated ? "isolated-navigation-attempt" : "unisolated-navigation-attempt");
      document.body.appendChild(link);
      link.click();
      window.location.assign(${navigation});
    });</script>`,
    THEME,
    "drawer",
  );
  return "oversize" in built ? built : { ...built, bridgeScript: "" };
}

function GateApp(props: { document: EntryDocument | null; sound: boolean }) {
  const messages = signal<string[]>([]);
  const error = signal("");
  const navigation = signal("");
  let web: WebViewRef | null = null;
  let attempted = false;

  const runProbes = () => {
    if (attempted || !props.sound) return;
    attempted = true;
    // Like ODE, create the link around an icon after the renderer has run.
    web?.injectJavaScript(`(function () {
        var link = document.createElement("a");
        link.setAttribute("href", "SoUnD://mp3/hello%20world.mp3#unused");
        var icon = document.createElement("span");
        icon.textContent = "Play";
        link.appendChild(icon);
        document.body.appendChild(link);
        var click = new MouseEvent("click", { bubbles: true, cancelable: true });
        icon.dispatchEvent(click);
        window.nsh.postMessage(click.defaultPrevented ? "sound-cancelled" : "sound-not-cancelled");
      })()`);
  };

  return (
    <View class="flex-1 gap-2 bg-background p-4">
      <Text testID="gate-messages">{messages().join("|") || "none"}</Text>
      <Text testID="gate-error">{error() || "none"}</Text>
      <Text testID="gate-navigation">{navigation() || "none"}</Text>
      <If when={props.document === null}>
        <Text testID="gate-build">oversize</Text>
      </If>
      <If when={props.document !== null}>
        <WebView
          ref={(node) => {
            web = node;
          }}
          html={props.document?.html ?? ""}
          injectedJavaScript={
            props.sound
              ? buildEntryMeasureScript(props.document?.documentId ?? "")
              : (props.document?.bridgeScript ?? "")
          }
          javaScriptEnabled={true}
          class="min-h-0 flex-1"
          onMessage={(event) => {
            messages.update((items) => [...items, event.data]);
            if (event.data.includes('"type":"ready"')) runProbes();
          }}
          onNavigationStateChange={(event) => navigation.set(event.url)}
          onError={(event) =>
            error.set(event.code ? `${event.code}: ${event.message}` : event.message)
          }
        />
      </If>
    </View>
  );
}

void (async () => {
  const origin =
    (await Storage.getItem("__test.webview.origin")) === DICTIONARY_WEBVIEW_ORIGIN
      ? DICTIONARY_WEBVIEW_ORIGIN
      : "";
  const large = (await Storage.getItem("__test.webview.large")) === "1";
  const sound = (await Storage.getItem("__test.webview.sound")) === "1";
  const built = gateDocument(origin, large);
  mount(() => <GateApp document={"oversize" in built ? null : built} sound={sound} />);
})();
