// Generates the Langnext MDict v2 fixtures.
//
// Usage: node ext/langnext-native/tests/fixtures/mdict/generate-fixtures.mjs
//
// The writer is intentionally local: the fixtures must not depend on a demo
// dictionary whose redistribution terms are unclear. It uses only Node's zlib.

import { crc32, deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function u16be(value) {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

function u32be(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0);
  return out;
}

function u32le(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value >>> 0);
  return out;
}

function u64be(value) {
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(BigInt(value));
  return out;
}

function concat(parts) {
  return Buffer.concat(parts);
}

function dictionaryHeader(title, encoding, caseSensitive = "Yes") {
  const text =
    '<Dictionary GeneratedByEngineVersion="2.0" RequiredEngineVersion="2.0"' +
    ' Encrypted="No" Encoding="' + encoding + '" Format="Html"' +
    ' KeyCaseSensitive="' + caseSensitive + '" Title="' + title + '"' +
    ' Description="Langnext dictionary fixture" />' + "\0";
  const bytes = Buffer.from("\uFEFF" + text, "utf16le");
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32LE(adler32(bytes));
  return concat([u32be(bytes.length), bytes, checksum]);
}

// One MDict v2 block: compression marker, checksum, zlib payload.
function block(decompressed) {
  // The compression marker is little-endian; the checksum is big-endian.
  return concat([u32le(2), u32be(adler32(decompressed)), deflateSync(decompressed)]);
}

function keySection(keys, keyData, utf16) {
  const compressed = block(keyData);
  const terminator = utf16 ? Buffer.alloc(2) : Buffer.alloc(1);
  const info = concat([
    u64be(keys.length),
    u16be(0),
    terminator,
    u16be(0),
    terminator,
    u64be(compressed.length),
    u64be(keyData.length),
  ]);
  const infoBlock = concat([Buffer.from([2, 0, 0, 0]), u32be(adler32(info)), deflateSync(info)]);
  const header = concat([
    u64be(1),
    u64be(keys.length),
    u64be(info.length),
    u64be(infoBlock.length),
    u64be(compressed.length),
  ]);
  return concat([header, u32be(adler32(header)), infoBlock, compressed]);
}

function recordSection(records) {
  const split = Math.ceil(records.length / 2);
  const groups = [records.slice(0, split), records.slice(split)].filter((group) => group.length > 0);
  const blocks = groups.map((group) => block(concat(group)));
  const header = concat([
    u64be(blocks.length),
    u64be(records.length),
    u64be(blocks.length * 16),
    u64be(blocks.reduce((total, bytes) => total + bytes.length, 0)),
  ]);
  const sizes = concat(
    blocks.flatMap((bytes, index) => [
      u64be(bytes.length),
      u64be(groups[index].reduce((total, record) => total + record.length, 0)),
    ]),
  );
  return concat([header, sizes, ...blocks]);
}

function buildMdx(entries, { title = "Langnext Test Dictionary", caseSensitive = "Yes" } = {}) {
  const header = dictionaryHeader(title, "UTF-8", caseSensitive);
  const records = entries.map((entry) => Buffer.from(entry.record, "utf8"));
  const keyData = [];
  let offset = 0;
  entries.forEach((entry, index) => {
    keyData.push(u64be(offset), Buffer.from(entry.key, "utf8"), Buffer.from([0]));
    offset += records[index].length;
  });
  const keys = entries.map((entry) => entry.key);
  return concat([
    header,
    keySection(keys, concat(keyData), false),
    recordSection(records),
  ]);
}

function buildMdd(resources) {
  const header = dictionaryHeader("Langnext Test Resources", "UTF-16");
  const records = resources.map((resource) => resource.data);
  const keyData = [];
  let offset = 0;
  resources.forEach((resource, index) => {
    keyData.push(
      u64be(offset),
      Buffer.from(resource.key, "utf16le"),
      Buffer.from([0, 0]),
    );
    offset += records[index].length;
  });
  const keys = resources.map((resource) => resource.key);
  return concat([
    header,
    keySection(keys, concat(keyData), true),
    recordSection(records),
  ]);
}

const pixelPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const largePng = Buffer.concat([pixelPng, Buffer.alloc(520 * 1024, 0x5a)]);

function pngChunk(type, bytes) {
  const checksumInput = concat([Buffer.from(type, "ascii"), bytes]);
  return concat([u32be(bytes.length), checksumInput, u32be(crc32(checksumInput))]);
}

const transportPng = (() => {
  const side = 512;
  const header = concat([u32be(side), u32be(side), Buffer.from([8, 2, 0, 0, 0])]);
  // An uncompressed RGB stream gives a valid large PNG without a large MDD fixture.
  const rows = Buffer.alloc(side * (1 + side * 3));
  return concat([
    pixelPng.subarray(0, 8),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows, { level: 0 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
})();
// A short, playable PCM WAV: 8 kHz mono 16-bit, 60 ms of a 440 Hz tone.
const wav = (() => {
  const sampleRate = 8000;
  const sampleCount = Math.round(sampleRate * 0.06);
  const dataBytes = sampleCount * 2;
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(36 + dataBytes, 4);
  bytes.write("WAVE", 8, "ascii");
  bytes.write("fmt ", 12, "ascii");
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36, "ascii");
  bytes.writeUInt32LE(dataBytes, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = Math.round(
      Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.5 * 32767,
    );
    bytes.writeInt16LE(sample, 44 + index * 2);
  }
  return bytes;
})();

const stylesheet = [
  '@import url("https://example.com/imported.css");',
  ".entry { color: green; background-image: url(../img/bg.png); }",
  ".pic { border: 0; background: url(/img/pixel.png); }",
  ".bad { width: expression(alert(1)); background: url(javascript:alert(1)); }",
  "",
].join("\n");

const cssRecord = [
  '<link rel="stylesheet" type="text/css" href="/css/style.css">',
  '<div class="entry" onclick="alert(1)">',
  '<span class="phonetic">/siː ɛs ɛs/</span>',
  '<div class="sense"><span class="pos">n.</span> a style sheet language used to set text green or red</div>',
  '<div class="sense">a language that describes the presentation of documents</div>',
  '<p id="usage">Usage: <a href="entry://graphic">graphic</a>, <a href="entry://css#usage">usage</a>, <a href="#local">local</a>, <a href="https://example.com">external</a>, <a href="relative.html">relative</a>, <a href="sound://audio/hello.wav">sound</a>.</p>',
  '<div id="local">Local anchor target.</div>',
  "<script>alert('no')</script><style>.injected{color:blue}</style>",
  "</div>",
].join("\n");

const graphicRecord = [
  '<div class="entry">',
  "<p>A graphic entry.</p>",
  '<img class="pic" src="img/pixel.png" alt="pixel">',
  '<img src="/img/pixel.png">',
  '<img src="\\img\\pixel.png">',
  '<img src="img/large.png">',
  '<img src="img/missing.png">',
  "</div>",
].join("\n");

const entries = [
  { key: "css", record: cssRecord },
  { key: "graphic", record: graphicRecord },
  { key: "redirect", record: "@@@LINK=css" },
  { key: "dup", record: "<p>first duplicate definition</p>" },
  { key: "dup", record: "<p>second duplicate definition</p>" },
  { key: "twice", record: "@@@LINK=via-a" },
  { key: "twice", record: "@@@LINK=via-b" },
  { key: "via-a", record: "@@@LINK=dup" },
  { key: "via-b", record: "@@@LINK=dup" },
  { key: "mixed", record: "<p>mixed first definition</p>" },
  { key: "mixed", record: "@@@LINK=css" },
  {
    key: "Case",
    record: '<div class="entry"><img src="img/pixel.png" alt="case only"></div>',
  },
  { key: "case", record: "<p>lower case entry</p>" },
];

const redirectEntries = [
  { key: "target", record: "<p>redirect target</p>" },
  { key: "h1", record: "@@@LINK=target" },
  { key: "h2", record: "@@@LINK=h1" },
  { key: "h3", record: "@@@LINK=h2" },
  { key: "h4", record: "@@@LINK=h3" },
  { key: "h5", record: "@@@LINK=h4" },
  { key: "h6", record: "@@@LINK=h5" },
  { key: "loop-a", record: "@@@LINK=loop-b" },
  { key: "loop-b", record: "@@@LINK=loop-a" },
  { key: "dangling", record: "@@@LINK=nowhere" },
];

const volumeEntries = [
  {
    key: "transport-image",
    record:
      '<img id="large-resource" src="img/transport.png" alt="">' +
      '<script>window.addEventListener("load",function(){setTimeout(function(){' +
      'var img=document.getElementById("large-resource");' +
      'var link=document.createElement("a");' +
      'link.href="entry://"+(img&&img.naturalWidth===512&&img.naturalHeight===512?' +
      '"transport-decoded":"transport-missing");' +
      'document.body.appendChild(link);link.click();},100);});</script>',
  },
  { key: "transport-decoded", record: "<p>The large resource decoded.</p>" },
  { key: "transport-missing", record: "<p>The large resource did not decode.</p>" },
  {
    key: "volumes",
    record:
      '<link rel="stylesheet" href="css/style.css">' +
      '<img src="img/one.png"><img src="img/two.png">',
  },
  {
    key: "nested-styles",
    record:
      '<link rel="stylesheet" href="css/entry.css">' +
      '<p id="style-probe" class="style-probe">Stylesheet target</p>',
  },
  {
    key: "media-styles",
    record:
      '<link rel="stylesheet" href="css/media.css">' +
      '<p id="style-probe" class="style-probe">Media target</p>',
  },
  {
    key: "checkbox-styles",
    record:
      "<style>#style-probe{display:none}#sense-toggle:checked ~ #style-probe{display:block}</style>" +
      '<input type="checkbox" id="sense-toggle" checked>' +
      '<label id="style-toggle-label" for="sense-toggle">Toggle sense</label>' +
      '<p id="style-probe">Toggled sense</p>',
  },
  {
    key: "loose",
    record: '<link rel="stylesheet" href="loose.css">',
  },
  {
    key: "only-numbered",
    record: '<img src="img/one.png">',
  },
  {
    key: "redirect",
    record: '<img src="redirect/alias.png">',
  },
];

function mddRedirect(target) {
  return Buffer.from("@@@LINK=" + target, "utf16le");
}

const primaryResources = [
  { key: "\\img\\two.png", data: pixelPng },
  { key: "\\loose.css", data: Buffer.from(".loose{color:blue}") },
  { key: "\\redirect\\alias.png", data: mddRedirect("img/one.png") },
  { key: "\\redirect\\alias-two.png", data: mddRedirect("img/two.png") },
  { key: "\\redirect\\missing.png", data: mddRedirect("img/missing.png") },
  { key: "\\redirect\\loop-a.png", data: mddRedirect("redirect/loop-b.png") },
  { key: "\\redirect\\loop-b.png", data: mddRedirect("redirect/loop-a.png") },
];

const firstVolumeResources = [
  { key: "\\img\\one.png", data: pixelPng },
  { key: "\\img\\transport.png", data: transportPng },
];

const secondVolumeResources = [
  { key: "\\css\\style.css", data: Buffer.from(".volume{color:green}") },
  {
    key: "\\css\\entry.css",
    data: Buffer.from('@import "parts/sense colours.css"; .style-probe{color:black}'),
  },
  {
    key: "\\css\\parts\\sense colours.css",
    data: Buffer.from('#style-probe{color:green;background-image:url("../../img/one.png")}'),
  },
  { key: "\\parts\\sense colours.css", data: Buffer.from("#style-probe{color:red}") },
  {
    key: "\\css\\media.css",
    data: Buffer.from(
      '@import url("parts/sense colours.css") screen; @import "parts/print.css" print;',
    ),
  },
  {
    key: "\\css\\parts\\print.css",
    data: Buffer.from("#style-probe{color:red;background-image:none}"),
  },
];

const otherVolumeResources = [
  { key: "\\img\\one.png", data: Buffer.concat([pixelPng, Buffer.from("other")]) },
];

const casefoldEntries = [
  { key: "hello", record: "<p>a greeting used when meeting someone</p>" },
  { key: "café", record: "<p>a place to drink coffee</p>" },
  { key: "cafe", record: "<p>a plain cafe spelling</p>" },
];

function filler(prefix, count) {
  const lines = [];
  for (let index = 0; index < count; index += 1) {
    lines.push("<p>" + prefix + " line " + index + "</p>");
  }
  return lines.join("");
}

function autoClick(id, delay) {
  return (
    "<script>setTimeout(function(){" +
    "var a=document.getElementById(" + JSON.stringify(id) + ");" +
    "if(a)a.click();}," + delay + ");</script>"
  );
}

const navigationEntries = [
  {
    key: "start-isolation",
    record:
      "<p>Entry isolation probe</p>" +
      "<script>setTimeout(function(){" +
      "var outcome='entry-unisolated';" +
      "if(window.parent!==window){try{void window.parent.document;}catch(e){outcome='entry-isolated';}}" +
      "var a=document.createElement('a');a.href='entry://'+outcome;" +
      "document.body.appendChild(a);a.click();},150);</script>",
  },
  {
    key: "entry-isolated",
    record: "<p>Entry script cannot read its parent.</p>",
  },
  {
    key: "entry-unisolated",
    record: "<p>Entry script is not isolated.</p>",
  },
  {
    key: "start-local",
    record:
      filler("start line", 70) +
      '<div id="local-deep">local deep target</div>' +
      '<a id="to-local" href="#local-deep">local</a>' +
      autoClick("to-local", 150),
  },
  {
    key: "start-entry",
    record:
      '<a id="to-long" href="entry://long#deep">long</a>' +
      autoClick("to-long", 150),
  },
  {
    key: "start-cross",
    record:
      '<a id="to-cross" href="entry://cross#deep-cross">cross</a>' +
      autoClick("to-cross", 150),
  },
  {
    key: "start-bword",
    record:
      '<a id="to-bword" href="bword://cross#deep-cross">bword</a>' +
      autoClick("to-bword", 150),
  },
  {
    key: "start-local-cross",
    record:
      filler("start line", 70) +
      '<div id="local-deep">local deep target</div>' +
      '<a id="to-local" href="#local-deep">local</a>' +
      '<a id="to-cross" href="entry://cross#deep-cross">cross</a>' +
      autoClick("to-local", 150) +
      autoClick("to-cross", 1400),
  },
  {
    key: "start-entry-fragment",
    record:
      filler("start line", 70) +
      '<div id="local-deep">local deep target</div>' +
      '<a id="to-entry-fragment" href="entry://#local-deep">fragment</a>' +
      autoClick("to-entry-fragment", 150),
  },
  {
    key: "start-dynamic",
    record:
      "<script>setTimeout(function(){" +
      "var a=document.createElement(\"a\");" +
      "a.setAttribute(\"href\",\"entry://long#deep\");" +
      "document.body.appendChild(a);a.click();},150);</script>",
  },
  {
    key: "start-missing",
    record:
      '<a id="to-missing" href="entry://nowhere">missing</a>' +
      autoClick("to-missing", 150),
  },
  {
    key: "long",
    record:
      filler("long line", 70) + '<div id="deep">deep target</div>',
  },
];

const navigationOtherEntries = [
  {
    key: "cross",
    record:
      filler("cross line", 60) +
      '<div id="deep-cross">cross source target</div>',
  },
];

const resources = [
  { key: "\\css\\style.css", data: Buffer.from(stylesheet, "utf8") },
  { key: "\\img\\pixel.png", data: pixelPng },
  { key: "\\img\\bg.png", data: pixelPng },
  { key: "\\img\\large.png", data: largePng },
  { key: "\\audio\\hello.wav", data: wav },
];

writeFileSync(join(here, "langnext-v2.mdx"), buildMdx(entries));
writeFileSync(join(here, "langnext-v2.mdd"), buildMdd(resources));
writeFileSync(join(here, "redirects-v2.mdx"), buildMdx(redirectEntries));
writeFileSync(
  join(here, "navigation-v2.mdx"),
  buildMdx(navigationEntries, { title: "Navigation Test Dictionary" }),
);
writeFileSync(
  join(here, "navigation-other.mdx"),
  buildMdx(navigationOtherEntries, { title: "Navigation Other Dictionary" }),
);
writeFileSync(join(here, "resources-v2.mdx"), buildMdx(volumeEntries));
writeFileSync(join(here, "resources-v2.mdd"), buildMdd(primaryResources));
writeFileSync(join(here, "resources-v2.1.mdd"), buildMdd(firstVolumeResources));
writeFileSync(join(here, "resources-v2.2.mdd"), buildMdd(secondVolumeResources));
writeFileSync(join(here, "other-resources.1.mdd"), buildMdd(otherVolumeResources));
writeFileSync(
  join(here, "casefold-v2.mdx"),
  buildMdx(casefoldEntries, { title: "Langnext Casefold Dictionary", caseSensitive: "No" }),
);
console.log(
  "wrote langnext-v2.mdx, langnext-v2.mdd, redirects-v2.mdx, casefold-v2.mdx, resources-v2.mdx, resources-v2.mdd, resources-v2.1.mdd, resources-v2.2.mdd, other-resources.1.mdd, navigation-v2.mdx, navigation-other.mdx",
);
