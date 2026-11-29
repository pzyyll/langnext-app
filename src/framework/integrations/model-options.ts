// ABOUTME: Helpers for mapping a saved channel model's token limit into host requests.

/** Returns a positive integer `maxTokens` limit configured on the saved model, or `null`. */
export function positiveModelMaxTokens(maxTokens: number | null | undefined): number | null {
  return typeof maxTokens === "number" && Number.isSafeInteger(maxTokens) && maxTokens > 0
    ? maxTokens
    : null;
}

/** Returns `{ maxOutputTokens }` when the resolved model route carries a positive `maxTokens`. */
export function modelMaxOutputTokensOption(maxTokens: number | null | undefined): {
  maxOutputTokens?: number;
} {
  const valid = positiveModelMaxTokens(maxTokens);
  return valid !== null ? { maxOutputTokens: valid } : {};
}
