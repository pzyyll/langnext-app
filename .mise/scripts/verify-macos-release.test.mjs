import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { archiveName, validateArtifacts, validateMetadata } from "./verify-macos-release.mjs";

/** A scratch app directory whose `nsh.json` names `version` and `id`. */
function scratchApp({ version = "0.1.1", id = "com.langnext" } = {}) {
  const entryDir = fs.mkdtempSync(path.join(os.tmpdir(), "verify-macos-"));
  fs.writeFileSync(
    path.join(entryDir, "nsh.json"),
    JSON.stringify({ name: "Langnext", id, version }, null, 2),
  );
  return entryDir;
}

test("the release tag must be v<version> from nsh.json", () => {
  const entryDir = scratchApp({ version: "0.1.1" });
  assert.deepEqual(validateMetadata({ entryDir, tag: "v0.1.1" }), {
    version: "0.1.1",
    tag: "v0.1.1",
  });
  assert.throws(
    () => validateMetadata({ entryDir, tag: "v0.1.0" }),
    /nsh.json is 0\.1\.1 but the release tag is v0\.1\.0/,
  );
  fs.rmSync(entryDir, { recursive: true, force: true });
});

test("a different bundle id is refused", () => {
  const entryDir = scratchApp({ id: "com.example.other" });
  assert.throws(() => validateMetadata({ entryDir, tag: "v0.1.1" }), /Unexpected nsh\.json id/);
  fs.rmSync(entryDir, { recursive: true, force: true });
});

test("the asset name carries the platform, the architecture and the version", () => {
  assert.equal(archiveName("0.1.1"), "langnext-macos-x86_64-0.1.1.zip");
});

test("artifacts fail before any upload when the app is missing", () => {
  const entryDir = scratchApp();
  assert.throws(() => validateArtifacts({ entryDir }), /Missing the packaged app at/);
  fs.rmSync(entryDir, { recursive: true, force: true });
});
