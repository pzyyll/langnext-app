import { expect, test } from "nsh/test";
import { t } from "nsh/i18n";
import {
  effectiveThinkingFacts,
  effectiveThinkingLevels,
  effectiveThinkingLevelMap,
  MODEL_THINKING_LEVELS,
  normalizeThinkingLevelMap,
  requiresExplicitThinkingValue,
  resolveRequestThinkingLevel,
  resolveThinkingValueRule,
  thinkingLevelLabel,
  validateThinkingLevelEntry,
  type ThinkingLevelRuleContext,
} from "../../../../src/modules/ai/runtime/thinking-levels";

const base = {
  reasoning: true,
  thinkingLevels: ["off", "low", "high", "max"] as const,
  thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
  thinkingLevelsCustomized: false,
  customThinkingLevelMap: null,
};

test("uses the built-in snapshot while customization is off", () => {
  expect(effectiveThinkingLevels(base)).toEqual(["off", "low", "high", "max"]);
  expect(effectiveThinkingLevelMap(base)).toEqual({
    minimal: null,
    low: "low",
    medium: null,
    high: "high",
    xhigh: null,
    max: "max",
  });
});

test("a custom table fully replaces the snapshot; empty values mean native conversion", () => {
  const model = {
    ...base,
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { off: null, medium: "high", max: "max" },
  };
  expect(effectiveThinkingLevels(model)).toEqual(["medium", "max"]);
  expect(effectiveThinkingLevelMap(model)).toEqual({
    off: null,
    minimal: null,
    low: null,
    medium: "high",
    high: null,
    xhigh: null,
    max: "max",
  });
  expect(effectiveThinkingFacts(model).thinkingLevels).toEqual(["medium", "max"]);
});

test("custom xhigh and max rows need an explicit mapping to stay selectable", () => {
  const model = {
    ...base,
    thinkingLevelsCustomized: true,
    customThinkingLevelMap: { medium: "", max: "", xhigh: "" },
  };
  expect(effectiveThinkingLevels(model)).toEqual(["medium"]);
});

test("extended levels require an explicit mapping even from a native row", () => {
  const rules: ThinkingLevelRuleContext = { api: "openai-completions", modelId: "gpt-5.2" };
  const required = t("models.error.thinkingLevelValueRequired");
  expect(requiresExplicitThinkingValue("xhigh")).toBe(true);
  expect(requiresExplicitThinkingValue("max")).toBe(true);
  expect(requiresExplicitThinkingValue("high")).toBe(false);
  expect(validateThinkingLevelEntry(rules, { level: "max", value: "", native: true })).toBe(
    required,
  );
  expect(validateThinkingLevelEntry(rules, { level: "xhigh", value: "   ", native: true })).toBe(
    required,
  );
  expect(validateThinkingLevelEntry(rules, { level: "max", value: "max" })).toBeNull();
  expect(validateThinkingLevelEntry(rules, { level: "low", value: "", native: true })).toBeNull();
  expect(validateThinkingLevelEntry(rules, { level: "low", value: "", native: false })).toBe(
    required,
  );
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
  const completeMap = {
    off: null,
    minimal: null,
    low: null,
    medium: "high",
    high: null,
    xhigh: null,
    max: null,
  };
  expect(effectiveThinkingFacts(uncataloged)).toEqual({
    reasoning: true,
    thinkingLevels: ["medium"],
    thinkingLevelMap: completeMap,
  });
  expect(effectiveThinkingLevels(uncataloged)).toEqual(["medium"]);
  expect(effectiveThinkingLevelMap(uncataloged)).toEqual(completeMap);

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

  // A native empty string keeps the level active and omits its mapping from the temporary map.
  expect(
    effectiveThinkingFacts({
      ...uncataloged,
      customThinkingLevelMap: { medium: "" },
    }),
  ).toEqual({
    reasoning: true,
    thinkingLevels: ["medium"],
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: null,
      high: null,
      xhigh: null,
      max: null,
    },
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

test("Pi mapping, not the saved snapshot, decides whether a level is selectable", () => {
  // A snapshot that still lists off cannot override an explicit Pi exclusion.
  const conflicting = {
    reasoning: true,
    thinkingLevels: ["off", "high"] as const,
    thinkingLevelMap: { off: null, high: "high" },
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
  };
  expect(effectiveThinkingLevels(conflicting)).toEqual(["high"]);

  // A consistent snapshot keeps off, because Pi converts it natively.
  const consistent = {
    reasoning: true,
    thinkingLevels: ["off", "low", "high", "max"] as const,
    thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
  };
  expect(effectiveThinkingLevels(consistent)).toEqual(["off", "low", "high", "max"]);
});

test("a saved level without its required Pi mapping never becomes selectable", () => {
  const missingMappings = {
    reasoning: true,
    thinkingLevels: ["low", "xhigh", "max"] as const,
    thinkingLevelMap: { low: "low" },
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
  };
  expect(effectiveThinkingLevels(missingMappings)).toEqual(["low"]);
});

test("narrowed officialValues constrain native conversions while keeping valid mapped row names", () => {
  const gpt52Rules: ThinkingLevelRuleContext = {
    api: "openai-completions",
    modelId: "gpt-5.2",
    officialValues: {
      positiveValues: ["low", "medium", "high", "xhigh"],
      off: "none",
    },
  };
  expect(resolveThinkingValueRule(gpt52Rules, "minimal")).toEqual({
    kind: "enum",
    values: ["low", "medium", "high", "xhigh"],
    allowNative: false,
  });
  expect(
    validateThinkingLevelEntry(gpt52Rules, { level: "minimal", value: "", native: true }),
  ).toBe(t("models.error.thinkingLevelValueRequired"));
  expect(validateThinkingLevelEntry(gpt52Rules, { level: "minimal", value: "high" })).toBeNull();
  expect(validateThinkingLevelEntry(gpt52Rules, { level: "high", value: "max" })).toBe(
    t("models.error.thinkingLevelValueNotAllowed", {
      allowed: "low, medium, high, xhigh",
    }),
  );
  expect(
    validateThinkingLevelEntry(gpt52Rules, { level: "off", value: "", native: true }),
  ).toBeNull();

  const gpt5Rules: ThinkingLevelRuleContext = {
    api: "openai-completions",
    modelId: "gpt-5",
    officialValues: {
      positiveValues: ["minimal", "low", "medium", "high"],
    },
  };
  expect(resolveThinkingValueRule(gpt5Rules, "off")).toEqual({ kind: "unsupported" });
  expect(validateThinkingLevelEntry(gpt5Rules, { level: "off", value: "none" })).toBe(
    t("models.error.thinkingLevelUnsupported", { level: "off" }),
  );

  const nonReasoningRules: ThinkingLevelRuleContext = {
    api: "openai-completions",
    modelId: "gpt-4o",
    officialValues: { positiveValues: [] },
  };
  expect(resolveThinkingValueRule(nonReasoningRules, "off")).toEqual({ kind: "unsupported" });
  expect(resolveThinkingValueRule(nonReasoningRules, "high")).toEqual({ kind: "unsupported" });

  // Anthropic adaptive maps native minimal to low, so native minimal remains allowed.
  const adaptiveRules: ThinkingLevelRuleContext = {
    api: "anthropic-messages",
    modelId: "deepseek-flash",
    compat: { forceAdaptiveThinking: true },
  };
  expect(resolveThinkingValueRule(adaptiveRules, "minimal")).toMatchObject({
    kind: "enum",
    allowNative: true,
  });
});
