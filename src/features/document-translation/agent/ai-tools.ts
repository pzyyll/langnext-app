import { defineTool } from "@earendil-works/pi-durable";
import { AiDocumentNative, type AiDocumentFormat } from "langnext-native";
import { isLanguageId, type LanguageId } from "../../../framework/languages";
import { isTaskRelativePath, type AiWorkspace } from "./ai-store";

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
    execute: async (args, _api, _context) => {
      if (state.isCancelled()) return cancelledResult();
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
      "Write a complete UTF-8 text file at a task-relative virtual path in the task workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Task-relative virtual path, such as out.txt" },
        content: { type: "string", description: "Complete UTF-8 file content" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    execute: async (args, _api, _context) => {
      if (state.isCancelled()) return cancelledResult();
      const raw = args as { path?: unknown; content?: unknown };
      const path = typeof raw.path === "string" ? raw.path : "";
      if (!isTaskRelativePath(path)) {
        return errorResult("Path must be a task-relative virtual path.");
      }
      if (typeof raw.content !== "string") {
        return errorResult("content must be a string.");
      }
      const bytes = await state.workspace.write(path, raw.content);
      return jsonResult({ ok: true, path, byteLength: bytes });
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
    execute: async (args, _api, _context) => {
      if (state.isCancelled()) return cancelledResult();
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
      const validation = await AiDocumentNative.validateOutput(state.format, bytes);
      if (!validation.ok) {
        state.invalidFinalize = true;
        return errorResult(validation.error ?? "The output file is invalid.");
      }
      const detectedSourceLanguage =
        typeof raw.detectedSourceLanguage === "string" && isLanguageId(raw.detectedSourceLanguage)
          ? raw.detectedSourceLanguage
          : undefined;
      const summary = typeof raw.summary === "string" ? raw.summary : undefined;
      state.finalized = {
        bytes,
        format: state.format,
        byteLength: bytes.byteLength,
        targetLanguage: state.targetLanguage,
        sourceLanguage: state.sourceLanguage,
        ...(detectedSourceLanguage ? { detectedSourceLanguage } : {}),
        ...(summary ? { summary } : {}),
      };
      return jsonResult({ ok: true, format: state.format, byteLength: bytes.byteLength });
    },
  });
}

/** Creates the complete tool set for one job. No host or generic coding tools are included. */
export function createAiDocumentTools(state: AiDocumentToolState) {
  return [createExtractTool(state), createWorkspaceFileTool(state), createFinalizeTool(state)];
}
