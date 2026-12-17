import { expect, test } from "nsh/test";
import { installStructuredClone } from "../../../../src/modules/ai/runtime/quickjs";

interface CloneScope {
  structuredClone?: <T>(value: T) => T;
}

test("QuickJS: installs structuredClone when the host lacks one", () => {
  const scope = globalThis as unknown as CloneScope;
  const original = scope.structuredClone;
  try {
    delete scope.structuredClone;
    expect(installStructuredClone()).toBe(true);
    const input = { usage: { input: 1, output: 2, nested: { ok: true } }, list: [1, 2] };
    const clone = scope.structuredClone!(input);
    expect(clone).toEqual(input);
    expect(clone).not.toBe(input);
    expect(clone.usage).not.toBe(input.usage);
    expect(clone.list).not.toBe(input.list);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const clonedCycle = scope.structuredClone!(cyclic);
    expect(clonedCycle.self).toBe(clonedCycle);
    expect(installStructuredClone()).toBe(false);
  } finally {
    if (original === undefined) delete scope.structuredClone;
    else scope.structuredClone = original;
  }
});
