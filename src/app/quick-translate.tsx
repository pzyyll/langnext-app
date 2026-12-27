import {
  cleanup,
  Clipboard,
  computed,
  effect,
  keymap as appKeymap,
  platform,
  reduceMotion,
  signal,
  token,
  View,
  type Size,
  type ViewRef,
} from "nsh";
import { Application, currentWindow, GlobalShortcut, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { motion } from "../components/motion";
import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import { toast } from "../components/ui/toast";
import { beginHistoryAction } from "../features/quick-translate/history";
import { QuickTranslateHistoryMenu } from "../features/quick-translate/history-menu";
import { QuickTranslateLanguageBar } from "../features/quick-translate/language-menu";
import { DockedDictionaryDrawer } from "../features/quick-translate/dictionary-drawer";
import { QuickTranslateFooter, QuickTranslatePopup } from "../features/quick-translate/popup";
import { createDictionarySelectionCoordinator } from "../features/quick-translate/selection-coordinator";
import { createQuickSpeechCoordinator } from "../features/quick-translate/speech";
import {
  MAX_DICTIONARY_ASIDE_HEIGHT,
  MAX_DICTIONARY_ASIDE_WIDTH,
  MIN_DICTIONARY_ASIDE_HEIGHT,
  MIN_DICTIONARY_ASIDE_WIDTH,
  MIN_STREAM_PANEL_WIDTH,
  QuickTranslateSplitLayout,
  resolveAsideFitHeight,
  resolveEffectiveAsideWidth,
} from "../features/quick-translate/split-layout";
import {
  autoTranslatePreference,
  doubleCopyEnabled,
  markdownEnabledPreference,
  registerDoubleCopyRuntime,
  saveQuickTranslatePopupState,
} from "../features/quick-translate/preferences";
import {
  createQuickTranslateSession,
  type QuickTranslateSession,
} from "../features/quick-translate/session";
import { appFontStyle } from "../features/settings/font";
import {
  sentenceAlignmentEnabled,
  sentenceAlignmentChoice,
  ensureSentenceAlignmentModel,
  releaseSentenceAlignmentModel,
  sentenceAlignmentModelReady,
} from "../features/settings/quick-translate";
import { selectionCopyEnabled } from "../features/settings/selection-copy";
import {
  createTranslationShortcutSetting,
  defaultTranslationShortcut,
  formatShortcut,
  translationShortcutAvailable,
  type TranslationShortcutBinding,
  type TranslationShortcutId,
  type TranslationShortcutRegistration,
  type TranslationShortcutSettings,
} from "../features/settings/shortcuts";
import { canCaptureScreen, ScreenCapture } from "../platform/screen-capture";
import { canReadSelectionText, createSelectionTextPort } from "../platform/selection-text";
import { canMonitorPointerPress, type DoubleCopyBinding } from "../platform/quick-translate";
import {
  nativeDoubleCopyBinding,
  nativePointerPressBinding,
  readCursorAnchor,
} from "../platform/quick-translate-native";
import { logLevel } from "../services/log";
import { collectWordbookEntry } from "../features/wordbook/collect";
import { wordbookDestinations } from "../features/wordbook/destinations";
import {
  createQuickTranslateController as createPureQuickTranslateController,
  POPUP_MIN_SIZE,
  QUICK_TRANSLATE_WINDOW_ID,
  type QuickTranslateController,
  type QuickTranslateControllerOptions,
} from "./quick-translate-controller";

export {
  QUICK_TRANSLATE_WINDOW_ID,
  type QuickTranslateController,
  type QuickTranslateControllerOptions,
};

export function createQuickTranslateController(
  options: QuickTranslateControllerOptions = {},
): QuickTranslateController {
  return createPureQuickTranslateController({
    readCursorAnchor,
    readClipboardText: () => Clipboard.readText(),
    isDoubleCopyActive: doubleCopyEnabled,
    onPointerPress: canMonitorPointerPress(platform.os)
      ? nativePointerPressBinding.onPointerPress
      : () => () => {},
    autoTranslate: autoTranslatePreference,
    onToggleAutoTranslate: () => {
      void saveQuickTranslatePopupState({ autoTranslate: !autoTranslatePreference() });
    },
    captureRegion: ScreenCapture.capture,
    captureOverlayTheme: () => ({
      accentColor: token("accent"),
      textColor: token("foreground"),
      backdropColor: token("background"),
    }),
    selectionText: canReadSelectionText(platform.os)
      ? createSelectionTextPort(selectionCopyEnabled)
      : undefined,
    onClosed: () => {
      void releaseSentenceAlignmentModel();
    },
    ...options,
  });
}

/** Registers the translation shortcuts the platform can run, and releases them with the shell. */
export function registerTranslationShortcuts(
  controller: QuickTranslateController,
  binding: TranslationShortcutBinding = GlobalShortcut,
  currentOs: string = platform.os,
): TranslationShortcutRegistration | undefined {
  // A shortcut without its action would swallow the chord and do nothing.
  const actions: [TranslationShortcutId, () => void][] = [];
  if (translationShortcutAvailable("quick-translate", currentOs)) {
    actions.push(["quick-translate", controller.open]);
  }
  if (translationShortcutAvailable("screenshot-translate", currentOs)) {
    actions.push(["screenshot-translate", () => void controller.startOcr()]);
  }
  if (translationShortcutAvailable("selection-translate", currentOs)) {
    actions.push(["selection-translate", () => void controller.activateSelectionTranslate()]);
  }
  if (actions.length === 0) return undefined;

  const claimed = new Set<string>();
  const isRecordingInForeground = (): boolean =>
    Window.get("main")?.state()?.focused === true &&
    Object.values(settings).some((setting) => setting.recording());
  const createSetting = (id: TranslationShortcutId, onPress: () => void) =>
    createTranslationShortcutSetting(
      id,
      defaultTranslationShortcut(id, currentOs),
      binding,
      onPress,
      isRecordingInForeground,
      claimed,
    );
  const settings: TranslationShortcutSettings = {};
  for (const [id, onPress] of actions) settings[id] = createSetting(id, onPress);
  const entries = Object.values(settings);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    stopQuitListener();
    for (const setting of entries) setting.dispose();
  };

  const stopQuitListener = Application.on("quit", release);
  cleanup(release);

  // In case a saved chord matches another action's new default, each start claims its chord
  // before awaiting native registration, so the first one keeps it.
  void Promise.all(entries.map((setting) => setting.load())).then(() => {
    for (const [id, setting] of entries.entries()) {
      void setting.start().then(() => {
        if (id !== 0) return;
        const chord = setting.shortcut();
        if (!released && chord !== null && setting.unavailable()) {
          toast.warning(
            t("quickTranslate.shortcutUnavailable", { shortcut: formatShortcut(chord, currentOs) }),
          );
        }
      });
    }
  });

  return { settings, isRecordingInForeground };
}

/** Coordinates the Windows Raw Input double-copy listener with persisted opt-in preferences. */
export function registerQuickTranslateDoubleCopy(
  controller: QuickTranslateController,
  binding: DoubleCopyBinding = nativeDoubleCopyBinding,
  currentOs: string = platform.os,
  ignoreActivation: () => boolean = () => false,
): () => void {
  const stopRuntime = registerDoubleCopyRuntime({
    os: currentOs,
    start: () =>
      binding.onDoubleCopy((event) => {
        if (!ignoreActivation()) void controller.activateDoubleCopy(event);
      }),
    onStartupError: (message) => toast.error(message),
  });

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    stopQuitListener();
    stopRuntime();
  };

  const stopQuitListener = Application.on("quit", release);
  cleanup(release);
  return release;
}

/** Left + right and top + bottom border widths (1 pt each) of the rounded frameless root container. */
const ROOT_BORDER_WIDTH = 2;
const ROOT_BORDER_HEIGHT = 2;
/** Allows the borders and the split panes to round separately to device pixels. */
const SPLIT_WIDTH_TOLERANCE = 2;

/** Renders the popup contents and measures them for window height fitting. */
function QuickTranslateWindowBody(props: {
  controller: QuickTranslateController;
  session: QuickTranslateSession;
}) {
  const session = props.session;
  const win = currentWindow();
  // Hot reload can rerun bindings after NSH unregisters the window.
  const caption = computed(() => win.titleBar());
  // NSH 0.7 can retain a closed window's effects after its replacement opens.
  const isCurrentWindow = computed(() => props.controller.attachedWindow() === win);
  const headerHeight = signal(0);
  const contentSize = signal<Size>({ width: 0, height: 0 });
  const windowContentWidth = computed(() => win.state()?.contentBounds.size.width ?? 0);
  const widthFitPending = computed(() => props.controller.widthFitPending());
  const naturalDrawerHeight = signal(MIN_DICTIONARY_ASIDE_HEIGHT);
  const preferredAsideWidth = signal<number | null>(null);
  const footerHeight = signal(0);
  const scrollRevision = signal(0);
  const headerOverlays = signal<Readonly<Record<string, boolean>>>({});
  const setHeaderOverlay = (menuId: string, open: boolean) => {
    const next = { ...headerOverlays() };
    if (open) next[menuId] = true;
    else delete next[menuId];
    headerOverlays.set(next);
    session.notifyOverlayOpenChange(menuId, open);
  };
  const alignmentChoice = computed(sentenceAlignmentChoice);
  const alignmentReady = computed(sentenceAlignmentModelReady);
  const windowVisible = () => props.controller.isOpen() && win.state()?.visible !== false;
  const playbackAllowed = () =>
    props.controller.isOpen() && props.controller.attachedWindow()?.state()?.visible === true;
  const speech = createQuickSpeechCoordinator({
    session,
    playbackAllowed,
  });
  const selection = createDictionarySelectionCoordinator({ session });
  const isDrawerOpen = computed(() => {
    const drawer = session.dictionaryDrawer();
    return drawer.open && drawer.active !== null;
  });
  const screenMaxAsideHeight = () => {
    const workHeight = win.state()?.display?.visibleBounds.size.height;
    if (!workHeight) return MAX_DICTIONARY_ASIDE_HEIGHT;
    return Math.max(
      MIN_DICTIONARY_ASIDE_HEIGHT,
      Math.min(
        MAX_DICTIONARY_ASIDE_HEIGHT,
        Math.floor(workHeight - headerHeight() - ROOT_BORDER_HEIGHT),
      ),
    );
  };
  const screenMaxAsideWidth = () => {
    const workWidth = win.state()?.display?.visibleBounds.size.width;
    if (!workWidth) return MAX_DICTIONARY_ASIDE_WIDTH;
    return Math.max(
      MIN_DICTIONARY_ASIDE_WIDTH,
      Math.min(
        MAX_DICTIONARY_ASIDE_WIDTH,
        Math.floor(workWidth - MIN_STREAM_PANEL_WIDTH - ROOT_BORDER_WIDTH),
      ),
    );
  };
  const asideWidthBounds = computed(() =>
    resolveEffectiveAsideWidth({
      preferredWidth: preferredAsideWidth(),
      screenMaxWidth: screenMaxAsideWidth(),
    }),
  );
  const asideFitHeight = computed(() =>
    isDrawerOpen()
      ? resolveAsideFitHeight({
          naturalHeight: naturalDrawerHeight(),
          screenMaxHeight: screenMaxAsideHeight(),
        })
      : 0,
  );
  let lastScrollOffset = { x: 0, y: 0 };
  type DrawerPhase = "closed" | "widening" | "opening" | "open" | "closing" | "narrowing";
  const drawerPhase = signal<DrawerPhase>("closed");
  const drawerMounted = computed(() => ["opening", "open", "closing"].includes(drawerPhase()));
  const surfaceWidth = signal<number | undefined>(undefined);
  let baseContentWidth = props.controller.openingSize().width;
  let baseStreamWidth = baseContentWidth - ROOT_BORDER_WIDTH;
  // Closing cancels the lookup immediately. Keep its last view until it slides out.
  let lastDrawer = session.dictionaryDrawer();
  const displayedDrawer = computed(() => {
    const current = session.dictionaryDrawer();
    if (current.open && current.active) lastDrawer = current;
    return lastDrawer;
  });
  let fitId = 0;
  const markdownActionLabel = () =>
    t(markdownEnabledPreference() ? "quickTranslate.showPlainText" : "quickTranslate.showMarkdown");
  const ocrRecognizing = () => props.controller.ocrState().phase === "recognizing";
  const ocrAction = signal<ViewRef | null>(null);
  const sourceComposing = signal(false);
  let handledOcrFocusSeq = props.controller.ocrFocusSeq();
  // On Windows the first layout can arrive before the native window state.
  const readyToFit = computed(() => {
    const state = win.state();
    return props.controller.isOpen() && state?.visible === true && state.mode === "normal";
  });

  // On Windows, show without activation, then focus the popup on each open and restore
  // focus to the source editor when reopening a kept-alive window.
  let handledOpenSeq = 0;
  effect(() => {
    const seq = props.controller.openSeq();
    if (!props.controller.isOpen() || !win.state()?.visible || seq === handledOpenSeq) return;
    handledOpenSeq = seq;
    if (platform.os === "windows") win.focus();
    if (seq > 1) props.controller.focusSourceEditor();
  });

  const windowEscapeActive = () =>
    props.controller.isOpen() &&
    !props.controller.hasOpenOverlay() &&
    !props.controller.dismissalSuspended() &&
    !sourceComposing();

  effect(() => {
    if (!windowEscapeActive()) return;
    return appKeymap.bind(
      {
        escape: () => props.controller.close(),
      },
      { when: "always", overFocused: true, scope: "window" },
    );
  });

  // A cancelled or failed selection puts the caret back on the action that started it.
  effect(() => {
    const seq = props.controller.ocrFocusSeq();
    if (seq === handledOcrFocusSeq) return;
    handledOcrFocusSeq = seq;
    ocrAction()?.focus();
  });

  effect(() => {
    if (!isCurrentWindow() || logLevel() !== "info") return;
    props.controller.traceHeightFit("content-state", {
      markdown: markdownEnabledPreference(),
      cards: session.cards().map(({ collapsed, result, backTranslation }) => ({
        collapsed,
        result: result.status,
        resultLength: "text" in result ? (result.text?.length ?? 0) : 0,
        backTranslation: backTranslation.status,
      })),
    });
  });

  // Resize the native window once. Only the rounded surface reveals the drawer;
  // the split underneath always lays out at its final width.
  effect(() => {
    if (!isCurrentWindow() || !readyToFit()) return;
    const open = isDrawerOpen();
    const phase = drawerPhase();
    if (phase === (open ? "open" : "closed")) return;
    const width = windowContentWidth();
    if (width <= 0 || widthFitPending()) return;
    const instant = reduceMotion();
    let frame = requestAnimationFrame((start) => {
      if (open && (phase === "closed" || phase === "narrowing")) {
        baseContentWidth = width;
        // At fractional DPI the two painted borders need not take two layout points.
        baseStreamWidth = contentSize().width || width - ROOT_BORDER_WIDTH;
        surfaceWidth.set(width);
        drawerPhase.set("widening");
        props.controller.fitContentWidth(win, width + asideWidthBounds().width, ++fitId);
        return;
      }
      if (!open && phase === "narrowing") {
        surfaceWidth.set(undefined);
        drawerPhase.set("closed");
        return;
      }
      const moving = open ? "opening" : "closing";
      if (phase !== moving && !(phase === "widening" && !open)) {
        drawerPhase.set(moving);
        return;
      }
      const from = surfaceWidth() ?? width;
      const to = open ? width : baseContentWidth;
      const tick = (now: number) => {
        const progress =
          instant || from === to ? 1 : Math.min(1, (now - start) / motion.dictionaryDrawerMs);
        if (progress < 1) {
          surfaceWidth.set(to + (from - to) * (1 - progress) ** 3);
          frame = requestAnimationFrame(tick);
          return;
        }
        surfaceWidth.set(open ? undefined : to);
        drawerPhase.set(open ? "open" : "narrowing");
        if (!open) props.controller.fitContentWidth(win, to, ++fitId);
      };
      frame = requestAnimationFrame(tick);
    });
    cleanup(() => cancelAnimationFrame(frame));
  });

  effect(() => {
    if (!isCurrentWindow()) return;
    const header = headerHeight();
    const content = contentSize();
    const drawerOpen = isDrawerOpen();
    const asideHeight = asideFitHeight();
    const footer = footerHeight();
    const ready = readyToFit();
    if (!ready || header <= 0 || content.height <= 0 || footer <= 0) {
      props.controller.traceHeightFit("fit-waiting", { ready, header, content, footer });
      return;
    }
    if (drawerPhase() !== (drawerOpen ? "open" : "closed") || widthFitPending()) return;
    const streamWidth =
      windowContentWidth() - ROOT_BORDER_WIDTH - (drawerOpen ? asideWidthBounds().width : 0);
    if (Math.abs(streamWidth - content.width) > SPLIT_WIDTH_TOLERANCE) return;

    const id = ++fitId;
    // Coalesce layout events and resize outside the native layout pass.
    let pending = true;
    const frame = requestAnimationFrame(() => {
      pending = false;
      const height = header + Math.max(content.height + footer, asideHeight) + ROOT_BORDER_HEIGHT;
      props.controller.traceHeightFit("fit-measured", {
        fitId: id,
        header,
        content,
        asideHeight,
        footer,
        height,
      });
      props.controller.fitContentHeight(win, height, id);
    });
    cleanup(() => {
      cancelAnimationFrame(frame);
      if (pending) props.controller.traceHeightFit("fit-cancelled", { fitId: id });
    });
  });

  return (
    <View
      testID="quick-translate-surface"
      class="flex-1 overflow-hidden rounded-2xl border border-border bg-background text-foreground"
      // Clip the full-width split to the animated surface, not the native window.
      style={{ ...appFontStyle(), width: surfaceWidth() }}
    >
      <View
        testID="quick-translate-header"
        onLayout={({ bounds }) => headerHeight.set(bounds.size.height)}
        desktop={{ windowDrag: true }}
        class="shrink-0 flex-row items-center justify-between gap-1 border-b border-border/50 bg-background"
        // Native caption insets leave room for system buttons; 16 pt matches the px-4 body spine, 12 pt aligns the trailing size-7 icon glyph.
        style={{
          height: Math.max(44, caption().height),
          paddingLeft: caption().left + 16,
          paddingRight: caption().right + 12,
        }}
      >
        <View desktop={{ windowDrag: false }} class="min-w-0 shrink flex-row items-center">
          <QuickTranslateLanguageBar
            sourceLanguage={session.sourceLanguage()}
            targetLanguage={session.targetLanguage()}
            sourceDetection={session.sourceDetection()}
            canSwap={session.canSwapLanguages()}
            onSelectSourceLanguage={(language) => session.handleSourceLanguageChange(language)}
            onSelectTargetLanguage={(language) => session.handleTargetLanguageChange(language)}
            onSwapLanguages={() => session.handleSwapLanguages()}
            onSourceOpenChange={(open) => setHeaderOverlay("source-language", open)}
            onTargetOpenChange={(open) => setHeaderOverlay("target-language", open)}
            windowVisible={windowVisible}
          />
        </View>
        <View desktop={{ windowDrag: false }} class="shrink-0 flex-row items-center gap-0.5">
          <Button
            testID="quick-translate-auto-toggle"
            variant="brand-ghost"
            size="icon-sm"
            selected={props.controller.autoTranslate()}
            tooltip={
              props.controller.autoTranslate()
                ? t("quickTranslate.disableAutoTranslate")
                : t("quickTranslate.enableAutoTranslate")
            }
            accessibilityLabel={
              props.controller.autoTranslate()
                ? t("quickTranslate.disableAutoTranslate")
                : t("quickTranslate.enableAutoTranslate")
            }
            onPress={() => props.controller.toggleAutoTranslate()}
          >
            <Icon
              name={props.controller.autoTranslate() ? "mdi:flash" : "mdi:flash-outline"}
              tone={props.controller.autoTranslate() ? "brand" : "muted-foreground"}
              class="size-3.5"
            />
          </Button>
          <Button
            testID="quick-translate-markdown-toggle"
            variant="brand-ghost"
            size="icon-sm"
            selected={markdownEnabledPreference()}
            tooltip={markdownActionLabel()}
            accessibilityLabel={markdownActionLabel()}
            onPress={() =>
              void saveQuickTranslatePopupState({ markdownEnabled: !markdownEnabledPreference() })
            }
          >
            <Icon
              name={
                markdownEnabledPreference()
                  ? "mdi:language-markdown"
                  : "mdi:language-markdown-outline"
              }
              tone={markdownEnabledPreference() ? "brand" : "muted-foreground"}
              class="size-3.5"
            />
          </Button>
          <If when={canCaptureScreen(platform.os)}>
            <Button
              testID="quick-translate-ocr"
              variant="brand-ghost"
              size="icon-sm"
              selected={ocrRecognizing()}
              tooltip={t("quickTranslate.ocr")}
              accessibilityLabel={t("quickTranslate.ocr")}
              disabled={props.controller.dismissalSuspended()}
              onPress={() => void props.controller.startOcr()}
              ref={(node) => ocrAction.set(node)}
            >
              <Icon
                name="mdi:ocr"
                tone={ocrRecognizing() ? "brand" : "muted-foreground"}
                class="size-3.5"
              />
            </Button>
          </If>
          <QuickTranslateHistoryMenu
            available={props.controller.isOpen() && !props.controller.dismissalSuspended()}
            draftRevision={props.controller.draftRevision}
            onOpenChange={(open) => setHeaderOverlay("history", open)}
            onRestore={session.handleRestoreHistory}
            onFocusSource={props.controller.focusSourceInput}
          />
          <Button
            testID="quick-translate-pin"
            variant="brand-ghost"
            size="icon-sm"
            selected={props.controller.isPinned()}
            tooltip={
              props.controller.isPinned() ? t("quickTranslate.unpin") : t("quickTranslate.pin")
            }
            accessibilityLabel={
              props.controller.isPinned() ? t("quickTranslate.unpin") : t("quickTranslate.pin")
            }
            onPress={() => props.controller.togglePinned()}
          >
            <Icon
              name={props.controller.isPinned() ? "mdi:pin" : "mdi:pin-outline"}
              tone={props.controller.isPinned() ? "brand" : "muted-foreground"}
              class="size-3.5"
            />
          </Button>
          <If when={caption().right === 0}>
            <View class="mx-0.5 h-3.5 w-px bg-border" />
            <Button
              testID="quick-translate-close"
              variant="destructive-ghost"
              size="icon-sm"
              tooltip={t("quickTranslate.close")}
              accessibilityLabel={t("quickTranslate.close")}
              onPress={() => props.controller.close()}
            >
              <Icon name="mdi:close" tone="muted-foreground" class="size-3.5" />
            </Button>
          </If>
        </View>
      </View>
      <QuickTranslateSplitLayout
        scrollTestID="quick-translate-scroll"
        onScroll={({ offset }) => {
          if (offset.x === lastScrollOffset.x && offset.y === lastScrollOffset.y) return;
          lastScrollOffset = offset;
          scrollRevision.update((revision) => revision + 1);
        }}
        onContentLayout={(bounds) => {
          if (!isCurrentWindow()) return;
          props.controller.traceHeightFit("content-layout", { size: bounds.size });
          contentSize.set(bounds.size);
        }}
        content={
          <QuickTranslatePopup
            session={session}
            markdownEnabled={markdownEnabledPreference()}
            ocrState={props.controller.ocrState}
            selectionFeedback={props.controller.selectionFeedback}
            onScreenshotTranslate={
              canCaptureScreen(platform.os) && props.controller.canStartOcr()
                ? () => void props.controller.startOcr()
                : undefined
            }
            onPasteImage={(png) => {
              void props.controller.recognizePastedImage(png);
            }}
            playbackAllowed={playbackAllowed}
            windowVisible={windowVisible}
            scrollRevision={() => scrollRevision()}
            sentenceAlignmentEnabled={sentenceAlignmentEnabled}
            sentenceAlignmentChoice={alignmentChoice}
            semanticModelReady={alignmentReady}
            onAttachSourceInput={(node) => props.controller.attachSourceInput(node)}
            speech={speech}
            selection={selection}
            externalOverlayOpen={() => Object.values(headerOverlays()).some(Boolean)}
            windowEscapeHandled={windowEscapeActive}
            onSourceCompositionChange={(composing) => sourceComposing.set(composing)}
          />
        }
        drawerOpen={drawerMounted()}
        layoutWidth={
          drawerMounted() && surfaceWidth() !== undefined
            ? baseStreamWidth + (windowContentWidth() - baseContentWidth)
            : undefined
        }
        drawerWidth={asideWidthBounds().width}
        maxDrawerWidth={asideWidthBounds().maxWidth}
        onDrawerResize={(width) => preferredAsideWidth.set(width)}
        drawer={
          <DockedDictionaryDrawer
            state={displayedDrawer()}
            speech={speech}
            onBack={session.handleLookupBack}
            onPromote={session.handlePromoteDictionaryTerm}
            onClose={session.handleCloseDictionaryDrawer}
            onRetry={session.handleRetryDictionaryDrawer}
            onSelectCompareTab={session.handleSelectDictionarySource}
            ankiEnabled={session.ankiEnabled()}
            ankiDestination={session.ankiDestination()}
            onAddToAnki={session.handleAddDrawerDictionaryToAnki}
            onDismissAnkiError={session.handleDismissDrawerDictionaryAnkiError}
            preferHtmlEntry
            onFollowLink={(current, term) => session.handleFollowDictionaryLink(current, term)}
            onOverlayOpenChange={(open) => setHeaderOverlay("dictionary-sources", open)}
            onDrillDown={(term) =>
              session.handleLookupSelection({ term, region: "drawer" }, { drillDown: true })
            }
            onSelectionChange={(event, fullText) =>
              selection.handleSelection("drawer", event, { fullText })
            }
            selectionMenu={selection.selectionMenu()}
            onLayoutHeight={(height) => naturalDrawerHeight.set(height)}
            windowVisible={windowVisible}
          />
        }
        footer={
          <View class="shrink-0" onLayout={({ bounds }) => footerHeight.set(bounds.size.height)}>
            <QuickTranslateFooter session={session} windowVisible={windowVisible} />
          </View>
        }
      />
    </View>
  );
}

/**
 * Floating Quick Translate window with a session that survives native window
 * close. Collection asks the registry-backed destinations for one selected
 * destination, so a build without one leaves both actions out.
 */
export function QuickTranslateWindow(props: { controller: QuickTranslateController }) {
  const session = createQuickTranslateSession({
    windowOpen: props.controller.isOpen,
    sourceText: props.controller.sourceText,
    sourceDelivery: props.controller.sourceDelivery,
    onSourceTextChange: props.controller.setSourceText,
    onRestoreSourceText: props.controller.restoreSourceText,
    beginHistoryAction,
    autoTranslate: props.controller.autoTranslate,
    onOverlayOpenChange: (menuId, open) => props.controller.setMenuOpen(menuId, open),
    wordbookAvailable: () => wordbookDestinations.selected() !== null,
    wordbookDestination: wordbookDestinations.selectedLabel,
    collectWordbook: collectWordbookEntry,
  });

  effect(() => {
    const win = props.controller.attachedWindow();
    if (win) props.controller.verifyInitialBounds(win.state());
  });

  // The offline alignment model stays loaded only while the popup is open.
  effect(() => {
    if (!props.controller.isOpen() || !sentenceAlignmentEnabled() || sentenceAlignmentChoice())
      return;
    void ensureSentenceAlignmentModel();
  });

  return (
    <Window
      id={QUICK_TRANSLATE_WINDOW_ID}
      open={props.controller.isMounted()}
      title={t("quickTranslate.title")}
      kind="panel"
      frame="none"
      transparent={true}
      level="floating"
      taskbar={false}
      resizable={true}
      minimizable={false}
      maximizable={false}
      closable={true}
      focusable={true}
      activate={platform.os !== "windows"}
      backdrop="none"
      shadow={true}
      defaultSize={props.controller.openingSize()}
      minSize={{
        width: Math.min(POPUP_MIN_SIZE.width, props.controller.openingSize().width),
        height: Math.min(POPUP_MIN_SIZE.height, props.controller.openingSize().height),
      }}
      display={props.controller.openingDisplay()}
      defaultPosition={props.controller.openingPosition()}
      closeOnPress={false}
      closeOnBlur={false}
      closeOnEscape={false}
      onClosePress={() => props.controller.close()}
      onFocusChange={({ focused }) => props.controller.handleWindowFocusChange(focused)}
      onBoundsChange={({ bounds }) => props.controller.handleBoundsChange(bounds)}
      onOpenChange={({ open }) => {
        if (!open) {
          props.controller.dispose();
        }
      }}
      ref={(node) => props.controller.attachWindow(node)}
    >
      <QuickTranslateWindowBody controller={props.controller} session={session} />
    </Window>
  );
}
