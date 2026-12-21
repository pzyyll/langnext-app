function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Short display label for an audio attribution link; preserves the full URL for tooltips and open actions. */
export function formatAudioSourceLabel(url: string, file?: string): string {
  const trimmedFile = file?.trim();
  if (trimmedFile) return trimmedFile;
  try {
    const parsed = new URL(url);
    const decodedPath = safeDecode(parsed.pathname);
    const segments = decodedPath.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      if (/^file:/i.test(last)) {
        const name = last.slice(5).trim();
        if (name) return name;
      }
      if (last.includes(".")) return last;
    }
    return `${parsed.host}${decodedPath === "/" ? "" : decodedPath}${parsed.search}`;
  } catch {
    return url;
  }
}

/** Short display label for an entry source URL without its scheme. */
export function formatSourceLinkLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const decodedPath = safeDecode(parsed.pathname);
    return `${parsed.host}${decodedPath === "/" ? "" : decodedPath}${parsed.search}`;
  } catch {
    return url;
  }
}
