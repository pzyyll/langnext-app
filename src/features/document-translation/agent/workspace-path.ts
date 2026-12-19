/**
 * Accepts only task-relative virtual workspace paths. Absolute paths, traversal,
 * drive prefixes, backslashes, empty segments, and percent escapes are refused.
 */
export function isTaskRelativePath(path: string): boolean {
  if (path.length === 0 || path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/") || path.startsWith("~") || path.includes(":")) return false;
  const segments = path.split("/");
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      segment !== "." &&
      segment !== ".." &&
      !segment.startsWith("~") &&
      !segment.includes("%"),
  );
}
