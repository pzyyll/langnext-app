import type { HistoryResult, HistorySnapshot } from "langnext-native";
import { batch, cleanup, Clipboard, effect, signal, untracked, type Accessor } from "nsh";
import type { WordbookEntryInput, WordbookResult } from "../../integrations/wordbook/types";
import { t, type TranslationKey } from "nsh/i18n";
import type { SelectItem } from "../../components/ui/select";
import { formatDictionaryAnkiNote } from "../dictionary/anki-format";
import { onConfigurationReloaded } from "../../framework/configuration-access";
import {
  dictionaryFailureKey,
  type DictionaryChannelFailure,
  type DictionaryEntry,
  type DictionaryFullEntryReference,
  type LocalDictionaryConfig,
} from "../../integrations/dictionary";
import { mapLocalHit } from "../../integrations/dictionary/channels/local";
import { nativeDictionaryRuntime } from "../../platform/dictionary-native";
import { isInlineLexicalQuery, normalizeLookupTerm } from "../dictionary/lexical-query";
import {
  isDictionaryConfigured,
  listDictionaryChannels,
  lookupDictionaryChannel,
  lookupWord,
  type DictionaryChannelLookup,
  type DictionaryChannelSource,
  type LookupWordOptions,
  type LookupWordOutcome,
  type LookupWordRequest,
} from "../dictionary/lookup";
import { dictionaryChannels } from "../dictionary/store";
import { language as activeLanguagePreference } from "../settings/language";
import type { CardAnkiState } from "./anki-control";
import {
  visibleDictionaryEntry,
  type DictionaryCompareTab,
  type DictionaryDrawerEntryState,
  type DictionaryDrawerQuery,
  type DictionaryDrawerState,
} from "./dictionary-drawer";
import type { QuickTranslateSelectionRegion } from "./selection-types";
import type { LanguageDetectionResult } from "../language-detection/detect";
import { languageResolutionErrorMessage } from "../language-detection/messages";
import {
  resolveTargetLanguage,
  type ResolveTranslationLanguagesResult,
} from "../language-detection/resolve";
import {
  languageDetectionPreferences,
  type LanguageDetectionSnapshot,
} from "../language-detection/preferences";
import {
  AUTO_LANGUAGE,
  type LanguageId,
  type SourceLanguageId,
  type TargetLanguageId,
} from "../../framework/languages";
import {
  createSourceLanguageDetection,
  type DetectSourceLanguage,
  type SourceDetectionState,
} from "./source-detection";
import { presetsStore } from "../presets/store";
import type { PresetsStore, PresetsStoreStatus, TranslationPreset } from "../presets/types";
import {
  quickTranslatePreferencesStore,
  resolveQuickTranslateCards,
  type QuickTranslatePreferencesStore,
  type SavedQuickTranslateCard,
} from "./preferences";
import { resolvePresetTemplate } from "../../modules/translation/execute";
import type {
  TranslateWithPresetInput,
  TranslateWithPresetOptions,
  TranslateWithPresetResult,
} from "../../modules/translation/types";
import { translateWithPreset } from "../presets/translate";

export type { SourceDetectionState } from "./source-detection";

const AUTO_TRANSLATE_DEBOUNCE_MS = 500;
const COPY_FEEDBACK_DURATION_MS = 1500;
/** Coalesces streamed text updates so a fast provider does not re-render each token. */
const STREAM_FLUSH_INTERVAL_MS = 50;

export type SourceDeliveryKind = "clipboard" | "ocr" | "selection";

/** Text that replaced the draft as a whole, with one increasing sequence per delivery. */
export interface SourceDelivery {
  kind: SourceDeliveryKind;
  seq: number;
}

export type CardResultState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "streaming"; text: string }
  | {
      status: "success";
      resultId: number;
      sourceText: string;
      text: string;
      modelId: string | null;
      sourceLanguage: LanguageId;
      targetLanguage: LanguageId;
    }
  | { status: "error"; message: string; text?: string };

export type { CardAnkiState } from "./anki-control";

const idleAnki: CardAnkiState = { status: "idle" };

export type BackTranslationState =
  | { status: "closed" }
  | { status: "loading" }
  | { status: "success"; text: string; copied: boolean; copyError: string | null }
  | { status: "error"; message: string };

export interface CardViewItem {
  id: string;
  presetId: string;
  templateId: string | null;
  collapsed: boolean;
  result: CardResultState;
  copied: boolean;
  copyError: string | null;
  anki: CardAnkiState;
  backTranslation: BackTranslationState;
}

interface CardQuery {
  result: CardResultState;
  abort: AbortController | null;
  streamFlushTimer: ReturnType<typeof setTimeout> | null;
}

interface BackTranslationRuntime {
  forwardQuery: CardQuery;
  open: boolean;
  state:
    | { status: "loading"; abort: AbortController }
    | { status: "success"; text: string }
    | { status: "error"; message: string };
  copyResetTimer: ReturnType<typeof setTimeout> | null;
  copied: boolean;
  copyError: string | null;
  copyEpoch: number;
}

interface CardRuntime {
  context: { preset: TranslationPreset; text: string; languageKey: string } | null;
  queries: Map<string | null, CardQuery>;
  selectedQuery: CardQuery | null;
  copyResetTimer: ReturnType<typeof setTimeout> | null;
  backTranslation: BackTranslationRuntime | null;
}

/** One action's immutable source text and language selections. */
interface ActionLanguages {
  text: string;
  sourceLanguage: SourceLanguageId;
  targetLanguage: TargetLanguageId;
  detection: LanguageDetectionSnapshot;
  languageKey: string;
  recordHistory?: (result: HistoryResult) => void;
}

export interface QuickTranslateSessionOptions {
  /** When provided, the session outlives the window but stops pending work on close. */
  windowOpen?: Accessor<boolean>;
  sourceText: Accessor<string>;
  /** The newest text that arrived as a whole (clipboard, selection, or OCR), with its kind. */
  sourceDelivery?: Accessor<SourceDelivery | null>;
  onSourceTextChange: (text: string) => void;
  onRestoreSourceText?: (text: string) => void;
  beginHistoryAction?: (sourceText: string) => (result: HistoryResult) => void;
  autoTranslate?: Accessor<boolean>;
  onOverlayOpenChange?: (menuId: string, open: boolean) => void;
  presetsStore?: Pick<PresetsStore, "load" | "records" | "status">;
  preferences?: QuickTranslatePreferencesStore;
  translate?: (
    input: TranslateWithPresetInput,
    options?: TranslateWithPresetOptions,
  ) => Promise<TranslateWithPresetResult>;
  /** Source language detection; tests replace it to control timing and answers. */
  detectSource?: DetectSourceLanguage;
  clipboard?: Pick<typeof Clipboard, "writeText">;
  /** True while a configured, enabled Wordbook destination is selected. */
  wordbookAvailable?: Accessor<boolean>;
  /** The selected destination's localized name, for collection labels. */
  wordbookDestination?: Accessor<string | null>;
  /** Writes one entry to the selected destination; absent when none is registered. */
  collectWordbook?: (input: WordbookEntryInput) => Promise<WordbookResult>;
  /** Lexical dictionary lookup; tests may pass a stub to control timing or failures. */
  lookupDictionary?: (
    request: LookupWordRequest,
    options?: LookupWordOptions,
  ) => Promise<LookupWordOutcome>;
  /** One-channel lookup. Tests use it to hold or classify a single source. */
  lookupDictionaryChannel?: (
    channelId: string,
    request: LookupWordRequest,
    options?: LookupWordOptions,
  ) => Promise<DictionaryChannelLookup>;
}

export type SourceDictionaryState =
  | { status: "hidden" }
  | { status: "loading"; term: string }
  | {
      status: "entry";
      term: string;
      entry: DictionaryEntry;
      entries?: DictionaryEntry[];
      explanationLanguage: string;
    }
  | { status: "not_found"; term: string }
  | { status: "error"; term: string };

export interface QuickTranslateSession {
  sourceText: Accessor<string>;
  /** The newest delivered text, or `null` when the draft was typed. */
  sourceDelivery: Accessor<SourceDelivery | null>;
  /** Changes when a new translation or restored history replaces the source and starts a fresh edit history. */
  sourceHistoryKey: Accessor<number>;
  sourceCollapsed: Accessor<boolean>;
  setSourceCollapsed: (collapsed: boolean) => void;
  sourceLanguage: Accessor<SourceLanguageId>;
  targetLanguage: Accessor<TargetLanguageId>;
  sourceDetection: Accessor<SourceDetectionState>;
  /** Detects the current source once per input and shares the result with translation. */
  detectSourceLanguage: (signal?: AbortSignal) => Promise<LanguageDetectionResult | null>;
  canSwapLanguages: Accessor<boolean>;
  cards: Accessor<readonly CardViewItem[]>;
  historySnapshot: Accessor<HistorySnapshot | null>;
  enabledPresets: Accessor<readonly TranslationPreset[]>;
  presetItems: Accessor<SelectItem[]>;
  isAutoTranslate: Accessor<boolean>;
  presetsStatus: Accessor<PresetsStoreStatus>;
  prefsSaveError: Accessor<string | null>;
  canAddPreset: Accessor<boolean>;
  handleSourceChange: (nextText: string) => void;
  handleSourceSubmit: () => void;
  handleClearSource: () => void;
  handleRestoreHistory: (snapshot: HistorySnapshot) => void;
  handleSourceLanguageChange: (language: SourceLanguageId) => void;
  handleTargetLanguageChange: (language: TargetLanguageId) => void;
  handleSwapLanguages: () => void;
  handleAddPresetCard: (presetId: string) => void;
  handleMoveCard: (cardId: string, targetIndex: number) => void;
  handleSelectCardPreset: (cardId: string, presetId: string | null) => void;
  handleSelectCardTemplate: (cardId: string, templateId: string | null) => void;
  handleToggleCollapse: (cardId: string) => void;
  handleRemoveCard: (cardId: string) => void;
  handleRetryCard: (cardId: string) => void;
  handleCopyCard: (cardId: string) => void;
  ankiEnabled: Accessor<boolean>;
  /** The selected destination's localized name, or null when nothing is selected. */
  ankiDestination: Accessor<string | null>;
  handleAddToAnki: (cardId: string) => void;
  handleAddDrawerDictionaryToAnki: () => void;
  handleDismissDrawerDictionaryAnkiError: () => void;
  handleBackTranslate: (cardId: string) => void;
  handleCloseBackTranslation: (cardId: string) => void;
  handleRetryBackTranslation: (cardId: string) => void;
  handleCopyBackTranslation: (cardId: string) => void;
  sourceDictionary: Accessor<SourceDictionaryState>;
  handleOpenSourceDictionary: () => void;
  dictionaryDrawer: Accessor<DictionaryDrawerState>;
  handleLookupSelection: (
    request: {
      term: string;
      contextSentence?: string;
      sourceLanguage?: LanguageId | "auto";
      region: QuickTranslateSelectionRegion | "drawer";
    },
    lookupOptions?: { drillDown?: boolean },
  ) => void;
  handleLookupBack: () => void;
  /** Follows an in-entry link in enabled local dictionaries only. */
  handleFollowDictionaryLink: (
    current: DictionaryFullEntryReference,
    term: string,
  ) => Promise<DictionaryEntry[]>;
  handleSelectDictionarySource: (index: number) => void;
  handleRetryDictionaryDrawer: () => void;
  handlePromoteDictionaryTerm: () => void;
  handleCloseDictionaryDrawer: () => void;
  retryLoadPresets: () => void;
  notifyOverlayOpenChange: (menuId: string, open: boolean) => void;
}

function createCardRuntime(): CardRuntime {
  return {
    context: null,
    queries: new Map(),
    selectedQuery: null,
    copyResetTimer: null,
    backTranslation: null,
  };
}

function toBackTranslationViewState(bt: BackTranslationRuntime | null): BackTranslationState {
  if (!bt || !bt.open) return { status: "closed" };
  if (bt.state.status === "loading") return { status: "loading" };
  if (bt.state.status === "error") return { status: "error", message: bt.state.message };
  return {
    status: "success",
    text: bt.state.text,
    copied: bt.copied,
    copyError: bt.copyError,
  };
}

function buildPresetItems(presets: readonly TranslationPreset[]): SelectItem[] {
  return presets.map((preset) => ({ value: preset.id, title: preset.name }));
}

export function createQuickTranslateSession(
  options: QuickTranslateSessionOptions,
): QuickTranslateSession {
  const store = options.presetsStore ?? presetsStore;
  const prefsStore = options.preferences ?? quickTranslatePreferencesStore;
  const runTranslate = options.translate ?? translateWithPreset;
  const clipboardApi = options.clipboard ?? Clipboard;
  const isAutoTranslate = () => options.autoTranslate?.() ?? prefsStore.autoTranslate();

  if (store.status().kind === "idle") {
    void store.load();
  }

  const cards = signal<CardViewItem[]>([]);
  const historySnapshot = signal<HistorySnapshot | null>(null);
  const sourceHistoryKey = signal(0);
  const sourceCollapsed = signal(false);
  const sourceLanguage = signal<SourceLanguageId>(AUTO_LANGUAGE);
  const targetLanguage = signal<TargetLanguageId>(AUTO_LANGUAGE);
  const sourceDetection = signal<SourceDetectionState>({ status: "idle" });

  let disposed = false;
  let nextResultId = 0;
  const languageDetection = createSourceLanguageDetection({
    detect: options.detectSource,
    onStateChange: (state) => {
      if (!disposed) sourceDetection.set(state);
    },
  });
  languageDetection.syncText(options.sourceText());

  const enabledPresets = () => store.records().filter((item) => item.enabled);
  // A collapsed card is out of the working set: it neither translates nor refreshes.
  const expandedCards = () => cards().filter((card) => !card.collapsed);
  const hasEligibleExpandedCard = () =>
    expandedCards().some((card) => enabledPresets().some((preset) => preset.id === card.presetId));
  const presetItems = () => buildPresetItems(enabledPresets());

  let needsCardRestore = true;
  let hasRestoredCards = false;
  let hasRestoredLanguages = false;
  const reloadSeq = signal(0);
  const stopConfigReload = onConfigurationReloaded(() => {
    hasRestoredLanguages = false;
    hasRestoredCards = false;
    needsCardRestore = true;
    reloadSeq.set(untracked(reloadSeq) + 1);
  });
  let nextCardOrdinal = 1;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastHandledDeliverySeq = 0;
  const cardRuntimes = new Map<string, CardRuntime>();
  const inlineDictionary = signal<SourceDictionaryState>({ status: "hidden" });
  let inlineTimer: ReturnType<typeof setTimeout> | null = null;
  let inlineAbort: AbortController | null = null;
  let inlineEpoch = 0;
  let activeInlineKey: string | null = null;

  const INLINE_DICTIONARY_DEBOUNCE_MS = 260;
  const MAX_DRAWER_HISTORY = 10;

  const drawerOpenSignal = signal(false);
  const drawerActiveSignal = signal<DictionaryDrawerEntryState | null>(null);
  const drawerStackSignal = signal<DictionaryDrawerEntryState[]>([]);
  let drawerAbort: AbortController | null = null;
  let drawerEpoch = 0;
  let drawerQuerySeq = 0;
  const compareAborts = new Map<string, AbortController>();

  const cancelDrawerLookup = () => {
    drawerEpoch += 1;
    if (drawerAbort !== null) {
      drawerAbort.abort();
      drawerAbort = null;
    }
    for (const controller of compareAborts.values()) controller.abort();
    compareAborts.clear();
  };

  const handleCloseDictionaryDrawer = () => {
    cancelDrawerLookup();
    drawerOpenSignal.set(false);
    drawerActiveSignal.set(null);
    drawerStackSignal.set([]);
    options.onOverlayOpenChange?.("dictionary-drawer", false);
  };

  type DrawerEntryState = Extract<DictionaryDrawerEntryState, { status: "entry" }>;

  const channelTitle = (source: DictionaryChannelSource): string =>
    t(source.labelKey as TranslationKey);

  const lookupRequest = (query: DictionaryDrawerQuery): LookupWordRequest => ({
    term: query.term,
    contextSentence: query.contextSentence,
    sourceLanguage: query.sourceLanguage,
    explanationLanguage: query.explanationLanguage,
  });

  const lookupChannel = (channelId: string, request: LookupWordRequest, signal?: AbortSignal) =>
    (options.lookupDictionaryChannel ?? lookupDictionaryChannel)(channelId, request, { signal });

  const patchCompareSource = (
    current: DrawerEntryState,
    sourceId: string,
    patch: Partial<DictionaryCompareTab>,
  ): DrawerEntryState => {
    const compareTabs = (current.compareTabs ?? []).map((tab) =>
      tab.key === sourceId ? { ...tab, ...patch } : tab,
    );
    const selected =
      compareTabs.find((tab) => tab.key === current.selectedSourceId) ??
      compareTabs[current.selectedCompareTab ?? 0];
    return {
      ...current,
      compareTabs,
      ...(selected?.entry ? { entry: selected.entry } : {}),
    };
  };

  const publishInlineEntries = (query: DictionaryDrawerQuery, entries: DictionaryEntry[]) => {
    const entry = entries[0];
    if (!entry) return;
    if (
      query.region !== "source" ||
      query.contextSentence ||
      normalizeLookupTerm(options.sourceText()).toLowerCase() !== query.term.toLowerCase()
    ) {
      return;
    }
    activeInlineKey = `${query.term.toLowerCase()}\0${sourceLanguage()}\0${query.explanationLanguage}`;
    inlineDictionary.set({
      status: "entry",
      term: query.term,
      entry,
      ...(entries.length > 1 ? { entries } : {}),
      explanationLanguage: query.explanationLanguage,
    });
  };

  const loadCompareTab = async (
    snapshot: DrawerEntryState,
    index: number,
  ): Promise<DictionaryChannelLookup["kind"] | "stale"> => {
    const tab = snapshot.compareTabs?.[index];
    if (!tab) return "stale";
    const epoch = drawerEpoch;
    const queryId = snapshot.queryId;
    const controller = new AbortController();
    compareAborts.set(tab.key, controller);
    const loading = drawerActiveSignal();
    if (loading?.status === "entry" && loading.queryId === queryId) {
      drawerActiveSignal.set(patchCompareSource(loading, tab.key, { status: "loading" }));
    }

    let outcome: DictionaryChannelLookup;
    try {
      outcome = await lookupChannel(
        tab.channelId,
        lookupRequest(snapshot.query),
        controller.signal,
      );
    } catch {
      outcome = { kind: "error", failure: "unknown" };
    }
    compareAborts.delete(tab.key);
    if (disposed || epoch !== drawerEpoch) return "stale";
    const latest = drawerActiveSignal();
    if (latest?.status !== "entry" || latest.queryId !== queryId) return "stale";
    if (outcome.kind === "cancelled") return "cancelled";
    if (outcome.kind === "entry") {
      drawerActiveSignal.set(
        patchCompareSource(latest, tab.key, { status: "entry", entry: outcome.entry }),
      );
      return "entry";
    }
    if (outcome.kind === "not_found" || outcome.kind === "unavailable") {
      drawerActiveSignal.set(patchCompareSource(latest, tab.key, { status: outcome.kind }));
      return outcome.kind;
    }
    drawerActiveSignal.set(
      patchCompareSource(latest, tab.key, {
        status: "error",
        message: failureMessageForChannel(tab.channelId, outcome.failure),
      }),
    );
    return "error";
  };

  /** After a local miss, try on-demand sources until one actually starts. */
  const settleUnstartedOnline = async (queryId: string) => {
    const initial = drawerActiveSignal();
    if (initial?.status !== "entry" || initial.queryId !== queryId) return;
    if ((initial.compareTabs ?? []).some((tab) => tab.status === "entry")) return;
    for (const tab of initial.compareTabs ?? []) {
      if (tab.status !== "idle") continue;
      const current = drawerActiveSignal();
      if (current?.status !== "entry" || current.queryId !== queryId) return;
      const index = current.compareTabs?.findIndex((item) => item.key === tab.key) ?? -1;
      if (index < 0) return;
      drawerActiveSignal.set({
        ...current,
        selectedCompareTab: index,
        selectedSourceId: tab.key,
      });
      const kind = await loadCompareTab(drawerActiveSignal() as DrawerEntryState, index);
      if (kind !== "unavailable") return;
    }
  };

  const executeCompareDrawerQuery = async (query: DictionaryDrawerQuery) => {
    if (disposed || !isDictionaryConfigured(dictionaryChannels)) {
      return;
    }
    cancelDrawerLookup();
    const epoch = drawerEpoch;
    drawerOpenSignal.set(true);
    drawerActiveSignal.set({ status: "loading", query });
    options.onOverlayOpenChange?.("dictionary-drawer", true);

    const sources = listDictionaryChannels();
    // Keep the configured channel order: local books expand where their channel sits.
    const tabsByChannel = new Map<string, DictionaryCompareTab[]>();
    const localEntries: DictionaryEntry[] = [];
    for (const source of sources) {
      const channelTabs: DictionaryCompareTab[] = [];
      tabsByChannel.set(source.id, channelTabs);
      if (source.execution !== "on_device") {
        channelTabs.push({
          key: source.id,
          title: channelTitle(source),
          channelId: source.id,
          status: "idle",
        });
        continue;
      }
      if (disposed || epoch !== drawerEpoch) return;
      const controller = new AbortController();
      compareAborts.set(source.id, controller);
      let outcome: Awaited<ReturnType<typeof lookupDictionaryChannel>>;
      try {
        outcome = await lookupChannel(source.id, lookupRequest(query), controller.signal);
      } catch {
        outcome = { kind: "error", failure: "unknown" };
      }
      compareAborts.delete(source.id);
      if (disposed || epoch !== drawerEpoch) return;
      if (outcome.kind === "cancelled") return;
      if (outcome.kind === "entry") {
        const entries =
          outcome.entries && outcome.entries.length > 0 ? outcome.entries : [outcome.entry];
        localEntries.push(...entries);
        for (const entry of entries) {
          channelTabs.push({
            key: entry.sourceId || `${source.id}:${channelTabs.length}`,
            title:
              entry.sourceTitle?.trim() || entry.fullEntry?.title?.trim() || channelTitle(source),
            channelId: source.id,
            status: "entry",
            entry,
          });
        }
        continue;
      }
      if (outcome.kind === "error") {
        channelTabs.push({
          key: source.id,
          title: channelTitle(source),
          channelId: source.id,
          status: "error",
          message: failureMessageForChannel(source.id, outcome.failure),
        });
      }
    }
    const tabs = sources.flatMap((source) => tabsByChannel.get(source.id) ?? []);
    if (disposed || epoch !== drawerEpoch) return;
    if (tabs.length === 0) {
      drawerActiveSignal.set({ status: "not_found", query });
      return;
    }
    const queryId = `dictionary-query-${++drawerQuerySeq}`;
    const firstEntry = tabs.find((tab) => tab.entry)?.entry;
    const state: DrawerEntryState = {
      status: "entry",
      query,
      queryId,
      entry: firstEntry ?? { found: true, term: query.term, phonetics: [], senses: [] },
      ...(localEntries.length > 0 ? { entries: localEntries } : {}),
      compareTabs: tabs,
      selectedCompareTab: 0,
      selectedSourceId: tabs[0]?.key,
      anki: idleAnki,
    };
    drawerActiveSignal.set(state);
    publishInlineEntries(query, localEntries);
    // The first tab is visible on open, so an on-demand one starts now; only an
    // unavailable source falls through to the next one.
    const firstTab = state.compareTabs?.[0];
    if (firstTab?.status === "idle") {
      void loadCompareTab(state, 0).then((kind) => {
        if (kind === "unavailable") void settleUnstartedOnline(queryId);
      });
    } else {
      void settleUnstartedOnline(queryId);
    }
  };

  const failureMessageForChannel = (
    channelId: string | undefined,
    failure: DictionaryChannelFailure,
  ): string => {
    const key =
      (channelId ? dictionaryChannels.definition(channelId)?.failureKey(failure) : null) ??
      dictionaryFailureKey(failure);
    return t(key);
  };

  const executeDrawerQuery = async (query: DictionaryDrawerQuery) => {
    if (disposed || !isDictionaryConfigured(dictionaryChannels)) {
      return;
    }
    const channels = listDictionaryChannels();
    if (channels.length > 1) {
      await executeCompareDrawerQuery(query);
      return;
    }
    const soleChannelId = channels[0]?.id;
    cancelDrawerLookup();
    const epoch = drawerEpoch;
    drawerOpenSignal.set(true);
    drawerActiveSignal.set({ status: "loading", query });
    options.onOverlayOpenChange?.("dictionary-drawer", true);

    const controller = new AbortController();
    drawerAbort = controller;
    const run = options.lookupDictionary ?? lookupWord;

    let outcome: LookupWordOutcome;
    try {
      outcome = await run(
        {
          term: query.term,
          contextSentence: query.contextSentence,
          sourceLanguage: query.sourceLanguage,
          explanationLanguage: query.explanationLanguage,
        },
        { signal: controller.signal },
      );
    } catch {
      if (disposed || epoch !== drawerEpoch) return;
      if (drawerAbort === controller) drawerAbort = null;
      drawerActiveSignal.set({
        status: "error",
        query,
        message: t(dictionaryFailureKey("unknown")),
      });
      return;
    }

    if (disposed || epoch !== drawerEpoch) return;
    if (drawerAbort === controller) drawerAbort = null;

    if (!outcome.ok) {
      if (outcome.failure === "cancelled") return;
      drawerActiveSignal.set({
        status: "error",
        query,
        message: failureMessageForChannel(soleChannelId, outcome.failure),
      });
      return;
    }

    if (outcome.result.kind === "not_found") {
      drawerActiveSignal.set({ status: "not_found", query });
      return;
    }

    drawerActiveSignal.set({
      status: "entry",
      query,
      entry: outcome.result.entry,
      ...(outcome.result.entries ? { entries: outcome.result.entries } : {}),
      anki: idleAnki,
    });
    if (
      query.region === "source" &&
      !query.contextSentence &&
      normalizeLookupTerm(options.sourceText()).toLowerCase() === query.term.toLowerCase()
    ) {
      activeInlineKey = `${query.term.toLowerCase()}\0${sourceLanguage()}\0${query.explanationLanguage}`;
      inlineDictionary.set({
        status: "entry",
        term: query.term,
        entry: outcome.result.entry,
        ...(outcome.result.entries ? { entries: outcome.result.entries } : {}),
        explanationLanguage: query.explanationLanguage,
      });
    }
  };

  const handleLookupSelection: QuickTranslateSession["handleLookupSelection"] = (
    request,
    lookupOptions,
  ) => {
    const term = normalizeLookupTerm(request.term);
    if (!term || !isDictionaryConfigured(dictionaryChannels)) return;

    const currentActive = drawerActiveSignal();
    const isDrillDown =
      (lookupOptions?.drillDown === true || request.region === "drawer") &&
      drawerOpenSignal() &&
      currentActive !== null;

    if (isDrillDown && currentActive) {
      const pushed =
        currentActive.status === "entry" && currentActive.anki.status === "adding"
          ? { ...currentActive, anki: idleAnki }
          : currentActive;
      const nextStack = [...drawerStackSignal(), pushed].slice(-MAX_DRAWER_HISTORY);
      drawerStackSignal.set(nextStack);
    } else if (!isDrillDown) {
      drawerStackSignal.set([]);
    }

    const explanationLanguage =
      request.region === "source"
        ? resolveDictionaryExplanationLanguage("source")
        : request.region === "drawer" && currentActive
          ? currentActive.query.explanationLanguage
          : resolveDictionaryExplanationLanguage("target");

    const sourceHint =
      request.region === "drawer"
        ? (currentActive?.query.sourceLanguage ?? request.sourceLanguage)
        : request.sourceLanguage;

    void executeDrawerQuery({
      term,
      contextSentence: request.contextSentence?.trim() || undefined,
      sourceLanguage: sourceHint,
      explanationLanguage,
      region: request.region,
    });
  };

  const handleFollowDictionaryLink: QuickTranslateSession["handleFollowDictionaryLink"] = async (
    current,
    term,
  ) => {
    let issuing: DictionaryEntry[] = [];
    try {
      const direct = await nativeDictionaryRuntime.lookupInDictionary(current.dictionary, term);
      issuing = (direct.hits ?? (direct.hit ? [direct.hit] : [])).map(mapLocalHit);
    } catch {
      issuing = [];
    }

    const binding = dictionaryChannels.binding("local");
    const config = binding?.config as LocalDictionaryConfig | undefined;
    if (!binding || !binding.enabled || !binding.configured || !config) return issuing;
    try {
      const lookup = await nativeDictionaryRuntime.lookupLocal(
        term,
        config.files,
        config.directories,
        config.disabled ?? [],
        config.recursive === true,
        config.priority ?? [],
      );
      const hits = lookup.hits ?? (lookup.hit ? [lookup.hit] : []);
      const entries = hits.map(mapLocalHit);
      const bookKey = (entry: DictionaryEntry) =>
        entry.sourceId ?? entry.fullEntry?.dictionary ?? entry.term;
      const seen = new Set(issuing.map(bookKey));
      return [
        ...issuing,
        ...entries.filter((entry) => {
          const key = bookKey(entry);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      ];
    } catch {
      return issuing;
    }
  };

  const handleLookupBack = () => {
    const stack = drawerStackSignal();
    if (stack.length === 0) return;
    const previous = stack[stack.length - 1]!;
    drawerStackSignal.set(stack.slice(0, -1));
    if (previous.status === "entry" || previous.status === "not_found") {
      cancelDrawerLookup();
      drawerActiveSignal.set(previous);
      return;
    }
    void executeDrawerQuery(previous.query);
  };

  const handleSelectDictionarySource = (index: number) => {
    const current = drawerActiveSignal();
    if (!current || current.status !== "entry" || !current.compareTabs) return;
    const tab = current.compareTabs[index];
    if (!tab) return;
    const next: DrawerEntryState = {
      ...current,
      selectedCompareTab: index,
      selectedSourceId: tab.key,
      ...(tab.entry ? { entry: tab.entry } : {}),
    };
    drawerActiveSignal.set(next);
    if (tab.status === "idle" || tab.status === "unavailable") void loadCompareTab(next, index);
  };

  const handleRetryDictionaryDrawer = () => {
    const current = drawerActiveSignal();
    if (!current || !drawerOpenSignal()) return;
    if (current.status === "entry" && current.compareTabs) {
      const index = current.selectedCompareTab ?? 0;
      const tab = current.compareTabs[index];
      if (
        tab &&
        (tab.status === "error" || tab.status === "idle" || tab.status === "unavailable")
      ) {
        void loadCompareTab(current, index);
        return;
      }
    }
    void executeDrawerQuery(current.query);
  };

  const handlePromoteDictionaryTerm = () => {
    const active = drawerActiveSignal();
    if (!active) return;
    const term = active.status === "entry" ? active.entry.term : active.query.term;
    batch(() => {
      handleCloseDictionaryDrawer();
      historySnapshot.set(null);
      invalidateAllCards();
      languageDetection.cancelPending();
      languageDetection.syncText(term);
      (options.onRestoreSourceText ?? options.onSourceTextChange)(term);
      sourceHistoryKey.update((key) => key + 1);
      sourceCollapsed.set(false);
    });
    executeAllCards("manual");
    void runInlineLookup(true);
  };

  const uiFallbackExplanationLanguage = (): LanguageId =>
    activeLanguagePreference() === "zh-CN" ? "zh" : "en";

  const resolveDictionaryExplanationLanguage = (
    mode: "inline" | "source" | "target",
  ): LanguageId => {
    const detection = languageDetectionPreferences.snapshot();
    if (mode === "inline" || mode === "source") {
      const target = targetLanguage();
      if (target !== AUTO_LANGUAGE) return target;
      return (
        detection.nativeLanguage ??
        detection.preferredTranslationLanguage ??
        uiFallbackExplanationLanguage()
      );
    }
    if (detection.nativeLanguage) return detection.nativeLanguage;
    const effectiveSource = resolveEffectiveSourceLanguage();
    if (effectiveSource && effectiveSource !== targetLanguage()) return effectiveSource;
    return uiFallbackExplanationLanguage();
  };

  const cancelInlineLookup = (resetState = true) => {
    inlineEpoch += 1;
    if (inlineTimer !== null) {
      clearTimeout(inlineTimer);
      inlineTimer = null;
    }
    if (inlineAbort !== null) {
      inlineAbort.abort();
      inlineAbort = null;
    }
    if (resetState) {
      activeInlineKey = null;
      inlineDictionary.set({ status: "hidden" });
    }
  };

  const runInlineLookup = async (force = false) => {
    if (disposed || historySnapshot() !== null || !isDictionaryConfigured(dictionaryChannels)) {
      cancelInlineLookup(true);
      return;
    }
    const raw = options.sourceText();
    if (!isInlineLexicalQuery(raw)) {
      cancelInlineLookup(true);
      return;
    }
    const term = normalizeLookupTerm(raw);
    if (!term) {
      cancelInlineLookup(true);
      return;
    }
    const explanationLanguage = resolveDictionaryExplanationLanguage("inline");
    const srcLang = sourceLanguage();
    const queryKey = `${term.toLowerCase()}\0${srcLang}\0${explanationLanguage}`;
    const current = inlineDictionary();
    if (
      !force &&
      activeInlineKey === queryKey &&
      (current.status === "loading" || current.status === "entry")
    ) {
      return;
    }

    cancelInlineLookup(false);
    const epoch = inlineEpoch;
    activeInlineKey = queryKey;
    inlineDictionary.set({ status: "loading", term });
    const controller = new AbortController();
    inlineAbort = controller;

    let outcome: DictionaryChannelLookup;
    try {
      outcome = await lookupChannel(
        "local",
        {
          term,
          sourceLanguage: srcLang,
          explanationLanguage,
        },
        controller.signal,
      );
    } catch {
      if (disposed || epoch !== inlineEpoch) return;
      if (inlineAbort === controller) inlineAbort = null;
      activeInlineKey = null;
      inlineDictionary.set({ status: "hidden" });
      return;
    }

    if (disposed || epoch !== inlineEpoch) return;
    if (inlineAbort === controller) inlineAbort = null;

    if (outcome.kind !== "entry") {
      activeInlineKey = null;
      inlineDictionary.set({ status: "hidden" });
      return;
    }

    const entries =
      outcome.entries && outcome.entries.length > 0 ? outcome.entries : [outcome.entry];
    inlineDictionary.set({
      status: "entry",
      term,
      entry: entries[0] ?? outcome.entry,
      ...(entries.length > 1 ? { entries } : {}),
      explanationLanguage,
    });
  };

  const handleOpenSourceDictionary = () => {
    const raw = options.sourceText();
    const term = normalizeLookupTerm(raw);
    if (!term || !isInlineLexicalQuery(raw) || !isDictionaryConfigured(dictionaryChannels)) {
      return;
    }
    // The query stays the typed word. A local lemma must not replace it.
    handleLookupSelection({
      term,
      sourceLanguage: sourceLanguage(),
      region: "source",
    });
  };

  const scheduleInlineLookup = () => {
    if (!isAutoTranslate()) {
      cancelInlineLookup(true);
      return;
    }
    if (
      disposed ||
      historySnapshot() !== null ||
      !isDictionaryConfigured(dictionaryChannels) ||
      !isInlineLexicalQuery(options.sourceText())
    ) {
      cancelInlineLookup(true);
      return;
    }
    cancelInlineLookup(true);
    inlineTimer = setTimeout(() => {
      inlineTimer = null;
      if (disposed) return;
      void runInlineLookup(false);
    }, INLINE_DICTIONARY_DEBOUNCE_MS);
  };

  const captureActionLanguages = (): ActionLanguages => {
    const source = sourceLanguage();
    const target = targetLanguage();
    const detection = languageDetectionPreferences.snapshot();
    const text = options.sourceText();
    return {
      text,
      recordHistory: options.beginHistoryAction?.(text),
      sourceLanguage: source,
      targetLanguage: target,
      detection,
      languageKey: JSON.stringify([
        source,
        target,
        source === AUTO_LANGUAGE ? detection.detectors : null,
        target === AUTO_LANGUAGE ? detection.nativeLanguage : null,
        target === AUTO_LANGUAGE ? detection.preferredTranslationLanguage : null,
      ]),
    };
  };

  // An automatic target cannot resolve without a native language, so fail before any detector request.
  const resolveActionLanguages = async (
    action: ActionLanguages,
    signal: AbortSignal,
  ): Promise<ResolveTranslationLanguagesResult | null> => {
    if (action.targetLanguage === AUTO_LANGUAGE && action.detection.nativeLanguage === null) {
      return { ok: false, code: "missing_native_language" };
    }

    let source: LanguageId;
    if (action.sourceLanguage === AUTO_LANGUAGE) {
      const detected = await languageDetection.detect(action.text, action.detection, signal);
      if (detected === null) return null;
      if (!detected.ok) return detected;
      source = detected.language;
    } else {
      source = action.sourceLanguage;
    }

    return resolveTargetLanguage({
      sourceLanguage: source,
      targetLanguage: action.targetLanguage,
      detection: action.detection,
    });
  };

  const allocateCardId = () => `card-${nextCardOrdinal++}`;

  const updateCard = (cardId: string, transform: (card: CardViewItem) => CardViewItem) => {
    cards.set(cards().map((item) => (item.id === cardId ? transform(item) : item)));
  };

  const clearSharedDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const clearCopyTimer = (runtime: CardRuntime) => {
    if (runtime.copyResetTimer !== null) {
      clearTimeout(runtime.copyResetTimer);
      runtime.copyResetTimer = null;
    }
  };

  const clearBackTranslationCopyTimer = (bt: BackTranslationRuntime) => {
    if (bt.copyResetTimer !== null) {
      clearTimeout(bt.copyResetTimer);
      bt.copyResetTimer = null;
    }
  };

  const clearBackTranslation = (runtime: CardRuntime) => {
    const bt = runtime.backTranslation;
    if (!bt) return;
    bt.copyEpoch += 1;
    clearBackTranslationCopyTimer(bt);
    if (bt.state.status === "loading") {
      bt.state.abort.abort();
    }
    runtime.backTranslation = null;
  };

  const clearStreamTimer = (query: CardQuery) => {
    if (query.streamFlushTimer !== null) {
      clearTimeout(query.streamFlushTimer);
      query.streamFlushTimer = null;
    }
  };

  const cancelQuery = (query: CardQuery) => {
    clearStreamTimer(query);
    query.abort?.abort();
    query.abort = null;
  };

  const cancelPendingQueries = (runtime: CardRuntime) => {
    for (const [templateId, query] of runtime.queries) {
      if (!query.abort) continue;
      cancelQuery(query);
      runtime.queries.delete(templateId);
      if (runtime.selectedQuery === query) runtime.selectedQuery = null;
    }
  };

  const cancelRuntime = (runtime: CardRuntime) => {
    clearCopyTimer(runtime);
    clearBackTranslation(runtime);
    for (const query of runtime.queries.values()) cancelQuery(query);
    runtime.queries.clear();
    runtime.selectedQuery = null;
    runtime.context = null;
  };

  const invalidateAllCards = () => {
    clearSharedDebounce();
    for (const runtime of cardRuntimes.values()) {
      cancelRuntime(runtime);
    }
    cards.set(
      cards().map((card) => ({
        ...card,
        copied: false,
        copyError: null,
        anki: idleAnki,
        result: { status: "idle" },
        backTranslation: { status: "closed" },
      })),
    );
  };

  const toSavedCards = (items: readonly CardViewItem[]): SavedQuickTranslateCard[] =>
    items.map(({ id, presetId, templateId, collapsed }) => ({
      id,
      presetId,
      templateId,
      collapsed,
    }));

  const persistPreferencesState = () => {
    void prefsStore.savePopupState({
      sourceLanguage: sourceLanguage(),
      targetLanguage: targetLanguage(),
      cards: toSavedCards(cards()),
    });
  };

  // Restore the card layout on open or live configuration reload, keeping results for cards that are still valid.
  effect(() => {
    reloadSeq();
    if (options.windowOpen?.() === false) {
      needsCardRestore = true;
      return;
    }
    const status = store.status();
    if (status.kind !== "ready") {
      return;
    }
    const saved = prefsStore.preferences();
    // The popup owns its language pair: presets never supply or change it.
    if (!hasRestoredLanguages) {
      hasRestoredLanguages = true;
      untracked(() =>
        batch(() => {
          sourceLanguage.set(saved.sourceLanguage ?? AUTO_LANGUAGE);
          targetLanguage.set(saved.targetLanguage ?? AUTO_LANGUAGE);
        }),
      );
    }
    if (!needsCardRestore) return;

    const currentCards = untracked(cards);
    const restored = resolveQuickTranslateCards(
      hasRestoredCards ? currentCards : saved.cards,
      status,
      store.records(),
    );
    if (restored === null) return;

    const firstAvailable = enabledPresets()[0];
    for (const current of currentCards) {
      const entry = restored.find((card) => card.id === current.id);
      if (entry?.presetId === current.presetId && entry.templateId === current.templateId) continue;
      const runtime = cardRuntimes.get(current.id);
      if (runtime) cancelRuntime(runtime);
      cardRuntimes.delete(current.id);
    }
    if (restored.length === 0 && firstAvailable) {
      restored.push({
        id: allocateCardId(),
        presetId: firstAvailable.id,
        templateId: null,
        collapsed: false,
      });
    }

    needsCardRestore = restored.length === 0;
    hasRestoredCards ||= restored.length > 0;
    untracked(() =>
      cards.set(
        restored.map((entry) => {
          if (cardRuntimes.has(entry.id)) {
            return currentCards.find((card) => card.id === entry.id)!;
          }
          const match = /^card-(\d+)$/.exec(entry.id);
          if (match) nextCardOrdinal = Math.max(nextCardOrdinal, Number(match[1]) + 1);
          cardRuntimes.set(entry.id, createCardRuntime());
          return {
            ...entry,
            result: { status: "idle" },
            copied: false,
            copyError: null,
            anki: idleAnki,
            backTranslation: { status: "closed" },
          };
        }),
      ),
    );
  });

  effect(() => {
    if (!isAutoTranslate()) {
      clearSharedDebounce();
    }
  });

  effect(() => {
    if (options.windowOpen?.() !== false) return;
    untracked(() => prefsStore.clearSaveError());
  });

  cleanup(() => {
    disposed = true;
    stopConfigReload();
    languageDetection.dispose();
    clearSharedDebounce();
    cancelInlineLookup(true);
    cancelDrawerLookup();
    for (const runtime of cardRuntimes.values()) {
      cancelRuntime(runtime);
    }
    cardRuntimes.clear();
    prefsStore.clearSaveError();
  });

  const executeCard = async (
    cardId: string,
    trigger: "manual" | "auto",
    action?: ActionLanguages,
  ) => {
    const currentCards = cards();
    const position = currentCards.findIndex((item) => item.id === cardId);
    const card = currentCards[position];
    const runtime = cardRuntimes.get(cardId);
    if (!card || card.collapsed || !runtime || disposed) {
      return;
    }

    const selectQuery = (query: CardQuery | null, result = query?.result) => {
      runtime.selectedQuery = query;
      clearCopyTimer(runtime);
      if (runtime.backTranslation && runtime.backTranslation.forwardQuery !== query) {
        clearBackTranslation(runtime);
      }
      updateCard(cardId, (item) => ({
        ...item,
        copied: false,
        copyError: null,
        anki: idleAnki,
        result: result ?? { status: "idle" },
        backTranslation:
          runtime.backTranslation && runtime.backTranslation.forwardQuery === query
            ? toBackTranslationViewState(runtime.backTranslation)
            : { status: "closed" },
      }));
    };

    const preset = enabledPresets().find((item) => item.id === card.presetId);
    if (store.status().kind !== "ready" || !preset) {
      if (trigger === "manual") {
        cancelRuntime(runtime);
        selectQuery(null, { status: "error", message: t("quickTranslate.noEnabledPresets") });
      }
      return;
    }

    const languages = action ?? captureActionLanguages();
    if (languages.text.trim().length === 0) {
      cancelRuntime(runtime);
      const result =
        trigger === "manual"
          ? { status: "error" as const, message: t("quickTranslate.error.blankInput") }
          : undefined;
      selectQuery(null, result);
      return;
    }

    const context = runtime.context;
    if (
      context?.preset !== preset ||
      context.text !== languages.text ||
      context.languageKey !== languages.languageKey
    ) {
      cancelRuntime(runtime);
      runtime.context = { preset, text: languages.text, languageKey: languages.languageKey };
    }

    const templateId =
      resolvePresetTemplate(preset, card.templateId)?.template.id ?? card.templateId;
    const previous = runtime.queries.get(templateId);
    if (previous) {
      if (trigger === "auto") {
        if (runtime.selectedQuery !== previous) selectQuery(previous);
        return;
      }
      cancelQuery(previous);
    }

    const abort = new AbortController();
    const query: CardQuery = { result: { status: "loading" }, abort, streamFlushTimer: null };
    runtime.queries.set(templateId, query);
    selectQuery(query);

    const publishResult = (result: CardResultState) => {
      query.result = result;
      if (runtime.selectedQuery === query) {
        updateCard(cardId, (item) => ({ ...item, result }));
      }
    };
    const isPending = () => query.abort === abort && !abort.signal.aborted;
    const finishQuery = (result?: CardResultState) => {
      if (!isPending()) return;
      query.abort = null;
      clearStreamTimer(query);
      if (!result) {
        runtime.queries.delete(templateId);
        if (runtime.selectedQuery === query) selectQuery(null);
      } else {
        publishResult(result);
      }
    };

    const pair = await resolveActionLanguages(languages, abort.signal);
    if (!isPending()) return;
    if (pair === null || (!pair.ok && pair.code === "cancelled")) {
      finishQuery();
      return;
    }
    if (!pair.ok) {
      finishQuery({ status: "error", message: languageResolutionErrorMessage(pair.code) });
      return;
    }

    let streamedText = "";
    const onStreamedText = (text: string) => {
      if (!isPending()) return;
      streamedText = text;
      if (query.streamFlushTimer !== null) return;
      query.streamFlushTimer = setTimeout(() => {
        clearStreamTimer(query);
        if (isPending() && streamedText.length > 0) {
          publishResult({ status: "streaming", text: streamedText });
        }
      }, STREAM_FLUSH_INTERVAL_MS);
    };
    const failQuery = (message: string) =>
      finishQuery({
        status: "error",
        message,
        ...(streamedText.length > 0 ? { text: streamedText } : {}),
      });

    try {
      const outcome = await runTranslate(
        {
          preset,
          sourceText: languages.text,
          sourceLanguage: pair.sourceLanguage,
          targetLanguage: pair.targetLanguage,
          templateId: templateId ?? undefined,
        },
        { signal: abort.signal, onText: onStreamedText },
      );
      if (!isPending()) return;
      if (outcome.status === "success") {
        finishQuery({
          status: "success",
          resultId: ++nextResultId,
          sourceText: languages.text,
          text: outcome.text,
          modelId: outcome.modelId,
          sourceLanguage: pair.sourceLanguage,
          targetLanguage: pair.targetLanguage,
        });
        if (outcome.text.trim().length > 0) {
          languages.recordHistory?.({
            position,
            presetName: preset.name,
            sourceLanguage: pair.sourceLanguage,
            targetLanguage: pair.targetLanguage,
            text: outcome.text,
          });
        }
      } else if (outcome.status === "cancelled") {
        finishQuery();
      } else {
        failQuery(outcome.error.message);
      }
    } catch (error) {
      failQuery(error instanceof Error ? error.message : t("protocol.error.networkDefault"));
    }
  };

  const executeAllCards = (trigger: "manual" | "auto") => {
    clearSharedDebounce();
    const targets =
      trigger === "manual"
        ? expandedCards()
        : expandedCards().filter((card) =>
            enabledPresets().some((item) => item.id === card.presetId),
          );
    if (targets.length === 0) return;

    // One immutable snapshot per action: a saved Settings change applies to the next action.
    const action = captureActionLanguages();
    for (const card of targets) {
      void executeCard(card.id, trigger, action);
    }
  };

  const scheduleAutoTranslate = () => {
    historySnapshot.set(null);
    invalidateAllCards();
    if (!isAutoTranslate()) return;
    if (store.status().kind !== "ready" || enabledPresets().length === 0) return;
    if (options.sourceText().trim().length === 0) return;

    if (!hasEligibleExpandedCard()) return;

    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (disposed) return;
      executeAllCards("auto");
    }, AUTO_TRANSLATE_DEBOUNCE_MS);
  };

  const translateDelivery = () => {
    // A delivery replaces a pending typing run, so only one action follows it.
    historySnapshot.set(null);
    invalidateAllCards();
    const deliverable =
      !disposed &&
      store.status().kind === "ready" &&
      options.sourceText().trim().length > 0 &&
      hasEligibleExpandedCard();
    if (deliverable) executeAllCards("auto");
    void runInlineLookup(true);
  };

  effect(() => {
    const delivery = options.sourceDelivery?.();
    if (delivery && delivery.seq > lastHandledDeliverySeq) {
      lastHandledDeliverySeq = delivery.seq;
      // Delivered text is a translation request, whatever Auto-translate says.
      untracked(() => {
        sourceHistoryKey.update((key) => key + 1);
        sourceCollapsed.set(delivery.kind === "clipboard" || delivery.kind === "selection");
        translateDelivery();
      });
    }
  });

  effect(() => {
    const text = options.sourceText();
    untracked(() => {
      if (text.length === 0) sourceCollapsed.set(false);
      languageDetection.syncText(text);
    });
  });

  const handleSourceChange = (nextText: string) => {
    if (nextText === options.sourceText()) return;
    languageDetection.syncText(nextText);
    options.onSourceTextChange(nextText);
    scheduleAutoTranslate();
    scheduleInlineLookup();
  };

  const handleSourceLanguageChange = (language: SourceLanguageId) => {
    if (language === sourceLanguage()) return;
    sourceLanguage.set(language);
    persistPreferencesState();
    scheduleAutoTranslate();
    scheduleInlineLookup();
  };

  const handleTargetLanguageChange = (language: TargetLanguageId) => {
    if (language === targetLanguage()) return;
    targetLanguage.set(language);
    persistPreferencesState();
    scheduleAutoTranslate();
    scheduleInlineLookup();
  };

  const resolveEffectiveSourceLanguage = (): LanguageId | null => {
    const src = sourceLanguage();
    if (src !== AUTO_LANGUAGE) return src;
    const detected = sourceDetection();
    return detected.status === "detected" ? detected.language : null;
  };

  const canSwapLanguages = () => {
    const effective = resolveEffectiveSourceLanguage();
    return effective !== null && effective !== targetLanguage();
  };

  const handleSwapLanguages = () => {
    const effective = resolveEffectiveSourceLanguage();
    const nextSource = targetLanguage();
    if (effective === null || effective === nextSource) return;
    batch(() => {
      sourceLanguage.set(nextSource);
      targetLanguage.set(effective);
    });
    persistPreferencesState();
    scheduleAutoTranslate();
    scheduleInlineLookup();
  };

  const handleAddPresetCard = (presetId: string) => {
    const preset = enabledPresets().find((item) => item.id === presetId);
    if (!preset) return;
    historySnapshot.set(null);
    const id = allocateCardId();
    cardRuntimes.set(id, createCardRuntime());
    cards.set([
      ...cards(),
      {
        id,
        presetId: preset.id,
        templateId: null,
        collapsed: false,
        result: { status: "idle" },
        copied: false,
        copyError: null,
        anki: idleAnki,
        backTranslation: { status: "closed" },
      },
    ]);
    persistPreferencesState();
    // The card opens expanded, so translate the current input the same way expanding does.
    if (store.status().kind === "ready" && options.sourceText().trim().length > 0) {
      void executeCard(id, "auto");
    }
  };

  // The card keeps its queries and result: reordering changes neither.
  const handleMoveCard = (cardId: string, targetIndex: number) => {
    const list = cards();
    const index = list.findIndex((item) => item.id === cardId);
    if (index === -1) return;
    const target = Math.max(0, Math.min(targetIndex, list.length - 1));
    if (target === index) return;
    const next = [...list];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    cards.set(next);
    persistPreferencesState();
  };

  const handleSelectCardPreset = (cardId: string, value: string | null) => {
    if (!value) return;
    const current = cards().find((item) => item.id === cardId);
    if (!current || current.presetId === value) return;
    if (!enabledPresets().some((item) => item.id === value)) return;

    const runtime = cardRuntimes.get(cardId);
    if (runtime) {
      cancelRuntime(runtime);
    }
    updateCard(cardId, (item) => ({
      ...item,
      presetId: value,
      templateId: null,
      copied: false,
      copyError: null,
      anki: idleAnki,
      result: { status: "idle" },
      backTranslation: { status: "closed" },
    }));
    persistPreferencesState();
  };

  const handleSelectCardTemplate = (cardId: string, value: string | null) => {
    if (!value) return;
    const current = cards().find((item) => item.id === cardId);
    if (!current) return;
    const preset = enabledPresets().find((item) => item.id === current.presetId);
    if (!preset || preset.engine.kind !== "ai") return;
    const chosen = preset.engine.templates.find((tpl) => tpl.id === value);
    if (!chosen) return;

    const nextTemplateId = chosen.id === preset.engine.defaultTemplateId ? null : chosen.id;
    const currentEffective =
      resolvePresetTemplate(preset, current.templateId)?.template.id ??
      preset.engine.defaultTemplateId;
    if (chosen.id === currentEffective) {
      return;
    }

    const runtime = cardRuntimes.get(cardId);
    if (!runtime) return;
    clearCopyTimer(runtime);
    clearBackTranslation(runtime);
    runtime.selectedQuery = null;
    batch(() => {
      updateCard(cardId, (item) => ({
        ...item,
        templateId: nextTemplateId,
        copied: false,
        copyError: null,
        anki: idleAnki,
        result: { status: "idle" },
        backTranslation: { status: "closed" },
      }));
      if (!current.collapsed) void executeCard(cardId, "auto");
    });
    persistPreferencesState();
  };

  const closeBackTranslationRuntime = (runtime: CardRuntime) => {
    const bt = runtime.backTranslation;
    if (!bt) return;
    bt.copyEpoch += 1;
    clearBackTranslationCopyTimer(bt);
    bt.copied = false;
    bt.copyError = null;
    if (bt.state.status === "loading") {
      bt.state.abort.abort();
      runtime.backTranslation = null;
      return;
    }
    if (bt.state.status === "error") {
      runtime.backTranslation = null;
      return;
    }
    bt.open = false;
  };

  const handleToggleCollapse = (cardId: string) => {
    const current = cards().find((item) => item.id === cardId);
    if (!current) return;
    const collapsed = !current.collapsed;

    if (collapsed) {
      const runtime = cardRuntimes.get(cardId);
      if (runtime) {
        clearCopyTimer(runtime);
        closeBackTranslationRuntime(runtime);
        cancelPendingQueries(runtime);
        if (
          runtime.backTranslation &&
          runtime.backTranslation.forwardQuery !== runtime.selectedQuery
        ) {
          clearBackTranslation(runtime);
        }
      }
      updateCard(cardId, (item) => ({
        ...item,
        collapsed,
        copied: false,
        copyError: null,
        result: runtime?.selectedQuery?.result ?? { status: "idle" },
        backTranslation: { status: "closed" },
      }));
    } else {
      batch(() => {
        updateCard(cardId, (item) => ({ ...item, collapsed }));
        void executeCard(cardId, "auto");
      });
    }
    persistPreferencesState();
  };

  const handleRemoveCard = (cardId: string) => {
    const runtime = cardRuntimes.get(cardId);
    if (runtime) {
      cancelRuntime(runtime);
      cardRuntimes.delete(cardId);
    }
    options.onOverlayOpenChange?.(`card-preset-${cardId}`, false);
    options.onOverlayOpenChange?.(`card-template-${cardId}`, false);
    cards.set(cards().filter((item) => item.id !== cardId));
    persistPreferencesState();
  };

  const handleClearSource = () => {
    historySnapshot.set(null);
    languageDetection.syncText("");
    options.onSourceTextChange("");
    invalidateAllCards();
    cancelInlineLookup(true);
    handleCloseDictionaryDrawer();
  };

  const handleRestoreHistory = (snapshot: HistorySnapshot) => {
    batch(() => {
      cancelInlineLookup(true);
      handleCloseDictionaryDrawer();
      invalidateAllCards();
      languageDetection.cancelPending();
      languageDetection.syncText(snapshot.sourceText);
      (options.onRestoreSourceText ?? options.onSourceTextChange)(snapshot.sourceText);
      sourceHistoryKey.update((key) => key + 1);
      sourceCollapsed.set(false);
      historySnapshot.set(snapshot);
    });
  };

  const runCopyWithFeedback = async (params: {
    text: string;
    isValid: () => boolean;
    setFeedback: (patch: { copied?: boolean; copyError?: string | null }) => void;
    clearTimer: () => void;
    setTimer: (timer: ReturnType<typeof setTimeout> | null) => void;
    errorKey: TranslationKey;
  }) => {
    params.setFeedback({ copyError: null });
    try {
      await clipboardApi.writeText(params.text);
      if (!params.isValid()) return;
      params.clearTimer();
      params.setFeedback({ copied: true, copyError: null });
      params.setTimer(
        setTimeout(() => {
          params.setTimer(null);
          if (params.isValid()) {
            params.setFeedback({ copied: false });
          }
        }, COPY_FEEDBACK_DURATION_MS),
      );
    } catch {
      if (params.isValid()) {
        params.setFeedback({ copied: false, copyError: t(params.errorKey) });
      }
    }
  };

  const handleCopyCard = (cardId: string) => {
    const card = cards().find((item) => item.id === cardId);
    const runtime = cardRuntimes.get(cardId);
    if (!card || !runtime || card.result.status !== "success") return;

    const expectedText = card.result.text;
    const expectedQuery = runtime.selectedQuery;
    void runCopyWithFeedback({
      text: expectedText,
      isValid: () => {
        if (disposed || cardRuntimes.get(cardId) !== runtime) {
          return false;
        }
        const latest = cards().find((item) => item.id === cardId);
        return (
          latest !== undefined &&
          runtime.selectedQuery === expectedQuery &&
          latest.result.status === "success" &&
          latest.result.text === expectedText
        );
      },
      setFeedback: (patch) => updateCard(cardId, (item) => ({ ...item, ...patch })),
      clearTimer: () => clearCopyTimer(runtime),
      setTimer: (timer) => {
        runtime.copyResetTimer = timer;
      },
      errorKey: "quickTranslate.error.copyFailed",
    });
  };

  const handleCopyBackTranslation = (cardId: string) => {
    const card = cards().find((item) => item.id === cardId);
    const runtime = cardRuntimes.get(cardId);
    const bt = runtime?.backTranslation;
    if (
      !card ||
      card.collapsed ||
      !runtime ||
      !bt ||
      !bt.open ||
      bt.forwardQuery !== runtime.selectedQuery ||
      bt.state.status !== "success" ||
      bt.state.text.trim().length === 0
    ) {
      return;
    }

    const expectedQuery = bt.forwardQuery;
    const expectedText = bt.state.text;
    const expectedEpoch = bt.copyEpoch;
    void runCopyWithFeedback({
      text: expectedText,
      isValid: () =>
        !disposed &&
        cardRuntimes.get(cardId) === runtime &&
        runtime.backTranslation === bt &&
        bt.open &&
        bt.copyEpoch === expectedEpoch &&
        bt.forwardQuery === runtime.selectedQuery &&
        bt.forwardQuery === expectedQuery &&
        bt.state.status === "success" &&
        bt.state.text === expectedText,
      setFeedback: (patch) => {
        if (patch.copied !== undefined) bt.copied = patch.copied;
        if (patch.copyError !== undefined) bt.copyError = patch.copyError;
        updateCard(cardId, (item) => ({
          ...item,
          backTranslation: toBackTranslationViewState(bt),
        }));
      },
      clearTimer: () => clearBackTranslationCopyTimer(bt),
      setTimer: (timer) => {
        bt.copyResetTimer = timer;
      },
      errorKey: "quickTranslate.error.copyBackTranslationFailed",
    });
  };

  const startBackTranslation = async (
    cardId: string,
    runtime: CardRuntime,
    forwardQuery: CardQuery,
    forwardResult: Extract<CardResultState, { status: "success" }>,
    preset: TranslationPreset,
  ) => {
    clearBackTranslation(runtime);
    const abort = new AbortController();
    const bt: BackTranslationRuntime = {
      forwardQuery,
      open: true,
      state: { status: "loading", abort },
      copyResetTimer: null,
      copied: false,
      copyError: null,
      copyEpoch: 0,
    };
    runtime.backTranslation = bt;
    updateCard(cardId, (item) => ({
      ...item,
      backTranslation: { status: "loading" },
    }));

    const isStillCurrent = () =>
      !disposed &&
      cardRuntimes.get(cardId) === runtime &&
      runtime.backTranslation === bt &&
      runtime.selectedQuery === forwardQuery &&
      bt.state.status === "loading" &&
      bt.state.abort === abort &&
      !abort.signal.aborted;

    const failReverse = (message: string) => {
      if (!isStillCurrent()) return;
      bt.state = { status: "error", message };
      updateCard(cardId, (item) => ({
        ...item,
        backTranslation: toBackTranslationViewState(bt),
      }));
    };

    try {
      const outcome = await runTranslate(
        {
          preset,
          sourceText: forwardResult.text,
          sourceLanguage: forwardResult.targetLanguage,
          targetLanguage: forwardResult.sourceLanguage,
          purpose: "back-translation",
        },
        { signal: abort.signal },
      );
      if (!isStillCurrent()) return;
      if (outcome.status === "success") {
        if (outcome.text.trim().length === 0) {
          failReverse(t("quickTranslate.error.emptyBackTranslation"));
          return;
        }
        bt.state = { status: "success", text: outcome.text };
        updateCard(cardId, (item) => ({
          ...item,
          backTranslation: toBackTranslationViewState(bt),
        }));
      } else if (outcome.status === "cancelled") {
        clearBackTranslation(runtime);
        updateCard(cardId, (item) => ({ ...item, backTranslation: { status: "closed" } }));
      } else {
        failReverse(outcome.error.message);
      }
    } catch (error) {
      failReverse(error instanceof Error ? error.message : t("protocol.error.networkDefault"));
    }
  };

  const handleBackTranslate = (cardId: string) => {
    const card = cards().find((item) => item.id === cardId);
    const runtime = cardRuntimes.get(cardId);
    if (!card || card.collapsed || !runtime || disposed) return;
    const forwardQuery = runtime.selectedQuery;
    if (!forwardQuery || card.result.status !== "success") return;
    if (
      card.result.text.trim().length === 0 ||
      card.result.sourceLanguage === card.result.targetLanguage
    ) {
      return;
    }

    if (runtime.backTranslation && runtime.backTranslation.forwardQuery !== forwardQuery) {
      clearBackTranslation(runtime);
    }
    const existing = runtime.backTranslation;
    if (existing && existing.forwardQuery === forwardQuery) {
      if (existing.open) {
        closeBackTranslationRuntime(runtime);
        updateCard(cardId, (item) => ({
          ...item,
          backTranslation: { status: "closed" },
        }));
        return;
      }
      if (existing.state.status === "success") {
        existing.open = true;
        updateCard(cardId, (item) => ({
          ...item,
          backTranslation: toBackTranslationViewState(existing),
        }));
        return;
      }
    }

    const preset =
      store.records().find((item) => item.id === card.presetId) ?? runtime.context?.preset;
    if (!preset) {
      const bt: BackTranslationRuntime = {
        forwardQuery,
        open: true,
        state: { status: "error", message: t("quickTranslate.noEnabledPresets") },
        copyResetTimer: null,
        copied: false,
        copyError: null,
        copyEpoch: 0,
      };
      runtime.backTranslation = bt;
      updateCard(cardId, (item) => ({
        ...item,
        backTranslation: toBackTranslationViewState(bt),
      }));
      return;
    }

    void startBackTranslation(cardId, runtime, forwardQuery, card.result, preset);
  };

  const handleCloseBackTranslation = (cardId: string) => {
    const runtime = cardRuntimes.get(cardId);
    if (!runtime || disposed) return;
    closeBackTranslationRuntime(runtime);
    updateCard(cardId, (item) => ({
      ...item,
      backTranslation: { status: "closed" },
    }));
  };

  const handleRetryBackTranslation = (cardId: string) => {
    const card = cards().find((item) => item.id === cardId);
    const runtime = cardRuntimes.get(cardId);
    if (!card || card.collapsed || !runtime || disposed) return;
    const forwardQuery = runtime.selectedQuery;
    const bt = runtime.backTranslation;
    if (
      !forwardQuery ||
      card.result.status !== "success" ||
      !bt ||
      !bt.open ||
      (bt.state.status !== "error" && bt.state.status !== "success") ||
      bt.forwardQuery !== forwardQuery
    ) {
      return;
    }
    if (
      card.result.text.trim().length === 0 ||
      card.result.sourceLanguage === card.result.targetLanguage
    ) {
      return;
    }

    const preset =
      store.records().find((item) => item.id === card.presetId) ?? runtime.context?.preset;
    if (!preset) {
      clearBackTranslationCopyTimer(bt);
      bt.copied = false;
      bt.copyError = null;
      bt.copyEpoch += 1;
      bt.state = { status: "error", message: t("quickTranslate.noEnabledPresets") };
      updateCard(cardId, (item) => ({
        ...item,
        backTranslation: toBackTranslationViewState(bt),
      }));
      return;
    }

    void startBackTranslation(cardId, runtime, forwardQuery, card.result, preset);
  };

  let ankiInFlight = false;

  const submitCollection = (input: {
    note: { sourceText: string; translatedText: string };
    isStillCurrent: () => boolean;
    applyState: (state: CardAnkiState) => void;
  }) => {
    if (ankiInFlight || !options.collectWordbook) return;
    if ((options.wordbookAvailable?.() ?? false) === false) return;
    if (
      input.note.sourceText.trim().length === 0 ||
      input.note.translatedText.trim().length === 0
    ) {
      return;
    }
    ankiInFlight = true;
    input.applyState({ status: "adding" });
    void options
      .collectWordbook({
        sourceText: input.note.sourceText,
        translatedText: input.note.translatedText,
        isCurrent: input.isStillCurrent,
      })
      .then((result) => {
        if (disposed || !input.isStillCurrent()) return;
        if (!result.ok && result.failure === "notCurrent") {
          input.applyState(idleAnki);
          return;
        }
        if (result.ok) {
          input.applyState({ status: "added" });
          return;
        }
        input.applyState({ status: "error", message: result.message });
      })
      .finally(() => {
        ankiInFlight = false;
      });
  };

  const handleAddToAnki = (cardId: string) => {
    const card = cards().find((item) => item.id === cardId);
    const runtime = cardRuntimes.get(cardId);
    if (!card || !runtime || card.result.status !== "success") return;
    const translated = card.result.text;
    const source = runtime.context?.text ?? "";
    const expectedQuery = runtime.selectedQuery;
    submitCollection({
      note: { sourceText: source, translatedText: translated },
      isStillCurrent: () => {
        const currentRuntime = cardRuntimes.get(cardId);
        const latestCard = cards().find((item) => item.id === cardId);
        return (
          currentRuntime === runtime &&
          currentRuntime.selectedQuery === expectedQuery &&
          latestCard?.result.status === "success" &&
          latestCard.result.text === translated
        );
      },
      applyState: (anki) => updateCard(cardId, (item) => ({ ...item, anki })),
    });
  };

  const handleAddDrawerDictionaryToAnki = () => {
    const current = drawerActiveSignal();
    const expectedEntry = visibleDictionaryEntry(current);
    if (!drawerOpenSignal() || !current || current.status !== "entry" || !expectedEntry) return;
    const expectedDrawerEpoch = drawerEpoch;
    const sourceId = current.selectedSourceId;
    const note = formatDictionaryAnkiNote(expectedEntry, current.query.contextSentence);
    const frameHoldsEntry = (frame: DictionaryDrawerEntryState | null) => {
      if (frame?.status !== "entry") return false;
      if (!sourceId) return visibleDictionaryEntry(frame) === expectedEntry;
      return (
        frame.compareTabs?.some((tab) => tab.key === sourceId && tab.entry === expectedEntry) ===
        true
      );
    };
    const sourceStillHasEntry = () =>
      drawerOpenSignal() &&
      drawerEpoch === expectedDrawerEpoch &&
      (frameHoldsEntry(drawerActiveSignal()) || drawerStackSignal().some(frameHoldsEntry));
    const withAnki = (
      frame: DictionaryDrawerEntryState,
      anki: CardAnkiState,
    ): DictionaryDrawerEntryState => {
      if (!frameHoldsEntry(frame) || frame.status !== "entry") return frame;
      if (sourceId && frame.compareTabs) {
        return {
          ...frame,
          compareTabs: frame.compareTabs.map((tab) =>
            tab.key === sourceId ? { ...tab, anki } : tab,
          ),
          ...(frame.selectedSourceId === sourceId ? { anki } : {}),
        };
      }
      return { ...frame, anki };
    };
    submitCollection({
      note,
      isStillCurrent: sourceStillHasEntry,
      applyState: (anki) => {
        if (!sourceStillHasEntry()) return;
        const latest = drawerActiveSignal();
        if (latest) drawerActiveSignal.set(withAnki(latest, anki));
        drawerStackSignal.set(drawerStackSignal().map((frame) => withAnki(frame, anki)));
      },
    });
  };

  const handleDismissDrawerDictionaryAnkiError = () => {
    const current = drawerActiveSignal();
    if (!current || current.status !== "entry") return;
    if (current.compareTabs && current.compareTabs.length > 0) {
      const sourceId = current.selectedSourceId;
      const selectedIndex =
        sourceId !== undefined
          ? current.compareTabs.findIndex((tab) => tab.key === sourceId)
          : (current.selectedCompareTab ?? 0);
      const index = selectedIndex >= 0 ? selectedIndex : (current.selectedCompareTab ?? 0);
      const tab = current.compareTabs[index];
      if (!tab || tab.anki?.status !== "error") return;
      drawerActiveSignal.set({
        ...current,
        compareTabs: current.compareTabs.map((item, i) =>
          i === index ? { ...item, anki: idleAnki } : item,
        ),
        ...(current.anki.status === "error" ? { anki: idleAnki } : {}),
      });
      return;
    }
    if (current.anki.status !== "error") return;
    drawerActiveSignal.set({ ...current, anki: idleAnki });
  };

  return {
    sourceText: options.sourceText,
    sourceDelivery: options.sourceDelivery ?? (() => null),
    sourceHistoryKey,
    sourceCollapsed,
    setSourceCollapsed: (collapsed) => sourceCollapsed.set(collapsed),
    sourceLanguage: () => sourceLanguage(),
    targetLanguage: () => targetLanguage(),
    sourceDetection: () => sourceDetection(),
    detectSourceLanguage: (signal?: AbortSignal) =>
      languageDetection.detect(
        options.sourceText(),
        languageDetectionPreferences.snapshot(),
        signal,
      ),
    canSwapLanguages,
    cards: () => cards(),
    historySnapshot,
    enabledPresets,
    presetItems,
    isAutoTranslate,
    presetsStatus: () => store.status(),
    prefsSaveError: () => prefsStore.saveError(),
    canAddPreset: () => store.status().kind === "ready" && enabledPresets().length > 0,
    handleSourceChange,
    handleSourceSubmit: () => {
      historySnapshot.set(null);
      executeAllCards("manual");
      void runInlineLookup(false);
    },
    handleClearSource,
    handleRestoreHistory,
    handleSourceLanguageChange,
    handleTargetLanguageChange,
    handleSwapLanguages,
    handleAddPresetCard,
    handleMoveCard,
    handleSelectCardPreset,
    handleSelectCardTemplate,
    handleToggleCollapse,
    handleRemoveCard,
    handleRetryCard: (cardId: string) => void executeCard(cardId, "manual"),
    handleCopyCard,
    ankiEnabled: () => options.wordbookAvailable?.() ?? false,
    ankiDestination: () => options.wordbookDestination?.() ?? null,
    handleAddToAnki,
    handleAddDrawerDictionaryToAnki,
    handleDismissDrawerDictionaryAnkiError,
    handleBackTranslate,
    handleCloseBackTranslation,
    handleRetryBackTranslation,
    handleCopyBackTranslation,
    sourceDictionary: () => inlineDictionary(),
    handleOpenSourceDictionary,
    dictionaryDrawer: () => ({
      open: drawerOpenSignal(),
      canGoBack: drawerStackSignal().length > 0,
      active: drawerActiveSignal(),
    }),
    handleLookupSelection,
    handleLookupBack,
    handleFollowDictionaryLink,
    handleSelectDictionarySource,
    handleRetryDictionaryDrawer,
    handlePromoteDictionaryTerm,
    handleCloseDictionaryDrawer,
    retryLoadPresets: () => void store.load(),
    notifyOverlayOpenChange: (menuId: string, open: boolean) =>
      options.onOverlayOpenChange?.(menuId, open),
  };
}
