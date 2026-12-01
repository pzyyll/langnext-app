import { effect, platform, Scroll, signal, Text, View, WebView, type ViewRef } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { t } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import { Skeleton } from "../../components/ui/skeleton";
import type { LanguageId } from "../../framework/languages";
import type { DictionaryEntry, DictionaryFullEntryReference } from "../../integrations/dictionary";
import { AnkiAddButton, AnkiStatusText, type CardAnkiState } from "./anki-control";
import { DictionaryEntryView } from "./dictionary-entry";
import { resolveFullEntryAvailability } from "./dictionary-full-entry-policy";
import {
  DictionaryFullEntry,
  dictionaryEntryTheme,
  type DictionaryFullEntryFallback,
} from "./dictionary-full-entry";
import type {
  QuickTranslateSelectionMenu,
  QuickTranslateSelectionRegion,
  TextSelectionEventPayload,
} from "./selection-types";
import { SpeakerButton } from "./speaker-button";
import type { QuickSpeechCoordinator } from "./speech";
import {
  BOTTOM_RESIZE_HANDLE_HEIGHT,
  MIN_DICTIONARY_DRAWER_HEIGHT,
  resolveDrawerNaturalHeight,
} from "./split-layout";

const INITIAL_DRAWER_TOP_HEIGHT = 34;
const INITIAL_DRAWER_BODY_HEIGHT = 54;
const DRAWER_TOP_BORDER_HEIGHT = 1;

export interface DictionaryDrawerQuery {
  term: string;
  contextSentence?: string;
  sourceLanguage?: LanguageId | "auto";
  explanationLanguage: string;
  region: QuickTranslateSelectionRegion | "drawer";
}

export type DictionaryDrawerEntryState =
  | { status: "loading"; query: DictionaryDrawerQuery }
  | {
      status: "entry";
      query: DictionaryDrawerQuery;
      entry: DictionaryEntry;
      /** Every dictionary that matched. Absent means just `entry`. */
      entries?: DictionaryEntry[];
      anki: CardAnkiState;
    }
  | { status: "not_found"; query: DictionaryDrawerQuery }
  | { status: "error"; query: DictionaryDrawerQuery; message: string };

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
  onDrillDown: (term: string) => void;
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
  onLayoutHeight?: (height: number) => void;
  streamOverflowing?: boolean;
  ankiEnabled?: boolean;
  onAddToAnki?: () => void;
  /** Show the dictionary's sanitized HTML/CSS entry instead of the summary when possible. */
  preferHtmlEntry?: boolean;
}

function dictionaryTitle(entry: DictionaryEntry): string {
  const title = entry.fullEntry?.title?.trim() ?? "";
  return title === "" ? t("dictionary.untitled") : title;
}

function DictionaryTabStrip(props: {
  entries: DictionaryEntry[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const count = props.entries.length;
  const index = count === 0 ? 0 : Math.min(Math.max(props.selected, 0), count - 1);
  return (
    <Tabs
      accessibilityLabel={t("dictionary.sources")}
      class="flex-row flex-wrap items-end gap-3"
      indicatorClass="bottom-0 h-0.5 bg-brand"
    >
      {props.entries.map((item, tabIndex) => {
        const title = dictionaryTitle(item);
        const chosen = tabIndex === index;
        return (
          <Tab
            testID={
              tabIndex === 0
                ? "quick-translate-dictionary-drawer-source"
                : `quick-translate-dictionary-drawer-source-${tabIndex}`
            }
            selected={chosen}
            onPress={() => props.onSelect(tabIndex)}
            class="pb-1"
          >
            <Button
              variant="ghost"
              size="xs"
              class="h-auto rounded-md px-1"
              accessibilityLabel={title}
              onPress={() => props.onSelect(tabIndex)}
            >
              <Text
                class={
                  chosen ? "text-sm font-medium text-foreground" : "text-sm text-muted-foreground"
                }
              >
                {title}
              </Text>
            </Button>
          </Tab>
        );
      })}
    </Tabs>
  );
}

function DictionaryHitTabs(props: {
  entries: DictionaryEntry[];
  selected: number;
  contextSentence: string | undefined;
  onDrillDown: (term: string) => void;
  onFallback: (reason: DictionaryFullEntryFallback) => void;
  onClose: () => void;
}) {
  const count = props.entries.length;
  const index = count === 0 ? 0 : Math.min(Math.max(props.selected, 0), count - 1);
  const entry = props.entries[index];
  return (
    <View class="gap-2">
      <If when={count === 1 && (entry?.fullEntry?.title ?? "") !== ""}>
        <Text
          testID="quick-translate-dictionary-drawer-source"
          class="truncate text-xs text-muted-foreground"
        >
          {entry?.fullEntry?.title ?? ""}
        </Text>
      </If>
      <If when={entry?.fullEntry !== undefined}>
        <DictionaryFullEntry
          reference={entry!.fullEntry!}
          readOnly
          theme={dictionaryEntryTheme("drawer")}
          onFallback={props.onFallback}
          onClose={props.onClose}
        />
      </If>
      <If when={entry !== undefined && entry.fullEntry === undefined}>
        <DictionaryEntryView
          testIdPrefix="quick-translate-dictionary-drawer"
          entry={entry!}
          contextSentence={props.contextSentence}
          onLookupSynonym={props.onDrillDown}
        />
      </If>
    </View>
  );
}

/** Non-modal docked lexical dictionary drawer mounted between the translation scroll view and footer. */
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
  const displayTerm = () => entryState()?.entry.term ?? active()?.query.term ?? "";
  const topSectionHeight = signal(INITIAL_DRAWER_TOP_HEIGHT);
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
  const interactiveFullEntry = () => isFullEntry() && !fullEntryReadOnly();
  // Read-only HTML still describes the same lookup, so speak, Anki, and history stay.
  const keepsDrawerActions = () => !isFullEntry() || fullEntryReadOnly();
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
    fullEntryFallback.set(reason);
    requestAnimationFrame(() => fullEntryOpener?.focus());
  };

  // A local hit opens its sanitized HTML/CSS entry read-only. If WebView is not
  // available, the structured summary stays in place.
  effect(() => {
    const current = active();
    const reference = current?.status === "entry" ? current.entry.fullEntry : null;
    const key =
      current === null
        ? ""
        : `${current.status}\u0000${current.query.term}\u0000${reference?.dictionary ?? ""}\u0000${reference?.term ?? ""}`;
    if (key === summaryKey) return;
    summaryKey = key;
    autoEntryRevision++;
    fullEntryReadOnly.set(false);
    fullEntryContentHeight.set(null);
    htmlList.set(false);
    dictionaryTab.set(0);
    if (fullEntry() !== null) fullEntry.set(null);
    fullEntryFallback.set(null);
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
      if (!fullEntryOffered()) {
        htmlList.set(true);
        return;
      }
      fullEntryReadOnly.set(false);
      fullEntryContentHeight.set(null);
      fullEntry.set(reference);
    });
  });

  effect(() => {
    if (props.state.open) return;
    summaryKey = "";
    autoEntryRevision++;
    fullEntryReadOnly.set(false);
    htmlList.set(false);
    dictionaryTab.set(0);
    if (fullEntry() !== null) fullEntry.set(null);
    fullEntryFallback.set(null);
  });

  effect(() => {
    const current = active();
    if (!props.state.open || current === null) {
      hasResolvedOpenEntry = false;
      topSectionHeight.set(INITIAL_DRAWER_TOP_HEIGHT);
      bodyContentHeight.set(INITIAL_DRAWER_BODY_HEIGHT);
      fullEntryContentHeight.set(null);
      props.onLayoutHeight?.(MIN_DICTIONARY_DRAWER_HEIGHT);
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
      controlsHeight: topSectionHeight() + BOTTOM_RESIZE_HANDLE_HEIGHT + DRAWER_TOP_BORDER_HEIGHT,
    });
    props.onLayoutHeight?.(natural);
  });

  return (
    <If when={props.state.open && active() !== null}>
      <View
        testID="quick-translate-dictionary-drawer"
        class={
          props.streamOverflowing
            ? "min-h-0 flex-1 border-t border-ring/35 bg-surface-subtle"
            : "min-h-0 flex-1 border-t border-border bg-surface-subtle"
        }
      >
        <View class="shrink-0" onLayout={({ bounds }) => topSectionHeight.set(bounds.size.height)}>
          <View
            testID="quick-translate-dictionary-drawer-header"
            class="flex-row items-center justify-between gap-2 px-4 pt-2 pb-1"
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
              <If when={props.state.canGoBack && keepsDrawerActions()}>
                <Button
                  testID="quick-translate-dictionary-drawer-back"
                  variant="ghost"
                  size="icon-xs"
                  accessibilityLabel={t("dictionary.back")}
                  tooltip={t("dictionary.back")}
                  onPress={props.onBack}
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
              <If when={entryState() !== null && keepsDrawerActions()}>
                <SpeakerButton
                  testID="quick-translate-dictionary-drawer-speak"
                  control={props.speech.control("drawer-dictionary")}
                  onPress={() => props.speech.toggle("drawer-dictionary")}
                />
              </If>
            </View>

            <View class="shrink-0 flex-row items-center gap-0.5">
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
                  entryState() !== null &&
                  keepsDrawerActions(),
                )}
              >
                <AnkiAddButton
                  testID="quick-translate-dictionary-drawer-add-anki"
                  anki={entryState()!.anki}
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

          <If
            when={
              entryState() !== null && entryState()!.anki.status === "error" && keepsDrawerActions()
            }
          >
            <AnkiStatusText
              testID="quick-translate-dictionary-drawer-anki-status"
              anki={entryState()!.anki}
              class="px-4 pt-1.5"
            />
          </If>

          <If when={props.speech.drawerDictionaryError() !== null}>
            <Text
              testID="quick-translate-dictionary-drawer-speak-error"
              role="alert"
              class="px-4 pt-1.5 text-xs text-destructive"
            >
              {props.speech.drawerDictionaryError() ?? ""}
            </Text>
          </If>
          <If when={htmlList() && listedEntries().length > 1}>
            <View class="px-4 pt-1">
              <DictionaryTabStrip
                entries={listedEntries()}
                selected={dictionaryTab()}
                onSelect={(index) => dictionaryTab.set(index)}
              />
            </View>
          </If>
        </View>

        <View class="min-h-0 flex-1">
          <If when={interactiveFullEntry()}>
            <DictionaryFullEntry
              reference={fullEntry()!}
              theme={dictionaryEntryTheme()}
              onContentHeight={(height) => {
                if (interactiveFullEntry()) fullEntryContentHeight.set(height);
              }}
              onFallback={fallbackFullEntry}
              onClose={closeFullEntry}
            />
          </If>

          <If when={!interactiveFullEntry()}>
            <Scroll class="min-h-0 flex-1">
              <View
                class="shrink-0 px-4 pt-1 pb-2.5"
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

                <If when={htmlList()}>
                  <DictionaryHitTabs
                    entries={listedEntries()}
                    selected={dictionaryTab()}
                    contextSentence={entryState()?.query.contextSentence}
                    onDrillDown={props.onDrillDown}
                    onFallback={fallbackFullEntry}
                    onClose={closeFullEntry}
                  />
                </If>

                <If when={entryState() !== null && !isFullEntry() && !htmlList()}>
                  <DictionaryEntryView
                    testIdPrefix="quick-translate-dictionary-drawer"
                    entry={entryState()!.entry}
                    contextSentence={entryState()!.query.contextSentence}
                    onLookupSynonym={props.onDrillDown}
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
                </If>
              </View>
            </Scroll>
          </If>
        </View>
      </View>
    </If>
  );
}
