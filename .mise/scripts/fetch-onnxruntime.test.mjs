import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ONNXRUNTIME_BYTES,
  ONNXRUNTIME_VERSION,
  cachePath,
  ensureDylib,
  releaseTag,
  releaseUrl,
  verifyFile,
} from "./fetch-onnxruntime.mjs";

/** A scratch file of `bytes` bytes, removed when the test ends. */
function scratch(bytes = 16) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "onnxruntime-fetch-"));
  const file = path.join(directory, "libonnxruntime.dylib");
  fs.writeFileSync(file, Buffer.alloc(bytes, 7));
  return {
    directory,
    file,
    digest: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
  };
}

test("the release tag and URL name the pinned Intel build", () => {
  assert.equal(releaseTag(), `onnxruntime-x86_64-${ONNXRUNTIME_VERSION}`);
  assert.equal(
    releaseUrl(),
    `https://github.com/pzyyll/langnext-app/releases/download/onnxruntime-x86_64-${ONNXRUNTIME_VERSION}/libonnxruntime.dylib`,
  );
  assert.match(
    cachePath("/repo").split(path.sep).join("/"),
    /\/\.nsh\/cache\/onnxruntime\/[^/]+\/libonnxruntime\.dylib$/,
  );
});

test("verification reports a missing file, a wrong size and a wrong digest", () => {
  const { directory, file, digest } = scratch();
  assert.match(verifyFile(path.join(directory, "absent.dylib")), /^missing at /);
  assert.match(verifyFile(file, digest), /is 16 bytes, expected/);
  // Right size, wrong content: the digest comparison is what rejects it.
  const sized = path.join(directory, "sized.dylib");
  fs.writeFileSync(sized, Buffer.alloc(ONNXRUNTIME_BYTES, 1));
  assert.match(verifyFile(sized, digest), /has sha256 .*, expected/);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("a matching file verifies and ensureDylib reuses it without a download", async () => {
  const { directory, file, digest } = scratch(ONNXRUNTIME_BYTES);
  assert.equal(verifyFile(file, digest), null);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "onnxruntime-root-"));
  const cached = cachePath(root);
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  fs.copyFileSync(file, cached);

  const messages = [];
  const resolved = await ensureDylib({
    root,
    expected: digest,
    // Any download would fail here, so reaching the return proves the cache was reused.
    url: "https://example.invalid/libonnxruntime.dylib",
    log: (message) => messages.push(message),
  });

  assert.equal(resolved, cached);
  assert.deepEqual(messages, []);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

test("a stale cache entry is discarded before the download", async () => {
  const { directory, file } = scratch(ONNXRUNTIME_BYTES);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "onnxruntime-stale-"));
  const cached = cachePath(root);
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  fs.copyFileSync(file, cached);

  const messages = [];
  await assert.rejects(
    ensureDylib({
      root,
      // A digest the cached file cannot match, and a URL that cannot answer.
      expected: "0".repeat(64),
      url: "https://example.invalid/libonnxruntime.dylib",
      log: (message) => messages.push(message),
    }),
  );

  assert.match(messages[0] ?? "", /^Discarding .*: .*has sha256 /);
  assert.equal(fs.existsSync(cached), false);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
