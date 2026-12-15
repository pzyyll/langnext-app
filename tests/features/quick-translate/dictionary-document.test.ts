import { expect, test } from "nsh/test";
import {
  buildEntryDocument,
  buildEntryMeasureScript,
  buildIsolatedEntryDocument,
  ENTRY_DOCUMENT_MAX_BYTES,
  parseEntryBridgeMessage,
  type EntryDocument,
  type EntryDocumentTheme,
} from "../../../src/features/quick-translate/dictionary-document";

const THEME: EntryDocumentTheme = {
  background: "#ffffff",
  foreground: "#1a1a1a",
  mutedForeground: "#666666",
  border: "#dddddd",
  accent: "#0a66ff",
  fontFamily: "system-ui, sans-serif",
  fontSize: 16,
  colorScheme: "light",
};

const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'";

const ACTIVE_DOCUMENT = "doc-active";

function documentOf(fragment: string, documentId?: string): EntryDocument {
  const built = buildEntryDocument(fragment, THEME, documentId);
  if ("oversize" in built) throw new Error("unexpected oversize document");
  return built;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function parse(value: unknown, active = ACTIVE_DOCUMENT) {
  return parseEntryBridgeMessage(JSON.stringify(value), active);
}

test("dictionary document: puts the CSP first and carries the theme, root, and document id", () => {
  const fragment = '<p id="entry-body">css <a href="nsh-entry:css">css</a></p>';
  const built = documentOf(fragment, "doc-1");

  const headStart = built.html.indexOf("<head>");
  expect(headStart).toBeGreaterThan(-1);
  const firstHeadItem = built.html.slice(headStart + "<head>".length);
  expect(firstHeadItem.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
  expect(built.html).toContain(`content="${CSP}"`);
  expect(built.html).toContain('<meta charset="utf-8">');
  expect(built.html).toContain(
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
  );
  expect(built.html).toContain("html,body{margin:0;padding:0;height:auto;min-height:0}");
  expect(built.html).toContain("html{color-scheme:light;");
  expect(built.html).toContain("::-webkit-scrollbar{width:8px;height:8px}");
  expect(built.html).toContain("::-webkit-scrollbar-button{display:none;width:0;height:0}");
  const dark = buildEntryDocument(fragment, { ...THEME, colorScheme: "dark" }, "doc-dark");
  if ("oversize" in dark) throw new Error("unexpected oversize document");
  expect(dark.html).toContain("html{color-scheme:dark;");
  expect(built.html).toContain(
    "#nsh-entry-root button[data-nsh-action]:focus-visible{outline:2px solid ",
  );
  expect(built.html).not.toContain("#nsh-entry-root a{color");
  expect(built.html).toContain("--nsh-entry-foreground:#1a1a1a;");
  expect(built.html).toContain("--nsh-entry-muted-foreground:#666666;");
  expect(built.html).toContain("--nsh-entry-border:#dddddd;");
  expect(built.html).toContain("--nsh-entry-accent:#0a66ff;");
  expect(built.html).toContain("--nsh-entry-font-family:system-ui, sans-serif;");
  expect(built.html).toContain("--nsh-entry-font-size:16px}");
  expect(built.html).toContain("background-color:var(--nsh-entry-background)");
  expect(built.html).toContain("color:var(--nsh-entry-foreground)");
  expect(built.html).toContain("font-family:var(--nsh-entry-font-family)");
  expect(built.html).toContain("font-size:var(--nsh-entry-font-size)");
  expect(built.html).toContain('id="nsh-entry-root"');
  expect(built.html).toContain('data-nsh-document-id="doc-1"');
  expect(built.html).toContain(fragment);
  expect(built.documentId).toBe("doc-1");
  expect(built.bridgeScript).toContain(`var documentId = ${JSON.stringify("doc-1")};`);

  const generated = documentOf("");
  const again = documentOf("");
  expect(generated.documentId.length).toBeGreaterThan(0);
  expect(again.documentId).not.toBe(generated.documentId);
  expect(generated.html).toContain(`data-nsh-document-id="${generated.documentId}"`);
  expect(generated.bridgeScript).toContain(
    `var documentId = ${JSON.stringify(generated.documentId)};`,
  );

  const quoted = documentOf("", 'doc-"quoted"');
  expect(quoted.html).toContain('data-nsh-document-id="doc-&quot;quoted&quot;"');
  expect(quoted.bridgeScript).toContain(`var documentId = ${JSON.stringify('doc-"quoted"')};`);
});

test("dictionary document: the frame resolves a fragment against its own URL", () => {
  const built = buildIsolatedEntryDocument('<p id="jump">jump</p>', THEME, "drawer", "doc-3");
  if ("oversize" in built) throw new Error("unexpected oversize document");
  // A srcdoc frame inherits the shell's base policy, and its base would
  // otherwise be the shell's URL: a jump to #id would replace the entry.
  expect(built.html).toContain("&lt;base href=&quot;about:srcdoc&quot;&gt;");
  expect(built.html).toContain("base-uri about:");
  expect(built.html).not.toContain(`base-uri 'none'`);
  expect(built.html).toContain("hashchange");
  expect(built.html).toContain("window.location.hash.slice(1)");
  expect(built.html).toContain("frame-src 'none'");
  // The top-level document keeps its own URL as the base.
  const topLevel = documentOf("", "doc-4").html;
  expect(topLevel).not.toContain("<base ");
  expect(topLevel).toContain(`content="${CSP}"`);
});

test("dictionary document: the measure script reports height and forwards entry actions", () => {
  const script = buildEntryMeasureScript("doc-measure");
  expect(script).toContain('type: "height"');
  expect(script).toContain("doc-measure");
  // The host sizes the view to the reported height, so a reply within 2 px is jitter.
  expect(script).toContain("Math.abs(height - lastHeight) < 2");
  expect(script).toContain("data-nsh-action");
  expect(script).toContain('type: "entry"');
  expect(script).toContain('type: "anchor"');
  expect(script).toContain('type: "sound"');
  expect(script).toContain("nsh-sound:");
  expect(script).toContain("__nshPostAnchor");
  expect(script).toContain("bword:");
});

test("dictionary document: the bridge observes the content root and forwards local actions", () => {
  const built = documentOf("", "doc-2");
  const script = built.bridgeScript;
  for (const marker of [
    "window.nsh.postMessage",
    "ResizeObserver",
    "nsh-entry-root",
    "data-nsh-action",
    "preventDefault",
    "scrollHeight",
    "nsh-entry:",
    "nsh-sound:",
    '"ready"',
    '"height"',
    '"entry"',
    '"anchor"',
    '"sound"',
  ]) {
    expect(script).toContain(marker);
  }
  expect(script).not.toContain("innerHTML");
  expect(script).not.toContain("document.write");
});

test("dictionary document: accepts exactly 1.5 MiB and rejects one byte more", () => {
  const overhead = documentOf("", "budget-doc").html.length;
  const hanCount = ENTRY_DOCUMENT_MAX_BYTES / 4;
  const asciiCount = ENTRY_DOCUMENT_MAX_BYTES / 2 - overhead - hanCount;
  expect(asciiCount).toBeGreaterThan(0);

  const exactFragment = "词".repeat(hanCount) + "a".repeat(asciiCount);
  const exact = documentOf(exactFragment, "budget-doc");
  expect(utf8Bytes(exact.html)).toBe(ENTRY_DOCUMENT_MAX_BYTES);
  expect(exact.html.length * 2).toBe(ENTRY_DOCUMENT_MAX_BYTES);

  expect(buildEntryDocument(`${exactFragment}a`, THEME, "budget-doc")).toEqual({
    oversize: true,
  });
});

test("dictionary document: counts UTF-8 and UTF-16 bytes independently", () => {
  const overhead = documentOf("", "budget-doc").html.length;

  // UTF-8 passes, UTF-16 exceeds the limit: an ASCII document with one non-ASCII key.
  const utf16OnlyCount = ENTRY_DOCUMENT_MAX_BYTES / 2 + 1 - overhead;
  const utf16Only = "词" + "a".repeat(utf16OnlyCount - 1);
  expect(utf8Bytes(utf16Only) + overhead).toBeLessThan(ENTRY_DOCUMENT_MAX_BYTES);
  expect((overhead + utf16Only.length) * 2).toBeGreaterThan(ENTRY_DOCUMENT_MAX_BYTES);
  expect(buildEntryDocument(utf16Only, THEME, "budget-doc")).toEqual({ oversize: true });

  // UTF-16 passes, UTF-8 exceeds the limit: a document made of three-byte characters.
  const utf8OnlyCount = ENTRY_DOCUMENT_MAX_BYTES / 2 - 1 - overhead;
  const utf8Only = "词".repeat(utf8OnlyCount);
  expect((overhead + utf8Only.length) * 2).toBeLessThan(ENTRY_DOCUMENT_MAX_BYTES);
  expect(utf8Bytes(utf8Only) + overhead).toBeGreaterThan(ENTRY_DOCUMENT_MAX_BYTES);
  expect(buildEntryDocument(utf8Only, THEME, "budget-doc")).toEqual({ oversize: true });
});

test("dictionary document: accepts ready, height, entry, and sound for the active document", () => {
  expect(parse({ type: "ready", documentId: ACTIVE_DOCUMENT })).toEqual({
    type: "ready",
    documentId: ACTIVE_DOCUMENT,
  });
  expect(parse({ type: "height", documentId: ACTIVE_DOCUMENT, height: 123 })).toEqual({
    type: "height",
    documentId: ACTIVE_DOCUMENT,
    height: 123,
  });
  expect(parse({ type: "height", documentId: ACTIVE_DOCUMENT, height: 0 })).toEqual({
    type: "height",
    documentId: ACTIVE_DOCUMENT,
    height: 0,
  });
  expect(parse({ type: "height", documentId: ACTIVE_DOCUMENT, height: 12.5 })).toEqual({
    type: "height",
    documentId: ACTIVE_DOCUMENT,
    height: 12.5,
  });
  // The reported height is the document content height, not the viewport: keep it whole.
  expect(parse({ type: "height", documentId: ACTIVE_DOCUMENT, height: 999 })).toEqual({
    type: "height",
    documentId: ACTIVE_DOCUMENT,
    height: 999,
  });
  expect(parseEntryBridgeMessage('"height"', ACTIVE_DOCUMENT)).toBeNull();

  expect(
    parse({
      type: "entry",
      documentId: ACTIVE_DOCUMENT,
      key: "Hello%20World%21",
      anchor: "Sense%202",
    }),
  ).toEqual({
    type: "entry",
    documentId: ACTIVE_DOCUMENT,
    key: "Hello World!",
    anchor: "Sense 2",
  });
  expect(
    parse({
      type: "entry",
      documentId: ACTIVE_DOCUMENT,
      key: "%C3%89t%C3%A9%2C%20v1.2",
    }),
  ).toEqual({
    type: "entry",
    documentId: ACTIVE_DOCUMENT,
    key: "Été, v1.2",
    anchor: null,
  });
  expect(
    parse({
      type: "entry",
      documentId: ACTIVE_DOCUMENT,
      key: "A%2FB.C%3A%3F",
      anchor: null,
    }),
  ).toEqual({
    type: "entry",
    documentId: ACTIVE_DOCUMENT,
    key: "A/B.C:?",
    anchor: null,
  });
  expect(
    parse({
      type: "anchor",
      documentId: ACTIVE_DOCUMENT,
      anchor: "Sense%202",
      offset: 420,
    }),
  ).toEqual({
    type: "anchor",
    documentId: ACTIVE_DOCUMENT,
    anchor: "Sense 2",
    offset: 420,
  });
  expect(
    parse({ type: "anchor", documentId: ACTIVE_DOCUMENT, anchor: "missing", offset: -1 }),
  ).toEqual({
    type: "anchor",
    documentId: ACTIVE_DOCUMENT,
    anchor: "missing",
    offset: -1,
  });
  expect(
    parse({ type: "anchor", documentId: ACTIVE_DOCUMENT, anchor: "sense", offset: -2 }),
  ).toBeNull();
  expect(parse({ type: "anchor", documentId: ACTIVE_DOCUMENT, offset: 4 })).toBeNull();
  expect(parse({ type: "sound", documentId: ACTIVE_DOCUMENT, key: "audio%2Fclip.wav" })).toEqual({
    type: "sound",
    documentId: ACTIVE_DOCUMENT,
    key: "audio/clip.wav",
  });
  expect(parse({ type: "sound", documentId: ACTIVE_DOCUMENT, key: "100%25" })).toEqual({
    type: "sound",
    documentId: ACTIVE_DOCUMENT,
    key: "100%",
  });
  expect(
    parse({
      type: "sound",
      documentId: ACTIVE_DOCUMENT,
      key: "sound%3A%2F%2Fclip.wav",
    }),
  ).toEqual({
    type: "sound",
    documentId: ACTIVE_DOCUMENT,
    key: "sound://clip.wav",
  });
  expect(
    parse({
      type: "entry",
      documentId: ACTIVE_DOCUMENT,
      key: "css",
      url: "https://example.com",
      path: "C:\\evil",
    }),
  ).toEqual({
    type: "entry",
    documentId: ACTIVE_DOCUMENT,
    key: "css",
    anchor: null,
  });
});

test("dictionary document: ignores queued messages from the outgoing document during a switch", () => {
  const outgoing = [
    { type: "ready", documentId: ACTIVE_DOCUMENT },
    { type: "height", documentId: ACTIVE_DOCUMENT, height: 180 },
    { type: "entry", documentId: ACTIVE_DOCUMENT, key: "another" },
    { type: "sound", documentId: ACTIVE_DOCUMENT, key: "sound.wav" },
  ];
  const nextDocumentId = "doc-next";

  for (const message of outgoing) {
    const raw = JSON.stringify(message);
    expect(parseEntryBridgeMessage(raw, ACTIVE_DOCUMENT, { documentVisible: false })).toBeNull();
    expect(parseEntryBridgeMessage(raw, nextDocumentId, { documentVisible: true })).toBeNull();
  }

  const nextHeight = { type: "height", documentId: nextDocumentId, height: 400 };
  expect(
    parseEntryBridgeMessage(JSON.stringify(nextHeight), nextDocumentId, { documentVisible: true }),
  ).toEqual(nextHeight);
});

test("dictionary document: rejects malformed, stale, and untyped bridge messages", () => {
  const invalidRaw = [
    "",
    "{not json",
    "null",
    "[]",
    "42",
    '"text"',
    JSON.stringify({ type: "ready", documentId: "other" }),
    JSON.stringify({ type: "ready" }),
    JSON.stringify({ type: "scroll", documentId: ACTIVE_DOCUMENT }),
    JSON.stringify({ type: "entry", documentId: ACTIVE_DOCUMENT, key: "" }),
    JSON.stringify({ type: "entry", documentId: ACTIVE_DOCUMENT }),
    JSON.stringify({ type: "entry", documentId: ACTIVE_DOCUMENT, key: 42 }),
    JSON.stringify({ type: "entry", documentId: ACTIVE_DOCUMENT, key: "css", anchor: 42 }),
    JSON.stringify({ type: "entry", documentId: ACTIVE_DOCUMENT, key: "css", anchor: "%2523" }),
    JSON.stringify({ type: "sound", documentId: ACTIVE_DOCUMENT, key: "" }),
    JSON.stringify({ type: "sound", documentId: ACTIVE_DOCUMENT, key: "%2541" }),
    JSON.stringify({ type: "height", documentId: ACTIVE_DOCUMENT, height: -1 }),
    JSON.stringify({ type: "height", documentId: ACTIVE_DOCUMENT, height: "300" }),
    JSON.stringify({ type: "height", documentId: ACTIVE_DOCUMENT, height: null }),
    JSON.stringify({ type: "height", documentId: ACTIVE_DOCUMENT, height: true }),
    '{"type":"height","documentId":"doc-active","height":1e999}',
    '{"type":"height","documentId":"doc-active","height":-1e999}',
    JSON.stringify({ type: "entry", documentId: ACTIVE_DOCUMENT, key: "%E0%A4%A" }),
    JSON.stringify({ type: "entry", documentId: ACTIVE_DOCUMENT, key: "%ZZ" }),
  ];
  for (const raw of invalidRaw) {
    expect(parseEntryBridgeMessage(raw, ACTIVE_DOCUMENT)).toBeNull();
  }

  // JSON cannot carry NaN; its wire form is a null height, which is not a number.
  expect(parse({ type: "height", documentId: ACTIVE_DOCUMENT, height: Number.NaN })).toBeNull();
});
