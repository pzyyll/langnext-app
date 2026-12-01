// ABOUTME: The platform and JavaScript policy for the local dictionary full-entry view.
// ABOUTME: Both decisions gate the action before any WebView is constructed.

/** The separate interactive full-entry mode stays off. The read-only page still forwards entry links and sound. */
export const FULL_ENTRY_JAVASCRIPT_APPROVED = false;

export type FullEntryAvailability = "available" | "platform" | "unapproved";

/**
 * The platform decision comes before any runtime WebView check: a platform that
 * happens to embed a WebView is not qualified unless this build supports it.
 */
export function resolveFullEntryAvailability(
  platformOs: string,
  javascriptApproved: boolean = FULL_ENTRY_JAVASCRIPT_APPROVED,
): FullEntryAvailability {
  if (platformOs !== "windows") return "platform";
  return javascriptApproved ? "available" : "unapproved";
}
