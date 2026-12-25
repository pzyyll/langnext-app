import { batch, signal, untracked, type Accessor, type Bounds, type Point, type Size } from "nsh";
import { t } from "nsh/i18n";
import {
  displays,
  Window,
  type Display,
  type DisplayId,
  type WindowRef,
  type WindowState,
} from "nsh/desktop";
import {
  checkOcrReadiness,
  enabledOcrEntries,
  recognizeScreenshot,
  type OcrRecognitionOutcome,
} from "../features/ocr/recognize";
import type { SourceDelivery, SourceDeliveryKind } from "../features/quick-translate/session";
import type { SourceInputHandle } from "../features/quick-translate/source-editor";
import type { ScreenCaptureOverlayConfig, ScreenCapturePort } from "../platform/screen-capture";
import type { SelectionTextPort, SelectionTextRead } from "../platform/selection-text";
import {
  boundsContainPoint,
  boundsMatch,
  resolveAnchoredDisplayBounds,
  resolveAnchoredDisplayPoint,
  resolvePopupContentFit,
  resolvePopupPlacement,
  type CursorAnchorPoint,
  type DoubleCopyActivationEvent,
  type PointerPressPoint,
  type ResolvedPopupPlacement,
} from "../platform/quick-translate";
import { createLogger } from "../services/log";

const heightLog = createLogger("quick-translate/height");
const selectionLog = createLogger("quick-translate/selection");

export const QUICK_TRANSLATE_WINDOW_ID = "quick-translate";

export const POPUP_DEFAULT_SIZE = { width: 420, height: 360 } as const;
export const POPUP_MIN_SIZE = { width: 340, height: 120 } as const;

/** Longest time the OCR action waits for its own window to report itself hidden. */
const HIDE_TIMEOUT_MS = 1_000;
/** Interval between hidden checks; NSH reports the new value on its own schedule. */
const HIDE_POLL_MS = 16;
/** Caps follow-up retries when a native drag loop overwrites `setBounds`. */
const MAX_HEIGHT_FIT_RETRIES = 2;
/** Tolerance (pt) for recognizing that a settled drag kept the pre-fit width and height. */
const DRAG_SIZE_MATCH_TOLERANCE_PT = 1;

/** Theme colors the native selection overlay paints with. */
export interface CaptureOverlayTheme {
  accentColor: string;
  textColor: string;
  backdropColor: string;
}

export interface QuickTranslateOcrState {
  /** `selecting` covers the native overlay; `recognizing` covers the model request. */
  phase: "idle" | "selecting" | "recognizing";
  /** Localized alert to show in the source input's bottom-left toolbar; null hides it. */
  message: string | null;
}

/** Why a valid selection read delivered no text; null leaves the draft untouched. */
export type QuickTranslateSelectionFeedback = "noSelection" | "unavailable";

export interface QuickTranslateControllerOptions {
  readCursorAnchor?: () => CursorAnchorPoint | null;
  getDisplays?: () => readonly Display[];
  readClipboardText?: () => Promise<string>;
  isDoubleCopyActive?: () => boolean;
  onPointerPress?: (listener: (event: PointerPressPoint) => void) => () => void;
  autoTranslate?: Accessor<boolean>;
  onToggleAutoTranslate?: () => void;
  /** OS capture boundary; the production port is native, and the test harness injects one. */
  captureRegion?: ScreenCapturePort["capture"];
  /** Theme colors for the native overlay; the desktop entry point supplies the tokens. */
  captureOverlayTheme?: () => CaptureOverlayTheme;
  /** Foreground selection boundary; the production port is native, and the test harness injects one. */
  selectionText?: SelectionTextPort;
  /** Runs after the popup hid, so the app can drop what it loaded for the popup. */
  onClosed?: () => void;
}

export interface QuickTranslateController {
  isMounted: Accessor<boolean>;
  isOpen: Accessor<boolean>;
  openSeq: Accessor<number>;
  isPinned: Accessor<boolean>;
  autoTranslate: Accessor<boolean>;
  openingDisplay: Accessor<DisplayId | undefined>;
  openingPosition: Accessor<Point | "center">;
  openingSize: Accessor<Size>;
  attachedWindow: Accessor<WindowRef | null>;
  sourceText: Accessor<string>;
  sourceDelivery: Accessor<SourceDelivery | null>;
  ocrState: Accessor<QuickTranslateOcrState>;
  selectionFeedback: Accessor<QuickTranslateSelectionFeedback | null>;
  /** Whether a screen capture port exists, so the Screenshot Translate action can run. */
  canStartOcr: Accessor<boolean>;
  /** Bumps whenever the OCR action should take the keyboard focus back. */
  ocrFocusSeq: Accessor<number>;
  /** Blur, Escape, and outside-press dismissal stay off while the selection runs. */
  dismissalSuspended: Accessor<boolean>;
  open: () => void;
  close: () => void;
  dispose: () => void;
  handleWindowFocusChange: (focused: boolean) => void;
  focusSourceEditor: () => void;
  activateDoubleCopy: (event: DoubleCopyActivationEvent) => Promise<void>;
  activateSelectionTranslate: () => Promise<void>;
  /** Reads and delivers the selection captured by a drag release, after the user clicks. */
  activateSelectionFromHint: (target: string) => Promise<void>;
  startOcr: () => Promise<void>;
  /** Recognizes one pasted image and replaces the source with its text. */
  recognizePastedImage: (png: Uint8Array) => Promise<void>;
  setPinned: (pinned: boolean) => void;
  togglePinned: () => void;
  toggleAutoTranslate: () => void;
  setSourceText: (text: string) => void;
  restoreSourceText: (text: string) => void;
  draftRevision: () => number;
  focusSourceInput: () => void;
  setMenuOpen: (menuId: string, open: boolean) => void;
  hasOpenOverlay: () => boolean;
  attachWindow: (win: WindowRef | null) => void;
  attachSourceInput: (input: SourceInputHandle | null) => void;
  verifyInitialBounds: (state: WindowState | null) => void;
  fitContentHeight: (win: WindowRef, height: number, fitId: number) => void;
  fitContentWidth: (win: WindowRef, width: number, fitId: number) => void;
  widthFitPending: Accessor<boolean>;
  handleBoundsChange: (bounds: Bounds) => void;
  traceHeightFit: (event: string, details?: Record<string, unknown>) => void;
  setOnCloseCleanup: (callback: (() => void) | null) => void;
}

function resolveMainWindowDisplay(allDisplays: readonly Display[]): DisplayId | undefined {
  const mainDisplay = Window.get("main")?.state()?.display;
  if (mainDisplay) {
    return mainDisplay.id;
  }
  return allDisplays.find((entry) => entry.primary)?.id ?? allDisplays[0]?.id;
}

const IDLE_OCR_STATE: QuickTranslateOcrState = { phase: "idle", message: null };

function heightFitWindowState(state: WindowState | null | undefined) {
  return state
    ? {
        visible: state.visible,
        mode: state.mode,
        bounds: state.bounds,
        contentSize: state.contentBounds.size,
        displayId: state.display?.id,
        workArea: state.display?.visibleBounds,
        scale: state.scaleFactor,
      }
    : null;
}

/** Owns Quick Translate window open/focus reuse, pin state, overlay tracking, and single-path cleanup. */
export function createQuickTranslateController(
  options: QuickTranslateControllerOptions = {},
): QuickTranslateController {
  const getAnchor = options.readCursorAnchor ?? (() => null);
  const getDisplaysList = options.getDisplays ?? displays;
  const readClipboard = options.readClipboardText ?? (async () => "");
  const isDoubleCopyEnabledFn = options.isDoubleCopyActive ?? (() => false);
  const onPointerPress = options.onPointerPress ?? (() => () => {});
  const captureRegion = options.captureRegion;
  const selectionText = options.selectionText;
  const onClosed = options.onClosed ?? (() => {});
  const captureOverlayTheme =
    options.captureOverlayTheme ??
    ((): CaptureOverlayTheme => ({
      accentColor: "#ffffff",
      textColor: "#000000",
      backdropColor: "#ffffff",
    }));

  const mountedSignal = signal(false);
  const openSignal = signal(false);
  const openSeqSignal = signal(0);
  const pinnedSignal = signal(false);
  const autoTranslateSignal = signal(false);
  const placementSignal = signal<ResolvedPopupPlacement>({
    kind: "center",
    size: POPUP_DEFAULT_SIZE,
  });
  const attachedWindowSignal = signal<WindowRef | null>(null);
  const sourceSignal = signal("");
  const sourceDeliverySignal = signal<SourceDelivery | null>(null);
  const ocrStateSignal = signal<QuickTranslateOcrState>(IDLE_OCR_STATE);
  const selectionFeedbackSignal = signal<QuickTranslateSelectionFeedback | null>(null);
  const ocrFocusSeqSignal = signal(0);
  const openMenusSignal = signal<Record<string, boolean>>({});
  let windowRef: WindowRef | null = null;
  let sourceInputRef: SourceInputHandle | null = null;
  let closeCleanup: (() => void) | null = null;
  let stopPressMonitor: (() => void) | null = null;
  let needsBoundsCheck = false;
  let placementSizeIsOuter = false;
  let userMovedSinceOpen = false;
  let expectingOwnSetBounds = false;
  let hasFocusedSinceOpen = false;
  const pendingContentFit = signal<{
    win: WindowRef;
    contentHeight: number | undefined;
    contentWidth?: number;
    fitId: number;
    beforeBounds: Bounds;
    targetHeight?: number;
    targetWidth?: number;
    tolerance: number;
    retriesLeft: number;
  } | null>(null);
  let openGen = 0;
  let popupId = 0;
  let draftGen = 0;
  let sourceReadGen = 0;
  let selectionReading = false;
  let queuedSelection: {
    target: string;
    gen: number;
    draftAtDispatch: number;
    done: () => void;
  } | null = null;
  let lastDeliverySeq = 0;
  let ocrRunGen = 0;
  let ocrActive = false;
  let ocrAbort: AbortController | null = null;

  const traceHeightFit: QuickTranslateController["traceHeightFit"] = (event, details) => {
    untracked(() => heightLog.info(event, { popupId, ...details }));
  };

  const focusWindowAndInput = () => {
    (windowRef ?? Window.get(QUICK_TRANSLATE_WINDOW_ID))?.focus();
    sourceInputRef?.focus();
  };

  const isSelecting = () => ocrStateSignal().phase === "selecting";
  const setOcrMessage = (message: string | null) => {
    ocrStateSignal.set({ phase: "idle", message });
  };
  const setSelectionFeedback = (feedback: QuickTranslateSelectionFeedback | null) => {
    if (selectionFeedbackSignal() === feedback) return;
    selectionFeedbackSignal.set(feedback);
  };

  /** Ends the running OCR request; late results see the older generation and drop. */
  const cancelOcr = () => {
    ocrRunGen += 1;
    ocrAbort?.abort();
    ocrAbort = null;
    ocrActive = false;
    ocrStateSignal.set(IDLE_OCR_STATE);
  };

  const replaceDraft = (text: string) => {
    if (ocrActive || ocrStateSignal().message !== null) cancelOcr();
    setSelectionFeedback(null);
    draftGen += 1;
    sourceSignal.set(text);
  };

  const releaseQueuedSelection = () => {
    const pending = queuedSelection;
    queuedSelection = null;
    pending?.done();
  };

  const close = () => {
    // A selection read can still be in flight before the popup exists.
    sourceReadGen += 1;
    releaseQueuedSelection();
    const menus = untracked(openMenusSignal);
    const hasEphemeralMenus = Object.entries(menus).some(
      ([key, open]) => open && key !== "dictionary-drawer",
    );
    const hadState =
      openSignal() || pinnedSignal() || sourceDeliverySignal() !== null || hasEphemeralMenus;
    if (!hadState && !ocrActive) {
      return;
    }
    traceHeightFit("closed");
    cancelOcr();
    openGen += 1;
    draftGen += 1;
    openSignal.set(false);
    pinnedSignal.set(false);
    sourceDeliverySignal.set(null);
    setSelectionFeedback(null);
    openMenusSignal.set(menus["dictionary-drawer"] ? { "dictionary-drawer": true } : {});
    needsBoundsCheck = false;
    userMovedSinceOpen = false;
    expectingOwnSetBounds = false;
    hasFocusedSinceOpen = false;
    pendingContentFit.set(null);
    closeCleanup?.();
    stopPressMonitor?.();
    stopPressMonitor = null;
    (windowRef ?? Window.get(QUICK_TRANSLATE_WINDOW_ID))?.hide?.();
    onClosed();
  };

  const dispose = () => {
    close();
    mountedSignal.set(false);
    openMenusSignal.set({});
    windowRef = null;
    attachedWindowSignal.set(null);
    sourceInputRef = null;
  };

  const handleWindowFocusChange = (focused: boolean) => {
    if (focused) {
      if (hasFocusedSinceOpen) return;
      hasFocusedSinceOpen = true;
      sourceInputRef?.focus();
      return;
    }
    if (
      !hasFocusedSinceOpen ||
      !openSignal() ||
      pinnedSignal() ||
      ocrStateSignal().phase !== "idle"
    ) {
      return;
    }
    close();
  };

  const hasOpenOverlay = () => Object.values(openMenusSignal()).some(Boolean);

  /**
   * Closes the unpinned popup when a global press lands outside it: the press never reached the
   * window, so neither `closeOnBlur` nor the in-window overlays hear it.
   */
  const handlePointerPress = (press: PointerPressPoint) => {
    // The selection surface is a separate native window; its presses are not dismissals.
    if (ocrStateSignal().phase !== "idle") {
      return;
    }
    if (!openSignal() || pinnedSignal()) {
      return;
    }
    const state = (windowRef ?? Window.get(QUICK_TRANSLATE_WINDOW_ID))?.state();
    if (!state?.visible) {
      return;
    }
    const availableDisplays = getDisplaysList();
    const target = resolveAnchoredDisplayPoint(press, availableDisplays);
    if (!target || boundsContainPoint(state.bounds, target.point)) {
      return;
    }
    // Protruding anchored overlays (Select, Menu, Popover) live in owned non-activating popups.
    const ownerBounds = resolveAnchoredDisplayBounds(press.ownerBounds, availableDisplays);
    if (
      ownerBounds &&
      (boundsMatch(state.contentBounds, ownerBounds) || boundsMatch(state.bounds, ownerBounds))
    ) {
      return;
    }
    close();
  };

  const startPressMonitor = () => {
    if (stopPressMonitor) {
      return;
    }
    try {
      stopPressMonitor = onPointerPress(handlePointerPress);
    } catch {
      // Without the monitor, dismissal falls back to the window's own blur handling.
      stopPressMonitor = null;
    }
  };

  const openFrom = (trigger: SourceDeliveryKind | "manual") => {
    // While the screen selection runs, a shortcut or copy must not pull the popup forward.
    if (isSelecting()) {
      return;
    }
    if (openSignal()) {
      traceHeightFit("reused", { trigger });
      focusWindowAndInput();
      return;
    }
    const availableDisplays = getDisplaysList();
    const existingWin = mountedSignal()
      ? (windowRef ?? Window.get(QUICK_TRANSLATE_WINDOW_ID))
      : null;
    if (existingWin !== null && typeof existingWin.show === "function") {
      const state = existingWin.state();
      const frameHeight = state
        ? Math.max(0, state.bounds.size.height - state.contentBounds.size.height)
        : 0;
      const desiredSize =
        trigger === "manual" && state && state.bounds.size.width > 0 && state.bounds.size.height > 0
          ? state.bounds.size
          : {
              width:
                state && state.bounds.size.width > 0
                  ? state.bounds.size.width
                  : POPUP_DEFAULT_SIZE.width,
              height: POPUP_DEFAULT_SIZE.height + frameHeight,
            };
      const placement = resolvePopupPlacement(
        getAnchor(),
        availableDisplays,
        desiredSize,
        resolveMainWindowDisplay(availableDisplays),
      );
      if (placement.kind === "cursor") {
        const sizeChanged =
          !state ||
          Math.abs(state.bounds.size.width - placement.bounds.size.width) > 1 ||
          Math.abs(state.bounds.size.height - placement.bounds.size.height) > 1;
        expectingOwnSetBounds = true;
        existingWin.setBounds({
          origin: placement.bounds.origin,
          ...(sizeChanged ? { size: placement.bounds.size } : {}),
        });
      } else {
        const targetDisplay = availableDisplays.find((item) => item.id === placement.display);
        const sizeChanged =
          !state ||
          Math.abs(state.bounds.size.width - placement.size.width) > 1 ||
          Math.abs(state.bounds.size.height - placement.size.height) > 1;
        if (targetDisplay) {
          const work = targetDisplay.visibleBounds;
          const origin = {
            x: Math.round(
              work.origin.x + Math.max(0, (work.size.width - placement.size.width) / 2),
            ),
            y: Math.round(
              work.origin.y + Math.max(0, (work.size.height - placement.size.height) / 2),
            ),
          };
          expectingOwnSetBounds = true;
          existingWin.setBounds({
            origin,
            ...(sizeChanged ? { size: placement.size } : {}),
          });
        } else {
          if (sizeChanged) {
            expectingOwnSetBounds = true;
            existingWin.setBounds({ size: placement.size });
          }
          existingWin.center?.({ display: placement.display });
        }
      }
      needsBoundsCheck = placement.kind === "cursor";
      placementSizeIsOuter = true;
      userMovedSinceOpen = false;
      hasFocusedSinceOpen = false;
      pendingContentFit.set(null);
      popupId += 1;
      traceHeightFit("reopening", { trigger, placement });
      placementSignal.set(placement);
      openSignal.set(true);
      openSeqSignal.set(openSeqSignal() + 1);
      startPressMonitor();
      existingWin.show();
      existingWin.focus();
      sourceInputRef?.focus();
      return;
    }

    const placement = resolvePopupPlacement(
      getAnchor(),
      availableDisplays,
      POPUP_DEFAULT_SIZE,
      resolveMainWindowDisplay(availableDisplays),
    );
    needsBoundsCheck = placement.kind === "cursor";
    placementSizeIsOuter = false;
    userMovedSinceOpen = false;
    expectingOwnSetBounds = false;
    hasFocusedSinceOpen = false;
    pendingContentFit.set(null);
    popupId += 1;
    traceHeightFit("opening", { trigger, placement });
    placementSignal.set(placement);
    mountedSignal.set(true);
    openSignal.set(true);
    openSeqSignal.set(openSeqSignal() + 1);
    startPressMonitor();
  };

  const deliverSource = (text: string, kind: SourceDeliveryKind) => {
    const seq = lastDeliverySeq + 1;
    lastDeliverySeq = seq;
    draftGen += 1;
    traceHeightFit("source-delivered", { kind, seq, length: text.length });
    batch(() => {
      setSelectionFeedback(null);
      sourceSignal.set(text);
      sourceDeliverySignal.set({ kind, seq });
    });
  };

  const activateDoubleCopy = async (event: DoubleCopyActivationEvent): Promise<void> => {
    if (!isDoubleCopyEnabledFn()) {
      return;
    }
    // Copied text cannot interrupt the native selection surface.
    if (isSelecting()) {
      return;
    }
    openFrom("clipboard");
    const capturedOpenGen = openGen;
    const capturedDraftGen = draftGen;
    const readGen = ++sourceReadGen;

    if (!event.hasValidCopy) {
      return;
    }

    let copiedText: string;
    try {
      copiedText = await readClipboard();
    } catch {
      return;
    }

    if (
      readGen !== sourceReadGen ||
      capturedOpenGen !== openGen ||
      capturedDraftGen !== draftGen ||
      isSelecting()
    ) {
      return;
    }
    if (typeof copiedText !== "string" || copiedText.trim().length === 0) {
      return;
    }

    // Only an actual clipboard delivery replaces the OCR result in flight.
    cancelOcr();
    deliverSource(copiedText, "clipboard");
  };

  const readSelection = async (target: string): Promise<SelectionTextRead> => {
    const startedAt = Date.now();
    let result: SelectionTextRead;
    try {
      result = await selectionText!.read(target);
    } catch (error) {
      // The native reader reports its own reasons; this covers a broken bridge only.
      selectionLog.warn("Selection read threw", error);
      return { status: "unavailable" };
    }
    selectionLog.debug("Selection read finished", {
      target,
      status: result.status,
      ms: Date.now() - startedAt,
    });
    return result;
  };

  const selectionTargetIsCurrent = (target: string): boolean => {
    try {
      return selectionText!.isCurrent(target);
    } catch {
      return false;
    }
  };

  const applySelectionResult = (
    target: string,
    result: SelectionTextRead,
    gen: number,
    draftAtDispatch: number,
  ) => {
    if (gen !== sourceReadGen || draftAtDispatch !== draftGen) {
      selectionLog.debug("Selection read dropped", {
        reason: "superseded",
        status: result.status,
      });
      return;
    }
    // UI Automation focus can change within the same native window and control.
    if (result.status === "stale" || !selectionTargetIsCurrent(target)) {
      selectionLog.debug("Selection read dropped", {
        reason: "target changed",
        status: result.status,
        target,
      });
      return;
    }
    openFrom("selection");
    const text = result.status === "selected" ? result.text : "";
    if (text.trim().length > 0) {
      // A delivered selection replaces recognition. An empty read leaves it running.
      cancelOcr();
      setSelectionFeedback(null);
      deliverSource(text, "selection");
      return;
    }
    // Recognition keeps the status slot it already owns.
    if (ocrStateSignal().phase !== "idle") return;
    // A failed read replaces an earlier idle OCR message instead of stacking on it.
    if (ocrStateSignal().message !== null) setOcrMessage(null);
    setSelectionFeedback(result.status === "unavailable" ? "unavailable" : "noSelection");
  };

  /** One selection read at a time. A newer press replaces the single queued target. */
  const runSelectionRead = async (target: string, gen: number, draftAtDispatch: number) => {
    selectionReading = true;
    try {
      const result = await readSelection(target);
      applySelectionResult(target, result, gen, draftAtDispatch);
    } finally {
      selectionReading = false;
    }

    const next = queuedSelection;
    queuedSelection = null;
    if (!next) return;
    if (
      next.gen !== sourceReadGen ||
      next.draftAtDispatch !== draftGen ||
      !selectionTargetIsCurrent(next.target)
    ) {
      next.done();
      return;
    }
    void runSelectionRead(next.target, next.gen, next.draftAtDispatch).finally(next.done);
  };

  /** Reads the foreground selection before the popup takes focus, then translates it once. */
  const activateSelectionTranslate = async (): Promise<void> => {
    if (!selectionText) return;
    // The native region overlay owns the screen until the user confirms or cancels it.
    if (isSelecting()) return;
    let target: string | null;
    try {
      target = selectionText.snapshot();
    } catch (error) {
      selectionLog.warn("Could not capture the foreground target", error);
      target = null;
    }
    if (target === null) return;
    selectionLog.debug("Selection target captured", { target });
    setSelectionFeedback(null);

    const gen = ++sourceReadGen;
    const draftAtDispatch = draftGen;
    if (selectionReading) {
      queuedSelection?.done();
      await new Promise<void>((resolve) => {
        queuedSelection = { target, gen, draftAtDispatch, done: resolve };
      });
      return;
    }
    await runSelectionRead(target, gen, draftAtDispatch);
  };

  /**
   * The read uses the same reader as the shortcut, so the saved copy setting applies here too.
   * A target that is no longer current opens nothing.
   */
  const activateSelectionFromHint = async (target: string): Promise<void> => {
    if (!selectionText) return;
    if (isSelecting()) return;
    if (!selectionTargetIsCurrent(target)) return;
    setSelectionFeedback(null);
    const gen = ++sourceReadGen;
    const draftAtDispatch = draftGen;
    if (selectionReading) {
      queuedSelection?.done();
      await new Promise<void>((resolve) => {
        queuedSelection = { target, gen, draftAtDispatch, done: resolve };
      });
      return;
    }
    await runSelectionRead(target, gen, draftAtDispatch);
  };

  const waitForHidden = async (win: WindowRef, signal: AbortSignal): Promise<boolean> => {
    const deadline = Date.now() + HIDE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal.aborted) return false;
      if (win.state()?.visible === false) return true;
      await new Promise((resolve) => setTimeout(resolve, HIDE_POLL_MS));
    }
    return false;
  };

  const captureOverlay = (): ScreenCaptureOverlayConfig => ({
    caption: t("ocr.capture.instruction"),
    ...captureOverlayTheme(),
  });

  /** Applies one recognition result. True when the OCR action should take focus back. */
  const finishRecognition = (outcome: OcrRecognitionOutcome): boolean => {
    switch (outcome.status) {
      case "recognized":
        deliverSource(outcome.text, "ocr");
        return false;
      case "no_text":
        setOcrMessage(t("ocr.failure.noText"));
        return true;
      case "unavailable":
        setOcrMessage(outcome.reason);
        return true;
      case "failed":
        setOcrMessage(outcome.message);
        return true;
      case "cancelled":
        return true;
    }
  };

  /**
   * An open popup hides during selection and keeps its draft and pin. When invoked directly,
   * the native selection starts without a popup; a confirmed crop opens it for recognition.
   */
  const startOcr = async () => {
    if (ocrActive || !captureRegion) return;
    // The overlay replaces any selection read that has not delivered yet.
    sourceReadGen += 1;
    releaseQueuedSelection();
    setSelectionFeedback(null);
    const hadPopup = openSignal();
    ocrActive = true;
    ocrStateSignal.set({ phase: "selecting", message: null });
    const runGen = ++ocrRunGen;
    const draftAtStart = draftGen;
    const closeAtStart = openGen;
    const wasPinned = pinnedSignal();
    const controller = new AbortController();
    ocrAbort = controller;
    let hiddenWindow: WindowRef | null = null;
    let shouldRestoreFocus = false;

    /** Shows the same window with its pin state; the first call after a hide wins. */
    const restoreWindow = () => {
      if (hiddenWindow === null) return;
      const win = hiddenWindow;
      hiddenWindow = null;
      if (openGen !== closeAtStart || !openSignal()) return;
      // Pin first, so dismissal never resumes while the window is still hidden.
      pinnedSignal.set(wasPinned);
      win.show();
      win.focus();
    };

    const revealWindow = () => {
      if (hadPopup) restoreWindow();
      else if (!openSignal()) openFrom("ocr");
    };

    const reportFailure = (message: string) => {
      setOcrMessage(message);
      revealWindow();
    };

    const isCurrent = () => runGen === ocrRunGen;
    const isStillWanted = () =>
      isCurrent() && draftGen === draftAtStart && openGen === closeAtStart;

    try {
      const readiness = await checkOcrReadiness(enabledOcrEntries());
      if (!isCurrent()) return;
      if (!readiness.ready) {
        reportFailure(readiness.reason ?? t("ocr.failure.unconfigured"));
        return;
      }

      if (hadPopup) {
        const win = windowRef ?? Window.get(QUICK_TRANSLATE_WINDOW_ID);
        if (!win) {
          reportFailure(t("ocr.failure.failed"));
          return;
        }
        hiddenWindow = win;
        win.hide();
        if (!(await waitForHidden(win, controller.signal))) {
          if (isCurrent()) reportFailure(t("ocr.failure.failed"));
          return;
        }
      }

      const captured = await captureRegion({
        signal: controller.signal,
        overlay: captureOverlay(),
      });
      if (!isStillWanted()) return;

      if (captured.status === "cancelled" || captured.status === "unavailable") {
        shouldRestoreFocus = true;
        return;
      }
      if (captured.status === "tooLarge") {
        shouldRestoreFocus = true;
        reportFailure(t("ocr.failure.imageTooLarge"));
        return;
      }
      if (captured.status === "failed") {
        shouldRestoreFocus = true;
        reportFailure(t("ocr.failure.failed"));
        return;
      }

      // Show the popup before asking the model, so the user can see the recognition status.
      ocrStateSignal.set({ phase: "recognizing", message: null });
      revealWindow();
      const outcome = await recognizeScreenshot(enabledOcrEntries(), captured.png, {
        signal: controller.signal,
      });
      if (!isStillWanted()) return;

      shouldRestoreFocus = finishRecognition(outcome);
    } catch {
      if (isCurrent()) {
        shouldRestoreFocus = true;
        reportFailure(t("ocr.failure.failed"));
      }
    } finally {
      if (runGen === ocrRunGen) {
        ocrAbort = null;
        ocrActive = false;
        restoreWindow();
        if (shouldRestoreFocus && openSignal()) {
          ocrFocusSeqSignal.set(ocrFocusSeqSignal() + 1);
        }
        ocrStateSignal.set({ phase: "idle", message: ocrStateSignal().message });
      }
    }
  };

  /**
   * The popup stays open. A screen selection already in progress is left alone; a recognition
   * already running is cancelled so the latest image wins.
   */
  const recognizePastedImage = async (png: Uint8Array) => {
    if (isSelecting() || png.byteLength === 0) return;
    ocrAbort?.abort();
    sourceReadGen += 1;
    releaseQueuedSelection();
    setSelectionFeedback(null);
    ocrActive = true;
    ocrStateSignal.set({ phase: "recognizing", message: null });
    const runGen = ++ocrRunGen;
    const draftAtStart = draftGen;
    const closeAtStart = openGen;
    const abort = new AbortController();
    ocrAbort = abort;
    const isCurrent = () => runGen === ocrRunGen;
    const isStillWanted = () =>
      isCurrent() && draftGen === draftAtStart && openGen === closeAtStart;

    try {
      const readiness = await checkOcrReadiness(enabledOcrEntries());
      if (!isStillWanted()) return;
      if (!readiness.ready) {
        setOcrMessage(readiness.reason ?? t("ocr.failure.unconfigured"));
        return;
      }

      const outcome = await recognizeScreenshot(enabledOcrEntries(), png, {
        signal: abort.signal,
      });
      if (!isStillWanted()) return;
      finishRecognition(outcome);
    } catch {
      if (isCurrent()) setOcrMessage(t("ocr.failure.failed"));
    } finally {
      if (runGen === ocrRunGen) {
        ocrAbort = null;
        ocrActive = false;
        ocrStateSignal.set({ phase: "idle", message: ocrStateSignal().message });
      }
    }
  };

  const verifyInitialBounds = (state: WindowState | null) => {
    traceHeightFit("window-state", { state: heightFitWindowState(state), needsBoundsCheck });
    if (!state || !state.visible || !needsBoundsCheck || userMovedSinceOpen) {
      return;
    }
    needsBoundsCheck = false;
    const currentPlacement = placementSignal();
    if (currentPlacement.kind !== "cursor") {
      return;
    }
    const target = currentPlacement.bounds;
    const actualSize = placementSizeIsOuter ? state.bounds.size : state.contentBounds.size;
    const originShifted =
      Math.abs(state.bounds.origin.x - target.origin.x) > 2 ||
      Math.abs(state.bounds.origin.y - target.origin.y) > 2;
    const sizeShifted =
      Math.abs(actualSize.width - target.size.width) > 2 ||
      Math.abs(actualSize.height - target.size.height) > 2;
    if (!originShifted && !sizeShifted) {
      return;
    }
    const win = windowRef ?? Window.get(QUICK_TRANSLATE_WINDOW_ID);
    if (!win) {
      return;
    }
    expectingOwnSetBounds = true;
    const request = { origin: target.origin, ...(sizeShifted ? { size: target.size } : {}) };
    traceHeightFit("initial-bounds-request", { request });
    win.setBounds(request);
  };

  const openingSize = () => {
    const current = placementSignal();
    return current.kind === "cursor" ? current.bounds.size : current.size;
  };

  const applyContentFit = (
    win: WindowRef,
    height: number | undefined,
    fitId: number,
    retriesLeft: number,
    contentWidth?: number,
  ) => {
    if (!openSignal() || win !== windowRef) {
      traceHeightFit("fit-skipped", { fitId, reason: "inactive-window" });
      return;
    }
    const state = win.state();
    if (!state?.visible || state.mode !== "normal") {
      pendingContentFit.set(null);
      traceHeightFit("fit-skipped", {
        fitId,
        reason: "window-not-ready",
        state: heightFitWindowState(state),
      });
      return;
    }
    const minHeight = Math.min(POPUP_MIN_SIZE.height, openingSize().height);
    const widthFit =
      contentWidth !== undefined
        ? { contentWidth, minContentWidth: Math.min(POPUP_MIN_SIZE.width, openingSize().width) }
        : undefined;
    const fit = resolvePopupContentFit(state, height, minHeight, widthFit);
    traceHeightFit(fit ? "fit-request" : "fit-no-change", {
      fitId,
      height,
      contentWidth,
      minHeight,
      state: heightFitWindowState(state),
      request: fit,
    });
    if (!fit) {
      pendingContentFit.set(null);
      return;
    }
    if (fit.size?.height !== undefined || fit.size?.width !== undefined) {
      const scale = state.scaleFactor > 0 ? state.scaleFactor : 1;
      pendingContentFit.set({
        win,
        contentHeight: height,
        contentWidth,
        fitId,
        beforeBounds: state.bounds,
        targetHeight: fit.size.height,
        targetWidth: fit.size.width,
        tolerance: 0.5 / scale,
        retriesLeft,
      });
    } else {
      pendingContentFit.set(null);
    }
    win.setBounds(fit);
  };

  const fitContentHeight = (win: WindowRef, height: number, fitId: number) => {
    applyContentFit(win, height, fitId, MAX_HEIGHT_FIT_RETRIES);
  };

  const fitContentWidth = (win: WindowRef, width: number, fitId: number) => {
    applyContentFit(win, undefined, fitId, MAX_HEIGHT_FIT_RETRIES, width);
  };

  const reconcilePendingContentFit = (bounds: Bounds) => {
    const pending = pendingContentFit();
    if (!pending) return;
    if (!openSignal() || pending.win !== windowRef) {
      pendingContentFit.set(null);
      return;
    }
    const heightSettled =
      pending.targetHeight === undefined ||
      Math.abs(bounds.size.height - pending.targetHeight) < pending.tolerance;
    const widthSettled =
      pending.targetWidth === undefined ||
      Math.abs(bounds.size.width - pending.targetWidth) < pending.tolerance;
    if (heightSettled && widthSettled) {
      pendingContentFit.set(null);
      return;
    }
    const sizeTolerance = Math.max(pending.tolerance, DRAG_SIZE_MATCH_TOLERANCE_PT);
    const heightUnchanged =
      Math.abs(bounds.size.height - pending.beforeBounds.size.height) < sizeTolerance;
    const widthUnchanged =
      Math.abs(bounds.size.width - pending.beforeBounds.size.width) < sizeTolerance;
    const originMoved =
      Math.abs(bounds.origin.x - pending.beforeBounds.origin.x) >= pending.tolerance ||
      Math.abs(bounds.origin.y - pending.beforeBounds.origin.y) >= pending.tolerance;
    if (heightUnchanged && widthUnchanged && originMoved && pending.retriesLeft > 0) {
      const nextRetries = pending.retriesLeft - 1;
      traceHeightFit("fit-retry", {
        fitId: pending.fitId,
        retriesLeft: nextRetries,
        height: pending.contentHeight,
        contentWidth: pending.contentWidth,
        bounds,
      });
      applyContentFit(
        pending.win,
        pending.contentHeight,
        pending.fitId,
        nextRetries,
        pending.contentWidth,
      );
      return;
    }
    pendingContentFit.set(null);
  };

  const handleBoundsChange = (bounds: Bounds) => {
    traceHeightFit("bounds-changed", { bounds, expectingOwnSetBounds, needsBoundsCheck });
    if (expectingOwnSetBounds) {
      expectingOwnSetBounds = false;
    } else {
      userMovedSinceOpen = true;
      needsBoundsCheck = false;
    }
    reconcilePendingContentFit(bounds);
  };

  return {
    isMounted: () => mountedSignal(),
    isOpen: () => openSignal(),
    openSeq: () => openSeqSignal(),
    isPinned: () => pinnedSignal(),
    openingDisplay: () => placementSignal().display,
    openingPosition: () => {
      const current = placementSignal();
      return current.kind === "cursor" ? current.bounds.origin : "center";
    },
    openingSize,
    attachedWindow: () => attachedWindowSignal(),
    sourceText: () => sourceSignal(),
    sourceDelivery: () => sourceDeliverySignal(),
    ocrState: () => ocrStateSignal(),
    selectionFeedback: () => selectionFeedbackSignal(),
    canStartOcr: () => captureRegion !== undefined,
    ocrFocusSeq: () => ocrFocusSeqSignal(),
    dismissalSuspended: () => ocrStateSignal().phase !== "idle",
    autoTranslate: options.autoTranslate ?? (() => autoTranslateSignal()),
    open: () => openFrom("manual"),
    close,
    dispose,
    handleWindowFocusChange,
    focusSourceEditor: () => {
      sourceInputRef?.focus();
    },
    activateDoubleCopy,
    activateSelectionTranslate,
    activateSelectionFromHint,
    startOcr,
    recognizePastedImage,
    setPinned: (pinned: boolean) => pinnedSignal.set(pinned),
    togglePinned: () => pinnedSignal.set(!pinnedSignal()),
    toggleAutoTranslate: options.onToggleAutoTranslate
      ? options.onToggleAutoTranslate
      : () => autoTranslateSignal.set(!autoTranslateSignal()),
    setSourceText: (text) => {
      if (text !== sourceSignal()) replaceDraft(text);
    },
    restoreSourceText: (text) => {
      replaceDraft(text);
      sourceDeliverySignal.set(null);
    },
    draftRevision: () => draftGen,
    focusSourceInput: () => {
      sourceInputRef?.focus();
      const end = sourceSignal().length;
      sourceInputRef?.setSelection(end, end);
    },
    setMenuOpen: (menuId: string, openMenu: boolean) => {
      // A caller reporting its overlay state must not subscribe to the registry.
      const current = untracked(openMenusSignal);
      if (openMenu) {
        if (current[menuId]) return;
        openMenusSignal.set({ ...current, [menuId]: true });
        return;
      }
      if (!current[menuId]) return;
      const next = { ...current };
      delete next[menuId];
      openMenusSignal.set(next);
    },
    hasOpenOverlay,
    attachWindow: (win: WindowRef | null) => {
      traceHeightFit("window-ref", { attached: win !== null });
      if (win !== windowRef) pendingContentFit.set(null);
      windowRef = win;
      attachedWindowSignal.set(win);
    },
    attachSourceInput: (input: SourceInputHandle | null) => {
      sourceInputRef = input;
      // A Windows panel mounts before activation. Wait for both the input and window focus.
      if (hasFocusedSinceOpen) input?.focus();
    },
    verifyInitialBounds,
    fitContentHeight,
    fitContentWidth,
    widthFitPending: () => pendingContentFit()?.targetWidth !== undefined,
    handleBoundsChange,
    traceHeightFit,
    setOnCloseCleanup: (callback: (() => void) | null) => {
      closeCleanup = callback;
    },
  };
}
