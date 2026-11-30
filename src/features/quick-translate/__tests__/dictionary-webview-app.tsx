// ABOUTME: Windows gate app for the inline dictionary WebView.
// ABOUTME: It runs the shared document builder and bridge, then tries a refused navigation.
import { mount, signal, Storage, Text, View, WebView, type WebViewRef } from "nsh";
import {
  buildEntryDocument,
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
};

const PAD = "x".repeat(700_000);

function gateDocument(large: boolean): EntryDocument | { oversize: true } {
  const fragment = [
    "<p>gate</p>",
    '<script>window.nsh && window.nsh.postMessage("page-script-ran")</script>',
    large ? PAD : "",
  ].join("");
  return buildEntryDocument(fragment, THEME);
}

function GateApp(props: { document: EntryDocument | null }) {
  const messages = signal<string[]>([]);
  const error = signal("");
  const navigation = signal("");
  let web: WebViewRef | null = null;
  let attempted = false;

  const attemptNavigation = () => {
    if (attempted) return;
    attempted = true;
    setTimeout(() => {
      web?.injectJavaScript('window.location.href="https://example.com/"');
    }, 50);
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
          injectedJavaScript={props.document?.bridgeScript ?? ""}
          javaScriptEnabled={true}
          class="min-h-0 flex-1"
          onMessage={(event) => {
            messages.update((items) => [...items, event.data]);
            if (!attempted && event.data.includes('"type":"ready"')) attemptNavigation();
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
  const large = (await Storage.getItem("__test.webview.large")) === "1";
  const built = gateDocument(large);
  mount(() => <GateApp document={"oversize" in built ? null : built} />);
})();
