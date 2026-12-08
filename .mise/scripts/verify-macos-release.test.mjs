import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { dmgName, validateArtifacts, validateMetadata } from "./verify-macos-release.mjs";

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

test("each architecture gets its own disk image", () => {
  assert.equal(dmgName("0.1.1", "x86_64"), "langnext-macos-x86_64-0.1.1.dmg");
  assert.equal(dmgName("0.1.1", "arm64"), "langnext-macos-arm64-0.1.1.dmg");
});

test("artifacts fail before any upload when the app is missing", () => {
  const entryDir = scratchApp();
  assert.throws(
    () => validateArtifacts({ entryDir, arch: "x86_64" }),
    /Missing the packaged app at/,
  );
  assert.throws(
    () => validateArtifacts({ entryDir, arch: "arm64" }),
    /Missing the packaged app at/,
  );
  fs.rmSync(entryDir, { recursive: true, force: true });
});

test("an unknown architecture is refused", () => {
  const entryDir = scratchApp();
  assert.throws(
    () => validateArtifacts({ entryDir, arch: "ppc" }),
    /Expected --arch x86_64\|arm64/,
  );
  assert.throws(() => validateArtifacts({ entryDir, arch: "" }), /Expected --arch x86_64\|arm64/);
  fs.rmSync(entryDir, { recursive: true, force: true });
});
