import { fileUriToPath } from "../../../platform/file-uri";

export { fileUriToPath };

export function hasMdxExtension(path: string): boolean {
  return /\.mdx$/i.test(path.trim());
}

/** Fallback kind inferred purely from a path string when the file does not exist on disk. */
export function fallbackPathKind(path: string): "folder" | "file" {
  return hasMdxExtension(path) ? "file" : "folder";
}

/**
 * Folder a configured source opens: a folder opens itself, a file opens the folder that holds it.
 * A file with no parent folder resolves null.
 */
export function sourceDirectory(kind: "folder" | "file", path: string): string | null {
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (kind === "folder") return trimmed;
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (slash <= 0) return null;
  if (slash === 2 && /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.slice(0, slash);
}

function stripOuterQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1).trim();
    }
  }
  return value;
}

function normalizeCandidate(raw: string): string | null {
  const unquoted = stripOuterQuotes(raw.trim());
  if (!unquoted) return null;
  if (/^file:\/\//i.test(unquoted)) return fileUriToPath(unquoted);
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(unquoted)) return null;
  return unquoted;
}

function deduplicatePaths(items: readonly (string | null)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

/** Splits pasted/typed multi-line path text, strips Explorer quotes, converts `file://` URIs, and deduplicates. */
export function parsePathInput(raw: string): string[] {
  const lines = raw.split(/\r?\n/);
  return deduplicatePaths(lines.map(normalizeCandidate));
}

export function parseDroppedUris(uris: readonly string[]): string[] {
  return deduplicatePaths(uris.map(normalizeCandidate));
}
