/** How one document reaches the selected preset. */
export type DocumentTranslationRoute = "local" | "deepl" | "ai";

/** Formats the local reader and writer can round-trip without a provider document API. */
export const LOCAL_DOCUMENT_EXTENSIONS = ["txt", "md", "docx"] as const;

/** Formats DeepL documents accept for whole-file upload. */
export const DEEPL_DOCUMENT_EXTENSIONS = ["pdf", "docx", "pptx", "txt"] as const;

/** Formats the AI document agent reads and writes in the input format. */
export const AI_DOCUMENT_EXTENSIONS = ["pdf", "docx", "xlsx", "pptx", "md", "txt"] as const;

/** Lower-case extension without the dot, or null when the name has none. */
export function documentExtension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

/** Whether a file name can be translated through the chosen route. */
export function supportsDocumentFormat(
  name: string,
  route: DocumentTranslationRoute = "deepl",
): boolean {
  const extension = documentExtension(name);
  if (extension === null) return false;
  const supported =
    route === "local"
      ? LOCAL_DOCUMENT_EXTENSIONS
      : route === "ai"
        ? AI_DOCUMENT_EXTENSIONS
        : DEEPL_DOCUMENT_EXTENSIONS;
  return (supported as readonly string[]).includes(extension);
}
