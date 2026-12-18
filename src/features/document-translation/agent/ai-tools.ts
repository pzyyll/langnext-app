import { defineTool } from "@earendil-works/pi-durable";
import { AiDocumentNative, type AiDocumentFormat } from "langnext-native";
import { isLanguageId, type LanguageId } from "../../../framework/languages";
import { isTaskRelativePath, type AiWorkspace } from "./ai-store";

/** Valid progress stages reported by the model. */
export type AiProgressStage = "inspect" | "translate" | "compose" | "verify";

/** Valid progress units reported by the model. */
export type AiProgressUnit = "section" | "sheet" | "slide" | "page";

/** One validated progress update from `report_progress`. */
export interface AiDocumentProgress {
  stage: AiProgressStage;
  unit: AiProgressUnit | null;
  completed: number;
  total: number;
}

const PROGRESS_STAGES: readonly AiProgressStage[] = ["inspect", "translate", "compose", "verify"];
const PROGRESS_UNITS: readonly AiProgressUnit[] = ["section", "sheet", "slide", "page"];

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
  readonly onProgress?: (progress: AiDocumentProgress) => void;
  onRequestCommitted?: () => Promise<void>;
  onFinalized?: (output: AiFinalizedOutput) => Promise<void>;
  finalized: AiFinalizedOutput | null;
  invalidFinalize: boolean;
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

function isStopped(state: AiDocumentToolState, context: { readonly abortSignal?: AbortSignal }) {
  return state.isCancelled() || context.abortSignal?.aborted === true;
}

async function prepareToolCall(
  state: AiDocumentToolState,
  context: { readonly abortSignal?: AbortSignal },
): Promise<boolean> {
  await state.onRequestCommitted?.();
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
      "Read a bounded slice of the source document. Provide a one-based inclusive line range, or omit it for the start.",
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
      },
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const lineRange = parseLineRange((args as { lineRange?: unknown }).lineRange);
      if (lineRange === "invalid") {
        return errorResult("lineRange must contain integer start and end values.");
      }
      const result = await AiDocumentNative.extract(
        state.handle,
        lineRange === null ? {} : { lineRange },
      );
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

function createProgressTool(state: AiDocumentToolState) {
  return defineTool({
    name: "report_progress",
    description:
      "Report real job progress. Stages: inspect, translate, compose, verify. Units: section, sheet, slide, page.",
    parameters: {
      type: "object",
      properties: {
        stage: { type: "string", enum: [...PROGRESS_STAGES] },
        unit: { type: "string", enum: [...PROGRESS_UNITS] },
        completed: { type: "integer", minimum: 0 },
        total: { type: "integer", minimum: 1 },
      },
      required: ["stage", "completed", "total"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      const raw = args as {
        stage?: unknown;
        unit?: unknown;
        completed?: unknown;
        total?: unknown;
      };
      if (
        typeof raw.stage !== "string" ||
        !PROGRESS_STAGES.includes(raw.stage as AiProgressStage)
      ) {
        return errorResult("stage must be inspect, translate, compose or verify.");
      }
      let unit: AiProgressUnit | null = null;
      if (raw.unit !== undefined && raw.unit !== null) {
        if (typeof raw.unit !== "string" || !PROGRESS_UNITS.includes(raw.unit as AiProgressUnit)) {
          return errorResult("unit must be section, sheet, slide or page.");
        }
        unit = raw.unit as AiProgressUnit;
      }
      const completed = raw.completed;
      const total = raw.total;
      if (
        typeof completed !== "number" ||
        typeof total !== "number" ||
        !Number.isInteger(completed) ||
        !Number.isInteger(total) ||
        total < 1 ||
        completed < 0 ||
        completed > total
      ) {
        return errorResult("Progress counts must satisfy 0 <= completed <= total and total >= 1.");
      }
      const progress: AiDocumentProgress = {
        stage: raw.stage as AiProgressStage,
        unit,
        completed,
        total,
      };
      state.onProgress?.(progress);
      return jsonResult({ ok: true, progress });
    },
  });
}

function createFinalizeTool(state: AiDocumentToolState) {
  return defineTool({
    name: "doc_finalize",
    description:
      "Validate a workspace file as the final translated document and publish it. Only a successful call publishes a result.",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["workspace_file", "draft"] },
            path: { type: "string" },
            draftId: { type: "string" },
          },
          required: ["kind"],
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
      if (raw.source?.kind !== "workspace_file") {
        return errorResult("The requested source is not available.");
      }
      const path = typeof raw.source.path === "string" ? raw.source.path : "";
      if (!isTaskRelativePath(path)) {
        return errorResult("Path must be a task-relative virtual path.");
      }
      const content = await state.workspace.read(path);
      if (content === null) {
        return errorResult("The workspace file does not exist.");
      }
      const bytes = new TextEncoder().encode(content);
      const exported = await AiDocumentNative.exportOutput(state.handle, state.format, bytes);
      if (isStopped(state, context)) return cancelledResult();
      if (!exported.ok || !exported.bytes) {
        state.invalidFinalize = true;
        return errorResult(exported.error ?? "The output file is invalid.");
      }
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
          state.invalidFinalize = true;
          return errorResult("The finalized output could not be saved.");
        }
      }
      if (!(await prepareToolCall(state, context))) return cancelledResult();
      state.finalized = output;
      return jsonResult({ ok: true, format: state.format, byteLength: finalBytes.byteLength });
    },
  });
}

/** Creates the complete tool set for one job. No host or generic coding tools are included. */
export function createAiDocumentTools(state: AiDocumentToolState) {
  return [
    createInspectTool(state),
    createExtractTool(state),
    createWorkspaceFileTool(state),
    createWorkspaceListTool(state),
    createWorkspaceDeleteTool(state),
    createProgressTool(state),
    createFinalizeTool(state),
  ];
}
