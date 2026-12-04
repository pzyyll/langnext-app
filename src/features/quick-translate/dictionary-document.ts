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
const ENTRY_FRAME_ID = "nsh-entry-frame";
/** The URL a srcdoc frame's own fragment links resolve against. */
const SRCDOC_BASE_HREF = "about:srcdoc";
const BASE_URI_NONE = "base-uri 'none'";
/** Only the shell permits the frame's base URL, which keeps a fragment jump inside the entry. */
const BASE_URI_FRAME = "base-uri about:";
const DEFAULT_FONT_SIZE = 16;
const CSP = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'unsafe-inline'; connect-src 'none'; ${BASE_URI_NONE}; form-action 'none'`;

/** A height that moved by less than this is layout jitter, not new content. */
const HEIGHT_JITTER_PX = 2;

const PERCENT_ESCAPE = /%(?:[0-9A-Fa-f]{2})/;

const SOUND_LINK_SCHEME = "sound://";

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

export type IsolatedEntryDocument = Pick<EntryDocument, "html" | "documentId">;

export type EntryBridgeMessage =
  | { type: "ready"; documentId: string }
  | { type: "height"; documentId: string; height: number }
  | { type: "entry"; documentId: string; key: string; anchor: string | null }
  | { type: "anchor"; documentId: string; anchor: string; offset: number }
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

function viewportOverflow(fit: boolean, overflow: "hidden" | "visible"): string {
  // Use an inline style so the dictionary stylesheet cannot give the body its own scrollbar.
  return fit ? ` style="overflow:${overflow}!important"` : "";
}

function themeStyle(theme: EntryDocumentTheme, fit = false): string {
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
    `#${ENTRY_CONTENT_ROOT_ID}{overflow-wrap:break-word${fit ? ";display:flow-root" : ""}}`,
    `#${ENTRY_CONTENT_ROOT_ID} button[data-nsh-action]{font:inherit;color:var(--nsh-entry-accent);background:none;border:0;padding:0;text-decoration:underline;cursor:pointer}`,
    `#${ENTRY_CONTENT_ROOT_ID} button[data-nsh-action]:focus-visible{outline:2px solid var(--nsh-entry-accent);outline-offset:2px;border-radius:2px}`,
  ].join("");
}

function buildHtml(
  fragment: string,
  theme: EntryDocumentTheme,
  documentId: string,
  frameScript?: string,
  policy = CSP,
  fit = false,
  baseHref?: string,
): string {
  return [
    `<!DOCTYPE html><html${viewportOverflow(fit, "hidden")}><head>`,
    `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    baseHref ? `<base href="${htmlAttribute(baseHref)}">` : "",
    `<style>${themeStyle(theme, fit)}</style>`,
    `</head><body${viewportOverflow(fit, "visible")}>`,
    frameScript ? `<script>${frameScript}</script>` : "",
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
  if (exceedsEntryBudget(html)) return { oversize: true };
  return { html, documentId, bridgeScript: buildEntryBridgeScript(documentId) };
}

function exceedsEntryBudget(html: string): boolean {
  return (
    html.length * 2 > ENTRY_DOCUMENT_MAX_BYTES ||
    new TextEncoder().encode(html).byteLength > ENTRY_DOCUMENT_MAX_BYTES
  );
}

function scriptString(value: string): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/** Keeps the dictionary script in an opaque origin, separate from the host bridge. */
export function buildIsolatedEntryDocument(
  fragment: string,
  theme: EntryDocumentTheme,
  mode: "drawer" | "full",
  documentId: string = crypto.randomUUID(),
  resourceScheme?: string,
): IsolatedEntryDocument | { oversize: true } {
  const fit = mode === "drawer";
  const assetPolicy =
    resourceScheme && /^langnext-[a-z0-9-]+$/.test(resourceScheme)
      ? CSP.replace("img-src data:", `img-src data: ${resourceScheme}:`) +
        `; media-src ${resourceScheme}:`
      : CSP;
  const inner = buildHtml(
    fragment,
    theme,
    documentId,
    buildEntryScript(documentId, mode, "frame"),
    // The frame inherits the shell's policy, so only the shell may permit a base.
    assetPolicy.replace(BASE_URI_NONE + "; ", ""),
    fit,
    // A srcdoc frame takes the parent's base URL, so `#id` would resolve to a
    // different document and blank the entry. Its own URL keeps the jump inside
    // the entry and lets the frame report the target instead.
    SRCDOC_BASE_HREF,
  );
  const policy = `${assetPolicy.replace(BASE_URI_NONE, BASE_URI_FRAME)}; frame-src 'none'`;
  const shellScript = `(function () {
    "use strict";
    var documentId = ${scriptString(documentId)};
    function entryFrame() { return document.getElementById("${ENTRY_FRAME_ID}"); }
    function send(type, name, offset) {
      var frame = entryFrame();
      if (frame && frame.contentWindow) {
        frame.contentWindow.postMessage({documentId: documentId, type: type, name: name, offset: offset}, "*");
      }
    }
    window.__nshPostAnchor = function (name) { send("host-anchor", name); };
    window.__nshScrollTo = function (offset) { send("host-scroll", null, offset); };
    window.__nshRetireMedia = function () { send("host-retire-media"); };
    var restoredFrame = false;
    var restorePending = false;
    // WebView2 can replace the frame with an error document without an iframe load
    // event. The trusted shell's frame policy reports the refused navigation.
    window.addEventListener("securitypolicyviolation", function (event) {
      if (!event.isTrusted || event.effectiveDirective !== "frame-src" || restorePending) return;
      restorePending = true;
      setTimeout(function () {
        restorePending = false;
        var frame = entryFrame();
        if (!frame) return;
        var replacement = frame.cloneNode(false);
        // A dictionary script that repeats the blocked navigation gets a static view.
        if (restoredFrame) replacement.sandbox.remove("allow-scripts");
        restoredFrame = true;
        frame.replaceWith(replacement);
      }, 0);
    });
    window.addEventListener("message", function (event) {
      var frame = entryFrame();
      if (!frame || event.source !== frame.contentWindow || event.origin !== "null" ||
          typeof event.data !== "string") return;
      var message;
      try { message = JSON.parse(event.data); } catch (error) { return; }
      if (!message || message.documentId !== documentId ||
          ["ready", "height", "entry", "anchor", "sound"].indexOf(message.type) < 0) return;
      if (${fit} && message.type === "height" && Number.isFinite(message.height) && message.height >= 0) {
        frame.style.height = Math.round(message.height) + "px";
      }
      if (window.nsh) window.nsh.postMessage(event.data);
    });
  })();`;
  const html = [
    `<!DOCTYPE html><html${viewportOverflow(fit, "hidden")}><head>`,
    `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>${themeStyle(theme, fit)}iframe{display:block;width:100%;height:${fit ? "auto" : "100vh"};border:0}</style>`,
    `<script>${shellScript}</script></head><body${viewportOverflow(fit, "visible")}>`,
    `<iframe id="${ENTRY_FRAME_ID}" sandbox="allow-scripts" allow="autoplay 'none'" srcdoc="${htmlAttribute(inner)}"></iframe>`,
    "</body></html>",
  ].join("");
  if (exceedsEntryBudget(html)) return { oversize: true };
  return { html, documentId };
}

/** Sizes the dictionary HTML in the drawer and forwards local actions. */
export function buildEntryMeasureScript(documentId: string): string {
  return buildEntryScript(documentId, "drawer");
}

/** Observes the full-entry content root and forwards local actions. */
export function buildEntryBridgeScript(documentId: string): string {
  return buildEntryScript(documentId, "full");
}

function buildEntryScript(
  documentId: string,
  mode: "drawer" | "full",
  transport: "native" | "frame" = "native",
): string {
  const fit = mode === "drawer";
  const measurement = fit
    ? "Math.ceil(Math.max(root.scrollHeight, root.getBoundingClientRect().height))"
    : "root.scrollHeight";
  return `(function () {
  "use strict";
  var documentId = ${scriptString(documentId)};
  var rootId = "${ENTRY_CONTENT_ROOT_ID}";
  var soundScheme = "${SOUND_LINK_SCHEME}";
  var entryScheme = "entry://";
  var bwordScheme = "bword:";
  var lastHeight = -1;

  function post(message) {
    try {
      ${
        transport === "frame"
          ? 'window.parent.postMessage(JSON.stringify(message), "*");'
          : 'if (window.nsh && typeof window.nsh.postMessage === "function") window.nsh.postMessage(JSON.stringify(message));'
      }

    } catch (error) {
      // The host went away; there is no one left to report to.
    }
  }

  function measure() {
    var root = document.getElementById(rootId);
    if (!root) return;
    var height = ${measurement};
    if (!isFinite(height) || height < 0) height = root.offsetHeight;
    if (!isFinite(height) || height < 0) return;
    height = Math.round(height);
    // The host sizes the view to this height; a one-pixel reply loops.
    if (Math.abs(height - lastHeight) < ${HEIGHT_JITTER_PX}) return;
    lastHeight = height;
    post({ type: "height", documentId: documentId, height: height });
  }

  function playSound(event, key) {
    event.preventDefault();
    event.stopPropagation();
    if (key) post({ type: "sound", documentId: documentId, key: key });
  }

  function postAnchor(name) {
    if (!name) return;
    var element = document.getElementById(name);
    if (!element) element = document.getElementsByName(name)[0];
    var offset = -1;
    if (element) {
      var scrolled = window.scrollY || document.documentElement.scrollTop || 0;
      offset = Math.round(element.getBoundingClientRect().top + scrolled);
    }
    post({ type: "anchor", documentId: documentId, anchor: name, offset: offset });
  }

  // The host asks for one anchor after a document becomes ready.
  window.__nshPostAnchor = postAnchor;
  // A dictionary script jumps inside the entry with location.href = "#id". The
  // fragment stays in this document, so report the target: the host owns the
  // scrollbar, and the frame itself cannot scroll a fitted document.
  window.addEventListener("hashchange", function () {
    var name = window.location.hash.slice(1);
    if (!name) return;
    try {
      name = decodeURIComponent(name);
    } catch (error) {
      return;
    }
    postAnchor(name);
  });
  ${
    transport === "frame"
      ? `window.addEventListener("message", function (event) {
    var request = event.data;
    if (event.source !== window.parent || !request || request.documentId !== documentId) return;
    if (request.type === "host-anchor" && typeof request.name === "string") postAnchor(request.name);
    else if (request.type === "host-scroll" && Number.isFinite(request.offset)) window.scrollTo(0, request.offset);
    else if (request.type === "host-retire-media") {
      document.querySelectorAll("audio,video").forEach(function (media) {
        media.pause();
        media.controls = false;
      });
    }
  });`
      : ""
  }

  function postEntry(rest) {
    var hash = rest.indexOf("#");
    var key = hash === -1 ? rest : rest.slice(0, hash);
    var anchor = hash === -1 ? null : rest.slice(hash + 1);
    try {
      key = decodeURIComponent(key);
    } catch (error) {
      return;
    }
    if (anchor) {
      try {
        anchor = decodeURIComponent(anchor);
      } catch (error) {
        anchor = null;
      }
    }
    if (!key) {
      if (anchor) postAnchor(anchor);
      return;
    }
    post({ type: "entry", documentId: documentId, key: key, anchor: anchor || null });
  }

  function onClick(event) {
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;
    var link = target.closest("a[href]");
    var href = link ? (link.getAttribute("href") || "").trim() : "";
    var address = href.toLowerCase();
    // A dictionary script can create this link after the Rust renderer has run.
    if (address.indexOf(soundScheme) === 0) {
      playSound(event, href.slice(soundScheme.length).split("#")[0]);
      return;
    }

    var element = target.closest("[data-nsh-action]");
    var action = element && element.getAttribute("data-nsh-action");
    if (action === "entry") {
      event.preventDefault();
      post({
        type: "entry",
        documentId: documentId,
        key: element.getAttribute("data-nsh-key") || "",
        anchor: element.getAttribute("data-nsh-anchor") || null
      });
    } else if (action === "anchor") {
      event.preventDefault();
      postAnchor(element.getAttribute("data-nsh-anchor") || href.slice(1));
    } else if (action === "sound") {
      playSound(event, element.getAttribute("data-nsh-key"));
    } else if (address.indexOf(entryScheme) === 0) {
      event.preventDefault();
      postEntry(href.slice(entryScheme.length));
    } else if (address.indexOf(bwordScheme) === 0) {
      event.preventDefault();
      var rest = href.slice(bwordScheme.length);
      if (rest.indexOf("//") === 0) rest = rest.slice(2);
      postEntry(rest);
    } else if (href.charAt(0) === "#") {
      event.preventDefault();
      postAnchor(href.slice(1));
    } else if (address.indexOf("nsh-entry:") === 0 || address.indexOf("nsh-sound:") === 0) {
      event.preventDefault();
    }
  }

  function start() {
    post({ type: "ready", documentId: documentId });
    var root = document.getElementById(rootId);
    if (root && typeof ResizeObserver === "function") new ResizeObserver(measure).observe(root);
    ${
      fit
        ? `if (root) {
      // An out-of-flow child can change the entry's scroll height without resizing its root.
      var scheduled = false;
      function scheduleMeasure() {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(function () {
          scheduled = false;
          measure();
        });
      }
      new MutationObserver(scheduleMeasure).observe(root, {
        attributes: true, childList: true, characterData: true, subtree: true
      });
      root.addEventListener("load", scheduleMeasure, true);
    }`
        : ""
    }
    measure();
  }

  document.addEventListener("click", onClick, true);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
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
    case "anchor": {
      const anchor = decodeActionKey(data.anchor);
      if (anchor === null) return null;
      const offset = data.offset;
      if (typeof offset !== "number" || !Number.isFinite(offset) || offset < -1) return null;
      return { type: "anchor", documentId, anchor, offset };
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
