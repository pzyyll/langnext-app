import {
  cleanup,
  effect,
  openUrl,
  platform,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  WebView,
  type Accessor,
  type ScrollRef,
  type ViewRef,
} from "nsh";
import { t } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { Skeleton } from "../../components/ui/skeleton";
import type { LanguageId } from "../../framework/languages";
import type {
  DictionaryApiAudio,
  DictionaryEntry,
  DictionaryFullEntryReference,
} from "../../integrations/dictionary";
import { readBoundedBody, trackAbort } from "../../integrations/tts/vendor/read-response-body";
import type { LocalDictionaryRuntime } from "../../platform/dictionary-native";
import { createHttpFetch, type FetchLike } from "../../services/http";
import { httpLogTarget } from "../../services/http-log";
import { createLogger } from "../../services/log";
import { AnkiAddButton, type CardAnkiState } from "./anki-control";
import { DictionaryApiEntryView } from "./dictionary-api-entry";
import { createDictionaryAudio } from "./dictionary-audio";
import { DictionaryEntryView } from "./dictionary-entry";
import { DictionarySourceTabs } from "./dictionary-source-tabs";
import { resolveFullEntryAvailability } from "./dictionary-full-entry-policy";
import {
  DictionaryFullEntry,
  dictionaryEntryTheme,
  type DictionaryAnchorRequest,
  type DictionaryFullEntryFallback,
  type DictionaryLinkAction,
} from "./dictionary-full-entry";
import type {
  QuickTranslateSelectionMenu,
  QuickTranslateSelectionRegion,
  TextSelectionEventPayload,
} from "./selection-types";
import { SpeakerButton } from "./speaker-button";
import type { QuickSpeechCoordinator } from "./speech";
import { MIN_DICTIONARY_ASIDE_HEIGHT, resolveDrawerNaturalHeight } from "./split-layout";

const log = createLogger("dictionary/audio");

const INITIAL_DRAWER_TOP_HEIGHT = 34;
const INITIAL_DRAWER_BODY_HEIGHT = 54;
const MAX_REMOTE_AUDIO_BYTES = 8 * 1024 * 1024;

export interface DictionaryDrawerQuery {
  term: string;
  contextSentence?: string;
  sourceLanguage?: LanguageId | "auto";
  explanationLanguage: string;
  region: QuickTranslateSelectionRegion | "drawer";
}

export interface DictionaryCompareTab {
  key: string;
  title: string;
  channelId: string;
  status: "idle" | "loading" | "entry" | "not_found" | "error" | "unavailable";
  entry?: DictionaryEntry;
  message?: string;
  /** Save state for this source. Switching tabs does not move it. */
  anki?: CardAnkiState;
}

export type DictionaryDrawerEntryState =
  | { status: "loading"; query: DictionaryDrawerQuery }
  | {
      status: "entry";
      query: DictionaryDrawerQuery;
      entry: DictionaryEntry;
      /** Every dictionary that matched. Absent means just `entry`. */
      entries?: DictionaryEntry[];
      /** Local books plus on-demand channels. Absent means the matched entries are the tabs. */
      compareTabs?: DictionaryCompareTab[];
      /** One id for this lookup. A late result from another id is ignored. */
      queryId?: string;
      selectedSourceId?: string;
      /** Index into `compareTabs`. Absent means the first tab. */
      selectedCompareTab?: number;
      anki: CardAnkiState;
    }
  | { status: "not_found"; query: DictionaryDrawerQuery }
  | { status: "error"; query: DictionaryDrawerQuery; message: string };

/** The entry the visible source is showing, or null while that source has none. */
export function visibleDictionaryEntry(
  state: DictionaryDrawerEntryState | null,
): DictionaryEntry | null {
  if (!state || state.status !== "entry") return null;
  const tabs = state.compareTabs;
  if (tabs && tabs.length > 0) return tabs[state.selectedCompareTab ?? 0]?.entry ?? null;
  return state.entry;
}

export interface DictionaryDrawerState {
  open: boolean;
  canGoBack: boolean;
  active: DictionaryDrawerEntryState | null;
}

export interface DockedDictionaryDrawerProps {
  state: DictionaryDrawerState;
  speech: QuickSpeechCoordinator;
  onBack: () => void;
  onPromote: () => void;
  onClose: () => void;
  onRetry: () => void;
  onSelectCompareTab?: (index: number) => void;
  onDrillDown: (term: string) => void;
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
  onLayoutHeight?: (height: number) => void;
  ankiEnabled?: boolean;
  /** The selected destination's localized name, or null when nothing is selected. */
  ankiDestination?: string | null;
  onAddToAnki?: () => void;
  onDismissAnkiError?: () => void;
  /** Show the dictionary's sanitized HTML/CSS entry instead of the summary when possible. */
  preferHtmlEntry?: boolean;
  runtime?: LocalDictionaryRuntime;
  /** Looks up an in-entry link in enabled local dictionaries only. */
  onFollowLink?: (
    current: DictionaryFullEntryReference,
    term: string,
  ) => Promise<DictionaryEntry[]>;
  onScrollOffset?: (offset: number) => void;
  /** The user went back from a followed in-entry link; the previous position returns. */
  onLinkBack?: () => void;
  onOverlayOpenChange?: (open: boolean) => void;
  windowVisible?: Accessor<boolean>;
  fetchImpl?: FetchLike;
  onOpenUrl?: (url: string) => void;
}

function dictionaryTitle(entry: DictionaryEntry): string {
  const title = entry.fullEntry?.title?.trim() ?? "";
  return title === "" ? t("dictionary.untitled") : title;
}

function DictionaryHitTabs(props: {
  entries: DictionaryEntry[];
  selected: number;
  contextSentence: string | undefined;
  anchorRequest: DictionaryAnchorRequest | null;
  runtime?: LocalDictionaryRuntime;
  onDrillDown: (term: string) => void;
  onFallback: (reason: DictionaryFullEntryFallback) => void;
  onClose: () => void;
  onLink: (action: DictionaryLinkAction) => void;
  onAnchor: (offset: number) => void;
  onContentTop: (top: number) => void;
  onReady: () => void;
  onTabsTop: (top: number) => void;
  onPlayAudio?: (url: string) => void;
  playingAudioUrl?: string | null;
  onOpenUrl?: (url: string) => void;
  windowVisible?: Accessor<boolean>;
}) {
  // A component body runs once, so the selected hit is read where it changes: in
  // the JSX, and as the key that rebuilds the page for another dictionary.
  const hit = () => props.entries[props.selected];
  return (
    <View class="gap-2" onLayout={({ bounds }) => props.onTabsTop(bounds.origin.y)}>
      <If when={hit()?.fullEntry !== undefined}>
        <DictionaryFullEntry
          reference={hit()!.fullEntry!}
          runtime={props.runtime}
          readOnly
          theme={dictionaryEntryTheme("drawer")}
          onFallback={props.onFallback}
          onClose={props.onClose}
          onLink={props.onLink}
          anchorRequest={props.anchorRequest}
          onAnchor={props.onAnchor}
          onContentTop={props.onContentTop}
          onReady={props.onReady}
          windowVisible={props.windowVisible}
        />
      </If>
      <If when={hit() !== undefined && hit()!.fullEntry === undefined}>
        <If
          when={hit()!.apiDocument !== undefined}
          else={
            <DictionaryEntryView
              testIdPrefix="quick-translate-dictionary-drawer"
              entry={hit()!}
              contextSentence={props.contextSentence}
              onLookupSynonym={props.onDrillDown}
              onPlayAudio={props.onPlayAudio}
              playingAudioUrl={props.playingAudioUrl}
              onOpenUrl={props.onOpenUrl}
            />
          }
        >
          <DictionaryApiEntryView
            testIdPrefix="quick-translate-dictionary-drawer"
            document={hit()!.apiDocument!}
            onLookup={props.onDrillDown}
            onPlayAudio={(clip) => {
              const url = clip.mp3Url ?? clip.oggUrl;
              if (url) props.onPlayAudio?.(url);
            }}
            playingAudioUrl={props.playingAudioUrl}
            onOpenUrl={props.onOpenUrl}
          />
        </If>
      </If>
    </View>
  );
}

function compareTabEntry(tab: DictionaryCompareTab): DictionaryEntry | undefined {
  return tab.status === "entry" ? tab.entry : undefined;
}

function compareTabHtmlEntries(tab: DictionaryCompareTab): DictionaryEntry[] {
  const entry = compareTabEntry(tab);
  return entry?.fullEntry ? [entry] : [];
}

function compareStructuredEntry(tab: DictionaryCompareTab): DictionaryEntry | null {
  const entry = compareTabEntry(tab);
  if (!entry || entry.fullEntry) return null;
  return entry;
}

export function DockedDictionaryDrawer(props: DockedDictionaryDrawerProps) {
  const active = () => props.state.active;
  const entryState = () => {
    const current = active();
    return current?.status === "entry" ? current : null;
  };
  const errorState = () => {
    const current = active();
    return current?.status === "error" ? current : null;
  };
  const notFoundState = () => {
    const current = active();
    return current?.status === "not_found" ? current : null;
  };
  const compareTabs = () => {
    if (linkView() !== null) return null;
    const tabs = entryState()?.compareTabs;
    return tabs && tabs.length > 0 ? tabs : null;
  };
  const compareIndex = () => {
    const current = entryState();
    const tabs = current?.compareTabs ?? [];
    const sourceId = current?.selectedSourceId;
    if (sourceId) {
      const index = tabs.findIndex((tab) => tab.key === sourceId);
      if (index >= 0) return index;
    }
    return current?.selectedCompareTab ?? 0;
  };
  const selectedCompareKey = () => compareTabs()?.[compareIndex()]?.key ?? "";
  const selectedAnki = (): CardAnkiState => {
    const current = entryState();
    const tabs = compareTabs();
    if (tabs) return tabs[compareIndex()]?.anki ?? { status: "idle" };
    if (!current) return { status: "idle" };
    return current.anki;
  };
  const displayTerm = () => {
    const tabs = compareTabs();
    if (tabs) return tabs[compareIndex()]?.entry?.term ?? active()?.query.term ?? "";
    return (
      effectiveEntries()[effectiveTab()]?.term ??
      entryState()?.entry.term ??
      active()?.query.term ??
      ""
    );
  };
  const topSectionHeight = signal(INITIAL_DRAWER_TOP_HEIGHT);
  const sourceRowHeight = signal(0);
  const tabRowHeight = signal(0);
  const noticeRowHeight = signal(0);
  const bodyContentHeight = signal(INITIAL_DRAWER_BODY_HEIGHT);
  const fullEntry = signal<DictionaryFullEntryReference | null>(null);
  const fullEntryReadOnly = signal(false);
  const fullEntryFallback = signal<DictionaryFullEntryFallback | null>(null);
  const fullEntryContentHeight = signal<number | null>(null);
  const htmlList = signal(false);
  const dictionaryTab = signal(0);
  const isFullEntry = () => fullEntry() !== null;
  const listedEntries = () => {
    const current = entryState();
    if (!current) return [];
    return current.entries && current.entries.length > 0 ? current.entries : [current.entry];
  };
  interface LinkView {
    entries: DictionaryEntry[];
    selected: number;
  }
  interface LinkStep {
    view: LinkView | null;
    selected: number;
    scroll: number;
  }
  let scroll: ScrollRef | null = null;
  const linkView = signal<LinkView | null>(null);
  const linkSteps = signal<LinkStep[]>([]);
  const scrollY = signal(0);
  const tabsTop = signal(0);
  const webTop = signal(0);
  const anchorRequest = signal<DictionaryAnchorRequest | null>(null);
  let anchorSeq = 0;
  let pendingScroll: number | null = null;
  const effectiveEntries = () => linkView()?.entries ?? listedEntries();
  const effectiveTab = () => linkView()?.selected ?? dictionaryTab();
  const interactiveFullEntry = () => isFullEntry() && !fullEntryReadOnly();
  // Read-only HTML still describes the same lookup, so speak, Anki, and history stay.
  const keepsDrawerActions = () => !isFullEntry() || fullEntryReadOnly();
  const ankiErrorMessage = () => {
    const anki = selectedAnki();
    return anki.status === "error" && keepsDrawerActions() ? anki.message : null;
  };
  const speechErrorMessage = () => props.speech.drawerDictionaryError();
  const apiAudio = createDictionaryAudio();
  const playingAudioUrl = signal<string | null>(null);
  const apiAudioError = signal<string | null>(null);
  let apiAudioSeq = 0;
  let apiAudioAbort: AbortController | null = null;
  const hasTopNotice = () =>
    ankiErrorMessage() !== null || speechErrorMessage() !== null || apiAudioError() !== null;

  const stopRemoteAudio = () => {
    apiAudioSeq += 1;
    apiAudioAbort?.abort();
    apiAudioAbort = null;
    apiAudio.stop();
    playingAudioUrl.set(null);
  };

  const playRemoteAudio = async (url: string) => {
    if (playingAudioUrl() === url) {
      stopRemoteAudio();
      return;
    }
    stopRemoteAudio();
    const requestSeq = apiAudioSeq;
    const controller = new AbortController();
    apiAudioAbort = controller;
    playingAudioUrl.set(url);
    apiAudioError.set(null);
    const isCurrent = () => requestSeq === apiAudioSeq && !controller.signal.aborted;
    const abortWait = trackAbort(controller.signal);
    const target = httpLogTarget(url);
    try {
      const httpFetch = createHttpFetch({
        scope: "dictionary/audio",
        logBodies: false,
        fetchImpl: props.fetchImpl,
      });
      const response = await httpFetch(url, {
        method: "GET",
        headers: {
          "User-Agent": "Langnext/0.5.0 (https://github.com/pzyyll/langnext-app)",
          Accept: "audio/*,*/*;q=0.8",
        },
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      if (!response.ok) {
        log.warn("remote audio fetch returned error status", { target, status: response.status });
        apiAudioError.set(t("dictionary.fullEntry.audioFailed"));
        return;
      }
      const bytes = await readBoundedBody(
        response,
        MAX_REMOTE_AUDIO_BYTES,
        abortWait.promise,
        controller.signal,
      );
      if (!isCurrent()) return;
      if (!(bytes instanceof Uint8Array)) {
        log.warn("remote audio body unusable", { target, reason: bytes });
        apiAudioError.set(t("dictionary.fullEntry.audioFailed"));
        return;
      }
      const outcome = await apiAudio.play(bytes, isCurrent);
      if (outcome === "failed" && isCurrent()) {
        log.warn("remote audio playback failed", { target, outcome });
        apiAudioError.set(t("dictionary.fullEntry.audioFailed"));
      }
    } catch (error) {
      if (isCurrent()) {
        log.warn("remote audio playback threw", {
          target,
          error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        });
        apiAudioError.set(t("dictionary.fullEntry.audioFailed"));
      }
    } finally {
      abortWait.stop();
      if (requestSeq === apiAudioSeq) {
        apiAudioAbort = null;
        playingAudioUrl.set(null);
      }
    }
  };

  const playAudioClip = (clip: DictionaryApiAudio) => {
    const url = clip.mp3Url ?? clip.oggUrl;
    if (url) void playRemoteAudio(url);
  };

  const openExternalUrl = (url: string) => {
    if (props.onOpenUrl) {
      props.onOpenUrl(url);
      return;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return;
    } catch {
      return;
    }
    void openUrl(url).catch(() => {});
  };

  cleanup(() => {
    stopRemoteAudio();
    apiAudio.dispose();
  });
  let fullEntryOpener: ViewRef | null = null;
  let hasResolvedOpenEntry = false;
  let summaryKey = "";
  let autoEntryRevision = 0;

  const fullEntryOffered = () => resolveFullEntryAvailability(platform.os) === "available";

  const openFullEntry = () => {
    const entry = entryState()?.entry;
    if (!entry?.fullEntry || !fullEntryOffered()) return;
    fullEntryFallback.set(null);
    fullEntryReadOnly.set(false);
    fullEntryContentHeight.set(null);
    fullEntry.set(entry.fullEntry);
  };

  const closeFullEntry = () => {
    fullEntryReadOnly.set(false);
    fullEntryContentHeight.set(null);
    fullEntry.set(null);
    requestAnimationFrame(() => fullEntryOpener?.focus());
  };

  const fallbackFullEntry = (reason: DictionaryFullEntryFallback) => {
    fullEntryReadOnly.set(false);
    fullEntryContentHeight.set(null);
    fullEntry.set(null);
    htmlList.set(false);
    fullEntryFallback.set(reason);
    requestAnimationFrame(() => fullEntryOpener?.focus());
  };

  const requestAnchor = (name: string) => {
    anchorSeq += 1;
    anchorRequest.set({ name, seq: anchorSeq });
  };

  const restoreScroll = (offset: number) => {
    pendingScroll = null;
    const target = Math.max(0, offset);
    // The first pass lands after layout; the second catches a height that
    // arrived from the WebView in the same update.
    requestAnimationFrame(() => scroll?.scrollTo({ y: target, animated: false }));
    setTimeout(() => scroll?.scrollTo({ y: target, animated: false }), 120);
  };

  const handleAnchor = (offset: number) => {
    if (offset < 0) return;
    restoreScroll(tabsTop() + webTop() + offset);
  };

  const handleFullEntryReady = () => {
    const target = pendingScroll;
    if (target === null) return;
    restoreScroll(target);
  };

  const followLink = async (
    current: DictionaryFullEntryReference,
    key: string,
    anchor: string | null,
  ) => {
    if (!props.onFollowLink) return;
    let entries: DictionaryEntry[] = [];
    try {
      entries = await props.onFollowLink(current, key);
    } catch {
      entries = [];
    }
    // A miss leaves the current entry and history unchanged.
    if (entries.length === 0) return;
    linkSteps.update((steps) => [
      ...steps,
      { view: linkView(), selected: effectiveTab(), scroll: scrollY() },
    ]);
    linkView.set({ entries, selected: 0 });
    anchorRequest.set(null);
    pendingScroll = anchor ? null : 0;
    if (anchor) requestAnchor(anchor);
  };

  const handleLink = (action: DictionaryLinkAction) => {
    const reference = effectiveEntries()[effectiveTab()]?.fullEntry;
    if (!reference) return;
    if (action.key === null || action.key === reference.term) {
      if (action.anchor) requestAnchor(action.anchor);
      return;
    }
    void followLink(reference, action.key, action.anchor);
  };

  const handleLinkBack = (): boolean => {
    const steps = linkSteps();
    if (steps.length === 0) return false;
    const previous = steps[steps.length - 1]!;
    linkSteps.set(steps.slice(0, -1));
    linkView.set(previous.view);
    if (previous.view === null) dictionaryTab.set(previous.selected);
    anchorRequest.set(null);
    // The recorded position returns with the previous document; no new lookup.
    pendingScroll = previous.scroll;
    props.onLinkBack?.();
    return true;
  };

  const handleBack = () => {
    if (handleLinkBack()) return;
    props.onBack();
  };

  // A local hit opens its sanitized HTML/CSS entry in the drawer's outer Scroll.
  // The summary stays the fallback when the WebView is not available.
  // Compare panes own their own entries, so this reset must not drop a hidden book.
  effect(() => {
    const current = active();
    if (current?.status === "entry" && current.compareTabs && current.compareTabs.length > 0) {
      return;
    }
    const reference = current?.status === "entry" ? current.entry.fullEntry : null;
    const key =
      current === null
        ? ""
        : `${current.status}\u0000${current.query.term}\u0000${reference?.dictionary ?? ""}\u0000${reference?.term ?? ""}`;
    if (key === summaryKey) return;
    summaryKey = key;
    untracked(() => {
      autoEntryRevision++;
      stopRemoteAudio();
      apiAudioError.set(null);
      fullEntryReadOnly.set(false);
      fullEntryContentHeight.set(null);
      htmlList.set(false);
      dictionaryTab.set(0);
      linkSteps.set([]);
      linkView.set(null);
      anchorRequest.set(null);
      pendingScroll = null;
      if (fullEntry() !== null) fullEntry.set(null);
      fullEntryFallback.set(null);
    });
    if (!reference || !props.preferHtmlEntry || platform.os !== "windows") return;
    const revision = autoEntryRevision;
    void WebView.available().then((available) => {
      if (!available || revision !== autoEntryRevision) return;
      const latest = active();
      if (
        latest?.status !== "entry" ||
        latest.entry.fullEntry?.dictionary !== reference.dictionary ||
        latest.entry.fullEntry.term !== reference.term
      ) {
        return;
      }
      // The drawer's outer Scroll stays the only scroll owner.
      htmlList.set(true);
    });
  });

  effect(() => {
    if (props.state.open) return;
    untracked(() => {
      stopRemoteAudio();
      apiAudioError.set(null);
      summaryKey = "";
      autoEntryRevision++;
      fullEntryReadOnly.set(false);
      htmlList.set(false);
      dictionaryTab.set(0);
      linkSteps.set([]);
      linkView.set(null);
      anchorRequest.set(null);
      pendingScroll = null;
      if (fullEntry() !== null) fullEntry.set(null);
      fullEntryFallback.set(null);
    });
  });

  effect(() => {
    const compareCount = entryState()?.compareTabs?.length ?? 0;
    if (compareCount > 1) return;
    const entries = effectiveEntries();
    if (entries.length !== 1 || (entries[0]?.fullEntry?.title ?? "") === "") {
      untracked(() => sourceRowHeight.set(0));
    }
    if (entries.length <= 1) {
      untracked(() => tabRowHeight.set(0));
    }
  });

  effect(() => {
    if (!hasTopNotice()) {
      untracked(() => noticeRowHeight.set(0));
    }
  });

  effect(() => {
    const current = active();
    if (!props.state.open || current === null) {
      hasResolvedOpenEntry = false;
      untracked(() => {
        topSectionHeight.set(INITIAL_DRAWER_TOP_HEIGHT);
        sourceRowHeight.set(0);
        tabRowHeight.set(0);
        noticeRowHeight.set(0);
        bodyContentHeight.set(INITIAL_DRAWER_BODY_HEIGHT);
        fullEntryContentHeight.set(null);
        props.onLayoutHeight?.(MIN_DICTIONARY_ASIDE_HEIGHT);
      });
      return;
    }
    const full = interactiveFullEntry();
    if (!full && current.status === "loading" && hasResolvedOpenEntry) {
      return;
    }
    if (!full && current.status !== "loading") {
      hasResolvedOpenEntry = true;
    }
    const natural = resolveDrawerNaturalHeight({
      mode: full ? "full" : "summary",
      summaryBodyHeight: bodyContentHeight(),
      fullEntryBodyHeight: fullEntryContentHeight(),
      controlsHeight: topSectionHeight() + sourceRowHeight() + tabRowHeight() + noticeRowHeight(),
    });
    untracked(() => props.onLayoutHeight?.(natural));
  });

  return (
    <If when={props.state.open && active() !== null}>
      <View
        testID="quick-translate-dictionary-drawer"
        role="region"
        accessibilityLabel={t("dictionary.untitled")}
        class="min-h-0 min-w-0 flex-1 bg-surface-subtle"
      >
        <View class="shrink-0" onLayout={({ bounds }) => topSectionHeight.set(bounds.size.height)}>
          <View
            testID="quick-translate-dictionary-drawer-header"
            class="flex-row items-center justify-between gap-2 px-4 py-2"
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
              <If when={(props.state.canGoBack || linkSteps().length > 0) && keepsDrawerActions()}>
                <Button
                  testID="quick-translate-dictionary-drawer-back"
                  variant="ghost"
                  size="icon-xs"
                  accessibilityLabel={t("dictionary.back")}
                  tooltip={t("dictionary.back")}
                  onPress={handleBack}
                >
                  <Icon name="mdi:arrow-left" tone="muted-foreground" class="size-3.5" />
                </Button>
              </If>
              <Icon
                name="mdi:book-open-variant-outline"
                tone="muted-foreground"
                class="size-3.5 shrink-0"
              />
              <Text
                testID="quick-translate-dictionary-drawer-term"
                class="min-w-0 shrink truncate text-sm font-semibold text-foreground"
              >
                {displayTerm()}
              </Text>
              <If when={visibleDictionaryEntry(active()) !== null && keepsDrawerActions()}>
                <SpeakerButton
                  testID="quick-translate-dictionary-drawer-speak"
                  control={props.speech.control("drawer-dictionary")}
                  onPress={() => props.speech.toggle("drawer-dictionary")}
                />
              </If>
            </View>

            <View class="-mr-1 shrink-0 flex-row items-center gap-0.5">
              <If when={keepsDrawerActions()}>
                <Button
                  testID="quick-translate-dictionary-drawer-promote"
                  variant="ghost"
                  size="icon-xs"
                  accessibilityLabel={t("dictionary.promoteToSource")}
                  tooltip={t("dictionary.promoteToSource")}
                  onPress={props.onPromote}
                >
                  <Icon name="mdi:arrow-top-left" tone="muted-foreground" class="size-3.5" />
                </Button>
              </If>
              <If
                when={Boolean(
                  props.ankiEnabled &&
                  props.onAddToAnki &&
                  visibleDictionaryEntry(active()) !== null &&
                  keepsDrawerActions(),
                )}
              >
                <AnkiAddButton
                  testID="quick-translate-dictionary-drawer-add-anki"
                  anki={selectedAnki()}
                  destination={props.ankiDestination}
                  onPress={() => props.onAddToAnki?.()}
                />
              </If>
              <Button
                testID="quick-translate-dictionary-drawer-close"
                variant="ghost"
                size="icon-xs"
                accessibilityLabel={t("dictionary.close")}
                tooltip={t("dictionary.close")}
                onPress={props.onClose}
              >
                <Icon name="mdi:close" tone="muted-foreground" class="size-3.5" />
              </Button>
            </View>
          </View>
        </View>

        <If
          when={
            compareTabs() === null &&
            effectiveEntries().length === 1 &&
            (effectiveEntries()[0]?.fullEntry?.title ?? "") !== ""
          }
        >
          <View
            class="shrink-0 px-4 pt-1"
            onLayout={({ bounds }) => sourceRowHeight.set(bounds.size.height)}
          >
            <Text
              testID="quick-translate-dictionary-drawer-source"
              class="truncate text-xs text-muted-foreground"
            >
              {effectiveEntries()[0]?.fullEntry?.title ?? ""}
            </Text>
          </View>
        </If>

        <If when={(compareTabs()?.length ?? 0) > 1}>
          <View
            class="shrink-0 border-b border-border/50 px-4"
            onLayout={({ bounds }) => tabRowHeight.set(bounds.size.height)}
          >
            <DictionarySourceTabs
              titles={(compareTabs() ?? []).map((tab) => tab.title)}
              selected={compareIndex()}
              testIdPrefix="quick-translate-dictionary-drawer-source"
              onSelect={(index) => props.onSelectCompareTab?.(index)}
              onMenuOpenChange={props.onOverlayOpenChange}
              windowVisible={props.windowVisible}
            />
          </View>
        </If>

        <If when={compareTabs() === null && effectiveEntries().length > 1}>
          <View
            class="shrink-0 border-b border-border/50 px-4"
            onLayout={({ bounds }) => tabRowHeight.set(bounds.size.height)}
          >
            <DictionarySourceTabs
              titles={effectiveEntries().map(dictionaryTitle)}
              selected={effectiveTab()}
              testIdPrefix="quick-translate-dictionary-drawer-source"
              onSelect={(index) => {
                const view = linkView();
                if (view) {
                  anchorRequest.set(null);
                  pendingScroll = 0;
                  linkView.set({ ...view, selected: index });
                  return;
                }
                dictionaryTab.set(index);
              }}
              onMenuOpenChange={props.onOverlayOpenChange}
              windowVisible={props.windowVisible}
            />
          </View>
        </If>

        <If when={hasTopNotice()}>
          <View
            class={
              (compareTabs()?.length ?? 0) > 1 || effectiveEntries().length > 1
                ? "shrink-0 gap-2 px-4 pt-3 pb-1"
                : "shrink-0 gap-2 px-4 pt-2 pb-1"
            }
            onLayout={({ bounds }) => noticeRowHeight.set(bounds.size.height)}
          >
            <If when={ankiErrorMessage() !== null}>
              <InlineNotice
                testID="quick-translate-dictionary-drawer-anki-status"
                message={ankiErrorMessage() ?? ""}
                onDismiss={props.onDismissAnkiError}
              />
            </If>
            <If when={speechErrorMessage() !== null}>
              <InlineNotice
                testID="quick-translate-dictionary-drawer-speak-error"
                message={speechErrorMessage() ?? ""}
                onDismiss={props.speech.dismissDrawerDictionaryError}
              />
            </If>
            <If when={apiAudioError() !== null}>
              <InlineNotice
                testID="quick-translate-dictionary-drawer-audio-error"
                message={apiAudioError() ?? ""}
                onDismiss={() => apiAudioError.set(null)}
              />
            </If>
          </View>
        </If>

        <View class="min-h-0 flex-1">
          <If when={interactiveFullEntry()}>
            <DictionaryFullEntry
              reference={fullEntry()!}
              runtime={props.runtime}
              theme={dictionaryEntryTheme()}
              onContentHeight={(height) => {
                if (interactiveFullEntry()) fullEntryContentHeight.set(height);
              }}
              onFallback={fallbackFullEntry}
              onClose={closeFullEntry}
              windowVisible={props.windowVisible}
            />
          </If>

          <If when={!interactiveFullEntry()}>
            <Scroll
              testID="quick-translate-dictionary-drawer-scroll"
              ref={(node) => {
                scroll = node;
              }}
              onScroll={(event) => {
                scrollY.set(event.offset.y);
                props.onScrollOffset?.(event.offset.y);
              }}
              class="min-h-0 flex-1"
            >
              <View
                class={
                  (compareTabs()?.length ?? 0) > 1 || effectiveEntries().length > 1
                    ? "shrink-0 px-4 pt-2.5 pb-4"
                    : "shrink-0 px-4 pt-1.5 pb-4"
                }
                onLayout={({ bounds }) => bodyContentHeight.set(bounds.size.height)}
              >
                <If when={fullEntryFallback() !== null}>
                  <Text
                    testID="quick-translate-dictionary-full-entry-notice"
                    role="alert"
                    class="py-1 text-xs text-muted-foreground"
                  >
                    {t(
                      fullEntryFallback() === "oversize"
                        ? "dictionary.fullEntry.oversize"
                        : "dictionary.fullEntry.unavailable",
                    )}
                  </Text>
                </If>

                <If when={active()?.status === "loading"}>
                  <View
                    testID="quick-translate-dictionary-drawer-loading"
                    accessibilityLabel={t("dictionary.loading")}
                    class="gap-2 py-1"
                  >
                    <Skeleton class="h-3.5 w-28" />
                    <Skeleton class="h-3.5 w-52" delay={motion.skeletonStaggerMs} />
                  </View>
                </If>

                <If when={errorState() !== null}>
                  <View
                    testID="quick-translate-dictionary-drawer-error"
                    class="flex-row items-center justify-between gap-2 py-1"
                  >
                    <Text role="alert" class="min-w-0 flex-1 text-xs text-muted-foreground">
                      {errorState()?.message ?? ""}
                    </Text>
                    <Button
                      testID="quick-translate-dictionary-drawer-retry"
                      variant="ghost"
                      size="xs"
                      label={t("common.retry")}
                      onPress={props.onRetry}
                    />
                  </View>
                </If>

                <If when={notFoundState() !== null}>
                  <Text
                    testID="quick-translate-dictionary-drawer-not-found"
                    class="py-1 text-xs text-muted-foreground"
                  >
                    {t("dictionary.notFound", { term: notFoundState()?.query.term ?? "" })}
                  </Text>
                </If>

                {/* One hit goes through the same view as many: with the HTML list on,
                    the entry is the page, and the summary is only the fallback. */}
                <If when={compareTabs() !== null}>
                  <Each of={compareTabs() ?? []} key={(tab) => tab.key}>
                    {(tab) => (
                      <View class={tab().key === selectedCompareKey() ? "" : "hidden"}>
                        <If when={tab().key === selectedCompareKey() && tab().status === "loading"}>
                          <View
                            testID="quick-translate-dictionary-drawer-loading"
                            accessibilityLabel={t("dictionary.loading")}
                            class="gap-2 py-1"
                          >
                            <Skeleton class="h-3.5 w-28" />
                            <Skeleton class="h-3.5 w-52" delay={motion.skeletonStaggerMs} />
                          </View>
                        </If>
                        <If
                          when={
                            tab().key === selectedCompareKey() &&
                            (tab().status === "not_found" || tab().status === "unavailable")
                          }
                        >
                          <Text
                            testID="quick-translate-dictionary-drawer-not-found"
                            class="py-1 text-xs text-muted-foreground"
                          >
                            {t("dictionary.notFound", { term: active()?.query.term ?? "" })}
                          </Text>
                        </If>
                        <If when={tab().key === selectedCompareKey() && tab().status === "error"}>
                          <View
                            testID="quick-translate-dictionary-drawer-error"
                            class="flex-row items-center justify-between gap-2 py-1"
                          >
                            <Text role="alert" class="min-w-0 flex-1 text-xs text-muted-foreground">
                              {tab().message ?? ""}
                            </Text>
                            <Button
                              testID="quick-translate-dictionary-drawer-retry"
                              variant="ghost"
                              size="xs"
                              label={t("common.retry")}
                              onPress={props.onRetry}
                            />
                          </View>
                        </If>
                        <If when={compareTabHtmlEntries(tab()).length > 0}>
                          <DictionaryHitTabs
                            entries={compareTabHtmlEntries(tab())}
                            selected={0}
                            contextSentence={entryState()?.query.contextSentence}
                            anchorRequest={anchorRequest()}
                            runtime={props.runtime}
                            onDrillDown={props.onDrillDown}
                            onFallback={fallbackFullEntry}
                            onClose={closeFullEntry}
                            onLink={handleLink}
                            onAnchor={handleAnchor}
                            onContentTop={webTop.set}
                            onReady={handleFullEntryReady}
                            onTabsTop={tabsTop.set}
                            onPlayAudio={(url) => void playRemoteAudio(url)}
                            playingAudioUrl={playingAudioUrl()}
                            onOpenUrl={openExternalUrl}
                            windowVisible={props.windowVisible}
                          />
                        </If>
                        <If when={compareStructuredEntry(tab()) !== null}>
                          <If
                            when={compareStructuredEntry(tab())!.apiDocument !== undefined}
                            else={
                              <DictionaryEntryView
                                testIdPrefix="quick-translate-dictionary-drawer"
                                entry={compareStructuredEntry(tab())!}
                                contextSentence={entryState()?.query.contextSentence}
                                onLookupSynonym={props.onDrillDown}
                                onPlayAudio={(url) => void playRemoteAudio(url)}
                                playingAudioUrl={playingAudioUrl()}
                                onOpenUrl={openExternalUrl}
                                onSelectionChange={props.onSelectionChange}
                                selectionMenu={props.selectionMenu}
                              />
                            }
                          >
                            <DictionaryApiEntryView
                              testIdPrefix="quick-translate-dictionary-drawer"
                              document={compareStructuredEntry(tab())!.apiDocument!}
                              onLookup={props.onDrillDown}
                              onPlayAudio={playAudioClip}
                              playingAudioUrl={playingAudioUrl()}
                              onOpenUrl={openExternalUrl}
                              onSelectionChange={props.onSelectionChange}
                              selectionMenu={props.selectionMenu}
                            />
                          </If>
                        </If>
                      </View>
                    )}
                  </Each>
                </If>

                <If
                  when={
                    compareTabs() === null &&
                    (htmlList() || linkView() !== null || effectiveEntries().length > 1)
                  }
                >
                  <DictionaryHitTabs
                    entries={effectiveEntries()}
                    selected={effectiveTab()}
                    contextSentence={entryState()?.query.contextSentence}
                    anchorRequest={anchorRequest()}
                    runtime={props.runtime}
                    onDrillDown={props.onDrillDown}
                    onFallback={fallbackFullEntry}
                    onClose={closeFullEntry}
                    onLink={handleLink}
                    onAnchor={handleAnchor}
                    onContentTop={webTop.set}
                    onReady={handleFullEntryReady}
                    onTabsTop={tabsTop.set}
                    onPlayAudio={(url) => void playRemoteAudio(url)}
                    playingAudioUrl={playingAudioUrl()}
                    onOpenUrl={openExternalUrl}
                    windowVisible={props.windowVisible}
                  />
                </If>

                {/* The exact complement of the branch above: one of them always shows. */}
                <If
                  when={
                    compareTabs() === null &&
                    entryState() !== null &&
                    !isFullEntry() &&
                    !htmlList() &&
                    linkView() === null &&
                    effectiveEntries().length <= 1
                  }
                >
                  <If
                    when={entryState()!.entry.apiDocument !== undefined}
                    else={
                      <DictionaryEntryView
                        testIdPrefix="quick-translate-dictionary-drawer"
                        entry={entryState()!.entry}
                        contextSentence={entryState()!.query.contextSentence}
                        onLookupSynonym={props.onDrillDown}
                        onPlayAudio={(url) => void playRemoteAudio(url)}
                        playingAudioUrl={playingAudioUrl()}
                        onOpenUrl={openExternalUrl}
                        onOpenFullEntry={
                          fullEntryOffered() && entryState()?.entry.fullEntry
                            ? openFullEntry
                            : undefined
                        }
                        fullEntryOpenerRef={(node) => {
                          fullEntryOpener = node;
                        }}
                        onSelectionChange={props.onSelectionChange}
                        selectionMenu={props.selectionMenu}
                      />
                    }
                  >
                    <DictionaryApiEntryView
                      testIdPrefix="quick-translate-dictionary-drawer"
                      document={entryState()!.entry.apiDocument!}
                      onLookup={props.onDrillDown}
                      onPlayAudio={playAudioClip}
                      playingAudioUrl={playingAudioUrl()}
                      onOpenUrl={openExternalUrl}
                      onSelectionChange={props.onSelectionChange}
                      selectionMenu={props.selectionMenu}
                    />
                  </If>
                </If>
              </View>
            </Scroll>
          </If>
        </View>
      </View>
    </If>
  );
}
