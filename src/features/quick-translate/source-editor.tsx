import {
  RichEditor,
  RichEditorPlugin,
  type RichEditorRef,
  type RichEditorSession,
  baseKeymap,
  command,
  createRichEditor,
  defineSchema,
  history,
  keymap,
  redo,
  selectAll,
  undo,
} from "nsh/base";
import {
  View,
  cleanup,
  effect,
  fontScale,
  keymap as appKeymap,
  signal,
  untracked,
  type Bounds,
} from "nsh";
import { currentWindow, Menu } from "nsh/desktop";
import { createLogger, logLevel } from "../../services/log";
import type { QuickTranslateSelectionMenu, QuickTranslateTextSelection } from "./selection-types";
import {
  FONT_FIT_SLACK_POINTS,
  FONT_SIZE_STEPS,
  FONT_STEP_LINE_HEIGHTS,
  FONT_STEP_POINTS,
  LARGEST_FONT_STEP,
  clampFontStep,
  comparableMeasureText,
  fieldShouldStepDown,
  fontFitBudget,
  fontFitSlack,
  fontMeasureClass,
  measurementLooksCollapsed,
  pickFontStep,
} from "../../components/ui/font-step";
import { FontProbes } from "../../components/ui/textarea";

export interface SourceHighlightRange {
  start: number;
  end: number;
}

export interface QuickTranslateSourceHandle {
  focus(): void;
  blur(): void;
  setSelection(start: number, end: number): void;
}

export type SourceInputHandle = QuickTranslateSourceHandle;

export interface QuickTranslateSourceEditorProps {
  testID?: string;
  ref?: (handle: QuickTranslateSourceHandle | null) => void;
  value: string;
  /** Changes only when a new translation replaces the source and starts a fresh edit history. */
  historyKey?: number;
  placeholder?: string;
  accessibilityLabel?: string;
  highlightRange?: SourceHighlightRange | null;
  frameless?: boolean;
  singleLine?: boolean;
  maxHeight?: number;
  editable?: boolean;
  autoFocus?: boolean;
  initialFontStep?: number;
  class?: string;
  inputClass?: string;
  measureClass?: string;
  onChangeText?: (text: string) => void;
  /** An image pasted into the field. The editor inserts nothing for it. */
  onPasteImage?: (png: Uint8Array) => void;
  onSubmitEditing?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onSelectionChange?: (selection?: { anchor: number; head: number; empty: boolean }) => void;
  onTextSelectionChange?: (selection: QuickTranslateTextSelection | null) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
  onCompositionChange?: (composing: boolean) => void;
  onFontStepChange?: (stepIndex: number) => void;
  escapeHandled?: boolean;
}

interface ParagraphMeta {
  normStart: number;
  normEnd: number;
  docContentStart: number;
}

export interface SourceProjection {
  raw: string;
  normalized: string;
  rawToNorm: number[];
  paragraphs: string[];
  paragraphMeta: ParagraphMeta[];
}

interface PlainDocJson {
  type: "doc";
  content: {
    type: "paragraph";
    content?: { type: "text"; text: string }[];
  }[];
}

const SOURCE_SCHEMA = defineSchema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
  },
});

const HIGHLIGHT_DECORATION_KEY = "quick-translate-sentence-highlight";
const ASCII_CR = 13;
const ASCII_LF = 10;

/** Builds a raw UTF-16 -> normalized UTF-16 -> ProseMirror paragraph position map. */
export function buildSourceProjection(raw: string): SourceProjection {
  const rawToNorm = Array.from<number>({ length: raw.length + 1 });
  let normalized = "";
  let normPos = 0;

  for (let i = 0; i < raw.length;) {
    const code = raw.charCodeAt(i);
    if (code === ASCII_CR && i + 1 < raw.length && raw.charCodeAt(i + 1) === ASCII_LF) {
      rawToNorm[i] = normPos;
      rawToNorm[i + 1] = normPos;
      normalized += "\n";
      normPos += 1;
      i += 2;
      continue;
    }
    rawToNorm[i] = normPos;
    normalized += code === ASCII_CR ? "\n" : raw[i];
    normPos += 1;
    i += 1;
  }
  rawToNorm[raw.length] = normPos;

  const paragraphs = normalized.split("\n");
  const paragraphMeta: ParagraphMeta[] = [];
  let normCursor = 0;
  let docCursor = 1;
  for (const line of paragraphs) {
    paragraphMeta.push({
      normStart: normCursor,
      normEnd: normCursor + line.length,
      docContentStart: docCursor,
    });
    normCursor += line.length + 1;
    docCursor += line.length + 2;
  }

  return { raw, normalized, rawToNorm, paragraphs, paragraphMeta };
}

function normOffsetToDocPos(projection: SourceProjection, normOffset: number): number {
  const clamped = Math.max(0, Math.min(projection.normalized.length, normOffset));
  for (const meta of projection.paragraphMeta) {
    if (clamped <= meta.normEnd) {
      return meta.docContentStart + (clamped - meta.normStart);
    }
  }
  const last = projection.paragraphMeta[projection.paragraphMeta.length - 1];
  return last ? last.docContentStart + (last.normEnd - last.normStart) : 1;
}

export function rawOffsetToDocPos(projection: SourceProjection, rawOffset: number): number {
  const clamped = Math.max(0, Math.min(projection.raw.length, rawOffset));
  return normOffsetToDocPos(projection, projection.rawToNorm[clamped] ?? 0);
}

/** Maps a half-open UTF-16 source range to ProseMirror positions, returning null if blank/empty. */
export function rawRangeToDocRange(
  projection: SourceProjection,
  range: SourceHighlightRange | null | undefined,
): { from: number; to: number } | null {
  if (!range || range.end <= range.start) return null;
  const start = Math.max(0, Math.min(projection.raw.length, range.start));
  const end = Math.max(start, Math.min(projection.raw.length, range.end));
  const normFrom = projection.rawToNorm[start] ?? 0;
  const normTo = projection.rawToNorm[end] ?? normFrom;
  if (normTo <= normFrom) return null;
  if (!projection.normalized.slice(normFrom, normTo).replace(/\n/g, "").length) {
    return null;
  }
  const from = normOffsetToDocPos(projection, normFrom);
  const to = normOffsetToDocPos(projection, normTo);
  return to > from ? { from, to } : null;
}

function buildPlainDocJson(paragraphs: readonly string[]): PlainDocJson {
  const lines = paragraphs.length > 0 ? paragraphs : [""];
  return {
    type: "doc",
    content: lines.map((line) =>
      line.length > 0
        ? { type: "paragraph", content: [{ type: "text", text: line }] }
        : { type: "paragraph" },
    ),
  };
}

function readSessionPlainText(session: RichEditorSession): string {
  return session.textBetween(undefined, undefined, "\n");
}

interface RawPageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function readPageBox(value: unknown): RawPageBox | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const { x, y, width, height } = candidate;
  if (
    typeof x === "number" &&
    typeof y === "number" &&
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(width) &&
    Number.isFinite(height)
  ) {
    return { x, y, width, height };
  }
  return null;
}

function unionPageBounds(fromRaw: unknown, toRaw: unknown): Bounds | null {
  const from = readPageBox(fromRaw);
  const to = readPageBox(toRaw);
  if (from && to) {
    const left = Math.min(from.x, to.x);
    const top = Math.min(from.y, to.y);
    const right = Math.max(from.x + from.width, to.x + to.width);
    const bottom = Math.max(from.y + from.height, to.y + to.height);
    return {
      origin: { x: left, y: top },
      size: { width: Math.max(1, right - left), height: Math.max(1, bottom - top) },
    };
  }
  const single = from ?? to;
  if (!single) return null;
  return {
    origin: { x: single.x, y: single.y },
    size: { width: Math.max(1, single.width), height: Math.max(1, single.height) },
  };
}

const log = createLogger("quick-translate/caret");
let nextEditorId = 0;
const FOCUS_SETTLE_MS = 1200;

interface SourceEditorInstanceProps {
  editor: QuickTranslateSourceEditorProps;
  autoFocus: boolean;
  onHandle: (handle: QuickTranslateSourceHandle | null) => void;
  onFocusChange: (focused: boolean) => void;
}

export function QuickTranslateSourceEditor(props: QuickTranslateSourceEditorProps) {
  let activeInstance = 0;
  let activeHandle: QuickTranslateSourceHandle | null = null;
  let focusedInstance = 0;
  let nextInstance = 0;
  const handle: QuickTranslateSourceHandle = {
    focus: () => activeHandle?.focus(),
    blur: () => activeHandle?.blur(),
    setSelection: (start, end) => activeHandle?.setSelection(start, end),
  };
  const updateHandle = (instance: number, next: QuickTranslateSourceHandle | null) => {
    if (next) {
      activeInstance = instance;
      activeHandle = next;
      props.ref?.(handle);
      return;
    }
    if (activeInstance !== instance) return;
    activeInstance = 0;
    activeHandle = null;
    props.ref?.(null);
  };

  return (
    <Each of={[props.historyKey ?? 0]} key={(key) => key}>
      {() => {
        const instance = ++nextInstance;
        return (
          <SourceEditorInstance
            editor={props}
            autoFocus={Boolean(props.autoFocus) || focusedInstance !== 0}
            onHandle={(next) => updateHandle(instance, next)}
            onFocusChange={(focused) => {
              if (focused) focusedInstance = instance;
              else if (focusedInstance === instance) focusedInstance = 0;
            }}
          />
        );
      }}
    </Each>
  );
}

function SourceEditorInstance(props: SourceEditorInstanceProps) {
  const editor = props.editor;
  let activeProjection = buildSourceProjection(editor.value);
  let lastRawValue = editor.value;
  let lastNormalizedValue = activeProjection.normalized;
  let syncingExternal = false;
  let editorRef: RichEditorRef | null = null;
  let hasNonEmptySelection = false;
  // Captured keys are consumed natively and reported in a later JS turn, so the report can
  // outlive this editor (the popup collapses or rebuilds it while the user keeps typing).
  let disposed = false;

  const docRevision = signal(0);
  const editorFocused = signal(false);
  const composing = signal(false);
  const fieldWidth = signal(0);
  const contentHeight = signal(0);
  const probeHeights = signal<number[]>(FONT_SIZE_STEPS.map(() => 0));
  const initialStep = clampFontStep(editor.initialFontStep ?? LARGEST_FONT_STEP);
  const stepIndex = signal(initialStep);
  let lastSteppedText = editor.value;
  let lastSteppedWidth = 0;
  let maxAllowedStep = LARGEST_FONT_STEP;

  const shiftEnterPlugin = keymap({
    "Shift-Enter": command("splitBlock"),
  });

  // The editor's keymap names chords with a hyphen, and it resolves `Mod` once: naming each
  // platform's select-all keeps the editor responding when the window runs another key map.
  // History supplies the undo stack, but its key bindings belong to the starter kit.
  const editingKeymap = keymap({
    "Mod-a": selectAll(),
    "Ctrl-a": selectAll(),
    "Cmd-a": selectAll(),
    "Mod-z": undo(),
    "Shift-Mod-z": redo(),
    "Mod-y": redo(),
  });

  const enterPlugin = new RichEditorPlugin("quick-translate-source-enter");
  enterPlugin.captureKeys(["Enter"], (key) => {
    if (disposed || key !== "Enter") return;
    if (!composing()) {
      editor.onSubmitEditing?.();
    }
  });
  const highlightPlugin = new RichEditorPlugin(HIGHLIGHT_DECORATION_KEY);

  const session = createRichEditor({
    schema: SOURCE_SCHEMA,
    content: buildPlainDocJson(activeProjection.paragraphs),
    format: "json",
    plugins: [
      editingKeymap,
      shiftEnterPlugin,
      enterPlugin,
      highlightPlugin,
      history(),
      baseKeymap(),
    ],
  });

  const editorId = ++nextEditorId;
  const win = currentWindow();
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let traceNextChange = true;
  let selectionEmpty: boolean | undefined;

  // Do not subscribe the popup's focus effect to diagnostic reads or log source text.
  function traceCaret(event: string) {
    if (disposed || untracked(logLevel) !== "info") return;
    untracked(() => {
      const { anchor, head, type } = session.selection;
      log.info(event, {
        editorId,
        attached: editorRef !== null,
        windowFocused: win.state()?.focused,
        sessionFocused: session.isFocused,
        callbackFocused: editorFocused(),
        editable: editor.editable ?? true,
        sessionEditable: session.isEditable,
        composing: composing(),
        selectionType: type,
        empty: head !== undefined && head === anchor,
        caret: head === undefined ? null : readPageBox(session.pageCoordsAtPos(head)),
      });
    });
  }

  const syncExternalValue = (nextRaw: string) => {
    if (disposed || nextRaw === lastRawValue) return;
    const nextProj = buildSourceProjection(nextRaw);
    lastRawValue = nextRaw;
    activeProjection = nextProj;
    const currentNorm = readSessionPlainText(session);
    if (nextProj.normalized !== currentNorm) {
      syncingExternal = true;
      try {
        session.setContent(buildPlainDocJson(nextProj.paragraphs), "json");
      } finally {
        syncingExternal = false;
      }
    }
    lastNormalizedValue = nextProj.normalized;
  };

  const handle: QuickTranslateSourceHandle = {
    focus() {
      if (disposed) return;
      traceCaret("focus-request");
      if (editorRef) editorRef.focus();
      else session.focus();
      if (untracked(logLevel) === "info") {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => traceCaret("settled"), FOCUS_SETTLE_MS);
      }
    },
    blur() {
      if (disposed) return;
      if (editorRef) editorRef.blur();
      else session.blur();
    },
    setSelection(start: number, end: number) {
      if (disposed) return;
      syncExternalValue(editor.value);
      const from = rawOffsetToDocPos(activeProjection, start);
      const to = rawOffsetToDocPos(activeProjection, end);
      editorRef?.setSelection(from, to);
      traceCaret("selection-request");
    },
  };

  effect(() => {
    enterPlugin.capturing = Boolean(editor.onSubmitEditing || editor.singleLine);
  });

  const applyHighlightDecorations = (range: SourceHighlightRange | null | undefined) => {
    if (disposed) return;
    const mapped = rawRangeToDocRange(activeProjection, range);
    session.setDecorations(
      HIGHLIGHT_DECORATION_KEY,
      mapped
        ? [
            {
              from: mapped.from,
              to: mapped.to,
              kind: "inline",
              attrs: { class: "bg-brand-soft" },
            },
          ]
        : [],
    );
  };

  // Sync external `value` and sentence highlight decorations in order so CRLF projections match.
  effect(() => {
    const nextRaw = editor.value;
    const range = editor.highlightRange;
    docRevision();
    syncExternalValue(nextRaw);
    applyHighlightDecorations(range);
  });

  effect(() => {
    const text = editor.value;
    const width = fieldWidth();
    const heights = probeHeights();
    const scale = fontScale();
    const budget = editor.maxHeight ?? fontFitBudget(scale);
    const slack = editor.maxHeight !== undefined ? FONT_FIT_SLACK_POINTS : fontFitSlack(scale);
    if (!text) {
      maxAllowedStep = LARGEST_FONT_STEP;
      lastSteppedText = "";
      lastSteppedWidth = width;
      const currentStep = untracked(stepIndex);
      if (currentStep !== LARGEST_FONT_STEP) {
        untracked(() => {
          stepIndex.set(LARGEST_FONT_STEP);
          editor.onFontStepChange?.(LARGEST_FONT_STEP);
        });
      }
      return;
    }
    if (width <= 0) return;

    if (text !== lastSteppedText || Math.abs(width - lastSteppedWidth) > 1) {
      lastSteppedText = text;
      lastSteppedWidth = width;
      maxAllowedStep = LARGEST_FONT_STEP;
    }

    const picked = pickFontStep(heights, budget, slack);
    let nextStep = Math.min(picked, maxAllowedStep);
    const actualHeight = contentHeight();
    const probeHeight = heights[nextStep] ?? 0;
    if (
      nextStep > 0 &&
      actualHeight > budget + slack &&
      (probeHeight <= 0 ||
        fieldShouldStepDown(
          actualHeight,
          probeHeight,
          budget + slack,
          nextStep,
          FONT_STEP_POINTS[nextStep] ?? FONT_STEP_POINTS[0],
        ))
    ) {
      nextStep -= 1;
      maxAllowedStep = Math.min(maxAllowedStep, nextStep);
    }
    if (nextStep !== untracked(stepIndex)) {
      untracked(() => {
        stepIndex.set(nextStep);
        editor.onFontStepChange?.(nextStep);
      });
    }
  });

  cleanup(() => {
    traceCaret("dispose");
    clearTimeout(settleTimer);
    disposed = true;
    props.onHandle(null);
    session.dispose();
  });

  // Pass focus navigation and popup dismiss keys past RichEditor's keymap in plain text mode.
  effect(() => {
    if (!editorFocused() || composing()) return;
    const bindings: Record<string, () => void> = {
      tab: () => {},
      "shift+tab": () => {},
    };
    if (!editor.escapeHandled) {
      bindings.escape = () => {};
    }
    const unbind = appKeymap.bind(bindings, {
      when: "always",
      overFocused: true,
      passThrough: true,
    });
    cleanup(unbind);
  });

  const editable = () => editor.editable ?? true;
  const stepClass = () => FONT_SIZE_STEPS[stepIndex()] ?? FONT_SIZE_STEPS[0];
  const fontWeightClass = () => (editor.frameless && stepIndex() >= 2 ? "font-medium" : "");
  const rootClass = () => {
    const minHeight = editor.inputClass ?? "min-h-24";
    if (editor.frameless) {
      return `w-full bg-transparent ${minHeight}`;
    }
    return `w-full rounded-xl border border-input bg-background px-3 py-2 focus-within:border-ring ${minHeight}`;
  };
  const measureClass = () => editor.measureClass ?? fontMeasureClass(editor.inputClass);

  return (
    <View
      disabled={!editable()}
      class={`relative ${!editable() ? "opacity-60" : ""} ${editor.class ?? "w-full"}`}
      onLayout={({ bounds }) => {
        if (bounds.size.width > 0 && bounds.size.width !== fieldWidth()) {
          fieldWidth.set(bounds.size.width);
        }
      }}
    >
      <FontProbes
        text={editor.value}
        width={fieldWidth()}
        frameless={Boolean(editor.frameless)}
        measureClass={measureClass()}
        onHeight={(index, height, measured) => {
          if (comparableMeasureText(measured) !== comparableMeasureText(editor.value)) return;
          if (measurementLooksCollapsed(measured, fieldWidth(), height, index)) return;
          probeHeights.update((prev: number[]) => {
            if (prev[index] === height) return prev;
            const next = [...prev];
            next[index] = height;
            return next;
          });
        }}
      />
      <RichEditor
        testID={editor.testID ?? "quick-translate-source"}
        ref={(node) => {
          editorRef = node;
          traceCaret(node ? "attach" : "detach");
          props.onHandle(node ? handle : null);
        }}
        editor={session}
        editable={editable()}
        autoFocus={props.autoFocus}
        placeholder={editor.placeholder}
        accessibilityLabel={editor.accessibilityLabel}
        classes={{
          root: rootClass(),
          placeholder: `${stepClass()} ${fontWeightClass()} text-muted-foreground`,
          nodes: {
            paragraph: `${stepClass()} ${fontWeightClass()} text-foreground`,
          },
        }}
        styles={{
          // Runtime font-step metrics and caller maxHeight budget cannot use static utilities.
          root: editor.maxHeight !== undefined ? { maxHeight: editor.maxHeight } : undefined,
          nodes: {
            paragraph: {
              fontSize: FONT_STEP_POINTS[stepIndex()],
              lineHeight: FONT_STEP_LINE_HEIGHTS[stepIndex()],
            },
          },
        }}
        onPasteFiles={
          editor.onPasteImage
            ? (event) => {
                const image = event.paste.files.find(
                  (file) => file.mime.startsWith("image/") && file.data.byteLength > 0,
                );
                if (image) editor.onPasteImage?.(new Uint8Array(image.data));
              }
            : undefined
        }
        onChange={() => {
          if (disposed) return;
          docRevision.update((n: number) => n + 1);
          if (syncingExternal) return;
          const nextNorm = readSessionPlainText(session);
          if (nextNorm === lastNormalizedValue) return;
          if (traceNextChange) {
            traceCaret("change");
            traceNextChange = false;
          }
          lastNormalizedValue = nextNorm;
          lastRawValue = nextNorm;
          activeProjection = buildSourceProjection(nextNorm);
          applyHighlightDecorations(editor.highlightRange);
          editor.onChangeText?.(nextNorm);
        }}
        onContentSizeChange={({ contentSize }) => {
          if (contentSize.height !== contentHeight()) {
            contentHeight.set(contentSize.height);
          }
        }}
        onSelectionChange={({ selection }) => {
          if (selectionEmpty !== selection.empty) {
            selectionEmpty = selection.empty;
            traceCaret("selection");
          }
          editor.onSelectionChange?.({
            anchor: selection.anchor,
            head: selection.head,
            empty: selection.empty,
          });
          if (selection.empty) {
            hasNonEmptySelection = false;
            editor.onTextSelectionChange?.(null);
            return;
          }
          const from = Math.min(selection.anchor, selection.head);
          const to = Math.max(selection.anchor, selection.head);
          const text = session.textBetween(from, to, "\n");
          hasNonEmptySelection = text.length > 0;
          if (!editor.onTextSelectionChange) return;
          if (!text) {
            editor.onTextSelectionChange(null);
            return;
          }
          const start = session.textBetween(0, from, "\n").length;
          editor.onTextSelectionChange({
            text,
            start,
            end: start + text.length,
            pageBounds: unionPageBounds(session.pageCoordsAtPos(from), session.pageCoordsAtPos(to)),
          });
        }}
        onContextMenu={(event) => {
          if (hasNonEmptySelection && editor.selectionMenu && editor.selectionMenu.length > 0) {
            void Menu.popup(editor.selectionMenu, event.pagePosition);
          }
        }}
        onFocus={() => {
          editorFocused.set(true);
          props.onFocusChange(true);
          traceNextChange = true;
          traceCaret("focus");
          editor.onFocus?.();
        }}
        onBlur={() => {
          editorFocused.set(false);
          props.onFocusChange(false);
          traceNextChange = true;
          traceCaret("blur");
          editor.onBlur?.();
        }}
        onCompositionChange={({ composing: nextComposing }) => {
          composing.set(nextComposing);
          traceCaret("composition");
          editor.onCompositionChange?.(nextComposing);
        }}
      />
    </View>
  );
}
