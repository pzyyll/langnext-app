import { expect, test } from "nsh/test";
import {
  effectiveThinkingFacts,
  effectiveThinkingLevels,
  effectiveThinkingLevelMap,
  MODEL_THINKING_LEVELS,
  normalizeThinkingLevelMap,
  resolveRequestThinkingLevel,
  thinkingLevelLabel,
} from "./thinking-levels";

const base = {
  reasoning: true,
  thinkingLevels: ["off", "high"] as const,
  thinkingLevelMap: { off: null, high: "high" },
  thinkingLevelsCustomized: false,
  customThinkingLevelMap: null,
};

test("uses the built-in snapshot while customization is off", () => {
  expect(effectiveThinkingLevels(base)).toEqual(["off", "high"]);
  expect(effectiveThinkingLevelMap(base)).toEqual({ off: null, high: "high" });
});

test("a custom table fully replaces the snapshot; empty values mean native conversion", () => {
  const model = {
    ...base,
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { off: null, medium: "high", max: "" },
  };
  expect(effectiveThinkingLevels(model)).toEqual(["medium", "max"]);
  expect(effectiveThinkingLevelMap(model)).toEqual({ off: null, medium: "high" });
  expect(effectiveThinkingFacts(model).thinkingLevels).toEqual(["medium", "max"]);
});

test("normalization keeps empty values and drops unknown levels", () => {
  expect(normalizeThinkingLevelMap({ high: "", medium: "high", unknown: "x" })).toEqual({
    medium: "high",
    high: "",
  });
});

test("a stale preset selection falls back to Default", () => {
  expect(resolveRequestThinkingLevel("max", { thinkingLevels: ["off", "high"] })).toBeUndefined();
  expect(resolveRequestThinkingLevel("high", { thinkingLevels: ["off", "high"] })).toBe("high");
  expect(resolveRequestThinkingLevel("bogus", { thinkingLevels: ["off", "high"] })).toBeUndefined();
});

test("a non-reasoning model exposes no levels when customization is off", () => {
  expect(effectiveThinkingLevels({ ...base, reasoning: false })).toEqual([]);
  expect(effectiveThinkingLevelMap({ ...base, reasoning: false })).toBeNull();
  expect(effectiveThinkingFacts({ ...base, reasoning: false })).toEqual({
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
  });
});

test("an uncataloged model with built-in reasoning=false honors its custom thinking table", () => {
  const uncataloged = {
    reasoning: false,
    thinkingLevels: [] as const,
    thinkingLevelMap: null,
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { medium: "high" },
  };
  expect(effectiveThinkingFacts(uncataloged)).toEqual({
    reasoning: true,
    thinkingLevels: ["medium"],
    thinkingLevelMap: { medium: "high" },
  });
  expect(effectiveThinkingLevels(uncataloged)).toEqual(["medium"]);
  expect(effectiveThinkingLevelMap(uncataloged)).toEqual({ medium: "high" });

  // Empty or all-null custom table exposes Default only (reasoning: false).
  expect(
    effectiveThinkingFacts({
      ...uncataloged,
      customThinkingLevelMap: {},
    }),
  ).toEqual({
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
  });
  expect(
    effectiveThinkingFacts({
      ...uncataloged,
      customThinkingLevelMap: { medium: null },
    }),
  ).toEqual({
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
  });

  // Turning customization off restores the built-in snapshot while preserving customThinkingLevelMap.
  expect(
    effectiveThinkingFacts({
      ...uncataloged,
      thinkingLevelsCustomized: false,
    }),
  ).toEqual({
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
  });

  // Native empty string row keeps the level active while omitting the empty string from the map.
  expect(
    effectiveThinkingFacts({
      ...uncataloged,
      customThinkingLevelMap: { medium: "" },
    }),
  ).toEqual({
    reasoning: true,
    thinkingLevels: ["medium"],
    thinkingLevelMap: {},
  });
});

test("effectiveThinkingFacts safely handles omitted or undefined thinking fields on legacy records", () => {
  expect(
    effectiveThinkingFacts({
      reasoning: false,
      thinkingLevels: undefined,
      thinkingLevelMap: undefined,
      thinkingLevelsCustomized: undefined,
      customThinkingLevelMap: undefined,
    } as unknown as Parameters<typeof effectiveThinkingFacts>[0]),
  ).toEqual({
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
  });

  expect(
    effectiveThinkingFacts({
      reasoning: false,
      thinkingLevels: undefined,
      thinkingLevelMap: undefined,
      thinkingLevelsCustomized: true,
      customThinkingLevelMap: undefined,
    } as unknown as Parameters<typeof effectiveThinkingFacts>[0]),
  ).toEqual({
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
  });

  expect(
    effectiveThinkingFacts({
      reasoning: true,
      thinkingLevels: undefined,
      thinkingLevelMap: undefined,
      thinkingLevelsCustomized: undefined,
      customThinkingLevelMap: undefined,
    } as unknown as Parameters<typeof effectiveThinkingFacts>[0]),
  ).toEqual({
    reasoning: true,
    thinkingLevels: [],
    thinkingLevelMap: null,
  });
});

test("thinkingLevelLabel returns unlocalized pi-ai level names verbatim", () => {
  expect(MODEL_THINKING_LEVELS.map((level) => thinkingLevelLabel(level))).toEqual([
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
});
