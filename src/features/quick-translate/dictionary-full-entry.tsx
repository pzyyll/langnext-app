import {
  cleanup,
  colorScheme,
  effect,
  platform,
  signal,
  Text,
  token,
  untracked,
  View,
  WebView,
  type Accessor,
  type WebViewRef,
} from "nsh";
import { t } from "nsh/i18n";
import appTheme from "../../../theme.json";
import { DictionaryResourceView } from "langnext-native";
import { Button } from "../../components/ui/button";
import type { DictionaryFullEntryReference } from "../../integrations/dictionary";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
} from "../../platform/dictionary-native";
import { appFontStyle } from "../settings/font";
import { canEmbedFullEntry, resolveFullEntryAvailability } from "./dictionary-full-entry-policy";
import { createDictionaryAudio, type DictionaryAudio } from "./dictionary-audio";
import {
  buildIsolatedEntryDocument,
  parseEntryBridgeMessage,
  type IsolatedEntryDocument,
  type EntryDocumentTheme,
} from "./dictionary-document";

const READY_TIMEOUT_MS = 2_000;
const DRAWER_READY_TIMEOUT_MS = 10_000;

export {
  FULL_ENTRY_JAVASCRIPT_APPROVED,
  canEmbedFullEntry,
  resolveFullEntryAvailability,
  type FullEntryAvailability,
} from "./dictionary-full-entry-policy";

export type DictionaryFullEntryFallback = "oversize" | "unavailable";

export interface DictionaryLinkAction {
  /** The target headword; null for a fragment-only link. */
  key: string | null;
  anchor: string | null;
}

export interface DictionaryAnchorRequest {
  name: string;
  seq: number;
}

interface FullEntryStep {
  reference: DictionaryFullEntryReference;
  document: IsolatedEntryDocument;
  resourceKeys?: string[];
  resourcesOmitted?: boolean;
}

export interface DictionaryFullEntryProps {
  reference: DictionaryFullEntryReference;
  theme: EntryDocumentTheme;
  /** Fit the entry in the drawer without a separate full-entry view. */
  readOnly?: boolean;
  /** Reports the active document's own content height; null before or after a document. */
  onContentHeight?: (height: number | null) => void;
  runtime?: LocalDictionaryRuntime;
  audio?: DictionaryAudio;
  /** The entry cannot be shown at all; the drawer returns to the summary and explains. */
  onFallback: (reason: DictionaryFullEntryFallback) => void;
  /** The user went back from the initial full entry. */
  onClose: () => void;
  onLink?: (action: DictionaryLinkAction) => void;
  anchorRequest?: DictionaryAnchorRequest | null;
  /** The active document reported an anchor offset, in document points. */
  onAnchor?: (offset: number) => void;
  /** The WebView top inside this component, after layout. */
  onContentTop?: (top: number) => void;
  /** The active document reported readiness, including after Back. */
  onReady?: () => void;
  /** False while the containing window is hidden. */
  windowVisible?: Accessor<boolean>;
  /** Override for WebView availability checks in tests. */
  webViewAvailable?: () => Promise<boolean>;
}

export function dictionaryEntryTheme(canvas: "page" | "drawer" = "page"): EntryDocumentTheme {
  // Dictionary CSS can specify dark text, so keep the drawer document on a light surface.
  const light = canvas === "drawer" ? appTheme.cssVars.light : undefined;
  return {
    background: light?.["surface-subtle"] ?? token("background"),
    foreground: light?.foreground ?? token("foreground"),
    mutedForeground: light?.["muted-foreground"] ?? token("muted-foreground"),
    border: light?.border ?? token("border"),
    accent: light?.brand ?? token("brand"),
    fontFamily: appFontStyle()?.fontFamily ?? "system-ui, sans-serif",
    fontSize: 14,
    colorScheme: light ? "light" : colorScheme(),
  };
}

export function DictionaryFullEntry(props: DictionaryFullEntryProps) {
  const steps = signal<FullEntryStep[]>([]);
  const phase = signal<"loading" | "ready" | "inactive">("loading");
  const contentHeight = signal(0);
  const inlineError = signal<string | null>(null);
  const rootTop = signal(0);
  const webTop = signal(0);
  const readyDocumentId = signal<string | null>(null);
  const shellCommand = signal<{ documentId: string; script: string } | null>(null);
  let shellCommandRevision = 0;
  const audio = props.audio ?? createDictionaryAudio();
  const runtime = () => props.runtime ?? nativeDictionaryRuntime;
  let web: WebViewRef | null = null;
  let generation = 0;
  let soundRequest = 0;
  let loadedKey: string | null = null;
  let disposed = false;
  let pendingAnchor: string | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;

  const activeStep = () => {
    const list = steps();
    return list.length > 0 ? list[list.length - 1]! : null;
  };

  const drawerReady = () =>
    phase() === "ready" &&
    readyDocumentId() === activeStep()?.document.documentId &&
    contentHeight() > 0;
  const loading = () =>
    phase() === "loading" || (props.readOnly && phase() === "ready" && !drawerReady());

  const linkedStep = () => {
    const step = activeStep();
    return phase() === "ready" && step && step.resourceKeys !== undefined ? [step] : [];
  };

  const entryViewClass = () => (props.readOnly ? "w-full shrink-0" : "min-h-0 flex-1");
  // The embedded WebView uses the measured document height, not the drawer viewport.
  const entryViewStyle = () =>
    props.readOnly
      ? {
          backgroundColor: props.theme.background,
          height: drawerReady() ? contentHeight() : 0,
        }
      : undefined;

  const clearReadyTimer = () => {
    if (readyTimer !== undefined) {
      clearTimeout(readyTimer);
      readyTimer = undefined;
    }
  };

  const reportHeight = (height: number | null) => {
    if (!props.readOnly) props.onContentHeight?.(height);
  };

  const close = () => {
    generation++;
    phase.set("inactive");
    clearReadyTimer();
    pendingAnchor = null;
    reportHeight(null);
    audio.dispose();
    props.onClose();
  };

  const fallback = (reason: DictionaryFullEntryFallback) => {
    untracked(() => {
      generation++;
      phase.set("inactive");
      clearReadyTimer();
      pendingAnchor = null;
      reportHeight(null);
      audio.dispose();
      props.onFallback(reason);
    });
  };

  const scheduleReadyTimeout = (stepGeneration: number, documentId: string) => {
    clearReadyTimer();
    readyTimer = setTimeout(
      () => {
        readyTimer = undefined;
        if (stepGeneration !== generation) return;
        if (props.readOnly ? drawerReady() : readyDocumentId() === documentId) return;
        fallback("unavailable");
      },
      props.readOnly ? DRAWER_READY_TIMEOUT_MS : READY_TIMEOUT_MS,
    );
  };

  const load = async (reference: DictionaryFullEntryReference, push: boolean) => {
    const stepGeneration = ++generation;
    // A read-only page that is already shown keeps its frame and height until the
    // next document is ready, so switching dictionaries does not blank the drawer.
    const keepShown = props.readOnly && !push && activeStep() !== null;
    if (keepShown) {
      addressShell("window.__nshRetireMedia?.()");
    } else {
      phase.set("loading");
      contentHeight.set(0);
      reportHeight(null);
    }
    audio.stop();
    clearReadyTimer();
    inlineError.set(null);
    try {
      const mode = props.readOnly ? "drawer" : "full";
      const documentId = crypto.randomUUID();
      const linked = await runtime().renderLinkedEntry?.(
        reference.dictionary,
        reference.term,
        documentId,
      );
      const rich =
        linked?.entry ?? (await runtime().renderEntry(reference.dictionary, reference.term, true));
      // The inline budget drops assets instead of failing; keep that visible so a
      // reader does not mistake the asset-free article for the whole entry.
      let resourcesOmitted = rich.assetsDropped || (linked === undefined && rich.skippedAssets > 0);
      let resourceKeys = linked?.resourceKeys;
      const theme = props.theme;
      let document = rich.oversize
        ? null
        : buildIsolatedEntryDocument(rich.html, theme, mode, documentId, linked?.resourceScheme);
      if (!document || "oversize" in document) {
        const plain = await runtime().renderEntry(reference.dictionary, reference.term, false);
        document = plain.oversize
          ? null
          : buildIsolatedEntryDocument(plain.html, theme, mode, documentId);
        if (linked) resourceKeys = [];
        resourcesOmitted = true;
      }
      if (stepGeneration !== generation) return;
      if (!document || "oversize" in document) {
        fallback("oversize");
        return;
      }
      const step = { reference, document, resourceKeys, resourcesOmitted };
      readyDocumentId.set(null);
      contentHeight.set(0);
      steps.update((list) => (push ? [...list, step] : [step]));
      phase.set("ready");
      scheduleReadyTimeout(stepGeneration, document.documentId);
    } catch {
      if (stepGeneration !== generation) return;
      fallback("unavailable");
    }
  };

  const back = () => {
    const list = steps();
    if (list.length <= 1) {
      close();
      return;
    }
    generation++;
    clearReadyTimer();
    audio.stop();
    pendingAnchor = null;
    readyDocumentId.set(null);
    reportHeight(null);
    inlineError.set(null);
    const previous = list.at(-2)!;
    if (previous.resourceKeys !== undefined) {
      // Returning to a linked entry issues a new lease, never revives a closed one.
      steps.set(list.slice(0, -2));
      void load(previous.reference, true);
    } else {
      steps.set(list.slice(0, -1));
      phase.set("ready");
    }
  };

  const addressShell = (script: string) => {
    const current = activeStep();
    if (current?.resourceKeys !== undefined) {
      untracked(() =>
        shellCommand.set({
          documentId: current.document.documentId,
          script: `${script}\n// ${++shellCommandRevision}`,
        }),
      );
    } else {
      web?.injectJavaScript(script);
    }
  };

  const scrollToAnchor = (anchor: string) => {
    addressShell(`window.__nshPostAnchor?.(${JSON.stringify(anchor)})`);
  };

  const navigate = async (key: string, anchor: string | null) => {
    const current = activeStep();
    if (!current) return;
    if (key === current.reference.term) {
      if (anchor) scrollToAnchor(anchor);
      return;
    }
    const stepGeneration = generation;
    try {
      const lookup = await runtime().lookupInDictionary(current.reference.dictionary, key);
      if (stepGeneration !== generation) return;
      const reference = lookup.hit?.fullEntry;
      if (!reference) {
        if (lookup.failure) inlineError.set(t("dictionary.fullEntry.linkFailed"));
        return;
      }
      pendingAnchor = anchor;
      await load(reference, true);
    } catch {
      if (stepGeneration === generation) inlineError.set(t("dictionary.fullEntry.linkFailed"));
    }
  };

  const playSound = async (key: string, documentId: string) => {
    const current = activeStep();
    if (!current) return;
    const stepGeneration = generation;
    const request = ++soundRequest;
    const isCurrent = () =>
      request === soundRequest &&
      stepGeneration === generation &&
      activeStep()?.document.documentId === documentId;
    audio.stop();
    try {
      const bytes = await runtime().readPronunciation(current.reference.dictionary, key);
      if (!isCurrent()) return;
      const outcome = await audio.play(bytes, isCurrent);
      if (outcome === "failed" && isCurrent()) {
        inlineError.set(t("dictionary.fullEntry.audioFailed"));
      }
    } catch {
      if (isCurrent()) inlineError.set(t("dictionary.fullEntry.audioFailed"));
    }
  };

  const finishReady = () => {
    clearReadyTimer();
    props.onReady?.();
    const anchor = pendingAnchor;
    pendingAnchor = null;
    if (anchor) scrollToAnchor(anchor);
  };

  const onMessage = (event: { data: string }) => {
    const current = activeStep();
    if (!current) return;
    // History still holds the outgoing document until its replacement is available.
    const message = parseEntryBridgeMessage(event.data, current.document.documentId, {
      documentVisible: phase() === "ready",
    });
    if (!message) return;
    switch (message.type) {
      case "ready": {
        readyDocumentId.set(message.documentId);
        if (!props.readOnly || drawerReady()) finishReady();
        return;
      }
      case "height":
        if (props.readOnly && message.height > 0) {
          const first = contentHeight() === 0;
          contentHeight.set(message.height);
          if (first && drawerReady()) finishReady();
        }
        props.onContentHeight?.(message.height);
        return;
      case "entry":
        if (props.onLink) {
          props.onLink({ key: message.key, anchor: message.anchor });
          return;
        }
        void navigate(message.key, message.anchor);
        return;
      case "anchor":
        if (props.onAnchor) {
          props.onAnchor(message.offset);
        } else if (message.offset >= 0) {
          addressShell(`window.__nshScrollTo?.(${message.offset})`);
        }
        return;
      case "sound":
        void playSound(message.key, message.documentId);
        return;
    }
  };

  let sentAnchorSeq = 0;
  effect(() => {
    const top = rootTop() + webTop();
    untracked(() => props.onContentTop?.(top));
  });

  effect(() => {
    const request = props.anchorRequest;
    if (!request || request.seq === sentAnchorSeq) return;
    const current = activeStep();
    if (
      phase() !== "ready" ||
      current === null ||
      readyDocumentId() !== current.document.documentId ||
      (props.readOnly && !drawerReady())
    ) {
      return;
    }
    const reference = props.reference;
    if (
      current.reference.dictionary !== reference.dictionary ||
      current.reference.term !== reference.term
    ) {
      return;
    }
    sentAnchorSeq = request.seq;
    scrollToAnchor(request.name);
  });

  effect(() => {
    const reference = props.reference;
    const key = `${props.readOnly ? "1" : "0"}\u0000${reference.dictionary}\u0000${reference.term}`;
    // Skip re-rendering when sibling tab state (such as Anki status) updates the
    // parent signal without changing which dictionary entry is displayed.
    if (key === loadedKey) return;
    loadedKey = key;
    const checkAvailable = props.webViewAvailable ?? (() => WebView.available());
    if (props.readOnly) {
      if (!canEmbedFullEntry(platform.os)) {
        fallback("unavailable");
        return;
      }
      void checkAvailable().then((available) => {
        if (disposed || key !== loadedKey) return;
        if (!available) {
          fallback("unavailable");
          return;
        }
        void load(reference, false);
      });
      return;
    }
    if (resolveFullEntryAvailability(platform.os) !== "available") {
      fallback("unavailable");
      return;
    }
    void checkAvailable().then((available) => {
      if (disposed || key !== loadedKey) return;
      if (!available) {
        fallback("unavailable");
        return;
      }
      void load(reference, false);
    });
  });

  cleanup(() => {
    disposed = true;
    generation++;
    clearReadyTimer();
    audio.dispose();
  });

  effect(() => {
    if (props.windowVisible && !props.windowVisible()) {
      soundRequest += 1;
      audio.stop();
      addressShell("window.__nshRetireMedia?.()");
    }
  });

  const onLoad = () => {
    const current = activeStep();
    if (!props.readOnly && phase() === "ready" && current) {
      scheduleReadyTimeout(generation, current.document.documentId);
    }
  };

  return (
    <View
      testID="quick-translate-dictionary-full-entry"
      class={
        props.readOnly
          ? drawerReady()
            ? "w-full shrink-0 rounded-lg border border-border p-3"
            : "w-full shrink-0 border border-transparent p-3"
          : "min-h-0 flex-1 flex-col"
      }
      // Match the padding to the document background.
      style={
        props.readOnly && drawerReady() ? { backgroundColor: props.theme.background } : undefined
      }
      onLayout={({ bounds }) => rootTop.set(bounds.origin.y)}
    >
      <If when={!props.readOnly}>
        <View class="flex-row items-center gap-1 px-1 pb-1">
          <Button
            testID="quick-translate-dictionary-full-entry-back"
            variant="ghost"
            size="xs"
            label={t("dictionary.fullEntry.back")}
            onPress={back}
          />
          <Text class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {activeStep()?.reference.term ?? props.reference.term}
          </Text>
        </View>
      </If>

      <If when={inlineError() !== null}>
        <Text
          testID="quick-translate-dictionary-full-entry-error"
          role="alert"
          class="px-2 pb-1 text-xs text-destructive-ink"
        >
          {inlineError() ?? ""}
        </Text>
      </If>

      <If when={activeStep()?.resourcesOmitted === true}>
        <Text
          testID="quick-translate-dictionary-full-entry-resource-notice"
          class="px-2 pb-1 text-xs text-muted-foreground"
        >
          {t("dictionary.fullEntry.resourcesUnavailable")}
        </Text>
      </If>

      <If when={loading()}>
        <Text
          testID="quick-translate-dictionary-full-entry-loading"
          class="px-2 py-2 text-xs text-muted-foreground"
        >
          {t("dictionary.fullEntry.loading")}
        </Text>
      </If>

      <Each of={linkedStep()} key={(step) => step.document.documentId}>
        {(step) => (
          <DictionaryResourceView
            testID="quick-translate-dictionary-full-entry-webview"
            document={step().document.html}
            documentId={step().document.documentId}
            dictionary={step().reference.dictionary}
            resourceKeys={step().resourceKeys!}
            command={
              shellCommand()?.documentId === step().document.documentId
                ? shellCommand()!.script
                : ""
            }
            scrollable={!props.readOnly}
            class={entryViewClass()}
            style={entryViewStyle()}
            onLayout={({ bounds }) => webTop.set(bounds.origin.y)}
            onLoad={onLoad}
            onMessage={onMessage}
            onError={() => {
              const id = step().document.documentId;
              if (
                phase() === "ready" &&
                activeStep()?.document.documentId === id &&
                readyDocumentId() !== id
              ) {
                fallback("unavailable");
              }
            }}
          />
        )}
      </Each>

      <If when={phase() === "ready" && activeStep() !== null && linkedStep().length === 0}>
        <WebView
          testID="quick-translate-dictionary-full-entry-webview"
          ref={(node) => {
            web = node;
          }}
          html={activeStep()?.document.html ?? ""}
          javaScriptEnabled={true}
          scrollable={!props.readOnly}
          class={entryViewClass()}
          style={entryViewStyle()}
          onLayout={({ bounds }) => webTop.set(bounds.origin.y)}
          onLoad={onLoad}
          onMessage={onMessage}
          onError={(event) => {
            if (phase() !== "ready") return;
            // A refused link does not replace an entry that has already loaded.
            if (
              event.code === "ERR_ACCESS_DENIED" &&
              activeStep()?.document.documentId === readyDocumentId()
            ) {
              return;
            }
            fallback("unavailable");
          }}
        />
      </If>
    </View>
  );
}
