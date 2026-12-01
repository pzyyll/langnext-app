/**
 * The document and bridge protocol for the local dictionary's full-entry WebView.
 *
 * The native renderer sanitizes the fragment before it reaches this module. This
 * module wraps that fragment in the offline document, bounds the final payload, and
 * validates the messages the page's bridge sends back. Actions carry MDD keys, never
 * filesystem paths: the host resolves a key in the current dictionary.
 */

/** The WebView2 inline-document limit, kept conservative: 1.5 MiB in UTF-8 and UTF-16 bytes. */
export const ENTRY_DOCUMENT_MAX_BYTES = 1_572_864;

const ENTRY_CONTENT_ROOT_ID = "nsh-entry-root";
const DEFAULT_FONT_SIZE = 16;
const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'";

/** A height that moved by less than this is layout jitter, not new content. */
const HEIGHT_JITTER_PX = 2;

const PERCENT_ESCAPE = /%(?:[0-9A-Fa-f]{2})/;

export interface EntryDocumentTheme {
  background: string;
  foreground: string;
  mutedForeground: string;
  border: string;
  accent: string;
  fontFamily: string;
  fontSize: number;
  /** Matches the app appearance so the page scrollbar is not the opposite scheme. */
  colorScheme: "light" | "dark";
}

export interface EntryDocument {
  html: string;
  documentId: string;
  bridgeScript: string;
}

export type EntryBridgeMessage =
  | { type: "ready"; documentId: string }
  | { type: "height"; documentId: string; height: number }
  | { type: "entry"; documentId: string; key: string; anchor: string | null }
  | { type: "sound"; documentId: string; key: string };

/**
 * A theme value goes inside a `<style>` element. Escape the characters that could
 * close it; the values are app tokens, not dictionary content.
 */
function cssValue(value: string): string {
  let out = "";
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      out += " ";
    } else if (character === "<") {
      out += "\\3c ";
    } else {
      out += character;
    }
  }
  return out;
}

function htmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function themeStyle(theme: EntryDocumentTheme): string {
  const fontSize =
    Number.isFinite(theme.fontSize) && theme.fontSize > 0 ? theme.fontSize : DEFAULT_FONT_SIZE;
  const scheme = theme.colorScheme === "dark" ? "dark" : "light";
  return [
    ":root{",
    `--nsh-entry-background:${cssValue(theme.background)};`,
    `--nsh-entry-foreground:${cssValue(theme.foreground)};`,
    `--nsh-entry-muted-foreground:${cssValue(theme.mutedForeground)};`,
    `--nsh-entry-border:${cssValue(theme.border)};`,
    `--nsh-entry-accent:${cssValue(theme.accent)};`,
    `--nsh-entry-font-family:${cssValue(theme.fontFamily)};`,
    `--nsh-entry-font-size:${fontSize}px`,
    "}",
    `html{color-scheme:${scheme};scrollbar-width:thin;scrollbar-color:var(--nsh-entry-muted-foreground) transparent}`,
    "html,body{margin:0;padding:0;height:auto;min-height:0}",
    "::-webkit-scrollbar{width:8px;height:8px}",
    "::-webkit-scrollbar-track{background:transparent}",
    "::-webkit-scrollbar-thumb{background:var(--nsh-entry-muted-foreground);border:2px solid transparent;border-radius:999px;background-clip:padding-box}",
    "::-webkit-scrollbar-button{display:none;width:0;height:0}",
    "body{background-color:var(--nsh-entry-background);color:var(--nsh-entry-foreground);" +
      "font-family:var(--nsh-entry-font-family);font-size:var(--nsh-entry-font-size);line-height:1.5}",
    `#${ENTRY_CONTENT_ROOT_ID}{overflow-wrap:break-word}`,
    `#${ENTRY_CONTENT_ROOT_ID} button[data-nsh-action]{font:inherit;color:var(--nsh-entry-accent);background:none;border:0;padding:0;text-decoration:underline;cursor:pointer}`,
    `#${ENTRY_CONTENT_ROOT_ID} button[data-nsh-action]:focus-visible{outline:2px solid var(--nsh-entry-accent);outline-offset:2px;border-radius:2px}`,
  ].join("");
}

function buildHtml(fragment: string, theme: EntryDocumentTheme, documentId: string): string {
  return [
    "<!DOCTYPE html><html><head>",
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>${themeStyle(theme)}</style>`,
    "</head><body>",
    `<div id="${ENTRY_CONTENT_ROOT_ID}" data-nsh-document-id="${htmlAttribute(documentId)}">`,
    fragment,
    "</div></body></html>",
  ].join("");
}

/**
 * Wraps a sanitized entry fragment in the offline document.
 *
 * The budget covers the final HTML, including the wrapper, theme CSS, and any
 * Base64 assets the fragment already holds. Both encodings count: WebView2 takes
 * the HTML string as UTF-16, while a byte budget also has to hold for UTF-8.
 * An oversize result means the caller must retry without optional assets.
 */
export function buildEntryDocument(
  fragment: string,
  theme: EntryDocumentTheme,
  documentId: string = crypto.randomUUID(),
): EntryDocument | { oversize: true } {
  const html = buildHtml(fragment, theme, documentId);
  const utf8Bytes = new TextEncoder().encode(html).byteLength;
  const utf16Bytes = html.length * 2;
  if (utf8Bytes > ENTRY_DOCUMENT_MAX_BYTES || utf16Bytes > ENTRY_DOCUMENT_MAX_BYTES) {
    return { oversize: true };
  }
  return { html, documentId, bridgeScript: buildEntryBridgeScript(documentId) };
}

/**
 * Sizes the read-only page to its content and forwards the two renderer actions.
 * Entry links and sound buttons are host messages. The script does not write HTML.
 */
export function buildEntryMeasureScript(documentId: string): string {
  return `(function () {
  "use strict";
  var documentId = ${JSON.stringify(documentId)};
  var rootId = "${ENTRY_CONTENT_ROOT_ID}";
  var lastHeight = -1;

  function post(message) {
    try {
      if (window.nsh && typeof window.nsh.postMessage === "function") {
        window.nsh.postMessage(JSON.stringify(message));
      }
    } catch (error) {
      // The host went away; there is no one left to report to.
    }
  }

  function measure() {
    var root = document.getElementById(rootId);
    if (!root) return;
    var box = root.getBoundingClientRect();
    var height = Math.max(root.offsetHeight, box.height);
    if (!isFinite(height) || height < 0) return;
    height = Math.round(height);
    // The host sizes the view to this height, and the page can lay out against
    // its viewport: a one-pixel reply would make both resize forever.
    if (Math.abs(height - lastHeight) < ${HEIGHT_JITTER_PX}) return;
    lastHeight = height;
    post({ type: "height", documentId: documentId, height: height });
  }

  function actionElement(target) {
    if (!target || typeof target.closest !== "function") return null;
    return target.closest("[data-nsh-action]");
  }

  function onActionClick(event) {
    var element = actionElement(event.target);
    if (!element) return;
    var action = element.getAttribute("data-nsh-action");
    if (action === "entry") {
      event.preventDefault();
      post({
        type: "entry",
        documentId: documentId,
        key: element.getAttribute("data-nsh-key") || "",
        anchor: element.getAttribute("data-nsh-anchor") || null
      });
    } else if (action === "sound") {
      event.preventDefault();
      post({
        type: "sound",
        documentId: documentId,
        key: element.getAttribute("data-nsh-key") || ""
      });
    }
  }

  function onSchemeClick(event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;
    var link = target.closest("a[href]");
    if (!link) return;
    var href = (link.getAttribute("href") || "").replace(/^\\s+/, "").toLowerCase();
    if (href.indexOf("nsh-entry:") === 0 || href.indexOf("nsh-sound:") === 0) {
      event.preventDefault();
    }
  }

  function start() {
    post({ type: "ready", documentId: documentId });
    var root = document.getElementById(rootId);
    if (root && typeof ResizeObserver === "function") new ResizeObserver(measure).observe(root);
    measure();
  }

  document.addEventListener("click", onActionClick, true);
  document.addEventListener("click", onSchemeClick, true);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
  window.addEventListener("load", measure);
})();`;
}

/**
 * The page bridge, injected by the host. It observes the content root rather than
 * the viewport, so the host can size the WebView to the entry, and it forwards
 * only the two renderer-issued actions. It reads attributes and never writes HTML.
 */
export function buildEntryBridgeScript(documentId: string): string {
  return `(function () {
  "use strict";

  var documentId = ${JSON.stringify(documentId)};
  var rootId = "${ENTRY_CONTENT_ROOT_ID}";
  var lastHeight = -1;

  function post(message) {
    try {
      if (window.nsh && typeof window.nsh.postMessage === "function") {
        window.nsh.postMessage(JSON.stringify(message));
      }
    } catch (error) {
      // The host went away; there is no one left to report to.
    }
  }

  function measure() {
    var root = document.getElementById(rootId);
    if (!root) return;
    var height = root.scrollHeight;
    if (!isFinite(height) || height < 0) height = root.offsetHeight;
    if (!isFinite(height) || height < 0) return;
    height = Math.round(height);
    // The host sizes the view to this height; a one-pixel reply loops.
    if (Math.abs(height - lastHeight) < ${HEIGHT_JITTER_PX}) return;
    lastHeight = height;
    post({ type: "height", documentId: documentId, height: height });
  }

  function actionElement(target) {
    if (!target || typeof target.closest !== "function") return null;
    return target.closest("[data-nsh-action]");
  }

  function onActionClick(event) {
    var element = actionElement(event.target);
    if (!element) return;
    var action = element.getAttribute("data-nsh-action");
    if (action === "entry") {
      event.preventDefault();
      post({
        type: "entry",
        documentId: documentId,
        key: element.getAttribute("data-nsh-key") || "",
        anchor: element.getAttribute("data-nsh-anchor") || null
      });
    } else if (action === "sound") {
      event.preventDefault();
      post({
        type: "sound",
        documentId: documentId,
        key: element.getAttribute("data-nsh-key") || ""
      });
    }
  }

  function onSchemeClick(event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;
    var link = target.closest("a[href]");
    if (!link) return;
    var href = (link.getAttribute("href") || "").replace(/^\\s+/, "").toLowerCase();
    if (href.indexOf("nsh-entry:") === 0 || href.indexOf("nsh-sound:") === 0) {
      event.preventDefault();
    }
  }

  function start() {
    post({ type: "ready", documentId: documentId });
    var root = document.getElementById(rootId);
    if (!root) return;
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(measure).observe(root);
    }
    measure();
  }

  document.addEventListener("click", onActionClick, true);
  document.addEventListener("click", onSchemeClick, true);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
  window.addEventListener("load", measure);
})();`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Decodes an action value once. The renderer percent-encodes each value once, so a
 * value that still holds a percent escape after decoding was encoded twice; it did
 * not come from this document and is rejected.
 */
function decodeActionValue(value: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  return PERCENT_ESCAPE.test(decoded) ? null : decoded;
}

function decodeActionKey(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const decoded = decodeActionValue(value);
  return decoded === null || decoded === "" ? null : decoded;
}

function decodeAnchor(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const decoded = decodeActionValue(value);
  if (decoded === null) return undefined;
  return decoded === "" ? null : decoded;
}

/**
 * Validates one message from the page. Only the visible, active document's typed
 * messages pass; a key is an opaque MDD resource key, never a URL or a path.
 *
 * A height is the document's own content height; the drawer compares it with
 * the screen and the user's choice, so it is not clamped to the current viewport.
 */
export function parseEntryBridgeMessage(
  raw: string,
  activeDocumentId: string,
  { documentVisible }: { documentVisible: boolean } = { documentVisible: true },
): EntryBridgeMessage | null {
  if (!documentVisible) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.documentId !== activeDocumentId) return null;
  const documentId = activeDocumentId;

  switch (data.type) {
    case "ready":
      return { type: "ready", documentId };
    case "height": {
      const height = data.height;
      if (typeof height !== "number" || !Number.isFinite(height) || height < 0) return null;
      return { type: "height", documentId, height };
    }
    case "entry": {
      const key = decodeActionKey(data.key);
      if (key === null) return null;
      const anchor = decodeAnchor(data.anchor);
      if (anchor === undefined) return null;
      return { type: "entry", documentId, key, anchor };
    }
    case "sound": {
      const key = decodeActionKey(data.key);
      if (key === null) return null;
      return { type: "sound", documentId, key };
    }
    default:
      return null;
  }
}
