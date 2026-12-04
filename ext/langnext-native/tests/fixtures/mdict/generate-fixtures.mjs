// Generates the Langnext MDict v2 fixtures.
//
// Usage: node ext/langnext-native/tests/fixtures/mdict/generate-fixtures.mjs
//
// The writer is intentionally local: the fixtures must not depend on a demo
// dictionary whose redistribution terms are unclear. It uses only Node's zlib.

import { crc32, deflateSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
// Compact solid PNGs for loose-asset ownership probes.
function solidPng(side, color) {
  const header = concat([u32be(side), u32be(side), Buffer.from([8, 2, 0, 0, 0])]);
  const rows = Buffer.alloc(side * (1 + side * 3));
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const start = y * (1 + side * 3) + 1 + x * 3;
      rows[start] = color[0];
      rows[start + 1] = color[1];
      rows[start + 2] = color[2];
    }
  }
  return concat([
    pixelPng.subarray(0, 8),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
// The sizes differ so a probe cannot pass by reading the wrong folder.
const loosePng = solidPng(512, [0x12, 0x6c, 0xe4]);
// Shift Ahem's table offsets by an aligned gap to exceed the inline limit.
const transportFont = (() => {
  const ahem = readFileSync(join(here, "Ahem.ttf"));
  const tables = ahem.readUInt16BE(4);
  const headerSize = 12 + tables * 16;
  const pad = 512 * 1024;
  const packed = concat([ahem.subarray(0, headerSize), Buffer.alloc(pad), ahem.subarray(headerSize)]);
  let head = 0;
  for (let i = 0; i < tables; i += 1) {
    const table = 12 + i * 16;
    const offset = ahem.readUInt32BE(table + 8) + pad;
    packed.writeUInt32BE(offset, table + 8);
    if (ahem.toString("ascii", table, table + 4) === "head") head = offset;
  }
  if (head === 0) throw new Error("missing Ahem font header");
  packed.writeUInt32BE(0, head + 8);
  let sum = 0;
  for (let i = 0; i < packed.length; i += 4) sum = (sum + packed.readUInt32BE(i)) >>> 0;
  packed.writeUInt32BE((0xb1b0afba - sum) >>> 0, head + 8);
  return packed;
})();
// A playable PCM WAV: 8 kHz mono 16-bit, a 440 Hz tone.
function toneWav(seconds) {
  const sampleRate = 8000;
  const sampleCount = Math.round(sampleRate * seconds);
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
}
const wav = toneWav(0.06);
const longWav = toneWav(6);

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

const reportProbe = `function reportProbe(key) {
  var link = document.createElement("a");
  link.href = "entry://" + key;
  document.body.appendChild(link);
  link.click();
  link.remove();
}`;

// A loose file beside the MDX resolves from that dictionary's folder.
entries.push({
  key: "loose-foreign",
  record:
    '<img id="foreign-loose" src="img/foreign-loose.png" alt="foreign loose image">' +
    `<script>${reportProbe}
    window.addEventListener("load", function () {
      var image = document.getElementById("foreign-loose");
      reportProbe(image instanceof HTMLImageElement && image.naturalWidth === 512
        ? "foreign-own-loose-loaded" : "foreign-own-loose-missing");
    });
    </script>`,
});

function styleRetentionRecord(stylesheets, expectedStyle) {
  return stylesheets +
    filler("style", 65) +
    `<div id="deep-style-target">
      <label id="deep-style-probe"><input id="deep-style-check" type="checkbox"> Check retained sense</label>
    </div>
    <a id="to-deep-style" href="#deep-style-target">Find the sense</a>` +
    filler("continued", 40) +
    `<script>${reportProbe}
    document.getElementById("deep-style-check").addEventListener("change", function (event) {
      var style = getComputedStyle(document.getElementById("deep-style-probe"));
      reportProbe(event.isTrusted && event.target.checked && style.color === "rgb(0, 128, 0)" &&
        (${expectedStyle}) ? "fixture-style-retained" : "fixture-style-changed");
    });
    </script>` +
    autoClick("to-deep-style", 180);
}

const deepStyleFixtureBlocks = 32;
const emptyImportFixtureCount = 30;
const volumeEntries = [
  {
    key: "transport-image",
    record:
      '<img id="large-resource" src="img/transport.png" alt="">' +
      `<script>${reportProbe}
      window.addEventListener("load", function () { setTimeout(function () {
        var img = document.getElementById("large-resource");
        reportProbe(img && img.naturalWidth === 512 && img.naturalHeight === 512
          ? "transport-decoded" : "transport-missing");
      }, 100); });
      </script>`,
  },
  { key: "transport-decoded", record: "<p>The large resource decoded.</p>" },
  { key: "transport-missing", record: "<p>The large resource did not decode.</p>" },
  {
    key: "large-background",
    record: `<link rel="stylesheet" href="css/background.css">
      <p id="background-probe">Nested CSS background</p>
      <script>${reportProbe}
      window.addEventListener("load", function () {
        var target = document.getElementById("background-probe");
        var style = getComputedStyle(target);
        var url = /^url\\("(.*)"\\)$/.exec(style.backgroundImage);
        if (!url || style.color !== "rgb(0, 128, 0)") {
          reportProbe("background-missing");
          return;
        }
        var image = new Image();
        image.onload = function () {
          reportProbe(image.naturalWidth === 512 && image.naturalHeight === 512
            ? "background-decoded" : "background-missing");
        };
        image.onerror = function () { reportProbe("background-missing"); };
        image.src = url[1];
      });
      </script>`,
  },
  { key: "background-decoded", record: "<p>The CSS background decoded.</p>" },
  { key: "background-missing", record: "<p>The CSS background did not decode.</p>" },
  {
    key: "escaped-background",
    record: `<link rel="stylesheet" href="css/parts/escaped.css">
      <p id="quoted-probe">Quoted background</p><p id="unquoted-probe">Unquoted background</p>
      <script>${reportProbe}
      window.addEventListener("load", async function () {
        function decodedBackground(id) {
          return new Promise(function (resolve) {
            var value = getComputedStyle(document.getElementById(id)).backgroundImage;
            var url = /^url\\("(.*)"\\)$/.exec(value);
            if (!url) { resolve(false); return; }
            var image = new Image();
            image.onload = function () { resolve(image.naturalWidth === 512 && image.naturalHeight === 512); };
            image.onerror = function () { resolve(false); };
            image.src = url[1];
          });
        }
        var results = await Promise.all(["quoted-probe", "unquoted-probe"].map(decodedBackground));
        reportProbe(results.every(Boolean) ? "escaped-background-decoded" : "escaped-background-missing");
      });
      </script>`,
  },
  { key: "escaped-background-decoded", record: "<p>Both escaped backgrounds decoded.</p>" },
  { key: "escaped-background-missing", record: "<p>An escaped background did not decode.</p>" },
  {
    key: "literal-css",
    record: `<link rel="stylesheet" href="css/parts/literal.css">
      <p id="literal-probe">CSS literal target</p>
      <script>${reportProbe}
      window.addEventListener("load", function () {
        var node = document.getElementById("literal-probe");
        var content = getComputedStyle(node, "::before").content;
        var value = getComputedStyle(node).backgroundImage;
        var url = /^url\\("(.*)"\\)$/.exec(value);
        if (content !== JSON.stringify("url(../../img/transport.png)") || !url) {
          reportProbe("css-literal-changed");
          return;
        }
        var image = new Image();
        image.onload = function () {
          reportProbe(image.naturalWidth === 512 && image.naturalHeight === 512
            ? "css-literal-preserved" : "css-literal-changed");
        };
        image.onerror = function () { reportProbe("css-literal-changed"); };
        image.src = url[1];
      });
      </script>`,
  },
  { key: "css-literal-preserved", record: "<p>The text and image are intact.</p>" },
  { key: "css-literal-changed", record: "<p>The text or image changed.</p>" },
  {
    key: "range-styles",
    record: `<link rel="stylesheet" href="css/ranges.css">
      <style>#range-probe::before { content: "1 < 2" }</style>
      <p id="range-probe">Width range target</p>
      <script>${reportProbe}
      window.addEventListener("load", function () {
        var node = document.getElementById("range-probe");
        var style = getComputedStyle(node);
        var before = getComputedStyle(node, "::before").content;
        var after = getComputedStyle(node, "::after").content;
        var range = style.color === "rgb(0, 128, 0)" && style.backgroundColor === "rgba(0, 0, 0, 0)";
        var text = before === JSON.stringify("1 < 2") && after === JSON.stringify("2 < 3 </StYlE>");
        reportProbe("fixture-style-range-" + (range ? "applied" : "missing-at-width-" + innerWidth) +
          (text ? "-text-preserved" : "-text-changed"));
      });
      </script>`,
  },
  {
    key: "css-path-bounds",
    record: `<link rel="stylesheet" href="css/parts/path-bounds.css">
      <p id="path-probe">Relative style</p><p id="outside-path-probe">Out-of-root style</p>
      <script>${reportProbe}
      window.addEventListener("load", async function () {
        var good = getComputedStyle(document.getElementById("path-probe"));
        var outside = getComputedStyle(document.getElementById("outside-path-probe"));
        var allowed = /^url\\("(.*)"\\)$/.exec(good.backgroundImage);
        var image = new Image();
        if (allowed) image.src = allowed[1];
        try { await image.decode(); } catch {}
        var relativeOK = image.naturalWidth === 512 && good.color === "rgb(0, 128, 0)";
        var importDenied = good.backgroundColor === "rgba(0, 0, 0, 0)";
        var urlDenied = outside.backgroundImage === 'url("data:,")';
        reportProbe("fixture-style-path-" + (relativeOK ? "relative" : "missing") +
          (importDenied ? "-import-denied" : "-import-applied") +
          (urlDenied ? "-url-denied" : "-url-issued"));
      });
      </script>`,
  },
  {
    key: "deep-styles",
    record: styleRetentionRecord(
      '<link rel="stylesheet" href="css/deep-styles.css">',
      'style.backgroundColor === "rgba(0, 0, 0, 0)" && style.fontWeight === "400"',
    ),
  },
  {
    key: "budget-styles",
    record: styleRetentionRecord(
      '<style>@import "css/budget-chain.css"; #deep-style-probe{display:block;color:green}</style>' +
      '<style>@import "css/budget-late.css";</style>',
      'style.outlineStyle === "solid" && style.backgroundColor === "rgba(0, 0, 0, 0)" && style.borderLeftStyle === "none"',
    ),
  },
  { key: "budget-styles", record: '<style>@import "css/budget-next-record.css";</style>' },
  {
    key: "responsive-image",
    record: `<img id="responsive-probe" src="img/one.png"
       srcset="img/one.png 1w, img/transport.png 512w" sizes="512px" alt="">
      <script>${reportProbe}
      window.addEventListener("load", function () {
        var img = document.getElementById("responsive-probe");
        reportProbe(img && img.naturalWidth === 512 && img.naturalHeight === 512
          ? "responsive-decoded" : "responsive-fallback");
      });
      </script>`,
  },
  { key: "responsive-decoded", record: "<p>The responsive image decoded.</p>" },
  { key: "responsive-fallback", record: "<p>The responsive image did not decode.</p>" },
  {
    key: "image-map",
    record: `<img id="map-image" src="img/one.png" width="160" height="100"
                 usemap="#diagram-map" alt="Dictionary diagram">
      <map name="diagram-map">
        <area id="diagram-key" shape="rect" coords="0,0,80,100"
              href="entry://image-map-target" alt="First part">
      </map>
      <script>${reportProbe}
      window.addEventListener("load", function () {
        var img = document.getElementById("map-image");
        var area = document.getElementById("diagram-key");
        var box = img.getBoundingClientRect();
        var hit = document.elementFromPoint(box.left + 20, box.top + 20);
        var outside = document.elementFromPoint(box.left + 120, box.top + 20);
        if (img.naturalWidth > 0 && hit === area && outside === img) {
          hit.click();
        } else {
          reportProbe("image-map-inactive");
        }
      });
      </script>`,
  },
  { key: "image-map-target", record: "<p>The mapped hot spot led to this entry.</p>" },
  { key: "image-map-inactive", record: "<p>The mapped hot spot was not active.</p>" },
  {
    key: "local-font",
    record: `<link rel="stylesheet" href="css/font.css">
      <span id="font-probe">XXXX</span>
      <script>${reportProbe}
      window.addEventListener("load", async function () {
        var faces;
        try { faces = await document.fonts.load("25px MdxProbe", "XXXX"); } catch {}
        var probe = document.getElementById("font-probe");
        reportProbe(faces && faces.length === 1 && faces[0].status === "loaded" &&
          Math.abs(probe.getBoundingClientRect().width - 100) < 0.5
          ? "font-decoded" : "font-missing");
      });
      </script>`,
  },
  { key: "font-decoded", record: "<p>The local font decoded and changed text width.</p>" },
  { key: "font-missing", record: "<p>The local font was not applied.</p>" },
  {
    key: "inline-audio",
    record: '<audio id="media-probe" controls autoplay src="audio/long-tone.wav"></audio>',
  },
  {
    key: "inline-video",
    record: '<video id="media-probe" width="320" height="160" controls autoplay src="video/inline.mp4"></video>',
  },
  ...[
    ["inline-read-failure", "audio/redirect-to-absent.wav"],
    ["inline-decode-failure", "audio/broken.wav"],
  ].map(([key, source]) => ({
    key,
    record:
      filler("media line", 65) +
      `<div id="failed-media"><audio id="failed-audio" style="display:block" controls src="${source}"></audio></div>
      <a id="to-failed-media" href="#failed-media">Media control</a>` +
      filler("continued line", 42) +
      `<script>${reportProbe}
      window.addEventListener("load", function () {
        var audio = document.getElementById("failed-audio");
        if (audio) audio.addEventListener("error", function () {
          reportProbe("fixture-media-failed");
        }, { once: true });
        else reportProbe("fixture-media-omitted");
      });
      </script>` +
      autoClick("to-failed-media", 180),
  })),
  {
    key: "inline-source",
    record: '<audio id="media-probe" controls>' +
      '<source src="audio/absent.wav" type="audio/wav">' +
      '<source src="audio/long-tone.wav" type="audio/wav"></audio>',
  },
  {
    key: "fixture-svg",
    record: '<p>SVG format probe</p><img id="format-probe" src="img/format.svg" alt="SVG fixture">',
  },
  {
    key: "fixture-tiff",
    record: '<p>TIFF format probe</p><img id="format-probe" src="img/format.tiff" alt="TIFF fixture">',
  },
  {
    key: "fixture-speex",
    record: '<p>Speex format probe</p><a id="speex-probe" href="sound://audio/format.spx">Play Speex tone</a>',
  },
  {
    key: "long-pronunciation",
    record: `<p>Six-second pronunciation</p>
      <a id="long-sound" href="sound://audio/long-tone.wav">Play recording</a>
      <script>window.addEventListener("load", function () {
        document.getElementById("long-sound").click();
      });</script>`,
  },
  {
    key: "missing-pronunciation",
    record:
      filler("recording line", 70) +
      '<div id="recording">Recording</div>' +
      '<a id="to-recording" href="#recording">Find the recording</a>' +
      '<a id="absent-sound" href="sound://audio/absent.wav">Missing sound</a>' +
      autoClick("to-recording", 150) + autoClick("absent-sound", 1800),
  },
  {
    key: "overlap-pronunciation",
    record:
      '<a id="older-sound" href="sound://audio/long-tone.wav">Older pronunciation</a>' +
      '<a id="newer-sound" href="sound://audio/short-tone.wav">Newer pronunciation</a>' +
      autoClick("older-sound", 200) + autoClick("newer-sound", 400),
  },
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
    key: "qualified-styles",
    record:
      '<link rel="stylesheet" href="css/qualified.css">' +
      '<p id="style-probe" class="style-probe">Qualified import target</p>',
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
    key: "loose-ownership",
    record:
      '<img id="own-loose" src="img/own-loose.png" alt="own loose image">' +
      '<img id="foreign-loose" src="img/foreign-loose.png" alt="foreign loose image">' +
      `<script>${reportProbe}
      window.addEventListener("load", function () {
        var own = document.getElementById("own-loose");
        var foreign = document.getElementById("foreign-loose");
        reportProbe(own instanceof HTMLImageElement && own.naturalWidth === 512
          ? "owner-own-loose-loaded" : "owner-own-loose-missing");
        reportProbe(foreign instanceof HTMLImageElement && foreign.naturalWidth === 512
          ? "owner-foreign-loose-loaded" : "owner-foreign-loose-refused");
      });
      </script>`,
  },
  {
    key: "inline-budget",
    record:
      '<link rel="stylesheet" href="css/background.css">' +
      '<link rel="stylesheet" href="css/background.css">' +
      '<p id="inline-budget-text">Inline budget entry</p>',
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
  { key: "\\img\\cover (detail).png", data: transportPng },
  { key: "\\fonts\\Ahem-padded.ttf", data: transportFont },
  { key: "\\audio\\long-tone.wav", data: longWav },
  { key: "\\audio\\short-tone.wav", data: wav },
  { key: "\\audio\\redirect-to-absent.wav", data: mddRedirect("audio/absent.wav") },
  { key: "\\audio\\broken.wav", data: Buffer.from("RIFF\\x04\\0\\0\\0WAVE", "latin1") },
  { key: "\\audio\\format.spx", data: readFileSync(join(here, "format-speex.spx")) },
  { key: "\\video\\inline.mp4", data: readFileSync(join(here, "inline-video.mp4")) },
  { key: "\\img\\format.tiff", data: readFileSync(join(here, "inline-tiff.tiff")) },
  {
    key: "\\img\\format.svg",
    data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><rect width="64" height="32" fill="#126ce4"/></svg>'),
  },
];

const secondVolumeResources = [
  { key: "\\css\\style.css", data: Buffer.from(".volume{color:green}") },
  {
    key: "\\css\\font.css",
    data: Buffer.from('@font-face{font-family:MdxProbe;src:url(../fonts/Ahem-padded.ttf)}#font-probe{font:25px/1 MdxProbe,serif}'),
  },
  {
    key: "\\css\\background.css",
    data: Buffer.from('@import "parts/background.css" screen;'),
  },
  {
    key: "\\css\\parts\\background.css",
    data: Buffer.from('#background-probe{color:green;background-image:url("../../img/transport.png")}'),
  },
  {
    key: "\\css\\parts\\escaped.css",
    data: Buffer.from(String.raw`#quoted-probe { background-image: url("../../img/cover\20 \(detail\).png") }
      #unquoted-probe { background-image: url(../../img/cover\ \(detail\).png) }`),
  },
  {
    key: "\\css\\parts\\literal.css",
    data: Buffer.from(`@media screen {
      #literal-probe::before { content: "url(../../img/transport.png)" }
      #literal-probe { background-image: url(../../img/transport.png) }
    }`),
  },
  {
    key: "\\css\\ranges.css",
    data: Buffer.from(`@media (width < 2000px) { #range-probe { color:green } }
      @media (width < 200px) { #range-probe { background-color:red } }
      #range-probe::after { content: "2 < 3 </StYlE>" }`),
  },
  {
    key: "\\css\\parts\\path-bounds.css",
    data: Buffer.from(`@import "../../path-allowed.css";
      @import "../../../path-outside.css";
      #path-probe { background-image: url("../../img/transport.png") }
      #outside-path-probe { background-image: url("%2e%2e/../../img/transport.png") }`),
  },
  { key: "\\path-allowed.css", data: Buffer.from("#path-probe{color:green}") },
  { key: "\\path-outside.css", data: Buffer.from("#path-probe{background-color:red}") },
  {
    key: "\\css\\budget-chain.css",
    data: Buffer.from('@import "budget-early.css";' + '@import "budget-empty.css";'.repeat(emptyImportFixtureCount)),
  },
  { key: "\\css\\budget-early.css", data: Buffer.from("#deep-style-probe{outline:solid}") },
  { key: "\\css\\budget-empty.css", data: Buffer.from('@import "absent.css" layer;') },
  { key: "\\css\\budget-late.css", data: Buffer.from("#deep-style-probe{background-color:red}") },
  { key: "\\css\\budget-next-record.css", data: Buffer.from("#deep-style-probe{border-left:solid}") },
  {
    key: "\\css\\deep-styles.css",
    data: Buffer.from('@import "parts/deep.css"; #deep-style-probe{display:block;color:green}'),
  },
  {
    key: "\\css\\parts\\deep.css",
    data: Buffer.from(
      "#deep-style-probe{background-color:red}" +
      "@media all{".repeat(deepStyleFixtureBlocks) +
      "#deep-style-probe{font-weight:700}" +
      "}".repeat(deepStyleFixtureBlocks),
    ),
  },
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
    key: "\\css\\qualified.css",
    data: Buffer.from([
      '@import "parts/sense colours.css" layer(mdxtest.base) supports(display: grid) screen;',
      '@import "parts/print.css" layer(mdxtest.unused) supports(display: mdx-unsupported);',
      '.style-probe{color:purple}',
    ].join("\n")),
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
    key: "drawer-fit",
    record: `<style>
      html,body{overflow-y:scroll!important}
      #fit-entry{position:relative;height:200px}
      #fit-toggle{display:block;width:100%;height:32px}
      #fit-tail{position:absolute;top:100%;height:32px;display:flex;align-items:end}
      #fit-entry.expanded #fit-tail{height:832px}
      #fit-report{display:none}
    </style>
    <div id="fit-entry">
      <button id="fit-toggle">Toggle examples</button>
      <div id="fit-tail">End of entry</div>
    </div>
    <a id="fit-report">Report current viewport</a>
    <script>
      const entry = document.getElementById("fit-entry");
      const report = document.getElementById("fit-report");
      function reportFit() {
        const viewport = getComputedStyle(document.documentElement).overflowY;
        const body = getComputedStyle(document.body).overflowY;
        report.href = "entry://fixture-fit-" + viewport + "-" + body + "-" + innerHeight;
        report.click();
      }
      document.getElementById("fit-toggle").addEventListener("click", () => {
        entry.classList.toggle("expanded");
      });
      window.addEventListener("resize", reportFit);
      window.addEventListener("load", reportFit);
    </script>`,
  },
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
    key: "start-script-jump",
    record:
      filler("script jump line", 70) +
      '<span id="to-script-jump" onclick="window.location.href=\'#script-jump-target\'">adjective</span>' +
      '<div id="script-jump-target">script jump target</div>' +
      autoClick("to-script-jump", 150),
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
// Loose files sit beside the MDX and win over MDD volumes, as in GoldenDict-ng.
mkdirSync(join(here, "img"), { recursive: true });
writeFileSync(join(here, "img", "own-loose.png"), loosePng);
writeFileSync(join(here, "img", "foreign-loose.png"), loosePng);
writeFileSync(
  join(here, "casefold-v2.mdx"),
  buildMdx(casefoldEntries, { title: "Langnext Casefold Dictionary", caseSensitive: "No" }),
);
console.log(
  "wrote langnext-v2.mdx, langnext-v2.mdd, redirects-v2.mdx, casefold-v2.mdx, resources-v2.mdx, resources-v2.mdd, resources-v2.1.mdd, resources-v2.2.mdd, other-resources.1.mdd, navigation-v2.mdx, navigation-other.mdx, loose asset folders",
);
