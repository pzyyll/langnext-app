/**
 * The host runtime has no `structuredClone` (NSH QuickJS), but pi-ai and pi-durable
 * clone credentials, tool arguments, messages and usage with it. This installs a
 * JSON-shaped implementation once per process; native implementations are kept.
 */

interface StructuredCloneScope {
  structuredClone?: <T>(value: T) => T;
}

function scope(): StructuredCloneScope {
  return globalThis as unknown as StructuredCloneScope;
}

function cloneValue(value: unknown, seen: Map<object, unknown>): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  if (typeof value === "function" || typeof value === "symbol") {
    throw new Error("structuredClone: value cannot be cloned");
  }
  const source = value as object;
  const existing = seen.get(source);
  if (existing !== undefined) return existing;
  if (source instanceof Date) return new Date(source.getTime());
  if (source instanceof Uint8Array) return source.slice();
  if (source instanceof ArrayBuffer) return source.slice(0);
  if (Array.isArray(source)) {
    const copy: unknown[] = [];
    seen.set(source, copy);
    for (const item of source) copy.push(cloneValue(item, seen));
    return copy;
  }
  if (source instanceof Map) {
    const copy = new Map<unknown, unknown>();
    seen.set(source, copy);
    for (const [key, item] of source) copy.set(cloneValue(key, seen), cloneValue(item, seen));
    return copy;
  }
  if (source instanceof Set) {
    const copy = new Set<unknown>();
    seen.set(source, copy);
    for (const item of source) copy.add(cloneValue(item, seen));
    return copy;
  }
  const copy: Record<string, unknown> = {};
  seen.set(source, copy);
  for (const key of Object.keys(source)) {
    copy[key] = cloneValue((source as Record<string, unknown>)[key], seen);
  }
  return copy;
}

/** Installs the fallback only when the host lacks one; returns whether it installed. */
export function installStructuredClone(): boolean {
  const target = scope();
  if (typeof target.structuredClone === "function") return false;
  target.structuredClone = <T>(value: T): T => cloneValue(value, new Map()) as T;
  return true;
}

interface ImmediateScope {
  setImmediate?: (callback: (...args: unknown[]) => void, ...args: unknown[]) => unknown;
}

/**
 * NSH QuickJS has neither setImmediate nor MessageChannel. pi-durable's writer uses a
 * macrotask hop between publishing grouped commit parts, so install its preferred
 * host primitive rather than letting the writer fall through to MessageChannel.
 */
export function installSetImmediate(): boolean {
  const target = globalThis as unknown as ImmediateScope;
  if (typeof target.setImmediate === "function") return false;
  target.setImmediate = (callback, ...args) => {
    return globalThis.setTimeout(() => callback(...args), 0);
  };
  return true;
}
