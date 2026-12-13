import { expect, test } from "nsh/test";
import {
  effectiveThinkingFacts,
  effectiveThinkingLevels,
  effectiveThinkingLevelMap,
  normalizeThinkingLevelMap,
  resolveRequestThinkingLevel,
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

test("a non-reasoning model exposes no levels", () => {
  expect(effectiveThinkingLevels({ ...base, reasoning: false })).toEqual([]);
  expect(effectiveThinkingLevelMap({ ...base, reasoning: false })).toBeNull();
});
