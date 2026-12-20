import { DocumentFilesNative } from "langnext-native";
import { Picker, type PickFilesOptions, type PickedFile } from "nsh";
import { t } from "nsh/i18n";
import {
  AI_DOCUMENT_EXTENSIONS,
  DEEPL_DOCUMENT_EXTENSIONS,
  LOCAL_DOCUMENT_EXTENSIONS,
  supportsDocumentFormat,
  type DocumentTranslationRoute,
} from "../features/document-translation/route";
import { fileUriToPath } from "./file-uri";

/** Largest document this app will open. Decimal megabytes, not a provider limit. */
export const DOCUMENT_INPUT_LIMIT_BYTES = 10_000_000;

const PDF = "application/pdf";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const TXT = "text/plain";
const MD = "text/markdown";

export interface DocumentSelection {
  name: string;
  bytes: Uint8Array;
  mediaType: string;
}

export type DocumentFileFailure =
  | "cancelled"
  | "empty"
  | "tooLarge"
  | "unsupported"
  | "multiple"
  | "directory"
  | "link"
  | "failed"
  | "exists";

export type DocumentFileChoice =
  | ({ ok: true } & DocumentSelection)
  | { ok: false; reason: DocumentFileFailure };

/** The picked-file fields this app reads; `pickFolder` adds `relativePath`, drops do not carry it. */
type PickedFileEntry = Omit<PickedFile, "relativePath">;

export interface DocumentDrop {
  uris: readonly string[];
  links: readonly string[];
  files: readonly PickedFileEntry[];
}

export interface DocumentRead {
  status: "read" | "empty" | "tooLarge" | "unsupported" | "directory" | "failed";
  bytes?: Uint8Array;
  name?: string;
}

export interface DocumentFilePorts {
  pickFiles(options: PickFilesOptions): Promise<PickedFileEntry[]>;
  readDocument(path: string, limit: number): Promise<DocumentRead>;
  chooseSavePath(suggestedName: string): Promise<string | null>;
  /** Writes the dialog-selected destination; its overwrite confirmation has already been resolved. */
  writeNewFile(path: string, bytes: Uint8Array): Promise<"saved" | "exists" | "failed">;
}

export interface DocumentSaveInput {
  name: string;
  bytes: Uint8Array;
  sourcePath: string | null;
  targetLanguage: string;
}

export type DocumentSaveResult =
  | { ok: true; path: string }
  | { ok: false; reason: "cancelled" | "exists" | "failed" };

export { fileUriToPath } from "./file-uri";
export { supportsDocumentFormat };
export type { DocumentTranslationRoute };

export function documentMediaType(name: string): string | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return PDF;
  if (lower.endsWith(".docx")) return DOCX;
  if (lower.endsWith(".pptx")) return PPTX;
  if (lower.endsWith(".xlsx")) return XLSX;
  if (lower.endsWith(".txt")) return TXT;
  if (lower.endsWith(".md")) return MD;
  return null;
}

/** `<source-stem>.<target-language-id>.<original-extension>`. */
export function suggestedDocumentName(name: string, language: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name}.${language}`;
  return `${name.slice(0, dot)}.${language}${name.slice(dot)}`;
}

function samePath(left: string, right: string): boolean {
  return left.replaceAll("/", "\\").toLowerCase() === right.replaceAll("/", "\\").toLowerCase();
}

function baseName(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return slash >= 0 ? path.slice(slash + 1) : path;
}

async function fromPicked(
  item: PickedFileEntry,
  route: DocumentTranslationRoute,
): Promise<DocumentFileChoice> {
  const mediaType = documentMediaType(item.name);
  if (!mediaType) return { ok: false, reason: "unsupported" };
  if (!supportsDocumentFormat(item.name, route)) return { ok: false, reason: "unsupported" };
  if (item.status === "tooLarge" || item.size > DOCUMENT_INPUT_LIMIT_BYTES) {
    return { ok: false, reason: "tooLarge" };
  }
  if (item.size === 0 || item.file === null) return { ok: false, reason: "empty" };
  const bytes = new Uint8Array(await item.file.arrayBuffer());
  if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
  if (bytes.byteLength > DOCUMENT_INPUT_LIMIT_BYTES) return { ok: false, reason: "tooLarge" };
  return { ok: true, name: item.name, bytes, mediaType };
}

function normalizeReadBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (Array.isArray(raw)) return Uint8Array.from(raw);
  if (typeof raw === "object" && raw !== null) {
    const record = raw as Record<string, unknown>;
    const collected: number[] = [];
    for (let index = 0; Object.hasOwn(record, String(index)); index += 1) {
      const value = record[String(index)];
      if (typeof value !== "number") return null;
      collected.push(value);
    }
    if (collected.length > 0 || Object.keys(record).length === 0) {
      return Uint8Array.from(collected);
    }
  }
  return null;
}

function fromRead(
  read: DocumentRead,
  fallbackName: string,
  route: DocumentTranslationRoute,
): DocumentFileChoice {
  const bytes = read.status === "read" ? normalizeReadBytes(read.bytes) : null;
  if (read.status !== "read" || !bytes) {
    return { ok: false, reason: read.status === "read" ? "failed" : read.status };
  }
  const name = read.name && read.name.length > 0 ? read.name : fallbackName;
  const mediaType = documentMediaType(name);
  if (!mediaType) return { ok: false, reason: "unsupported" };
  if (!supportsDocumentFormat(name, route)) return { ok: false, reason: "unsupported" };
  if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
  if (bytes.byteLength > DOCUMENT_INPUT_LIMIT_BYTES) return { ok: false, reason: "tooLarge" };
  return { ok: true, name, bytes, mediaType };
}

/** Opens, accepts a drop, and saves one document for the chosen route. It does not upload. */
export function createDocumentFiles(ports: DocumentFilePorts) {
  return {
    open: async (route: DocumentTranslationRoute = "deepl"): Promise<DocumentFileChoice> => {
      const extensions =
        route === "local"
          ? LOCAL_DOCUMENT_EXTENSIONS
          : route === "ai"
            ? AI_DOCUMENT_EXTENSIONS
            : DEEPL_DOCUMENT_EXTENSIONS;
      const filterName =
        route === "local"
          ? t("documentTranslation.localFileFilter")
          : route === "ai"
            ? t("documentTranslation.aiFileFilter")
            : t("deepl.documentFileFilter");
      const picked = await ports.pickFiles({
        multiple: false,
        maxSize: DOCUMENT_INPUT_LIMIT_BYTES,
        filters: [{ name: filterName, extensions: [...extensions] }],
      });
      if (picked.length === 0) return { ok: false, reason: "cancelled" };
      if (picked.length > 1) return { ok: false, reason: "multiple" };
      return fromPicked(picked[0]!, route);
    },

    acceptDrop: async (
      event: DocumentDrop,
      route: DocumentTranslationRoute = "deepl",
    ): Promise<DocumentFileChoice> => {
      if (event.links.length > 0) return { ok: false, reason: "link" };
      if (event.uris.length > 1 || (event.uris.length === 0 && event.files.length > 1)) {
        return { ok: false, reason: "multiple" };
      }
      if (event.uris.length === 1) {
        const path = fileUriToPath(event.uris[0] ?? "");
        if (!path) return { ok: false, reason: "unsupported" };
        return fromRead(
          await ports.readDocument(path, DOCUMENT_INPUT_LIMIT_BYTES),
          baseName(path),
          route,
        );
      }
      if (event.files.length === 1) return fromPicked(event.files[0]!, route);
      return { ok: false, reason: "cancelled" };
    },

    save: async (input: DocumentSaveInput): Promise<DocumentSaveResult> => {
      const suggested = suggestedDocumentName(input.name, input.targetLanguage);
      const chosen = await ports.chooseSavePath(suggested);
      if (!chosen) return { ok: false, reason: "cancelled" };
      if (input.sourcePath && samePath(chosen, input.sourcePath)) {
        return { ok: false, reason: "exists" };
      }
      const outcome = await ports.writeNewFile(chosen, input.bytes);
      if (outcome !== "saved") return { ok: false, reason: outcome };
      return { ok: true, path: chosen };
    },
  };
}

/** Opens through the system picker and reads or saves through the native file boundary. */
export function createPlatformDocumentFiles() {
  return createDocumentFiles({
    pickFiles: (options) => Picker.pickFiles(options),
    readDocument: async (path, limit) => {
      const result = await DocumentFilesNative.readDocument(path, limit);
      return {
        status: result.status,
        bytes: result.bytes ?? undefined,
        name: result.name ?? undefined,
      };
    },
    chooseSavePath: (suggestedName) => DocumentFilesNative.chooseSavePath(suggestedName),
    writeNewFile: async (path, bytes) =>
      (await DocumentFilesNative.writeDocument(path, bytes)).status,
  });
}
