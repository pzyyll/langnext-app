import { DocumentFilesNative, ImageTranslationNative } from "langnext-native";
import { Clipboard, Picker, type PickFilesOptions, type PickedFile } from "nsh";
import { t } from "nsh/i18n";
import { OCR_MAX_IMAGE_BYTES } from "../integrations/ocr/recognition";
import { readLocalResourceBytes } from "../services/http";
import { fileUriToPath } from "./file-uri";

/** Largest still image this app imports. Decimal megabytes, not a provider limit. */
export const IMAGE_INPUT_LIMIT_BYTES = 10_000_000;

/** The three containers one run accepts, sniffed from the bytes, never the name. */
export type ImageFormat = "png" | "jpeg" | "webp";

export interface ImageInput {
  /** The display name: the file name, or the localized clipboard name. */
  name: string;
  /** The file as the user supplied it; the left pane and history keep these bytes. */
  bytes: Uint8Array;
  format: ImageFormat;
  /** Width as displayed, after the EXIF orientation is applied. */
  width: number;
  /** Height as displayed, after the EXIF orientation is applied. */
  height: number;
  /** The oriented image re-encoded as PNG: the only bytes recognition receives. */
  png: Uint8Array;
  sourcePath: string | null;
}

export type ImageFileFailure =
  | "cancelled"
  | "empty"
  | "tooLarge"
  | "unsupported"
  | "multiple"
  | "directory"
  | "link"
  | "failed"
  | "corrupt"
  | "animated"
  /** The working PNG recognition would read is over its own limit. */
  | "workingTooLarge"
  /** The clipboard holds no image. */
  | "noImage"
  /** The chosen save path is the source file. */
  | "exists";

export type ImageFileChoice = ({ ok: true } & ImageInput) | { ok: false; reason: ImageFileFailure };

/** The picked-file fields this app reads; `pickFolder` adds `relativePath`, drops do not carry it. */
type PickedFileEntry = Omit<PickedFile, "relativePath">;

export interface ImageDrop {
  uris: readonly string[];
  links: readonly string[];
  files: readonly PickedFileEntry[];
}

/** What one native decode reported, as the platform adapter hands it over. */
export interface ImageAnalysisRead {
  status: string;
  format: string | null;
  width: number | null;
  height: number | null;
  png: Uint8Array | null;
}

export interface ImageFileRead {
  status: string;
  bytes?: Uint8Array;
  name?: string;
}

export interface ImageSaveInput {
  name: string;
  bytes: Uint8Array;
  sourcePath: string | null;
  /** The resolved target language, for the translated file name. */
  targetLanguage: string;
  /** The source container the result was encoded in; the saved copy keeps it. */
  format: string;
}

export type ImageSaveResult =
  | { ok: true; path: string }
  | { ok: false; reason: "cancelled" | "exists" | "failed" };

export interface ImageFilePorts {
  pickFiles(options: PickFilesOptions): Promise<PickedFileEntry[]>;
  readFile(path: string, limit: number): Promise<ImageFileRead>;
  /** The image on the system clipboard, only after a paste action. */
  readClipboardImage(): Promise<{ url: string } | null>;
  readResource(url: string, limit: number): Promise<Uint8Array | "tooLarge" | "failed">;
  analyze(bytes: Uint8Array, limit: number): Promise<ImageAnalysisRead>;
  chooseSavePath(suggestedName: string): Promise<string | null>;
  /** Writes the dialog-selected destination; its overwrite confirmation has already been resolved. */
  writeNewFile(path: string, bytes: Uint8Array): Promise<"saved" | "exists" | "failed">;
}

export { fileUriToPath } from "./file-uri";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"]);

/** The extension the chosen save path (and so its dialog filter) carries for one format. */
function extensionOf(format: string): string {
  if (format === "jpeg") return "jpg";
  return format === "webp" ? "webp" : "png";
}

/**
 * `<source-stem>.<target-language-id>.<image-extension>`. A name without an image
 * extension (a clipboard name) keeps its whole text as the stem, and the extension
 * always follows the encoded format, so the save dialog never defaults to a document.
 */
export function suggestedImageName(name: string, language: string, format: string): string {
  const extension = extensionOf(format);
  const dot = name.lastIndexOf(".");
  const candidate = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  const stem = IMAGE_EXTENSIONS.has(candidate) ? name.slice(0, dot) : name;
  return `${stem}.${language}.${extension}`;
}

function samePath(left: string, right: string): boolean {
  return left.replaceAll("/", "\\").toLowerCase() === right.replaceAll("/", "\\").toLowerCase();
}

function baseName(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return slash >= 0 ? path.slice(slash + 1) : path;
}

function formatOf(raw: string | null): ImageFormat | null {
  if (raw === "png" || raw === "jpeg" || raw === "webp") return raw;
  return null;
}

function normalizeBytes(raw: unknown): Uint8Array | null {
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

function analysisFailure(status: string): ImageFileFailure {
  switch (status) {
    case "empty":
      return "empty";
    case "tooLarge":
      return "tooLarge";
    case "unsupported":
      return "unsupported";
    case "animated":
      return "animated";
    case "corrupt":
      return "corrupt";
    default:
      return "failed";
  }
}

/**
 * Opens, accepts a drop, and pastes one still PNG, JPEG, or WebP. Every path ends in
 * the same validated input, and nothing is uploaded here.
 */
export function createImageFiles(ports: ImageFilePorts) {
  const fromBytes = async (
    bytes: Uint8Array,
    name: string,
    sourcePath: string | null,
  ): Promise<ImageFileChoice> => {
    if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
    if (bytes.byteLength > IMAGE_INPUT_LIMIT_BYTES) return { ok: false, reason: "tooLarge" };
    const analysis = await ports.analyze(bytes, IMAGE_INPUT_LIMIT_BYTES);
    if (analysis.status !== "ok") return { ok: false, reason: analysisFailure(analysis.status) };
    const format = formatOf(analysis.format);
    const png = normalizeBytes(analysis.png);
    if (format === null || png === null) return { ok: false, reason: "failed" };
    if (
      analysis.width === null ||
      analysis.height === null ||
      !Number.isSafeInteger(analysis.width) ||
      !Number.isSafeInteger(analysis.height) ||
      analysis.width <= 0 ||
      analysis.height <= 0
    ) {
      return { ok: false, reason: "failed" };
    }
    // Recognition keeps its own PNG limit: an image that cannot fit asks for another.
    if (png.byteLength > OCR_MAX_IMAGE_BYTES) return { ok: false, reason: "workingTooLarge" };
    return {
      ok: true,
      name,
      bytes,
      format,
      width: analysis.width,
      height: analysis.height,
      png,
      sourcePath,
    };
  };

  const fromPicked = async (item: PickedFileEntry, sourcePath: string | null) => {
    if (item.status === "tooLarge" || item.size > IMAGE_INPUT_LIMIT_BYTES) {
      return { ok: false, reason: "tooLarge" } as const;
    }
    if (item.size === 0 || item.file === null) return { ok: false, reason: "empty" } as const;
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    return fromBytes(bytes, item.name, sourcePath);
  };

  const fromRead = async (read: ImageFileRead, fallbackName: string) => {
    if (read.status !== "read") {
      return { ok: false, reason: analysisFailure(read.status) } as const;
    }
    const bytes = normalizeBytes(read.bytes);
    if (bytes === null) return { ok: false, reason: "failed" } as const;
    const name = read.name && read.name.length > 0 ? read.name : fallbackName;
    return fromBytes(bytes, name, null);
  };

  return {
    open: async (): Promise<ImageFileChoice> => {
      const picked = await ports.pickFiles({
        multiple: false,
        maxSize: IMAGE_INPUT_LIMIT_BYTES,
        filters: [
          { name: t("imageTranslation.fileFilter"), extensions: ["png", "jpg", "jpeg", "webp"] },
        ],
      });
      if (picked.length === 0) return { ok: false, reason: "cancelled" };
      if (picked.length > 1) return { ok: false, reason: "multiple" };
      return fromPicked(picked[0]!, null);
    },

    acceptDrop: async (event: ImageDrop): Promise<ImageFileChoice> => {
      if (event.links.length > 0) return { ok: false, reason: "link" };
      if (event.uris.length > 1 || (event.uris.length === 0 && event.files.length > 1)) {
        return { ok: false, reason: "multiple" };
      }
      if (event.uris.length === 1) {
        const path = fileUriToPath(event.uris[0] ?? "");
        if (!path) return { ok: false, reason: "unsupported" };
        return fromRead(await ports.readFile(path, IMAGE_INPUT_LIMIT_BYTES), baseName(path));
      }
      if (event.files.length === 1) return fromPicked(event.files[0]!, null);
      return { ok: false, reason: "cancelled" };
    },

    /** Reads the clipboard only when the user asked to paste; nothing else touches it. */
    paste: async (): Promise<ImageFileChoice> => {
      const clipboard = await ports.readClipboardImage();
      if (clipboard === null) return { ok: false, reason: "noImage" };
      const bytes = await ports.readResource(clipboard.url, IMAGE_INPUT_LIMIT_BYTES);
      if (bytes === "tooLarge") return { ok: false, reason: "tooLarge" };
      if (bytes === "failed") return { ok: false, reason: "failed" };
      return fromBytes(bytes, t("imageTranslation.clipboardName"), null);
    },

    save: async (input: ImageSaveInput): Promise<ImageSaveResult> => {
      const suggested = suggestedImageName(input.name, input.targetLanguage, input.format);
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

/** Opens through the system picker and reads through the native file boundary. */
export function createPlatformImageFiles() {
  return createImageFiles({
    pickFiles: (options) => Picker.pickFiles(options),
    readFile: async (path, limit) => {
      const result = await ImageTranslationNative.readFile(path, limit);
      return {
        status: result.status,
        bytes: result.bytes ?? undefined,
        name: result.name ?? undefined,
      };
    },
    readClipboardImage: async () => {
      try {
        const image = await Clipboard.readImage();
        return image ? { url: image.url } : null;
      } catch {
        return null;
      }
    },
    readResource: (url, limit) => readLocalResourceBytes(url, limit),
    analyze: async (bytes, limit) => {
      const result = await ImageTranslationNative.analyze(bytes, limit);
      return {
        status: result.status,
        format: result.format ?? null,
        width: result.width ?? null,
        height: result.height ?? null,
        png: (result.png as Uint8Array | null | undefined) ?? null,
      };
    },
    chooseSavePath: (suggestedName) => DocumentFilesNative.chooseSavePath(suggestedName),
    writeNewFile: async (path, bytes) =>
      (await DocumentFilesNative.writeDocument(path, bytes)).status,
  });
}
