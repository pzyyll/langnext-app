import { defineTool } from "@earendil-works/pi-durable";
import {
  AiDocumentNative,
  ImageTranslationNative,
  PaddleOcrNative,
  type AiDocumentFormat,
  type ComposeRegion,
} from "langnext-native";
import { isLanguageId, type LanguageId } from "../../../framework/languages";
import { documentExtension } from "../route";
import { type AiDraftKind, type AiWorkspace } from "./ai-store";
import { isTaskRelativePath } from "./workspace-path";
import {
  beginTimelineOperation,
  clearTimelineOperation,
  createTimelineTool,
  rejectTimelineOperation,
  succeedTimelineOperation,
  type AiTimelineOperation,
  type AiTimelineSnapshot,
  type AiTimelineState,
  type AiTimelineUnit,
} from "./timeline";

export type AiTimelineUnitAlias = AiTimelineUnit;

/** Real document operations observed by the host; bound to the active Timeline step at start. */
export type AiDocumentOperation = AiTimelineOperation;

/** Content-free execution facts emitted where document work actually happens. */
export type AiDocumentExecutionEvent =
  | {
      type: "operation-start";
      operation: AiDocumentOperation;
      stepId: string;
      retries?: number;
    }
  | {
      type: "operation-rejected";
      operation: AiDocumentOperation;
      stepId: string;
      reason: "native" | "storage";
    }
  | { type: "operation-succeeded"; operation: AiDocumentOperation; stepId: string }
  | {
      type: "workspace-write";
      stepId: string;
      target: "candidate-output" | "typst-source" | "other";
      correction: boolean;
    };

/** The validated output published by one successful `doc_finalize`. */
export interface AiFinalizedOutput {
  readonly bytes: Uint8Array;
  readonly format: AiDocumentFormat;
  readonly byteLength: number;
  readonly targetLanguage: LanguageId;
  readonly sourceLanguage: LanguageId;
  readonly detectedSourceLanguage?: LanguageId;
  readonly summary?: string;
}

/** Mutable task state shared by the tools of one job invocation. */
export interface AiDocumentToolState {
  readonly handle: number;
  readonly format: AiDocumentFormat;
  readonly sourceLanguage: LanguageId;
  readonly targetLanguage: LanguageId;
  readonly workspace: AiWorkspace;
  readonly isCancelled: () => boolean;
  readonly sourceBytes: Uint8Array;
  timeline: AiTimelineState | null;
  /** True only when a committed plan existed when the current provider request was sent. */
  roundHasPlan?: boolean;
  readonly onTimeline?: (snapshot: AiTimelineSnapshot) => void;
  readonly persistTimeline?: (state: AiTimelineState) => Promise<void>;
  readonly onDocumentEvent?: (event: AiDocumentExecutionEvent) => void;
  /** Last text output path rejected by validation; matched inside the job only. */
  rejectedOutputPath?: string | null;
  /** Whether a PDF Typst compilation was rejected and awaits source correction. */
  typstRejected?: boolean;
  onFinalized?: (output: AiFinalizedOutput) => Promise<void>;
  createDraft?: (draft: {
    bytes: Uint8Array;
    kind: AiDraftKind;
    extension: string;
    mimeType: string;
    metaJson: string;
  }) => Promise<string>;
  readDraft?: (draftId: string) => Promise<{ bytes: Uint8Array } | null>;
  createAsset?: (asset: {
    mimeType: string;
    width: number;
    height: number;
    bytes: Uint8Array;
  }) => Promise<string>;
  readAsset?: (
    assetId: string,
  ) => Promise<{ mimeType: string; width: number; height: number; bytes: Uint8Array } | null>;
  finalized: AiFinalizedOutput | null;
  invalidFinalize: boolean;
}

function isOfficeFormat(format: AiDocumentFormat): boolean {
  return format === "docx" || format === "xlsx" || format === "pptx";
}

function requiresDraftFinalize(format: AiDocumentFormat): boolean {
  return format === "pdf" || isOfficeFormat(format);
}

function finalizeCorrection(format: AiDocumentFormat): string {
  if (requiresDraftFinalize(format)) {
    return `doc_finalize for ${format.toUpperCase()} accepts only a draft. Use the format's edit, overlay, Typst or assembly tool and pass source { kind: "draft", draftId }.`;
  }
  return `doc_finalize for ${format === "markdown" ? "Markdown" : "TXT"} accepts only a workspace file. Write the complete translated text and pass source { kind: "workspace_file", path }.`;
}

function officeMime(format: AiDocumentFormat): string {
  if (format === "xlsx") {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }
  if (format === "pptx") {
    return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
}

function textContent(text: string): { type: "text"; text: string } {
  return { type: "text", text };
}

function errorResult(text: string) {
  return { isError: true, output: [textContent(text)] };
}

function jsonResult(value: unknown) {
  return { output: [textContent(JSON.stringify(value))] };
}

function cancelledResult() {
  return errorResult("The job was cancelled.");
}

async function commitTimelineState(
  state: AiDocumentToolState,
  next: AiTimelineState,
): Promise<boolean> {
  const previous = state.timeline;
  state.timeline = next;
  if (!state.persistTimeline) return true;
  try {
    await state.persistTimeline(next);
    return true;
  } catch {
    state.timeline = previous;
    return false;
  }
}

function activeStepId(state: AiDocumentToolState): string | null {
  return state.timeline?.snapshot.currentId ?? null;
}

async function startDocumentOperation(
  state: AiDocumentToolState,
  operation: AiDocumentOperation,
): Promise<string | null> {
  const stepId = activeStepId(state);
  if (stepId === null) return null;
  const next = beginTimelineOperation(state.timeline, operation, stepId);
  if (next === null) return null;
  if (!(await commitTimelineState(state, next))) return null;
  const running = next.snapshot.operation;
  state.onDocumentEvent?.({
    type: "operation-start",
    operation,
    stepId,
    ...(running.status === "running" && running.retries !== undefined
      ? { retries: running.retries }
      : {}),
  });
  return stepId;
}

async function rejectDocumentOperation(
  state: AiDocumentToolState,
  operation: AiDocumentOperation,
  stepId: string,
  reason: "native" | "storage",
  options: { readonly outputRef?: string } = {},
): Promise<void> {
  const next = rejectTimelineOperation(state.timeline, operation, stepId, reason, options);
  if (next !== null && next !== state.timeline) {
    if (!(await commitTimelineState(state, next))) return;
  }
  state.onDocumentEvent?.({ type: "operation-rejected", operation, stepId, reason });
}

async function succeedDocumentOperation(
  state: AiDocumentToolState,
  operation: AiDocumentOperation,
  stepId: string,
): Promise<boolean> {
  const next = succeedTimelineOperation(state.timeline, operation, stepId);
  if (next === null) return false;
  if (next !== state.timeline && !(await commitTimelineState(state, next))) return false;
  state.onDocumentEvent?.({ type: "operation-succeeded", operation, stepId });
  return true;
}

async function abandonDocumentOperation(state: AiDocumentToolState): Promise<void> {
  const next = clearTimelineOperation(state.timeline);
  if (next !== null && next !== state.timeline) await commitTimelineState(state, next);
}

function emitWorkspaceWrite(state: AiDocumentToolState, path: string) {
  const stepId = activeStepId(state);
  if (stepId === null) return;
  const extension = documentExtension(path);
  if (state.format === "pdf" && extension === "typ") {
    state.onDocumentEvent?.({
      type: "workspace-write",
      stepId,
      target: "typst-source",
      correction: state.typstRejected === true,
    });
    return;
  }
  const expected = state.format === "markdown" ? "md" : state.format === "txt" ? "txt" : null;
  if (expected !== null && extension === expected) {
    state.onDocumentEvent?.({
      type: "workspace-write",
      stepId,
      target: "candidate-output",
      correction: state.rejectedOutputPath != null && state.rejectedOutputPath === path,
    });
    return;
  }
  state.onDocumentEvent?.({ type: "workspace-write", stepId, target: "other", correction: false });
}

function isStopped(state: AiDocumentToolState, context: { readonly abortSignal?: AbortSignal }) {
  return state.isCancelled() || context.abortSignal?.aborted === true;
}

async function prepareToolCall(
  state: AiDocumentToolState,
  context: { readonly abortSignal?: AbortSignal },
): Promise<boolean> {
  return !isStopped(state, context);
}

interface LineRangeArg {
  start: number;
  end: number;
}

function parseLineRange(raw: unknown): LineRangeArg | null | "invalid" {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object") return "invalid";
  const value = raw as { start?: unknown; end?: unknown };
  if (
    typeof value.start !== "number" ||
    typeof value.end !== "number" ||
    !Number.isInteger(value.start) ||
    !Number.isInteger(value.end)
  ) {
    return "invalid";
  }
  return { start: value.start, end: value.end };
}

function createInspectTool(state: AiDocumentToolState) {
  return defineTool({
    name: "doc_inspect",
    description:
      "Inspect the source document: format, line count, bounded language sample, summary, outline and protected spans.",
    parameters: {
      type: "object",
      properties: {
        includeOutline: { type: "boolean" },
      },
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const includeOutline = (args as { includeOutline?: unknown }).includeOutline === true;
      const result = await AiDocumentNative.inspect(state.handle, { includeOutline });
      if (result.status !== "ok") {
        return errorResult(`The source could not be inspected (${result.status}).`);
      }
      return jsonResult(result);
    },
  });
}

function createExtractTool(state: AiDocumentToolState) {
  return defineTool({
    name: "doc_extract",
    description:
      "Read a bounded slice of the source document. Provide a one-based inclusive line range, or omit it for the start. When a slice has hasMore, continue from its nextLine with lineOffset set to nextLineOffset (a zero-based UTF-8 byte offset within that line).",
    outputLimits: { maxBytes: 512 * 1024 },
    parameters: {
      type: "object",
      properties: {
        lineRange: {
          type: "object",
          properties: {
            start: { type: "integer", minimum: 1 },
            end: { type: "integer", minimum: 1 },
          },
          required: ["start", "end"],
          additionalProperties: false,
        },
        lineOffset: {
          type: "integer",
          minimum: 0,
          description:
            "Zero-based UTF-8 byte offset within the first requested line; use nextLineOffset from a capped slice.",
        },
        part: { type: "string" },
        blockRange: {
          type: "object",
          properties: {
            start: { type: "integer", minimum: 1 },
            end: { type: "integer", minimum: 1 },
          },
          required: ["start", "end"],
          additionalProperties: false,
        },
        sheetRange: { type: "string" },
      },
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        lineRange?: unknown;
        lineOffset?: unknown;
        part?: unknown;
        blockRange?: unknown;
        sheetRange?: unknown;
      };
      const lineRange = parseLineRange(raw.lineRange);
      const blockRange = parseLineRange(raw.blockRange);
      if (lineRange === "invalid" || blockRange === "invalid") {
        return errorResult("Ranges must contain integer start and end values.");
      }
      let lineOffset: number | undefined;
      if (raw.lineOffset !== undefined && raw.lineOffset !== null) {
        if (
          typeof raw.lineOffset !== "number" ||
          !Number.isInteger(raw.lineOffset) ||
          raw.lineOffset < 0
        ) {
          return errorResult("lineOffset must be a non-negative integer UTF-8 byte offset.");
        }
        lineOffset = raw.lineOffset;
      }
      const part = typeof raw.part === "string" && raw.part.length > 0 ? raw.part : undefined;
      const sheetRange =
        typeof raw.sheetRange === "string" && raw.sheetRange.length > 0
          ? raw.sheetRange
          : undefined;
      const result = await AiDocumentNative.extract(state.handle, {
        ...(lineRange === null ? {} : { lineRange }),
        ...(lineOffset === undefined ? {} : { lineOffset }),
        ...(part ? { part } : {}),
        ...(blockRange === null ? {} : { blockRange }),
        ...(sheetRange ? { sheetRange } : {}),
      });
      if (result.status !== "ok" || result.slices.length === 0) {
        return errorResult(`The source could not be read (${result.status}).`);
      }
      return jsonResult({ status: result.status, slices: result.slices });
    },
  });
}

function createWorkspaceFileTool(state: AiDocumentToolState) {
  return defineTool({
    name: "workspace_file",
    description:
      "Read, write or exact-edit a UTF-8 text file at a task-relative virtual path in the task workspace. Pass content to write; pass oldText and newText to replace one exact occurrence; omit both to read.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Task-relative virtual path, such as out.txt" },
        content: { type: "string", description: "Complete UTF-8 file content to write" },
        oldText: { type: "string", description: "Exact existing text to replace" },
        newText: { type: "string", description: "Replacement text for oldText" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        path?: unknown;
        content?: unknown;
        oldText?: unknown;
        newText?: unknown;
      };
      const path = typeof raw.path === "string" ? raw.path : "";
      if (!isTaskRelativePath(path)) {
        return errorResult("Path must be a task-relative virtual path.");
      }
      if (typeof raw.content === "string") {
        const bytes = await state.workspace.write(path, raw.content);
        emitWorkspaceWrite(state, path);
        return jsonResult({ ok: true, path, byteLength: bytes });
      }
      if (typeof raw.oldText === "string" && typeof raw.newText === "string") {
        if (raw.oldText.length === 0) {
          return errorResult("oldText must not be empty.");
        }
        const result = await state.workspace.edit(path, raw.oldText, raw.newText);
        if (!result.ok) {
          if (result.reason === "missing") {
            return errorResult("The workspace file does not exist.");
          }
          if (result.reason === "not-found") {
            return errorResult("oldText was not found in the workspace file.");
          }
          return errorResult("oldText matches more than once; provide a unique exact edit.");
        }
        emitWorkspaceWrite(state, path);
        return jsonResult({ ok: true, path, lineRange: result.lineRange });
      }
      if (raw.content !== undefined || raw.oldText !== undefined || raw.newText !== undefined) {
        return errorResult(
          "Provide content to write, oldText and newText to edit, or neither to read.",
        );
      }
      const content = await state.workspace.read(path);
      if (content === null) {
        return errorResult("The workspace file does not exist.");
      }
      return jsonResult({
        ok: true,
        path,
        content,
        byteLength: new TextEncoder().encode(content).byteLength,
      });
    },
  });
}

function createWorkspaceListTool(state: AiDocumentToolState) {
  return defineTool({
    name: "workspace_list",
    description:
      "List task workspace files with their task-relative virtual paths and byte lengths.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    execute: async (_args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const files = await state.workspace.list();
      return jsonResult({ ok: true, files });
    },
  });
}

function createWorkspaceDeleteTool(state: AiDocumentToolState) {
  return defineTool({
    name: "workspace_delete",
    description: "Delete one file at a task-relative virtual path from the task workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Task-relative virtual path" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as { path?: unknown };
      const path = typeof raw.path === "string" ? raw.path : "";
      if (!isTaskRelativePath(path)) {
        return errorResult("Path must be a task-relative virtual path.");
      }
      const deleted = await state.workspace.delete(path);
      if (!deleted) {
        return errorResult("The workspace file does not exist.");
      }
      return jsonResult({ ok: true, path });
    },
  });
}

function createFinalizeTool(state: AiDocumentToolState) {
  const draftOnly = requiresDraftFinalize(state.format);
  const correction = finalizeCorrection(state.format);
  return defineTool({
    name: "doc_finalize",
    description: draftOnly
      ? `Validate and publish the final translated ${state.format.toUpperCase()} document from a draft. Pass source { kind: "draft", draftId } returned by the format's editing, overlay, Typst or assembly tool. Only a successful call publishes a result.`
      : `Validate and publish the final translated ${state.format === "markdown" ? "Markdown" : "TXT"} document from a workspace file. Pass source { kind: "workspace_file", path }. Only a successful call publishes a result.`,
    parameters: {
      type: "object",
      properties: {
        source: draftOnly
          ? {
              type: "object",
              description:
                "Final translated draft from doc_apply_edits or the PDF overlay, Typst or assembly tool.",
              properties: {
                kind: { type: "string", enum: ["draft"] },
                draftId: {
                  type: "string",
                  description: "Draft ID returned by the format tool.",
                },
              },
              required: ["kind", "draftId"],
              additionalProperties: false,
            }
          : {
              type: "object",
              description: "Completed translated text file in the task workspace.",
              properties: {
                kind: { type: "string", enum: ["workspace_file"] },
                path: {
                  type: "string",
                  description: "Task-relative path of the completed translated text file.",
                },
              },
              required: ["kind", "path"],
              additionalProperties: false,
            },
        detectedSourceLanguage: { type: "string" },
        summary: { type: "string" },
      },
      required: ["source"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        source?: { kind?: unknown; path?: unknown; draftId?: unknown };
        detectedSourceLanguage?: unknown;
        summary?: unknown;
      };
      let bytes: Uint8Array;
      let workspacePath: string | null = null;
      if (
        (draftOnly && raw.source?.kind !== "draft") ||
        (!draftOnly && raw.source?.kind !== "workspace_file")
      ) {
        return errorResult(correction);
      }
      if (raw.source?.kind === "workspace_file") {
        const path = typeof raw.source.path === "string" ? raw.source.path : "";
        if (!isTaskRelativePath(path)) {
          return errorResult("Path must be a task-relative virtual path.");
        }
        const content = await state.workspace.read(path);
        if (content === null) {
          return errorResult("The workspace file does not exist.");
        }
        workspacePath = path;
        bytes = new TextEncoder().encode(content);
      } else if (raw.source?.kind === "draft") {
        const draftId = typeof raw.source.draftId === "string" ? raw.source.draftId : "";
        if (draftId.length === 0 || !state.readDraft) {
          return errorResult("The requested source is not available.");
        }
        const draft = await state.readDraft(draftId);
        if (!draft) {
          return errorResult("The requested source is not available.");
        }
        bytes = draft.bytes;
      } else {
        return errorResult("The requested source is not available.");
      }
      if (isStopped(state, context)) return cancelledResult();
      const operationStepId = await startDocumentOperation(state, "validate-output");
      if (operationStepId === null) {
        return errorResult("The Timeline is not ready to validate the output.");
      }
      const exported = await AiDocumentNative.exportOutput(state.handle, state.format, bytes);
      if (isStopped(state, context)) {
        await abandonDocumentOperation(state);
        return cancelledResult();
      }
      if (!exported.ok || !exported.bytes) {
        if (workspacePath !== null) state.rejectedOutputPath = workspacePath;
        await rejectDocumentOperation(
          state,
          "validate-output",
          operationStepId,
          "native",
          workspacePath !== null ? { outputRef: workspacePath } : {},
        );
        state.invalidFinalize = true;
        return errorResult(exported.error ?? "The output file is invalid.");
      }
      if (workspacePath !== null) state.rejectedOutputPath = null;
      const finalBytes = exported.bytes;
      const detectedSourceLanguage =
        typeof raw.detectedSourceLanguage === "string" && isLanguageId(raw.detectedSourceLanguage)
          ? raw.detectedSourceLanguage
          : undefined;
      const summary = typeof raw.summary === "string" ? raw.summary : undefined;
      const output: AiFinalizedOutput = {
        bytes: finalBytes,
        format: state.format,
        byteLength: finalBytes.byteLength,
        targetLanguage: state.targetLanguage,
        sourceLanguage: state.sourceLanguage,
        ...(detectedSourceLanguage ? { detectedSourceLanguage } : {}),
        ...(summary ? { summary } : {}),
      };
      if (state.onFinalized) {
        try {
          await state.onFinalized(output);
        } catch {
          await rejectDocumentOperation(state, "validate-output", operationStepId, "storage");
          state.invalidFinalize = true;
          return errorResult("The finalized output could not be saved.");
        }
      }
      if (!(await prepareToolCall(state, context))) {
        await abandonDocumentOperation(state);
        return cancelledResult();
      }
      if (!(await succeedDocumentOperation(state, "validate-output", operationStepId))) {
        return errorResult("The Timeline could not be saved.");
      }
      state.finalized = output;
      return jsonResult({ ok: true, format: state.format, byteLength: finalBytes.byteLength });
    },
  });
}

function createApplyEditsTool(state: AiDocumentToolState) {
  return defineTool({
    name: "doc_apply_edits",
    description:
      "Apply translated text edits, sheet renames, column widths or image replacements to an immutable Office draft and return a new draft ID. Omit baseDraftId to start from the input; pass a previous draftId as baseDraftId to build on earlier edits. Only the latest returned draftId can be finalized.",
    parameters: {
      type: "object",
      properties: {
        baseDraftId: {
          type: "string",
          description:
            "Earlier immutable draft ID to build on; omit to start from the input document.",
        },
        textEdits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: { type: "string" },
              translatedText: { type: "string" },
              fontScale: { type: "number" },
            },
            required: ["nodeId", "translatedText"],
            additionalProperties: false,
          },
        },
        sheetRenames: {
          type: "array",
          items: {
            type: "object",
            properties: { sheetId: { type: "string" }, name: { type: "string" } },
            required: ["sheetId", "name"],
            additionalProperties: false,
          },
        },
        colWidths: {
          type: "array",
          items: {
            type: "object",
            properties: {
              sheetId: { type: "string" },
              column: { type: "string" },
              width: { type: "number" },
            },
            required: ["sheetId", "column", "width"],
            additionalProperties: false,
          },
        },
        imageReplacements: {
          type: "array",
          items: {
            type: "object",
            properties: { imageId: { type: "string" }, assetId: { type: "string" } },
            required: ["imageId", "assetId"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        baseDraftId?: unknown;
        textEdits?: unknown;
        sheetRenames?: unknown;
        colWidths?: unknown;
        imageReplacements?: unknown;
      };
      let baseBytes = state.sourceBytes;
      if (raw.baseDraftId !== undefined) {
        if (typeof raw.baseDraftId !== "string" || !state.readDraft) {
          return errorResult("The draft is not available.");
        }
        const base = await state.readDraft(raw.baseDraftId);
        if (!base) return errorResult("The draft is not available.");
        baseBytes = base.bytes;
      }
      const textEdits: Array<{
        nodeId: string;
        translatedText: string;
        fontScale?: number | null;
      }> = [];
      if (raw.textEdits !== undefined) {
        if (!Array.isArray(raw.textEdits)) return errorResult("textEdits must be an array.");
        for (const item of raw.textEdits) {
          const edit = item as Record<string, unknown>;
          if (typeof edit.nodeId !== "string" || typeof edit.translatedText !== "string") {
            return errorResult("Each text edit needs nodeId and translatedText.");
          }
          textEdits.push({
            nodeId: edit.nodeId,
            translatedText: edit.translatedText,
            ...(typeof edit.fontScale === "number" ? { fontScale: edit.fontScale } : {}),
          });
        }
      }
      const sheetRenames: Array<{ sheetId: string; name: string }> = [];
      if (raw.sheetRenames !== undefined) {
        if (!Array.isArray(raw.sheetRenames)) return errorResult("sheetRenames must be an array.");
        for (const item of raw.sheetRenames) {
          const rename = item as Record<string, unknown>;
          if (typeof rename.sheetId !== "string" || typeof rename.name !== "string") {
            return errorResult("Each sheet rename needs sheetId and name.");
          }
          sheetRenames.push({ sheetId: rename.sheetId, name: rename.name });
        }
      }
      const colWidths: Array<{ sheetId: string; column: string; width: number }> = [];
      if (raw.colWidths !== undefined) {
        if (!Array.isArray(raw.colWidths)) return errorResult("colWidths must be an array.");
        for (const item of raw.colWidths) {
          const width = item as Record<string, unknown>;
          if (
            typeof width.sheetId !== "string" ||
            typeof width.column !== "string" ||
            typeof width.width !== "number"
          ) {
            return errorResult("Each column width needs sheetId, column and width.");
          }
          colWidths.push({
            sheetId: width.sheetId,
            column: width.column,
            width: width.width,
          });
        }
      }
      const imageReplacements: Array<{ imageId: string; bytes: Uint8Array }> = [];
      if (raw.imageReplacements !== undefined) {
        if (!Array.isArray(raw.imageReplacements)) {
          return errorResult("imageReplacements must be an array.");
        }
        for (const item of raw.imageReplacements) {
          const replacement = item as Record<string, unknown>;
          if (
            typeof replacement.imageId !== "string" ||
            typeof replacement.assetId !== "string" ||
            !state.readAsset
          ) {
            return errorResult("Each image replacement needs imageId and assetId.");
          }
          const asset = await state.readAsset(replacement.assetId);
          if (!asset) return errorResult("A replacement asset is not available.");
          imageReplacements.push({ imageId: replacement.imageId, bytes: asset.bytes });
        }
      }
      if (isStopped(state, context)) return cancelledResult();
      const operationStepId = await startDocumentOperation(state, "apply-edits");
      if (operationStepId === null) {
        return errorResult("The Timeline is not ready to apply document edits.");
      }
      const result = await AiDocumentNative.applyOoxmlEdits(state.format, baseBytes, {
        ...(textEdits.length > 0 ? { textEdits } : { textEdits: [] }),
        ...(sheetRenames.length > 0 ? { sheetRenames } : {}),
        ...(colWidths.length > 0 ? { colWidths } : {}),
        ...(imageReplacements.length > 0 ? { imageReplacements } : {}),
      });
      if (isStopped(state, context)) {
        await abandonDocumentOperation(state);
        return cancelledResult();
      }
      if (!result.ok || !result.bytes) {
        await rejectDocumentOperation(state, "apply-edits", operationStepId, "native");
        return errorResult(result.error ?? "The edits could not be applied.");
      }
      if (!state.createDraft) {
        await rejectDocumentOperation(state, "apply-edits", operationStepId, "storage");
        return errorResult("The edited draft could not be stored.");
      }
      const extension = state.format === "markdown" ? "md" : state.format;
      let draftId: string;
      try {
        draftId = await state.createDraft({
          bytes: result.bytes,
          kind: "ooxml_patch",
          extension,
          mimeType: officeMime(state.format),
          metaJson: JSON.stringify({
            format: state.format,
            warnings: result.warnings,
          }),
        });
      } catch {
        await rejectDocumentOperation(state, "apply-edits", operationStepId, "storage");
        return errorResult("The edited draft could not be stored.");
      }
      if (!(await succeedDocumentOperation(state, "apply-edits", operationStepId))) {
        return errorResult("The Timeline could not be saved.");
      }
      return jsonResult({
        ok: true,
        draftId,
        appliedCount: result.appliedCount,
        skippedFormulaCount: result.skippedFormulaCount,
        warnings: result.warnings,
      });
    },
  });
}

function createMeasureTextTool(state: AiDocumentToolState) {
  return defineTool({
    name: "measure_text",
    description:
      "Measure translated labels against width, optional height, line height and minimum type size.",
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              text: { type: "string" },
              fontFamily: { type: "string" },
              fontSize: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              lineHeight: { type: "number" },
              minSize: { type: "number" },
            },
            required: ["id", "text", "fontSize", "width"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as { items?: unknown };
      if (!Array.isArray(raw.items)) return errorResult("items must be an array.");
      const items: Array<{
        id: string;
        text: string;
        fontFamily?: string | null;
        fontSize: number;
        width: number;
        height?: number | null;
        lineHeight?: number | null;
        minSize?: number | null;
      }> = [];
      for (const entry of raw.items) {
        const item = entry as Record<string, unknown>;
        if (
          typeof item.id !== "string" ||
          typeof item.text !== "string" ||
          typeof item.fontSize !== "number" ||
          typeof item.width !== "number"
        ) {
          return errorResult("Each measure item needs id, text, fontSize and width.");
        }
        items.push({
          id: item.id,
          text: item.text,
          fontSize: item.fontSize,
          width: item.width,
          ...(typeof item.fontFamily === "string" ? { fontFamily: item.fontFamily } : {}),
          ...(typeof item.height === "number" ? { height: item.height } : {}),
          ...(typeof item.lineHeight === "number" ? { lineHeight: item.lineHeight } : {}),
          ...(typeof item.minSize === "number" ? { minSize: item.minSize } : {}),
        });
      }
      const result = await AiDocumentNative.measureTextBatch(items);
      return jsonResult(result);
    },
  });
}

function createExtractImageTool(state: AiDocumentToolState) {
  return defineTool({
    name: "doc_extract_image",
    description:
      "Extract an embedded source image by imageId into a task-scoped asset and return its dimensions and MIME type.",
    parameters: {
      type: "object",
      properties: {
        source: { type: "string", enum: ["input", "pdf_crop"] },
        imageId: { type: "string" },
        page: { type: "integer", minimum: 1 },
        cropBbox: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["x", "y", "width", "height"],
          additionalProperties: false,
        },
        dpi: { type: "integer", minimum: 1 },
      },
      required: [],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        source?: unknown;
        imageId?: unknown;
        page?: unknown;
        cropBbox?: unknown;
        dpi?: unknown;
      };
      if (state.format === "pdf") {
        if (typeof raw.page !== "number" || !Number.isInteger(raw.page) || raw.page < 1) {
          return errorResult("pdf_crop needs a one-based page number.");
        }
        const crop = parsePdfRect(raw.cropBbox);
        if (crop === "invalid") return errorResult("cropBbox must contain x, y, width and height.");
        const dpi = typeof raw.dpi === "number" && raw.dpi > 0 ? raw.dpi : 144;
        const rendered = await AiDocumentNative.renderSourcePage(
          state.handle,
          raw.page,
          crop ?? null,
          dpi,
        );
        if (!rendered.ok || !rendered.png) {
          return errorResult(rendered.error ?? "The PDF region could not be rendered.");
        }
        if (!state.createAsset) return errorResult("The image asset could not be stored.");
        const assetId = await state.createAsset({
          mimeType: "image/png",
          width: rendered.width,
          height: rendered.height,
          bytes: rendered.png,
        });
        return jsonResult({
          ok: true,
          source: "pdf_crop",
          assetId,
          page: raw.page,
          width: rendered.width,
          height: rendered.height,
          mimeType: "image/png",
        });
      }
      if (raw.source !== undefined && raw.source !== "input") {
        return errorResult("Only the input document can supply an image.");
      }
      if (typeof raw.imageId !== "string" || raw.imageId.length === 0) {
        return errorResult("imageId is required.");
      }
      const result = await AiDocumentNative.extractImage(state.handle, raw.imageId);
      if (!result.ok || !result.bytes) {
        return errorResult(result.error ?? "The image could not be extracted.");
      }
      if (!state.createAsset) return errorResult("The image asset could not be stored.");
      const assetId = await state.createAsset({
        mimeType: result.mimeType ?? "application/octet-stream",
        width: result.width,
        height: result.height,
        bytes: result.bytes,
      });
      return jsonResult({
        ok: true,
        imageId: raw.imageId,
        assetId,
        mimeType: result.mimeType ?? "application/octet-stream",
        width: result.width,
        height: result.height,
      });
    },
  });
}

function createComposeImageTool(state: AiDocumentToolState) {
  return defineTool({
    name: "doc_compose_image",
    description:
      "Compose translated text regions over a stored image asset with the image translation composer and store the result as another task asset.",
    parameters: {
      type: "object",
      properties: {
        assetId: { type: "string" },
        regions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              text: { type: "string" },
              left: { type: "integer", minimum: 0 },
              top: { type: "integer", minimum: 0 },
              width: { type: "integer", minimum: 1 },
              height: { type: "integer", minimum: 1 },
            },
            required: ["id", "text", "left", "top", "width", "height"],
            additionalProperties: false,
          },
        },
      },
      required: ["assetId", "regions"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as { assetId?: unknown; regions?: unknown };
      if (typeof raw.assetId !== "string" || !Array.isArray(raw.regions) || !state.readAsset) {
        return errorResult("assetId and regions are required.");
      }
      const asset = await state.readAsset(raw.assetId);
      if (!asset) return errorResult("The asset is not available.");
      const regions: ComposeRegion[] = [];
      for (const entry of raw.regions) {
        const region = entry as Record<string, unknown>;
        if (
          typeof region.id !== "string" ||
          typeof region.text !== "string" ||
          typeof region.left !== "number" ||
          typeof region.top !== "number" ||
          typeof region.width !== "number" ||
          typeof region.height !== "number"
        ) {
          return errorResult("Each region needs id, text and integer bounds.");
        }
        regions.push({
          id: region.id,
          text: region.text,
          left: region.left,
          top: region.top,
          width: region.width,
          height: region.height,
        });
      }
      const composed = await ImageTranslationNative.compose({
        bytes: asset.bytes,
        regions,
      });
      if (composed.status !== "ok" || !composed.bytes) {
        return errorResult(`The image could not be composed (${composed.status}).`);
      }
      if (!state.createAsset) return errorResult("The image asset could not be stored.");
      const assetId = await state.createAsset({
        mimeType: asset.mimeType,
        width: composed.width,
        height: composed.height,
        bytes: composed.bytes,
      });
      return jsonResult({
        ok: true,
        assetId,
        mimeType: asset.mimeType,
        width: composed.width,
        height: composed.height,
      });
    },
  });
}

function parsePdfRect(raw: unknown):
  | {
      x: number;
      y: number;
      width: number;
      height: number;
    }
  | null
  | "invalid" {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object") return "invalid";
  const value = raw as Record<string, unknown>;
  if (
    typeof value.x !== "number" ||
    typeof value.y !== "number" ||
    typeof value.width !== "number" ||
    typeof value.height !== "number" ||
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y) ||
    !Number.isFinite(value.width) ||
    !Number.isFinite(value.height)
  ) {
    return "invalid";
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

function createPdfRenderTool(state: AiDocumentToolState) {
  return defineTool({
    name: "pdf_render",
    description:
      "Render one PDF page or crop from the input source or a draft and return it as PNG image content with dimensions.",
    parameters: {
      type: "object",
      properties: {
        source: { type: "string", enum: ["input", "draft"] },
        draftId: { type: "string" },
        page: { type: "integer", minimum: 1 },
        cropBbox: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["x", "y", "width", "height"],
          additionalProperties: false,
        },
        dpi: { type: "integer", minimum: 1 },
      },
      required: ["page"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        source?: unknown;
        draftId?: unknown;
        page?: unknown;
        cropBbox?: unknown;
        dpi?: unknown;
      };
      if (typeof raw.page !== "number" || !Number.isInteger(raw.page) || raw.page < 1) {
        return errorResult("page must be a positive integer.");
      }
      const crop = parsePdfRect(raw.cropBbox);
      if (crop === "invalid") return errorResult("cropBbox must contain x, y, width and height.");
      const dpi = typeof raw.dpi === "number" && raw.dpi > 0 ? raw.dpi : 144;
      const source = raw.source === "draft" ? "draft" : "input";
      let rendered;
      if (source === "draft") {
        if (typeof raw.draftId !== "string" || !state.readDraft) {
          return errorResult("The draft is not available.");
        }
        const draft = await state.readDraft(raw.draftId);
        if (!draft) return errorResult("The draft is not available.");
        rendered = await AiDocumentNative.renderPdfBytes(draft.bytes, raw.page, crop ?? null, dpi);
      } else {
        rendered = await AiDocumentNative.renderSourcePage(
          state.handle,
          raw.page,
          crop ?? null,
          dpi,
        );
      }
      if (!rendered.ok || !rendered.png) {
        return errorResult(rendered.error ?? "The PDF region could not be rendered.");
      }
      const data = Buffer.from(rendered.png).toString("base64");
      return {
        output: [
          textContent(
            JSON.stringify({
              ok: true,
              source,
              page: raw.page,
              width: rendered.width,
              height: rendered.height,
              mimeType: "image/png",
            }),
          ),
          { type: "image" as const, data, mimeType: "image/png" },
        ],
      };
    },
  });
}

function createPdfOverlayTool(state: AiDocumentToolState) {
  return defineTool({
    name: "pdf_overlay_page",
    description:
      "Apply redaction covers, translated text placements and image placements to one PDF page and return an immutable one-page draft ID. Pass baseDraftId to build on an existing PDF draft; omit it to start from the input.",
    parameters: {
      type: "object",
      properties: {
        baseDraftId: {
          type: "string",
          description: "Earlier immutable PDF draft ID to build on; omit to start from the input.",
        },
        page: { type: "integer", minimum: 1 },
        mode: { type: "string", enum: ["replace", "bilingual"] },
        coverColor: { type: "string" },
        fontFamily: { type: "string" },
        redactions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              color: { type: "string" },
            },
            required: ["x", "y", "width", "height"],
            additionalProperties: false,
          },
        },
        placements: {
          type: "array",
          items: {
            type: "object",
            properties: {
              text: { type: "string" },
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              fontSize: { type: "number" },
              color: { type: "string" },
              minSize: { type: "number" },
            },
            required: ["text", "x", "y", "width", "height", "fontSize"],
            additionalProperties: false,
          },
        },
        images: {
          type: "array",
          items: {
            type: "object",
            properties: {
              assetId: { type: "string" },
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
            },
            required: ["assetId", "x", "y", "width", "height"],
            additionalProperties: false,
          },
        },
      },
      required: ["page"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as Record<string, unknown>;
      if (typeof raw.page !== "number" || !Number.isInteger(raw.page) || raw.page < 1) {
        return errorResult("page must be a positive integer.");
      }
      const mode = raw.mode === "bilingual" ? "bilingual" : "replace";
      let baseBytes = state.sourceBytes;
      if (raw.baseDraftId !== undefined) {
        if (typeof raw.baseDraftId !== "string" || !state.readDraft) {
          return errorResult("The draft is not available.");
        }
        const base = await state.readDraft(raw.baseDraftId);
        if (!base) return errorResult("The draft is not available.");
        baseBytes = base.bytes;
      }
      const redactions: Array<{
        x: number;
        y: number;
        width: number;
        height: number;
        color?: string | null;
      }> = [];
      if (raw.redactions !== undefined) {
        if (!Array.isArray(raw.redactions)) return errorResult("redactions must be an array.");
        for (const entry of raw.redactions) {
          const rect = entry as Record<string, unknown>;
          if (
            typeof rect.x !== "number" ||
            typeof rect.y !== "number" ||
            typeof rect.width !== "number" ||
            typeof rect.height !== "number"
          ) {
            return errorResult("Each redaction needs x, y, width and height.");
          }
          redactions.push({
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            ...(typeof rect.color === "string" ? { color: rect.color } : {}),
          });
        }
      }
      const placements: Array<{
        text: string;
        x: number;
        y: number;
        width: number;
        height: number;
        fontSize: number;
        color?: string | null;
        minSize?: number | null;
      }> = [];
      if (raw.placements !== undefined) {
        if (!Array.isArray(raw.placements)) return errorResult("placements must be an array.");
        for (const entry of raw.placements) {
          const placement = entry as Record<string, unknown>;
          if (
            typeof placement.text !== "string" ||
            typeof placement.x !== "number" ||
            typeof placement.y !== "number" ||
            typeof placement.width !== "number" ||
            typeof placement.height !== "number" ||
            typeof placement.fontSize !== "number"
          ) {
            return errorResult("Each placement needs text, x, y, width, height and fontSize.");
          }
          placements.push({
            text: placement.text,
            x: placement.x,
            y: placement.y,
            width: placement.width,
            height: placement.height,
            fontSize: placement.fontSize,
            ...(typeof placement.color === "string" ? { color: placement.color } : {}),
            ...(typeof placement.minSize === "number" ? { minSize: placement.minSize } : {}),
          });
        }
      }
      const images: Array<{
        bytes: Uint8Array;
        x: number;
        y: number;
        width: number;
        height: number;
      }> = [];
      if (raw.images !== undefined) {
        if (!Array.isArray(raw.images)) return errorResult("images must be an array.");
        for (const entry of raw.images) {
          const image = entry as Record<string, unknown>;
          if (
            typeof image.assetId !== "string" ||
            typeof image.x !== "number" ||
            typeof image.y !== "number" ||
            typeof image.width !== "number" ||
            typeof image.height !== "number" ||
            !state.readAsset
          ) {
            return errorResult("Each image needs assetId, x, y, width and height.");
          }
          const asset = await state.readAsset(image.assetId);
          if (!asset) return errorResult("An image asset is not available.");
          images.push({
            bytes: asset.bytes,
            x: image.x,
            y: image.y,
            width: image.width,
            height: image.height,
          });
        }
      }
      if (isStopped(state, context)) return cancelledResult();
      const operationStepId = await startDocumentOperation(state, "overlay");
      if (operationStepId === null) {
        return errorResult("The Timeline is not ready to apply PDF page layout.");
      }
      const result = await AiDocumentNative.pdfOverlayPage(baseBytes, {
        page: raw.page,
        mode,
        ...(redactions.length > 0 ? { redactions } : {}),
        ...(placements.length > 0 ? { placements } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(typeof raw.coverColor === "string" ? { coverColor: raw.coverColor } : {}),
        ...(typeof raw.fontFamily === "string" ? { fontFamily: raw.fontFamily } : {}),
      });
      if (isStopped(state, context)) {
        await abandonDocumentOperation(state);
        return cancelledResult();
      }
      if (!result.ok || !result.bytes) {
        await rejectDocumentOperation(state, "overlay", operationStepId, "native");
        return errorResult(result.error ?? "The PDF page could not be overlaid.");
      }
      if (!state.createDraft) {
        await rejectDocumentOperation(state, "overlay", operationStepId, "storage");
        return errorResult("The PDF draft could not be stored.");
      }
      let draftId: string;
      try {
        draftId = await state.createDraft({
          bytes: result.bytes,
          kind: "pdf_overlay",
          extension: "pdf",
          mimeType: "application/pdf",
          metaJson: JSON.stringify({ format: "pdf", warnings: result.warnings, page: raw.page }),
        });
      } catch {
        await rejectDocumentOperation(state, "overlay", operationStepId, "storage");
        return errorResult("The PDF draft could not be stored.");
      }
      state.typstRejected = false;
      if (!(await succeedDocumentOperation(state, "overlay", operationStepId))) {
        return errorResult("The Timeline could not be saved.");
      }
      return jsonResult({
        ok: true,
        draftId,
        page: raw.page,
        pageWidth: result.pageWidth,
        pageHeight: result.pageHeight,
        appliedRedactions: result.appliedRedactions,
        placedTexts: result.placedTexts,
        placedImages: result.placedImages,
        warnings: result.warnings,
      });
    },
  });
}

function createCompileTypstTool(state: AiDocumentToolState) {
  return defineTool({
    name: "pdf_compile_typst",
    description:
      "Compile a task-relative Typst entry file (.typ) with task workspace sources and images into an intermediate PDF draft, or return source diagnostics with line and column. A .typ file is not a final document; pass the returned draftId to doc_finalize.",
    parameters: {
      type: "object",
      properties: {
        entryPath: { type: "string" },
      },
      required: ["entryPath"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as { entryPath?: unknown };
      if (typeof raw.entryPath !== "string" || raw.entryPath.length === 0) {
        return errorResult("entryPath is required.");
      }
      const listed = await state.workspace.list();
      const files: Array<{ path: string; bytes: Uint8Array }> = [];
      for (const file of listed) {
        const content = await state.workspace.read(file.path);
        if (content === null) continue;
        files.push({ path: file.path, bytes: new TextEncoder().encode(content) });
      }
      if (isStopped(state, context)) return cancelledResult();
      const operationStepId = await startDocumentOperation(state, "compile");
      if (operationStepId === null) {
        return errorResult("The Timeline is not ready to compile the PDF layout.");
      }
      const result = await AiDocumentNative.compileTypst(raw.entryPath, files);
      const diagnostics = result.diagnostics ?? [];
      const warnings = result.warnings ?? [];
      if (isStopped(state, context)) {
        await abandonDocumentOperation(state);
        return cancelledResult();
      }
      if (!result.ok || !result.bytes) {
        state.typstRejected = true;
        await rejectDocumentOperation(state, "compile", operationStepId, "native");
        return jsonResult({
          ok: false,
          diagnostics,
          warnings,
          error: result.error ?? "The Typst source could not be compiled.",
        });
      }
      if (!state.createDraft) {
        await rejectDocumentOperation(state, "compile", operationStepId, "storage");
        return errorResult("The Typst draft could not be stored.");
      }
      let draftId: string;
      try {
        draftId = await state.createDraft({
          bytes: result.bytes,
          kind: "pdf_typst",
          extension: "pdf",
          mimeType: "application/pdf",
          metaJson: JSON.stringify({
            format: "pdf",
            entryPath: raw.entryPath,
            warnings,
            pageCount: result.pageCount,
          }),
        });
      } catch {
        await rejectDocumentOperation(state, "compile", operationStepId, "storage");
        return errorResult("The Typst draft could not be stored.");
      }
      state.typstRejected = false;
      if (!(await succeedDocumentOperation(state, "compile", operationStepId))) {
        return errorResult("The Timeline could not be saved.");
      }
      return jsonResult({
        ok: true,
        draftId,
        pageCount: result.pageCount,
        diagnostics,
        warnings,
      });
    },
  });
}

function createAssemblePdfTool(state: AiDocumentToolState) {
  return defineTool({
    name: "pdf_assemble",
    description:
      "Assemble ordered input, overlay or Typst PDF pages into one final PDF draft with an optional outline. Pass the returned draftId to doc_finalize.",
    parameters: {
      type: "object",
      properties: {
        pages: {
          type: "array",
          items: {
            type: "object",
            properties: {
              source: { type: "string", enum: ["input", "draft"] },
              page: { type: "integer", minimum: 1 },
              draftId: { type: "string" },
            },
            required: ["source"],
            additionalProperties: false,
          },
        },
        outline: {
          type: "array",
          items: { type: "string" },
        },
      },
      required: ["pages"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as { pages?: unknown; outline?: unknown };
      if (!Array.isArray(raw.pages) || raw.pages.length === 0) {
        return errorResult("pages must be a non-empty array.");
      }
      const entries: Array<{ bytes: Uint8Array; page: number | null }> = [];
      for (const item of raw.pages) {
        const page = item as Record<string, unknown>;
        if (page.source !== "input" && page.source !== "draft") {
          return errorResult("Each page source must be input or draft.");
        }
        if (
          page.page !== undefined &&
          (typeof page.page !== "number" || !Number.isInteger(page.page) || page.page < 1)
        ) {
          return errorResult("Each page number must be a positive integer.");
        }
        let bytes: Uint8Array;
        if (page.source === "draft") {
          if (typeof page.draftId !== "string" || !state.readDraft) {
            return errorResult("The draft is not available.");
          }
          const draft = await state.readDraft(page.draftId);
          if (!draft) return errorResult("The draft is not available.");
          bytes = draft.bytes;
        } else {
          bytes = state.sourceBytes;
        }
        entries.push({
          bytes,
          page: typeof page.page === "number" ? page.page : null,
        });
      }
      let outline: string[] | null = null;
      if (raw.outline !== undefined) {
        if (!Array.isArray(raw.outline) || raw.outline.some((title) => typeof title !== "string")) {
          return errorResult("outline must be an array of strings.");
        }
        outline = raw.outline as string[];
      }
      if (isStopped(state, context)) return cancelledResult();
      const operationStepId = await startDocumentOperation(state, "assemble");
      if (operationStepId === null) {
        return errorResult("The Timeline is not ready to assemble the PDF.");
      }
      const result = await AiDocumentNative.assemblePdf(entries, outline);
      if (isStopped(state, context)) {
        await abandonDocumentOperation(state);
        return cancelledResult();
      }
      if (!result.ok || !result.bytes) {
        await rejectDocumentOperation(state, "assemble", operationStepId, "native");
        return errorResult(result.error ?? "The PDF pages could not be assembled.");
      }
      if (!state.createDraft) {
        await rejectDocumentOperation(state, "assemble", operationStepId, "storage");
        return errorResult("The assembled PDF draft could not be stored.");
      }
      const warnings = result.warnings ?? [];
      let draftId: string;
      try {
        draftId = await state.createDraft({
          bytes: result.bytes,
          kind: "pdf_assembled",
          extension: "pdf",
          mimeType: "application/pdf",
          metaJson: JSON.stringify({
            format: "pdf",
            pageCount: result.pageCount,
            warnings,
          }),
        });
      } catch {
        await rejectDocumentOperation(state, "assemble", operationStepId, "storage");
        return errorResult("The assembled PDF draft could not be stored.");
      }
      state.typstRejected = false;
      if (!(await succeedDocumentOperation(state, "assemble", operationStepId))) {
        return errorResult("The Timeline could not be saved.");
      }
      return jsonResult({
        ok: true,
        draftId,
        pageCount: result.pageCount,
        warnings,
      });
    },
  });
}

function createOcrRegionTool(state: AiDocumentToolState) {
  return defineTool({
    name: "ocr_region",
    description:
      "Locate scanned text in a PDF page crop or stored task image with the already available local OCR model. Never downloads a model.",
    parameters: {
      type: "object",
      properties: {
        assetId: { type: "string" },
        page: { type: "integer", minimum: 1 },
        cropBbox: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["x", "y", "width", "height"],
          additionalProperties: false,
        },
        dpi: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        assetId?: unknown;
        page?: unknown;
        cropBbox?: unknown;
        dpi?: unknown;
      };
      let png: Uint8Array | null = null;
      if (typeof raw.assetId === "string" && state.readAsset) {
        const asset = await state.readAsset(raw.assetId);
        if (!asset) return errorResult("The image asset is not available.");
        png = asset.bytes;
      } else {
        if (typeof raw.page !== "number" || !Number.isInteger(raw.page) || raw.page < 1) {
          return errorResult("ocr_region needs an assetId or a positive PDF page number.");
        }
        const crop = parsePdfRect(raw.cropBbox);
        if (crop === "invalid") return errorResult("cropBbox must contain x, y, width and height.");
        const dpi = typeof raw.dpi === "number" && raw.dpi > 0 ? raw.dpi : 144;
        const rendered = await AiDocumentNative.renderSourcePage(
          state.handle,
          raw.page,
          crop ?? null,
          dpi,
        );
        if (!rendered.ok || !rendered.png) {
          return errorResult(rendered.error ?? "The PDF region could not be rendered.");
        }
        png = rendered.png;
      }
      if (!(await PaddleOcrNative.modelReady())) {
        return errorResult("OCR is not available.");
      }
      const recognized = await PaddleOcrNative.recognize(png);
      if (recognized.status !== "recognized" && recognized.status !== "noText") {
        return errorResult(`OCR is not available (${recognized.status}).`);
      }
      const lines = (recognized.lines ?? []).map((line, index) => ({
        id: `ocr:${index + 1}`,
        text: line.text,
        bbox: [line.left, line.top, line.width, line.height],
      }));
      return jsonResult({
        ok: true,
        status: recognized.status,
        text: recognized.text ?? "",
        lines,
      });
    },
  });
}

function toolPermissionError(
  state: AiDocumentToolState,
  name: string,
  args: unknown,
): string | null {
  if (name === "timeline" || name === "doc_inspect" || name === "doc_extract") return null;
  const raw = args !== null && typeof args === "object" ? (args as Record<string, unknown>) : {};
  if (
    name === "pdf_render" &&
    state.format === "pdf" &&
    (raw.source === undefined || raw.source === "input")
  ) {
    return null;
  }
  if (
    name === "ocr_region" &&
    state.format === "pdf" &&
    (raw.assetId === undefined || raw.assetId === null)
  ) {
    return null;
  }
  if (state.roundHasPlan !== true) {
    return "Read the source if needed and submit a Timeline plan; wait for the next request before using this tool.";
  }
  const snapshot = state.timeline?.snapshot ?? null;
  if (snapshot === null) {
    return 'Create a Timeline plan with action "create" before using this tool.';
  }
  if (snapshot.currentId === null) {
    return "No Timeline step is active. Activate the next pending step with timeline update before using this tool.";
  }
  if (name === "doc_finalize") {
    const activeIndex = snapshot.steps.findIndex((step) => step.id === snapshot.currentId);
    if (activeIndex !== snapshot.steps.length - 1) {
      return "doc_finalize is allowed only on the active final Timeline step after all earlier steps are complete.";
    }
  }
  return null;
}

function guardTimelineGate<
  T extends { readonly name: string; execute: (...args: never[]) => Promise<unknown> },
>(state: AiDocumentToolState, tool: T): T {
  const execute = tool.execute;
  return {
    ...tool,
    execute: async (args: unknown, api: unknown, context: unknown) => {
      const denied = toolPermissionError(state, tool.name, args);
      if (denied !== null) return errorResult(denied);
      return execute.call(tool, args as never, api as never, context as never);
    },
  } as unknown as T;
}

/** Creates the complete tool set for one job. No host or generic coding tools are included. */
export function createAiDocumentTools(state: AiDocumentToolState) {
  const base = [
    createInspectTool(state),
    createExtractTool(state),
    createWorkspaceFileTool(state),
    createWorkspaceListTool(state),
    createWorkspaceDeleteTool(state),
    createTimelineTool(state),
    createFinalizeTool(state),
  ];
  const tools =
    state.format === "pdf"
      ? [
          ...base,
          createPdfRenderTool(state),
          createPdfOverlayTool(state),
          createCompileTypstTool(state),
          createAssemblePdfTool(state),
          createOcrRegionTool(state),
          createExtractImageTool(state),
        ]
      : !isOfficeFormat(state.format)
        ? base
        : [
            ...base,
            createApplyEditsTool(state),
            createMeasureTextTool(state),
            createExtractImageTool(state),
            createComposeImageTool(state),
          ];
  return tools.map((tool) => guardTimelineGate(state, tool));
}
