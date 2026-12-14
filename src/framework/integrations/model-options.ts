import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export function positiveModelMaxTokens(maxTokens: number | null | undefined): number | null {
  return typeof maxTokens === "number" && Number.isSafeInteger(maxTokens) && maxTokens > 0
    ? maxTokens
    : null;
}

export function modelMaxOutputTokensOption(maxTokens: number | null | undefined): {
  maxOutputTokens?: number;
} {
  const valid = positiveModelMaxTokens(maxTokens);
  return valid !== null ? { maxOutputTokens: valid } : {};
}

export function modelThinkingLevelOption(thinkingLevel: ModelThinkingLevel | undefined): {
  thinkingLevel?: ModelThinkingLevel;
} {
  return thinkingLevel !== undefined ? { thinkingLevel } : {};
}
