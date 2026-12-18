/** Task-scoped virtual workspace for one AI document job. */
export interface AiWorkspace {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<number>;
}

/** In-memory workspace for ephemeral jobs and tests. */
export class MemoryAiWorkspace implements AiWorkspace {
  private readonly files = new Map<string, string>();

  async read(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  async write(path: string, content: string): Promise<number> {
    this.files.set(path, content);
    return new TextEncoder().encode(content).byteLength;
  }
}

/**
 * Accepts only task-relative virtual paths. Absolute paths, traversal, drive
 * prefixes and backslashes are refused so a host path cannot enter the workspace.
 */
export function isTaskRelativePath(path: string): boolean {
  if (path.length === 0 || path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  const segments = path.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}
