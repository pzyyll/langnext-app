/** One task-relative workspace file with its UTF-8 byte length. */
export interface AiWorkspaceFile {
  path: string;
  byteLength: number;
}

export type AiWorkspaceEditResult =
  | { ok: true; lineRange: { start: number; end: number } }
  | { ok: false; reason: "missing" | "not-found" | "ambiguous" };

/** Task-scoped virtual workspace for one AI document job. */
export interface AiWorkspace {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<number>;
  edit(path: string, oldText: string, newText: string): Promise<AiWorkspaceEditResult>;
  list(): Promise<AiWorkspaceFile[]>;
  delete(path: string): Promise<boolean>;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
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

  async edit(path: string, oldText: string, newText: string): Promise<AiWorkspaceEditResult> {
    const current = this.files.get(path);
    if (current === undefined) return { ok: false, reason: "missing" };
    const first = current.indexOf(oldText);
    if (first < 0) return { ok: false, reason: "not-found" };
    if (current.indexOf(oldText, first + oldText.length) >= 0) {
      return { ok: false, reason: "ambiguous" };
    }
    const updated = `${current.slice(0, first)}${newText}${current.slice(first + oldText.length)}`;
    this.files.set(path, updated);
    const start = lineNumberAt(updated, first);
    const end = start + (newText.match(/\n/g)?.length ?? 0);
    return { ok: true, lineRange: { start, end } };
  }

  async list(): Promise<AiWorkspaceFile[]> {
    return [...this.files.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([path, content]) => ({
        path,
        byteLength: new TextEncoder().encode(content).byteLength,
      }));
  }

  async delete(path: string): Promise<boolean> {
    return this.files.delete(path);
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
