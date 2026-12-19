import { locale } from "nsh";
import { t } from "nsh/i18n";
import type { IconName } from "../../components/ui/icon";

export type DocumentFormatTag = "PDF" | "DOCX" | "XLSX" | "PPTX" | "TXT" | "MD";

/** Returns the uppercase format badge tag for a supported document filename. */
export function documentFormatTag(name: string): DocumentFormatTag | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "PDF";
  if (lower.endsWith(".docx")) return "DOCX";
  if (lower.endsWith(".xlsx")) return "XLSX";
  if (lower.endsWith(".pptx")) return "PPTX";
  if (lower.endsWith(".txt")) return "TXT";
  if (lower.endsWith(".md")) return "MD";
  return null;
}

/** Chooses the matching icon for a supported document extension. */
export function documentFileIconName(name: string): IconName {
  const tag = documentFormatTag(name);
  if (tag === "PDF") return "file-pdf";
  if (tag === "TXT") return "file-text";
  if (tag === "MD") return "mdi:language-markdown-outline";
  return "mdi:file-document-outline";
}

/** Formats a locale-aware integer character count. */
export function formatCharacterCount(count: number): string {
  return new Intl.NumberFormat(locale()).format(count);
}

/** Formats a byte count cleanly for compact metadata rows. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Formats an ISO timestamp as a concise relative label for recent translation rows. */
export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const diffSeconds = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  if (diffSeconds < 60) return t("documentTranslation.history.justNow");
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return t("documentTranslation.history.minutesAgo", { count: diffMinutes });
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return t("documentTranslation.history.hoursAgo", { count: diffHours });
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return t("documentTranslation.history.yesterday");
  if (diffDays < 7) {
    return t("documentTranslation.history.daysAgo", { count: diffDays });
  }
  return new Intl.DateTimeFormat(locale(), { month: "short", day: "numeric" }).format(
    new Date(then),
  );
}

/** Adds soft break opportunities to long unbroken display tokens without changing ordinary labels. */
export function breakableDisplayText(value: string, compact = false): string {
  const threshold = compact ? 25 : 160;
  const size = compact ? 18 : 80;
  if (value.length < threshold) return value;
  return value.replace(new RegExp(`\\S{${threshold},}`, "g"), (token) =>
    token.replace(new RegExp(`(.{${size}})`, "g"), "$1\n"),
  );
}
