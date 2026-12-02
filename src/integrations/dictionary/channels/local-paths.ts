// ABOUTME: Pure path normalization and file:// URI parsing helpers for local dictionary imports.

/** Whether a path ends with `.mdx` (case-insensitive). */
export function hasMdxExtension(path: string): boolean {
  return /\.mdx$/i.test(path.trim());
}

/** Fallback kind inferred purely from a path string when the file does not exist on disk. */
export function fallbackPathKind(path: string): "folder" | "file" {
  return hasMdxExtension(path) ? "file" : "folder";
}

/**
 * Folder a configured source opens.
 * A folder source opens itself. An MDX file opens the folder that holds it.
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

/** Converts a `file://` URI into a local OS path, preserving Windows drive letters, UNC shares, and POSIX paths. */
export function fileUriToPath(uri: string): string | null {
  const trimmed = uri.trim();
  if (!/^file:\/\//i.test(trimmed)) return null;
  const rest = trimmed.slice("file://".length);
  const slashIndex = rest.indexOf("/");
  const host = slashIndex === -1 ? rest : rest.slice(0, slashIndex);
  const rawPath = slashIndex === -1 ? "" : rest.slice(slashIndex);

  let decodedHost: string;
  let decodedPath: string;
  try {
    decodedHost = decodeURIComponent(host);
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }

  if (decodedHost && decodedHost.toLowerCase() !== "localhost") {
    if (!decodedPath || decodedPath === "/") return null;
    return `\\\\${decodedHost}${decodedPath.replaceAll("/", "\\")}`;
  }

  if (/^\/[A-Za-z]:(?:\/|$)/.test(decodedPath)) {
    return decodedPath.slice(1).replaceAll("/", "\\");
  }

  return decodedPath || null;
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

/** Converts dropped `file://` URIs (or bare paths) into deduplicated local OS paths. */
export function parseDroppedUris(uris: readonly string[]): string[] {
  return deduplicatePaths(uris.map(normalizeCandidate));
}
