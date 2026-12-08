/** The separate interactive full-entry mode stays off. The read-only page still forwards entry links and sound. */
export const FULL_ENTRY_JAVASCRIPT_APPROVED = false;

export type FullEntryAvailability = "available" | "platform" | "unapproved";

/** The desktops embed a web view that shows the entry: Windows' WebView2 and macOS's WKWebView. */
const EMBEDDING_DESKTOPS: ReadonlySet<string> = new Set(["windows", "macos"]);

/** Whether this platform embeds a web view that can show the entry at all, whatever it may run. */
export function canEmbedFullEntry(platformOs: string): boolean {
  return EMBEDDING_DESKTOPS.has(platformOs);
}

/**
 * The platform decision comes before any runtime WebView check: a platform that
 * happens to embed a WebView is not qualified unless this build supports it.
 */
export function resolveFullEntryAvailability(
  platformOs: string,
  javascriptApproved: boolean = FULL_ENTRY_JAVASCRIPT_APPROVED,
): FullEntryAvailability {
  if (!canEmbedFullEntry(platformOs)) return "platform";
  return javascriptApproved ? "available" : "unapproved";
}
