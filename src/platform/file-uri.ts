/** Turns one `file://` URL into a local path. Any other URL, including `https`, is refused. */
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
